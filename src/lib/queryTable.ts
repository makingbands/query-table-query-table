import * as duckdb from '@duckdb/duckdb-wasm';
import { getDuckDBSession } from './duckdb';

export interface ColumnSchema {
  name: string;
  label: string;
  type: string;
  isNumeric: boolean;
}

export interface QueryResult {
  sql: string;
  executedSql: string;
  columns: ColumnSchema[];
  rows: (string | number | boolean | null)[][];
  rowCount: number;
  durationMs: number;
  rewrittenAlias: boolean;
}

export interface PagedQueryResult extends QueryResult {
  page: number;
  pageSize: number;
  pagedInDuckDB: boolean;
}

export interface LoadedFileTable {
  tableName: string;
  schema: ColumnSchema[];
  rowCount: number;
  loadMs: number;
  fileBytes: number;
  format: 'csv' | 'tsv' | 'json' | 'parquet';
  method: 'stream_handle';
  storageMode: 'view' | 'table';
  sourceFileCount?: number;
}

export interface ExtractedTable {
  tableName: string;
  columns: { name: string; label: string }[];
  rows: Record<string, string | number | boolean | null>[];
}

export interface QueryTableOptions {
  /** Override table name used in SQL queries */
  tableName?: string;
  /** Inject default omnibox DOM above the table if not already present */
  injectOmnibox?: boolean;
  /** Optional CSS selector for an existing input element */
  omniboxSelector?: string;
  /** Placeholder text for injected omnibox */
  placeholder?: string;
  /** Max rows rendered per DOM page (prevents freezing the browser on huge results) */
  maxRenderRows?: number;
  /** Automatically bind header click sorting via ORDER BY SQL */
  sortableHeaders?: boolean;
  /** Optional callback fired after each query executes */
  onQuery?: (result: QueryResult) => void;
  /** Optional callback fired when a SQL or load error occurs */
  onError?: (error: Error, sql: string) => void;
}

export interface QueryTableController {
  table: HTMLTableElement;
  tableName: string;
  rowCount: number;
  schema: ColumnSchema[];
  run: (sql: string) => Promise<QueryResult>;
  reset: () => Promise<QueryResult>;
  refresh: () => Promise<void>;
  getLastResult: () => QueryResult | null;
  exportCSV: () => string;
  destroy: () => void;
}

const NULL_TOKENS = new Set(['', 'null', 'NULL', 'N/A', 'n/a', 'NaN', '—', '–']);

/**
 * Quote a SQL identifier safely for DuckDB.
 */
export function quoteIdentifier(id: string): string {
  return `"${id.replace(/"/g, '""')}"`;
}

/**
 * Convert an HTML header string into a clean, valid SQL identifier.
 */
export function sanitizeIdentifier(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return `column_${fallbackIndex + 1}`;
  if (/^[0-9]/.test(cleaned)) return `col_${cleaned}`;
  return cleaned;
}

/**
 * Coerce a raw HTML cell string into a typed JS primitive or null.
 * Empty cells, explicit "null"/"NULL", dashes, and "N/A" become real SQL NULLs
 * so queries like `WHERE column2 IS NULL` work accurately.
 */
export function parseCellValue(raw: string): string | number | boolean | null {
  const trimmed = raw.trim();
  if (NULL_TOKENS.has(trimmed)) return null;

  const lower = trimmed.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;

  // Preserve leading-zero numeric codes (e.g., ZIP codes, IDs like "00412")
  if (/^0[0-9]+$/.test(trimmed)) return trimmed;

  // Clean comma-grouped numbers like "1,240.50" or currency "$13.80"
  const numericCandidate = trimmed.replace(/,/g, '');
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(numericCandidate)) {
    const num = Number(numericCandidate);
    if (Number.isFinite(num)) return num;
  }

  return trimmed;
}

/**
 * Extract structured header definitions and row objects from an HTML <table>.
 * This is the one-time DOM-to-JS extraction step required because DuckDB-Wasm
 * operates on columnar memory rather than directly querying DOM nodes.
 */
export function extractTableFromDOM(
  table: HTMLTableElement,
  overrideName?: string
): ExtractedTable {
  const rawName =
    overrideName ||
    table.dataset.tableName ||
    table.getAttribute('id') ||
    'data_table';
  const tableName = sanitizeIdentifier(rawName, 0);

  const headerCells = Array.from(table.querySelectorAll('thead tr th, thead tr td'));
  const bodyRows = Array.from(table.querySelectorAll('tbody tr')).filter(
    (tr) => !tr.classList.contains('qt-empty-row')
  );

  const seenNames = new Map<string, number>();
  const makeUnique = (base: string): string => {
    const count = seenNames.get(base) || 0;
    seenNames.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  };

  let columns: { name: string; label: string }[];

  if (headerCells.length > 0) {
    columns = headerCells.map((cell, i) => {
      const label = (cell.textContent || '').trim() || `Column ${i + 1}`;
      const explicitCol = cell.getAttribute('data-column');
      const base = explicitCol
        ? sanitizeIdentifier(explicitCol, i)
        : sanitizeIdentifier(label, i);
      return { name: makeUnique(base), label };
    });
  } else if (bodyRows.length > 0) {
    const firstRowCells = Array.from(bodyRows[0].querySelectorAll('td, th'));
    columns = firstRowCells.map((_, i) => ({
      name: makeUnique(`column${i + 1}`),
      label: `column${i + 1}`,
    }));
  } else {
    columns = [];
  }

  const rows: Record<string, string | number | boolean | null>[] = bodyRows.map((tr) => {
    const cells = Array.from(tr.querySelectorAll('td, th'));
    const obj: Record<string, string | number | boolean | null> = {};
    columns.forEach((col, i) => {
      const cell = cells[i];
      if (!cell) {
        obj[col.name] = null;
        return;
      }
      if (cell.hasAttribute('data-null')) {
        obj[col.name] = null;
        return;
      }
      const raw = cell.hasAttribute('data-value')
        ? cell.getAttribute('data-value') || ''
        : cell.textContent || '';
      obj[col.name] = parseCellValue(raw);
    });
    return obj;
  });

  return { tableName, columns, rows };
}

