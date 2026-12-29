import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Download,
  Maximize2,
  Minimize2,
  Play,
  Upload,
} from 'lucide-react';
import { DATASETS } from '../data/datasets';
import { generateQueryTableHTML, parseDataInput } from '../lib/csv';
import {
  KnownTableSummary,
  TableProfileReport,
  profileTableInDuckDB,
} from '../lib/dataProfiler';
import { getDuckDBSession } from '../lib/duckdb';
import { exportPitchDeckPdf } from '../lib/exportPitchPdf';
import {
  RelationshipChartData,
  fetchRelationshipChartData,
} from '../lib/relationshipChart';
import {
  QueryResult,
  executeDuckDBQuery,
  loadRowsIntoDuckDB,
} from '../lib/queryTable';
import { RelationshipChart } from './RelationshipChart';

interface PresentationViewProps {
  onOpenWorkbench: () => void;
  onOpenDocs: () => void;
}

interface SlideMeta {
  id: string;
  label: string;
}

interface BenchRow {
  label: string;
  durationMs: number;
  rowsPerSec: number;
}

const SLIDES: SlideMeta[] = [
  { id: 'title', label: '01 Overview' },
  { id: 'problem', label: '02 Why local SQL' },
  { id: 'live-sql', label: '03 Live SQL demo' },
  { id: 'relationships', label: '04 Relationships' },
  { id: 'drop-adhoc', label: '05 Drop CSV/JSON' },
  { id: 'scale', label: '06 Scale test' },
  { id: 'microsoft', label: '07 Microsoft fit' },
  { id: 'pilot', label: '08 Next steps' },
];

const SAMPLE_JSON_DROP = `[
  { "id": "FN-101", "column1": 11.4, "column2": null, "site": "Redmond" },
  { "id": "FN-102", "column1": 13.8, "column2": null, "site": "Bellevue" },
  { "id": "FN-103", "column1": 21.6, "column2": "Flagged", "site": "Redmond" },
  { "id": "FN-104", "column1": 9.2, "column2": null, "site": "Seattle" },
  { "id": "FN-105", "column1": 16.5, "column2": "Reviewed", "site": "Bellevue" }
]`;

const DEMO_QUERIES = [
  {
    label: 'Filter <= 13.8 & IS NULL',
    sql: 'SELECT * FROM table WHERE column1 <= 13.8 AND column2 IS NULL',
  },
  {
    label: 'Aggregate by region',
    sql: 'SELECT region, COUNT(*) AS sensors, ROUND(AVG(column1), 2) AS avg_col1, ROUND(AVG(humidity_pct), 1) AS avg_humidity FROM table GROUP BY region ORDER BY avg_col1 DESC',
  },
  {
    label: 'Cross-table JOIN with orders',
    sql: 'SELECT s.region, COUNT(DISTINCT s.sensor_id) AS sensors, COUNT(DISTINCT o.order_id) AS orders, ROUND(AVG(s.column1), 2) AS avg_reading FROM sensors s INNER JOIN orders o ON s.region = o.region GROUP BY s.region ORDER BY orders DESC',
  },
  {
    label: 'Top 2 readings per region',
    sql: 'WITH ranked AS (SELECT region, station, column1, status, ROW_NUMBER() OVER (PARTITION BY region ORDER BY column1 DESC) AS rn FROM table) SELECT * FROM ranked WHERE rn <= 2 ORDER BY region, rn',
  },
];

const ECOSYSTEM_FIT = [
  {
    product: 'Azure Portal & Diagnostics',
    surface: 'Resource inventories, deployment logs, and RBAC tables',
    value: 'Slice and aggregate exported rows locally without repeated backend KQL round-trips.',
  },
  {
    product: 'Microsoft 365 & SharePoint Web',
    surface: 'Report tables, list views, and embedded spreadsheets',
    value: 'Upgrade static HTML tables with a full SQL omnibox and zero server schema changes.',
  },
  {
    product: 'GitHub & Azure DevOps',
    surface: 'PR matrices, CI test suites, and security audit tables',
    value: 'Filter hundreds of thousands of rows inside the browser while keeping data on the client.',
  },
  {
    product: 'Microsoft Edge & Fluent UI',
    surface: 'Enterprise web apps using Fluent data grids',
    value: 'Lightweight progressive enhancement (single attribute + lazy WASM worker) with full type safety.',
  },
];

const PILOT_STEPS = [
  {
    phase: 'Week 1',
    title: 'Single-table integration',
    detail: 'Attach data-action="query-table" to one high-traffic internal HTML table and verify schema inference on real data.',
  },
  {
    phase: 'Week 2',
    title: 'CSP, worker & scale audit',
    detail: 'Host DuckDB-Wasm assets on internal CDN, verify zero-egress network policies, and benchmark target row counts (100k–1M).',
  },
  {
    phase: 'Week 3',
    title: 'Fluent UI omnibox adapter',
    detail: 'Bind the module controller to a Fluent UI search bar with autocomplete, relationship suggestions, and CSV export.',
  },
];

