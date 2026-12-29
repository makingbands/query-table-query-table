import { useState } from 'react';
import { SpectralSignalReport } from '../lib/spectralAnalysis';

interface PeriodogramChartProps {
  signal: SpectralSignalReport;
  axisMode: 'period' | 'frequency';
}

function fmt(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1000) return Math.round(n).toLocaleString();
  if (Math.abs(n) > 0 && Math.abs(n) < 0.01) return n.toFixed(4);
  return Number.isInteger(n) ? n.toLocaleString() : Number(n.toFixed(digits)).toLocaleString();
}

function formatPValue(p: number): string {
  if (p < 0.001) return 'p < 0.001';
  if (p < 0.01) return `p = ${p.toFixed(3)}`;
  return `p = ${p.toFixed(2)}`;
}

function shortUnit(unitLabel: string): string {
  if (unitLabel === 'days') return 'd';
  if (unitLabel === 'hours') return 'h';
  if (unitLabel === 'minutes') return 'm';
  if (unitLabel === 'seconds') return 's';
  return ' steps';
}

export function PeriodogramChart({ signal, axisMode }: PeriodogramChartProps) {
  const [hoveredSpecIdx, setHoveredSpecIdx] = useState<number | null>(null);
  const [hoveredSeriesIdx, setHoveredSeriesIdx] = useState<number | null>(null);

  const unit = shortUnit(signal.unitLabel);

  // ---- Time-domain chart geometry ----
  const tsW = 560;
  const tsH = 128;
  const tsPad = { top: 14, right: 16, bottom: 26, left: 46 };
  const tsInnerW = tsW - tsPad.left - tsPad.right;
  const tsInnerH = tsH - tsPad.top - tsPad.bottom;

  const yValues = signal.series.flatMap((p) =>
    signal.falseAlarmProb < 0.25 ? [p.rawY, p.fittedY] : [p.rawY]
  );
  const rawYMin = Math.min(...yValues);
  const rawYMax = Math.max(...yValues);
  const yMargin = Math.max(1e-6, (rawYMax - rawYMin) * 0.12);
  const yMin = rawYMin - yMargin;
  const yMax = rawYMax + yMargin;
  const ySpan = Math.max(1e-6, yMax - yMin);
  const tSpan = Math.max(1e-6, signal.span);

  const mapTimeX = (t: number) => tsPad.left + (t / tSpan) * tsInnerW;
  const mapTimeY = (y: number) => tsPad.top + tsInnerH - ((y - yMin) / ySpan) * tsInnerH;

  const rawPolyline = signal.series
    .map((p) => `${mapTimeX(p.t).toFixed(1)},${mapTimeY(p.rawY).toFixed(1)}`)
    .join(' ');
  const fitPolyline = signal.series
    .map((p) => `${mapTimeX(p.t).toFixed(1)},${mapTimeY(p.fittedY).toFixed(1)}`)
    .join(' ');

  const hoveredSeriesPt = hoveredSeriesIdx !== null ? signal.series[hoveredSeriesIdx] : null;
  const firstLabel = signal.series[0]?.xLabel.slice(0, 10) ?? '';
  const lastLabel = signal.series[signal.series.length - 1]?.xLabel.slice(0, 10) ?? '';

  // ---- Periodogram chart geometry ----
  const spW = 560;
  const spH = 164;
  const spPad = { top: 18, right: 16, bottom: 32, left: 46 };
  const spInnerW = spW - spPad.left - spPad.right;
  const spInnerH = spH - spPad.top - spPad.bottom;

  const orderedSpectrum =
    axisMode === 'period'
      ? [...signal.spectrum].sort((a, b) => a.period - b.period)
      : signal.spectrum;

  const maxPower = Math.max(
    signal.peak.normPower * 1.15,
    signal.significanceThresholdNorm * 1.08,
    0.2
  );
  const xMin =
    axisMode === 'period'
      ? orderedSpectrum[0]?.period ?? 1
      : orderedSpectrum[0]?.frequency ?? 0;
  const xMax =
    axisMode === 'period'
      ? orderedSpectrum[orderedSpectrum.length - 1]?.period ?? 2
      : orderedSpectrum[orderedSpectrum.length - 1]?.frequency ?? 1;
  const xSpan = Math.max(1e-6, xMax - xMin);

  const mapSpecX = (val: number) => spPad.left + ((val - xMin) / xSpan) * spInnerW;
  const mapSpecY = (normP: number) =>
    spPad.top + spInnerH - (Math.min(maxPower, Math.max(0, normP)) / maxPower) * spInnerH;

  const specAreaPath = [
    `M ${mapSpecX(axisMode === 'period' ? orderedSpectrum[0].period : orderedSpectrum[0].frequency).toFixed(1)},${(spPad.top + spInnerH).toFixed(1)}`,
    ...orderedSpectrum.map((pt) => {
      const xv = axisMode === 'period' ? pt.period : pt.frequency;
      return `L ${mapSpecX(xv).toFixed(1)},${mapSpecY(pt.normPower).toFixed(1)}`;
    }),
    `L ${mapSpecX(axisMode === 'period' ? orderedSpectrum[orderedSpectrum.length - 1].period : orderedSpectrum[orderedSpectrum.length - 1].frequency).toFixed(1)},${(spPad.top + spInnerH).toFixed(1)}`,
    'Z',
  ].join(' ');

  const specLinePath = orderedSpectrum
    .map((pt) => {
      const xv = axisMode === 'period' ? pt.period : pt.frequency;
      return `${mapSpecX(xv).toFixed(1)},${mapSpecY(pt.normPower).toFixed(1)}`;
    })
    .join(' ');

  const peakXVal = axisMode === 'period' ? signal.peak.period : signal.peak.frequency;
  const peakX = mapSpecX(peakXVal);
  const peakY = mapSpecY(signal.peak.normPower);
  const sigY = mapSpecY(signal.significanceThresholdNorm);
  const showSigLine =
    signal.significanceThresholdNorm > 0 && signal.significanceThresholdNorm <= maxPower;

  const activeSpecPt = hoveredSpecIdx !== null ? orderedSpectrum[hoveredSpecIdx] : null;
  const isSignificant = signal.falseAlarmProb < 0.05;

  return (
    <div className="space-y-4">
      {/* Top: Time-domain series + optional best-fit sinusoid */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
          <span>
            Time series{' '}
            <span className="font-mono text-[#0F172A]">{signal.signalLabel}</span> vs{' '}
            <span className="font-mono text-[#0F172A]">{signal.axisColumn}</span>
            {signal.detrended && ' · linear trend removed for spectrum'}
          </span>
          <span className="font-mono text-[#0F172A] tabular-nums">
            {hoveredSeriesPt
              ? `${hoveredSeriesPt.xLabel.slice(0, 12)}: ${fmt(hoveredSeriesPt.rawY)}`
              : `n=${signal.sampleCount} · ${signal.spacingRegularity} spacing`}
          </span>
        </div>

        <svg
          viewBox={`0 0 ${tsW} ${tsH}`}
          className="w-full h-auto overflow-visible"
          role="img"
          aria-label={`Time series of ${signal.signalLabel} over ${signal.axisColumn}`}
        >
          {[rawYMin, (rawYMin + rawYMax) / 2, rawYMax].map((tick, idx) => {
            const y = mapTimeY(tick);
            return (
              <g key={idx}>
                <line
                  x1={tsPad.left}
                  y1={y}
                  x2={tsW - tsPad.right}
                  y2={y}
                  stroke="#F1F5F9"
                  strokeWidth={1}
                />
                <text
                  x={tsPad.left - 7}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-[#64748B] font-mono text-[9.5px]"
                >
                  {fmt(tick, 1)}
                </text>
              </g>
            );
          })}

          {signal.falseAlarmProb < 0.25 && (
            <polyline
              points={fitPolyline}
              fill="none"
              stroke="#1D4ED8"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              opacity={0.7}
            />
          )}

          <polyline
            points={rawPolyline}
            fill="none"
            stroke="#0F172A"
            strokeWidth={1.5}
            strokeLinejoin="round"
          />

          {signal.series.map((pt, idx) => {
            const active = hoveredSeriesIdx === idx;
            return (
              <circle
                key={idx}
                cx={mapTimeX(pt.t)}
                cy={mapTimeY(pt.rawY)}
                r={active ? 4.5 : 2.3}
                fill={active ? '#1D4ED8' : '#0F172A'}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredSeriesIdx(idx)}
                onMouseLeave={() => setHoveredSeriesIdx(null)}
              />
            );
          })}

          <text
            x={tsPad.left}
            y={tsH - 6}
            textAnchor="start"
            className="fill-[#64748B] font-mono text-[9.5px]"
          >
            {firstLabel}
          </text>
          <text
            x={tsW - tsPad.right}
            y={tsH - 6}
            textAnchor="end"
            className="fill-[#64748B] font-mono text-[9.5px]"
          >
            {lastLabel}
          </text>
        </svg>
      </div>

      {/* Bottom: Lomb-Scargle Periodogram */}
      <div className="space-y-1.5 border-t border-[#F1F5F9] pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
          <span className="font-mono tabular-nums">
            Peak{' '}
            <span className="font-semibold text-[#0F172A]">
              {fmt(signal.peak.period, 2)}
              {unit}
            </span>
            {' · '}amp {fmt(signal.peak.amplitude, 2)}
            {' · '}
            <span className={isSignificant ? 'font-semibold text-[#1D4ED8]' : 'text-[#64748B]'}>
              {formatPValue(signal.falseAlarmProb)}
            </span>
          </span>
          <span className="font-mono text-[#0F172A] tabular-nums">
            {activeSpecPt
              ? `T=${fmt(activeSpecPt.period, 2)}${unit} · f=${fmt(activeSpecPt.frequency, 3)} · ${(activeSpecPt.normPower * 100).toFixed(0)}% var`
              : 'Hover spectrum to inspect frequency bins'}
          </span>
        </div>

        <svg
          viewBox={`0 0 ${spW} ${spH}`}
          className="w-full h-auto overflow-visible"
          role="img"
          aria-label={`Lomb-Scargle periodogram for ${signal.signalLabel}`}
        >
          {[0, maxPower / 2, maxPower].map((tick, idx) => {
            const y = mapSpecY(tick);
            return (
              <g key={idx}>
                <line
                  x1={spPad.left}
                  y1={y}
                  x2={spW - spPad.right}
                  y2={y}
                  stroke="#F1F5F9"
                  strokeWidth={1}
                />
                <text
                  x={spPad.left - 7}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-[#64748B] font-mono text-[9.5px]"
                >
                  {(tick * 100).toFixed(0)}%
                </text>
              </g>
            );
          })}

          {/* Area + Line */}
          <path d={specAreaPath} fill="#1D4ED8" fillOpacity={0.09} />
          <polyline
            points={specLinePath}
            fill="none"
            stroke="#1D4ED8"
            strokeWidth={1.75}
            strokeLinejoin="round"
          />

          {/* False alarm alpha=0.05 significance line */}
          {showSigLine && (
            <g>
              <line
                x1={spPad.left}
                y1={sigY}
                x2={spW - spPad.right}
                y2={sigY}
                stroke="#B45309"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.75}
              />
              <text
                x={spW - spPad.right}
                y={Math.max(spPad.top + 8, sigY - 4)}
                textAnchor="end"
                className="fill-[#B45309] font-mono text-[9px]"
              >
                α = 0.05 threshold
              </text>
            </g>
          )}

          {/* Peak marker */}
          <line
            x1={peakX}
            y1={peakY}
            x2={peakX}
            y2={spPad.top + spInnerH}
            stroke="#1D4ED8"
            strokeWidth={1}
            strokeDasharray="2 2"
            opacity={0.5}
          />
          <circle cx={peakX} cy={peakY} r={4.5} fill="#1D4ED8" stroke="#FFFFFF" strokeWidth={1.5} />

          {/* Interactive hover targets across bins */}
          {orderedSpectrum.map((pt, idx) => {
            const xv = axisMode === 'period' ? pt.period : pt.frequency;
            const x = mapSpecX(xv);
            const active = hoveredSpecIdx === idx;
            return (
              <g key={idx}>
                {active && (
                  <circle
                    cx={x}
                    cy={mapSpecY(pt.normPower)}
                    r={4}
                    fill="#1E40AF"
                    stroke="#FFFFFF"
                    strokeWidth={1.5}
                  />
                )}
                <rect
                  x={x - spInnerW / orderedSpectrum.length / 2}
                  y={spPad.top}
                  width={Math.max(4, spInnerW / orderedSpectrum.length)}
                  height={spInnerH}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoveredSpecIdx(idx)}
                  onMouseLeave={() => setHoveredSpecIdx(null)}
                />
              </g>
            );
          })}

          {/* X axis labels */}
          {[xMin, xMin + xSpan * 0.5, xMax].map((tick, idx) => (
            <text
              key={idx}
              x={mapSpecX(tick)}
              y={spH - 14}
              textAnchor={idx === 0 ? 'start' : idx === 2 ? 'end' : 'middle'}
              className="fill-[#64748B] font-mono text-[9.5px]"
            >
              {axisMode === 'period' ? `${fmt(tick, 1)}${unit}` : fmt(tick, 3)}
            </text>
          ))}
          <text
            x={spPad.left + spInnerW / 2}
            y={spH - 2}
            textAnchor="middle"
            className="fill-[#334155] font-mono text-[10px] font-medium"
          >
            {axisMode === 'period'
              ? `Period (${signal.unitLabel} per cycle)`
              : `Frequency (cycles per ${signal.unitLabel.replace(/s$/, '')})`}
          </text>
        </svg>
      </div>
    </div>
  );
}