/**
 * Quote-aware SQL preprocessor that resolves the convenient placeholder
 * identifier `FROM table` / `JOIN table` (since `table` is a reserved SQL
 * keyword) to the real registered DuckDB table identifier, and expands
 * leading filter shorthand (`WHERE ...`, `ORDER BY ...`, `GROUP BY ...`, `LIMIT ...`).
 */
export function prepareSQL(rawSql: string, tableName: string): {
  executedSql: string;
  rewrittenAlias: boolean;
} {
  const trimmed = rawSql.trim().replace(/;+\s*$/, '');
  const quoted = quoteIdentifier(tableName);

  if (!trimmed) {
    return {
      executedSql: `SELECT * FROM ${quoted}`,
      rewrittenAlias: false,
    };
  }

  let sql = trimmed;
  let rewrittenAlias = false;

  // Support shorthand clauses like: WHERE reading <= 13.8 AND notes IS NULL
  if (/^(WHERE|ORDER\s+BY|GROUP\s+BY|LIMIT|HAVING)\b/i.test(sql)) {
    sql = `SELECT * FROM ${quoted} ${sql}`;
    rewrittenAlias = true;
    return { executedSql: sql, rewrittenAlias };
  }

  // Tokenize outside string literals and comments to safely rewrite FROM table / JOIN table
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      out += ch;
      if (ch === '\n') inLineComment = false;
      i++;
      continue;
    }
    if (inBlockComment) {
      out += ch;
      if (ch === '*' && next === '/') {
        out += '/';
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === "'" && next === "'") {
        out += "'";
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '"' && next === '"') {
        out += '"';
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }

    if (ch === '-' && next === '-') {
      out += '--';
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '/*';
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      out += ch;
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inDouble = true;
      i++;
      continue;
    }

    // Match standalone FROM table or JOIN table (case-insensitive)
    const rest = sql.slice(i);
    const match = rest.match(/^(FROM|JOIN)(\s+)(table)(?=\s|$|,|\)|;)/i);
    if (match && (i === 0 || !/[a-zA-Z0-9_]/.test(sql[i - 1]))) {
      out += `${match[1]}${match[2]}${quoted}`;
      rewrittenAlias = true;
      i += match[0].length;
      continue;
    }

    out += ch;
    i++;
  }

  return { executedSql: out, rewrittenAlias };
}

function isNumericArrowType(typeStr: string): boolean {
  const upper = typeStr.toUpperCase();
  return (
    upper.includes('INT') ||
    upper.includes('FLOAT') ||
    upper.includes('DOUBLE') ||
    upper.includes('DECIMAL') ||
    upper.includes('NUMERIC') ||
    upper.includes('HUGEINT') ||
    upper.includes('UBIGINT') ||
    upper.includes('REAL')
  );
}

function simplifyTypeLabel(typeStr: string): string {
  const upper = typeStr.toUpperCase();
  if (upper.startsWith('INT') || upper.startsWith('UINT') || upper === 'BIGINT') return upper;
  if (upper.startsWith('FLOAT64') || upper.startsWith('DOUBLE')) return 'DOUBLE';
  if (upper.startsWith('FLOAT32')) return 'FLOAT';
  if (upper.startsWith('UTF8') || upper.startsWith('LARGEUTF8') || upper.includes('VARCHAR')) return 'VARCHAR';
  if (upper.startsWith('BOOL')) return 'BOOLEAN';
  if (upper.includes('DATE')) return 'DATE';
  if (upper.includes('TIMESTAMP')) return 'TIMESTAMP';
  if (upper.includes('DECIMAL')) return 'DECIMAL';
  if (upper === 'NULL') return 'NULL';
  return upper;
}

function normalizeArrowValue(value: unknown, typeStr: string): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') {
    const asNum = Number(value);
    return Number.isSafeInteger(asNum) ? asNum : value.toString();
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    if (typeStr.toUpperCase().includes('DATE') && value > 100000) {
      return new Date(value).toISOString().slice(0, 10);
    }
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') return value;
  // Arrow Decimal/Struct/List fallback
  if (typeof value === 'object' && 'toJSON' in value && typeof (value as { toJSON: () => unknown }).toJSON === 'function') {
    const json = (value as { toJSON: () => unknown }).toJSON();
    return typeof json === 'string' || typeof json === 'number' || typeof json === 'boolean' || json === null
      ? json
      : JSON.stringify(json);
  }
  return String(value);
}

