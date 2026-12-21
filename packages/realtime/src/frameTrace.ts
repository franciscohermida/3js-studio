// Every frame's cost, kept: the GPU time of each named pass (WebGPU timestamp queries, read back a few frames later without waiting),
// the CPU time the frame's own work took, and the time since the frame before. A trace is judged by its worst frame, not its average.

export interface FrameRecord {
  frame: number;
  /** Milliseconds since the frame before, as the page saw it */
  interval: number;
  /** CPU work of the frame (decoding, building, encoding), ms */
  cpu: number;
  /** GPU time of each pass, ms (filled in when the timestamps come back) */
  gpu: Record<string, number>;
  /** All passes' GPU time, ms */
  gpuTotal: number;
  /** The CPU's work by part, ms, when the caller says */
  cpuParts?: Record<string, number>;
}

export class FrameTrace {
  readonly records: FrameRecord[] = [];
  private readonly device: GPUDevice;
  private readonly names: string[];
  private readonly querySet: GPUQuerySet | null;
  private readonly pool: { resolve: GPUBuffer; read: GPUBuffer; busy: boolean }[] = [];
  private last = 0;

  constructor(device: GPUDevice, names: string[]) {
    this.device = device;
    this.names = names;
    this.querySet = device.features.has("timestamp-query") ? device.createQuerySet({ type: "timestamp", count: names.length * 2 * 8 }) : null;
  }

  get timestamps(): boolean {
    return this.querySet !== null;
  }

  /** Starts a frame's record: its passes' timestamp writes, by name (none when the device can't time) */
  begin(frame: number): { writes: Record<string, GPUComputePassTimestampWrites | undefined>; slot: number; record: FrameRecord; t0: number; used: Set<string> } {
    const now = performance.now();
    const record: FrameRecord = { frame, interval: this.last ? now - this.last : 0, cpu: 0, gpu: {}, gpuTotal: 0 };
    this.last = now;
    let slot = this.pool.findIndex((p) => !p.busy);
    if (slot < 0 && this.pool.length < 8) {
      const size = this.names.length * 16;
      this.pool.push({
        resolve: this.device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
        read: this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
        busy: false,
      });
      slot = this.pool.length - 1;
    }
    // a pass that takes its writes is timed; one that doesn't run this frame isn't (its slots would hold an older frame's times)
    const writes: Record<string, GPUComputePassTimestampWrites | undefined> = {};
    const used = new Set<string>();
    if (this.querySet && slot >= 0) {
      this.names.forEach((n, i) => {
        const w = { querySet: this.querySet!, beginningOfPassWriteIndex: (slot * this.names.length + i) * 2, endOfPassWriteIndex: (slot * this.names.length + i) * 2 + 1 };
        Object.defineProperty(writes, n, { enumerable: true, get: () => { used.add(n); return w; } });
      });
    }
    this.records.push(record);
    return { writes, slot, record, t0: now, used };
  }

  /** Ends the frame's record after its command buffer is submitted: resolves its timestamps into the record when they come back */
  end(encoderDone: () => GPUCommandEncoder, frame: { slot: number; record: FrameRecord; t0: number; used: Set<string> }, cpuEnd = performance.now()): void {
    frame.record.cpu = cpuEnd - frame.t0;
    if (!this.querySet || frame.slot < 0) return;
    const p = this.pool[frame.slot];
    if (!p) return;
    p.busy = true;
    const enc = encoderDone();
    const n = this.names.length;
    enc.resolveQuerySet(this.querySet, frame.slot * n * 2, n * 2, p.resolve, 0);
    enc.copyBufferToBuffer(p.resolve, 0, p.read, 0, n * 16);
    this.device.queue.submit([enc.finish()]);
    void p.read.mapAsync(GPUMapMode.READ).then(() => {
      const t = new BigUint64Array(p.read.getMappedRange().slice(0));
      p.read.unmap();
      p.busy = false;
      let total = 0;
      this.names.forEach((name, i) => {
        if (!frame.used.has(name)) return;
        const a = t[i * 2] ?? 0n, b = t[i * 2 + 1] ?? 0n;
        if (a === 0n || b < a) return;
        const ms = Number(b - a) / 1e6;
        frame.record.gpu[name] = ms;
        total += ms;
      });
      frame.record.gpuTotal = total;
    }, () => { p.busy = false; });
  }

  /** Worst, 99th percentile and mean of a measure over the records (skipping the first `skip`) */
  summary(skip = 0): Record<string, { worst: number; worstFrame: number; p99: number; mean: number }> {
    const recs = this.records.slice(skip);
    const out: Record<string, { worst: number; worstFrame: number; p99: number; mean: number }> = {};
    const measure = (name: string, get: (r: FrameRecord) => number | undefined) => {
      const v = recs.map((r) => [get(r), r.frame] as const).filter((x): x is readonly [number, number] => x[0] !== undefined);
      if (!v.length) return;
      const sorted = v.map((x) => x[0]).sort((a, b) => a - b);
      const worst = v.reduce((a, b) => (b[0] > a[0] ? b : a));
      out[name] = { worst: worst[0], worstFrame: worst[1], p99: sorted[Math.floor(0.99 * (sorted.length - 1))] ?? 0, mean: sorted.reduce((a, b) => a + b, 0) / sorted.length };
    };
    measure("interval", (r) => r.interval || undefined);
    measure("cpu", (r) => r.cpu);
    measure("gpuTotal", (r) => r.gpuTotal || undefined);
    for (const n of this.names) measure(n, (r) => r.gpu[n]);
    return out;
  }
}
