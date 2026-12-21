// The motes: made from a Dust object's settings and seed with numpy's random numbers, draw for draw (this was a numpy program first, and
// the same seed still gives its motes), and moved by their laws to any time, exactly, so the same frame always gives the same motes. Millimetres and seconds, in the
// object's space (Max's axes). Plain TypeScript, numbers only: the studio's mesh (studio/cook.ts), the real-time layer
// (packages/realtime dust.ts) both read these.
// By path, not by the package's name: Node can run this file, and the real-time package reads it too.
import { NumpyRandom } from "../../../packages/scene/src/numpyRandom.ts";

import type { DustSettings, DustView } from "./settings.ts";

/**
 * Every mote's numbers, flat (three a mote for a vector, four for its phases, nine for its wandering's frequencies and phases), and
 * the room's eddies: the shape real time's `DustSet.motes` and `air` take.
 */
export interface Motes {
  n: number;
  P0: number[];
  size: number[];
  level: number[];
  fibre: number[];
  flake: number[];
  N: number[];
  axis: number[];
  spin: number[];
  alb: number[];
  tilt: number[];
  ph: number[];
  freq: number[];
  wph: number[];
  long: number[];
  bend: number[];
  fall: number[];
  oval: number[];
  top: number[];
}
export interface Air {
  K: number[];
  A: number[];
  W: number[];
  Q: number[];
  drift: [number, number, number];
  wander: number;
}
export interface DustMade {
  motes: Motes;
  air: Air;
}

type V3 = [number, number, number];
const unit = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The volume it fills, litres. */
export function litres(s: DustSettings, view: DustView | null): number {
  if (s.fill === "box") return (s.box[0] * s.box[1] * s.box[2]) / 1e6;
  if (!view) return 0;
  const m = s.margin;
  return (view.k * view.k * view.aspect * m * m * (s.view_to ** 3 - s.view_from ** 3)) / 3 / 1e6;
}

/**
 * The motes: a Poisson count over the volume, thinned into drifts by fourteen waves, sizes
 * from a lognormal spread, the few large ones by the lens, and each mote's kind, turn, wandering and settling. The view is needed
 * for Fill View and for the ones by the lens; without one, a box has none by the lens.
 */
