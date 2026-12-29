import { getDuckDBSession } from './duckdb';
import { ColumnProfile, KnownTableSummary } from './dataProfiler';
import { prepareSQL, quoteIdentifier } from './queryTable';

export type QuerySource = 'compiler' | 'user';

export type GrammarStrategy =
  | 'filter_null'
  | 'filter_not_null'
  | 'filter_numeric'
  | 'filter_category'
  | 'filter_compound'
  | 'group_agg'
  | 'group_having'
  | 'null_cohort'
  | 'top_n'
  | 'window_rank'
  | 'pct_share'
  | 'cross_join'
  | 'user_executed';

export type RowSampleStatus = 'non_empty' | 'empty' | 'unchecked';

export type CompilerStatus = 'idle' | 'running' | 'paused' | 'throttled' | 'complete';

export interface QueuedQuery {
  id: string;
  sql: string;
  tokens: string[];
  strategy: GrammarStrategy;
  source: QuerySource;
  columns: string[];
  tableName: string;
  reuseCount: number;
  compileMs: number;
  rowSampleStatus: RowSampleStatus;
  createdAt: number;
}

export interface PrunedPath {
  id: string;
  signature: string;
  strategy: GrammarStrategy;
  sampleSql: string;
  reason: string;
  timestamp: number;
}

export interface QueueMatch {
  entry: QueuedQuery;
  matchedTokens: string[];
  inputTokenCount: number;
  overlapRatio: number;
}

export interface QueueCandidate {
  id: string;
  sql: string;
  strategy: GrammarStrategy;
  signature: string;
  columns: string[];
  checkEmpty: boolean;
}

export interface QueueLimits {
  tickIntervalMs: number;
  maxQueueSize: number;
  maxCandidates: number;
  maxPrunedLog: number;
  maxNumericCols: number;
  maxCategoricalCols: number;
  maxNullableCols: number;
  maxJoinKeys: number;
  maxRowCountForEmptyProbe: number;
}

export interface QueueSnapshot {
  status: CompilerStatus;
  tableName: string;
  tickIntervalMs: number;
  ticksRun: number;
  totalPlanned: number;
  cursor: number;
  queueSize: number;
  maxQueueSize: number;
  prunedCount: number;
  activeColumnCount: number;
  totalColumnCount: number;
  lastCompiledSql: string | null;
  lastCompileMs: number | null;
  queue: QueuedQuery[];
  pruned: PrunedPath[];
}

export const DEFAULT_QUEUE_LIMITS: QueueLimits = {
  tickIntervalMs: 1500,
  maxQueueSize: 120,
  maxCandidates: 200,
  maxPrunedLog: 60,
  maxNumericCols: 8,
  maxCategoricalCols: 8,
  maxNullableCols: 5,
  maxJoinKeys: 4,
  maxRowCountForEmptyProbe: 25000,
};

export const STRATEGY_LABELS: Record<GrammarStrategy, string> = {
  filter_null: 'Null filter',
  filter_not_null: 'Present filter',
  filter_numeric: 'Quantile filter',
  filter_category: 'Category filter',
  filter_compound: 'Compound filter',
  group_agg: 'Group aggregate',
  group_having: 'Group + HAVING',
  null_cohort: 'Null cohort',
  top_n: 'Top rows',
  window_rank: 'Window rank',
  pct_share: 'Share of total',
  cross_join: 'Cross-table join',
  user_executed: 'Executed query',
};

const BOILERPLATE_TOKENS = new Set(['select', '*', 'from', 'table', 'as']);

function formatLiteral(raw: string, isNumeric: boolean): string {
  if (isNumeric && /^-?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
    return raw;
  }
  return `'${raw.replace(/'/g, "''")}'`;
}

function formatNumber(val: number): string {
  if (Number.isInteger(val)) return String(val);
  return String(Number(val.toFixed(2)));
}

/**
 * Deterministic SQL tokenizer used for overlap matching between user input
 * and queued verified queries. Preserves multi-character comparison operators,
 * quoted string literals, identifiers, and SQL keywords.
 */
