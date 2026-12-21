// A moving volume's frames made small for a link (volumeSequence.ts has the plain form they come from and go back to). Each leaf's 8³ codes are
// taken as a cosine transform, as a JPEG takes its blocks: smoke is smooth inside a leaf, so a few low frequencies say nearly all of it, and the
// finest, which only the simulation's noise fills, are rounded away. A leaf that was there the frame before is told as its difference from it (from
// what the reader has, so nothing drifts). The coefficients are laid out frequency by frequency, lowest first, which the browser's own inflate
// then takes well: a steam in 8 mm cells is a fifteenth of its plain form.
//
// One file holds the whole sequence, so a visitor makes one request, and it plays while the rest of it is still coming.
//   the file:  "VSQ3", the header's length (u32), the header (JSON, VolumeStreamHeader), the frames one after another
//   a frame, deflated:  leaves n (u32), how many frequencies are told P (u32), how many large values E (u32);
//     the leaves' places as differences between their indices, in bytes of seven bits;  a bit a leaf: whether it is a difference;
//     P × n bytes, a frequency at a time: the value folded to 0, −1, 1, −2, 2 …, 255 for one of the large ones;  those, E int16
import type { VolumeFrame, VolumeSequenceIndex } from "./volumeSequence.ts";

export interface VolumeStreamHeader {
  index: VolumeSequenceIndex;
  /** A frequency (u, v, w) is told in steps of `step` × (1 + `finer` × (u + v + w)), in codes. */
  step: number;
  finer: number;
}

/** cos(π(2n + 1)k / 16) scaled to keep lengths, written out: the same in every engine. */
const C = [
  0.35355339059327379, 0.35355339059327379, 0.35355339059327379, 0.35355339059327379,
  0.49039264020161522, 0.41573480615127262, 0.27778511650980114, 0.09754516100806417,
  0.46193976625564337, 0.19134171618254492, -0.19134171618254492, -0.46193976625564337,
  0.41573480615127262, -0.09754516100806417, -0.49039264020161522, -0.27778511650980114,
  0.35355339059327379, -0.35355339059327379, -0.35355339059327379, 0.35355339059327379,
  0.27778511650980114, -0.49039264020161522, 0.09754516100806417, 0.41573480615127262,
  0.19134171618254492, -0.46193976625564337, 0.46193976625564337, -0.19134171618254492,
  0.09754516100806417, -0.27778511650980114, 0.41573480615127262, -0.49039264020161522,
];

/** The 512 frequencies, lowest first (u + v + w), and each one's step. */
function frequencies(h: Pick<VolumeStreamHeader, "step" | "finer">): { order: Uint16Array; steps: Float64Array } {
  const sum = (i: number) => (i >> 6) + ((i >> 3) & 7) + (i & 7);
  const order = Uint16Array.from(Array.from({ length: 512 }, (_, i) => i).sort((a, b) => sum(a) - sum(b) || a - b));
  return { order, steps: Float64Array.from({ length: 512 }, (_, i) => h.step * (1 + h.finer * sum(i))) };
}

const [A, B1, B3, B5, B7, D2, D6] = [C[0]!, C[4]!, C[5]!, C[6]!, C[7]!, C[8]!, C[9]!];
/** One line of eight back from its frequencies, in place: `last` is the highest that isn't zero. Written out, as a frame has a million of them. */
function back(a: Float64Array, at: number, by: number, last: number): void {
  const x0 = a[at]! * A;
  const i1 = at + by;
  const i2 = i1 + by;
  const i3 = i2 + by;
  const i4 = i3 + by;
  const i5 = i4 + by;
  const i6 = i5 + by;
  const i7 = i6 + by;
  if (last === 0) {
    a[at] = a[i1] = a[i2] = a[i3] = a[i4] = a[i5] = a[i6] = a[i7] = x0;
    return;
  }
  const x1 = a[i1]!;
  const x2 = a[i2]!;
  const x3 = a[i3]!;
  let e0 = x0 + D2 * x2;
  let e1 = x0 + D6 * x2;
  let e2 = x0 - D6 * x2;
  let e3 = x0 - D2 * x2;
  let o0 = B1 * x1 + B3 * x3;
  let o1 = B3 * x1 - B7 * x3;
  let o2 = B5 * x1 - B1 * x3;
  let o3 = B7 * x1 - B5 * x3;
  if (last > 3) {
    const x4 = a[i4]! * A;
    const x5 = a[i5]!;
    const x6 = a[i6]!;
    const x7 = a[i7]!;
    e0 += x4 + D6 * x6;
    e1 -= x4 + D2 * x6;
    e2 += D2 * x6 - x4;
    e3 += x4 - D6 * x6;
    o0 += B5 * x5 + B7 * x7;
    o1 -= B1 * x5 + B5 * x7;
    o2 += B7 * x5 + B3 * x7;
    o3 += B3 * x5 - B1 * x7;
  }
  a[at] = e0 + o0;
  a[i1] = e1 + o1;
  a[i2] = e2 + o2;
  a[i3] = e3 + o3;
  a[i4] = e3 - o3;
  a[i5] = e2 - o2;
  a[i6] = e1 - o1;
  a[i7] = e0 - o0;
}
const line = new Float64Array(8);
/** One line of eight to its frequencies, in place. */
function forth(a: Float64Array, at: number, by: number): void {
  for (let k = 0; k < 8; k++) {
    let s = 0;
    for (let n = 0; n < 4; n++) s += C[k * 4 + n]! * (k & 1 ? a[at + n * by]! - a[at + (7 - n) * by]! : a[at + n * by]! + a[at + (7 - n) * by]!);
    line[k] = s;
  }
  for (let k = 0; k < 8; k++) a[at + k * by] = line[k]!;
}
/** A leaf back from its frequencies, in place; `top` the highest u + v + w among those told, so what is known to be zero is skipped. */
function leafBack(a: Float64Array, top: number): void {
  const m = Math.min(7, top);
  for (let u = 0; u <= m; u++) for (let v = 0; v <= Math.min(7, top - u); v++) back(a, u * 64 + v * 8, 1, Math.min(7, top - u - v));
  for (let u = 0; u <= m; u++) for (let w = 0; w < 8; w++) back(a, u * 64 + w, 8, Math.min(7, top - u));
  for (let i = 0; i < 64; i++) back(a, i, 64, m);
}
function leafForth(a: Float64Array): void {
  for (let i = 0; i < 64; i++) forth(a, i, 64);
  for (let u = 0; u < 8; u++) for (let w = 0; w < 8; w++) forth(a, u * 64 + w, 8);
  for (let i = 0; i < 64; i++) forth(a, i * 8, 1);
}

