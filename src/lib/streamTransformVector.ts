import { ColumnProfile } from './dataProfiler';
import { getDuckDBSession } from './duckdb';
import { quoteIdentifier } from './queryTable';
import { getLastWebGPUStatus, getWebGPUTransformContext } from './webgpuTransform';

export type TransformTemplateId =
  | 'distribution_groups'
  | 'correlation_spread'
  | 'time_anomaly';

export type KernelPreference = 'auto' | 'webgpu' | 'cpu';
export type KernelUsed = 'webgpu_wgsl' | 'arrow_typed_cpu';

export interface TransformTemplateMeta {
  id: TransformTemplateId;
  label: string;
  description: string;
  vectorSpec: string[];
}

export const TRANSFORM_TEMPLATES: TransformTemplateMeta[] = [
  {
    id: 'distribution_groups',
    label: 'Distribution & groups',
    description: 'Histogram, group means, summary stats, and sampled spread from one scan.',
    vectorSpec: ['T0: chan_summary', 'T1: histogram(16)', 'T2: group_by_map(24)', 'T3: bottom_k_scatter(240)'],
  },
  {
    id: 'correlation_spread',
    label: 'Correlation & spread',
    description: 'Pairs two numeric columns alongside marginal histogram and group breakdown.',
    vectorSpec: ['T0: chan_summary', 'T1: histogram(16)', 'T2: group_by_map(24)', 'T3: bottom_k_xy(240)'],
  },
  {
    id: 'time_anomaly',
    label: 'Time & anomaly',
    description: 'Streams ordered values with ±2σ bounds to flag outlier points.',
    vectorSpec: ['T0: chan_2sigma', 'T1: histogram(16)', 'T2: group_by_map(24)', 'T3: bottom_k_trend(240)'],
  },
];

export interface WelfordSummary {
  count: number;
  nullCount: number;
  min: number | null;
  max: number | null;
  sum: number;
  mean: number | null;
  stdDev: number | null;
  outlierCount: number;
}

export interface HistogramBin {
  start: number;
  end: number;
  count: number;
}

export interface GroupStat {
  key: string;
  count: number;
  sum: number;
  min: number;
  max: number;
  avg: number;
}

export interface ScatterPoint {
  x: number;
  y: number;
  group: string | null;
  isOutlier: boolean;
}

export interface TransformVectorResult {
  templateId: TransformTemplateId;
  sql: string;
  whereClause: string | null;
  rowsProcessed: number;
  batchCount: number;
  durationMs: number;
  kernelUsed: KernelUsed;
  adapterLabel?: string;
  fallbackReason?: string;
  packMs: number;
  computeMs: number;
  samplingMethod: 'wang_bottom_k' | 'algorithm_r';
  transforms: string[];
  xLabel: string;
  yLabel: string;
  groupLabel: string | null;
  numericLabel: string;
  xIsTime: boolean;
  summary: WelfordSummary;
  histogram: HistogramBin[];
  groups: GroupStat[];
  scatter: ScatterPoint[];
}

export interface StreamTransformOptions {
  templateId: TransformTemplateId;
  whereClause?: string | null;
  numericColumn?: string;
  xColumn?: string;
  groupColumn?: string;
  binCount?: number;
  reservoirSize?: number;
  kernelPreference?: KernelPreference;
  rowCountHint?: number;
}

const DEFAULT_BIN_COUNT = 16;
const DEFAULT_RESERVOIR_SIZE = 240;
const MAX_GROUP_KEYS = 24;
const OTHER_GROUP_KEY = '(other)';
const OTHER_GROUP_ID = MAX_GROUP_KEYS - 1;
const NO_GROUP_ID = 255;

/** Deterministic PRNG (Mulberry32) for CPU fallback Algorithm-R sampling. */
function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'bigint') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
    return null;
  }
  return null;
}

function toGroupKey(raw: unknown): string {
  if (raw === null || raw === undefined) return '(null)';
  if (typeof raw === 'bigint') return raw.toString();
  if (raw instanceof Date) return raw.toISOString().slice(0, 10);
  const s = String(raw).trim();
  return s === '' ? '(empty)' : s;
}

