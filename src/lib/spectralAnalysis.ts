import { ColumnProfile } from './dataProfiler';
import { executeDuckDBQuery, quoteIdentifier } from './queryTable';

export type SignalKind = 'amplitude' | 'volume' | 'category_volume';

export type TimeAxisReason = 'date_column' | 'timestamp_strings' | 'numeric_sequence';

export interface TimeAxisCandidate {
  columnName: string;
  label: string;
  duckType: string;
  reason: TimeAxisReason;
  unitLabel: string;
  isTemporal: boolean;
  distinctCount: number;
}

export interface SpectrumPoint {
  frequency: number; // cycles per unit
  period: number; // units per cycle (1 / frequency)
  power: number; // Scargle unnormalized power (0 .. N/2)
  normPower: number; // fraction of variance explained (0 .. 1)
  amplitude: number; // estimated sinusoid amplitude in signal units
}

export interface TimeSeriesPoint {
  t: number; // relative time in axis units (starts at 0)
  xLabel: string; // human-readable date / timestamp / number
  rawY: number;
  detrendedY: number;
  fittedY: number;
}

export interface SpectralSignalReport {
  id: string;
  axisColumn: string;
  unitLabel: string;
  signalColumn: string;
  signalLabel: string;
  signalKind: SignalKind;
  sql: string;
  sampleCount: number;
  span: number;
  medianStep: number;
  spacingRegularity: 'uniform' | 'irregular';
  mean: number;
  stdDev: number;
  trendSlope: number; // units of Y per unit of t
  detrended: boolean;
  peak: SpectrumPoint;
  falseAlarmProb: number; // analytical Scargle FAP (0..1)
  significanceThresholdPower: number; // Scargle power for alpha=0.05
  significanceThresholdNorm: number; // normalized fraction for alpha=0.05
  phaseRad: number;
  sinusoidOffset: number;
  spectrum: SpectrumPoint[];
  series: TimeSeriesPoint[];
}

export interface SpectralAnalysisReport {
  tableName: string;
  axes: TimeAxisCandidate[];
  selectedAxis: TimeAxisCandidate | null;
  signals: SpectralSignalReport[];
  totalColumnsScanned: number;
  analyzedMs: number;
  detrended: boolean;
}

const MAX_TIME_AXES = 4;
const MAX_AMPLITUDE_COLS = 8;
const MAX_CATEGORY_VOLUMES = 2;
const MAX_SERIES_POINTS = 512;
const MAX_FREQUENCIES = 96;

const TIME_NAME_HINT = /(date|time|timestamp|day|hour|minute|second|week|month|year|epoch|tick|step|frame|seq|period|created|updated|recorded|logged)/i;

function isIsoLikeValue(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?$/.test(val.trim());
}

/**
 * Deterministically detects columns that behave like a time or ordered sequence axis.
 * Works on native DuckDB DATE/TIMESTAMP columns, ISO date strings, and monotonic numeric axes.
 */
