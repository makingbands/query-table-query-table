import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Pause, Play, RotateCcw, StepForward } from 'lucide-react';
import {
  DiscoveredRelationship,
  RelationshipKind,
  TableProfileReport,
} from '../lib/dataProfiler';
import {
  CompilerStatus,
  QueueSnapshot,
  STRATEGY_LABELS,
} from '../lib/queryQueue';
import {
  RelationshipChartData,
  fetchRelationshipChartData,
} from '../lib/relationshipChart';
import {
  SignalKind,
  SpectralAnalysisReport,
  detectTimeAxisCandidates,
  runSpectralAnalysisInDuckDB,
} from '../lib/spectralAnalysis';
import { quoteIdentifier } from '../lib/queryTable';
import { MultiViewPanel } from './MultiViewPanel';
import { PeriodogramChart } from './PeriodogramChart';
import { RelationshipChart } from './RelationshipChart';

interface InsightsPanelProps {
  report: TableProfileReport | null;
  profiling: boolean;
  onRunSql: (sql: string) => void;
  queueSnapshot?: QueueSnapshot | null;
  onQueuePauseToggle?: () => void;
  onQueueStep?: () => void;
  onQueueClear?: () => void;
  onQueueIntervalChange?: (ms: number) => void;
}

type InsightTab = 'relationships' | 'multiview' | 'spectral' | 'queries' | 'queue' | 'profiles';

const SIGNAL_KIND_LABELS: Record<SignalKind, string> = {
  amplitude: 'Amplitude',
  volume: 'Row volume',
  category_volume: 'Category volume',
};

const STATUS_LABELS: Record<CompilerStatus, string> = {
  idle: 'Idle',
  running: 'Compiling slowly',
  paused: 'Paused',
  throttled: 'Yielding to foreground',
  complete: 'Queue complete',
};

const CLOCK_OPTIONS = [
  { label: '0.6s', ms: 600 },
  { label: '1.5s', ms: 1500 },
  { label: '3s', ms: 3000 },
  { label: '5s', ms: 5000 },
];

const KIND_LABELS: Record<RelationshipKind, string> = {
  correlation: 'Correlation',
  group_shift: 'Group shift',
  null_coupling: 'Null association',
  functional_dep: 'Dependency',
  cross_table_join: 'Joinable key',
};

function fmtStat(val: number | string | null | undefined): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    return Number.isInteger(val) ? val.toLocaleString() : Number(val.toFixed(2)).toLocaleString();
  }
  return val;
}