/**
 * Load an array of row objects into a named DuckDB-Wasm table using
 * `registerFileText` + `read_json_auto` so DuckDB infers exact SQL types
 * (BIGINT, DOUBLE, BOOLEAN, DATE, VARCHAR, etc.) across all rows.
 */
export async function loadRowsIntoDuckDB(
  tableName: string,
  columns: { name: string; label: string }[],
  rows: Record<string, string | number | boolean | null>[]
): Promise<{ schema: ColumnSchema[]; loadMs: number }> {
  const { db, conn } = await getDuckDBSession();
  const start = performance.now();
  const quoted = quoteIdentifier(tableName);

  if (rows.length === 0) {
    const colDefs = columns.length
      ? columns.map((c) => `${quoteIdentifier(c.name)} VARCHAR`).join(', ')
      : 'value VARCHAR';
    await conn.query(`CREATE OR REPLACE TABLE ${quoted} (${colDefs})`);
    return {
      schema: columns.map((c) => ({
        name: c.name,
        label: c.label,
        type: 'VARCHAR',
        isNumeric: false,
      })),
      loadMs: performance.now() - start,
    };
  }

  const fileName = `__qt_${tableName}_${Date.now()}.json`;
  const jsonText = JSON.stringify(rows);

  await db.registerFileText(fileName, jsonText);
  try {
    await conn.query(
      `CREATE OR REPLACE TABLE ${quoted} AS SELECT * FROM read_json_auto('${fileName}', sample_size=-1)`
    );
  } finally {
    try {
      await db.dropFile(fileName);
    } catch {
      // Ignore cleanup errors
    }
  }

  const descResult = await conn.query(`DESCRIBE ${quoted}`);
  const descRows = descResult.toArray();
  const labelMap = new Map(columns.map((c) => [c.name, c.label]));

  const schema: ColumnSchema[] = descRows.map((row) => {
    const name = String(row.column_name);
    const rawType = String(row.column_type);
    return {
      name,
      label: labelMap.get(name) || name,
      type: simplifyTypeLabel(rawType),
      isNumeric: isNumericArrowType(rawType),
    };
  });

  return { schema, loadMs: performance.now() - start };
}

/**
 * Execute a SQL query against DuckDB-Wasm and return normalized rows + schema.
 */
export async function executeDuckDBQuery(
  rawSql: string,
  tableName: string,
  labelMap?: Map<string, string>
): Promise<QueryResult> {
  const { conn } = await getDuckDBSession();
  const { executedSql, rewrittenAlias } = prepareSQL(rawSql, tableName);

  const start = performance.now();
  const arrowTable = await conn.query(executedSql);
  const durationMs = performance.now() - start;

  const fields = arrowTable.schema.fields;
  const columns: ColumnSchema[] = fields.map((field) => {
    const typeStr = field.type.toString();
    return {
      name: field.name,
      label: labelMap?.get(field.name) || field.name,
      type: simplifyTypeLabel(typeStr),
      isNumeric: isNumericArrowType(typeStr),
    };
  });

  const colVectors = fields.map((_, idx) => arrowTable.getChildAt(idx));
  const rowCount = arrowTable.numRows;
  const rows: (string | number | boolean | null)[][] = new Array(rowCount);

  for (let r = 0; r < rowCount; r++) {
    const rowArr = new Array<string | number | boolean | null>(fields.length);
    for (let c = 0; c < fields.length; c++) {
      const vec = colVectors[c];
      const val = vec ? vec.get(r) : null;
      rowArr[c] = normalizeArrowValue(val, fields[c].type.toString());
    }
    rows[r] = rowArr;
  }

  return {
    sql: rawSql.trim() || executedSql,
    executedSql,
    columns,
    rows,
    rowCount,
    durationMs,
    rewrittenAlias,
  };
}

const VIEWPORT_VIEW_NAME = '__qt_viewport';

function isViewableSelectSQL(sql: string): boolean {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (!trimmed) return false;
  // Exclude multi-statement SQL and non-SELECT statements
  if (trimmed.includes(';')) return false;
  if (!/^(SELECT|WITH|VALUES|FROM)\b/i.test(trimmed)) return false;
  return true;
}

function extractArrowRows(arrowTable: {
  schema: { fields: { name: string; type: { toString: () => string } }[] };
  numRows: number;
  getChildAt: (index: number) => { get: (row: number) => unknown } | null;
}, labelMap?: Map<string, string>): {
  columns: ColumnSchema[];
  rows: (string | number | boolean | null)[][];
} {
  const fields = arrowTable.schema.fields;
  const columns: ColumnSchema[] = fields.map((field) => {
    const typeStr = field.type.toString();
    return {
      name: field.name,
      label: labelMap?.get(field.name) || field.name,
      type: simplifyTypeLabel(typeStr),
      isNumeric: isNumericArrowType(typeStr),
    };
  });

  const colVectors = fields.map((_, idx) => arrowTable.getChildAt(idx));
  const rowCount = arrowTable.numRows;
  const rows: (string | number | boolean | null)[][] = new Array(rowCount);

  for (let r = 0; r < rowCount; r++) {
    const rowArr = new Array<string | number | boolean | null>(fields.length);
    for (let c = 0; c < fields.length; c++) {
      const vec = colVectors[c];
      const val = vec ? vec.get(r) : null;
      rowArr[c] = normalizeArrowValue(val, fields[c].type.toString());
    }
    rows[r] = rowArr;
  }

  return { columns, rows };
}

