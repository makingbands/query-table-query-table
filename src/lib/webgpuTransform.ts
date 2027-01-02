/**
 * Portable WebGPU WGSL compute kernel for single-pass transformation vectors.
 *
 * Executes two back-to-back compute passes over ONE resident VRAM upload per Arrow batch:
 *   Pass 1 (reduce_summary): Workgroup shared-memory tree reduction using Chan's
 *     pairwise variance combine (T0) + order-preserving IEEE-754 atomic min/max bounds.
 *   Pass 2 (accumulate_hist_groups_scatter):
 *     - T1: Atomic 16-bin histogram using exact VRAM bounds from Pass 1
 *     - T2: Atomic group-by count, ordered-int min/max, and CAS float sum (≤ 24 groups)
 *     - T3: Stateless Wang-hash bottom-K priority scatter (order-independent sampling)
 *
 * All values are shifted by per-batch `f64` origins (`yOrigin`, `xOrigin`) before packing
 * into `f32` so large numbers and epoch timestamps retain full precision on 32-bit GPUs.
 */

const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
} as const;

const GPU_MAP_MODE_READ = 0x0001;
const WORKGROUP_SIZE = 128;
const MAX_SCATTER_EMIT = 4096;
const MAX_GROUPS_GPU = 24;

// Minimal structural interfaces so WebGPU compiles cleanly without external @webgpu/types
interface MinimalGPUBuffer {
  size: number;
  getMappedRange: (offset?: number, size?: number) => ArrayBuffer;
  mapAsync: (mode: number, offset?: number, size?: number) => Promise<void>;
  unmap: () => void;
  destroy: () => void;
}

interface MinimalGPUComputePassEncoder {
  setPipeline: (pipeline: unknown) => void;
  setBindGroup: (index: number, bindGroup: unknown) => void;
  dispatchWorkgroups: (workgroupCountX: number) => void;
  end: () => void;
}

interface MinimalGPUCommandEncoder {
  beginComputePass: () => MinimalGPUComputePassEncoder;
  copyBufferToBuffer: (
    source: MinimalGPUBuffer,
    sourceOffset: number,
    destination: MinimalGPUBuffer,
    destinationOffset: number,
    size: number
  ) => void;
  finish: () => unknown;
}

interface MinimalGPUDevice {
  limits: {
    maxStorageBufferBindingSize?: number;
    maxComputeWorkgroupsPerDimension?: number;
  };
  createBuffer: (desc: {
    size: number;
    usage: number;
    mappedAtCreation?: boolean;
  }) => MinimalGPUBuffer;
  createShaderModule: (desc: { code: string }) => unknown;
  createComputePipeline: (desc: {
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
  }) => { getBindGroupLayout: (index: number) => unknown };
  createBindGroup: (desc: {
    layout: unknown;
    entries: { binding: number; resource: { buffer: MinimalGPUBuffer } }[];
  }) => unknown;
  createCommandEncoder: () => MinimalGPUCommandEncoder;
  queue: {
    writeBuffer: (
      buffer: MinimalGPUBuffer,
      bufferOffset: number,
      data: ArrayBufferView | ArrayBuffer
    ) => void;
    submit: (commandBuffers: unknown[]) => void;
  };
  lost: Promise<{ reason?: string; message?: string }>;
}

interface MinimalGPUAdapter {
  info?: { vendor?: string; architecture?: string; description?: string };
  requestDevice: () => Promise<MinimalGPUDevice>;
}

interface MinimalNavigatorGPU {
  requestAdapter: (options?: { powerPreference?: 'high-performance' | 'low-power' }) => Promise<MinimalGPUAdapter | null>;
}

