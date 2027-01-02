import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, RotateCcw } from 'lucide-react';
import { ColumnProfile } from '../lib/dataProfiler';
import { quoteIdentifier } from '../lib/queryTable';
import {
  KernelPreference,
  ScatterPoint,
  TRANSFORM_TEMPLATES,
  TransformTemplateId,
  TransformVectorResult,
  runStreamTransformVector,
} from '../lib/streamTransformVector';

interface MultiViewPanelProps {
  tableName: string;
  columns: ColumnProfile[];
  rowCountHint?: number;
  onRunSql: (sql: string) => void;
}

function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (Math.abs(val) >= 1000) {
    return val.toLocaleString(undefined, { maximumFractionDigits: 1 });
  }
  return Number.isInteger(val) ? String(val) : Number(val.toFixed(digits)).toString();
}

function fmtXTick(val: number, isTime: boolean): string {
  if (isTime && val > 1e11) {
    return new Date(val).toISOString().slice(5, 16).replace('T', ' ');
  }
  return fmtNum(val, 1);
}

function escapeSqlLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

export function MultiViewPanel({ tableName, columns, rowCountHint, onRunSql }: MultiViewPanelProps) {
  const [templateId, setTemplateId] = useState<TransformTemplateId>('distribution_groups');
  const [kernelPref, setKernelPref] = useState<KernelPreference>('auto');
  const [activeGroupFilter, setActiveGroupFilter] = useState<string | null>(null);
  const [numericOverride, setNumericOverride] = useState<string>('');
  const [result, setResult] = useState<TransformVectorResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [hoveredPoint, setHoveredPoint] = useState<ScatterPoint | null>(null);

  const numericColumns = useMemo(
    () => columns.filter((c) => c.isNumeric && c.distinctCount >= 2),
    [columns]
  );

  // Reset overrides when table changes
  useEffect(() => {
    setActiveGroupFilter(null);
    setNumericOverride('');
    setResult(null);
    setError(null);
    setHoveredPoint(null);
  }, [tableName]);

  const whereClause = useMemo(() => {
    if (!activeGroupFilter || !result?.groupLabel) return null;
    const gCol = quoteIdentifier(result.groupLabel);
    if (activeGroupFilter === '(null)') return `${gCol} IS NULL`;
    if (activeGroupFilter === '(other)') return null;
    return `CAST(${gCol} AS VARCHAR) = ${escapeSqlLiteral(activeGroupFilter)}`;
  }, [activeGroupFilter, result?.groupLabel]);

  useEffect(() => {
    if (numericColumns.length === 0) {
      setResult(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    runStreamTransformVector(tableName, columns, {
      templateId,
      numericColumn: numericOverride || undefined,
      whereClause,
      kernelPreference: kernelPref,
      rowCountHint,
    })
      .then((res) => {
        if (!cancelled) {
          setResult(res);
          setHoveredPoint(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to execute stream transform vector.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tableName, columns, numericColumns.length, templateId, numericOverride, whereClause, kernelPref, rowCountHint]);

  if (numericColumns.length === 0) {
    return (
      <div className="px-5 py-10 text-center space-y-1">
        <p className="text-sm font-medium text-[#334155]">
          No numeric columns available for stream vector aggregation.
        </p>
        <p className="text-xs text-[#64748B]">
          Load a dataset with at least one numeric column (such as <strong>Test 100k rows</strong> in Import file) to update all views in one Arrow batch pass.
        </p>
      </div>
    );
  }

  const maxHistCount = Math.max(1, ...(result?.histogram.map((b) => b.count) ?? [1]));
  const maxGroupAvg = Math.max(
    1e-6,
    ...(result?.groups.map((g) => Math.abs(g.max)) ?? [1])
  );
  const minGroupMin = Math.min(0, ...(result?.groups.map((g) => g.min) ?? [0]));
  const groupSpan = Math.max(1e-6, maxGroupAvg - minGroupMin);

  // Scatter bounds
  const scatter = result?.scatter ?? [];
  const xMin = scatter.length ? Math.min(...scatter.map((p) => p.x)) : 0;
  const xMax = scatter.length ? Math.max(...scatter.map((p) => p.x)) : 1;
  const yMin = scatter.length ? Math.min(...scatter.map((p) => p.y)) : 0;
  const yMax = scatter.length ? Math.max(...scatter.map((p) => p.y)) : 1;
  const xSpan = Math.max(1e-9, xMax - xMin);
  const ySpan = Math.max(1e-9, yMax - yMin);

  const svgW = 460;
  const svgH = 180;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const mean = result?.summary.mean ?? null;
  const stdDev = result?.summary.stdDev ?? null;
  const toY = (val: number) => padT + plotH - ((val - yMin) / ySpan) * plotH;
  const toX = (val: number) => padL + ((val - xMin) / xSpan) * plotW;

  const handleGroupToggle = (key: string) => {
    if (key === '(other)') return;
    setActiveGroupFilter((prev) => (prev === key ? null : key));
  };

  return (
    <div className="divide-y divide-[#E2E8F0]">
      {/* Vector Template & Metric Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#F8FAFC]/60 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#E2E8F0] bg-[#F1F5F9] p-0.5">
          {TRANSFORM_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => setTemplateId(tpl.id)}
              className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                templateId === tpl.id
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
              title={tpl.description}
            >
              {tpl.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            className="flex items-center gap-0.5 rounded-md border border-[#E2E8F0] bg-[#F1F5F9] p-0.5"
            role="group"
            aria-label="Compute kernel"
          >
            {(['auto', 'webgpu', 'cpu'] as const).map((k) => {
              const label = k === 'auto' ? 'Auto' : k === 'webgpu' ? 'WebGPU' : 'CPU';
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKernelPref(k)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    kernelPref === k
                      ? 'bg-white text-[#1D4ED8] shadow-xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                  title={
                    k === 'webgpu'
                      ? 'Use 2-pass WGSL compute shader (auto-falls back if unavailable)'
                      : k === 'cpu'
                        ? 'Run typed-array Arrow CPU kernel'
                        : 'Prefer WebGPU WGSL, fallback to typed-array CPU'
                  }
                >
                  {label}
                </button>
              );
            })}
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-[#64748B]">
            <span>Metric:</span>
            <select
              value={numericOverride || result?.numericLabel || numericColumns[0].name}
              onChange={(e) => setNumericOverride(e.target.value)}
              className="rounded border border-[#CBD5E1] bg-white px-2 py-1 font-mono text-[11px] text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
            >
              {numericColumns.map((col) => (
                <option key={col.name} value={col.name}>
                  {col.name}
                </option>
              ))}
            </select>
          </label>

          {activeGroupFilter && (
            <button
              type="button"
              onClick={() => setActiveGroupFilter(null)}
              className="inline-flex items-center gap-1 rounded-md border border-[#93C5FD] bg-[#EFF6FF] px-2 py-1 font-mono text-[11px] font-medium text-[#1D4ED8] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {result?.groupLabel} = {activeGroupFilter}
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          {result && (
            <button
              type="button"
              onClick={() => onRunSql(result.sql)}
              className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open SQL
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Measured Single-Pass Stream Telemetry Strip */}
      {result && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[11px] text-[#64748B] font-mono tabular-nums bg-white">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-sans font-semibold text-[#0F172A]">
              {result.kernelUsed === 'webgpu_wgsl' ? 'WebGPU WGSL' : 'Arrow typed CPU'}
            </span>
            {result.adapterLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#475569]">{result.adapterLabel}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{result.rowsProcessed.toLocaleString()} rows</span>
            <span aria-hidden="true">·</span>
            <span>{result.batchCount} batch{result.batchCount === 1 ? '' : 'es'}</span>
            <span aria-hidden="true">·</span>
            <span className="text-[#1D4ED8] font-semibold">{result.durationMs.toFixed(1)} ms total</span>
            <span aria-hidden="true">·</span>
            <span>
              pack {result.packMs.toFixed(1)} / {result.kernelUsed === 'webgpu_wgsl' ? 'gpu' : 'cpu'} {result.computeMs.toFixed(1)} ms
            </span>
            {result.fallbackReason && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-sans text-[#B45309]">{result.fallbackReason}</span>
              </>
            )}
          </div>
          <span className="hidden md:inline text-[#94A3B8] truncate">
            [{result.transforms.join(' · ')}]
          </span>
        </div>
      )}

      {error && (
        <div className="px-4 py-4 text-xs text-[#991B1B] bg-[#FEF2F2] font-mono">{error}</div>
      )}

      {loading && !result ? (
        <div className="grid grid-cols-1 gap-4 p-5 md:grid-cols-2">
          <div className="h-44 animate-pulse rounded-lg bg-[#F1F5F9]" />
          <div className="h-44 animate-pulse rounded-lg bg-[#F1F5F9]" />
        </div>
      ) : result ? (
        <div className={`divide-y divide-[#E2E8F0] transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {/* T0: Online Welford Summary Row */}
          <div className="grid grid-cols-2 divide-x divide-[#F1F5F9] sm:grid-cols-5">
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">T0 · Valid / Null</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {result.summary.count.toLocaleString()}
                <span className="font-normal text-[#94A3B8]"> / {result.summary.nullCount.toLocaleString()}</span>
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">Mean</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {fmtNum(result.summary.mean)}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">Std dev (Welford)</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {fmtNum(result.summary.stdDev)}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">Min → Max</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-[#0F172A] tabular-nums truncate">
                {fmtNum(result.summary.min)} → {fmtNum(result.summary.max)}
              </div>
            </div>
            <div className="px-4 py-3 col-span-2 sm:col-span-1 border-t border-[#F1F5F9] sm:border-t-0">
              <div className="text-[11px] text-[#64748B]">Sum</div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-[#0F172A] tabular-nums truncate">
                {fmtNum(result.summary.sum, 1)}
              </div>
            </div>
          </div>

          {/* T1 Histogram + T3 Scatter Grid */}
          <div className="grid grid-cols-1 divide-y divide-[#E2E8F0] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* T1: Dynamic Single-Pass Histogram */}
            <div className="lg:col-span-5 p-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#0F172A]">T1 · Distribution histogram</span>
                <span className="font-mono text-[11px] text-[#64748B]">
                  {result.numericLabel} · 16 bins
                </span>
              </div>

              <svg
                viewBox="0 0 360 180"
                className="w-full h-44"
                role="img"
                aria-label={`Histogram of ${result.numericLabel}`}
              >
                <line x1={32} y1={148} x2={348} y2={148} stroke="#E2E8F0" strokeWidth={1} />
                {result.histogram.map((bin, idx) => {
                  const slotW = (348 - 32) / Math.max(1, result.histogram.length);
                  const barW = Math.max(4, slotW - 3);
                  const h = (bin.count / maxHistCount) * 126;
                  const x = 32 + idx * slotW + 1.5;
                  const y = 148 - h;
                  return (
                    <g key={idx}>
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={Math.max(bin.count > 0 ? 2 : 0, h)}
                        rx={2}
                        fill="#1D4ED8"
                        fillOpacity={0.82}
                      >
                        <title>
                          [{fmtNum(bin.start, 1)}, {fmtNum(bin.end, 1)}]: {bin.count.toLocaleString()} rows
                        </title>
                      </rect>
                    </g>
                  );
                })}
                <text x={32} y={166} fontSize={10} fill="#64748B" fontFamily="monospace">
                  {fmtNum(result.summary.min, 1)}
                </text>
                <text x={348} y={166} fontSize={10} fill="#64748B" textAnchor="end" fontFamily="monospace">
                  {fmtNum(result.summary.max, 1)}
                </text>
                <text x={28} y={24} fontSize={10} fill="#94A3B8" textAnchor="end" fontFamily="monospace">
                  {maxHistCount.toLocaleString()}
                </text>
              </svg>
            </div>

            {/* T3: Deterministic Reservoir Scatter / Trend */}
            <div className="lg:col-span-7 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#0F172A]">
                  T3 · {templateId === 'time_anomaly' ? 'Trend & ±2σ bounds' : 'Reservoir scatter'}
                </span>
                <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
                  {result.yLabel} vs {result.xLabel} · {result.scatter.length} pts
                  {result.summary.outlierCount > 0 ? ` · ${result.summary.outlierCount} >2σ` : ''}
                </span>
              </div>

              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                className="w-full h-44"
                role="img"
                aria-label={`Scatter plot of ${result.yLabel} vs ${result.xLabel}`}
              >
                {/* Axes */}
                <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke="#E2E8F0" />
                <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#E2E8F0" />

                {/* Mean & +/- 2 sigma bands for time/anomaly mode */}
                {mean !== null && mean >= yMin && mean <= yMax && (
                  <line
                    x1={padL}
                    y1={toY(mean)}
                    x2={padL + plotW}
                    y2={toY(mean)}
                    stroke="#64748B"
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                )}
                {templateId === 'time_anomaly' && mean !== null && stdDev !== null && stdDev > 0 && (
                  <>
                    {mean + 2 * stdDev <= yMax && (
                      <line
                        x1={padL}
                        y1={toY(mean + 2 * stdDev)}
                        x2={padL + plotW}
                        y2={toY(mean + 2 * stdDev)}
                        stroke="#D97706"
                        strokeDasharray="4 3"
                        strokeWidth={1}
                      />
                    )}
                    {mean - 2 * stdDev >= yMin && (
                      <line
                        x1={padL}
                        y1={toY(mean - 2 * stdDev)}
                        x2={padL + plotW}
                        y2={toY(mean - 2 * stdDev)}
                        stroke="#D97706"
                        strokeDasharray="4 3"
                        strokeWidth={1}
                      />
                    )}
                  </>
                )}

                {/* Connecting polyline in ordered trend mode */}
                {(templateId === 'time_anomaly' || result.xIsTime) && scatter.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#93C5FD"
                    strokeWidth={1.2}
                    points={scatter.map((p) => `${toX(p.x).toFixed(1)},${toY(p.y).toFixed(1)}`).join(' ')}
                  />
                )}

                {/* Sampled points */}
                {scatter.map((pt, i) => (
                  <circle
                    key={i}
                    cx={toX(pt.x)}
                    cy={toY(pt.y)}
                    r={pt.isOutlier ? 3.4 : 2.6}
                    fill={pt.isOutlier ? '#D97706' : '#1D4ED8'}
                    fillOpacity={pt.isOutlier ? 0.95 : 0.65}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredPoint(pt)}
                    onMouseLeave={() => setHoveredPoint(null)}
                  />
                ))}

                {/* Axis labels */}
                <text x={padL - 5} y={padT + 6} fontSize={10} fill="#64748B" textAnchor="end" fontFamily="monospace">
                  {fmtNum(yMax, 1)}
                </text>
                <text x={padL - 5} y={padT + plotH} fontSize={10} fill="#64748B" textAnchor="end" fontFamily="monospace">
                  {fmtNum(yMin, 1)}
                </text>
                <text x={padL} y={svgH - 6} fontSize={10} fill="#64748B" fontFamily="monospace">
                  {fmtXTick(xMin, result.xIsTime)}
                </text>
                <text x={padL + plotW} y={svgH - 6} fontSize={10} fill="#64748B" textAnchor="end" fontFamily="monospace">
                  {fmtXTick(xMax, result.xIsTime)}
                </text>
              </svg>

              <div className="h-4 text-[11px] font-mono text-[#64748B] tabular-nums">
                {hoveredPoint ? (
                  <>
                    {result.xLabel}: <span className="text-[#0F172A]">{fmtXTick(hoveredPoint.x, result.xIsTime)}</span>
                    {' · '}
                    {result.yLabel}: <span className="text-[#0F172A]">{fmtNum(hoveredPoint.y)}</span>
                    {hoveredPoint.group ? ` · ${hoveredPoint.group}` : ''}
                    {hoveredPoint.isOutlier ? ' · >2σ outlier' : ''}
                  </>
                ) : (
                  result.samplingMethod === 'wang_bottom_k'
                    ? 'Stateless Wang-hash bottom-K GPU sample (hover a point to inspect)'
                    : 'Deterministic Algorithm-R sample (hover a point to inspect)'
                )}
              </div>
            </div>
          </div>

          {/* T2: Interactive Group-by Accumulator Bars */}
          {result.groups.length > 0 && result.groupLabel && (
            <div className="p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#0F172A]">
                  T2 · Group-by {result.groupLabel} (click a bar to cross-filter vector)
                </span>
                <span className="font-mono text-[11px] text-[#64748B]">
                  {result.groups.length} group{result.groups.length === 1 ? '' : 's'} · range &amp; mean of {result.numericLabel}
                </span>
              </div>

              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {result.groups.slice(0, 10).map((g) => {
                  const isActive = activeGroupFilter === g.key;
                  const leftPct = Math.max(0, Math.min(100, ((g.min - minGroupMin) / groupSpan) * 100));
                  const widthPct = Math.max(1.5, Math.min(100 - leftPct, ((g.max - g.min) / groupSpan) * 100));
                  const avgPct = Math.max(0, Math.min(100, ((g.avg - minGroupMin) / groupSpan) * 100));
                  const disabled = g.key === '(other)';

                  return (
                    <button
                      key={g.key}
                      type="button"
                      disabled={disabled}
                      onClick={() => handleGroupToggle(g.key)}
                      className={`grid w-full grid-cols-12 items-center gap-3 rounded px-2 py-1 text-left transition-colors ${
                        disabled
                          ? 'opacity-60 cursor-default'
                          : isActive
                            ? 'bg-[#EFF6FF] cursor-pointer'
                            : 'hover:bg-[#F8FAFC] cursor-pointer'
                      }`}
                    >
                      <span className="col-span-3 truncate font-mono text-[11.5px] font-medium text-[#0F172A]">
                        {g.key}
                      </span>
                      <div className="col-span-6 relative h-4 flex items-center">
                        <div className="h-px w-full bg-[#E2E8F0]" />
                        <div
                          className={`absolute h-2 rounded-full ${isActive ? 'bg-[#1D4ED8]/40' : 'bg-[#93C5FD]/60'}`}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        />
                        <div
                          className="absolute h-3 w-1 rounded-full bg-[#1D4ED8]"
                          style={{ left: `calc(${avgPct}% - 2px)` }}
                          title={`Avg: ${fmtNum(g.avg)}`}
                        />
                      </div>
                      <span className="col-span-3 text-right font-mono text-[11px] text-[#475569] tabular-nums whitespace-nowrap">
                        {fmtNum(g.avg)} <span className="text-[#94A3B8]">(n={g.count.toLocaleString()})</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