export function InsightsPanel({
  report,
  profiling,
  onRunSql,
  queueSnapshot,
  onQueuePauseToggle,
  onQueueStep,
  onQueueClear,
  onQueueIntervalChange,
}: InsightsPanelProps) {
  const [activeTab, setActiveTab] = useState<InsightTab>('relationships');
  const [queueFilter, setQueueFilter] = useState<'all' | 'user' | 'compiler'>('all');
  const [selectedRelId, setSelectedRelId] = useState<string | null>(null);
  const [chartData, setChartData] = useState<RelationshipChartData | null>(null);
  const [chartLoading, setChartLoading] = useState<boolean>(false);

  const [spectralReport, setSpectralReport] = useState<SpectralAnalysisReport | null>(null);
  const [spectralLoading, setSpectralLoading] = useState<boolean>(false);
  const [spectralAxisOverride, setSpectralAxisOverride] = useState<string | undefined>(undefined);
  const [spectralDetrend, setSpectralDetrend] = useState<boolean>(true);
  const [spectralAxisMode, setSpectralAxisMode] = useState<'period' | 'frequency'>('period');
  const [selectedSignalId, setSelectedSignalId] = useState<string | null>(null);

  const relationships = report?.relationships ?? [];
  const suggestedQueries = report?.suggestedQueries ?? [];
  const columns = report?.columns ?? [];
  const detectedTimeAxes = useMemo(() => detectTimeAxisCandidates(columns), [columns]);
  const queueEntries = queueSnapshot?.queue ?? [];
  const prunedEntries = queueSnapshot?.pruned ?? [];
  const filteredQueueEntries =
    queueFilter === 'all'
      ? queueEntries
      : queueEntries.filter((q) => q.source === queueFilter);

  // Reset axis override whenever table changes
  useEffect(() => {
    setSpectralAxisOverride(undefined);
    setSpectralReport(null);
    setSelectedSignalId(null);
  }, [report?.tableName]);

  // Run Lomb-Scargle spectral analysis on demand when the Spectral tab is active
  useEffect(() => {
    if (!report || activeTab !== 'spectral') return;
    if (detectedTimeAxes.length === 0) {
      setSpectralReport({
        tableName: report.tableName,
        axes: [],
        selectedAxis: null,
        signals: [],
        totalColumnsScanned: report.columns.length,
        analyzedMs: 0,
        detrended: spectralDetrend,
      });
      return;
    }

    let cancelled = false;
    setSpectralLoading(true);
    runSpectralAnalysisInDuckDB(report.tableName, report.columns, {
      axisColumnOverride: spectralAxisOverride,
      detrend: spectralDetrend,
    })
      .then((res) => {
        if (cancelled) return;
        setSpectralReport(res);
        setSelectedSignalId((prev) =>
          prev && res.signals.some((s) => s.id === prev) ? prev : res.signals[0]?.id ?? null
        );
      })
      .catch(() => {
        if (!cancelled) setSpectralReport(null);
      })
      .finally(() => {
        if (!cancelled) setSpectralLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [report, activeTab, detectedTimeAxes.length, spectralAxisOverride, spectralDetrend]);

  const selectedSignal =
    spectralReport?.signals.find((s) => s.id === selectedSignalId) ||
    spectralReport?.signals[0] ||
    null;

  // Auto-select strongest relationship whenever report changes
  useEffect(() => {
    if (relationships.length === 0) {
      setSelectedRelId(null);
      setChartData(null);
      return;
    }
    setSelectedRelId((prev) =>
      prev && relationships.some((r) => r.id === prev) ? prev : relationships[0].id
    );
  }, [relationships]);

  const selectedRel: DiscoveredRelationship | null =
    relationships.find((r) => r.id === selectedRelId) || relationships[0] || null;

  // Fetch exact DuckDB visualization data for the selected relationship
  useEffect(() => {
    if (!report || !selectedRel || activeTab !== 'relationships') return;
    let cancelled = false;
    setChartLoading(true);
    fetchRelationshipChartData(report.tableName, selectedRel)
      .then((data) => {
        if (!cancelled) setChartData(data);
      })
      .catch(() => {
        if (!cancelled) setChartData(null);
      })
      .finally(() => {
        if (!cancelled) setChartLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [report, selectedRel, activeTab]);

  const handleFilterTopValue = (colName: string, value: string, isNumeric: boolean) => {
    const literal =
      isNumeric && /^-?(?:\d+\.?\d*|\.\d+)$/.test(value)
        ? value
        : `'${value.replace(/'/g, "''")}'`;
    onRunSql(`SELECT * FROM table WHERE ${quoteIdentifier(colName)} = ${literal}`);
  };

  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
      {/* Header + Segmented View Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-sm font-semibold text-[#0F172A]">Data relationships &amp; query builder</h2>
          {report && !profiling && (
            <span className="font-mono text-xs text-[#64748B] tabular-nums">
              · {relationships.length} relationship{relationships.length === 1 ? '' : 's'} · {report.profiledMs.toFixed(0)} ms
            </span>
          )}
          {profiling && (
            <span className="text-xs text-[#64748B]">· Profiling in DuckDB-Wasm…</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('relationships')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'relationships'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Relationships ({relationships.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('multiview')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'multiview'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Multi-view
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('spectral')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'spectral'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Spectral{detectedTimeAxes.length > 0 ? ` (${detectedTimeAxes.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('queries')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'queries'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Query ideas ({suggestedQueries.length})
          </button>
          {queueSnapshot && (
            <button
              type="button"
              onClick={() => setActiveTab('queue')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'queue'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Query queue ({queueSnapshot.queueSize})
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('profiles')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'profiles'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Column profiles ({columns.length})
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {profiling && !report ? (
        <div className="grid grid-cols-1 divide-y divide-[#F1F5F9] md:grid-cols-12 md:divide-x md:divide-y-0">
          <div className="md:col-span-5 p-5 space-y-3">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="h-3.5 w-36 animate-pulse rounded bg-[#E2E8F0]" />
                <div className="h-3 w-full animate-pulse rounded bg-[#F1F5F9]" />
              </div>
            ))}
          </div>
          <div className="md:col-span-7 p-5">
            <div className="h-52 w-full animate-pulse rounded-lg bg-[#F1F5F9]" />
          </div>
        </div>
      ) : activeTab === 'relationships' ? (
        relationships.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <p className="text-sm font-medium text-[#334155]">
              No strong statistical relationships detected in this table yet.
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Try importing a multi-column dataset or switching to the <strong>Query ideas</strong> tab to inspect aggregates and cohorts.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 divide-y divide-[#E2E8F0] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Left: Selectable relationship list */}
            <div className="lg:col-span-5 divide-y divide-[#F1F5F9] max-h-[420px] overflow-y-auto">
              {relationships.map((rel) => {
                const isSelected = selectedRel?.id === rel.id;
                return (
                  <button
                    key={rel.id}
                    type="button"
                    onClick={() => setSelectedRelId(rel.id)}
                    className={`block w-full p-4 text-left transition-colors cursor-pointer ${
                      isSelected ? 'bg-[#EFF6FF]/70' : 'hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B]">
                      <span>{KIND_LABELS[rel.kind]}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`font-mono font-medium tabular-nums ${
                          isSelected ? 'text-[#1D4ED8]' : 'text-[#0F172A]'
                        }`}
                      >
                        {rel.evidence}
                      </span>
                    </div>
                    <p
                      className={`mt-1 text-sm font-semibold ${
                        isSelected ? 'text-[#1E3A8A]' : 'text-[#0F172A]'
                      }`}
                    >
                      {rel.title}
                    </p>
                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#475569]">
                      {rel.summary}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* Right: Live DuckDB visualization */}
            <div className="lg:col-span-7 flex flex-col justify-between p-5 space-y-4">
              {selectedRel && (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 text-xs text-[#64748B]">
                        <span>{KIND_LABELS[selectedRel.kind]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono font-semibold text-[#1D4ED8] tabular-nums">
                          {selectedRel.evidence}
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-[#0F172A]">
                        {selectedRel.title}
                      </h3>
                    </div>

                    <button
                      type="button"
                      onClick={() => onRunSql(selectedRel.sql)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Run query
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="flex-1 flex flex-col justify-center">
                    {chartLoading ? (
                      <div className="h-52 w-full animate-pulse rounded-lg bg-[#F1F5F9]" />
                    ) : chartData ? (
                      <RelationshipChart data={chartData} onFilterSql={onRunSql} />
                    ) : (
                      <div className="rounded-lg bg-[#F8FAFC] px-4 py-10 text-center text-xs text-[#64748B]">
                        Chart preview unavailable for this relationship. Click <strong>Run query</strong> to inspect rows directly.
                      </div>
                    )}
                  </div>

                  <div className="border-t border-[#F1F5F9] pt-3">
                    <code className="block truncate font-mono text-[11px] text-[#64748B]">
                      {selectedRel.sql}
                    </code>
                  </div>
                </>
              )}
            </div>
          </div>
        )
      ) : activeTab === 'multiview' && report ? (
        <MultiViewPanel
          tableName={report.tableName}
          columns={report.columns}
          rowCountHint={report.rowCount}
          onRunSql={onRunSql}
        />
      ) : activeTab === 'queries' ? (
        <div className="grid grid-cols-1 divide-y divide-[#F1F5F9] lg:grid-cols-2 lg:divide-x">
          {suggestedQueries.map((item) => (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-3 p-4 hover:bg-[#F8FAFC]/80 transition-colors"
            >
              <div className="space-y-1">
                <div className="text-xs text-[#64748B]">{item.pattern}</div>
                <p className="text-sm font-semibold text-[#0F172A]">{item.title}</p>
                <p className="text-[13px] leading-relaxed text-[#475569]">{item.reason}</p>
              </div>
              <div className="flex items-center justify-between gap-3 pt-1">
                <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[#64748B]">
                  {item.sql}
                </code>
                <button
                  type="button"
                  onClick={() => onRunSql(item.sql)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Run query
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : activeTab === 'queue' && queueSnapshot ? (
        <div className="divide-y divide-[#E2E8F0]">
          {/* Queue Control Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-[#F8FAFC]/50 px-4 py-3 text-xs text-[#64748B]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
              <span className="font-sans font-medium text-[#0F172A]">
                {STATUS_LABELS[queueSnapshot.status]}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {queueSnapshot.queueSize}/{queueSnapshot.maxQueueSize} queued
              </span>
              <span aria-hidden="true">·</span>
              <span>{queueSnapshot.prunedCount} pruned</span>
              <span aria-hidden="true">·</span>
              <span>
                {queueSnapshot.cursor}/{queueSnapshot.totalPlanned} explored
              </span>
              {queueSnapshot.totalColumnCount > queueSnapshot.activeColumnCount && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {queueSnapshot.activeColumnCount} of {queueSnapshot.totalColumnCount} cols sampled
                  </span>
                </>
              )}
              {queueSnapshot.lastCompileMs !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>last {queueSnapshot.lastCompileMs.toFixed(1)} ms</span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-[#F1F5F9] p-0.5">
                {CLOCK_OPTIONS.map((opt) => {
                  const active = queueSnapshot.tickIntervalMs === opt.ms;
                  return (
                    <button
                      key={opt.ms}
                      type="button"
                      onClick={() => onQueueIntervalChange?.(opt.ms)}
                      className={`rounded px-2 py-0.5 font-mono text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                      title={`Compile one candidate every ${opt.label} while browser is idle`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => onQueuePauseToggle?.()}
                disabled={queueSnapshot.status === 'complete' || queueSnapshot.status === 'idle'}
                className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {queueSnapshot.status === 'paused' ? (
                  <>
                    <Play className="h-3 w-3" aria-hidden="true" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="h-3 w-3" aria-hidden="true" />
                    Pause
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => onQueueStep?.()}
                disabled={queueSnapshot.status === 'complete' || queueSnapshot.status === 'idle'}
                className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                title="Compile one candidate immediately"
              >
                <StepForward className="h-3 w-3" aria-hidden="true" />
                Step
              </button>

              <button
                type="button"
                onClick={() => onQueueClear?.()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#64748B] hover:bg-[#E2E8F0]/60 hover:text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer"
                title="Clear queued queries and restart plan"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Reset
              </button>
            </div>
          </div>

          {/* Two-column split: Verified Queue & Pruned Paths */}
          <div className="grid grid-cols-1 divide-y divide-[#E2E8F0] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <div className="lg:col-span-7 flex flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-[#F1F5F9] px-4 py-2.5">
                <span className="text-xs font-semibold text-[#334155]">
                  Verified queue ({filteredQueueEntries.length})
                </span>
                <div className="flex items-center gap-1 text-[11px]">
                  {(['all', 'user', 'compiler'] as const).map((key) => {
                    const label = key === 'all' ? 'All' : key === 'user' ? 'User reused' : 'Compiled';
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setQueueFilter(key)}
                        className={`rounded px-2 py-0.5 font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          queueFilter === key
                            ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {filteredQueueEntries.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs text-[#64748B]">
                  {queueFilter === 'user'
                    ? 'No user-executed queries recorded for this table yet. Run a query in the omnibox to accumulate it here.'
                    : 'Waiting for the next slow idle tick to compile and verify a candidate query.'}
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9] max-h-[340px] overflow-y-auto">
                  {filteredQueueEntries.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-start justify-between gap-3 px-4 py-3 hover:bg-[#F8FAFC] transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#64748B]">
                          <span className={entry.source === 'user' ? 'font-medium text-[#1D4ED8]' : ''}>
                            {entry.source === 'user' ? 'User executed' : STRATEGY_LABELS[entry.strategy]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {entry.tokens.length} tokens
                          </span>
                          {entry.reuseCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-[#0F172A] tabular-nums">
                                reused {entry.reuseCount}×
                              </span>
                            </>
                          )}
                          {entry.compileMs > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {entry.compileMs.toFixed(1)} ms
                              </span>
                            </>
                          )}
                          {entry.rowSampleStatus === 'non_empty' && entry.source === 'compiler' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>non-empty</span>
                            </>
                          )}
                        </div>
                        <code className="block font-mono text-[12px] leading-snug text-[#0F172A] break-words">
                          {entry.sql}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRunSql(entry.sql)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Run
                        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 flex flex-col">
              <div className="border-b border-[#F1F5F9] px-4 py-2.5">
                <span className="text-xs font-semibold text-[#334155]">
                  Pruned paths ({prunedEntries.length})
                </span>
              </div>
              {prunedEntries.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs text-[#64748B]">
                  No failing or 0-row paths pruned yet. Any candidate rejected by <code className="font-mono">EXPLAIN</code> or empty-row probe is removed here so it is never retried.
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9] max-h-[340px] overflow-y-auto">
                  {prunedEntries.map((item) => (
                    <div key={item.id} className="px-4 py-2.5 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#64748B]">
                        <span>{STRATEGY_LABELS[item.strategy]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#B45309] font-medium">{item.reason}</span>
                      </div>
                      <code className="block truncate font-mono text-[11px] text-[#64748B]">
                        {item.sampleSql}
                      </code>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : activeTab === 'spectral' ? (
        spectralLoading && !spectralReport ? (
          <div className="grid grid-cols-1 divide-y divide-[#F1F5F9] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <div className="lg:col-span-4 p-5 space-y-3">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="space-y-1.5">
                  <div className="h-3.5 w-32 animate-pulse rounded bg-[#E2E8F0]" />
                  <div className="h-3 w-full animate-pulse rounded bg-[#F1F5F9]" />
                </div>
              ))}
            </div>
            <div className="lg:col-span-8 p-5">
              <div className="h-64 w-full animate-pulse rounded-lg bg-[#F1F5F9]" />
            </div>
          </div>
        ) : detectedTimeAxes.length === 0 ? (
          <div className="px-5 py-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-[#334155]">
              No time-series or ordered sequence column detected in this table.
            </p>
            <p className="text-xs text-[#64748B] max-w-lg mx-auto">
              Switch to <strong>Sensor readings</strong> or <strong>Order ledger</strong>, or drop a CSV/JSON with a <code className="font-mono text-[#0F172A]">DATE</code>, <code className="font-mono text-[#0F172A]">TIMESTAMP</code>, ISO date string, or ordered step column to compute Lomb-Scargle periodograms.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E2E8F0]">
            {/* Spectral Control Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-[#F8FAFC]/50 px-4 py-2.5 text-xs text-[#64748B]">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-[#0F172A]">X-axis:</span>
                <div className="flex flex-wrap items-center gap-1">
                  {detectedTimeAxes.map((axis) => {
                    const active =
                      (spectralReport?.selectedAxis?.columnName ?? detectedTimeAxes[0].columnName) ===
                      axis.columnName;
                    return (
                      <button
                        key={axis.columnName}
                        type="button"
                        onClick={() => setSpectralAxisOverride(axis.columnName)}
                        className={`rounded px-2 py-0.5 font-mono text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          active
                            ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                            : 'text-[#475569] hover:text-[#0F172A]'
                        }`}
                      >
                        {axis.label}
                      </button>
                    );
                  })}
                </div>
                {spectralReport && (
                  <span className="font-mono tabular-nums">
                    · {spectralReport.signals.length} candidate{spectralReport.signals.length === 1 ? '' : 's'} ·{' '}
                    {spectralReport.analyzedMs.toFixed(0)} ms
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSpectralDetrend((v) => !v)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    spectralDetrend
                      ? 'border-[#93C5FD] bg-[#EFF6FF] text-[#1D4ED8]'
                      : 'border-[#CBD5E1] bg-white text-[#475569] hover:text-[#0F172A]'
                  }`}
                  title="Remove linear trend before computing periodogram to avoid low-frequency leakage"
                >
                  {spectralDetrend ? 'Linear detrend: on' : 'Linear detrend: off'}
                </button>

                <div className="flex items-center gap-0.5 rounded-md border border-[#E2E8F0] bg-[#F1F5F9] p-0.5">
                  {(['period', 'frequency'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setSpectralAxisMode(mode)}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium capitalize transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        spectralAxisMode === mode
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {!spectralReport || spectralReport.signals.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-[#64748B]">
                Need at least 6 distinct time points with non-zero variance in numeric amplitude or row volume to compute a periodogram.
              </div>
            ) : (
              <div className="grid grid-cols-1 divide-y divide-[#E2E8F0] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                {/* Left: Candidate amplitude/volume signals ranked by lowest FAP */}
                <div className="lg:col-span-4 divide-y divide-[#F1F5F9] max-h-[430px] overflow-y-auto">
                  {spectralReport.signals.map((sig) => {
                    const isSelected = selectedSignal?.id === sig.id;
                    const isSig = sig.falseAlarmProb < 0.05;
                    const shortU =
                      sig.unitLabel === 'days'
                        ? 'd'
                        : sig.unitLabel === 'hours'
                          ? 'h'
                          : sig.unitLabel === 'minutes'
                            ? 'm'
                            : sig.unitLabel === 'seconds'
                              ? 's'
                              : ' steps';
                    return (
                      <button
                        key={sig.id}
                        type="button"
                        onClick={() => setSelectedSignalId(sig.id)}
                        className={`block w-full p-4 text-left transition-colors cursor-pointer ${
                          isSelected ? 'bg-[#EFF6FF]/70' : 'hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#64748B]">
                          <span>{SIGNAL_KIND_LABELS[sig.signalKind]}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-mono font-medium tabular-nums ${
                              isSig ? 'text-[#1D4ED8]' : 'text-[#475569]'
                            }`}
                          >
                            {sig.falseAlarmProb < 0.001
                              ? 'p < 0.001'
                              : `p = ${sig.falseAlarmProb.toFixed(2)}`}
                          </span>
                        </div>
                        <p
                          className={`mt-1 font-mono text-[13px] font-semibold truncate ${
                            isSelected ? 'text-[#1E3A8A]' : 'text-[#0F172A]'
                          }`}
                        >
                          {sig.signalLabel}
                        </p>
                        <p className="mt-0.5 font-mono text-[11.5px] text-[#475569] tabular-nums">
                          Peak {sig.peak.period.toFixed(2)}
                          {shortU} · amp {sig.peak.amplitude.toFixed(2)} ·{' '}
                          {(sig.peak.normPower * 100).toFixed(0)}% var
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Right: Time series + Lomb-Scargle Periodogram */}
                <div className="lg:col-span-8 flex flex-col justify-between p-5 space-y-4">
                  {selectedSignal && (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#64748B]">
                            <span>{SIGNAL_KIND_LABELS[selectedSignal.signalKind]}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[#0F172A] tabular-nums">
                              Lomb-Scargle periodogram
                            </span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={`font-mono font-medium tabular-nums ${
                                selectedSignal.falseAlarmProb < 0.05
                                  ? 'text-[#1D4ED8]'
                                  : 'text-[#64748B]'
                              }`}
                            >
                              {selectedSignal.falseAlarmProb < 0.05
                                ? 'above α=0.05 threshold'
                                : 'below α=0.05 (likely noise)'}
                            </span>
                          </div>
                          <h3 className="text-base font-semibold text-[#0F172A]">
                            {selectedSignal.signalLabel} over {selectedSignal.axisColumn}
                          </h3>
                        </div>

                        <button
                          type="button"
                          onClick={() => onRunSql(selectedSignal.sql)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Run series SQL
                          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      <div className={spectralLoading ? 'opacity-60 transition-opacity' : ''}>
                        <PeriodogramChart signal={selectedSignal} axisMode={spectralAxisMode} />
                      </div>

                      <div className="border-t border-[#F1F5F9] pt-3">
                        <code className="block truncate font-mono text-[11px] text-[#64748B]">
                          {selectedSignal.sql}
                        </code>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      ) : (
        <div className="table-scroll overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]/50">
                <th className="px-4 py-2.5 text-xs font-semibold text-[#334155] whitespace-nowrap">Column</th>
                <th className="px-4 py-2.5 text-xs font-semibold text-[#334155] whitespace-nowrap">Type</th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-[#334155] whitespace-nowrap">Nulls</th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-[#334155] whitespace-nowrap">Distinct</th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-[#334155] whitespace-nowrap">Min / Median / Max</th>
                <th className="px-4 py-2.5 text-xs font-semibold text-[#334155]">Top values (click to filter)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {columns.map((col) => (
                <tr key={col.name} className="hover:bg-[#F8FAFC]">
                  <td className="px-4 py-2.5 font-mono text-xs font-semibold text-[#0F172A] whitespace-nowrap">
                    {col.label}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-[#64748B] whitespace-nowrap">
                    {col.type}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    {col.nullCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => onRunSql(`SELECT * FROM table WHERE ${quoteIdentifier(col.name)} IS NULL`)}
                        className="text-[#B45309] hover:underline cursor-pointer"
                        title={`Filter rows where ${col.name} IS NULL`}
                      >
                        {col.nullCount} ({col.nullPct.toFixed(0)}%)
                      </button>
                    ) : (
                      <span className="text-[#94A3B8]">0</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-[#334155] tabular-nums whitespace-nowrap">
                    {col.distinctCount.toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-[#475569] tabular-nums whitespace-nowrap">
                    {col.isNumeric
                      ? `${fmtStat(col.min)} / ${fmtStat(col.median)} / ${fmtStat(col.max)}`
                      : `${fmtStat(col.min)} → ${fmtStat(col.max)}`}
                  </td>
                  <td className="px-4 py-2.5">
                    {col.topValues.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                        {col.topValues.slice(0, 4).map((tv) => (
                          <button
                            key={tv.value}
                            type="button"
                            onClick={() => handleFilterTopValue(col.name, tv.value, col.isNumeric)}
                            className="font-mono text-[#1D4ED8] hover:underline whitespace-nowrap cursor-pointer"
                            title={`Filter WHERE ${col.name} = ${tv.value}`}
                          >
                            {tv.value} <span className="text-[#94A3B8]">({tv.count})</span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-[#94A3B8]">Continuous values</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