export function tokenizeSqlForMatch(sql: string): string[] {
  const tokens: string[] = [];
  const regex = /'[^']*'|"[^"]*"|<=|>=|!=|<>|[a-zA-Z_][a-zA-Z0-9_]*|\d+(?:\.\d+)?|[=*<>]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(sql)) !== null) {
    const raw = match[0].toLowerCase().replace(/^"|"$/g, '');
    if (raw) {
      tokens.push(raw);
    }
  }
  return tokens;
}

function uniqueTokens(tokens: string[]): string[] {
  return Array.from(new Set(tokens));
}

function normalizeSqlKey(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '').replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Matches typed SQL tokens against verified queries in the bounded queue.
 * Only surfaces queries above an explicit overlap threshold and returns the
 * exact matched tokens so every suggestion is fully explainable.
 */
export function matchQueuedQueries(
  inputSql: string,
  queue: QueuedQuery[],
  options: {
    minOverlapTokens?: number;
    minOverlapRatio?: number;
    limit?: number;
  } = {}
): QueueMatch[] {
  const minOverlapTokens = options.minOverlapTokens ?? 2;
  const minOverlapRatio = options.minOverlapRatio ?? 0.5;
  const limit = options.limit ?? 5;

  const rawInputTokens = uniqueTokens(tokenizeSqlForMatch(inputSql));
  if (rawInputTokens.length === 0 || queue.length === 0) return [];

  // Require at least one non-boilerplate token so typing `SELECT * FROM table`
  // alone does not flood the omnibox with unrelated queued queries.
  const meaningfulInput = rawInputTokens.filter((t) => !BOILERPLATE_TOKENS.has(t));
  if (meaningfulInput.length === 0) return [];

  const normalizedInput = normalizeSqlKey(inputSql);
  const matches: QueueMatch[] = [];

  for (const entry of queue) {
    if (normalizeSqlKey(entry.sql) === normalizedInput) continue;

    const entryTokenSet = new Set(entry.tokens);
    const matchedTokens = rawInputTokens.filter((t) => entryTokenSet.has(t));
    const meaningfulMatched = matchedTokens.filter((t) => !BOILERPLATE_TOKENS.has(t));

    if (meaningfulMatched.length === 0) continue;

    const overlapRatio = matchedTokens.length / rawInputTokens.length;
    const meetsThreshold =
      (rawInputTokens.length >= 2 &&
        matchedTokens.length >= minOverlapTokens &&
        overlapRatio >= minOverlapRatio) ||
      (meaningfulInput.length === 1 &&
        meaningfulMatched.length === 1 &&
        entry.source === 'user');

    if (!meetsThreshold) continue;

    matches.push({
      entry,
      matchedTokens,
      inputTokenCount: rawInputTokens.length,
      overlapRatio,
    });
  }

  // Deterministic valuation ordering:
  // 1. User-verified / reused queries first
  // 2. Higher reuseCount
  // 3. Higher overlap ratio & matched meaningful tokens
  // 4. More compact SQL (easier to inspect)
  matches.sort((a, b) => {
    if (a.entry.source !== b.entry.source) {
      return a.entry.source === 'user' ? -1 : 1;
    }
    if (b.entry.reuseCount !== a.entry.reuseCount) {
      return b.entry.reuseCount - a.entry.reuseCount;
    }
    if (b.overlapRatio !== a.overlapRatio) {
      return b.overlapRatio - a.overlapRatio;
    }
    if (b.matchedTokens.length !== a.matchedTokens.length) {
      return b.matchedTokens.length - a.matchedTokens.length;
    }
    return a.entry.sql.length - b.entry.sql.length;
  });

  return matches.slice(0, limit);
}

/**
 * Selects a bounded, high-signal working subset of columns so wide tables
 * (e.g. 200+ columns) never trigger a quadratic candidate explosion.
 */