function detectFileFormat(fileName: string): LoadedFileTable['format'] {
  const lowerName = fileName.toLowerCase();
  if (lowerName.endsWith('.parquet')) return 'parquet';
  if (lowerName.endsWith('.tsv')) return 'tsv';
  if (lowerName.endsWith('.json') || lowerName.endsWith('.jsonl') || lowerName.endsWith('.ndjson')) {
    return 'json';
  }
  return 'csv';
}

function buildReaderExpr(format: LoadedFileTable['format'], paths: string[]): string {
  const quotedPaths = paths.map((p) => `'${p.replace(/'/g, "''")}'`);
  const target = quotedPaths.length === 1 ? quotedPaths[0] : `[${quotedPaths.join(', ')}]`;
  if (format === 'parquet') {
    return `read_parquet(${target})`;
  }
  if (format === 'tsv') {
    return `read_csv_auto(${target}, delim='\t', ignore_errors=true)`;
  }
  if (format === 'json') {
    return `read_json_auto(${target}, sample_size=-1)`;
  }
  return `read_csv_auto(${target}, ignore_errors=true)`;
}

const ZERO_COPY_VIEW_THRESHOLD_BYTES = 2 * 1024 * 1024;

// Keep track of virtual handles backing zero-copy views so we never drop an active handle
// while its view is still open, and cleanly replace older handles on re-registration.
const activeViewHandles = new Map<string, string[]>();

async function cleanupOldViewHandles(tableName: string): Promise<void> {
  const prev = activeViewHandles.get(tableName);
  if (!prev || prev.length === 0) return;
  const { db } = await getDuckDBSession();
  for (const h of prev) {
    try {
      await db.dropFile(h);
    } catch {
      // Ignore cleanup errors for already-dropped handles
    }
  }
  activeViewHandles.delete(tableName);
}

/**
 * Registers a browser File handle directly with DuckDB-Wasm (`BROWSER_FILEREADER`).
 * Uses a zero-copy `VIEW` for Parquet files and large CSV/TSV files (>= 2 MB) so
 * DuckDB pushes WHERE filters and column projections directly into file slices on disk.
 */