function isTimeLikeColumn(col: ColumnProfile): boolean {
  const upper = col.type.toUpperCase();
  if (upper.includes('DATE') || upper.includes('TIMESTAMP') || upper.includes('TIME')) {
    return true;
  }
  return /(date|time|timestamp|created|updated|recorded|month|day|year)/i.test(col.name);
}

interface ArrowRawChunk {
  values?: ArrayLike<number | bigint>;
  nullBitmap?: Uint8Array | null;
  nullCount?: number;
  offset?: number;
  length?: number;
}

interface ArrowRawVector {
  length: number;
  type?: { toString: () => string };
  data?: ArrowRawChunk[];
  get: (index: number) => unknown;
}

function isSimpleNumericTypedArray(arr: unknown): arr is
  | Float64Array
  | Float32Array
  | Int32Array
  | Uint32Array
  | Int16Array
  | Uint16Array
  | Int8Array
  | Uint8Array
  | BigInt64Array
  | BigUint64Array {
  return (
    arr instanceof Float64Array ||
    arr instanceof Float32Array ||
    arr instanceof Int32Array ||
    arr instanceof Uint32Array ||
    arr instanceof Int16Array ||
    arr instanceof Uint16Array ||
    arr instanceof Int8Array ||
    arr instanceof Uint8Array ||
    (typeof BigInt64Array !== 'undefined' && arr instanceof BigInt64Array) ||
    (typeof BigUint64Array !== 'undefined' && arr instanceof BigUint64Array)
  );
}

/**
 * Extracts numeric values from an Arrow vector directly into a Float64Array
 * + validity Uint8Array using raw typed-array buffers when possible (avoiding
 * per-row JS `.get(r)` dispatch overhead).
 */
function readNumericVectorFast(
  vec: ArrowRawVector | null,
  batchRows: number
): { values: Float64Array; valid: Uint8Array } {
  const values = new Float64Array(batchRows);
  const valid = new Uint8Array(batchRows);
  if (!vec) return { values, valid };

  const typeStr = vec.type?.toString().toUpperCase() ?? '';
  const isDateOrTime = typeStr.includes('DATE') || typeStr.includes('TIMESTAMP') || typeStr.includes('TIME');
  const isDecimal = typeStr.includes('DECIMAL');
  const chunk = !isDateOrTime && !isDecimal && vec.data && vec.data.length === 1 ? vec.data[0] : null;

  if (chunk && isSimpleNumericTypedArray(chunk.values) && chunk.values.length >= batchRows) {
    const raw = chunk.values;
    const baseOffset = chunk.offset ?? 0;
    const bitmap = (chunk.nullCount ?? 0) > 0 ? chunk.nullBitmap ?? null : null;

    if (!bitmap) {
      for (let r = 0; r < batchRows; r++) {
        const num = Number(raw[baseOffset + r]);
        if (Number.isFinite(num)) {
          values[r] = num;
          valid[r] = 1;
        }
      }
      return { values, valid };
    }

    for (let r = 0; r < batchRows; r++) {
      const bitIdx = baseOffset + r;
      if ((bitmap[bitIdx >> 3] & (1 << (bitIdx & 7))) === 0) continue;
      const num = Number(raw[bitIdx]);
      if (Number.isFinite(num)) {
        values[r] = num;
        valid[r] = 1;
      }
    }
    return { values, valid };
  }

  for (let r = 0; r < batchRows; r++) {
    const num = toFiniteNumber(vec.get(r));
    if (num !== null) {
      values[r] = num;
      valid[r] = 1;
    }
  }
  return { values, valid };
}

/**
 * Dynamically expanding / mergeable histogram supporting both single-value inserts
 * (CPU fallback) and whole-batch histogram merges (WebGPU pass readback).
 */
class DynamicHistogramAccumulator {
  readonly binCount: number;
  private min = 0;
  private max = 0;
  private initialized = false;
  private bins: number[];