export function makeMotes(s: DustSettings, view: DustView | null): DustMade {
  const r = new NumpyRandom(s.seed);
  const random = (n: number) => r.doubles(n);
  const P: V3[] = [];
  const count = r.poisson(litres(s, view) * s.per_litre);
  if (s.fill === "view" && view) {
    const { eye, right, up, fwd, k, aspect } = view;
    const m = s.margin;
    const z0 = s.view_from ** 3;
    const z1 = s.view_to ** 3;
    const z = random(count).map((q) => Math.pow(z0 + (z1 - z0) * q, 1 / 3));
    const x = random(count);
    const y = random(count);
    for (let i = 0; i < count; i++) {
      const a = (x[i]! - 0.5) * k * m;
      const b = (y[i]! - 0.5) * k * aspect * m;
      P.push([0, 1, 2].map((c) => eye[c]! + z[i]! * (fwd[c]! + a * right[c]! + b * up[c]!)) as V3);
    }
  } else if (s.fill === "box") {
    const x = random(count);
    const y = random(count);
    const z = random(count);
    for (let i = 0; i < count; i++) P.push([(x[i]! - 0.5) * s.box[0], (y[i]! - 0.5) * s.box[1], (z[i]! - 0.5) * s.box[2]]);
  }
  // Loose drifts with empty air between: fourteen waves, and a mote kept by how thick the air is where it is.
  const waves: { w: V3; a: number }[] = [];
  for (let i = 0; i < 14; i++) {
    const d = unit([r.standardNormal(), r.standardNormal(), r.standardNormal()]);
    const len = (2 * Math.PI) / (s.clump_size * Math.exp(r.normal(0, 0.5)));
    waves.push({ w: [d[0] * len, d[1] * len, d[2] * len], a: r.double() * 7 });
  }
  const keepDraw = random(P.length);
  const kept = P.filter((p, i) => {
    let t = 0;
    for (const { w, a } of waves) t += Math.sin(p[0] * w[0] + p[1] * w[1] + p[2] * w[2] + a);
    return keepDraw[i]! < Math.exp(s.clumps * (t / Math.sqrt(14) - 1.2));
  });
  const size = Array.from(r.normals(kept.length, Math.log(s.size), s.size_spread), (v) => Math.min(Math.exp(v), s.size_most));
  const level = kept.map(() => 0);
  // A few large ones near the lens, hardly seen.
  if (view && s.near > 0) {
    const q = s.near;
    const { eye, right, up, fwd, k, aspect } = view;
    const z = Array.from({ length: q }, () => r.uniform(s.near_from, s.near_to));
    const a = Array.from({ length: q }, () => r.uniform(-0.5, 0.5));
    const b = Array.from({ length: q }, () => r.uniform(-0.5, 0.5));
    for (let i = 0; i < q; i++) kept.push([0, 1, 2].map((c) => eye[c]! + z[i]! * (fwd[c]! + a[i]! * k * right[c]! + b[i]! * k * aspect * up[c]!)) as V3);
    for (let i = 0; i < q; i++) size.push(r.uniform(s.near_size[0], s.near_size[1]));
    for (let i = 0; i < q; i++) level.push(s.near_level * r.uniform(0.4, 1));
  }
  const n = kept.length;
  const kind = random(n);
  const fibre = level.map((l, i) => (kind[i]! < s.fibres && l === 0 ? 1 : 0));
  const flake = level.map((l, i) => (kind[i]! >= s.fibres && kind[i]! < s.fibres + s.flakes && l === 0 ? 1 : 0));
  const units = () => Array.from({ length: n }, () => unit([r.standardNormal(), r.standardNormal(), r.standardNormal()]));
  const N = units();
  const axis = units();
  const spinSize = r.normals(n, 0, 0.6);
  const spinWay = random(n);
  const spin = Array.from(spinSize, (v, i) => s.turn * Math.exp(v) * Math.sign(spinWay[i]! - 0.5));
  const alb = Array.from({ length: n }, () => r.uniform(0.45, 0.95));
  for (let i = 0; i < n; i++) r.uniform(0.78, 1); // drawn and never used: kept, so every draw after it stays the same for a seed
  const tilt = Array.from(random(n), (v) => v * Math.PI);
  const ph = Array.from(random(n * 4), (v) => v * 7);
  const freq = Array.from(r.normals(n * 9, Math.log(1.6), 0.5), Math.exp);
  const wph = Array.from(random(n * 9), (v) => v * 7);
  const long = Array.from(r.normals(n, Math.log(0.9), 0.45), Math.exp);
  const bend = Array.from({ length: n * 2 }, () => r.uniform(-0.5, 0.5));
  const fall = size.map((z) => s.settle * Math.min(Math.max(z / s.size, 0.3), 3));
  // The room's air: seven slow eddies that never pile anything up (each flows across its own wave).
  const Kd: V3[] = Array.from({ length: 7 }, () => unit([r.standardNormal(), r.standardNormal(), r.standardNormal()]));
  const Kl = Array.from(r.normals(7, 0, 0.45), (v) => (2 * Math.PI) / (s.air_size * Math.exp(v)));
  const K = Kd.map((d, e) => d.map((c) => c * Kl[e]!) as V3);
  const Araw: V3[] = Array.from({ length: 7 }, () => [r.standardNormal(), r.standardNormal(), r.standardNormal()]);
  const A = K.map((kk, e) => unit(cross(kk, Araw[e]!)).map((c) => ((c * s.air) / Math.sqrt(7)) * 1.4) as V3);
  const W = Array.from(r.normals(7, 0, 0.5));
  const Q = Array.from(random(7), (v) => v * 7);
  // Its drawing's own: longer than wide, and each with a ceiling of its own, so no two glow alike.
  const r2 = new NumpyRandom(s.seed + 2);
  const isLong = r2.doubles(n).map((v) => (v < s.long ? 1 : 0));
  const ovalLong = Array.from({ length: n }, () => r2.uniform(0.3, 0.6));
  const ovalRound = Array.from({ length: n }, () => r2.uniform(0.62, 0.95));
  const oval = Array.from(isLong, (l, i) => (l ? ovalLong[i]! : ovalRound[i]!));
  const top = Array.from(r2.normals(n, 0, s.uneven), (v) => s.shoulder * Math.exp(v));
  return {
    motes: { n, P0: kept.flat(), size, level, fibre, flake, N: N.flat(), axis: axis.flat(), spin, alb, tilt, ph, freq, wph, long, bend, fall, oval, top },
    air: { K: K.flat(), A: A.flat(), W, Q, drift: [...s.drift], wander: s.wander },
  };
}

/** A clock for a Dust object: the shutter's sub-steps of each frame. */
export const SUB = 3;

