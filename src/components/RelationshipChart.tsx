import { useState } from 'react';
import {
  CrossTableJoinChartData,
  FunctionalDepChartData,
  GroupShiftChartData,
  NullCouplingChartData,
  RelationshipChartData,
  ScatterChartData,
} from '../lib/relationshipChart';
import { quoteIdentifier } from '../lib/queryTable';

interface RelationshipChartProps {
  data: RelationshipChartData;
  onFilterSql?: (sql: string) => void;
  compact?: boolean;
}

function fmt(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return Number.isInteger(n) ? n.toLocaleString() : Number(n.toFixed(digits)).toLocaleString();
}

function escapeLit(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

function CorrelationScatter({
  data,
  onFilterSql,
  compact,
}: {
  data: ScatterChartData;
  onFilterSql?: (sql: string) => void;
  compact?: boolean;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const W = 560;
  const H = compact ? 195 : 225;
  const pad = { top: 18, right: 20, bottom: 38, left: 52 };
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;

  const xSpan = Math.max(1e-6, data.xMax - data.xMin);
  const ySpan = Math.max(1e-6, data.yMax - data.yMin);
  const mapX = (x: number) => pad.left + ((x - data.xMin) / xSpan) * innerW;
  const mapY = (y: number) => pad.top + innerH - ((y - data.yMin) / ySpan) * innerH;

  const xTicks = [data.xMin, data.xMin + xSpan * 0.5, data.xMax];
  const yTicks = [data.yMin, data.yMin + ySpan * 0.5, data.yMax];

  const hasLine =
    typeof data.slope === 'number' && typeof data.intercept === 'number';
  const lineY1 = hasLine ? data.slope! * data.xMin + data.intercept! : 0;
  const lineY2 = hasLine ? data.slope! * data.xMax + data.intercept! : 0;

  const activePoint = hovered !== null ? data.points[hovered] : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
        <span className="font-mono">
          {data.points.length} plotted rows
          {typeof data.r === 'number' && (
            <>
              {' · '}r = <span className="font-semibold text-[#0F172A]">{data.r.toFixed(2)}</span>
            </>
          )}
          {hasLine && (
            <>
              {' · '}slope {data.slope!.toFixed(2)}
            </>
          )}
        </span>
        <span className="font-mono text-[#0F172A] tabular-nums">
          {activePoint
            ? `${data.xLabel}: ${fmt(activePoint.x)} · ${data.yLabel}: ${fmt(activePoint.y)}`
            : 'Hover or click a point to inspect'}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto overflow-visible"
        role="img"
        aria-label={`Scatter plot comparing ${data.xLabel} and ${data.yLabel}`}
      >
        {/* Horizontal gridlines */}
        {yTicks.map((t, i) => {
          const y = mapY(t);
          return (
            <g key={`yt-${i}`}>
              <line x1={pad.left} y1={y} x2={W - pad.right} y2={y} stroke="#E2E8F0" strokeWidth={1} />
              <text
                x={pad.left - 8}
                y={y + 3.5}
                textAnchor="end"
                className="fill-[#64748B] font-mono text-[10px]"
              >
                {fmt(t, 1)}
              </text>
            </g>
          );
        })}

        {/* X ticks */}
        {xTicks.map((t, i) => (
          <text
            key={`xt-${i}`}
            x={mapX(t)}
            y={H - pad.bottom + 15}
            textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}
            className="fill-[#64748B] font-mono text-[10px]"
          >
            {fmt(t, 1)}
          </text>
        ))}

        {/* Axis labels */}
        <text
          x={pad.left + innerW / 2}
          y={H - 4}
          textAnchor="middle"
          className="fill-[#334155] font-mono text-[11px] font-medium"
        >
          {data.xLabel}
        </text>
        <text
          x={12}
          y={pad.top + innerH / 2}
          textAnchor="middle"
          transform={`rotate(-90 12 ${pad.top + innerH / 2})`}
          className="fill-[#334155] font-mono text-[11px] font-medium"
        >
          {data.yLabel}
        </text>

        {/* Regression trendline */}
        {hasLine && (
          <line
            x1={mapX(data.xMin)}
            y1={Math.max(pad.top, Math.min(pad.top + innerH, mapY(lineY1)))}
            x2={mapX(data.xMax)}
            y2={Math.max(pad.top, Math.min(pad.top + innerH, mapY(lineY2)))}
            stroke="#1D4ED8"
            strokeWidth={1.75}
            strokeDasharray="4 3"
            opacity={0.75}
          />
        )}

        {/* Data points */}
        {data.points.map((pt, idx) => {
          const active = hovered === idx;
          return (
            <circle
              key={idx}
              cx={mapX(pt.x)}
              cy={mapY(pt.y)}
              r={active ? 6 : 4}
              fill={active ? '#1E40AF' : '#1D4ED8'}
              fillOpacity={active ? 1 : 0.72}
              stroke="#FFFFFF"
              strokeWidth={active ? 1.5 : 1}
              className="transition-all duration-100 cursor-pointer"
              onMouseEnter={() => setHovered(idx)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => {
                if (onFilterSql) {
                  onFilterSql(
                    `SELECT * FROM table WHERE ${quoteIdentifier(data.xLabel)} = ${pt.x} AND ${quoteIdentifier(data.yLabel)} = ${pt.y}`
                  );
                }
              }}
            />
          );
        })}
      </svg>
    </div>
  );
}