/** Where each leaf of `index` is in the frame before, or −1. */
function places(index: Uint32Array, before: VolumeFrame | null): Int32Array {
  const out = new Int32Array(index.length).fill(-1);
  if (!before) return out;
  for (let i = 0, j = 0; i < index.length; i++) {
    while (j < before.count && before.index[j]! < index[i]!) j++;
    if (j < before.count && before.index[j] === index[i]) out[i] = j;
  }
  return out;
}

/** Reads and writes frames, holding its tables. */
export class VolumeDct {
  readonly #order: Uint16Array;
  readonly #steps: Float64Array;
  readonly #a = new Float64Array(512);
  constructor(header: Pick<VolumeStreamHeader, "step" | "finer">) {
    const f = frequencies(header);
    this.#order = f.order;
    this.#steps = f.steps;
  }

  #values = new Int16Array(0);
  /** Zeros for a frame's values, reused from frame to frame. */
  #room(n: number): Int16Array {
    if (this.#values.length < n) this.#values = new Int16Array(Math.ceil(n * 1.2));
    else this.#values.fill(0, 0, n);
    return this.#values;
  }

  /** A frame from its bytes, inflated; `before` the decoded frame before, unless this one stands alone. */
  decode(bytes: Uint8Array, frame: number, before: VolumeFrame | null): VolumeFrame {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const [n, P, E] = [dv.getUint32(0, true), dv.getUint32(4, true), dv.getUint32(8, true)];
    let at = 12;
    const index = new Uint32Array(n);
    for (let i = 0, sum = 0; i < n; i++) {
      let d = 0;
      for (let shift = 0; ; shift += 7) {
        const b = bytes[at++]!;
        d |= (b & 127) << shift;
        if (b < 128) break;
      }
      index[i] = sum += d;
    }
    const bits = at;
    const planes = bits + ((n + 7) >> 3);
    const large = planes + P * n;
    if (large + E * 2 !== bytes.byteLength) throw new Error(`volume frame ${frame}: ${bytes.byteLength} bytes where ${large + E * 2} were told`);
    // Every value put with its leaf, reading the file in its own order: nearly all of it is zeros, passed over four at a time.
    const told = this.#room(n * 512);
    const top = new Int8Array(n).fill(-1);
    const end = planes + P * n;
    for (let j = planes, e = 0; j < end; j++) {
      if (!(j & 3)) while (j + 4 <= end && !(bytes[j]! | bytes[j + 1]! | bytes[j + 2]! | bytes[j + 3]!)) j += 4;
      if (j >= end) break;
      const b = bytes[j]!;
      if (!b) continue;
      const k = ((j - planes) / n) | 0;
      const i = j - planes - k * n;
      const c = this.#order[k]!;
      told[i * 512 + c] = b === 255 ? dv.getInt16(large + 2 * e++, true) : b & 1 ? -((b + 1) >> 1) : b >> 1;
      // Lowest first, so the last one told is the highest.
      top[i] = (c >> 6) + ((c >> 3) & 7) + (c & 7);
    }
    const was = places(index, before);
    const codes = new Uint8Array(n * 512);
    const most = new Uint8Array(n);
    const a = this.#a;
    const steps = this.#steps;
    for (let i = 0; i < n; i++) {
      const o = i * 512;
      const from = (bytes[bits + (i >> 3)]! >> (i & 7)) & 1;
      const p = from ? was[i]! * 512 : -1;
      if (from && p < 0) throw new Error(`volume frame ${frame} needs the frame before it`);
      let m = 0;
      if (top[i]! < 0) {
        if (p >= 0) {
          codes.set(before!.codes.subarray(p, p + 512), o);
          m = before!.most[was[i]!]!;
        }
      } else {
        for (let c = 0; c < 512; c++) a[c] = told[o + c]! * steps[c]!;
        leafBack(a, top[i]!);
        for (let j = 0; j < 512; j++) {
          const v = Math.floor((p >= 0 ? before!.codes[p + j]! : 0) + a[j]! + 0.5);
          const c = v < 0 ? 0 : v > 255 ? 255 : v;
          codes[o + j] = c;
          if (c > m) m = c;
        }
      }
      most[i] = m;
    }
    return { frame, count: n, index, codes, most };
  }

