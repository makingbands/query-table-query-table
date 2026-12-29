import { parseCellValue, sanitizeIdentifier } from './queryTable';

export interface ParsedCSV {
  columns: { key: string; label: string }[];
  rows: (string | number | boolean | null)[][];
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

  const headerRow = nonEmpty[0];
  const seen = new Map<string, number>();
  const columns = headerRow.map((h, i) => {
    const label = h.trim() || `column_${i + 1}`;
    const base = sanitizeIdentifier(label, i);
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}_${count + 1}`, label };
  });

  const rows = nonEmpty.slice(1).map((r) =>
    columns.map((_, i) => parseCellValue(r[i] ?? ''))
  );

  return { columns, rows };
}
