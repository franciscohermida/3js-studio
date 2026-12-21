// A moving volume as a sequence of frames small enough to stream to a page. Its cells are a density: a simulation's droplets
// spread over their eight nearest cells, extinction in m^-1, in OpenVDB's leaves of
// 8³ cells. Each frame keeps the leaves whose largest value is worth keeping, each cell a few bits of the square root of its value over the
// sequence's top (fine where the steam is thin), as the difference from the same cell the frame before where the leaf was there too (the
// steam moves less than a cell a frame, so the differences are small and deflate well); every `key` frames a frame stands alone, so a
// page can start anywhere. Deflate is what the browser inflates natively. The page builds the shared volume layout from the decoded
// leaves on the GPU (volumeGrid.ts, boa-ray's volume_fill.wgsl).
//
// A frame's file, before deflate (little-endian):
//   "VSQ2", leaves (u32), 1 if it stands alone (u32)
//   the leaves' places, as differences between their indices (x + y lx + z lx ly), the first from 0 (u32 each)
//   each leaf's 512 codes in OpenVDB's order (x * 64 + y * 8 + z): the code, or its difference from the frame before mod 256
// A code c stands for (c / levels)² x top.

import type { VolumeStreamHeader } from "./volumeDct.ts";

export interface VolumeSequenceIndex {
  /** The cell, m */
  cell: number;
  /** The volume's own position of cell (0, 0, 0)'s corner, m (Z up, as Max's) */
  corner: [number, number, number];
  /** Leaves (8 cells) along x, y and z */
  leaves: [number, number, number];
  /** First and last frame, inclusive */
  first: number;
  last: number;
  /** A frame's file, %04d for its number */
  file: string;
  /** Bytes of each frame's file, first to last */
  bytes: number[];
  /** Codes: the largest code, and the value it stands for (m^-1) */
  levels: number;
  top: number;
  /** A frame that stands alone every `key` frames, counted from `first` */
  key: number;
  /** What the frames were made from and how they were pruned and coded, for the record */
  about?: Record<string, unknown>;
}

/** One frame, decoded: leaf indices (ascending), each leaf's 512 codes, and each leaf's largest code */
export interface VolumeFrame {
  frame: number;
  count: number;
  index: Uint32Array;
  codes: Uint8Array;
  most: Uint8Array;
}

export function isKey(index: Pick<VolumeSequenceIndex, "first" | "key">, frame: number): boolean {
  return (frame - index.first) % index.key === 0;
}

/** Codes for a leaf's values */
export function encodeLeaf(values: Float32Array, levels: number, top: number, out: Uint8Array, at = 0): number {
  let most = 0;
  for (let i = 0; i < 512; i++) {
    const c = Math.min(levels, Math.round(Math.sqrt(Math.max(0, values[i]!) / top) * levels));
    out[at + i] = c;
    if (c > most) most = c;
  }
  return most;
}

export function codeValue(code: number, levels: number, top: number): number {
  const q = code / levels;
  return q * q * top;
}

/** A frame's bytes; `previous` is the frame before (its leaves' codes), unless this one stands alone */
export function encodeVolumeFrame(frame: VolumeFrame, previous: VolumeFrame | null): Uint8Array {
  const n = frame.count;
  const out = new Uint8Array(12 + n * 4 + n * 512);
  const dv = new DataView(out.buffer);
  out.set([0x56, 0x53, 0x51, 0x32]);
  dv.setUint32(4, n, true);
  dv.setUint32(8, previous ? 0 : 1, true);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    dv.setUint32(12 + i * 4, frame.index[i]! - prev, true);
    prev = frame.index[i]!;
  }
  const codes = out.subarray(12 + n * 4);
  codes.set(frame.codes.subarray(0, n * 512));
  if (previous) {
    let j = 0;
    for (let i = 0; i < n; i++) {
      const k = frame.index[i]!;
      while (j < previous.count && previous.index[j]! < k) j++;
      if (j < previous.count && previous.index[j] === k) {
        for (let c = 0; c < 512; c++) codes[i * 512 + c] = (frame.codes[i * 512 + c]! - previous.codes[j * 512 + c]!) & 255;
      }
    }
  }
  return out;
}

/** A frame from its bytes; `previous` must be the decoded frame before, unless this one stands alone */
export function decodeVolumeFrame(bytes: Uint8Array, frameNumber: number, previous: VolumeFrame | null): VolumeFrame {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x32515356) throw new Error("not a volume frame (VSQ2)");
  const n = dv.getUint32(4, true);
  const alone = dv.getUint32(8, true) === 1;
  if (!alone && !previous) throw new Error(`volume frame ${frameNumber} needs the frame before it`);
  const index = new Uint32Array(n);
  let at = 0;
  for (let i = 0; i < n; i++) {
    at += dv.getUint32(12 + i * 4, true);
    index[i] = at;
  }
  const codes = bytes.slice(12 + n * 4, 12 + n * 4 + n * 512);
  if (!alone && previous) {
    let j = 0;
    for (let i = 0; i < n; i++) {
      const k = index[i]!;
      while (j < previous.count && previous.index[j]! < k) j++;
      if (j < previous.count && previous.index[j] === k) {
        const o = i * 512, p = j * 512;
        for (let c = 0; c < 512; c++) codes[o + c] = (codes[o + c]! + previous.codes[p + c]!) & 255;
      }
    }
  }
  const most = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let c = i * 512; c < i * 512 + 512; c++) if (codes[c]! > m) m = codes[c]!;
    most[i] = m;
  }
  return { frame: frameNumber, count: n, index, codes, most };
}

