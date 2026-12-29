import { parseCellValue, sanitizeIdentifier } from './queryTable';

export interface ParsedCSV {
  columns: { key: string; label: string }[];
  rows: (string | number | boolean | null)[][];
}

export type DataFileFormat = 'csv' | 'tsv' | 'json' | 'ndjson';

export interface ParsedDatasetPayload extends ParsedCSV {
  format: DataFileFormat;
  suggestedTableName: string;
}

function makeUniqueColumns(rawLabels: string[]): { key: string; label: string }[] {
  const seen = new Map<string, number>();
  return rawLabels.map((h, i) => {
    const label = String(h || '').trim() || `column_${i + 1}`;
    const base = sanitizeIdentifier(label, i);
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}_${count + 1}`, label };
  });
}

function coerceJsonValue(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return parseCellValue(value);
  return JSON.stringify(value);
}

/**
 * RFC-4180 compliant CSV/TSV parser that runs locally in the browser.
 */
export function parseDelimitedText(text: string): ParsedCSV {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) {
    return { columns: [], rows: [] };
  }

  const firstLine = normalized.split('\n')[0] || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const delimiter = tabCount > commaCount ? '\t' : ',';

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      matrix.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  matrix.push(row);

  const nonEmpty = matrix.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmpty.length === 0) {
    return { columns: [], rows: [] };
  }

  const columns = makeUniqueColumns(nonEmpty[0]);
  const rows = nonEmpty.slice(1).map((r) =>
    columns.map((_, i) => parseCellValue(r[i] ?? ''))
  );

  return { columns, rows };
}

function rowsFromObjectArray(records: Record<string, unknown>[]): ParsedCSV {
  const orderedKeys: string[] = [];
  const keySet = new Set<string>();
  records.forEach((rec) => {
    Object.keys(rec).forEach((k) => {
      if (!keySet.has(k)) {
        keySet.add(k);
        orderedKeys.push(k);
      }
    });
  });

  if (orderedKeys.length === 0) {
    return { columns: [], rows: [] };
  }

  const columns = makeUniqueColumns(orderedKeys);
  const rows = records.map((rec) =>
    orderedKeys.map((k) => coerceJsonValue(rec[k]))
  );
  return { columns, rows };
}

/**
 * Parses JSON (array of objects, wrapped `{ data/rows/items: [...] }`, array of arrays,
 * single object) or NDJSON/JSONL into tabular columns and typed row arrays.
 */
export function parseJsonText(text: string): ParsedCSV & { format: 'json' | 'ndjson' } {
  const trimmed = text.trim();
  if (!trimmed) {
    return { columns: [], rows: [], format: 'json' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Attempt NDJSON / JSONL (one JSON value per line)
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      throw new Error('JSON file is empty.');
    }
    const items: Record<string, unknown>[] = [];
    for (let i = 0; i < lines.length; i++) {
      try {
        const obj = JSON.parse(lines[i]);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          items.push(obj as Record<string, unknown>);
        } else {
          throw new Error(`Line ${i + 1} is not a JSON object.`);
        }
      } catch (err) {
        throw new Error(
          `Invalid JSON syntax on line ${i + 1}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    return { ...rowsFromObjectArray(items), format: 'ndjson' };
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { columns: [], rows: [], format: 'json' };
    }
    if (Array.isArray(parsed[0])) {
      const matrix = parsed as unknown[][];
      const columns = makeUniqueColumns(matrix[0].map((v, i) => (v == null ? `column_${i + 1}` : String(v))));
      const rows = matrix.slice(1).map((r) => columns.map((_, i) => coerceJsonValue(r[i])));
      return { columns, rows, format: 'json' };
    }
    if (parsed[0] && typeof parsed[0] === 'object') {
      const objs = parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)));
      return { ...rowsFromObjectArray(objs), format: 'json' };
    }
    // Primitive array fallback (single column "value")
    return {
      columns: [{ key: 'value', label: 'value' }],
      rows: parsed.map((v) => [coerceJsonValue(v)]),
      format: 'json',
    };
  }

  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    // Check common wrapper keys containing an array of objects (e.g. { data: [...] }, { rows: [...] })
    const preferredKeys = ['data', 'rows', 'items', 'records', 'results'];
    const arrayKey =
      preferredKeys.find((k) => Array.isArray(obj[k]) && (obj[k] as unknown[]).length > 0) ||
      Object.keys(obj).find(
        (k) =>
          Array.isArray(obj[k]) &&
          (obj[k] as unknown[]).length > 0 &&
          typeof (obj[k] as unknown[])[0] === 'object'
      );

    if (arrayKey) {
      const arr = obj[arrayKey] as unknown[];
      if (arr[0] && typeof arr[0] === 'object' && !Array.isArray(arr[0])) {
        const objs = arr.filter(
          (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x))
        );
        return { ...rowsFromObjectArray(objs), format: 'json' };
      }
    }

    // Single flat JSON object -> 1-row table
    return { ...rowsFromObjectArray([obj]), format: 'json' };
  }

  throw new Error('Unsupported JSON structure. Expected an array of objects or NDJSON rows.');
}

/**
 * Auto-detects format from filename/content and parses CSV, TSV, JSON, or NDJSON.
 */
export function parseDataInput(rawText: string, fileName?: string): ParsedDatasetPayload {
  const lowerName = (fileName || '').toLowerCase();
  const baseName = fileName ? fileName.replace(/\.[^.]+$/, '') : 'dropped_data';
  const suggestedTableName = sanitizeIdentifier(baseName, 0);
  const trimmed = rawText.trim();

  if (!trimmed) {
    throw new Error('File or input is empty.');
  }

  const looksJson =
    lowerName.endsWith('.json') ||
    lowerName.endsWith('.jsonl') ||
    lowerName.endsWith('.ndjson') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('{');

  if (looksJson) {
    const res = parseJsonText(trimmed);
    return {
      columns: res.columns,
      rows: res.rows,
      format: res.format,
      suggestedTableName,
    };
  }

  const firstLine = trimmed.split(/\r?\n/)[0] || '';
  const isTsv =
    lowerName.endsWith('.tsv') ||
    (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length;

  const res = parseDelimitedText(trimmed);
  return {
    columns: res.columns,
    rows: res.rows,
    format: isTsv ? 'tsv' : 'csv',
    suggestedTableName,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Serializes table columns and rows into a clean, drop-in HTML
 * `<table data-action="query-table">` snippet ready to paste into any page.
 */
export function generateQueryTableHTML(
  tableName: string,
  columns: { label: string }[],
  rows: (string | number | boolean | null)[][],
  maxRows = 250
): string {
  const headerCells = columns
    .map((c) => `      <th>${escapeHtml(c.label)}</th>`)
    .join('\n');

  const bodyRows = rows.slice(0, maxRows).map((row) => {
    const tds = columns
      .map((_, i) => {
        const val = row[i];
        return `      <td>${val === null || val === undefined ? '' : escapeHtml(String(val))}</td>`;
      })
      .join('\n');
    return `    <tr>\n${tds}\n    </tr>`;
  });

  return `<table data-action="query-table" data-table-name="${escapeHtml(tableName)}">\n  <thead>\n    <tr>\n${headerCells}\n    </tr>\n  </thead>\n  <tbody>\n${bodyRows.join('\n')}\n  </tbody>\n</table>`;
}