function selectSalientColumns(
  profiles: ColumnProfile[],
  limits: QueueLimits
): {
  numeric: ColumnProfile[];
  categorical: ColumnProfile[];
  nullable: ColumnProfile[];
  activeColumnCount: number;
} {
  const numeric = profiles
    .filter((c) => c.isNumeric && c.distinctCount >= 2)
    .sort((a, b) => {
      // Favor informative spread & columns with partial nulls
      const aScore = (a.nullCount > 0 ? 2 : 0) + Math.min(a.distinctCount, 50) / 50;
      const bScore = (b.nullCount > 0 ? 2 : 0) + Math.min(b.distinctCount, 50) / 50;
      return bScore - aScore;
    })
    .slice(0, limits.maxNumericCols);

  const categorical = profiles
    .filter(
      (c) =>
        !c.isNumeric &&
        c.distinctCount >= 2 &&
        c.distinctCount <= Math.max(12, Math.floor(c.totalRows * 0.45)) &&
        c.topValues.length > 0
    )
    .sort((a, b) => {
      // Favor low-to-medium cardinality groupable columns
      const aIdeal = Math.abs(a.distinctCount - 5);
      const bIdeal = Math.abs(b.distinctCount - 5);
      return aIdeal - bIdeal;
    })
    .slice(0, limits.maxCategoricalCols);

  const nullable = profiles
    .filter((c) => c.nullCount > 0 && c.nullCount < c.totalRows)
    .sort((a, b) => b.nullCount - a.nullCount)
    .slice(0, limits.maxNullableCols);

  const uniqueNames = new Set([
    ...numeric.map((c) => c.name),
    ...categorical.map((c) => c.name),
    ...nullable.map((c) => c.name),
  ]);

  return {
    numeric,
    categorical,
    nullable,
    activeColumnCount: uniqueNames.size,
  };
}

/**
 * Generates a bounded, typed-grammar-slot candidate plan for the active table.
 * Avoids flat Cartesian token enumeration, blocks tautologies (col = col),
 * and enforces strict type/operator compatibility.
 */