export function PresentationView({ onOpenWorkbench, onOpenDocs }: PresentationViewProps) {
  const [slideIdx, setSlideIdx] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const deckRef = useRef<HTMLDivElement>(null);

  // Live SQL demo state (Slide 3)
  const sensorsDs = useMemo(() => DATASETS.find((d) => d.id === 'sensors') || DATASETS[0], []);
  const [demoSql, setDemoSql] = useState(DEMO_QUERIES[0].sql);
  const [demoResult, setDemoResult] = useState<QueryResult | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  // Live profiler state (Slide 4)
  const [profileReport, setProfileReport] = useState<TableProfileReport | null>(null);
  const [profiling, setProfiling] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [slideRelId, setSlideRelId] = useState<string | null>(null);
  const [slideChartData, setSlideChartData] = useState<RelationshipChartData | null>(null);
  const [slideChartLoading, setSlideChartLoading] = useState(false);

  // Live Drop CSV/JSON ad-hoc table state (Slide 5)
  const [dropActive, setDropActive] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<{
    tableName: string;
    format: string;
    columns: { key: string; label: string }[];
    rows: (string | number | boolean | null)[][];
    htmlSnippet: string;
  } | null>(null);

  // Live 100k benchmark state (Slide 6)
  const [benchRows, setBenchRows] = useState<BenchRow[]>([]);
  const [benchGenMs, setBenchGenMs] = useState<number | null>(null);
  const [benchRunning, setBenchRunning] = useState(false);
  const [benchError, setBenchError] = useState<string | null>(null);

  // PDF export state
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportedPdf, setExportedPdf] = useState(false);

  const tablesReadyRef = useRef(false);
  const demoInFlightRef = useRef(false);
  const profileInFlightRef = useRef(false);

  const ensureDemoTables = useCallback(async (): Promise<KnownTableSummary[]> => {
    const summaries: KnownTableSummary[] = [];
    for (const ds of DATASETS) {
      const objs = ds.rows.map((row) => {
        const obj: Record<string, string | number | boolean | null> = {};
        ds.columns.forEach((col, i) => {
          obj[col.key] = row[i] ?? null;
        });
        return obj;
      });
      const loaded = await loadRowsIntoDuckDB(
        ds.tableName,
        ds.columns.map((c) => ({ name: c.key, label: c.label })),
        objs
      );
      summaries.push({
        tableName: ds.tableName,
        columns: loaded.schema.map((s) => ({ name: s.name, type: s.type })),
      });
    }
    tablesReadyRef.current = true;
    return summaries;
  }, []);

  const runDemoSql = useCallback(
    async (sql: string) => {
      setDemoLoading(true);
      setDemoError(null);
      try {
        if (!tablesReadyRef.current) {
          await ensureDemoTables();
        }
        const res = await executeDuckDBQuery(sql, sensorsDs.tableName);
        setDemoResult(res);
      } catch (err) {
        setDemoError(err instanceof Error ? err.message : String(err));
      } finally {
        setDemoLoading(false);
      }
    },
    [ensureDemoTables, sensorsDs.tableName]
  );

  // Automatically hydrate live demo when entering Slide 3
  useEffect(() => {
    if (slideIdx === 2 && !demoResult && !demoInFlightRef.current) {
      demoInFlightRef.current = true;
      void runDemoSql(demoSql).finally(() => {
        demoInFlightRef.current = false;
      });
    }
  }, [slideIdx, demoResult, demoSql, runDemoSql]);

  const loadSlideProfile = useCallback(async () => {
    if (profileInFlightRef.current) return;
    profileInFlightRef.current = true;
    setProfiling(true);
    setProfileError(null);
    try {
      const summaries = await ensureDemoTables();
      const sensorSummary = summaries.find((s) => s.tableName === 'sensors');
      const schema = (sensorSummary?.columns || []).map((c) => ({
        name: c.name,
        label: c.name,
        type: c.type,
        isNumeric: /INT|DOUBLE|FLOAT|DECIMAL|NUMERIC/i.test(c.type),
      }));
      const report = await profileTableInDuckDB(
        'sensors',
        schema,
        sensorsDs.rows.length,
        summaries
      );
      setProfileReport(report);
      if (report.relationships.length > 0) {
        setSlideRelId((prev) => prev || report.relationships[0].id);
      }
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Unable to profile table in DuckDB-Wasm.'
      );
    } finally {
      profileInFlightRef.current = false;
      setProfiling(false);
    }
  }, [ensureDemoTables, sensorsDs.rows.length]);

  // Automatically run live relationship profiling when entering Slide 4
  useEffect(() => {
    if (slideIdx === 3 && !profileReport && !profileInFlightRef.current) {
      void loadSlideProfile();
    }
  }, [slideIdx, profileReport, loadSlideProfile]);

  // Fetch interactive chart data for the selected relationship on Slide 4
  useEffect(() => {
    if (slideIdx !== 3 || !profileReport || profileReport.relationships.length === 0) return;
    const target =
      profileReport.relationships.find((r) => r.id === slideRelId) ||
      profileReport.relationships[0];
    let cancelled = false;
    setSlideChartLoading(true);
    fetchRelationshipChartData('sensors', target)
      .then((data) => {
        if (!cancelled) setSlideChartData(data);
      })
      .catch(() => {
        if (!cancelled) setSlideChartData(null);
      })
      .finally(() => {
        if (!cancelled) setSlideChartLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slideIdx, profileReport, slideRelId]);

  const ingestSlideDrop = async (rawText: string, fileName?: string) => {
    setDropError(null);
    try {
      const parsed = parseDataInput(rawText, fileName);
      if (parsed.columns.length === 0 || parsed.rows.length === 0) {
        setDropError('Include at least one header/key and one row.');
        return;
      }
      const tableName = parsed.suggestedTableName || 'field_notes';
      const objs = parsed.rows.map((row) => {
        const obj: Record<string, string | number | boolean | null> = {};
        parsed.columns.forEach((col, i) => {
          obj[col.key] = row[i] ?? null;
        });
        return obj;
      });
      await loadRowsIntoDuckDB(
        tableName,
        parsed.columns.map((c) => ({ name: c.key, label: c.label })),
        objs
      );
      const htmlSnippet = generateQueryTableHTML(tableName, parsed.columns, parsed.rows, 6);
      setDropPreview({
        tableName,
        format: parsed.format.toUpperCase(),
        columns: parsed.columns,
        rows: parsed.rows,
        htmlSnippet,
      });
    } catch (err) {
      setDropError(err instanceof Error ? err.message : 'Unable to parse file.');
    }
  };

  const handleSlideDropFile = (e: React.DragEvent) => {
    e.preventDefault();
    setDropActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!/\.(csv|tsv|json|jsonl|ndjson|txt)$/i.test(file.name)) {
      setDropError('Drop a .csv, .tsv, .json, .jsonl, or .ndjson file.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      void ingestSlideDrop(typeof reader.result === 'string' ? reader.result : '', file.name);
    };
    reader.readAsText(file);
  };

  const runLiveBenchmark = async () => {
    setBenchRunning(true);
    setBenchError(null);
    setBenchRows([]);
    const rowCount = 100_000;
    const tbl = 'pitch_bench_100k';
    try {
      const { conn } = await getDuckDBSession();
      const t0 = performance.now();
      await conn.query(`
        CREATE OR REPLACE TABLE "${tbl}" AS
        SELECT
          i AS id,
          CASE (i % 4)
            WHEN 0 THEN 'north'
            WHEN 1 THEN 'south'
            WHEN 2 THEN 'east'
            ELSE 'west'
          END AS region,
          ROUND(random() * 40.0, 2) AS column1,
          CASE WHEN (i % 3) = 0 THEN NULL ELSE 'Active' END AS column2
        FROM range(1, ${rowCount + 1}) t(i);
      `);
      setBenchGenMs(performance.now() - t0);

      const tests = [
        { label: 'Full table COUNT(*)', sql: `SELECT COUNT(*) FROM "${tbl}"` },
        { label: 'Range <= 13.8 & IS NULL', sql: `SELECT COUNT(*) FROM "${tbl}" WHERE column1 <= 13.8 AND column2 IS NULL` },
        { label: 'GROUP BY region aggregate', sql: `SELECT region, COUNT(*), AVG(column1) FROM "${tbl}" GROUP BY region` },
        { label: 'Filtered ORDER BY + LIMIT 25', sql: `SELECT * FROM "${tbl}" WHERE column1 <= 13.8 AND column2 IS NULL ORDER BY column1 DESC LIMIT 25` },
      ];

      const out: BenchRow[] = [];
      for (const test of tests) {
        const res = await executeDuckDBQuery(test.sql, tbl);
        out.push({
          label: test.label,
          durationMs: res.durationMs,
          rowsPerSec: res.durationMs > 0 ? Math.round((rowCount / res.durationMs) * 1000) : rowCount,
        });
      }
      setBenchRows(out);
    } catch (err) {
      setBenchError(err instanceof Error ? err.message : String(err));
    } finally {
      setBenchRunning(false);
    }
  };

  // Fullscreen state tracking
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && deckRef.current) {
        await deckRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked in sandboxed iframes
    }
  };

  // Keyboard navigation across slides
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        setSlideIdx((i) => Math.min(SLIDES.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setSlideIdx((i) => Math.max(0, i - 1));
      } else if (e.key.toLowerCase() === 'f') {
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSavePdf = async () => {
    setExportingPdf(true);
    try {
      let currentDemo = demoResult;
      let currentProfile = profileReport;

      // Populate live SQL sample and relationship report if the user exports before visiting Slides 3–4
      if (!currentDemo || !currentProfile) {
        const summaries = await ensureDemoTables();
        if (!currentDemo) {
          try {
            currentDemo = await executeDuckDBQuery(demoSql, sensorsDs.tableName);
            setDemoResult(currentDemo);
          } catch {
            // Keep export resilient even if a custom query has a syntax error
          }
        }
        if (!currentProfile) {
          try {
            const sensorSummary = summaries.find((s) => s.tableName === 'sensors');
            const schema = (sensorSummary?.columns || []).map((c) => ({
              name: c.name,
              label: c.name,
              type: c.type,
              isNumeric: /INT|DOUBLE|FLOAT|DECIMAL|NUMERIC/i.test(c.type),
            }));
            currentProfile = await profileTableInDuckDB(
              'sensors',
              schema,
              sensorsDs.rows.length,
              summaries
            );
            setProfileReport(currentProfile);
          } catch {
            // Keep export resilient
          }
        }
      }

      exportPitchDeckPdf({
        demoSql,
        demoResult: currentDemo,
        profileReport: currentProfile,
        benchRows,
        benchGenMs,
      });

      setExportedPdf(true);
      window.setTimeout(() => setExportedPdf(false), 2400);
    } finally {
      setExportingPdf(false);
    }
  };

  const progressPct = ((slideIdx + 1) / SLIDES.length) * 100;
  const maxBenchMs = Math.max(1, ...benchRows.map((b) => b.durationMs));

  return (
    <div ref={deckRef} className={`space-y-5 ${isFullscreen ? 'bg-[#F8FAFC] p-6 sm:p-10 min-h-screen flex flex-col justify-center' : ''}`}>
      {/* Presenter Toolbar */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-xs text-[#64748B]">
          <span className="font-semibold text-[#0F172A]">Executive presentation</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            Slide {slideIdx + 1} of {SLIDES.length}
          </span>
          <span aria-hidden="true" className="hidden sm:inline">·</span>
          <span className="hidden sm:inline">Use ← / → keys to navigate</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleSavePdf()}
            disabled={exportingPdf}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {exportedPdf ? (
              <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {exportingPdf ? 'Generating PDF…' : exportedPdf ? 'PDF downloaded' : 'Save PDF'}
          </button>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {isFullscreen ? 'Exit fullscreen' : 'Present'}
          </button>
        </div>
      </div>

      {/* Main Slide Canvas */}
      <div className="relative overflow-hidden rounded-xl border border-[#E2E8F0] bg-white print:border-0 print:rounded-none">
        {/* Progress hairline */}
        <div className="print:hidden h-1 w-full bg-[#F1F5F9]">
          <div
            className="h-full bg-[#1D4ED8] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="min-h-[540px] flex flex-col justify-between p-7 sm:p-12">
          {/* Slide 1: Title / Hook */}
          {slideIdx === 0 && (
            <div className="flex flex-1 flex-col justify-center space-y-8 max-w-4xl">
              <div className="space-y-4">
                <p className="text-xs font-semibold tracking-wide text-[#1D4ED8]">
                  Prepared for Microsoft Engineering &amp; Product Teams
                </p>
                <h1 className="text-4xl font-bold tracking-tight text-[#0F172A] sm:text-[3.4rem] sm:leading-[1.06]">
                  Turn any HTML table into a local SQL engine in one attribute.
                </h1>
                <p className="max-w-2xl text-lg leading-relaxed text-[#475569]">
                  omnibox-sql attaches DuckDB-Wasm to existing DOM tables with <code className="rounded bg-[#EFF6FF] px-2 py-0.5 font-mono text-[15px] font-medium text-[#1D4ED8]">data-action=&quot;query-table&quot;</code>—unlocking full SQL filtering, autocomplete, relationship discovery, and zero-egress analytics entirely inside the browser.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-6 border-t border-[#E2E8F0] pt-6 sm:grid-cols-3">
                <div>
                  <p className="font-mono text-sm font-semibold text-[#0F172A]">Zero server egress</p>
                  <p className="mt-1 text-xs leading-relaxed text-[#64748B]">
                    Rows stay in browser memory inside a DuckDB-Wasm Web Worker.
                  </p>
                </div>
                <div>
                  <p className="font-mono text-sm font-semibold text-[#0F172A]">Full SQL standard</p>
                  <p className="mt-1 text-xs leading-relaxed text-[#64748B]">
                    Supports WHERE, IS NULL, LIKE, GROUP BY, CTEs, JOINs, and window functions.
                  </p>
                </div>
                <div>
                  <p className="font-mono text-sm font-semibold text-[#0F172A]">Drop-in adoption</p>
                  <p className="mt-1 text-xs leading-relaxed text-[#64748B]">
                    No framework rewrite or backend query endpoint required.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Slide 2: Problem vs Solution */}
          {slideIdx === 1 && (
            <div className="flex flex-1 flex-col justify-center space-y-8">
              <div className="max-w-2xl space-y-2">
                <p className="text-xs font-semibold text-[#64748B]">Why local SQL matters</p>
                <h2 className="text-3xl font-semibold tracking-tight text-[#0F172A] sm:text-4xl">
                  Web tables force teams to rebuild the same filter plumbing over and over.
                </h2>
              </div>

              <div className="grid grid-cols-1 gap-8 border-t border-[#E2E8F0] pt-8 md:grid-cols-2">
                <div className="space-y-4">
                  <p className="text-sm font-semibold text-[#64748B]">Status quo on enterprise web portals</p>
                  <ul className="space-y-3 text-[15px] leading-relaxed text-[#475569]">
                    <li className="border-b border-[#F1F5F9] pb-3">
                      Every table needs bespoke filter dropdowns, null toggles, and sort endpoints.
                    </li>
                    <li className="border-b border-[#F1F5F9] pb-3">
                      Compound queries like <code className="font-mono text-xs text-[#0F172A]">column1 &lt;= 13.8 AND column2 IS NULL</code> fail in basic search boxes.
                    </li>
                    <li className="border-b border-[#F1F5F9] pb-3">
                      Round-tripping every filter click to an API adds latency, compute cost, and data exposure risk.
                    </li>
                    <li>
                      Cross-column relationships stay invisible unless an analyst exports to CSV first.
                    </li>
                  </ul>
                </div>

                <div className="space-y-4">
                  <p className="text-sm font-semibold text-[#1D4ED8]">With omnibox-sql + DuckDB-Wasm</p>
                  <ul className="space-y-3 text-[15px] leading-relaxed text-[#0F172A]">
                    <li className="border-b border-[#F1F5F9] pb-3">
                      One-time extraction reads existing <code className="font-mono text-xs">&lt;table&gt;</code> markup into typed columnar memory.
                    </li>
                    <li className="border-b border-[#F1F5F9] pb-3">
                      An intelligent SQL omnibox suggests columns, quantiles, distinct values, and joins.
                    </li>
                    <li className="border-b border-[#F1F5F9] pb-3">
                      Execution happens entirely inside the client Web Worker with zero data egress.
                    </li>
                    <li>
                      Built-in statistical profiling highlights correlations, null shifts, and joinable keys automatically.
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* Slide 3: Live Tool in Action */}
          {slideIdx === 2 && (
            <div className="flex flex-1 flex-col space-y-5">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#64748B]">Interactive demonstration</p>
                  <h2 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
                    Live DuckDB-Wasm SQL running inside this slide
                  </h2>
                </div>
                {demoResult && (
                  <span className="font-mono text-xs text-[#64748B] tabular-nums">
                    {demoResult.rowCount} row{demoResult.rowCount === 1 ? '' : 's'} · {demoResult.durationMs.toFixed(2)} ms
                  </span>
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runDemoSql(demoSql);
                }}
                className="flex flex-col gap-2 sm:flex-row"
              >
                <input
                  type="text"
                  value={demoSql}
                  onChange={(e) => setDemoSql(e.target.value)}
                  spellCheck={false}
                  aria-label="Live presentation SQL query"
                  className="flex-1 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-2 font-mono text-[12.5px] text-[#0F172A] focus:border-[#1D4ED8] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
                />
                <button
                  type="submit"
                  disabled={demoLoading}
                  className="rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {demoLoading ? 'Running…' : 'Run SQL'}
                </button>
              </form>

              <div className="flex flex-wrap gap-2">
                {DEMO_QUERIES.map((q) => (
                  <button
                    key={q.label}
                    type="button"
                    onClick={() => {
                      setDemoSql(q.sql);
                      void runDemoSql(q.sql);
                    }}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      demoSql === q.sql
                        ? 'border-[#93C5FD] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>

              {demoError && (
                <div className="flex items-center gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B] font-mono">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{demoError}</span>
                </div>
              )}

              <div className="table-scroll flex-1 overflow-auto rounded-lg border border-[#E2E8F0] max-h-[290px]">
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead className="sticky top-0 bg-[#F8FAFC] border-b border-[#E2E8F0]">
                    <tr>
                      {(demoResult?.columns ?? []).map((col) => (
                        <th
                          key={col.name}
                          className={`px-3 py-2 font-mono text-[11.5px] font-semibold text-[#334155] whitespace-nowrap ${
                            col.isNumeric ? 'text-right' : 'text-left'
                          }`}
                        >
                          {col.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5F9]">
                    {demoLoading && !demoResult ? (
                      <tr>
                        <td className="px-4 py-8 text-center text-xs text-[#64748B]">
                          Initializing DuckDB-Wasm worker…
                        </td>
                      </tr>
                    ) : (
                      (demoResult?.rows ?? []).slice(0, 12).map((row, i) => (
                        <tr key={i} className="hover:bg-[#F8FAFC]">
                          {(demoResult?.columns ?? []).map((col, j) => {
                            const val = row[j];
                            return (
                              <td
                                key={col.name}
                                className={`px-3 py-1.5 whitespace-nowrap ${
                                  col.isNumeric ? 'text-right font-mono tabular-nums' : ''
                                } ${val === null ? 'font-mono italic text-[#94A3B8]' : 'text-[#0F172A]'}`}
                              >
                                {val === null ? 'null' : String(val)}
                              </td>
                            );
                          })}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Slide 4: Automatic Relationship Discovery */}
          {slideIdx === 3 && (
            <div className="flex flex-1 flex-col space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="max-w-2xl space-y-1">
                  <p className="text-xs font-semibold text-[#64748B]">Explainable intelligence</p>
                  <h2 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
                    Surfaces real relationships directly from table statistics
                  </h2>
                  <p className="text-sm text-[#475569]">
                    Zero black-box guesses—every insight is computed with DuckDB SQL (<code className="font-mono text-xs text-[#0F172A]">CORR</code>, <code className="font-mono text-xs text-[#0F172A]">GROUP BY</code>, null cohorts, functional dependency checks, and key overlap across tables).
                  </p>
                </div>
                {profileReport && (
                  <span className="font-mono text-xs text-[#64748B] tabular-nums">
                    Profiled in {profileReport.profiledMs.toFixed(0)} ms
                  </span>
                )}
              </div>

              {profileError ? (
                <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-5 flex items-center justify-between gap-4">
                  <div className="flex items-start gap-2.5 text-xs text-[#991B1B]">
                    <AlertCircle className="h-4 w-4 shrink-0 text-[#DC2626] mt-0.5" aria-hidden="true" />
                    <div>
                      <p className="font-semibold">Unable to profile table</p>
                      <p className="font-mono mt-0.5">{profileError}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadSlideProfile()}
                    className="rounded-md border border-[#FECACA] bg-white px-3 py-1.5 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2] shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : profiling && !profileReport ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {[0, 1, 2, 3].map((idx) => (
                    <div key={idx} className="rounded-lg border border-[#E2E8F0] p-4 space-y-2">
                      <div className="h-3.5 w-32 animate-pulse rounded bg-[#E2E8F0]" />
                      <div className="h-3 w-full animate-pulse rounded bg-[#F1F5F9]" />
                    </div>
                  ))}
                </div>
              ) : !profileReport || profileReport.relationships.length === 0 ? (
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-8 text-center">
                  <p className="text-sm font-medium text-[#334155]">No statistical relationships found yet.</p>
                  <button
                    type="button"
                    onClick={() => void loadSlideProfile()}
                    className="mt-3 rounded-md border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
                  >
                    Run profiler
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 divide-y divide-[#E2E8F0] rounded-lg border border-[#E2E8F0] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                  <div className="lg:col-span-5 divide-y divide-[#F1F5F9]">
                    {(profileReport?.relationships ?? []).slice(0, 5).map((rel) => {
                      const active = (slideRelId ?? profileReport?.relationships[0]?.id) === rel.id;
                      return (
                        <button
                          key={rel.id}
                          type="button"
                          onClick={() => setSlideRelId(rel.id)}
                          className={`block w-full p-3.5 text-left transition-colors cursor-pointer ${
                            active ? 'bg-[#EFF6FF]/75' : 'hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <div className="text-[11px] font-mono text-[#1D4ED8] font-medium tabular-nums">
                            {rel.evidence}
                          </div>
                          <p className="text-sm font-semibold text-[#0F172A]">{rel.title}</p>
                        </button>
                      );
                    })}
                  </div>

                  <div className="lg:col-span-7 flex flex-col justify-between p-4 space-y-3">
                    {(() => {
                      const activeRel =
                        profileReport?.relationships.find((r) => r.id === slideRelId) ||
                        profileReport?.relationships[0];
                      if (!activeRel) return null;
                      return (
                        <>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold text-[#0F172A]">{activeRel.title}</p>
                              <p className="text-xs text-[#64748B]">{activeRel.summary}</p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setDemoSql(activeRel.sql);
                                setSlideIdx(2);
                                void runDemoSql(activeRel.sql);
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              Run in Slide 3
                              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>

                          <div className="flex-1 flex flex-col justify-center">
                            {slideChartLoading ? (
                              <div className="h-44 w-full animate-pulse rounded-lg bg-[#F1F5F9]" />
                            ) : slideChartData ? (
                              <RelationshipChart
                                data={slideChartData}
                                compact
                                onFilterSql={(sql) => {
                                  setDemoSql(sql);
                                  setSlideIdx(2);
                                  void runDemoSql(sql);
                                }}
                              />
                            ) : null}
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Slide 5: Ad-Hoc Drag-and-Drop CSV / JSON */}
          {slideIdx === 4 && (
            <div className="flex flex-1 flex-col space-y-5">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="max-w-2xl space-y-1">
                  <p className="text-xs font-semibold text-[#64748B]">Ad-hoc data exploration</p>
                  <h2 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
                    Drop any CSV or JSON onto the omnibox
                  </h2>
                  <p className="text-sm text-[#475569]">
                    Instantly converts raw files into an HTML <code className="font-mono text-xs text-[#0F172A]">&lt;table data-action=&quot;query-table&quot;&gt;</code>, infers DuckDB types, enables autocomplete &amp; charts, and exports reusable markup.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void ingestSlideDrop(SAMPLE_JSON_DROP, 'field_notes.json')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Try sample JSON
                </button>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDropActive(true);
                }}
                onDragLeave={() => setDropActive(false)}
                onDrop={handleSlideDropFile}
                className={`rounded-lg border-2 border-dashed p-5 text-center transition-colors ${
                  dropActive
                    ? 'border-[#1D4ED8] bg-[#EFF6FF]'
                    : 'border-[#CBD5E1] bg-[#F8FAFC]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-[#334155]">
                  <Upload className="h-4 w-4 text-[#1D4ED8]" aria-hidden="true" />
                  <span className="font-medium">
                    Drag &amp; drop a <code className="font-mono text-xs">.csv</code>, <code className="font-mono text-xs">.tsv</code>, <code className="font-mono text-xs">.json</code>, or <code className="font-mono text-xs">.ndjson</code> file here
                  </span>
                  <span className="text-xs text-[#64748B]">— zero server upload</span>
                </div>
              </div>

              {dropError && (
                <div className="flex items-center gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{dropError}</span>
                </div>
              )}

              {dropPreview ? (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  <div className="lg:col-span-6 rounded-lg border border-[#E2E8F0] overflow-hidden">
                    <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 text-xs">
                      <span className="font-mono font-semibold text-[#0F172A]">{dropPreview.tableName}</span>
                      <span className="font-mono text-[#64748B]">
                        {dropPreview.format} · {dropPreview.rows.length} rows
                      </span>
                    </div>
                    <pre className="table-scroll max-h-56 overflow-auto bg-[#0F172A] p-3 font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
                      <code>{dropPreview.htmlSnippet}</code>
                    </pre>
                  </div>

                  <div className="lg:col-span-6 flex flex-col justify-between rounded-lg border border-[#E2E8F0] overflow-hidden">
                    <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 text-xs">
                      <span className="font-semibold text-[#0F172A]">Live HTML table</span>
                      <button
                        type="button"
                        onClick={() => {
                          const sql = `SELECT * FROM "${dropPreview.tableName}"`;
                          setDemoSql(sql);
                          setSlideIdx(2);
                          void runDemoSql(sql);
                        }}
                        className="inline-flex items-center gap-1 font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        Query in Slide 3
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="table-scroll flex-1 overflow-auto max-h-56">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]/50">
                            {dropPreview.columns.map((c) => (
                              <th key={c.key} className="px-3 py-2 font-mono font-semibold text-[#334155] whitespace-nowrap">
                                {c.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F1F5F9]">
                          {dropPreview.rows.slice(0, 8).map((row, rIdx) => (
                            <tr key={rIdx}>
                              {row.map((val, cIdx) => (
                                <td
                                  key={cIdx}
                                  className={`px-3 py-1.5 whitespace-nowrap ${
                                    val === null ? 'font-mono italic text-[#94A3B8]' : 'text-[#0F172A]'
                                  }`}
                                >
                                  {val === null ? 'null' : String(val)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-5 border-t border-[#E2E8F0] pt-5 md:grid-cols-3">
                  <div className="space-y-1">
                    <p className="font-mono text-xs font-semibold text-[#1D4ED8]">01 Parse locally</p>
                    <p className="text-xs leading-relaxed text-[#475569]">
                      RFC-4180 CSV/TSV parser plus JSON arrays, wrapper objects, and line-delimited NDJSON.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <p className="font-mono text-xs font-semibold text-[#1D4ED8]">02 Tag &amp; load</p>
                    <p className="text-xs leading-relaxed text-[#475569]">
                      Emits <code className="font-mono text-[#0F172A]">data-action=&quot;query-table&quot;</code> markup and hydrates DuckDB-Wasm under the filename.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <p className="font-mono text-xs font-semibold text-[#1D4ED8]">03 Explore &amp; export</p>
                    <p className="text-xs leading-relaxed text-[#475569]">
                      Auto-suggests values, detects cross-file joins, visualizes relationships, and copies portable HTML.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Slide 6: Live Scale Benchmark (100k Rows) */}
          {slideIdx === 5 && (
            <div className="flex flex-1 flex-col justify-center space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="max-w-2xl space-y-1">
                  <p className="text-xs font-semibold text-[#64748B]">Verifiable speed</p>
                  <h2 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
                    Live 100,000-row benchmark on this device
                  </h2>
                  <p className="text-sm text-[#475569]">
                    No hardcoded charts. Run the real benchmark right here to prove columnar WebAssembly throughput in front of technical reviewers.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void runLiveBenchmark()}
                  disabled={benchRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  {benchRunning ? 'Running 100k suite…' : benchRows.length ? 'Re-run benchmark' : 'Run 100k benchmark'}
                </button>
              </div>

              {benchError && (
                <div className="flex items-center gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B] font-mono">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{benchError}</span>
                </div>
              )}

              <div className="rounded-lg border border-[#E2E8F0] divide-y divide-[#F1F5F9]">
                {benchRows.length === 0 ? (
                  <div className="px-6 py-14 text-center space-y-1">
                    <p className="text-sm font-medium text-[#334155]">
                      Click <strong>Run 100k benchmark</strong> to generate 100,000 rows in DuckDB-Wasm.
                    </p>
                    <p className="text-xs text-[#64748B]">
                      Measures count, compound range + IS NULL filter, GROUP BY aggregate, and sorted LIMIT 25.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between bg-[#F8FAFC] px-5 py-2.5 text-xs text-[#64748B] font-mono tabular-nums">
                      <span>100,000 synthetic rows</span>
                      <span>Generated in {benchGenMs?.toFixed(1)} ms</span>
                    </div>
                    {benchRows.map((row) => (
                      <div
                        key={row.label}
                        className="grid grid-cols-1 gap-3 px-5 py-4 md:grid-cols-12 md:items-center"
                      >
                        <div className="md:col-span-5 text-sm font-medium text-[#0F172A]">
                          {row.label}
                        </div>
                        <div className="md:col-span-4">
                          <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#F1F5F9]">
                            <div
                              className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                              style={{ width: `${Math.max(4, (row.durationMs / maxBenchMs) * 100)}%` }}
                            />
                          </div>
                        </div>
                        <div className="md:col-span-3 flex items-center justify-between md:justify-end gap-4 font-mono text-xs tabular-nums">
                          <span className="text-[#64748B]">{row.rowsPerSec.toLocaleString()} r/s</span>
                          <span className="font-semibold text-[#0F172A] w-20 text-right">
                            {row.durationMs.toFixed(2)} ms
                          </span>
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Slide 7: Microsoft Ecosystem Fit */}
          {slideIdx === 6 && (
            <div className="flex flex-1 flex-col justify-center space-y-8">
              <div className="max-w-2xl space-y-2">
                <p className="text-xs font-semibold text-[#64748B]">Strategic alignment</p>
                <h2 className="text-3xl font-semibold tracking-tight text-[#0F172A] sm:text-4xl">
                  Immediate fit across Microsoft&apos;s web surfaces
                </h2>
              </div>

              <div className="grid grid-cols-1 divide-y divide-[#E2E8F0] rounded-lg border border-[#E2E8F0] md:grid-cols-2 md:divide-y-0">
                {ECOSYSTEM_FIT.map((item, idx) => (
                  <div
                    key={item.product}
                    className={`p-6 space-y-2 ${idx % 2 === 1 ? 'md:border-l md:border-[#E2E8F0]' : ''} ${
                      idx >= 2 ? 'border-t border-[#E2E8F0]' : ''
                    }`}
                  >
                    <p className="text-xs font-medium text-[#1D4ED8]">{item.surface}</p>
                    <h3 className="text-lg font-semibold text-[#0F172A]">{item.product}</h3>
                    <p className="text-sm leading-relaxed text-[#475569]">{item.value}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Slide 8: Pilot Roadmap & CTA */}
          {slideIdx === 7 && (
            <div className="flex flex-1 flex-col justify-center space-y-8">
              <div className="max-w-2xl space-y-2">
                <p className="text-xs font-semibold text-[#64748B]">Proposed evaluation</p>
                <h2 className="text-3xl font-semibold tracking-tight text-[#0F172A] sm:text-4xl">
                  A low-risk 3-week technical pilot
                </h2>
                <p className="text-[15px] leading-relaxed text-[#475569]">
                  Because omnibox-sql runs purely on the client as a standard ES module, teams can validate real-world value on one internal table without changing a single backend API.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-6 border-t border-[#E2E8F0] pt-8 md:grid-cols-3">
                {PILOT_STEPS.map((step) => (
                  <div key={step.phase} className="space-y-2">
                    <p className="font-mono text-xs font-semibold text-[#1D4ED8]">{step.phase}</p>
                    <h3 className="text-base font-semibold text-[#0F172A]">{step.title}</h3>
                    <p className="text-sm leading-relaxed text-[#475569]">{step.detail}</p>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3 border-t border-[#E2E8F0] pt-6">
                <button
                  type="button"
                  onClick={onOpenWorkbench}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Open full workbench
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={onOpenDocs}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-4 py-2.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
                  Inspect standalone module
                </button>
              </div>
            </div>
          )}

          {/* Slide Footer Navigation */}
          <div className="print:hidden mt-8 flex items-center justify-between gap-4 border-t border-[#F1F5F9] pt-5">
            <button
              type="button"
              onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}
              disabled={slideIdx === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Previous
            </button>

            <span className="font-mono text-xs text-[#64748B] truncate">
              {SLIDES[slideIdx].label}
            </span>

            <button
              type="button"
              onClick={() => setSlideIdx((i) => Math.min(SLIDES.length - 1, i + 1))}
              disabled={slideIdx === SLIDES.length - 1}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1E293B] disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Next
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Direct Slide Jump Strip */}
      <div className="print:hidden flex flex-wrap items-center gap-1.5">
        {SLIDES.map((s, idx) => {
          const active = idx === slideIdx;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSlideIdx(idx)}
              className={`rounded-md px-3 py-1.5 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-[#0F172A] text-white'
                  : 'bg-white border border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] hover:border-[#CBD5E1]'
              }`}
            >
              {s.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