  /** A frame's bytes, not yet deflated; `before` the frame before as `decode` made it. `least` is the share of a step below which a value is let go. */
  encode(frame: VolumeFrame, before: VolumeFrame | null, least = 0.6): Uint8Array {
    const n = frame.count;
    const was = places(frame.index.subarray(0, n), before);
    const values = new Int16Array(n * 512);
    const from = new Uint8Array((n + 7) >> 3);
    const [alone, change] = [new Int16Array(512), new Int16Array(512)];
    const a = this.#a;
    const told = (out: Int16Array, p: number, o: number): number => {
      for (let j = 0; j < 512; j++) a[j] = frame.codes[o + j]! - (p >= 0 ? before!.codes[p + j]! : 0);
      leafForth(a);
      let cost = 0;
      for (let c = 0; c < 512; c++) {
        const x = Math.abs(a[c]!) / this.#steps[c]!;
        const q = x < least ? 0 : Math.max(1, Math.floor(x + 0.5));
        out[c] = a[c]! < 0 ? -q : q;
        if (q) cost += 2 + 2 * Math.log2(q + 1);
      }
      return cost;
    };
    let P = 0;
    for (let i = 0; i < n; i++) {
      const whole = told(alone, -1, i * 512);
      const useBefore = was[i]! >= 0 && told(change, was[i]! * 512, i * 512) <= whole;
      if (useBefore) from[i >> 3]! |= 1 << (i & 7);
      const best = useBefore ? change : alone;
      for (let k = 0; k < 512; k++) {
        const v = best[this.#order[k]!]!;
        values[i * 512 + k] = v;
        if (v && k >= P) P = k + 1;
      }
    }
    const head: number[] = [];
    for (let i = 0, last = 0; i < n; i++) {
      let d = frame.index[i]! - last;
      last = frame.index[i]!;
      while (d > 127) {
        head.push((d & 127) | 128);
        d >>>= 7;
      }
      head.push(d);
    }
    const planes = new Uint8Array(P * n);
    const large: number[] = [];
    for (let k = 0; k < P; k++)
      for (let i = 0; i < n; i++) {
        const v = values[i * 512 + k]!;
        const folded = v < 0 ? -2 * v - 1 : 2 * v;
        planes[k * n + i] = folded < 255 ? folded : 255;
        if (folded >= 255) large.push(v);
      }
    const out = new Uint8Array(12 + head.length + from.length + planes.length + large.length * 2);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, n, true);
    dv.setUint32(4, P, true);
    dv.setUint32(8, large.length, true);
    out.set(head, 12);
    out.set(from, 12 + head.length);
    out.set(planes, 12 + head.length + from.length);
    large.forEach((v, e) => dv.setInt16(out.length - 2 * (large.length - e), v, true));
    return out;
  }
}

const MAGIC = 0x33515356; // "VSQ3"

/** The whole file: its header and its frames' bytes, deflated. */
export function writeVolumeStream(header: VolumeStreamHeader, frames: Uint8Array[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify({ ...header, index: { ...header.index, bytes: frames.map((f) => f.byteLength) } }));
  const out = new Uint8Array(8 + json.byteLength + frames.reduce((s, f) => s + f.byteLength, 0));
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, json.byteLength, true);
  out.set(json, 8);
  let at = 8 + json.byteLength;
  for (const f of frames) {
    out.set(f, at);
    at += f.byteLength;
  }
  return out;
}

/** The header, once enough of the file is here, and where the first frame begins; null while it isn't. */
export function readVolumeStreamHeader(start: Uint8Array): { header: VolumeStreamHeader; at: number } | null {
  if (start.byteLength < 8) return null;
  const dv = new DataView(start.buffer, start.byteOffset, start.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error("not a volume stream (VSQ3)");
  const at = 8 + dv.getUint32(4, true);
  if (start.byteLength < at) return null;
  return { header: JSON.parse(new TextDecoder().decode(start.subarray(8, at))) as VolumeStreamHeader, at };
}