export function buildCandidatePlan(
  tableName: string,
  profiles: ColumnProfile[],
  otherTables: KnownTableSummary[] = [],
  limits: QueueLimits = DEFAULT_QUEUE_LIMITS
): { candidates: QueueCandidate[]; activeColumnCount: number } {
  const { numeric, categorical, nullable, activeColumnCount } = selectSalientColumns(
    profiles,
    limits
  );
  const candidates: QueueCandidate[] = [];
  const seenSql = new Set<string>();

  const push = (
    strategy: GrammarStrategy,
    signature: string,
    sql: string,
    columns: string[],
    checkEmpty: boolean
  ) => {
    if (candidates.length >= limits.maxCandidates) return;
    const key = normalizeSqlKey(sql);
    if (seenSql.has(key)) return;
    seenSql.add(key);
    candidates.push({
      id: `cand-${candidates.length + 1}-${strategy}`,
      sql,
      strategy,
      signature,
      columns,
      checkEmpty,
    });
  };

  // Phase 1: Single-column null & present filters (cheap, immediately useful)
  const predicates: { col: string; expr: string; strategy: GrammarStrategy }[] = [];
  for (const col of nullable) {
    const q = quoteIdentifier(col.name);
    push(
      'filter_null',
      `null:${col.type}`,
      `SELECT * FROM table WHERE ${q} IS NULL`,
      [col.name],
      true
    );
    push(
      'filter_not_null',
      `not_null:${col.type}`,
      `SELECT * FROM table WHERE ${q} IS NOT NULL`,
      [col.name],
      true
    );
    predicates.push({ col: col.name, expr: `${q} IS NULL`, strategy: 'filter_null' });
  }

  // Phase 2: Numeric quantile filters (median, p75, p25)
  for (const col of numeric) {
    const q = quoteIdentifier(col.name);
    if (typeof col.median === 'number' && Number.isFinite(col.median)) {
      const med = formatNumber(col.median);
      push(
        'filter_numeric',
        `num_le:${col.type}`,
        `SELECT * FROM table WHERE ${q} <= ${med}`,
        [col.name],
        true
      );
      push(
        'filter_numeric',
        `num_ge:${col.type}`,
        `SELECT * FROM table WHERE ${q} >= ${med}`,
        [col.name],
        true
      );
      predicates.push({ col: col.name, expr: `${q} <= ${med}`, strategy: 'filter_numeric' });
    }
    if (typeof col.p75 === 'number' && Number.isFinite(col.p75)) {
      const p75 = formatNumber(col.p75);
      push(
        'top_n',
        `top_n:${col.type}`,
        `SELECT * FROM table WHERE ${q} >= ${p75} ORDER BY ${q} DESC LIMIT 10`,
        [col.name],
        true
      );
    }
    if (typeof col.p25 === 'number' && Number.isFinite(col.p25)) {
      const p25 = formatNumber(col.p25);
      push(
        'filter_numeric',
        `num_le_p25:${col.type}`,
        `SELECT * FROM table WHERE ${q} <= ${p25} ORDER BY ${q} ASC`,
        [col.name],
        true
      );
    }
  }

  // Phase 3: Categorical equality filters using observed top values
  for (const col of categorical) {
    const q = quoteIdentifier(col.name);
    for (const tv of col.topValues.slice(0, 2)) {
      const lit = formatLiteral(tv.value, false);
      push(
        'filter_category',
        `cat_eq:${col.type}`,
        `SELECT * FROM table WHERE ${q} = ${lit}`,
        [col.name],
        true
      );
      if (predicates.length < 24) {
        predicates.push({ col: col.name, expr: `${q} = ${lit}`, strategy: 'filter_category' });
      }
    }
  }

  // Phase 4: Group-by aggregates (interleaved early so complex queries populate fast)
  for (const cat of categorical.slice(0, 5)) {
    const qCat = quoteIdentifier(cat.name);
    push(
      'group_agg',
      `group_count:${cat.type}`,
      `SELECT ${qCat}, COUNT(*) AS rows FROM table GROUP BY ${qCat} ORDER BY rows DESC`,
      [cat.name],
      false
    );
    for (const num of numeric.slice(0, 4)) {
      const qNum = quoteIdentifier(num.name);
      push(
        'group_agg',
        `group_avg:${cat.type}:${num.type}`,
        `SELECT ${qCat}, COUNT(*) AS rows, ROUND(AVG(${qNum}), 2) AS avg_${num.name} FROM table GROUP BY ${qCat} ORDER BY avg_${num.name} DESC`,
        [cat.name, num.name],
        false
      );
      if (typeof num.median === 'number' && Number.isFinite(num.median)) {
        const med = formatNumber(num.median);
        push(
          'group_having',
          `having_med:${cat.type}:${num.type}`,
          `SELECT ${qCat}, COUNT(*) AS rows, ROUND(AVG(${qNum}), 2) AS avg_${num.name} FROM table GROUP BY ${qCat} HAVING AVG(${qNum}) >= ${med} ORDER BY avg_${num.name} DESC`,
          [cat.name, num.name],
          true
        );
      }
    }
  }

  // Phase 5: Bounded compound filters across distinct columns (no tautologies)
  const limitedPreds = predicates.slice(0, 14);
  for (let i = 0; i < limitedPreds.length && candidates.length < limits.maxCandidates; i++) {
    for (let j = i + 1; j < limitedPreds.length && candidates.length < limits.maxCandidates; j++) {
      const a = limitedPreds[i];
      const b = limitedPreds[j];
      if (a.col === b.col) continue;
      // Only pair high-signal mixes (null + numeric, category + numeric, or null + category)
      const pairKey = [a.strategy, b.strategy].sort().join('+');
      if (
        pairKey !== 'filter_null+filter_numeric' &&
        pairKey !== 'filter_category+filter_numeric' &&
        pairKey !== 'filter_category+filter_null'
      ) {
        continue;
      }
      push(
        'filter_compound',
        `compound:${pairKey}`,
        `SELECT * FROM table WHERE ${a.expr} AND ${b.expr}`,
        [a.col, b.col],
        true
      );
    }
  }

  // Phase 6: Null cohort comparisons
  for (const nul of nullable.slice(0, 3)) {
    const qNul = quoteIdentifier(nul.name);
    for (const num of numeric.slice(0, 2)) {
      const qNum = quoteIdentifier(num.name);
      push(
        'null_cohort',
        `null_cohort:${nul.type}:${num.type}`,
        `SELECT CASE WHEN ${qNul} IS NULL THEN 'missing' ELSE 'present' END AS ${nul.name}_state, COUNT(*) AS rows, ROUND(AVG(${qNum}), 2) AS avg_${num.name} FROM table GROUP BY 1`,
        [nul.name, num.name],
        false
      );
    }
  }

  // Phase 7: Cross-table joins across other loaded tables (capped join keys)
  let joinKeysAdded = 0;
  for (const other of otherTables) {
    if (other.tableName === tableName || joinKeysAdded >= limits.maxJoinKeys) continue;
    for (const myCol of profiles) {
      if (joinKeysAdded >= limits.maxJoinKeys) break;
      if (myCol.isNumeric && myCol.distinctCount > 100) continue;
      const match = other.columns.find((oc) => oc.name === myCol.name && oc.type === myCol.type);
      if (!match) continue;
      const qKey = quoteIdentifier(myCol.name);
      const qOther = quoteIdentifier(other.tableName);
      push(
        'cross_join',
        `join:${other.tableName}:${myCol.name}`,
        `SELECT a.${qKey}, COUNT(*) AS matched_rows FROM table a INNER JOIN ${qOther} b ON a.${qKey} = b.${qKey} GROUP BY 1 ORDER BY matched_rows DESC`,
        [myCol.name],
        true
      );
      joinKeysAdded++;
    }
  }

  // Phase 8: Window ranking & share-of-total CTEs
  for (const cat of categorical.slice(0, 2)) {
    const qCat = quoteIdentifier(cat.name);
    for (const num of numeric.slice(0, 2)) {
      const qNum = quoteIdentifier(num.name);
      push(
        'window_rank',
        `window_rank:${cat.type}:${num.type}`,
        `WITH ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${qCat} ORDER BY ${qNum} DESC) AS rn FROM table) SELECT * FROM ranked WHERE rn <= 2 ORDER BY ${qCat}, rn`,
        [cat.name, num.name],
        false
      );
      push(
        'pct_share',
        `pct_share:${cat.type}:${num.type}`,
        `WITH totals AS (SELECT SUM(${qNum}) AS grand_total FROM table) SELECT ${qCat}, COUNT(*) AS rows, ROUND(100.0 * SUM(${qNum}) / NULLIF(totals.grand_total, 0), 1) AS pct_share FROM table, totals GROUP BY ${qCat}, totals.grand_total ORDER BY pct_share DESC`,
        [cat.name, num.name],
        false
      );
    }
  }

  return { candidates, activeColumnCount };
}