export async function loadFileIntoDuckDB(
  file: File,
  overrideTableName?: string,
  options: { storageMode?: 'auto' | 'view' | 'table' } = {}
): Promise<LoadedFileTable> {
  const { db, conn } = await getDuckDBSession();
  const start = performance.now();

  const baseName = overrideTableName || file.name.replace(/\.[^.]+$/, '') || 'streamed_data';
  const tableName = sanitizeIdentifier(baseName, 0);
  const quoted = quoteIdentifier(tableName);
  const format = detectFileFormat(file.name);
  const requestedMode = options.storageMode ?? 'auto';
  const useZeroCopyView =
    requestedMode === 'view' ||
    (requestedMode === 'auto' &&
      (format === 'parquet' ||
        ((format === 'csv' || format === 'tsv') && file.size >= ZERO_COPY_VIEW_THRESHOLD_BYTES)));

  await cleanupOldViewHandles(tableName);

  const ext = format;
  const virtualName = `__qt_stream_${tableName}_${Date.now()}.${ext}`;

  await db.registerFileHandle(
    virtualName,
    file,
    duckdb.DuckDBDataProtocol.BROWSER_FILEREADER,
    true
  );

  const readerExpr = buildReaderExpr(format, [virtualName]);
  let storageMode: 'view' | 'table' = 'table';

  try {
    if (useZeroCopyView) {
      // Drop any conflicting TABLE before creating a VIEW of the same name
      await conn.query(`DROP TABLE IF EXISTS ${quoted}`);
      await conn.query(`CREATE OR REPLACE VIEW ${quoted} AS SELECT * FROM ${readerExpr}`);
      storageMode = 'view';
      activeViewHandles.set(tableName, [virtualName]);
    } else {
      await conn.query(`DROP VIEW IF EXISTS ${quoted}`);
      await conn.query(`CREATE OR REPLACE TABLE ${quoted} AS SELECT * FROM ${readerExpr}`);
      storageMode = 'table';
    }
  } catch (err) {
    // Release handle immediately on failure
    try {
      await db.dropFile(virtualName);
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  } finally {
    if (storageMode === 'table') {
      try {
        await db.dropFile(virtualName);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  const descResult = await conn.query(`DESCRIBE ${quoted}`);
  const descRows = descResult.toArray();
  const schema: ColumnSchema[] = descRows.map((row) => {
    const name = String(row.column_name);
    const rawType = String(row.column_type);
    return {
      name,
      label: name,
      type: simplifyTypeLabel(rawType),
      isNumeric: isNumericArrowType(rawType),
    };
  });

  const countRes = await conn.query(`SELECT COUNT(*) AS n FROM ${quoted}`);
  const rowCount = Number(countRes.toArray()[0]?.n ?? 0);

  return {
    tableName,
    schema,
    rowCount,
    loadMs: performance.now() - start,
    fileBytes: file.size,
    format,
    method: 'stream_handle',
    storageMode,
    sourceFileCount: 1,
  };
}

/**
 * Registers multiple matching-format shard files (e.g., jan.csv, feb.csv, mar.csv
 * or Parquet partitions) and reads them in ONE streaming DuckDB batch union pass.
 */
export async function loadFilesBatchUnionIntoDuckDB(
  files: File[],
  overrideTableName?: string
): Promise<LoadedFileTable> {
  if (files.length === 0) {
    throw new Error('No files supplied for batch union.');
  }
  if (files.length === 1) {
    return loadFileIntoDuckDB(files[0], overrideTableName);
  }

  const { db, conn } = await getDuckDBSession();
  const start = performance.now();
  const format = detectFileFormat(files[0].name);
  const baseName =
    overrideTableName ||
    `${files[0].name.replace(/\.[^.]+$/, '').replace(/[_-]?\d+$/, '') || 'batch'}_union`;
  const tableName = sanitizeIdentifier(baseName, 0);
  const quoted = quoteIdentifier(tableName);

  await cleanupOldViewHandles(tableName);

  const virtualNames: string[] = [];
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const useZeroCopyView = format === 'parquet' || (format !== 'json' && totalBytes >= ZERO_COPY_VIEW_THRESHOLD_BYTES);

  try {
    for (let i = 0; i < files.length; i++) {
      const vName = `__qt_batch_${tableName}_${Date.now()}_${i}.${format}`;
      await db.registerFileHandle(
        vName,
        files[i],
        duckdb.DuckDBDataProtocol.BROWSER_FILEREADER,
        true
      );
      virtualNames.push(vName);
    }

    const readerExpr = buildReaderExpr(format, virtualNames);
    if (useZeroCopyView) {
      await conn.query(`DROP TABLE IF EXISTS ${quoted}`);
      await conn.query(`CREATE OR REPLACE VIEW ${quoted} AS SELECT * FROM ${readerExpr}`);
      activeViewHandles.set(tableName, virtualNames);
    } else {
      await conn.query(`DROP VIEW IF EXISTS ${quoted}`);
      await conn.query(`CREATE OR REPLACE TABLE ${quoted} AS SELECT * FROM ${readerExpr}`);
    }
  } catch (err) {
    for (const vName of virtualNames) {
      try {
        await db.dropFile(vName);
      } catch {
        // Ignore cleanup errors
      }
    }
    throw err;
  } finally {
    if (!useZeroCopyView) {
      for (const vName of virtualNames) {
        try {
          await db.dropFile(vName);
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  }

  const descResult = await conn.query(`DESCRIBE ${quoted}`);
  const schema: ColumnSchema[] = descResult.toArray().map((row) => {
    const name = String(row.column_name);
    const rawType = String(row.column_type);
    return {
      name,
      label: name,
      type: simplifyTypeLabel(rawType),
      isNumeric: isNumericArrowType(rawType),
    };
  });

  const countRes = await conn.query(`SELECT COUNT(*) AS n FROM ${quoted}`);
  const rowCount = Number(countRes.toArray()[0]?.n ?? 0);

  return {
    tableName,
    schema,
    rowCount,
    loadMs: performance.now() - start,
    fileBytes: totalBytes,
    format,
    method: 'stream_handle',
    storageMode: useZeroCopyView ? 'view' : 'table',
    sourceFileCount: files.length,
  };
}

/**
 * Executes a SQL query backed by a DuckDB temporary view so only the active
 * viewport slice (`LIMIT pageSize OFFSET page * pageSize`) is ever materialized
 * into JavaScript memory — keeping 250k+ row renders nearly instant.
 */
export async function executePagedDuckDBQuery(
  rawSql: string,
  tableName: string,
  pageSize: number,
  page = 0,
  labelMap?: Map<string, string>
): Promise<PagedQueryResult> {
  const { conn } = await getDuckDBSession();
  const { executedSql, rewrittenAlias } = prepareSQL(rawSql, tableName);

  if (!isViewableSelectSQL(executedSql)) {
    const direct = await executeDuckDBQuery(rawSql, tableName, labelMap);
    return {
      ...direct,
      page: 0,
      pageSize: Math.max(pageSize, direct.rowCount),
      pagedInDuckDB: false,
    };
  }

  const start = performance.now();
  try {
    await conn.query(`CREATE OR REPLACE TEMP VIEW ${VIEWPORT_VIEW_NAME} AS ${executedSql}`);
    const countRes = await conn.query(`SELECT COUNT(*) AS n FROM ${VIEWPORT_VIEW_NAME}`);
    const totalRowCount = Number(countRes.toArray()[0]?.n ?? 0);

    const totalPages = Math.max(1, Math.ceil(totalRowCount / pageSize));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const offset = safePage * pageSize;

    const sliceTable = await conn.query(
      `SELECT * FROM ${VIEWPORT_VIEW_NAME} LIMIT ${pageSize} OFFSET ${offset}`
    );
    const { columns, rows } = extractArrowRows(sliceTable, labelMap);
    const durationMs = performance.now() - start;

    return {
      sql: rawSql.trim() || executedSql,
      executedSql,
      columns,
      rows,
      rowCount: totalRowCount,
      durationMs,
      rewrittenAlias,
      page: safePage,
      pageSize,
      pagedInDuckDB: true,
    };
  } catch {
    // Fallback for valid DuckDB statements that cannot be wrapped inside a VIEW (e.g. PRAGMA/CTE edge cases)
    const direct = await executeDuckDBQuery(rawSql, tableName, labelMap);
    return {
      ...direct,
      page: 0,
      pageSize: Math.max(pageSize, direct.rowCount),
      pagedInDuckDB: false,
    };
  }
}

/**
 * Fetches a single page slice from the active DuckDB viewport view without
 * re-running COUNT(*) or materializing the full result set in JavaScript.
 */
export async function fetchViewportPage(
  page: number,
  pageSize: number,
  labelMap?: Map<string, string>
): Promise<{
  columns: ColumnSchema[];
  rows: (string | number | boolean | null)[][];
  durationMs: number;
}> {
  const { conn } = await getDuckDBSession();
  const offset = Math.max(0, page) * pageSize;
  const start = performance.now();
  const sliceTable = await conn.query(
    `SELECT * FROM ${VIEWPORT_VIEW_NAME} LIMIT ${pageSize} OFFSET ${offset}`
  );
  const { columns, rows } = extractArrowRows(sliceTable, labelMap);
  return {
    columns,
    rows,
    durationMs: performance.now() - start,
  };
}

/**
 * Exports the active DuckDB viewport view natively inside C++/Wasm using `COPY ... TO`
 * so CSV, NDJSON, and compressed Parquet exports never concatenate giant JS strings.
 */
export async function exportViewportNative(
  format: 'csv' | 'parquet' | 'ndjson'
): Promise<{
  blob: Blob;
  extension: string;
  byteLength: number;
  durationMs: number;
}> {
  const { db, conn } = await getDuckDBSession();
  const start = performance.now();
  const ext = format === 'parquet' ? 'parquet' : format === 'ndjson' ? 'ndjson' : 'csv';
  const outName = `__qt_export_${Date.now()}.${ext}`;
  const safeOut = outName.replace(/'/g, "''");

  const copyClause =
    format === 'parquet'
      ? `(FORMAT PARQUET, COMPRESSION ZSTD)`
      : format === 'ndjson'
        ? `(FORMAT JSON)`
        : `(FORMAT CSV, HEADER)`;

  try {
    await conn.query(`COPY (SELECT * FROM ${VIEWPORT_VIEW_NAME}) TO '${safeOut}' ${copyClause}`);
    const buffer = await db.copyFileToBuffer(outName);
    const copyBytes = new Uint8Array(buffer.byteLength);
    copyBytes.set(buffer);
    const mime =
      format === 'parquet'
        ? 'application/octet-stream'
        : format === 'ndjson'
          ? 'application/x-ndjson;charset=utf-8'
          : 'text/csv;charset=utf-8';
    return {
      blob: new Blob([copyBytes], { type: mime }),
      extension: ext,
      byteLength: copyBytes.byteLength,
      durationMs: performance.now() - start,
    };
  } finally {
    try {
      await db.dropFile(outName);
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Streams rows from the active DuckDB viewport view via Arrow record batches
 * into Blob chunks (zero single-string join doubling in V8).
 */
export async function exportViewportToCSV(maxRows = 250000): Promise<{
  csv: string;
  exportedRows: number;
}> {
  const { conn } = await getDuckDBSession();
  const escape = (val: string | number | boolean | null): string => {
    if (val === null || val === undefined) return '';
    const s = String(val);
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const parts: string[] = [];
  let headerWritten = false;
  let exportedRows = 0;

  const reader = await conn.send(`SELECT * FROM ${VIEWPORT_VIEW_NAME} LIMIT ${maxRows}`);
  for await (const batch of reader) {
    const fields = batch.schema.fields;
    if (!headerWritten) {
      parts.push(fields.map((f) => escape(f.name)).join(',') + '\n');
      headerWritten = true;
    }
    const vectors = fields.map((_, idx) => batch.getChildAt(idx));
    const chunkLines = new Array<string>(batch.numRows);
    for (let r = 0; r < batch.numRows; r++) {
      const cells = new Array<string>(fields.length);
      for (let c = 0; c < fields.length; c++) {
        const val = vectors[c] ? vectors[c]!.get(r) : null;
        cells[c] = escape(normalizeArrowValue(val, fields[c].type.toString()));
      }
      chunkLines[r] = cells.join(',');
      exportedRows++;
    }
    parts.push(chunkLines.join('\n') + '\n');
  }

  return { csv: parts.join(''), exportedRows };
}

/**
 * Generates a synthetic high-row-count table natively inside DuckDB-Wasm
 * (zero JS array allocation) for testing streaming viewport paging on 100k rows.
 */
export async function loadSyntheticLargeTableInDuckDB(
  tableName = 'telemetry_100k',
  rowCount = 100000
): Promise<{
  tableName: string;
  schema: ColumnSchema[];
  rowCount: number;
  loadMs: number;
}> {
  const { conn } = await getDuckDBSession();
  const quoted = quoteIdentifier(tableName);
  const start = performance.now();

  await conn.query(`
    CREATE OR REPLACE TABLE ${quoted} AS
    SELECT
      i AS row_id,
      TIMESTAMP '2026-12-01 00:00:00' + to_minutes(i) AS recorded_at,
      ['north', 'south', 'east', 'west'][1 + (i % 4)] AS region,
      ['nominal', 'warning', 'alert'][1 + (CASE WHEN i % 37 = 0 THEN 2 WHEN i % 11 = 0 THEN 1 ELSE 0 END)] AS status,
      ROUND(14.0 + 6.5 * SIN(2 * PI() * i / 1440.0) + (i % 17) * 0.25, 2) AS temperature,
      ROUND(45.0 + 12.0 * COS(2 * PI() * i / 720.0) + (i % 13) * 0.3, 2) AS humidity_pct,
      CASE WHEN i % 9 = 0 THEN NULL ELSE 'cal-' || CAST(i % 40 AS VARCHAR) END AS calibration_note
    FROM range(${rowCount}) AS t(i)
  `);

  const descResult = await conn.query(`DESCRIBE ${quoted}`);
  const schema: ColumnSchema[] = descResult.toArray().map((row) => {
    const name = String(row.column_name);
    const rawType = String(row.column_type);
    return {
      name,
      label: name,
      type: simplifyTypeLabel(rawType),
      isNumeric: isNumericArrowType(rawType),
    };
  });

  return {
    tableName,
    schema,
    rowCount,
    loadMs: performance.now() - start,
  };
}

/**
 * Convert a QueryResult into an RFC-4180 CSV string for download.
 */
export function queryResultToCSV(result: QueryResult): string {
  const escape = (val: string | number | boolean | null): string => {
    if (val === null || val === undefined) return '';
    const s = String(val);
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const header = result.columns.map((c) => escape(c.name)).join(',');
  const body = result.rows.map((row) => row.map(escape).join(','));
  return [header, ...body].join('\n');
}

/**
 * Render a QueryResult back into a target HTML <table> using safe DOM APIs.
 */
export function renderResultToTable(
  table: HTMLTableElement,
  result: QueryResult,
  maxRenderRows = 500
): void {
  let thead = table.querySelector('thead');
  if (!thead) {
    thead = document.createElement('thead');
    table.appendChild(thead);
  }
  thead.textContent = '';

  const headerTr = document.createElement('tr');
  result.columns.forEach((col) => {
    const th = document.createElement('th');
    th.textContent = col.label;
    th.setAttribute('data-column', col.name);
    th.setAttribute('data-type', col.type);
    if (col.isNumeric) {
      th.style.textAlign = 'right';
    }
    headerTr.appendChild(th);
  });
  thead.appendChild(headerTr);

  let tbody = table.querySelector('tbody');
  if (!tbody) {
    tbody = document.createElement('tbody');
    table.appendChild(tbody);
  }
  tbody.textContent = '';

  if (result.rows.length === 0) {
    const emptyTr = document.createElement('tr');
    emptyTr.className = 'qt-empty-row';
    const td = document.createElement('td');
    td.colSpan = Math.max(1, result.columns.length);
    td.textContent = 'No rows matched your SQL query.';
    emptyTr.appendChild(td);
    tbody.appendChild(emptyTr);
    return;
  }

  const fragment = document.createDocumentFragment();
  const limit = Math.min(result.rows.length, maxRenderRows);

  for (let r = 0; r < limit; r++) {
    const tr = document.createElement('tr');
    const rowData = result.rows[r];
    for (let c = 0; c < result.columns.length; c++) {
      const td = document.createElement('td');
      const val = rowData[c];
      const col = result.columns[c];
      if (val === null) {
        td.textContent = 'null';
        td.className = 'qt-null-cell';
        td.setAttribute('data-null', 'true');
      } else {
        td.textContent = String(val);
      }
      if (col.isNumeric) {
        td.style.textAlign = 'right';
        td.style.fontVariantNumeric = 'tabular-nums';
      }
      tr.appendChild(td);
    }
    fragment.appendChild(tr);
  }

  tbody.appendChild(fragment);
}

/**
 * Attach the DuckDB-Wasm query engine to a single `<table data-action="query-table">`.
 * Works as a standalone imperative DOM module with zero framework dependency.
 */
export async function attachQueryTable(
  table: HTMLTableElement,
  options: QueryTableOptions = {}
): Promise<QueryTableController> {
  const maxRenderRows = options.maxRenderRows ?? (Number(table.dataset.pageSize) || 500);
  const extracted = extractTableFromDOM(table, options.tableName);
  const labelMap = new Map(extracted.columns.map((c) => [c.name, c.label]));

  const { schema } = await loadRowsIntoDuckDB(
    extracted.tableName,
    extracted.columns,
    extracted.rows
  );

  let currentSchema = schema;
  let totalRows = extracted.rows.length;
  let lastResult: QueryResult | null = null;
  let injectedWrapper: HTMLElement | null = null;
  let errorEl: HTMLElement | null = null;
  let metaEl: HTMLElement | null = null;
  let inputEl: HTMLInputElement | null = null;
  let boundRunListener: ((e: Event) => void) | null = null;

  const updateMeta = (res: QueryResult) => {
    if (!metaEl) return;
    const shown = Math.min(res.rowCount, maxRenderRows);
    const truncated = res.rowCount > maxRenderRows ? ` (showing ${shown.toLocaleString()})` : '';
    metaEl.textContent = `${extracted.tableName} · ${res.rowCount.toLocaleString()} row${res.rowCount === 1 ? '' : 's'}${truncated} · ${res.durationMs.toFixed(1)} ms`;
  };

  const showError = (err: Error) => {
    if (errorEl) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  };

  const clearError = () => {
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
  };

  const run = async (sql: string): Promise<QueryResult> => {
    clearError();
    try {
      const result = await executeDuckDBQuery(sql, extracted.tableName, labelMap);
      lastResult = result;
      renderResultToTable(table, result, maxRenderRows);
      updateMeta(result);
      options.onQuery?.(result);
      table.dispatchEvent(new CustomEvent('qt:query', { detail: result, bubbles: true }));
      return result;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      showError(error);
      options.onError?.(error, sql);
      table.dispatchEvent(new CustomEvent('qt:error', { detail: { error, sql }, bubbles: true }));
      throw error;
    }
  };

  const reset = async (): Promise<QueryResult> => {
    const defaultSql = `SELECT * FROM ${quoteIdentifier(extracted.tableName)}`;
    if (inputEl) inputEl.value = defaultSql;
    return run(defaultSql);
  };

  const refresh = async (): Promise<void> => {
    const next = extractTableFromDOM(table, options.tableName);
    const reloaded = await loadRowsIntoDuckDB(extracted.tableName, next.columns, next.rows);
    currentSchema = reloaded.schema;
    totalRows = next.rows.length;
    await reset();
  };

  // Inject clean standalone omnibox if requested
  if (options.injectOmnibox !== false && !options.omniboxSelector && !table.dataset.omnibox) {
    injectedWrapper = document.createElement('div');
    injectedWrapper.className = 'qt-omnibox-wrapper';

    const bar = document.createElement('form');
    bar.className = 'qt-omnibox-bar';

    inputEl = document.createElement('input');
    inputEl.type = 'text';
    inputEl.className = 'qt-omnibox-input';
    inputEl.spellcheck = false;
    inputEl.setAttribute('aria-label', `SQL query for table ${extracted.tableName}`);
    inputEl.placeholder =
      options.placeholder ||
      table.dataset.placeholder ||
      `SELECT * FROM table WHERE ...`;
    inputEl.value = `SELECT * FROM table`;

    const runBtn = document.createElement('button');
    runBtn.type = 'submit';
    runBtn.className = 'qt-omnibox-btn qt-omnibox-btn-primary';
    runBtn.textContent = 'Run SQL';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'qt-omnibox-btn qt-omnibox-btn-secondary';
    resetBtn.textContent = 'Reset';
    resetBtn.addEventListener('click', () => {
      void reset();
    });

    bar.appendChild(inputEl);
    bar.appendChild(runBtn);
    bar.appendChild(resetBtn);

    metaEl = document.createElement('div');
    metaEl.className = 'qt-omnibox-meta';
    metaEl.textContent = `${extracted.tableName} · ${totalRows.toLocaleString()} rows loaded in DuckDB-Wasm`;

    errorEl = document.createElement('div');
    errorEl.className = 'qt-omnibox-error';
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;

    injectedWrapper.appendChild(bar);
    injectedWrapper.appendChild(metaEl);
    injectedWrapper.appendChild(errorEl);

    table.parentNode?.insertBefore(injectedWrapper, table);

    boundRunListener = (e: Event) => {
      e.preventDefault();
      if (inputEl) {
        run(inputEl.value).catch(() => {
          // Error is already surfaced in errorEl
        });
      }
    };
    bar.addEventListener('submit', boundRunListener);
  } else {
    const selector = options.omniboxSelector || table.dataset.omnibox;
    if (selector) {
      const target = document.querySelector<HTMLInputElement>(selector);
      if (target) {
        inputEl = target;
        boundRunListener = (e: Event) => {
          const ke = e as KeyboardEvent;
          if (ke.key === 'Enter') {
            ke.preventDefault();
            run(target.value).catch(() => {});
          }
        };
        target.addEventListener('keydown', boundRunListener);
      }
    }
  }

  table.dataset.qtReady = 'true';
  table.dispatchEvent(
    new CustomEvent('qt:ready', {
      detail: { tableName: extracted.tableName, rowCount: totalRows, schema: currentSchema },
      bubbles: true,
    })
  );

  return {
    table,
    tableName: extracted.tableName,
    rowCount: totalRows,
    schema: currentSchema,
    run,
    reset,
    refresh,
    getLastResult: () => lastResult,
    exportCSV: () => (lastResult ? queryResultToCSV(lastResult) : ''),
    destroy: () => {
      if (injectedWrapper && injectedWrapper.parentNode) {
        injectedWrapper.parentNode.removeChild(injectedWrapper);
      }
      if (inputEl && boundRunListener) {
        inputEl.removeEventListener('keydown', boundRunListener);
      }
      delete table.dataset.qtReady;
    },
  };
}

/**
 * Auto-discover and upgrade every `<table data-action="query-table">` in a DOM subtree.
 */
export async function initQueryTables(
  root: ParentNode = document,
  options: QueryTableOptions = {}
): Promise<QueryTableController[]> {
  const tables = Array.from(
    root.querySelectorAll<HTMLTableElement>('table[data-action="query-table"]')
  ).filter((t) => t.dataset.qtReady !== 'true');

  return Promise.all(tables.map((t) => attachQueryTable(t, options)));
}