export function detectTimeAxisCandidates(profiles: ColumnProfile[]): TimeAxisCandidate[] {
  const candidates: (TimeAxisCandidate & { score: number })[] = [];

  for (const col of profiles) {
    if (col.distinctCount < 6) continue;
    const upperType = col.type.toUpperCase();
    const hasNameHint = TIME_NAME_HINT.test(col.name);

    if (upperType.includes('TIMESTAMP') || upperType.includes('DATE')) {
      candidates.push({
        columnName: col.name,
        label: col.label,
        duckType: col.type,
        reason: 'date_column',
        unitLabel: upperType.includes('TIMESTAMP') ? 'hours' : 'days',
        isTemporal: true,
        distinctCount: col.distinctCount,
        score: hasNameHint ? 100 : 90,
      });
      continue;
    }

    if (!col.isNumeric) {
      const sampleVals = col.topValues.map((tv) => tv.value);
      const isoMatches = sampleVals.filter(isIsoLikeValue).length;
      const minIsIso = typeof col.min === 'string' && isIsoLikeValue(col.min);
      const maxIsIso = typeof col.max === 'string' && isIsoLikeValue(col.max);
      if ((sampleVals.length > 0 && isoMatches / sampleVals.length >= 0.7) || (minIsIso && maxIsIso)) {
        const hasTimePart =
          (typeof col.min === 'string' && col.min.includes(':')) ||
          sampleVals.some((v) => v.includes(':'));
        candidates.push({
          columnName: col.name,
          label: col.label,
          duckType: col.type,
          reason: 'timestamp_strings',
          unitLabel: hasTimePart ? 'hours' : 'days',
          isTemporal: true,
          distinctCount: col.distinctCount,
          score: hasNameHint ? 88 : 78,
        });
      }
      continue;
    }

    // Numeric sequence axis (only consider when named like a step/index or strictly integer-like with decent spread)
    const isIntLike =
      upperType.includes('INT') &&
      typeof col.min === 'number' &&
      typeof col.max === 'number' &&
      col.max > col.min;
    if (isIntLike && hasNameHint) {
      candidates.push({
        columnName: col.name,
        label: col.label,
        duckType: col.type,
        reason: 'numeric_sequence',
        unitLabel: 'steps',
        isTemporal: false,
        distinctCount: col.distinctCount,
        score: 65,
      });
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score || b.distinctCount - a.distinctCount)
    .slice(0, MAX_TIME_AXES)
    .map(({ score: _score, ...rest }) => rest);
}

function chooseTemporalScale(spanSeconds: number): { divisor: number; unitLabel: string } {
  if (spanSeconds >= 86400 * 3) {
    return { divisor: 86400, unitLabel: 'days' };
  }
  if (spanSeconds >= 3600 * 3) {
    return { divisor: 3600, unitLabel: 'hours' };
  }
  if (spanSeconds >= 60 * 3) {
    return { divisor: 60, unitLabel: 'minutes' };
  }
  return { divisor: 1, unitLabel: 'seconds' };
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function fitLinearTrend(ts: number[], ys: number[]): { slope: number; intercept: number } {
  const n = ts.length;
  if (n < 2) return { slope: 0, intercept: ys[0] ?? 0 };
  let sumT = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumT += ts[i];
    sumY += ys[i];
  }
  const meanT = sumT / n;
  const meanY = sumY / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dt = ts[i] - meanT;
    num += dt * (ys[i] - meanY);
    den += dt * dt;
  }
  if (den <= 1e-12) return { slope: 0, intercept: meanY };
  const slope = num / den;
  return { slope, intercept: meanY - slope * meanT };
}

/**
 * Computes an exact normalized Lomb-Scargle periodogram (handles both uniform
 * and irregularly spaced timestamps without fabricating interpolated points).
 */