export function frameFileName(index: VolumeSequenceIndex, frame: number): string {
  return index.file.replace(/%0?(\d*)d/, (_, n: string) => String(frame).padStart(Number(n || 0), "0"));
}

/** Where a sequence's frames come from: a folder of files, one a frame, or one file with them all (volumeDct.ts), its header already read. */
export type VolumeSource = { kind: "files"; base: string; parallel: number } | { kind: "stream"; url: string; header: VolumeStreamHeader; at: number };

/**
 * Plays a sequence: every frame's file is downloaded once (the whole sequence is what a visitor downloads), and a worker
 * (volumeSequenceWorker.ts) decodes one frame after another, a few ahead of the one shown, off the page's thread, so asking for a frame
 * never waits once playing. Seeking starts the worker again from the key before.
 */
export class VolumeSequencePlayer {
  readonly index: VolumeSequenceIndex;
  private readonly worker: Worker;
  private readonly decoded = new Map<number, VolumeFrame>();
  private readonly waiting = new Map<number, (() => void)[]>();
  private loaded: Promise<void>;
  private progress: ((bytes: number) => void) | undefined;
  private target: number;
  ahead = 6;
  /** Bytes downloaded so far */
  received = 0;
  /** Milliseconds each decode took in the worker (the last 64), for the trace */
  readonly decodeMs: number[] = [];
  /** The last failure, if a frame couldn't be read */
  error: unknown = null;

  constructor(source: VolumeSource, index: VolumeSequenceIndex) {
    this.index = index;
    this.target = index.first;
    this.worker = new Worker(new URL("./volumeSequenceWorker.ts", import.meta.url), { type: "module" });
    let done!: () => void, fail!: (e: unknown) => void;
    this.loaded = new Promise<void>((res, rej) => { done = res; fail = rej; });
    this.worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { type: string; received?: number; frame?: VolumeFrame; ms?: number; message?: string };
      if (m.type === "progress" || m.type === "loaded") {
        this.received = m.received ?? this.received;
        this.progress?.(this.received);
        if (m.type === "loaded") done();
      } else if (m.type === "frame" && m.frame) {
        const f = m.frame.frame;
        if (f >= this.target - 1 && f <= this.target + this.ahead) this.decoded.set(f, m.frame);
        this.decodeMs.push(m.ms ?? 0);
        if (this.decodeMs.length > 64) this.decodeMs.shift();
        for (const r of this.waiting.get(f) ?? []) r();
        this.waiting.delete(f);
      } else if (m.type === "error") {
        this.error = new Error(m.message);
        fail(this.error);
        for (const rs of this.waiting.values()) for (const r of rs) r();
        this.waiting.clear();
      }
    };
    // Whoever waits for the download hears of its failure; one nobody waits for is in `error`.
    this.loaded.catch(() => undefined);
    this.worker.postMessage({ type: "open", source, index, ahead: this.ahead });
  }

  static async open(base: string): Promise<VolumeSequencePlayer> {
    const url = `${base.endsWith("/") ? base : `${base}/`}index.json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return new VolumeSequencePlayer({ kind: "files", base: base.endsWith("/") ? base : `${base}/`, parallel: 6 }, (await res.json()) as VolumeSequenceIndex);
  }

  /** A sequence in one file, played as it comes: `at` is where its first frame begins. */
  static stream(url: string, header: VolumeStreamHeader, at: number): VolumeSequencePlayer {
    return new VolumeSequencePlayer({ kind: "stream", url: new URL(url, location.href).href, header, at }, header.index);
  }

  get totalBytes(): number {
    return this.index.bytes.reduce((a, b) => a + b, 0);
  }

  clamp(frame: number): number {
    return Math.min(this.index.last, Math.max(this.index.first, Math.round(frame)));
  }

  /** Resolves when every frame's file is in */
  downloadAll(onProgress?: (bytes: number) => void): Promise<void> {
    this.progress = onProgress;
    return this.loaded;
  }

  /** The frame if it is decoded already (else null, and the worker goes to it) */
  get(frame: number): VolumeFrame | null {
    const f = this.clamp(frame);
    if (f !== this.target) {
      this.target = f;
      for (const k of this.decoded.keys()) if (k < f - 1 || k > f + this.ahead) this.decoded.delete(k);
      this.worker.postMessage({ type: "target", frame: f });
    }
    return this.decoded.get(f) ?? null;
  }

  /** The frame, waiting until it is decoded */
  async wait(frame: number): Promise<VolumeFrame> {
    const f = this.clamp(frame);
    const v = this.get(f);
    if (v) return v;
    if (f === this.target) this.worker.postMessage({ type: "target", frame: f });
    await new Promise<void>((r) => this.waiting.set(f, [...(this.waiting.get(f) ?? []), r]));
    if (this.error) throw this.error;
    return this.decoded.get(f) ?? this.wait(f);
  }

  close(): void {
    this.worker.terminate();
  }
}