const WGSL_PASS1_REDUCE = /* wgsl */ `
struct Params {
  count: u32,
  rowOffset: u32,
  binCount: u32,
  groupCount: u32,
  sampleThreshold: u32,
  seed: u32,
  maxScatterEmit: u32,
  pad0: u32,
}

struct WorkgroupSummary {
  count: u32,
  nullCount: u32,
  minVal: f32,
  maxVal: f32,
  mean: f32,
  m2: f32,
  sum: f32,
  pad: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> yVals: array<f32>;
@group(0) @binding(2) var<storage, read> metaPacked: array<u32>;
@group(0) @binding(3) var<storage, read_write> wgOut: array<WorkgroupSummary>;
@group(0) @binding(4) var<storage, read_write> bounds: array<atomic<u32>>;

var<workgroup> shCount: array<u32, ${WORKGROUP_SIZE}>;
var<workgroup> shNull: array<u32, ${WORKGROUP_SIZE}>;
var<workgroup> shMin: array<f32, ${WORKGROUP_SIZE}>;
var<workgroup> shMax: array<f32, ${WORKGROUP_SIZE}>;
var<workgroup> shMean: array<f32, ${WORKGROUP_SIZE}>;
var<workgroup> shM2: array<f32, ${WORKGROUP_SIZE}>;
var<workgroup> shSum: array<f32, ${WORKGROUP_SIZE}>;

fn floatToOrdered(raw: f32) -> u32 {
  let v = select(raw, 0.0, raw == 0.0);
  let bits = bitcast<u32>(v);
  let mask = select(0x80000000u, 0xffffffffu, (bits & 0x80000000u) != 0u);
  return bits ^ mask;
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn reduce_summary(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>
) {
  let idx = gid.x;
  let tid = lid.x;

  if (idx < params.count) {
    let meta = metaPacked[idx];
    let validY = (meta & 0x80000000u) != 0u;
    if (validY) {
      let y = yVals[idx];
      shCount[tid] = 1u;
      shNull[tid] = 0u;
      shMin[tid] = y;
      shMax[tid] = y;
      shMean[tid] = y;
      shM2[tid] = 0.0;
      shSum[tid] = y;
    } else {
      shCount[tid] = 0u;
      shNull[tid] = 1u;
      shMin[tid] = 3.402823e+38;
      shMax[tid] = -3.402823e+38;
      shMean[tid] = 0.0;
      shM2[tid] = 0.0;
      shSum[tid] = 0.0;
    }
  } else {
    shCount[tid] = 0u;
    shNull[tid] = 0u;
    shMin[tid] = 3.402823e+38;
    shMax[tid] = -3.402823e+38;
    shMean[tid] = 0.0;
    shM2[tid] = 0.0;
    shSum[tid] = 0.0;
  }

  workgroupBarrier();

  var stride = ${WORKGROUP_SIZE}u / 2u;
  loop {
    if (stride == 0u) { break; }
    if (tid < stride) {
      let nA = shCount[tid];
      let nB = shCount[tid + stride];
      shNull[tid] = shNull[tid] + shNull[tid + stride];

      if (nB > 0u) {
        if (nA == 0u) {
          shCount[tid] = nB;
          shMin[tid] = shMin[tid + stride];
          shMax[tid] = shMax[tid + stride];
          shMean[tid] = shMean[tid + stride];
          shM2[tid] = shM2[tid + stride];
          shSum[tid] = shSum[tid + stride];
        } else {
          let nAB = nA + nB;
          let fA = f32(nA);
          let fB = f32(nB);
          let fAB = f32(nAB);
          let delta = shMean[tid + stride] - shMean[tid];
          shCount[tid] = nAB;
          shMin[tid] = min(shMin[tid], shMin[tid + stride]);
          shMax[tid] = max(shMax[tid], shMax[tid + stride]);
          shMean[tid] = shMean[tid] + delta * (fB / fAB);
          shM2[tid] = shM2[tid] + shM2[tid + stride] + delta * delta * (fA * fB / fAB);
          shSum[tid] = shSum[tid] + shSum[tid + stride];
        }
      }
    }
    workgroupBarrier();
    stride = stride / 2u;
  }

  if (tid == 0u) {
    let totalValid = shCount[0];
    var out: WorkgroupSummary;
    out.count = totalValid;
    out.nullCount = shNull[0];
    out.minVal = shMin[0];
    out.maxVal = shMax[0];
    out.mean = shMean[0];
    out.m2 = shM2[0];
    out.sum = shSum[0];
    out.pad = 0u;
    wgOut[wid.x] = out;

    if (totalValid > 0u) {
      atomicMin(&bounds[0], floatToOrdered(shMin[0]));
      atomicMax(&bounds[1], floatToOrdered(shMax[0]));
    }
  }
}
`;