export function computeLombScargle(
  rawPoints: { t: number; xLabel: string; y: number }[],
  options: {
    id: string;
    axisColumn: string;
    unitLabel: string;
    signalColumn: string;
    signalLabel: string;
    signalKind: SignalKind;
    sql: string;
    detrend?: boolean;
  }
): SpectralSignalReport | null {
  const detrend = options.detrend ?? true;
  const clean = rawPoints
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.y))
    .sort((a, b) => a.t - b.t);

  const n = clean.length;
  if (n < 6) return null;

  const t0 = clean[0].t;
  const ts = clean.map((p) => p.t - t0);
  const rawYs = clean.map((p) => p.y);
  const span = ts[n - 1] - ts[0];
  if (span <= 1e-12) return null;

  const diffs: number[] = [];
  for (let i = 1; i < n; i++) {
    const d = ts[i] - ts[i - 1];
    if (d > 1e-12) diffs.push(d);
  }
  if (diffs.length < 2) return null;
  const medianStep = computeMedian(diffs);
  const meanStep = diffs.reduce((acc, v) => acc + v, 0) / diffs.length;
  const stepVar = diffs.reduce((acc, v) => acc + (v - meanStep) ** 2, 0) / diffs.length;
  const stepCv = meanStep > 0 ? Math.sqrt(stepVar) / meanStep : 0;
  const spacingRegularity: 'uniform' | 'irregular' = stepCv <= 0.15 ? 'uniform' : 'irregular';

  const mean = rawYs.reduce((acc, v) => acc + v, 0) / n;
  const { slope, intercept } = fitLinearTrend(ts, rawYs);

  const workingYs = detrend
    ? rawYs.map((y, i) => y - (slope * ts[i] + intercept))
    : rawYs.map((y) => y - mean);

  const workingMean = workingYs.reduce((acc, v) => acc + v, 0) / n;
  const centered = workingYs.map((v) => v - workingMean);
  const variance = centered.reduce((acc, v) => acc + v * v, 0) / n;
  if (variance <= 1e-12) return null;
  const stdDev = Math.sqrt(variance);

  // Fundamental frequency 1/span up to Nyquist frequency 0.5/medianStep
  const fMin = 1 / span;
  const fMax = Math.max(fMin * 2, 0.5 / medianStep);
  const numFreqs = Math.min(MAX_FREQUENCIES, Math.max(24, n * 2));
  const fStep = (fMax - fMin) / (numFreqs - 1);

  const spectrum: SpectrumPoint[] = [];
  let peakIdx = 0;

  for (let k = 0; k < numFreqs; k++) {
    const freq = fMin + k * fStep;
    const omega = 2 * Math.PI * freq;

    let sumSin2 = 0;
    let sumCos2 = 0;
    for (let i = 0; i < n; i++) {
      const twoWt = 2 * omega * ts[i];
      sumSin2 += Math.sin(twoWt);
      sumCos2 += Math.cos(twoWt);
    }
    const tau = Math.atan2(sumSin2, sumCos2) / (2 * omega);

    let yc = 0;
    let ys = 0;
    let cc = 0;
    let ss = 0;
    for (let i = 0; i < n; i++) {
      const angle = omega * (ts[i] - tau);
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      yc += centered[i] * c;
      ys += centered[i] * s;
      cc += c * c;
      ss += s * s;
    }

    const power =
      0.5 *
      ((cc > 1e-12 ? (yc * yc) / cc : 0) + (ss > 1e-12 ? (ys * ys) / ss : 0)) /
      variance;
    const normPower = Math.max(0, Math.min(1, (2 * power) / n));
    const amplitude = Math.sqrt((4 * Math.max(0, power) * variance) / n);

    spectrum.push({
      frequency: freq,
      period: 1 / freq,
      power,
      normPower,
      amplitude,
    });

    if (power > spectrum[peakIdx].power) {
      peakIdx = k;
    }
  }

  const peak = spectrum[peakIdx];
  const mEff = Math.max(2, Math.min(n, Math.round(numFreqs * 0.5)));

  // Analytical Scargle false-alarm probability: 1 - (1 - exp(-P_max))^M
  const singleProb = Math.exp(-Math.max(0, peak.power));
  const falseAlarmProb = Math.max(
    0,
    Math.min(1, 1 - Math.pow(Math.max(0, 1 - singleProb), mEff))
  );

  // Critical power for alpha = 0.05 false-alarm threshold
  const alpha = 0.05;
  const sigPower = -Math.log(Math.max(1e-12, 1 - Math.pow(1 - alpha, 1 / mEff)));
  const sigNorm = Math.max(0, Math.min(1, (2 * sigPower) / n));

  // Best-fit single sinusoid at the peak frequency for direct visual overlay
  const peakOmega = 2 * Math.PI * peak.frequency;
  let a11 = 0;
  let a12 = 0;
  let a22 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < n; i++) {
    const c = Math.cos(peakOmega * ts[i]);
    const s = Math.sin(peakOmega * ts[i]);
    a11 += c * c;
    a12 += c * s;
    a22 += s * s;
    b1 += centered[i] * c;
    b2 += centered[i] * s;
  }
  const det = a11 * a22 - a12 * a12;
  const coefCos = Math.abs(det) > 1e-12 ? (a22 * b1 - a12 * b2) / det : 0;
  const coefSin = Math.abs(det) > 1e-12 ? (a11 * b2 - a12 * b1) / det : 0;
  const phaseRad = Math.atan2(-coefSin, coefCos);

  const series: TimeSeriesPoint[] = clean.map((p, i) => {
    const trendVal = detrend ? slope * ts[i] + intercept : mean;
    const wave = coefCos * Math.cos(peakOmega * ts[i]) + coefSin * Math.sin(peakOmega * ts[i]);
    return {
      t: ts[i],
      xLabel: p.xLabel,
      rawY: rawYs[i],
      detrendedY: centered[i],
      fittedY: trendVal + wave,
    };
  });

  return {
    id: options.id,
    axisColumn: options.axisColumn,
    unitLabel: options.unitLabel,
    signalColumn: options.signalColumn,
    signalLabel: options.signalLabel,
    signalKind: options.signalKind,
    sql: options.sql,
    sampleCount: n,
    span,
    medianStep,
    spacingRegularity,
    mean,
    stdDev,
    trendSlope: slope,
    detrended: detrend,
    peak,
    falseAlarmProb,
    significanceThresholdPower: sigPower,
    significanceThresholdNorm: sigNorm,
    phaseRad,
    sinusoidOffset: mean,
    spectrum,
    series,
  };
}