type IdleHandle = number;
type RequestIdleFn = (cb: () => void, opts?: { timeout: number }) => IdleHandle;
type CancelIdleFn = (id: IdleHandle) => void;

function scheduleIdle(cb: () => void, timeoutMs = 400): { cancel: () => void } {
  const win = window as unknown as {
    requestIdleCallback?: RequestIdleFn;
    cancelIdleCallback?: CancelIdleFn;
  };
  if (typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(cb, { timeout: timeoutMs });
    return {
      cancel: () => win.cancelIdleCallback?.(id),
    };
  }
  const timer = window.setTimeout(cb, 32);
  return {
    cancel: () => window.clearTimeout(timer),
  };
}

/**
 * Slow-clock, bounded background SQL compiler for DuckDB-Wasm.
 * Compiles at most ONE typed grammar candidate per tick during browser idle
 * time, prunes failing/empty paths so broken shapes are never retried, and
 * retains user-executed queries at highest retrieval priority.
 */
export class BackgroundQueryCompiler {
  private limits: QueueLimits;
  private tableName = '';
  private rowCount = 0;
  private totalColumnCount = 0;
  private activeColumnCount = 0;
  private candidates: QueueCandidate[] = [];
  private cursor = 0;
  private ticksRun = 0;
  private queue: QueuedQuery[] = [];
  private pruned: PrunedPath[] = [];
  private prunedSignatures = new Set<string>();
  private lastCompiledSql: string | null = null;
  private lastCompileMs: number | null = null;