/** Where a step falls in seconds: step `i` of the walk (each frame two shutters of SUB steps, the shutter open the first half). */
export const stepTime = (s: DustSettings, i: number): number => (i * (s.pace / s.fps)) / (2 * SUB);

/** The step at a frame's open shutter's middle (sub-step `j`, 0 to SUB−1; the middle is 1). */
export const stepOf = (frame: number, j = 1): number => frame * 2 * SUB + j;

/**
 * Every mote's place at walk step `step`: the room's drift, the eddies, the settling and each mote's own
 * wandering, integrated step by step from the start (so a frame is exact however it is reached). Keeps where it got to, so the
 * next frame goes on from there.
 */
export class Walk {
  readonly made: DustMade;
  readonly s: DustSettings;
  #P: Float64Array;
  #step = 0;
  readonly #amp: number;
  readonly #rest: Float64Array;

  constructor(made: DustMade, s: DustSettings) {
    this.made = made;
    this.s = s;
    this.#P = Float64Array.from(made.motes.P0);
    this.#amp = (s.wander / Math.sqrt(3)) * 1.4;
    const m = made.motes;
    // The wandering's offset at time 0, taken off, so every mote starts at its own place.
    this.#rest = new Float64Array(m.n * 3);
    for (let i = 0; i < m.n; i++)
      for (let c = 0; c < 3; c++) {
        let o = 0;
        for (let k = 0; k < 3; k++) {
          const f = m.freq[i * 9 + k * 3 + c]!;
          o += (this.#amp / f) * Math.sin(m.wph[i * 9 + k * 3 + c]!);
        }
        this.#rest[i * 3 + c] = o;
      }
  }

  /** The motes' places at a step (mm, flat, three a mote). */
  at(step: number): Float64Array {
    if (step < this.#step) {
      this.#P = Float64Array.from(this.made.motes.P0);
      this.#step = 0;
    }
    const m = this.made.motes;
    const air = this.made.air;
    const dt = this.s.pace / this.s.fps / (2 * SUB);
    const P = this.#P;
    while (this.#step < step) {
      const t = this.#step * dt;
      for (let i = 0; i < m.n; i++) {
        const x = P[i * 3]!, y = P[i * 3 + 1]!, z = P[i * 3 + 2]!;
        let vx = air.drift[0], vy = air.drift[1], vz = air.drift[2];
        for (let e = 0; e < 7; e++) {
          const c = Math.cos(x * air.K[e * 3]! + y * air.K[e * 3 + 1]! + z * air.K[e * 3 + 2]! + air.W[e]! * t + air.Q[e]!);
          vx += c * air.A[e * 3]!;
          vy += c * air.A[e * 3 + 1]!;
          vz += c * air.A[e * 3 + 2]!;
        }
        vz -= m.fall[i]!;
        P[i * 3] = x + vx * dt;
        P[i * 3 + 1] = y + vy * dt;
        P[i * 3 + 2] = z + vz * dt;
      }
      this.#step++;
    }
    const t = step * dt;
    const out = new Float64Array(m.n * 3);
    for (let i = 0; i < m.n; i++)
      for (let c = 0; c < 3; c++) {
        let o = 0;
        for (let k = 0; k < 3; k++) {
          const f = m.freq[i * 9 + k * 3 + c]!;
          o += (this.#amp / f) * Math.sin(f * t + m.wph[i * 9 + k * 3 + c]!);
        }
        out[i * 3 + c] = P[i * 3 + c]! + o - this.#rest[i * 3 + c]!;
      }
    return out;
  }
}

/** Each mote's face at time `t` (seconds): its normal turned about its own axis, flat, three a mote. */
export function turned(m: Motes, t: number): Float64Array {
  const out = new Float64Array(m.n * 3);
  for (let i = 0; i < m.n; i++) {
    const a = m.spin[i]! * t + 0.4 * Math.sin(0.9 * t + m.ph[i * 4]!);
    const ca = Math.cos(a), sa = Math.sin(a);
    const N: V3 = [m.N[i * 3]!, m.N[i * 3 + 1]!, m.N[i * 3 + 2]!];
    const x: V3 = [m.axis[i * 3]!, m.axis[i * 3 + 1]!, m.axis[i * 3 + 2]!];
    const xn = cross(x, N);
    const d = x[0] * N[0] + x[1] * N[1] + x[2] * N[2];
    for (let c = 0; c < 3; c++) out[i * 3 + c] = N[c]! * ca + xn[c]! * sa + x[c]! * d * (1 - ca);
  }
  return out;
}