  constructor(binCount: number) {
    this.binCount = Math.max(4, binCount);
    this.bins = new Array<number>(this.binCount).fill(0);
  }

  private expand(newMin: number, newMax: number): void {
    const oldMin = this.min;
    const oldMax = this.max;
    const oldSpan = oldMax - oldMin;
    const nextBins = new Array<number>(this.binCount).fill(0);
    const nextSpan = Math.max(1e-12, newMax - newMin);

    for (let i = 0; i < this.binCount; i++) {
      const count = this.bins[i];
      if (count === 0) continue;
      const midpoint = oldSpan > 0 ? oldMin + ((i + 0.5) / this.binCount) * oldSpan : oldMin;
      const idx = Math.min(
        this.binCount - 1,
        Math.max(0, Math.floor(((midpoint - newMin) / nextSpan) * this.binCount))
      );
      nextBins[idx] += count;
    }

    this.min = newMin;
    this.max = newMax;
    this.bins = nextBins;
  }

  add(value: number): void {
    if (!this.initialized) {
      this.min = value;
      this.max = value;
      this.bins[0] = 1;
      this.initialized = true;
      return;
    }
    if (value < this.min || value > this.max) {
      this.expand(Math.min(this.min, value), Math.max(this.max, value));
    }
    const span = this.max - this.min;
    const idx =
      span <= 0
        ? 0
        : Math.min(this.binCount - 1, Math.max(0, Math.floor(((value - this.min) / span) * this.binCount)));
    this.bins[idx]++;
  }

  mergeBatch(batchMin: number, batchMax: number, batchBins: Uint32Array): void {
    let total = 0;
    for (let i = 0; i < batchBins.length; i++) total += batchBins[i];
    if (total === 0) return;

    if (!this.initialized) {
      this.min = batchMin;
      this.max = batchMax;
      this.bins = Array.from(batchBins);
      this.initialized = true;
      return;
    }

    if (batchMin < this.min || batchMax > this.max) {
      this.expand(Math.min(this.min, batchMin), Math.max(this.max, batchMax));
    }

    const bSpan = batchMax - batchMin;
    const gSpan = this.max - this.min;
    for (let i = 0; i < batchBins.length; i++) {
      const c = batchBins[i];
      if (c === 0) continue;
      const midpoint = bSpan > 0 ? batchMin + ((i + 0.5) / batchBins.length) * bSpan : batchMin;
      const idx =
        gSpan <= 0
          ? 0
          : Math.min(this.binCount - 1, Math.max(0, Math.floor(((midpoint - this.min) / gSpan) * this.binCount)));
      this.bins[idx] += c;
    }
  }

  result(): HistogramBin[] {
    if (!this.initialized) return [];
    const span = this.max - this.min;
    const step = span <= 0 ? 1 : span / this.binCount;
    return this.bins.map((count, i) => ({
      start: this.min + i * step,
      end: this.min + (i + 1) * step,
      count,
    }));
  }
}

/**
 * Picks sensible default columns for a given template from table column profiles.
 */
