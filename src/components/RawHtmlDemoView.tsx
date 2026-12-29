import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Play, RotateCcw } from 'lucide-react';
import { DEFAULT_RAW_HTML_DEMO } from '../data/datasets';
import { QueryTableController, initQueryTables } from '../lib/queryTable';

/**
 * Safely clone ONLY table markup (table/thead/tbody/tr/th/td and allowed data-* attributes)
 * from user-edited HTML using DOMParser so scripts or event handlers can never execute.
 */
function sanitizeTableHTML(rawHtml: string): HTMLTableElement | null {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  const srcTable = doc.querySelector('table');
  if (!srcTable) return null;

  const cleanTable = document.createElement('table');
  cleanTable.setAttribute('data-action', srcTable.getAttribute('data-action') || 'query-table');
  const tableName = srcTable.getAttribute('data-table-name');
  if (tableName) cleanTable.setAttribute('data-table-name', tableName);
  const placeholder = srcTable.getAttribute('data-placeholder');
  if (placeholder) cleanTable.setAttribute('data-placeholder', placeholder);
  const pageSize = srcTable.getAttribute('data-page-size');
  if (pageSize) cleanTable.setAttribute('data-page-size', pageSize);
  cleanTable.className = 'w-full border-collapse text-left text-[13px] qt-demo-table';

  const allowedSections = ['thead', 'tbody', 'tfoot'];
  allowedSections.forEach((tag) => {
    const srcSec = srcTable.querySelector(tag);
    if (!srcSec) return;
    const cleanSec = document.createElement(tag);
    Array.from(srcSec.querySelectorAll('tr')).forEach((srcTr) => {
      const cleanTr = document.createElement('tr');
      Array.from(srcTr.querySelectorAll('th, td')).forEach((srcCell) => {
        const cleanCell = document.createElement(srcCell.tagName.toLowerCase());
        cleanCell.textContent = srcCell.textContent || '';
        const colAttr = srcCell.getAttribute('data-column');
        if (colAttr) cleanCell.setAttribute('data-column', colAttr);
        const valAttr = srcCell.getAttribute('data-value');
        if (valAttr !== null) cleanCell.setAttribute('data-value', valAttr);
        cleanTr.appendChild(cleanCell);
      });
      cleanSec.appendChild(cleanTr);
    });
    cleanTable.appendChild(cleanSec);
  });

  // Fallback if user wrote bare <tr> rows without <tbody>
  if (!cleanTable.querySelector('tbody') && !cleanTable.querySelector('thead')) {
    const rows = Array.from(srcTable.querySelectorAll('tr'));
    if (rows.length > 0) {
      const tbody = document.createElement('tbody');
      rows.forEach((srcTr) => {
        const cleanTr = document.createElement('tr');
        Array.from(srcTr.querySelectorAll('th, td')).forEach((srcCell) => {
          const cleanCell = document.createElement(srcCell.tagName.toLowerCase());
          cleanCell.textContent = srcCell.textContent || '';
          cleanTr.appendChild(cleanCell);
        });
        tbody.appendChild(cleanTr);
      });
      cleanTable.appendChild(tbody);
    }
  }

  return cleanTable;
}

const DEMO_QUERIES = [
  'SELECT * FROM table WHERE column1 <= 13.8 AND column2 IS NULL',
  'SELECT location, COUNT(*) AS rows, ROUND(AVG(column1), 2) AS avg_col1 FROM table GROUP BY location ORDER BY avg_col1 DESC',
  "SELECT * FROM table WHERE location LIKE '%Vault%'",
  'SELECT * FROM table',
];