  private status: CompilerStatus = 'idle';
  private pausedByUser = false;
  private foregroundBusy = false;
  private tabHidden = false;
  private tickInFlight = false;
  private generation = 0;

  private timerId: number | null = null;
  private idleTask: { cancel: () => void } | null = null;
  private listeners = new Set<(snapshot: QueueSnapshot) => void>();

  constructor(limits: Partial<QueueLimits> = {}) {
    this.limits = { ...DEFAULT_QUEUE_LIMITS, ...limits };
    if (typeof document !== 'undefined') {
      this.tabHidden = document.visibilityState === 'hidden';
    }
  }

  subscribe(listener: (snapshot: QueueSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  getSnapshot(): QueueSnapshot {
    return {
      status: this.status,
      tableName: this.tableName,
      tickIntervalMs: this.limits.tickIntervalMs,
      ticksRun: this.ticksRun,
      totalPlanned: this.candidates.length,
      cursor: this.cursor,
      queueSize: this.queue.length,
      maxQueueSize: this.limits.maxQueueSize,
      prunedCount: this.pruned.length,
      activeColumnCount: this.activeColumnCount,
      totalColumnCount: this.totalColumnCount,
      lastCompiledSql: this.lastCompiledSql,
      lastCompileMs: this.lastCompileMs,
      queue: [...this.queue],
      pruned: [...this.pruned],
    };
  }

  configure(params: {
    tableName: string;
    rowCount: number;
    profiles: ColumnProfile[];
    otherTables: KnownTableSummary[];
    totalColumnCount?: number;
  }) {
    this.stopTimer();
    this.generation += 1;
    this.tableName = params.tableName;
    this.rowCount = params.rowCount;
    this.totalColumnCount = params.totalColumnCount ?? params.profiles.length;
    this.cursor = 0;
    this.ticksRun = 0;
    this.lastCompiledSql = null;
    this.lastCompileMs = null;

    // Retain previously user-executed queries that belong to this same table
    const preservedUser = this.queue.filter(
      (q) => q.source === 'user' && q.tableName === params.tableName
    );
    this.queue = preservedUser;
    this.pruned = [];
    this.prunedSignatures.clear();

    const plan = buildCandidatePlan(
      params.tableName,
      params.profiles,
      params.otherTables,
      this.limits
    );
    this.candidates = plan.candidates;
    this.activeColumnCount = plan.activeColumnCount;

    if (this.candidates.length === 0) {
      this.status = 'complete';
      this.emit();
      return;
    }

    if (this.pausedByUser) {
      this.status = 'paused';
    } else if (this.foregroundBusy || this.tabHidden) {
      this.status = 'throttled';
    } else {
      this.status = 'running';
    }

    this.emit();
    if (this.status === 'running') {
      this.scheduleNextTick();
    }
  }

  setBusy(busy: boolean) {
    if (this.foregroundBusy === busy) return;
    this.foregroundBusy = busy;
    this.syncSchedulingState();
  }

  setTabHidden(hidden: boolean) {
    if (this.tabHidden === hidden) return;
    this.tabHidden = hidden;
    this.syncSchedulingState();
  }

  setTickInterval(ms: number) {
    const safeMs = Math.max(400, Math.min(10000, Math.round(ms)));
    this.limits.tickIntervalMs = safeMs;
    if (this.status === 'running') {
      this.stopTimer();
      this.scheduleNextTick();
    }
    this.emit();
  }

  pause() {
    this.pausedByUser = true;
    this.stopTimer();
    if (this.status !== 'complete' && this.status !== 'idle') {
      this.status = 'paused';
    }
    this.emit();
  }

  resume() {
    this.pausedByUser = false;
    this.syncSchedulingState();
  }

  clear() {
    this.stopTimer();
    this.queue = [];
    this.pruned = [];
    this.prunedSignatures.clear();
    this.cursor = 0;
    this.ticksRun = 0;
    this.lastCompiledSql = null;
    this.lastCompileMs = null;
    if (this.candidates.length > 0 && !this.pausedByUser) {
      this.status = this.foregroundBusy || this.tabHidden ? 'throttled' : 'running';
      this.scheduleNextTick();
    } else if (this.candidates.length > 0) {
      this.status = 'paused';
    } else {
      this.status = 'idle';
    }
    this.emit();
  }

  async stepOnce(): Promise<void> {
    if (this.tickInFlight || !this.tableName) return;
    if (this.cursor >= this.candidates.length) {
      this.status = 'complete';
      this.emit();
      return;
    }
    await this.compileNextCandidate(this.generation);
  }

  recordUserQuery(sql: string, tableName: string) {
    const cleaned = sql.trim().replace(/;+\s*$/, '');
    if (!cleaned || tableName !== this.tableName) return;
    const key = normalizeSqlKey(cleaned);
    // Skip trivial default query from crowding out useful user queries
    if (key === 'select * from table' || key === `select * from ${tableName.toLowerCase()}`) {
      return;
    }

    const existing = this.queue.find((q) => normalizeSqlKey(q.sql) === key);
    if (existing) {
      existing.reuseCount += 1;
      existing.source = 'user';
      existing.createdAt = Date.now();
      this.emit();
      return;
    }

    const entry: QueuedQuery = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sql: cleaned,
      tokens: uniqueTokens(tokenizeSqlForMatch(cleaned)),
      strategy: 'user_executed',
      source: 'user',
      columns: [],
      tableName,
      reuseCount: 1,
      compileMs: 0,
      rowSampleStatus: 'non_empty',
      createdAt: Date.now(),
    };

    this.insertIntoQueue(entry);
    this.emit();
  }

  recordSuggestionUsed(id: string) {
    const entry = this.queue.find((q) => q.id === id);
    if (!entry) return;
    entry.reuseCount += 1;
    this.emit();
  }

  destroy() {
    this.stopTimer();
    this.generation += 1;
    this.listeners.clear();
  }

  private syncSchedulingState() {
    if (this.candidates.length === 0) {
      this.stopTimer();
      return;
    }
    if (this.cursor >= this.candidates.length || this.queue.length >= this.limits.maxQueueSize) {
      this.stopTimer();
      this.status = 'complete';
      this.emit();
      return;
    }
    if (this.pausedByUser) {
      this.stopTimer();
      this.status = 'paused';
      this.emit();
      return;
    }
    if (this.foregroundBusy || this.tabHidden) {
      this.stopTimer();
      this.status = 'throttled';
      this.emit();
      return;
    }
    if (this.status !== 'running') {
      this.status = 'running';
      this.emit();
    }
    this.scheduleNextTick();
  }

  private stopTimer() {
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.idleTask) {
      this.idleTask.cancel();
      this.idleTask = null;
    }
  }