export function selectDefaultVectorColumns(
  columns: ColumnProfile[],
  templateId: TransformTemplateId
): {
  numericColumn: string;
  xColumn: string;
  groupColumn: string | null;
  xIsTime: boolean;
} {
  const numericCols = columns.filter((c) => c.isNumeric && c.distinctCount >= 2);
  const nonIdNumeric = numericCols.filter(
    (c) => !/(^id$|_id$|^row_id$|^index$)/i.test(c.name)
  );
  const primaryNum = nonIdNumeric[0] || numericCols[0] || columns[0];
  const secondaryNum =
    nonIdNumeric.find((c) => c.name !== primaryNum?.name) ||
    numericCols.find((c) => c.name !== primaryNum?.name) ||
    null;

  const categoricalCols = columns
    .filter((c) => !c.isNumeric && !isTimeLikeColumn(c) && c.distinctCount >= 2 && c.distinctCount <= 24)
    .sort((a, b) => a.distinctCount - b.distinctCount);
  const fallbackCat = columns.find((c) => !c.isNumeric && !isTimeLikeColumn(c));
  const groupCol = categoricalCols[0] || fallbackCat || null;

  const timeCol = columns.find((c) => isTimeLikeColumn(c));

  if (templateId === 'correlation_spread' && secondaryNum) {
    return {
      numericColumn: secondaryNum.name,
      xColumn: primaryNum.name,
      groupColumn: groupCol?.name ?? null,
      xIsTime: false,
    };
  }

  if (templateId === 'time_anomaly' && timeCol) {
    return {
      numericColumn: primaryNum.name,
      xColumn: timeCol.name,
      groupColumn: groupCol?.name ?? null,
      xIsTime: true,
    };
  }

  return {
    numericColumn: primaryNum.name,
    xColumn: secondaryNum?.name || timeCol?.name || '__row_index',
    groupColumn: groupCol?.name ?? null,
    xIsTime: !secondaryNum && Boolean(timeCol),
  };
}

/**
 * Executes a single-pass Apache Arrow transformation vector (`T0..T3`) over
 * `conn.send(sql)`. Dispatches each batch through the portable 2-pass WebGPU
 * WGSL compute kernel when available (with direct typed-array Arrow extraction
 * and automatic CPU fallback).
 */
