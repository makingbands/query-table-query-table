/**
 * Self-contained standalone vanilla ES module source that users can download
 * as `omnibox-sql.js` and drop into any static HTML page with zero build step.
 */
export const STANDALONE_MODULE_SOURCE = `/**
 * omnibox-sql.js — Drop-in HTML table SQL engine powered by DuckDB-Wasm
 * Usage:
 *   <table data-action="query-table" data-table-name="sensors">...</table>
 *   <script type="module" src="./omnibox-sql.js"></script>
 */
import * as duckdb from 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.33.1-dev57.0/+esm';

const NULL_TOKENS = new Set(['', 'null', 'NULL', 'N/A', 'n/a', 'NaN', '—', '–']);
let sessionPromise = null;

async function getDuckDB() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const bundles = duckdb.getJsDelivrBundles();
      const bundle = await duckdb.selectBundle(bundles);
      const workerUrl = URL.createObjectURL(
        new Blob([\`importScripts("\${bundle.mainWorker}");\`], { type: 'text/javascript' })
      );
      const worker = new Worker(workerUrl);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      URL.revokeObjectURL(workerUrl);
      const conn = await db.connect();
      return { db, conn };
    })();
  }
  return sessionPromise;
}

function quoteId(id) {
  return \`"\${String(id).replace(/"/g, '""')}"\`;
}

function sanitizeId(raw, index = 0) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return \`column_\${index + 1}\`;
  return /^[0-9]/.test(cleaned) ? \`col_\${cleaned}\` : cleaned;
}

function parseCell(raw) {
  const s = String(raw || '').trim();
  if (NULL_TOKENS.has(s)) return null;
  if (s.toLowerCase() === 'true') return true;
  if (s.toLowerCase() === 'false') return false;
  if (/^0[0-9]+$/.test(s)) return s;
  const numCandidate = s.replace(/,/g, '');
  if (/^-?(?:\\d+\\.?\\d*|\\.\\d+)$/.test(numCandidate)) {
    const n = Number(numCandidate);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function extractTable(table) {
  const tableName = sanitizeId(table.dataset.tableName || table.id || 'data_table');
  const ths = Array.from(table.querySelectorAll('thead tr th, thead tr td'));
  const trs = Array.from(table.querySelectorAll('tbody tr'));
  const seen = new Map();
  const unique = (base) => {
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return n === 0 ? base : \`\${base}_\${n + 1}\`;
  };

  const columns = ths.length
    ? ths.map((th, i) => ({
        name: unique(sanitizeId(th.dataset.column || th.textContent, i)),
        label: (th.textContent || '').trim() || \`Column \${i + 1}\`,
      }))
    : trs[0]
      ? Array.from(trs[0].querySelectorAll('td, th')).map((_, i) => ({
          name: unique(\`column\${i + 1}\`),
          label: \`column\${i + 1}\`,
        }))
      : [];

  const rows = trs.map((tr) => {
    const cells = Array.from(tr.querySelectorAll('td, th'));
    const obj = {};
    columns.forEach((col, i) => {
      const cell = cells[i];
      obj[col.name] = cell ? parseCell(cell.dataset.value ?? cell.textContent) : null;
    });
    return obj;
  });

  return { tableName, columns, rows };
}

function rewriteSQL(rawSql, tableName) {
  const trimmed = String(rawSql || '').trim().replace(/;+\\s*$/, '');
  const quoted = quoteId(tableName);
  if (!trimmed) return \`SELECT * FROM \${quoted}\`;
  if (/^(WHERE|ORDER\\s+BY|GROUP\\s+BY|LIMIT|HAVING)\\b/i.test(trimmed)) {
    return \`SELECT * FROM \${quoted} \${trimmed}\`;
  }
  return trimmed.replace(/\\b(FROM|JOIN)(\\s+)(table)(?=\\s|$|,|\\)|;)/gi, (_, kw, sp) => \`\${kw}\${sp}\${quoted}\`);
}

function renderRows(table, arrowTable, maxRows = 500) {
  const fields = arrowTable.schema.fields;
  const thead = table.querySelector('thead') || table.appendChild(document.createElement('thead'));
  thead.textContent = '';
  const headRow = document.createElement('tr');
  fields.forEach((f) => {
    const th = document.createElement('th');
    th.textContent = f.name;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  const tbody = table.querySelector('tbody') || table.appendChild(document.createElement('tbody'));
  tbody.textContent = '';
  if (arrowTable.numRows === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = Math.max(1, fields.length);
    td.textContent = 'No rows matched your SQL query.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const frag = document.createDocumentFragment();
  const limit = Math.min(arrowTable.numRows, maxRows);
  for (let r = 0; r < limit; r++) {
    const tr = document.createElement('tr');
    for (let c = 0; c < fields.length; c++) {
      const val = arrowTable.getChildAt(c)?.get(r);
      const td = document.createElement('td');
      if (val === null || val === undefined) {
        td.textContent = 'null';
        td.style.color = '#94a3b8';
        td.style.fontStyle = 'italic';
      } else {
        td.textContent = String(val);
      }
      tr.appendChild(td);
    }
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
}

export async function attachQueryTable(table) {
  if (table.dataset.qtReady === 'true') return;
  const { db, conn } = await getDuckDB();
  const { tableName, columns, rows } = extractTable(table);
  const maxRows = Number(table.dataset.pageSize) || 500;
  const quoted = quoteId(tableName);

  if (rows.length > 0) {
    const file = \`__qt_\${tableName}_\${Date.now()}.json\`;
    await db.registerFileText(file, JSON.stringify(rows));
    await conn.query(\`CREATE OR REPLACE TABLE \${quoted} AS SELECT * FROM read_json_auto('\${file}', sample_size=-1)\`);
    await db.dropFile(file);
  } else {
    const cols = columns.map((c) => \`\${quoteId(c.name)} VARCHAR\`).join(', ');
    await conn.query(\`CREATE OR REPLACE TABLE \${quoted} (\${cols || 'value VARCHAR'})\`);
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'qt-omnibox-wrapper';
  const form = document.createElement('form');
  form.className = 'qt-omnibox-bar';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'qt-omnibox-input';
  input.value = 'SELECT * FROM table';
  input.placeholder = table.dataset.placeholder || 'SELECT * FROM table WHERE ...';

  const runBtn = document.createElement('button');
  runBtn.type = 'submit';
  runBtn.className = 'qt-omnibox-btn qt-omnibox-btn-primary';
  runBtn.textContent = 'Run SQL';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'qt-omnibox-btn qt-omnibox-btn-secondary';
  resetBtn.textContent = 'Reset';

  const meta = document.createElement('div');
  meta.className = 'qt-omnibox-meta';
  meta.textContent = \`\${tableName} · \${rows.length} rows ready\`;

  const errorBox = document.createElement('div');
  errorBox.className = 'qt-omnibox-error';
  errorBox.hidden = true;

  form.append(input, runBtn, resetBtn);
  wrapper.append(form, meta, errorBox);
  table.parentNode?.insertBefore(wrapper, table);

  const run = async (sql) => {
    errorBox.hidden = true;
    try {
      const start = performance.now();
      const result = await conn.query(rewriteSQL(sql, tableName));
      const ms = (performance.now() - start).toFixed(1);
      renderRows(table, result, maxRows);
      meta.textContent = \`\${tableName} · \${result.numRows} rows · \${ms} ms\`;
    } catch (err) {
      errorBox.textContent = err instanceof Error ? err.message : String(err);
      errorBox.hidden = false;
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    run(input.value);
  });
  resetBtn.addEventListener('click', () => {
    input.value = 'SELECT * FROM table';
    run(input.value);
  });
  table.dataset.qtReady = 'true';
  return { tableName, run };
}

export function initQueryTables(root = document) {
  const nodes = root.querySelectorAll('table[data-action="query-table"]');
  return Promise.all(Array.from(nodes).map(attachQueryTable));
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initQueryTables());
  } else {
    initQueryTables();
  }
}
`;