const WGSL_PASS2_ACCUMULATE = /* wgsl */ `
struct Params {
  count: u32,
  rowOffset: u32,
  binCount: u32,
  groupCount: u32,
  sampleThreshold: u32,
  seed: u32,
  maxScatterEmit: u32,
  pad0: u32,
}

struct ScatterPointGPU {
  hash: u32,
  groupId: u32,
  x: f32,
  y: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> yVals: array<f32>;
@group(0) @binding(2) var<storage, read> xVals: array<f32>;
@group(0) @binding(3) var<storage, read> metaPacked: array<u32>;
@group(0) @binding(4) var<storage, read> bounds: array<u32>;
@group(0) @binding(5) var<storage, read_write> histBins: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> groupCounts: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> groupSums: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> groupMins: array<atomic<u32>>;
@group(0) @binding(9) var<storage, read_write> groupMaxs: array<atomic<u32>>;
@group(0) @binding(10) var<storage, read_write> scatterCounter: atomic<u32>;
@group(0) @binding(11) var<storage, read_write> scatterOut: array<ScatterPointGPU>;

fn floatToOrdered(raw: f32) -> u32 {
  let v = select(raw, 0.0, raw == 0.0);
  let bits = bitcast<u32>(v);
  let mask = select(0x80000000u, 0xffffffffu, (bits & 0x80000000u) != 0u);
  return bits ^ mask;
}

fn orderedToFloat(u: u32) -> f32 {
  let mask = select(0xffffffffu, 0x80000000u, (u & 0x80000000u) != 0u);
  return bitcast<f32>(u ^ mask);
}

fn atomicAddF32(slot: ptr<storage, atomic<u32>, read_write>, delta: f32) {
  if (delta == 0.0) { return; }
  var expected = atomicLoad(slot);
  var iters = 0u;
  loop {
    let nextVal = bitcast<f32>(expected) + delta;
    let res = atomicCompareExchangeWeak(slot, expected, bitcast<u32>(nextVal));
    if (res.exchanged || iters > 256u) {
      break;
    }
    expected = res.old_value;
    iters = iters + 1u;
  }
}

fn wangHash(input: u32) -> u32 {
  var s = input;
  s = (s ^ 61u) ^ (s >> 16u);
  s = s + (s << 3u);
  s = s ^ (s >> 4u);
  s = s * 0x27d4eb2du;
  s = s ^ (s >> 15u);
  return s;
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn accumulate_hist_groups_scatter(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.count) { return; }

  let meta = metaPacked[idx];
  if ((meta & 0x80000000u) == 0u) { return; }

  let y = yVals[idx];

  // T1: Atomic histogram using exact batch min/max computed in Pass 1 (still in VRAM)
  let gMin = orderedToFloat(bounds[0]);
  let gMax = orderedToFloat(bounds[1]);
  let span = gMax - gMin;
  var bin = 0u;
  if (span > 1e-12) {
    let norm = (y - gMin) / span;
    let rawBin = i32(floor(norm * f32(params.binCount)));
    bin = u32(clamp(rawBin, 0, i32(params.binCount) - 1));
  }
  atomicAdd(&histBins[bin], 1u);

  // T2: Atomic group-by accumulator (count, ordered-int min/max, CAS f32 sum)
  let groupId = meta & 0xffu;
  if (groupId < params.groupCount) {
    let ordY = floatToOrdered(y);
    atomicAdd(&groupCounts[groupId], 1u);
    atomicMin(&groupMins[groupId], ordY);
    atomicMax(&groupMaxs[groupId], ordY);
    atomicAddF32(&groupSums[groupId], y);
  }

  // T3: Stateless Wang-hash bottom-K priority scatter
  if ((meta & 0x40000000u) != 0u) {
    let h = wangHash((params.rowOffset + idx) ^ params.seed);
    if (h <= params.sampleThreshold) {
      let slot = atomicAdd(&scatterCounter, 1u);
      if (slot < params.maxScatterEmit) {
        var pt: ScatterPointGPU;
        pt.hash = h;
        pt.groupId = groupId;
        pt.x = xVals[idx];
        pt.y = y;
        scatterOut[slot] = pt;
      }
    }
  }
}
`;