export async function runStreamTransformVector(
  tableName: string,
  columns: ColumnProfile[],
  options: StreamTransformOptions
): Promise<TransformVectorResult | null> {
  if (columns.length === 0) return null;

  const defaults = selectDefaultVectorColumns(columns, options.templateId);
  const yColName = options.numericColumn || defaults.numericColumn;
  const xColName = options.xColumn || defaults.xColumn;
  const groupColName =
    options.groupColumn === '' ? null : (options.groupColumn ?? defaults.groupColumn);

  const yCol = columns.find((c) => c.name === yColName);
  if (!yCol || !yCol.isNumeric) return null;

  const xCol = xColName === '__row_index' ? null : columns.find((c) => c.name === xColName) || null;
  const xIsTime = xCol ? isTimeLikeColumn(xCol) : false;
  const groupCol = groupColName ? columns.find((c) => c.name === groupColName) || null : null;

  const selectParts: string[] = [`${quoteIdentifier(yCol.name)} AS __y`];
  if (xCol) selectParts.push(`${quoteIdentifier(xCol.name)} AS __x`);
  if (groupCol) selectParts.push(`${quoteIdentifier(groupCol.name)} AS __g`);

  const trimmedWhere = options.whereClause?.trim() || null;
  const sql = `SELECT ${selectParts.join(', ')} FROM ${quoteIdentifier(tableName)}${
    trimmedWhere ? ` WHERE ${trimmedWhere}` : ''
  }`;

  const binCount = options.binCount ?? DEFAULT_BIN_COUNT;
  const reservoirSize = options.reservoirSize ?? DEFAULT_RESERVOIR_SIZE;
  const preference: KernelPreference = options.kernelPreference ?? 'auto';
  const totalStart = performance.now();

  let gpuCtx = null;
  let fallbackReason: string | undefined;

  if (preference !== 'cpu') {
    gpuCtx = await getWebGPUTransformContext();
    if (!gpuCtx) {
      fallbackReason = getLastWebGPUStatus().reason ?? 'WebGPU unavailable';
    }
  }

  let kernelUsed: KernelUsed = gpuCtx ? 'webgpu_wgsl' : 'arrow_typed_cpu';
  const seed = 0x51a7beef;
  const rng = createSeededRng(seed);

  // Global merged T0 state (f64 Chan's parallel combine)
  let count = 0;
  let nullCount = 0;
  let min: number | null = null;
  let max: number | null = null;
  let sum = 0;
  let mean = 0;
  let m2 = 0;

  // Global merged T1 state
  const histogram = new DynamicHistogramAccumulator(binCount);

  // Global merged T2 state (string -> integer ID table capped at MAX_GROUP_KEYS)
  const groupKeyToId = new Map<string, number>();
  const groupIdToKey: string[] = [];
  const groupStats = new Map<string, { count: number; sum: number; min: number; max: number }>();

  const getOrAssignGroupId = (key: string): number => {
    const existing = groupKeyToId.get(key);
    if (existing !== undefined) return existing;
    if (groupIdToKey.length < OTHER_GROUP_ID) {
      const id = groupIdToKey.length;
      groupIdToKey.push(key);
      groupKeyToId.set(key, id);
      return id;
    }
    const otherExisting = groupKeyToId.get(OTHER_GROUP_KEY);
    if (otherExisting !== undefined) return otherExisting;
    const id = groupIdToKey.length;
    groupIdToKey.push(OTHER_GROUP_KEY);
    groupKeyToId.set(OTHER_GROUP_KEY, id);
    return id;
  };

  // Global merged T3 state
  const gpuScatterPool: { hash: number; x: number; y: number; group: string | null }[] = [];
  const cpuReservoir: { x: number; y: number; group: string | null }[] = [];
  let validPairSeen = 0;

  let rowsProcessed = 0;
  let batchCount = 0;
  let packMs = 0;
  let computeMs = 0;

  const { conn } = await getDuckDBSession();
  const reader = await conn.send(sql);

  for await (const batch of reader) {
    batchCount++;
    const batchRows = batch.numRows;
    if (batchRows === 0) continue;

    const packStart = performance.now();
    const yVec = batch.getChildAt(0) as unknown as ArrowRawVector | null;
    const xVec = xCol ? (batch.getChildAt(1) as unknown as ArrowRawVector | null) : null;
    const gVec = groupCol ? (batch.getChildAt(xCol ? 2 : 1) as unknown as ArrowRawVector | null) : null;

    const { values: yArr, valid: yValid } = readNumericVectorFast(yVec, batchRows);
    const xData = xCol ? readNumericVectorFast(xVec, batchRows) : null;

    // Try WebGPU path for this batch if active
    let batchRanOnGpu = false;
    if (gpuCtx) {
      // Choose per-batch f64 origins so f32 shader offsets preserve full precision even on epoch timestamps
      let yOrigin = 0;
      let hasYOrigin = false;
      let xOrigin = 0;
      let hasXOrigin = false;

      for (let r = 0; r < batchRows; r++) {
        if (!hasYOrigin && yValid[r] === 1) {
          yOrigin = yArr[r];
          hasYOrigin = true;
        }
        if (xData && !hasXOrigin && xData.valid[r] === 1) {
          xOrigin = xData.values[r];
          hasXOrigin = true;
        }
        if (hasYOrigin && (!xData || hasXOrigin)) break;
      }

      const yShifted = new Float32Array(batchRows);
      const xShifted = new Float32Array(batchRows);
      const metaPacked = new Uint32Array(batchRows);

      for (let r = 0; r < batchRows; r++) {
        let meta = NO_GROUP_ID;
        if (yValid[r] === 1) {
          meta |= 0x80000000;
          yShifted[r] = yArr[r] - yOrigin;
        }
        if (xData) {
          if (xData.valid[r] === 1) {
            meta |= 0x40000000;
            xShifted[r] = xData.values[r] - xOrigin;
          }
        } else {
          meta |= 0x40000000;
          xShifted[r] = rowsProcessed + r;
        }
        if (gVec) {
          const gKey = toGroupKey(gVec.get(r));
          const gId = getOrAssignGroupId(gKey);
          meta = (meta & 0xffffff00) | (gId & 0xff);
        }
        metaPacked[r] = meta >>> 0;
      }

      packMs += performance.now() - packStart;

      // Calibrate Wang-hash sampling threshold against estimated total rows
      const estimatedTotal = Math.max(options.rowCountHint ?? 0, rowsProcessed + batchRows, 1);
      const sampleRate = Math.min(1, (reservoirSize * 6) / estimatedTotal);
      const sampleThreshold = Math.min(0xffffffff, Math.floor(sampleRate * 0xffffffff));
      const activeGroupSlots = gVec ? Math.max(1, groupIdToKey.length) : 0;

      const gpuStart = performance.now();
      try {
        const gpuOut = await gpuCtx.runBatch(
          yShifted,
          xShifted,
          metaPacked,
          rowsProcessed,
          binCount,
          activeGroupSlots,
          sampleThreshold,
          seed
        );
        computeMs += performance.now() - gpuStart;

        // Merge T0 via Chan's parallel combine in f64 (re-applying yOrigin)
        nullCount += gpuOut.nullCount;
        if (gpuOut.count > 0) {
          const bMin = (gpuOut.min ?? 0) + yOrigin;
          const bMax = (gpuOut.max ?? 0) + yOrigin;
          const bMean = gpuOut.mean + yOrigin;
          const bSum = gpuOut.sum + yOrigin * gpuOut.count;
          const bM2 = gpuOut.m2;

          if (count === 0) {
            count = gpuOut.count;
            min = bMin;
            max = bMax;
            mean = bMean;
            m2 = bM2;
            sum = bSum;
          } else {
            const nAB = count + gpuOut.count;
            const delta = bMean - mean;
            mean += delta * (gpuOut.count / nAB);
            m2 += bM2 + delta * delta * ((count * gpuOut.count) / nAB);
            count = nAB;
            if (min === null || bMin < min) min = bMin;
            if (max === null || bMax > max) max = bMax;
            sum += bSum;
          }

          // Merge T1 histogram
          histogram.mergeBatch(gpuOut.histMin + yOrigin, gpuOut.histMax + yOrigin, gpuOut.histBins);
        }

        // Merge T2 group-by stats
        if (gVec) {
          for (let gId = 0; gId < groupIdToKey.length; gId++) {
            const gCnt = gpuOut.groupCounts[gId] ?? 0;
            if (gCnt === 0) continue;
            const key = groupIdToKey[gId];
            const gSum = gpuOut.groupSums[gId] + yOrigin * gCnt;
            const gMin = gpuOut.groupMins[gId] + yOrigin;
            const gMax = gpuOut.groupMaxs[gId] + yOrigin;
            const existing = groupStats.get(key);
            if (existing) {
              existing.count += gCnt;
              existing.sum += gSum;
              if (gMin < existing.min) existing.min = gMin;
              if (gMax > existing.max) existing.max = gMax;
            } else {
              groupStats.set(key, { count: gCnt, sum: gSum, min: gMin, max: gMax });
            }
          }
        }

        // Merge T3 bottom-K Wang-hash candidates
        const effectiveXOrigin = xData ? xOrigin : 0;
        for (const cand of gpuOut.scatterCandidates) {
          const gKey =
            cand.groupId < groupIdToKey.length ? groupIdToKey[cand.groupId] : null;
          gpuScatterPool.push({
            hash: cand.hash,
            x: cand.xOffset + effectiveXOrigin,
            y: cand.yOffset + yOrigin,
            group: gKey,
          });
        }

        batchRanOnGpu = true;
      } catch (gpuErr) {
        fallbackReason =
          gpuErr instanceof Error ? gpuErr.message : 'WebGPU batch dispatch failed';
        gpuCtx = null;
        kernelUsed = 'arrow_typed_cpu';
      }
    } else {
      packMs += performance.now() - packStart;
    }

    if (!batchRanOnGpu) {
      const cpuStart = performance.now();
      for (let r = 0; r < batchRows; r++) {
        if (yValid[r] === 0) {
          nullCount++;
          continue;
        }
        const yVal = yArr[r];

        // T0: Welford online update
        count++;
        sum += yVal;
        if (min === null || yVal < min) min = yVal;
        if (max === null || yVal > max) max = yVal;
        const delta = yVal - mean;
        mean += delta / count;
        const delta2 = yVal - mean;
        m2 += delta * delta2;

        // T1: Dynamic histogram update
        histogram.add(yVal);

        // T2: Bounded group-by map update
        let groupKey: string | null = null;
        if (gVec) {
          groupKey = toGroupKey(gVec.get(r));
          const targetKey =
            groupStats.has(groupKey) || groupStats.size < MAX_GROUP_KEYS
              ? groupKey
              : OTHER_GROUP_KEY;
          const acc = groupStats.get(targetKey);
          if (acc) {
            acc.count++;
            acc.sum += yVal;
            if (yVal < acc.min) acc.min = yVal;
            if (yVal > acc.max) acc.max = yVal;
          } else {
            groupStats.set(targetKey, { count: 1, sum: yVal, min: yVal, max: yVal });
          }
        }

        // T3: Deterministic Algorithm-R reservoir scatter
        const xVal = xData ? (xData.valid[r] === 1 ? xData.values[r] : null) : rowsProcessed + r;
        if (xVal !== null) {
          validPairSeen++;
          if (cpuReservoir.length < reservoirSize) {
            cpuReservoir.push({ x: xVal, y: yVal, group: groupKey });
          } else {
            const j = Math.floor(rng() * validPairSeen);
            if (j < reservoirSize) {
              cpuReservoir[j] = { x: xVal, y: yVal, group: groupKey };
            }
          }
        }
      }
      computeMs += performance.now() - cpuStart;
    }

    rowsProcessed += batchRows;
  }

  const durationMs = performance.now() - totalStart;
  const stdDev = count > 1 ? Math.sqrt(Math.max(0, m2) / (count - 1)) : 0;
  const upperBound = mean + 2 * stdDev;
  const lowerBound = mean - 2 * stdDev;

  const samplingMethod: 'wang_bottom_k' | 'algorithm_r' =
    kernelUsed === 'webgpu_wgsl' ? 'wang_bottom_k' : 'algorithm_r';

  let rawPoints: { x: number; y: number; group: string | null }[];
  if (kernelUsed === 'webgpu_wgsl') {
    gpuScatterPool.sort((a, b) => a.hash - b.hash);
    rawPoints = gpuScatterPool.slice(0, reservoirSize);
  } else {
    rawPoints = cpuReservoir;
  }

  let outlierCount = 0;
  const scatter: ScatterPoint[] = rawPoints.map((pt) => {
    const isOutlier = count > 2 && stdDev > 0 && (pt.y > upperBound || pt.y < lowerBound);
    if (isOutlier) outlierCount++;
    return { ...pt, isOutlier };
  });

  if (xIsTime || !xCol) {
    scatter.sort((a, b) => a.x - b.x);
  }

  const groups: GroupStat[] = Array.from(groupStats.entries())
    .map(([key, acc]) => ({
      key,
      count: acc.count,
      sum: acc.sum,
      min: acc.min,
      max: acc.max,
      avg: acc.count > 0 ? acc.sum / acc.count : 0,
    }))
    .sort((a, b) => b.avg - a.avg);

  const templateMeta =
    TRANSFORM_TEMPLATES.find((t) => t.id === options.templateId) || TRANSFORM_TEMPLATES[0];

  return {
    templateId: options.templateId,
    sql,
    whereClause: trimmedWhere,
    rowsProcessed,
    batchCount,
    durationMs,
    kernelUsed,
    adapterLabel: kernelUsed === 'webgpu_wgsl' ? getLastWebGPUStatus().adapterLabel : undefined,
    fallbackReason,
    packMs,
    computeMs,
    samplingMethod,
    transforms: templateMeta.vectorSpec,
    xLabel: xCol ? xCol.name : 'row_index',
    yLabel: yCol.name,
    groupLabel: groupCol ? groupCol.name : null,
    numericLabel: yCol.name,
    xIsTime,
    summary: {
      count,
      nullCount,
      min,
      max,
      sum,
      mean: count > 0 ? mean : null,
      stdDev: count > 1 ? stdDev : null,
      outlierCount,
    },
    histogram: histogram.result(),
    groups,
    scatter,
  };
}