  private scheduleNextTick() {
    this.stopTimer();
    if (this.pausedByUser || this.foregroundBusy || this.tabHidden) return;
    if (this.cursor >= this.candidates.length || this.queue.length >= this.limits.maxQueueSize) {
      this.status = 'complete';
      this.emit();
      return;
    }

    const gen = this.generation;
    this.timerId = window.setTimeout(() => {
      this.timerId = null;
      if (gen !== this.generation || this.pausedByUser || this.foregroundBusy || this.tabHidden) {
        return;
      }
      this.idleTask = scheduleIdle(() => {
        this.idleTask = null;
        if (gen !== this.generation || this.pausedByUser || this.foregroundBusy || this.tabHidden) {
          return;
        }
        void this.compileNextCandidate(gen).finally(() => {
          if (gen === this.generation && this.status === 'running') {
            this.scheduleNextTick();
          }
        });
      });
    }, this.limits.tickIntervalMs);
  }

  private insertIntoQueue(entry: QueuedQuery) {
    if (this.queue.length >= this.limits.maxQueueSize) {
      // Evict lowest-value compiler entry first; never evict user entries if avoidable
      let evictIdx = -1;
      let lowestReuse = Infinity;
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const item = this.queue[i];
        if (item.source === 'compiler' && item.reuseCount < lowestReuse) {
          lowestReuse = item.reuseCount;
          evictIdx = i;
        }
      }
      if (evictIdx >= 0) {
        this.queue.splice(evictIdx, 1);
      } else {
        this.queue.pop();
      }
    }