export interface WebGPUAvailability {
  available: boolean;
  reason?: string;
  adapterLabel?: string;
}

export interface GpuBatchOutput {
  count: number;
  nullCount: number;
  min: number | null;
  max: number | null;
  mean: number;
  m2: number;
  sum: number;
  histMin: number;
  histMax: number;
  histBins: Uint32Array;
  groupCounts: Uint32Array;
  groupSums: Float64Array;
  groupMins: Float64Array;
  groupMaxs: Float64Array;
  scatterCandidates: { hash: number; xOffset: number; yOffset: number; groupId: number }[];
  scatterEmittedTotal: number;
}

function orderedUintToFloat(u: number): number {
  const mask = (u & 0x80000000) !== 0 ? 0x80000000 : 0xffffffff;
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint32(0, (u ^ mask) >>> 0, true);
  return view.getFloat32(0, true);
}

class WebGPUTransformContext {
  device: MinimalGPUDevice;
  adapterLabel: string;
  pass1Pipeline: { getBindGroupLayout: (index: number) => unknown };
  pass2Pipeline: { getBindGroupLayout: (index: number) => unknown };

  constructor(
    device: MinimalGPUDevice,
    adapterLabel: string,
    pass1Pipeline: { getBindGroupLayout: (index: number) => unknown },
    pass2Pipeline: { getBindGroupLayout: (index: number) => unknown }
  ) {
    this.device = device;
    this.adapterLabel = adapterLabel;
    this.pass1Pipeline = pass1Pipeline;
    this.pass2Pipeline = pass2Pipeline;
  }