export function RawHtmlDemoView() {
  const [htmlCode, setHtmlCode] = useState<string>(DEFAULT_RAW_HTML_DEMO);
  const [status, setStatus] = useState<'idle' | 'mounting' | 'ready' | 'error'>('idle');
  const [mountError, setMountError] = useState<string | null>(null);
  const [activeTableName, setActiveTableName] = useState<string>('readings');
  const hostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<QueryTableController | null>(null);

  const mountHtmlTable = useCallback(async (source: string) => {
    const host = hostRef.current;
    if (!host) return;

    if (controllerRef.current) {
      controllerRef.current.destroy();
      controllerRef.current = null;
    }
    host.textContent = '';
    setMountError(null);

    const parsed = sanitizeTableHTML(source);
    if (!parsed) {
      setStatus('error');
      setMountError('No <table> element found in the markup.');
      return;
    }

    if (parsed.getAttribute('data-action') !== 'query-table') {
      setStatus('error');
      setMountError('Add data-action="query-table" to your <table> tag to enable DuckDB-Wasm.');
      host.appendChild(parsed);
      return;
    }

    host.appendChild(parsed);
    setStatus('mounting');

    try {
      const controllers = await initQueryTables(host, { injectOmnibox: true });
      const ctrl = controllers[0] || null;
      controllerRef.current = ctrl;
      if (ctrl) {
        setActiveTableName(ctrl.tableName);
      }
      setStatus('ready');
    } catch (err) {
      setStatus('error');
      setMountError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void mountHtmlTable(DEFAULT_RAW_HTML_DEMO);
    return () => {
      if (controllerRef.current) {
        controllerRef.current.destroy();
        controllerRef.current = null;
      }
    };
  }, [mountHtmlTable]);

  const runDemoQuery = (sql: string) => {
    const input = hostRef.current?.querySelector<HTMLInputElement>('.qt-omnibox-input');
    if (input) input.value = sql;
    controllerRef.current?.run(sql).catch(() => {});
  };

  return (
    <div className="space-y-6">
      <div className="max-w-2xl space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
          Live DOM auto-discovery demo
        </h1>
        <p className="text-[15px] leading-relaxed text-[#475569]">
          Edit the raw HTML table below and click <strong>Scan &amp; mount</strong>. The standalone <code className="font-mono text-[13px] text-[#0F172A]">initQueryTables()</code> function finds <code className="font-mono text-[13px] text-[#0F172A]">data-action=&quot;query-table&quot;</code>, injects the omnibox, loads DuckDB-Wasm, and rewrites the table directly via DOM APIs.
        </p>
      </div>

      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
        {/* Left: Raw HTML Source Editor */}
        <section className="flex flex-col rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
            <span className="text-xs font-semibold text-[#0F172A]">Raw HTML markup</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setHtmlCode(DEFAULT_RAW_HTML_DEMO);
                  void mountHtmlTable(DEFAULT_RAW_HTML_DEMO);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Restore
              </button>
              <button
                type="button"
                onClick={() => void mountHtmlTable(htmlCode)}
                disabled={status === 'mounting'}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {status === 'mounting' ? 'Scanning…' : 'Scan & mount'}
              </button>
            </div>
          </div>

          <textarea
            value={htmlCode}
            onChange={(e) => setHtmlCode(e.target.value)}
            spellCheck={false}
            aria-label="Editable raw HTML table"
            className="min-h-[380px] flex-1 resize-none bg-[#0F172A] p-4 font-mono text-[12.5px] leading-relaxed text-[#E2E8F0] focus:outline-none"
          />
        </section>

        {/* Right: Live Mounted DOM Output */}
        <section className="flex flex-col rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
            <span className="text-xs font-semibold text-[#0F172A]">Mounted DOM output</span>
            <span className="font-mono text-xs text-[#64748B]">
              {status === 'ready'
                ? `attached · ${activeTableName}`
                : status === 'mounting'
                  ? 'extracting rows…'
                  : status === 'error'
                    ? 'not attached'
                    : 'idle'}
            </span>
          </div>

          <div className="flex-1 p-4 space-y-4">
            {mountError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" aria-hidden="true" />
                <span>{mountError}</span>
              </div>
            )}

            {/* Direct Imperative DOM Host */}
            <div
              ref={hostRef}
              className="qt-live-host [&_table]:w-full [&_table]:border-collapse [&_table]:overflow-hidden [&_table]:rounded-lg [&_table]:border [&_table]:border-[#E2E8F0] [&_th]:bg-[#F8FAFC] [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-mono [&_th]:text-xs [&_th]:font-semibold [&_th]:text-[#334155] [&_th]:border-b [&_th]:border-[#E2E8F0] [&_td]:px-3 [&_td]:py-2 [&_td]:border-b [&_td]:border-[#F1F5F9] [&_td]:text-[13px] [&_tr:last-child_td]:border-b-0 [&_tr:hover_td]:bg-[#F8FAFC]"
            />

            <div className="border-t border-[#E2E8F0] pt-3 space-y-2">
              <p className="text-xs font-medium text-[#64748B]">Quick SQL test queries:</p>
              <div className="flex flex-col gap-1.5">
                {DEMO_QUERIES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => runDemoQuery(q)}
                    disabled={status !== 'ready'}
                    className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-left font-mono text-[11.5px] text-[#334155] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] disabled:opacity-50 transition-colors cursor-pointer truncate"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