function GroupShiftBars({
  data,
  onFilterSql,
}: {
  data: GroupShiftChartData;
  onFilterSql?: (sql: string) => void;
}) {
  const span = Math.max(1e-6, data.overallMax - data.overallMin);
  const toPct = (val: number) => Math.max(0, Math.min(100, ((val - data.overallMin) / span) * 100));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-[#64748B]">
        <span>
          Range bar (<span className="font-mono">min → max</span>) with mean marker for{' '}
          <code className="font-mono text-[#0F172A]">{data.metricLabel}</code>
        </span>
        <span className="font-mono tabular-nums">
          {fmt(data.overallMin, 1)} – {fmt(data.overallMax, 1)}
        </span>
      </div>

      <div className="space-y-2.5">
        {data.groups.map((g) => {
          const left = toPct(g.min);
          const width = Math.max(2, toPct(g.max) - left);
          const avgPos = toPct(g.avg);
          return (
            <button
              key={g.name}
              type="button"
              onClick={() =>
                onFilterSql?.(
                  `SELECT * FROM table WHERE ${quoteIdentifier(data.groupLabel)} = ${escapeLit(g.name)} ORDER BY ${quoteIdentifier(data.metricLabel)} DESC`
                )
              }
              className="group grid w-full grid-cols-12 items-center gap-3 rounded-md px-1.5 py-1 text-left hover:bg-[#F8FAFC] transition-colors cursor-pointer"
              title={`Filter WHERE ${data.groupLabel} = '${g.name}'`}
            >
              <div className="col-span-3 flex items-baseline justify-between gap-2 min-w-0">
                <span className="truncate font-mono text-xs font-semibold text-[#0F172A] group-hover:text-[#1D4ED8]">
                  {g.name}
                </span>
                <span className="font-mono text-[10.5px] text-[#94A3B8] shrink-0">
                  n={g.count}
                </span>
              </div>
              <div className="col-span-6 relative h-5 flex items-center">
                <div className="h-1.5 w-full rounded-full bg-[#F1F5F9]" />
                <div
                  className="absolute h-2 rounded-full bg-[#BFDBFE]"
                  style={{ left: `${left}%`, width: `${width}%` }}
                />
                <div
                  className="absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full border-2 border-white bg-[#1D4ED8] shadow-xs"
                  style={{ left: `${avgPos}%` }}
                />
              </div>
              <div className="col-span-3 text-right font-mono text-xs font-semibold text-[#0F172A] tabular-nums">
                avg {fmt(g.avg)}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function NullCouplingBars({
  data,
  onFilterSql,
}: {
  data: NullCouplingChartData;
  onFilterSql?: (sql: string) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-[#64748B]">
        Comparing average and median <code className="font-mono text-[#0F172A]">{data.metricLabel}</code> when{' '}
        <code className="font-mono text-[#0F172A]">{data.nullLabel}</code> is missing vs populated. Click a bar to filter rows.
      </p>

      <div className="space-y-3">
        {data.cohorts.map((c) => {
          const avgPct = Math.max(4, (c.avg / data.maxVal) * 100);
          const medPct = Math.max(4, (c.median / data.maxVal) * 100);
          const isNull = c.state === 'null';
          return (
            <button
              key={c.state}
              type="button"
              onClick={() =>
                onFilterSql?.(
                  `SELECT * FROM table WHERE ${quoteIdentifier(data.nullLabel)} ${isNull ? 'IS NULL' : 'IS NOT NULL'} ORDER BY ${quoteIdentifier(data.metricLabel)} DESC`
                )
              }
              className="group w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC]/50 p-3 text-left hover:border-[#93C5FD] hover:bg-[#EFF6FF]/40 transition-colors cursor-pointer space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-[#0F172A] group-hover:text-[#1D4ED8]">
                  {c.label}
                </span>
                <span className="font-mono text-[#64748B] tabular-nums">
                  {c.count} rows · min {fmt(c.min, 1)} · max {fmt(c.max, 1)}
                </span>
              </div>

              <div className="grid grid-cols-12 items-center gap-2 text-[11px] font-mono tabular-nums">
                <span className="col-span-2 text-[#64748B]">avg</span>
                <div className="col-span-8 h-2.5 overflow-hidden rounded-full bg-[#E2E8F0]/70">
                  <div
                    className={`h-full rounded-full ${isNull ? 'bg-[#D97706]' : 'bg-[#1D4ED8]'}`}
                    style={{ width: `${avgPct}%` }}
                  />
                </div>
                <span className="col-span-2 text-right font-semibold text-[#0F172A]">
                  {fmt(c.avg)}
                </span>
              </div>

              <div className="grid grid-cols-12 items-center gap-2 text-[11px] font-mono tabular-nums">
                <span className="col-span-2 text-[#64748B]">median</span>
                <div className="col-span-8 h-2.5 overflow-hidden rounded-full bg-[#E2E8F0]/70">
                  <div
                    className={`h-full rounded-full ${isNull ? 'bg-[#F59E0B]/70' : 'bg-[#60A5FA]'}`}
                    style={{ width: `${medPct}%` }}
                  />
                </div>
                <span className="col-span-2 text-right text-[#334155]">
                  {fmt(c.median)}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FunctionalDepBars({
  data,
  onFilterSql,
}: {
  data: FunctionalDepChartData;
  onFilterSql?: (sql: string) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-[#64748B]">
        Each unique <code className="font-mono text-[#0F172A]">{data.parentLabel}</code> maps deterministically to exactly one{' '}
        <code className="font-mono text-[#0F172A]">{data.childLabel}</code>. Click a group to inspect its members.
      </p>
      <div className="space-y-2">
        {data.groups.map((g) => {
          const pct = Math.max(6, (g.uniqueChildren / data.maxChildren) * 100);
          return (
            <button
              key={g.name}
              type="button"
              onClick={() =>
                onFilterSql?.(
                  `SELECT DISTINCT ${quoteIdentifier(data.parentLabel)}, ${quoteIdentifier(data.childLabel)} FROM table WHERE ${quoteIdentifier(data.childLabel)} = ${escapeLit(g.name)} ORDER BY 1`
                )
              }
              className="group grid w-full grid-cols-12 items-center gap-3 rounded-md px-1.5 py-1 text-left hover:bg-[#F8FAFC] transition-colors cursor-pointer"
            >
              <span className="col-span-3 truncate font-mono text-xs font-semibold text-[#0F172A] group-hover:text-[#1D4ED8]">
                {g.name}
              </span>
              <div className="col-span-6 h-2.5 overflow-hidden rounded-full bg-[#F1F5F9]">
                <div className="h-full rounded-full bg-[#1D4ED8]" style={{ width: `${pct}%` }} />
              </div>
              <span className="col-span-3 text-right font-mono text-[11px] text-[#475569] tabular-nums">
                {g.uniqueChildren} unique · {g.rowCount} rows
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CrossTableJoinBars({
  data,
  onFilterSql,
}: {
  data: CrossTableJoinChartData;
  onFilterSql?: (sql: string) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
        <span>
          Matched row counts on shared key <code className="font-mono text-[#0F172A]">{data.joinKey}</code>
        </span>
        <div className="flex items-center gap-4 font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-[#0F172A]">
            <span className="h-2 w-2 rounded-xs bg-[#1D4ED8]" aria-hidden="true" />
            {data.leftTable}
          </span>
          <span className="inline-flex items-center gap-1.5 text-[#0F172A]">
            <span className="h-2 w-2 rounded-xs bg-[#64748B]" aria-hidden="true" />
            {data.rightTable}
          </span>
        </div>
      </div>

      <div className="space-y-2.5">
        {data.bars.map((b) => (
          <button
            key={b.key}
            type="button"
            onClick={() =>
              onFilterSql?.(
                `SELECT a.${quoteIdentifier(data.joinKey)}, * FROM ${quoteIdentifier(data.leftTable)} a INNER JOIN ${quoteIdentifier(data.rightTable)} b ON a.${quoteIdentifier(data.joinKey)} = b.${quoteIdentifier(data.joinKey)} WHERE a.${quoteIdentifier(data.joinKey)} = ${escapeLit(b.key)}`
              )
            }
            className="group grid w-full grid-cols-12 items-center gap-3 rounded-md px-1.5 py-1 text-left hover:bg-[#F8FAFC] transition-colors cursor-pointer"
          >
            <span className="col-span-3 truncate font-mono text-xs font-semibold text-[#0F172A] group-hover:text-[#1D4ED8]">
              {b.key}
            </span>
            <div className="col-span-7 space-y-1">
              <div className="h-2 overflow-hidden rounded-full bg-[#F1F5F9]">
                <div
                  className="h-full rounded-full bg-[#1D4ED8]"
                  style={{ width: `${Math.max(4, (b.leftCount / data.maxCount) * 100)}%` }}
                />
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[#F1F5F9]">
                <div
                  className="h-full rounded-full bg-[#64748B]"
                  style={{ width: `${Math.max(4, (b.rightCount / data.maxCount) * 100)}%` }}
                />
              </div>
            </div>
            <span className="col-span-2 text-right font-mono text-[11px] text-[#475569] tabular-nums">
              {b.leftCount} / {b.rightCount}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function RelationshipChart({
  data,
  onFilterSql,
  compact = false,
}: RelationshipChartProps) {
  if (data.kind === 'correlation') {
    return <CorrelationScatter data={data} onFilterSql={onFilterSql} compact={compact} />;
  }
  if (data.kind === 'group_shift') {
    return <GroupShiftBars data={data} onFilterSql={onFilterSql} />;
  }
  if (data.kind === 'null_coupling') {
    return <NullCouplingBars data={data} onFilterSql={onFilterSql} />;
  }
  if (data.kind === 'functional_dep') {
    return <FunctionalDepBars data={data} onFilterSql={onFilterSql} />;
  }
  return <CrossTableJoinBars data={data} onFilterSql={onFilterSql} />;
}