  async runBatch(
    yShifted: Float32Array,
    xShifted: Float32Array,
    metaPacked: Uint32Array,
    rowOffset: number,
    binCount: number,
    groupCount: number,
    sampleThreshold: number,
    seed: number
  ): Promise<GpuBatchOutput> {
    const count = yShifted.length;
    const numWorkgroups = Math.max(1, Math.ceil(count / WORKGROUP_SIZE));
    const safeGroupSlots = Math.max(1, Math.min(MAX_GROUPS_GPU, groupCount));
    const d = this.device;

    const paramsBuf = d.createBuffer({
      size: 32,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const paramsData = new Uint32Array([
      count,
      rowOffset >>> 0,
      binCount,
      groupCount,
      sampleThreshold >>> 0,
      seed >>> 0,
      MAX_SCATTER_EMIT,
      0,
    ]);
    d.queue.writeBuffer(paramsBuf, 0, paramsData);

    const yBuf = d.createBuffer({
      size: Math.max(4, yShifted.byteLength),
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST,
    });
    const xBuf = d.createBuffer({
      size: Math.max(4, xShifted.byteLength),
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST,
    });
    const metaBuf = d.createBuffer({
      size: Math.max(4, metaPacked.byteLength),
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST,
    });
    d.queue.writeBuffer(yBuf, 0, yShifted);
    d.queue.writeBuffer(xBuf, 0, xShifted);
    d.queue.writeBuffer(metaBuf, 0, metaPacked);

    const wgOutSize = numWorkgroups * 32;
    const wgOutBuf = d.createBuffer({
      size: wgOutSize,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC,
    });

    // bounds[0] = ordered +inf (0xffffffff), bounds[1] = ordered -inf (0x00000000)
    const boundsBuf = d.createBuffer({
      size: 8,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    d.queue.writeBuffer(boundsBuf, 0, new Uint32Array([0xffffffff, 0x00000000]));

    const histSize = binCount * 4;
    const histBuf = d.createBuffer({
      size: histSize,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    d.queue.writeBuffer(histBuf, 0, new Uint32Array(binCount));

    const grpSize = safeGroupSlots * 4;
    const grpCountBuf = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    const grpSumBuf = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    const grpMinBuf = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    const grpMaxBuf = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    d.queue.writeBuffer(grpCountBuf, 0, new Uint32Array(safeGroupSlots));
    d.queue.writeBuffer(grpSumBuf, 0, new Uint32Array(safeGroupSlots));
    d.queue.writeBuffer(grpMinBuf, 0, new Uint32Array(safeGroupSlots).fill(0xffffffff));
    d.queue.writeBuffer(grpMaxBuf, 0, new Uint32Array(safeGroupSlots).fill(0x00000000));

    const scatterCounterBuf = d.createBuffer({
      size: 4,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC,
    });
    d.queue.writeBuffer(scatterCounterBuf, 0, new Uint32Array([0]));

    const scatterOutSize = MAX_SCATTER_EMIT * 16;
    const scatterOutBuf = d.createBuffer({
      size: scatterOutSize,
      usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC,
    });

    // Staging readback buffers
    const wgReadBuf = d.createBuffer({
      size: wgOutSize,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const boundsReadBuf = d.createBuffer({
      size: 8,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const histReadBuf = d.createBuffer({
      size: histSize,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const grpCountRead = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const grpSumRead = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const grpMinRead = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const grpMaxRead = d.createBuffer({
      size: grpSize,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const scatterCntRead = d.createBuffer({
      size: 4,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });
    const scatterReadBuf = d.createBuffer({
      size: scatterOutSize,
      usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST,
    });

    try {
      const bindGroup1 = d.createBindGroup({
        layout: this.pass1Pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: { buffer: yBuf } },
          { binding: 2, resource: { buffer: metaBuf } },
          { binding: 3, resource: { buffer: wgOutBuf } },
          { binding: 4, resource: { buffer: boundsBuf } },
        ],
      });

      const bindGroup2 = d.createBindGroup({
        layout: this.pass2Pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: { buffer: yBuf } },
          { binding: 2, resource: { buffer: xBuf } },
          { binding: 3, resource: { buffer: metaBuf } },
          { binding: 4, resource: { buffer: boundsBuf } },
          { binding: 5, resource: { buffer: histBuf } },
          { binding: 6, resource: { buffer: grpCountBuf } },
          { binding: 7, resource: { buffer: grpSumBuf } },
          { binding: 8, resource: { buffer: grpMinBuf } },
          { binding: 9, resource: { buffer: grpMaxBuf } },
          { binding: 10, resource: { buffer: scatterCounterBuf } },
          { binding: 11, resource: { buffer: scatterOutBuf } },
        ],
      });

      // Encode BOTH compute passes into ONE GPU command buffer submission
      const encoder = d.createCommandEncoder();
      const pass1 = encoder.beginComputePass();
      pass1.setPipeline(this.pass1Pipeline);
      pass1.setBindGroup(0, bindGroup1);
      pass1.dispatchWorkgroups(numWorkgroups);
      pass1.end();

      const pass2 = encoder.beginComputePass();
      pass2.setPipeline(this.pass2Pipeline);
      pass2.setBindGroup(0, bindGroup2);
      pass2.dispatchWorkgroups(numWorkgroups);
      pass2.end();

      encoder.copyBufferToBuffer(wgOutBuf, 0, wgReadBuf, 0, wgOutSize);
      encoder.copyBufferToBuffer(boundsBuf, 0, boundsReadBuf, 0, 8);
      encoder.copyBufferToBuffer(histBuf, 0, histReadBuf, 0, histSize);
      encoder.copyBufferToBuffer(grpCountBuf, 0, grpCountRead, 0, grpSize);
      encoder.copyBufferToBuffer(grpSumBuf, 0, grpSumRead, 0, grpSize);
      encoder.copyBufferToBuffer(grpMinBuf, 0, grpMinRead, 0, grpSize);
      encoder.copyBufferToBuffer(grpMaxBuf, 0, grpMaxRead, 0, grpSize);
      encoder.copyBufferToBuffer(scatterCounterBuf, 0, scatterCntRead, 0, 4);
      encoder.copyBufferToBuffer(scatterOutBuf, 0, scatterReadBuf, 0, scatterOutSize);

      d.queue.submit([encoder.finish()]);

      await Promise.all([
        wgReadBuf.mapAsync(GPU_MAP_MODE_READ),
        boundsReadBuf.mapAsync(GPU_MAP_MODE_READ),
        histReadBuf.mapAsync(GPU_MAP_MODE_READ),
        grpCountRead.mapAsync(GPU_MAP_MODE_READ),
        grpSumRead.mapAsync(GPU_MAP_MODE_READ),
        grpMinRead.mapAsync(GPU_MAP_MODE_READ),
        grpMaxRead.mapAsync(GPU_MAP_MODE_READ),
        scatterCntRead.mapAsync(GPU_MAP_MODE_READ),
        scatterReadBuf.mapAsync(GPU_MAP_MODE_READ),
      ]);

      // Fold workgroup summaries in f64 using Chan's parallel variance formula
      const wgView = new DataView(wgReadBuf.getMappedRange());
      let accCount = 0;
      let accNull = 0;
      let accMin: number | null = null;
      let accMax: number | null = null;
      let accMean = 0;
      let accM2 = 0;
      let accSum = 0;

      for (let w = 0; w < numWorkgroups; w++) {
        const base = w * 32;
        const wCount = wgView.getUint32(base, true);
        const wNull = wgView.getUint32(base + 4, true);
        const wMin = wgView.getFloat32(base + 8, true);
        const wMax = wgView.getFloat32(base + 12, true);
        const wMean = wgView.getFloat32(base + 16, true);
        const wM2 = wgView.getFloat32(base + 20, true);
        const wSum = wgView.getFloat32(base + 24, true);

        accNull += wNull;
        if (wCount === 0) continue;

        if (accCount === 0) {
          accCount = wCount;
          accMin = wMin;
          accMax = wMax;
          accMean = wMean;
          accM2 = wM2;
          accSum = wSum;
        } else {
          const nAB = accCount + wCount;
          const delta = wMean - accMean;
          accMean += delta * (wCount / nAB);
          accM2 += wM2 + delta * delta * ((accCount * wCount) / nAB);
          accCount = nAB;
          if (accMin === null || wMin < accMin) accMin = wMin;
          if (accMax === null || wMax > accMax) accMax = wMax;
          accSum += wSum;
        }
      }

      const bView = new Uint32Array(boundsReadBuf.getMappedRange());
      const histMin = accCount > 0 ? orderedUintToFloat(bView[0]) : 0;
      const histMax = accCount > 0 ? orderedUintToFloat(bView[1]) : 0;

      const histBins = new Uint32Array(histReadBuf.getMappedRange().slice(0));
      const groupCounts = new Uint32Array(grpCountRead.getMappedRange().slice(0));
      const grpSumRaw = new Float32Array(grpSumRead.getMappedRange());
      const grpMinRaw = new Uint32Array(grpMinRead.getMappedRange());
      const grpMaxRaw = new Uint32Array(grpMaxRead.getMappedRange());

      const groupSums = new Float64Array(safeGroupSlots);
      const groupMins = new Float64Array(safeGroupSlots);
      const groupMaxs = new Float64Array(safeGroupSlots);
      for (let g = 0; g < safeGroupSlots; g++) {
        if (groupCounts[g] > 0) {
          groupSums[g] = grpSumRaw[g];
          groupMins[g] = orderedUintToFloat(grpMinRaw[g]);
          groupMaxs[g] = orderedUintToFloat(grpMaxRaw[g]);
        }
      }

      const scatterEmittedTotal = new Uint32Array(scatterCntRead.getMappedRange())[0] ?? 0;
      const storedCount = Math.min(scatterEmittedTotal, MAX_SCATTER_EMIT);
      const scatterView = new DataView(scatterReadBuf.getMappedRange());
      const scatterCandidates: GpuBatchOutput['scatterCandidates'] = new Array(storedCount);
      for (let s = 0; s < storedCount; s++) {
        const base = s * 16;
        scatterCandidates[s] = {
          hash: scatterView.getUint32(base, true),
          groupId: scatterView.getUint32(base + 4, true),
          xOffset: scatterView.getFloat32(base + 8, true),
          yOffset: scatterView.getFloat32(base + 12, true),
        };
      }

      wgReadBuf.unmap();
      boundsReadBuf.unmap();
      histReadBuf.unmap();
      grpCountRead.unmap();
      grpSumRead.unmap();
      grpMinRead.unmap();
      grpMaxRead.unmap();
      scatterCntRead.unmap();
      scatterReadBuf.unmap();

      return {
        count: accCount,
        nullCount: accNull,
        min: accMin,
        max: accMax,
        mean: accMean,
        m2: accM2,
        sum: accSum,
        histMin,
        histMax,
        histBins,
        groupCounts,
        groupSums,
        groupMins,
        groupMaxs,
        scatterCandidates,
        scatterEmittedTotal,
      };
    } finally {
      paramsBuf.destroy();
      yBuf.destroy();
      xBuf.destroy();
      metaBuf.destroy();
      wgOutBuf.destroy();
      boundsBuf.destroy();
      histBuf.destroy();
      grpCountBuf.destroy();
      grpSumBuf.destroy();
      grpMinBuf.destroy();
      grpMaxBuf.destroy();
      scatterCounterBuf.destroy();
      scatterOutBuf.destroy();
      wgReadBuf.destroy();
      boundsReadBuf.destroy();
      histReadBuf.destroy();
      grpCountRead.destroy();
      grpSumRead.destroy();
      grpMinRead.destroy();
      grpMaxRead.destroy();
      scatterCntRead.destroy();
      scatterReadBuf.destroy();
    }
  }
}

let cachedContextPromise: Promise<WebGPUTransformContext | null> | null = null;
let lastAvailability: WebGPUAvailability = { available: false, reason: 'Not yet probed' };

export function getLastWebGPUStatus(): WebGPUAvailability {
  return lastAvailability;
}

export async function getWebGPUTransformContext(): Promise<WebGPUTransformContext | null> {
  if (cachedContextPromise) return cachedContextPromise;

  cachedContextPromise = (async () => {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { gpu?: MinimalNavigatorGPU }) : null;
    if (!nav?.gpu) {
      lastAvailability = { available: false, reason: 'navigator.gpu unavailable in this browser/context' };
      return null;
    }

    try {
      const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) {
        lastAvailability = { available: false, reason: 'No WebGPU hardware adapter found' };
        return null;
      }

      const device = await adapter.requestDevice();
      const adapterLabel =
        adapter.info?.description ||
        adapter.info?.architecture ||
        adapter.info?.vendor ||
        'WebGPU adapter';

      const mod1 = device.createShaderModule({ code: WGSL_PASS1_REDUCE });
      const mod2 = device.createShaderModule({ code: WGSL_PASS2_ACCUMULATE });

      const pass1Pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: mod1, entryPoint: 'reduce_summary' },
      });
      const pass2Pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: mod2, entryPoint: 'accumulate_hist_groups_scatter' },
      });

      device.lost.then(() => {
        cachedContextPromise = null;
        lastAvailability = { available: false, reason: 'WebGPU device lost' };
      });

      lastAvailability = { available: true, adapterLabel };
      return new WebGPUTransformContext(device, adapterLabel, pass1Pipeline, pass2Pipeline);
    } catch (err) {
      lastAvailability = {
        available: false,
        reason: err instanceof Error ? err.message : 'WebGPU initialization failed',
      };
      return null;
    }
  })();

  return cachedContextPromise;
}

export async function probeWebGPUAvailability(): Promise<WebGPUAvailability> {
  await getWebGPUTransformContext();
  return lastAvailability;
}
