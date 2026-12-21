// WebGPU timestamp-query profiler for measuring per-pass GPU cost in milliseconds with zero stalls.
// Supports both custom GPUComputePassEncoder timestamps and three.js render pass timestamps.

/** The passes timed: the water's three cooks (its tiles, its fine and wide grids of steps), the beam's air, the steam, and three's render passes as one. */
export type PassSlot = "waterTiles" | "waterFine" | "waterWide" | "planeLight" | "air" | "steam" | "render";

const SLOTS: readonly PassSlot[] = ["waterTiles", "waterFine", "waterWide", "planeLight", "air", "steam", "render"];
const RING = 4;

interface SlotState {
  startNs: number;
  ms: number;
  emaMs: number;
  /** The frame (beginFrame's count) the slot's pass last ran in. */
  usedAt: number;
}

/**
 * Hardware GPU pass timer backed by WebGPU `timestamp-query` (falls back to CPU wall-clock timings
 * when the adapter doesn't expose `timestamp-query`).
 */
export class GpuPassTimer {
  readonly supported: boolean;
  private readonly device: GPUDevice | null;
  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolveBuf: GPUBuffer | null = null;
  private readonly readBufs: GPUBuffer[] = [];
  private readonly mapped: boolean[] = [];
  private frameRing = 0;
  private readonly cpuStarts = new Map<PassSlot, number>();
  private readonly slots: Record<PassSlot, SlotState>;
  private activeSlotMask = 0;
  private readonly ringMasks: number[] = new Array<number>(RING).fill(0);

  constructor(device: GPUDevice | null) {
    this.device = device;
    this.supported = Boolean(device && device.features.has("timestamp-query"));
    this.slots = Object.fromEntries(SLOTS.map((k) => [k, { startNs: 0, ms: 0, emaMs: 0, usedAt: -1e9 }])) as Record<PassSlot, SlotState>;
    if (this.supported && device) {
      const count = SLOTS.length * 2;
      this.querySet = device.createQuerySet({ type: "timestamp", count });
      const byteSize = count * 8;
      this.resolveBuf = device.createBuffer({
        size: byteSize,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      for (let i = 0; i < RING; i++) {
        this.readBufs.push(
          device.createBuffer({
            size: byteSize,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          }),
        );
        this.mapped.push(false);
      }
    }
  }

  /** Call at the start of each frame before recording passes. */
  beginFrame(): void {
    this.activeSlotMask = 0;
    this.frame++;
  }
  private frame = 0;

  /**
   * Returns a `GPUComputePassTimestampWrites` descriptor for a custom compute pass,
   * or `undefined` if hardware timestamps aren't available.
   */
  computeTimestampWrites(slot: PassSlot): GPUComputePassTimestampWrites | undefined {
    if (!this.supported || !this.querySet) return undefined;
    const idx = SLOTS.indexOf(slot);
    this.activeSlotMask |= 1 << idx;
    this.slots[slot].usedAt = this.frame;
    return {
      querySet: this.querySet,
      beginningOfPassWriteIndex: idx * 2,
      endOfPassWriteIndex: idx * 2 + 1,
    };
  }

  /** Mark CPU start of a pass (used for passes rendered through three.js or fallback when no GPU timestamps). */
  beginCpuPass(slot: PassSlot): void {
    this.cpuStarts.set(slot, performance.now());
  }

  /** Mark CPU end of a pass; updates slot directly if GPU timestamp wasn't recorded for this slot. */
  endCpuPass(slot: PassSlot): void {
    const start = this.cpuStarts.get(slot);
    if (start === undefined) return;
    const idx = SLOTS.indexOf(slot);
    if ((this.activeSlotMask & (1 << idx)) !== 0) return;
    const dt = performance.now() - start;
    this.recordSample(slot, dt);
  }

  /** Records a GPU timestamp value (ms) from three.js's own `renderer.resolveTimestampsAsync`. */
  recordGpuMs(slot: PassSlot, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > 500) return;
    this.recordSample(slot, ms);
  }

  private recordSample(slot: PassSlot, ms: number): void {
    const s = this.slots[slot];
    s.ms = ms;
    s.emaMs = s.emaMs === 0 ? ms : s.emaMs * 0.88 + ms * 0.12;
  }

  /** Resolves recorded custom compute pass timestamps into the ring readback buffer. */
  endFrame(encoder: GPUCommandEncoder): void {
    if (!this.supported || !this.querySet || !this.resolveBuf || this.activeSlotMask === 0) return;
    const ringIdx = this.frameRing % RING;
    const dst = this.readBufs[ringIdx];
    if (!dst || this.mapped[ringIdx]) return;
    const count = SLOTS.length * 2;
    encoder.resolveQuerySet(this.querySet, 0, count, this.resolveBuf, 0);
    encoder.copyBufferToBuffer(this.resolveBuf, 0, dst, 0, count * 8);
    this.ringMasks[ringIdx] = this.activeSlotMask;
  }

  /** Schedules async non-blocking mapAsync readback after the command buffer is submitted. */
  afterSubmit(): void {
    if (!this.supported || this.activeSlotMask === 0) return;
    const ringIdx = this.frameRing % RING;
    this.frameRing++;
    const dst = this.readBufs[ringIdx];
    const mask = this.ringMasks[ringIdx] ?? 0;
    if (!dst || this.mapped[ringIdx] || mask === 0) return;
    this.mapped[ringIdx] = true;
    dst
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        const vals = new BigUint64Array(dst.getMappedRange());
        for (let i = 0; i < SLOTS.length; i++) {
          if ((mask & (1 << i)) === 0) continue;
          const t0 = vals[i * 2] ?? 0n;
          const t1 = vals[i * 2 + 1] ?? 0n;
          if (t1 >= t0) {
            const ms = Number(t1 - t0) * 1e-6;
            if (ms >= 0 && ms < 500) this.recordSample(SLOTS[i]!, ms);
          }
        }
        dst.unmap();
        this.mapped[ringIdx] = false;
      })
      .catch(() => {
        this.mapped[ringIdx] = false;
      });
  }

  /**
   * Current smoothed milliseconds for a slot; 0 for a pass that hasn't run in the last few frames (its average would otherwise go
   * on counting in a frame's sum: the steam's, all through the walk).
   */
  msOf(slot: PassSlot): number {
    const s = this.slots[slot];
    return this.frame - s.usedAt > 8 ? 0 : s.emaMs;
  }

  /** Current raw latest milliseconds for a slot. */
  rawMsOf(slot: PassSlot): number {
    return this.slots[slot].ms;
  }

  /** Reset EMA smoothing (e.g. after switching preset or toggling effects). */
  reset(): void {
    for (const k of SLOTS) {
      this.slots[k].ms = 0;
      this.slots[k].emaMs = 0;
    }
  }

  dispose(): void {
    this.querySet?.destroy();
    this.resolveBuf?.destroy();
    for (const b of this.readBufs) b.destroy();
  }
}
