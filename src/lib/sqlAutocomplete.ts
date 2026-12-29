import { ColumnProfile, KnownTableSummary } from './dataProfiler';
import { QueueMatch, STRATEGY_LABELS } from './queryQueue';
import { quoteIdentifier } from './queryTable';

export type SuggestionKind =
  | 'column'
  | 'value'
  | 'clause'
  | 'aggregate'
  | 'operator'
  | 'table'
  | 'template'
  | 'queued';

export interface SQLSuggestion {
  id: string;
  label: string;
  insertText: string;
  kind: SuggestionKind;
  detail: string;
  /** Optional cursor start offset relative to the current word being replaced */
  replaceFullToken?: boolean;
  /** If true, replaces text before cursor starting at `replaceStart` */
  replaceStart?: number;
  replaceEnd?: number;
  /** Optional provenance metadata for queued full-query suggestions */
  queueId?: string;
  matchedTokens?: string[];
  source?: 'compiler' | 'user';
  reuseCount?: number;
}

const CLAUSE_KEYWORDS = [
  { label: 'SELECT', detail: 'Choose output columns or expressions' },
  { label: 'FROM', detail: 'Source table to query' },
  { label: 'WHERE', detail: 'Filter rows before grouping' },
  { label: 'AND', detail: 'Combine filter conditions' },
  { label: 'OR', detail: 'Match either filter condition' },
  { label: 'GROUP BY', detail: 'Aggregate rows by category' },
  { label: 'HAVING', detail: 'Filter aggregated groups' },
  { label: 'ORDER BY', detail: 'Sort returned rows' },
  { label: 'LIMIT', detail: 'Cap number of returned rows' },
  { label: 'INNER JOIN', detail: 'Combine matching rows across tables' },
  { label: 'LEFT JOIN', detail: 'Keep all rows from primary table' },
  { label: 'WITH', detail: 'Define a common table expression (CTE)' },
];

const OPERATORS = [
  { label: 'IS NULL', detail: 'Matches empty or missing cells' },
  { label: 'IS NOT NULL', detail: 'Excludes empty or missing cells' },
  { label: 'LIKE', detail: 'Case-sensitive pattern match (%)' },
  { label: 'ILIKE', detail: 'Case-insensitive pattern match (%)' },
  { label: 'IN ()', detail: 'Matches any value in a list' },
  { label: 'BETWEEN', detail: 'Inclusive numeric or date range' },
  { label: '<=', detail: 'Less than or equal to' },
  { label: '>=', detail: 'Greater than or equal to' },
  { label: '!=', detail: 'Not equal to' },
];

function formatSqlValue(raw: string, isNumeric: boolean): string {
  if (isNumeric && /^-?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
    return raw;
  }
  return `'${raw.replace(/'/g, "''")}'`;
}