    // Place user queries at the front for immediate visibility & valuation
    if (entry.source === 'user') {
      this.queue.unshift(entry);
    } else {
      this.queue.push(entry);
    }
  }

  private recordPruned(candidate: QueueCandidate, reason: string) {
    // Only mark the full grammar signature as dead when it is a syntax/binding failure;
    // keep per-column 0-row prunes specific so other columns in the same family still run.
    const isZeroRow = reason === 'Returned 0 rows';
    if (!isZeroRow) {
      this.prunedSignatures.add(candidate.signature);
    }
    const item: PrunedPath = {
      id: `pruned-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      signature: candidate.signature,
      strategy: candidate.strategy,
      sampleSql: candidate.sql,
      reason,
      timestamp: Date.now(),
    };
    this.pruned.unshift(item);
    if (this.pruned.length > this.limits.maxPrunedLog) {
      this.pruned.length = this.limits.maxPrunedLog;
    }
  }

  private async compileNextCandidate(gen: number): Promise<void> {
    if (this.tickInFlight) return;

    // Fast-forward past any candidate whose grammar signature already failed
    while (
      this.cursor < this.candidates.length &&
      this.prunedSignatures.has(this.candidates[this.cursor].signature)
    ) {
      this.cursor += 1;
    }

    if (this.cursor >= this.candidates.length || this.queue.length >= this.limits.maxQueueSize) {
      this.status = 'complete';
      this.emit();
      return;
    }

    const candidate = this.candidates[this.cursor];
    this.cursor += 1;
    this.ticksRun += 1;
    this.tickInFlight = true;

    const start = performance.now();
    try {
      const { conn } = await getDuckDBSession();
      if (gen !== this.generation) return;

      const { executedSql } = prepareSQL(candidate.sql, this.tableName);

      // Step 1: Fast EXPLAIN validation (syntax, binding, column types — no full scan)
      await conn.query(`EXPLAIN ${executedSql}`);
      if (gen !== this.generation) return;

      // Step 2: Optional 1-row non-empty probe on bounded-size tables
      let rowSampleStatus: RowSampleStatus = 'unchecked';
      if (candidate.checkEmpty && this.rowCount <= this.limits.maxRowCountForEmptyProbe) {
        const probe = await conn.query(`SELECT 1 FROM (${executedSql}) AS _qt_probe LIMIT 1`);
        if (gen !== this.generation) return;
        rowSampleStatus = probe.numRows > 0 ? 'non_empty' : 'empty';
      }

      const compileMs = performance.now() - start;
      this.lastCompiledSql = candidate.sql;
      this.lastCompileMs = compileMs;

      if (rowSampleStatus === 'empty') {
        this.recordPruned(candidate, 'Returned 0 rows');
      } else {
        const key = normalizeSqlKey(candidate.sql);
        if (!this.queue.some((q) => normalizeSqlKey(q.sql) === key)) {
          this.insertIntoQueue({
            id: `comp-${Date.now()}-${this.ticksRun}`,
            sql: candidate.sql,
            tokens: uniqueTokens(tokenizeSqlForMatch(candidate.sql)),
            strategy: candidate.strategy,
            source: 'compiler',
            columns: candidate.columns,
            tableName: this.tableName,
            reuseCount: 0,
            compileMs,
            rowSampleStatus,
            createdAt: Date.now(),
          });
        }
      }
    } catch (err) {
      if (gen !== this.generation) return;
      const compileMs = performance.now() - start;
      this.lastCompiledSql = candidate.sql;
      this.lastCompileMs = compileMs;
      const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
      this.recordPruned(candidate, msg.slice(0, 120));
    } finally {
      this.tickInFlight = false;
      if (gen === this.generation) {
        if (this.cursor >= this.candidates.length || this.queue.length >= this.limits.maxQueueSize) {
          this.status = 'complete';
        }
        this.emit();
      }
    }
  }
}
