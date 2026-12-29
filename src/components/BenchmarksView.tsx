import { useState } from 'react';
import { AlertCircle, Play } from 'lucide-react';
import { getDuckDBSession } from '../lib/duckdb';
import { executeDuckDBQuery } from '../lib/queryTable';

interface BenchmarkResult {
  label: string;
  sql: string;
  durationMs: number;
  returnedRows: number;
  rowsPerSec: number;
}

const SCALE_OPTIONS = [10_000, 50_000, 100_000, 250_000];
const BENCH_TABLE = 'bench_telemetry';

export function BenchmarksView() {
  const [rowTarget, setRowTarget] = useState<number>(100_000);
  const [running, setRunning] = useState<boolean>(false);
  const [generateMs, setGenerateMs] = useState<number | null>(null);
  const [results, setResults] = useState<BenchmarkResult[]>([]);
  const [previewRows, setPreviewRows] = useState<(string | number | boolean | null)[][]>([]);
  const [previewCols, setPreviewCols] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [activeRowCount, setActiveRowCount] = useState<number | null>(null);

  const runBenchmark = async () => {
    setRunning(true);
    setError(null);
    setResults([]);

    try {
      const { conn } = await getDuckDBSession();
      const t0 = performance.now();

      await conn.query(`
        CREATE OR REPLACE TABLE "${BENCH_TABLE}" AS
        SELECT
          i AS id,
          'SN-' || LPAD(CAST((i % 250) AS VARCHAR), 3, '0') AS sensor_id,
          CASE (i % 4)
            WHEN 0 THEN 'north'
            WHEN 1 THEN 'south'
            WHEN 2 THEN 'east'
            ELSE 'west'
          END AS region,
          ROUND(random() * 40.0, 2) AS column1,
          CASE
            WHEN (i % 3) = 0 THEN NULL
            WHEN (i % 5) = 0 THEN 'Calibration due'
            ELSE 'Verified ok'
          END AS column2,
          CASE
            WHEN (i % 17) = 0 THEN 'warning'
            WHEN (i % 53) = 0 THEN 'alert'
            ELSE 'nominal'
          END AS status
        FROM range(1, ${rowTarget + 1}) t(i);
      `);
      const genElapsed = performance.now() - t0;
      setGenerateMs(genElapsed);
      setActiveRowCount(rowTarget);

      const suite: { label: string; sql: string }[] = [
        {
          label: 'Full table count',
          sql: `SELECT COUNT(*) AS total FROM "${BENCH_TABLE}"`,
        },
        {
          label: 'Range + IS NULL predicate',
          sql: `SELECT COUNT(*) AS matches FROM "${BENCH_TABLE}" WHERE column1 <= 13.8 AND column2 IS NULL`,
        },
        {
          label: 'GROUP BY aggregate',
          sql: `SELECT region, COUNT(*) AS rows, ROUND(AVG(column1), 2) AS avg_col1 FROM "${BENCH_TABLE}" GROUP BY region ORDER BY avg_col1 DESC`,
        },
        {
          label: 'LIKE substring scan',
          sql: `SELECT COUNT(*) AS matches FROM "${BENCH_TABLE}" WHERE column2 LIKE '%Calibration%'`,
        },
        {
          label: 'Filtered ORDER BY + LIMIT 25',
          sql: `SELECT id, sensor_id, region, column1, column2, status FROM "${BENCH_TABLE}" WHERE column1 <= 13.8 AND column2 IS NULL ORDER BY column1 DESC LIMIT 25`,
        },
      ];

      const measured: BenchmarkResult[] = [];
      for (const item of suite) {
        const res = await executeDuckDBQuery(item.sql, BENCH_TABLE);
        const rowsPerSec =
          res.durationMs > 0 ? Math.round((rowTarget / res.durationMs) * 1000) : rowTarget;
        measured.push({
          label: item.label,
          sql: item.sql,
          durationMs: res.durationMs,
          returnedRows: res.rowCount,
          rowsPerSec,
        });
        if (item.label === 'Filtered ORDER BY + LIMIT 25') {
          setPreviewCols(res.columns.map((c) => c.name));
          setPreviewRows(res.rows);
        }
      }

      setResults(measured);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const maxMs = Math.max(1, ...results.map((r) => r.durationMs));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
            In-browser scale benchmark
          </h1>
          <p className="text-[15px] leading-relaxed text-[#475569]">
            Generate synthetic telemetry directly inside DuckDB-Wasm and measure live SQL execution times on your machine. Rendering stays paginated so large result sets never freeze the DOM.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] p-1">
            {SCALE_OPTIONS.map((count) => {
              const active = rowTarget === count;
              return (
                <button
                  key={count}
                  type="button"
                  onClick={() => setRowTarget(count)}
                  disabled={running}
                  className={`rounded-md px-2.5 py-1.5 font-mono text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {(count / 1000).toLocaleString()}k
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void runBenchmark()}
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            {running ? 'Running suite…' : 'Run benchmark'}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-xs text-[#991B1B]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" aria-hidden="true" />
          <span className="font-mono">{error}</span>
        </div>
      )}

      {/* Results Table */}
      <section className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3">
          <h2 className="text-sm font-semibold text-[#0F172A]">Query execution timing</h2>
          <div className="font-mono text-xs text-[#64748B] tabular-nums">
            {activeRowCount && generateMs !== null
              ? `${activeRowCount.toLocaleString()} rows generated in ${generateMs.toFixed(1)} ms`
              : 'Click Run benchmark to measure locally'}
          </div>
        </div>

        {results.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-sm font-medium text-[#334155]">
              Ready to benchmark {rowTarget.toLocaleString()} rows in DuckDB-Wasm.
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Runs 5 real SQL queries (count, range + IS NULL, GROUP BY, LIKE, and sorted LIMIT 25) directly in the browser worker.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#F1F5F9]">
            {results.map((item) => {
              const barPct = Math.max(4, (item.durationMs / maxMs) * 100);
              return (
                <div
                  key={item.label}
                  className="grid grid-cols-1 gap-3 px-5 py-4 md:grid-cols-12 md:items-center"
                >
                  <div className="md:col-span-5 min-w-0">
                    <p className="text-sm font-medium text-[#0F172A]">{item.label}</p>
                    <p className="mt-0.5 truncate font-mono text-[11.5px] text-[#64748B]">
                      {item.sql}
                    </p>
                  </div>

                  <div className="md:col-span-4 flex items-center gap-3">
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#F1F5F9]">
                      <div
                        className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </div>

                  <div className="md:col-span-3 flex items-center justify-between md:justify-end gap-4 font-mono text-xs tabular-nums">
                    <span className="text-[#64748B]">
                      {item.rowsPerSec.toLocaleString()} r/s
                    </span>
                    <span className="font-semibold text-[#0F172A] w-20 text-right">
                      {item.durationMs.toFixed(2)} ms
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Top 25 Filtered Result Preview */}
      {previewRows.length > 0 && (
        <section className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3">
            <h2 className="text-sm font-semibold text-[#0F172A]">
              Sample output (Top 25 where column1 &lt;= 13.8 and column2 IS NULL)
            </h2>
            <span className="font-mono text-xs text-[#64748B] tabular-nums">
              {previewRows.length} rows rendered
            </span>
          </div>
          <div className="table-scroll overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]/50">
                  {previewCols.map((col) => (
                    <th
                      key={col}
                      className={`px-4 py-2 font-mono text-xs font-semibold text-[#334155] whitespace-nowrap ${
                        col === 'id' || col === 'column1' ? 'text-right' : 'text-left'
                      }`}
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {previewRows.map((row, idx) => (
                  <tr key={idx} className="h-9 hover:bg-[#F8FAFC]">
                    {row.map((val, cIdx) => {
                      const col = previewCols[cIdx];
                      const numeric = col === 'id' || col === 'column1';
                      return (
                        <td
                          key={col}
                          className={`px-4 py-1.5 whitespace-nowrap ${
                            numeric ? 'text-right font-mono tabular-nums text-[12.5px]' : ''
                          } ${val === null ? 'font-mono text-xs italic text-[#94A3B8]' : 'text-[#0F172A]'}`}
                        >
                          {val === null ? 'null' : String(val)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