/**
 * Runs bounded x-candidate spectral analysis against a DuckDB-Wasm table.
 * Detects time/sequence axes, extracts numeric amplitudes, total row volume,
 * and top category volumes, then computes Lomb-Scargle periodograms ranked
 * by lowest false-alarm probability (strongest periodic signal).
 */
export async function runSpectralAnalysisInDuckDB(
  tableName: string,
  profiles: ColumnProfile[],
  options: {
    axisColumnOverride?: string;
    detrend?: boolean;
  } = {}
): Promise<SpectralAnalysisReport> {
  const start = performance.now();
  const detrend = options.detrend ?? true;
  const axes = detectTimeAxisCandidates(profiles);

  if (axes.length === 0) {
    return {
      tableName,
      axes: [],
      selectedAxis: null,
      signals: [],
      totalColumnsScanned: profiles.length,
      analyzedMs: performance.now() - start,
      detrended: detrend,
    };
  }

  const selectedAxis =
    axes.find((a) => a.columnName === options.axisColumnOverride) || axes[0];
  const qTable = quoteIdentifier(tableName);
  const qX = quoteIdentifier(selectedAxis.columnName);
  const xExpr = selectedAxis.isTemporal
    ? `EPOCH(TRY_CAST(${qX} AS TIMESTAMP))`
    : `TRY_CAST(${qX} AS DOUBLE)`;

  // Bounded candidate signals: numeric amplitudes + overall volume + top category volumes
  const numericCandidates = profiles
    .filter((c) => c.isNumeric && c.name !== selectedAxis.columnName && c.distinctCount >= 3)
    .slice(0, MAX_AMPLITUDE_COLS);

  const categoricalCandidates = profiles
    .filter(
      (c) =>
        !c.isNumeric &&
        c.name !== selectedAxis.columnName &&
        c.distinctCount >= 2 &&
        c.distinctCount <= 6 &&
        c.topValues.length > 0
    )
    .slice(0, MAX_CATEGORY_VOLUMES);

  // Pull aggregated time series in one query for efficiency
  const selectParts: string[] = [
    `${xExpr} AS _x_val`,
    `CAST(${qX} AS VARCHAR) AS _x_label`,
    `COUNT(*) AS _row_vol`,
  ];

  numericCandidates.forEach((col, i) => {
    selectParts.push(`AVG(${quoteIdentifier(col.name)}) AS _num_${i}`);
  });

  const catVolumeSpecs: { alias: string; colName: string; value: string; label: string }[] = [];
  categoricalCandidates.forEach((col, cIdx) => {
    const topVal = col.topValues[0];
    if (!topVal) return;
    const escaped = `'${topVal.value.replace(/'/g, "''")}'`;
    const alias = `_cat_${cIdx}`;
    selectParts.push(
      `COUNT(*) FILTER (WHERE ${quoteIdentifier(col.name)} = ${escaped}) AS ${alias}`
    );
    catVolumeSpecs.push({
      alias,
      colName: col.name,
      value: topVal.value,
      label: `${col.name} = '${topVal.value}' volume`,
    });
  });

  const aggSql = `SELECT ${selectParts.join(', ')}
    FROM ${qTable}
    WHERE ${xExpr} IS NOT NULL
    GROUP BY 1, 2
    ORDER BY 1 ASC
    LIMIT ${MAX_SERIES_POINTS}`;

  const res = await executeDuckDBQuery(aggSql, tableName);

  // Determine human-friendly time scale (days, hours, minutes, seconds, or steps)
  const rawXs = res.rows
    .map((r) => Number(r[0]))
    .filter((v) => Number.isFinite(v));
  if (rawXs.length < 6) {
    return {
      tableName,
      axes,
      selectedAxis,
      signals: [],
      totalColumnsScanned: profiles.length,
      analyzedMs: performance.now() - start,
      detrended: detrend,
    };
  }

  const rawSpan = rawXs[rawXs.length - 1] - rawXs[0];
  const scale = selectedAxis.isTemporal
    ? chooseTemporalScale(rawSpan)
    : { divisor: 1, unitLabel: selectedAxis.unitLabel };

  const signals: SpectralSignalReport[] = [];

  // 1. Numeric amplitude signals
  numericCandidates.forEach((col, i) => {
    const colIdx = 3 + i;
    const pts: { t: number; xLabel: string; y: number }[] = [];
    for (const row of res.rows) {
      const tx = Number(row[0]);
      const y = row[colIdx];
      if (!Number.isFinite(tx) || y === null || y === undefined) continue;
      const yn = Number(y);
      if (!Number.isFinite(yn)) continue;
      pts.push({ t: tx / scale.divisor, xLabel: String(row[1] ?? tx), y: yn });
    }
    const signalSql = `SELECT ${qX}, ROUND(AVG(${quoteIdentifier(col.name)}), 2) AS avg_${col.name}, COUNT(*) AS rows FROM table WHERE ${qX} IS NOT NULL AND ${quoteIdentifier(col.name)} IS NOT NULL GROUP BY 1 ORDER BY 1 ASC`;
    const report = computeLombScargle(pts, {
      id: `amp-${selectedAxis.columnName}-${col.name}`,
      axisColumn: selectedAxis.columnName,
      unitLabel: scale.unitLabel,
      signalColumn: col.name,
      signalLabel: col.label,
      signalKind: 'amplitude',
      sql: signalSql,
      detrend,
    });
    if (report) signals.push(report);
  });

  // 2. Total row volume signal (event arrival frequency)
  const volPts: { t: number; xLabel: string; y: number }[] = [];
  for (const row of res.rows) {
    const tx = Number(row[0]);
    const y = Number(row[2]);
    if (Number.isFinite(tx) && Number.isFinite(y)) {
      volPts.push({ t: tx / scale.divisor, xLabel: String(row[1] ?? tx), y });
    }
  }
  const volReport = computeLombScargle(volPts, {
    id: `vol-${selectedAxis.columnName}-total`,
    axisColumn: selectedAxis.columnName,
    unitLabel: scale.unitLabel,
    signalColumn: 'COUNT(*)',
    signalLabel: 'Row volume',
    signalKind: 'volume',
    sql: `SELECT ${qX}, COUNT(*) AS row_volume FROM table WHERE ${qX} IS NOT NULL GROUP BY 1 ORDER BY 1 ASC`,
    detrend,
  });
  if (volReport) signals.push(volReport);

  // 3. Top categorical volume signals
  catVolumeSpecs.forEach((spec, idx) => {
    const colIdx = 3 + numericCandidates.length + idx;
    const pts: { t: number; xLabel: string; y: number }[] = [];
    for (const row of res.rows) {
      const tx = Number(row[0]);
      const y = Number(row[colIdx]);
      if (Number.isFinite(tx) && Number.isFinite(y)) {
        pts.push({ t: tx / scale.divisor, xLabel: String(row[1] ?? tx), y });
      }
    }
    const escaped = `'${spec.value.replace(/'/g, "''")}'`;
    const catReport = computeLombScargle(pts, {
      id: `catvol-${selectedAxis.columnName}-${spec.colName}-${spec.value}`,
      axisColumn: selectedAxis.columnName,
      unitLabel: scale.unitLabel,
      signalColumn: `${spec.colName}='${spec.value}'`,
      signalLabel: spec.label,
      signalKind: 'category_volume',
      sql: `SELECT ${qX}, COUNT(*) FILTER (WHERE ${quoteIdentifier(spec.colName)} = ${escaped}) AS volume FROM table WHERE ${qX} IS NOT NULL GROUP BY 1 ORDER BY 1 ASC`,
      detrend,
    });
    if (catReport) signals.push(catReport);
  });

  // Sort by lowest false-alarm probability (strongest statistically measurable periodicity first)
  signals.sort((a, b) => {
    if (a.falseAlarmProb !== b.falseAlarmProb) {
      return a.falseAlarmProb - b.falseAlarmProb;
    }
    return b.peak.normPower - a.peak.normPower;
  });

  return {
    tableName,
    axes,
    selectedAxis: { ...selectedAxis, unitLabel: scale.unitLabel },
    signals,
    totalColumnsScanned: profiles.length,
    analyzedMs: performance.now() - start,
    detrended: detrend,
  };
}