function getActiveWordBounds(text: string, cursor: number): { start: number; end: number; token: string } {
  let start = cursor;
  while (start > 0 && /[a-zA-Z0-9_.'"-]/.test(text[start - 1])) {
    start--;
  }
  let end = cursor;
  while (end < text.length && /[a-zA-Z0-9_.'"-]/.test(text[end])) {
    end++;
  }
  return { start, end, token: text.slice(start, cursor) };
}

function formatColDetail(col: ColumnProfile): string {
  const parts: string[] = [col.type];
  if (col.isNumeric && typeof col.median === 'number') {
    parts.push(`med ${Number(col.median.toFixed(2))}`);
  } else if (col.distinctCount > 0) {
    parts.push(`${col.distinctCount} distinct`);
  }
  if (col.nullCount > 0) {
    parts.push(`${col.nullCount} null`);
  }
  return parts.join(' · ');
}

/**
 * Generates context-aware SQL autocomplete suggestions based on the exact
 * cursor position, active clause, loaded table schema, observed distinct values,
 * numeric quantiles, and other loaded tables in DuckDB-Wasm.
 */
export function getSQLSuggestions(
  sql: string,
  cursor: number,
  tableName: string,
  profiles: ColumnProfile[],
  otherTables: KnownTableSummary[] = [],
  queuedMatches: QueueMatch[] = []
): SQLSuggestion[] {
  const safeCursor = Math.max(0, Math.min(cursor, sql.length));
  const before = sql.slice(0, safeCursor);
  const { start, end, token } = getActiveWordBounds(sql, safeCursor);
  const needle = token.replace(/^['"]/, '').toLowerCase();
  const suggestions: SQLSuggestion[] = [];

  // Surface matched full queries from the background queue first with explicit token evidence
  const queuedSuggestions: SQLSuggestion[] = queuedMatches.map((m) => {
    const pct = `${m.matchedTokens.length}/${m.inputTokenCount} tokens`;
    const origin = m.entry.source === 'user' ? 'reused' : STRATEGY_LABELS[m.entry.strategy];
    return {
      id: `queued-${m.entry.id}`,
      label: m.entry.sql,
      insertText: m.entry.sql,
      kind: 'queued',
      detail: `${origin} · ${pct}`,
      replaceFullToken: true,
      replaceStart: 0,
      replaceEnd: sql.length,
      queueId: m.entry.id,
      matchedTokens: m.matchedTokens,
      source: m.entry.source,
      reuseCount: m.entry.reuseCount,
    };
  });

  const finalize = (tokenItems: SQLSuggestion[]) => {
    if (queuedSuggestions.length === 0) {
      return tokenItems.slice(0, 10);
    }
    const maxTokenItems = Math.max(4, 10 - queuedSuggestions.length);
    return [...queuedSuggestions, ...tokenItems.slice(0, maxTokenItems)];
  };

  const push = (item: Omit<SQLSuggestion, 'replaceStart' | 'replaceEnd'>) => {
    if (needle && !item.label.toLowerCase().includes(needle) && !item.insertText.toLowerCase().includes(needle)) {
      return;
    }
    suggestions.push({
      ...item,
      replaceStart: start,
      replaceEnd: end,
    });
  };

  // Detect immediate preceding context before the current token
  const prefix = before.slice(0, start).trimEnd();
  const upperPrefix = prefix.toUpperCase();

  // Case 1: Right after FROM or JOIN -> suggest tables
  if (/\b(FROM|JOIN)\s*$/i.test(upperPrefix)) {
    push({
      id: 'tbl-alias',
      label: 'table',
      insertText: 'table',
      kind: 'table',
      detail: `Alias for ${tableName}`,
    });
    push({
      id: `tbl-${tableName}`,
      label: tableName,
      insertText: quoteIdentifier(tableName),
      kind: 'table',
      detail: `Active table · ${profiles.length} columns`,
    });
    otherTables.forEach((ot) => {
      if (ot.tableName === tableName) return;
      const shared = profiles.filter((p) => ot.columns.some((c) => c.name === p.name)).map((p) => p.name);
      push({
        id: `tbl-other-${ot.tableName}`,
        label: ot.tableName,
        insertText: quoteIdentifier(ot.tableName),
        kind: 'table',
        detail: shared.length > 0 ? `Shared key: ${shared.join(', ')}` : `${ot.columns.length} columns`,
      });
    });
    return finalize(suggestions);
  }

  // Case 2: Right after `<col> =`, `<col> !=`, `<col> <=`, `<col> >=`, `<col> <`, `<col> >`, `<col> LIKE`, `<col> ILIKE`
  const valueMatch = prefix.match(/([a-zA-Z0-9_"]+)\s*(=|!=|<>|<=|>=|<|>|\bLIKE\b|\bILIKE\b)\s*$/i);
  if (valueMatch) {
    const colRaw = valueMatch[1].replace(/^"|"$/g, '').toLowerCase();
    const col = profiles.find((c) => c.name.toLowerCase() === colRaw);
    if (col) {
      const op = valueMatch[2].toUpperCase();
      if (col.isNumeric && (op === '<=' || op === '>=' || op === '<' || op === '>' || op === '=')) {
        const numericChoices: { label: string; val: number | null | undefined }[] = [
          { label: 'p25', val: col.p25 },
          { label: 'median', val: col.median },
          { label: 'p75', val: col.p75 },
          { label: 'mean', val: col.mean },
          { label: 'min', val: col.min as number | null },
          { label: 'max', val: col.max as number | null },
        ];
        numericChoices.forEach((choice) => {
          if (typeof choice.val === 'number' && Number.isFinite(choice.val)) {
            const v = Number(choice.val.toFixed(2));
            push({
              id: `q-${col.name}-${choice.label}`,
              label: `${v}`,
              insertText: `${v}`,
              kind: 'value',
              detail: `${col.name} ${choice.label}`,
            });
          }
        });
      }
      col.topValues.forEach((tv) => {
        const formatted =
          op === 'LIKE' || op === 'ILIKE'
            ? `'%${tv.value.replace(/'/g, "''")}%'`
            : formatSqlValue(tv.value, col.isNumeric);
        push({
          id: `val-${col.name}-${tv.value}`,
          label: formatted,
          insertText: formatted,
          kind: 'value',
          detail: `${tv.count} row${tv.count === 1 ? '' : 's'} in ${col.name}`,
        });
      });
      if (suggestions.length > 0) return finalize(suggestions);
    }
  }

  // Case 3: Right after a column name inside WHERE / AND / OR / HAVING -> suggest operators
  const colThenSpace = prefix.match(/\b([a-zA-Z0-9_"]+)$/);
  if (
    colThenSpace &&
    /\b(WHERE|AND|OR|HAVING)\b/i.test(before) &&
    !/\b(SELECT|ORDER|GROUP|BY|LIMIT)\s*$/i.test(upperPrefix)
  ) {
    const colRaw = colThenSpace[1].replace(/^"|"$/g, '').toLowerCase();
    const matchedCol = profiles.find((c) => c.name.toLowerCase() === colRaw);
    if (matchedCol) {
      if (matchedCol.nullCount > 0) {
        push({
          id: 'op-is-null',
          label: 'IS NULL',
          insertText: 'IS NULL',
          kind: 'operator',
          detail: `${matchedCol.nullCount} matching rows`,
        });
        push({
          id: 'op-is-not-null',
          label: 'IS NOT NULL',
          insertText: 'IS NOT NULL',
          kind: 'operator',
          detail: `${matchedCol.totalRows - matchedCol.nullCount} matching rows`,
        });
      }
      if (matchedCol.isNumeric && typeof matchedCol.median === 'number') {
        const med = Number(matchedCol.median.toFixed(2));
        push({
          id: 'op-le-med',
          label: `<= ${med}`,
          insertText: `<= ${med}`,
          kind: 'operator',
          detail: `At or below median of ${matchedCol.name}`,
        });
        push({
          id: 'op-ge-med',
          label: `>= ${med}`,
          insertText: `>= ${med}`,
          kind: 'operator',
          detail: `At or above median of ${matchedCol.name}`,
        });
      }
      if (!matchedCol.isNumeric && matchedCol.topValues.length > 0) {
        const firstVal = matchedCol.topValues[0];
        push({
          id: `op-eq-${firstVal.value}`,
          label: `= '${firstVal.value}'`,
          insertText: `= ${formatSqlValue(firstVal.value, false)}`,
          kind: 'value',
          detail: `Top value (${firstVal.count} rows)`,
        });
      }
      OPERATORS.forEach((op) => {
        if (suggestions.some((s) => s.label === op.label)) return;
        push({
          id: `op-${op.label}`,
          label: op.label,
          insertText: op.label,
          kind: 'operator',
          detail: op.detail,
        });
      });
      return finalize(suggestions);
    }
  }

  // Case 4: Right after ORDER BY <col> -> ASC / DESC
  if (/\bORDER\s+BY\s+[^,]+$/i.test(before) && !/\bORDER\s+BY\s*$/i.test(upperPrefix)) {
    const endsWithCol = profiles.some((c) =>
      new RegExp(`\\b${c.name}\\s+$`, 'i').test(before)
    );
    if (endsWithCol) {
      push({ id: 'ord-desc', label: 'DESC', insertText: 'DESC', kind: 'clause', detail: 'Highest values first' });
      push({ id: 'ord-asc', label: 'ASC', insertText: 'ASC', kind: 'clause', detail: 'Lowest values first' });
      return finalize(suggestions);
    }
  }

  // Case 5: Detect active SQL clause
  const lastClauseMatch = upperPrefix.match(/\b(SELECT|WHERE|AND|OR|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|ON)\b(?!.*\b(SELECT|WHERE|AND|OR|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|ON)\b)/);
  const activeClause = lastClauseMatch ? lastClauseMatch[1].replace(/\s+/g, ' ') : '';

  if (activeClause === 'SELECT') {
    profiles.forEach((col) => {
      push({
        id: `col-${col.name}`,
        label: col.name,
        insertText: col.name,
        kind: 'column',
        detail: formatColDetail(col),
      });
    });
    const firstNum = profiles.find((c) => c.isNumeric);
    const firstCat = profiles.find((c) => !c.isNumeric);
    push({ id: 'agg-count', label: 'COUNT(*)', insertText: 'COUNT(*) AS rows', kind: 'aggregate', detail: 'Count matching rows' });
    if (firstNum) {
      push({ id: 'agg-avg', label: `AVG(${firstNum.name})`, insertText: `ROUND(AVG(${firstNum.name}), 2) AS avg_${firstNum.name}`, kind: 'aggregate', detail: `Average ${firstNum.name}` });
      push({ id: 'agg-sum', label: `SUM(${firstNum.name})`, insertText: `ROUND(SUM(${firstNum.name}), 2) AS sum_${firstNum.name}`, kind: 'aggregate', detail: `Total ${firstNum.name}` });
      push({ id: 'agg-med', label: `MEDIAN(${firstNum.name})`, insertText: `ROUND(MEDIAN(${firstNum.name}), 2) AS median_${firstNum.name}`, kind: 'aggregate', detail: `Median ${firstNum.name}` });
    }
    if (firstCat) {
      push({ id: 'agg-dist', label: `COUNT(DISTINCT ${firstCat.name})`, insertText: `COUNT(DISTINCT ${firstCat.name}) AS unique_${firstCat.name}`, kind: 'aggregate', detail: `Unique ${firstCat.name} count` });
    }
    push({ id: 'kw-distinct', label: 'DISTINCT', insertText: 'DISTINCT', kind: 'clause', detail: 'Deduplicate returned rows' });
  } else if (activeClause === 'GROUP BY') {
    const sorted = [...profiles].sort((a, b) => a.distinctCount - b.distinctCount);
    sorted.forEach((col) => {
      push({
        id: `grp-${col.name}`,
        label: col.name,
        insertText: col.name,
        kind: 'column',
        detail: `${col.distinctCount} groups · ${col.type}`,
      });
    });
  } else if (
    activeClause === 'WHERE' ||
    activeClause === 'AND' ||
    activeClause === 'OR' ||
    activeClause === 'HAVING' ||
    activeClause === 'ORDER BY' ||
    activeClause === 'ON'
  ) {
    profiles.forEach((col) => {
      push({
        id: `col-${col.name}`,
        label: col.name,
        insertText: col.name,
        kind: 'column',
        detail: formatColDetail(col),
      });
    });
    if (activeClause === 'WHERE' || activeClause === 'AND' || activeClause === 'OR') {
      const firstNull = profiles.find((c) => c.nullCount > 0);
      if (firstNull) {
        push({
          id: `tpl-null-${firstNull.name}`,
          label: `${firstNull.name} IS NULL`,
          insertText: `${firstNull.name} IS NULL`,
          kind: 'template',
          detail: `${firstNull.nullCount} missing rows`,
        });
      }
      const firstNum = profiles.find((c) => c.isNumeric && typeof c.median === 'number');
      if (firstNum && typeof firstNum.median === 'number') {
        const med = Number(firstNum.median.toFixed(2));
        push({
          id: `tpl-med-${firstNum.name}`,
          label: `${firstNum.name} <= ${med}`,
          insertText: `${firstNum.name} <= ${med}`,
          kind: 'template',
          detail: `At or below median`,
        });
      }
    }
  } else {
    // Default / empty / end of query: suggest next SQL clauses & columns
    CLAUSE_KEYWORDS.forEach((kw) => {
      push({
        id: `kw-${kw.label}`,
        label: kw.label,
        insertText: kw.label,
        kind: 'clause',
        detail: kw.detail,
      });
    });
    profiles.forEach((col) => {
      push({
        id: `col-${col.name}`,
        label: col.name,
        insertText: col.name,
        kind: 'column',
        detail: formatColDetail(col),
      });
    });
  }

  // Always offer helpful cross-clause keywords when user starts typing a clause word
  if (needle.length >= 1) {
    CLAUSE_KEYWORDS.forEach((kw) => {
      if (suggestions.some((s) => s.label === kw.label)) return;
      push({
        id: `kw-extra-${kw.label}`,
        label: kw.label,
        insertText: kw.label,
        kind: 'clause',
        detail: kw.detail,
      });
    });
  }

  return finalize(suggestions);
}
