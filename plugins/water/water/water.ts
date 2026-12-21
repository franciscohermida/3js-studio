// The water, on the processor. It was a numpy program first ("the original" in these files): its `Water`, `Breath` and `Surface`, line for line, in double precision where the original
// is (single where it keeps float32 arrays). The reference: checked against the original, and what the
// GPU's cook (gpu.ts) is checked against. The fields it makes are the GPU's too, laid out alike, and `sample` reads them as the
// GPU's sampler does.
//
// Linear capillary-gravity waves from a list of steps, exact at any time: each wavenumber k swings at its own rate,
// ω² = (g k + σ/ρ k³) tanh(k h), friction taking the short ones first (Lamb, Hydrodynamics; Lighthill, Waves in Fluids;
// Tessendorf, Simulating Ocean Water, 2001, and Interactive Water Surfaces, 2004).
import { inverse2Real, inverseReal2 } from "./fft.ts";
import { type BreathParams, FPS, type Step, type WaterParams } from "./params.ts";
import { Generator } from "./random.ts";

export const G = 9.81;
export const SIGMA_RHO = 0.0728 / 1000;
export const NU = 1e-6;

const f32 = Math.fround;
/** numpy's radians: times π/180. */
const RAD = Math.PI / 180;

// ---- The pad's pressure, transformed: 2 J1(ka)/(ka), tabulated as the original does ------------------------------------

let table: Float32Array | null = null;
/** The original's `_tab`: 2 J1(q)/q at q = 0, 0.01 … 400, J1 by its integral over 512 angles, kept as float32. */
export function discTable(): Float32Array {
  if (table) return table;
  const n = 40001;
  const th = new Float64Array(512);
  for (let k = 0; k < 512; k++) th[k] = ((k + 0.5) * Math.PI) / 512;
  const sinTh = th.map(Math.sin);
  table = new Float32Array(n);
  table[0] = 1;
  for (let i = 1; i < n; i++) {
    const q = i === n - 1 ? 400 : i * 0.01;
    let s = 0;
    for (let k = 0; k < 512; k++) s += Math.cos(th[k]! - q * sinTh[k]!);
    table[i] = (2 * (s / 512)) / q;
  }
  return table;
}

/** The original's `disc`: the table read at ka, linearly. */
export function disc(tab: Float32Array, ka: number): number {
  const i = Math.min(f32(ka * 100), 39999);
  const j = Math.trunc(i);
  return f32(tab[j]! + f32(f32(tab[j + 1]! - tab[j]!) * f32(i - j)));
}

export function omega(k: number, depth: number): number {
  return Math.sqrt((G * k + SIGMA_RHO * k ** 3) * Math.tanh(Math.min(k * depth, 50)));
}

const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

/** numpy's fftfreq(n, d) times 2π. */
function freqs(n: number, d: number, half = false): Float64Array {
  const m = half ? Math.floor(n / 2) + 1 : n;
  const out = new Float64Array(m);
  for (let i = 0; i < m; i++) out[i] = (2 * Math.PI * (half || i < Math.ceil(n / 2) ? i : i - n)) / (n * d);
  return out;
}

/** A push on the water: when, where, the pad's half width and half length, which way its long axis points, how hard. */
export type Tap = [t0: number, x: number, y: number, w: number, l: number, fx: number, fy: number, g: number];

/**
 * The original's `Water._taps`: every push of every step, its pads varied by the step's own numbers (seeded 1000 + its index, or
 * 1000 + its `seed`). `of`, when given, gets each tap's step index.
 */
export function tapsOf(steps: Step[], p: WaterParams, of?: number[]): Tap[] {
  const out: Tap[] = [];
  steps.forEach((s, i) => {
    const rng = new Generator(1000 + (s.seed ?? i));
    const first = out.length;
    const left = s.foot === "left";
    const h = (s.heading + (left ? 1 : -1) * p.toe_out) * RAD;
    const fx = Math.cos(h);
    const fy = Math.sin(h);
    const sx = -fy * (left ? 1 : -1);
    const sy = fx * (left ? 1 : -1);
    const lens = s.lens === undefined ? p.far_steps.lens : s.lens;
    const k = lens ? Math.max(1, Math.hypot(s.x - lens[0], s.y - lens[1]) / p.far_steps.from) : 1;
    const big = k ** p.far_steps.size;
    const hard = big ** 1.5 * k ** p.far_steps.strength;
    for (const b of Object.values(p.foot)) {
      const j = [0, 1, 2, 3].map(() => 1 + p.variation * rng.uniform(-1, 1));
      const a = b.ahead * p.foot_size * big * j[0]!;
      const o = b.out * p.foot_size * big;
      const w = (b.width / 2) * p.foot_size * big * j[1]!;
      const l = (b.length / 2) * p.foot_size * big * j[2]!;
      const at = [s.x + a * fx + o * sx, s.y + a * fy + o * sy] as const;
      const g = s.strength * hard * b.weight * j[3]!;
      out.push([s.t + b.delay, at[0], at[1], w, l, fx, fy, g]);
      if (b.lift) out.push([s.t + b.delay + p.lift_after, at[0], at[1], w, l, fx, fy, -g * b.lift]);
    }
    if (of) for (let k = first; k < out.length; k++) of[k] = i;
  });
  return out;
}

/** The fine grid's size and wavenumbers. */
export function gridOf(p: WaterParams) {
  const d = p.cell;
  const [x0, x1, y0, y1] = p.domain;
  const nx = Math.round((x1 - x0) / d);
  const ny = Math.round((y1 - y0) / d);
  return { d, x0, y0, nx, ny, kx: freqs(nx, d, true).map(f32), ky: freqs(ny, d).map(f32) };
}

/** A random field of waves on a square tile, its amplitudes and wavenumbers (the idle water, or one of the breath's tiles). */
export interface Tile {
  n: number;
  L: number;
  re: Float64Array;
  im: Float64Array;
  kx: Float64Array;
  ky: Float64Array;
  w: Float64Array;
}

/** The original's `_ambient_init`: faint long waves, random in phase, stationary in time, periodic over a wide tile. */
export function ambientTile(p: WaterParams): Tile {
  const a = p.ambient;
  const n = a.cells ?? 512;
  const L = a.tile;
  const k = freqs(n, L / n);
  const rng = new Generator(a.seed);
  const phase = rng.doubles(n * n);
  const ray = rng.rayleighs(n * n);
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  const kx = new Float64Array(n * n);
  const ky = new Float64Array(n * n);
  const w = new Float64Array(n * n);
  let v = 0;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      const KX = k[c]!;
      const KY = k[r]!;
      const K = i === 0 ? 1 : Math.hypot(KX, KY);
      const lam = (2 * Math.PI) / K;
      let psd = Math.exp(-0.5 * (Math.log(lam / a.wavelength) / Math.log(a.spread)) ** 2) / K ** 2;
      if (i === 0 || lam > L / 2) psd = 0;
      const th = Math.atan2(KY, KX) - a.wind * RAD;
      psd *= 0.35 + Math.cos(th / 2) ** 2;
      const m = (Math.sqrt(psd) / K) * ray[i]!;
      const ph = 2 * Math.PI * phase[i]!;
      re[i] = m * Math.cos(ph);
      im[i] = m * Math.sin(ph);
      kx[i] = KX;
      ky[i] = KY;
      w[i] = omega(K, p.depth);
      v += K ** 2 * (re[i]! ** 2 + im[i]! ** 2);
    }
  const scale = a.slope / Math.sqrt(v / 2);
  for (let i = 0; i < n * n; i++) {
    re[i]! *= scale;
    im[i]! *= scale;
  }
  return { n, L, re, im, kx, ky, w };
}

/** The breath's two tiles and its patches. */
export interface BreathTiles {
  tiles: (Tile & { turn: number })[];
  /** The patches: a slow random field on an m × m tile of side mL, carried along the wind and changing as it goes. */
  mask: { m: number; L: number; re: Float64Array; im: Float64Array; along: Float64Array; drift: Float64Array };
}

export function breathTiles(b: BreathParams, p: WaterParams): BreathTiles {
  const n = b.cells;
  const rng = new Generator(b.seed);
  const lo = Math.log(b.wavelengths[0]);
  const hi = Math.log(b.wavelengths[1]);
  const edge = (q: number) => 1 / (1 + Math.exp(-q / 0.12));
  const tiles: BreathTiles["tiles"] = [];
  for (const [L, turn] of [
    [b.tiles[0], 0],
    [b.tiles[1], b.turn],
  ] as const) {
    const k = freqs(n, L / n);
    const phase = rng.doubles(n * n);
    const ray = rng.rayleighs(n * n);
    const re = new Float64Array(n * n);
    const im = new Float64Array(n * n);
    const kx = new Float64Array(n * n);
    const ky = new Float64Array(n * n);
    const w = new Float64Array(n * n);
    let v = 0;
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        const i = r * n + c;
        const KX = k[c]!;
        const KY = k[r]!;
        const K = i === 0 ? 1 : Math.hypot(KX, KY);
        const lam = Math.log((2 * Math.PI) / K);
        let psd = (edge(lam - lo) * edge(hi - lam) * Math.exp(-b.tilt * (lam - lo))) / K ** 2;
        const th = Math.atan2(KY, KX) - (b.wind - turn) * RAD;
        psd *= Math.min(Math.max(Math.cos(th), 0), 1) ** (2 * b.along) + 0.02;
        if (i === 0) psd = 0;
        const m = (Math.sqrt(psd) / K) * ray[i]!;
        const ph = 2 * Math.PI * phase[i]!;
        re[i] = m * Math.cos(ph);
        im[i] = m * Math.sin(ph);
        kx[i] = KX;
        ky[i] = KY;
        w[i] = omega(K, p.depth);
        v += K ** 2 * (re[i]! ** 2 + im[i]! ** 2);
      }
    const scale = b.slope / Math.sqrt(2) / Math.sqrt(v / 2);
    for (let i = 0; i < n * n; i++) {
      const s = sinc((w[i]! * p.shutter) / FPS / 2 / Math.PI);
      re[i]! *= scale * s;
      im[i]! *= scale * s;
    }
    tiles.push({ n, L, re, im, kx, ky, w, turn: turn * RAD });
  }
  const m = 96;
  const L = b.patch * 12;
  const k = freqs(m, L / m);
  const phase = rng.doubles(m * m);
  const ray = rng.rayleighs(m * m);
  const drift = rng.normals(m * m, 0, (2 * Math.PI) / b.change);
  const re = new Float64Array(m * m);
  const im = new Float64Array(m * m);
  const along = new Float64Array(m * m);
  const a = b.wind * RAD;
  let v = 0;
  for (let r = 0; r < m; r++)
    for (let c = 0; c < m; c++) {
      const i = r * m + c;
      const q = Math.hypot(k[c]! * b.patch, k[r]! * b.patch * 0.6) / (2 * Math.PI);
      const g = Math.exp(-0.5 * ((q - 0.8) / 0.45) ** 2) * (q > 0 ? 1 : 0) * ray[i]!;
      const ph = 2 * Math.PI * phase[i]!;
      re[i] = g * Math.cos(ph);
      im[i] = g * Math.sin(ph);
      v += re[i]! ** 2 + im[i]! ** 2;
      along[i] = k[c]! * Math.cos(a) + k[r]! * Math.sin(a);
    }
  const s = Math.sqrt(v / 2);
  for (let i = 0; i < m * m; i++) {
    re[i]! /= s;
    im[i]! /= s;
  }
  return { tiles, mask: { m, L, re, im, along, drift } };
}

/** A tile's height and slopes at time t (the original's `ambient`, `Breath.at`): three fields, rows by y. */
export function tileAt(tile: Tile, t: number): [Float32Array, Float32Array, Float32Array] {
  const { n, re, im, kx, ky, w } = tile;
  const N = n * n;
  const hr = new Float64Array(N);
  const hi = new Float64Array(N);
  const xr = new Float64Array(N);
  const xi = new Float64Array(N);
  const yr = new Float64Array(N);
  const yi = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const c = Math.cos(w[i]! * t);
    const s = -Math.sin(w[i]! * t);
    const a = re[i]! * c - im[i]! * s;
    const b = re[i]! * s + im[i]! * c;
    hr[i] = a;
    hi[i] = b;
    // i k H
    xr[i] = -kx[i]! * b;
    xi[i] = kx[i]! * a;
    yr[i] = -ky[i]! * b;
    yi[i] = ky[i]! * a;
  }
  return [inverse2Real(hr, hi, n, n), inverse2Real(xr, xi, n, n), inverse2Real(yr, yi, n, n)];
}

/** The patches' field at time t (the original's `Breath.at`'s mask). */
export function maskAt(mask: BreathTiles["mask"], b: BreathParams, t: number): Float32Array {
  const { m, re, im, along, drift } = mask;
  const N = m * m;
  const fr = new Float64Array(N);
  const fi = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const ph = -(along[i]! * b.drift + drift[i]!) * t;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    fr[i] = re[i]! * c - im[i]! * s;
    fi[i] = re[i]! * s + im[i]! * c;
  }
  return inverse2Real(fr, fi, m, m);
}

/** The breath's level at time t: the air comes up as the door opens (`rise`, linear between, held at the ends). */
export function riseAt(b: BreathParams, t: number): number {
  const rise = b.rise;
  if (!rise?.length) return 1;
  if (t <= rise[0]![0]) return rise[0]![1];
  for (let k = 1; k < rise.length; k++) {
    const [t1, v1] = rise[k]!;
    const [t0, v0] = rise[k - 1]!;
    if (t <= t1) return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return rise.at(-1)![1];
}

/**
 * The door's angle by frame, as the original reads it for the draught: numpy's interp of the rows' |angle| at frames 0 to 300 (degrees;
 * only its changes matter).
 */
export function doorTable(rows: { frame: number; door: number }[]): Float64Array {
  const xs = rows.map((r) => r.frame);
  const ys = rows.map((r) => Math.abs(r.door));
  const out = new Float64Array(301);
  for (let f = 0; f <= 300; f++) {
    if (f <= xs[0]!) out[f] = ys[0]!;
    else if (f >= xs.at(-1)!) out[f] = ys.at(-1)!;
    else {
      let k = 1;
      while (xs[k]! < f) k++;
      // numpy's interp: the right-hand row where it lands on one.
      out[f] = xs[k] === f ? ys[k]! : ys[k - 1]! + ((f - xs[k - 1]!) * (ys[k]! - ys[k - 1]!)) / (xs[k]! - xs[k - 1]!);
    }
  }
  return out;
}

/** The draught at a frame: a factor on the breath's level, 1 + gain × Σ amp exp(−((r − reach) / width)²), r from its centre. */
export interface DraughtAt {
  centre: [number, number];
  /** The original's float32(gain × 0.45 × e²(3 − 2e)): how much it still counts as it settles. */
  gain: number;
  /** amp, reach, width for each push of the door still felt (float32, as the original works them). */
  puffs: Float32Array;
}

/**
 * The original's `Breath.draught` worked out for time t: the opening door pushes air before it, each pair of frames' turn a soft swell
 * passing outward at `pace`, lasting `lasts` s, gone by `calm`. Null while it does nothing (gain 0, no door, or outside its frames).
 */
export function draughtAt(b: BreathParams, door: ArrayLike<number> | null, t: number): DraughtAt | null {
  const d = b.draught;
  const f = t * FPS;
  if (!d || !d.gain || !door || !(d.from < f && f < d.calm)) return null;
  const puffs: number[] = [];
  for (let k = Math.trunc(d.from); k <= Math.trunc(f); k += 2) {
    const speed = Math.abs((door[Math.min(k + 2, 300)] ?? 0) - (door[k] ?? 0)) / 2;
    const age = (f - k) / FPS;
    if (speed > 1e-4) puffs.push(f32(speed * Math.exp(-age / d.lasts)), f32(d.pace * age), f32(0.18 + 0.25 * age));
  }
  const e = Math.min(Math.max((d.calm - f) / d.settles, 0), 1);
  return { centre: d.centre, gain: f32(d.gain * 0.45 * e * e * (3 - 2 * e)), puffs: Float32Array.from(puffs) };
}

/** The draught's factor at a place (world x, y, before the bend), in single precision as the original works it. */
export function draughtFactor(a: DraughtAt, x: number, y: number): number {
  const r = f32(Math.hypot(x - a.centre[0], y - a.centre[1]));
  let g = 0;
  for (let k = 0; k < a.puffs.length; k += 3) {
    const q = f32(f32(r - a.puffs[k + 1]!) / a.puffs[k + 2]!);
    g = f32(g + f32(a.puffs[k]! * f32(Math.exp(-f32(q * q)))));
  }
  return f32(1 + f32(a.gain * g));
}

/** Everything a frame's surface is sampled from. */
export interface Fields {
  t: number;
  /** The steps' waves on the fine grid: height, dh/dx, dh/dy; null while no step is pressing. */
  fine: [Float32Array, Float32Array, Float32Array] | null;
  ambient: [Float32Array, Float32Array, Float32Array];
  breath: { tiles: [Float32Array, Float32Array, Float32Array][]; mask: Float32Array; level: number; draught: DraughtAt | null } | null;
}

/** The original's Water: the steps' pushes, the fine grid, the idle water and the breath, for a frame at a time. */
export class Water {
  readonly grid: ReturnType<typeof gridOf>;
  taps: Tap[];
  /** Each tap's step, by its index in `steps`. */
  tapStep: number[] = [];
  readonly ambient: Tile;
  readonly breath: BreathTiles | null;
  readonly #tab = discTable();
  /** blur / d², per bin of the half spectrum. */
  readonly #blur: Float32Array;
  readonly #K: Float32Array;
  readonly #W: Float32Array;

  steps: Step[];
  readonly p: WaterParams;
  /** The door's angle by frame for the draught (`doorTable`): none, no draught. */
  door: ArrayLike<number> | null = null;

  /** `tiles`: the idle water's and the breath's random tiles when already made for these settings (they take most of a second). */
  constructor(steps: Step[], p: WaterParams, tiles?: { ambient: Tile; breath: BreathTiles | null }) {
    this.steps = steps;
    this.p = p;
    this.grid = gridOf(p);
    const { nx, ny, kx, ky } = this.grid;
    const half = nx / 2 + 1;
    this.#K = new Float32Array(ny * half);
    this.#W = new Float32Array(ny * half);
    this.#blur = new Float32Array(ny * half);
    const shutter = p.shutter / FPS;
    for (let r = 0; r < ny; r++)
      for (let c = 0; c < half; c++) {
        const i = r * half + c;
        const K = i === 0 ? f32(1e-6) : f32(Math.sqrt(f32(f32(kx[c]! ** 2) + f32(ky[r]! ** 2))));
        const W = f32(omega(K, p.depth));
        this.#K[i] = K;
        this.#W[i] = W;
        const blur = f32(sinc((W * shutter) / 2 / Math.PI)) * f32(Math.exp(-0.5 * (K * p.edge) ** 2 - 0.5 * (W * p.press) ** 2));
        this.#blur[i] = f32(blur);
      }
    this.taps = tapsOf(steps, p, this.tapStep);
    this.ambient = tiles?.ambient ?? ambientTile(p);
    this.breath = tiles ? tiles.breath : p.breath?.slope ? breathTiles(p.breath, p) : null;
  }

  /** Other steps on the same water. */
  setSteps(steps: Step[]): void {
    this.steps = steps;
    this.tapStep = [];
    this.taps = tapsOf(steps, this.p, this.tapStep);
  }

  /** The taps pressing at time t (the original skips the rest). */
  live(t: number): Tap[] {
    return this.taps.filter(([t0]) => t - t0 > 0 && t - t0 <= this.p.forget);
  }

  /** The original's `Water.spectrum` times blur / d²: the half spectrum of the steps' waves at t, or null. */
  spectrum(t: number): { re: Float64Array; im: Float64Array } | null {
    const live = this.live(t);
    if (!live.length) return null;
    const { nx, ny, kx, ky, x0, y0, d } = this.grid;
    const p = this.p;
    const half = nx / 2 + 1;
    const re = new Float64Array(ny * half);
    const im = new Float64Array(ny * half);
    for (const [t0, x, y, w, l, fx, fy, g] of live) {
      const tau = t - t0;
      const gain = f32(g * p.strength);
      const pxr = new Float64Array(half);
      const pxi = new Float64Array(half);
      for (let c = 0; c < half; c++) {
        pxr[c] = Math.cos(kx[c]! * (x - x0));
        pxi[c] = -Math.sin(kx[c]! * (x - x0));
      }
      for (let r = 0; r < ny; r++) {
        const pyr = Math.cos(ky[r]! * (y - y0));
        const pyi = -Math.sin(ky[r]! * (y - y0));
        for (let c = 0; c < half; c++) {
          const i = r * half + c;
          const along = kx[c]! * fx + ky[r]! * fy;
          const across = -kx[c]! * fy + ky[r]! * fx;
          const q = Math.sqrt((along * l) ** 2 + (across * w) ** 2);
          const K = this.#K[i]!;
          const W = this.#W[i]!;
          const S = disc(this.#tab, q) * Math.exp(-0.5 * (p.soft * q) ** 2) * (K / W) * Math.sin(W * tau) * Math.exp(-2 * NU * p.damping * K ** 2 * tau - p.fade * tau) * gain;
          re[i]! += S * (pxr[c]! * pyr - pxi[c]! * pyi);
          im[i]! += S * (pxr[c]! * pyi + pxi[c]! * pyr);
        }
      }
    }
    const k = 1 / d ** 2;
    for (let i = 0; i < re.length; i++) {
      const b = this.#blur[i]! * k;
      re[i]! *= b;
      im[i]! *= b;
    }
    return { re, im };
  }

  /** The original's `Water.at`: the fields of the surface at t, seconds. */
  at(t: number): Fields {
    const S = this.spectrum(t);
    let fine: Fields["fine"] = null;
    if (S) {
      const { nx, ny, kx, ky } = this.grid;
      const half = nx / 2 + 1;
      const xr = new Float64Array(S.re.length);
      const xi = new Float64Array(S.re.length);
      const yr = new Float64Array(S.re.length);
      const yi = new Float64Array(S.re.length);
      for (let r = 0; r < ny; r++)
        for (let c = 0; c < half; c++) {
          const i = r * half + c;
          xr[i] = -kx[c]! * S.im[i]!;
          xi[i] = kx[c]! * S.re[i]!;
          yr[i] = -ky[r]! * S.im[i]!;
          yi[i] = ky[r]! * S.re[i]!;
        }
      fine = [inverseReal2(S.re, S.im, ny, nx), inverseReal2(xr, xi, ny, nx), inverseReal2(yr, yi, ny, nx)];
    }
    const b = this.p.breath;
    return {
      t,
      fine,
      ambient: tileAt(this.ambient, t),
      breath: this.breath && b ? { tiles: this.breath.tiles.map((tile) => tileAt(tile, t)), mask: maskAt(this.breath.mask, b, t), level: riseAt(b, t), draught: draughtAt(b, this.door, t) } : null,
    };
  }
}

// ---- Sampling the fields --------------------------------------------------------------------------------------------

const cubic = (f: number): [number, number, number, number] => {
  const f2 = f * f;
  const f3 = f2 * f;
  return [-0.5 * f + f2 - 0.5 * f3, 1 - 2.5 * f2 + 1.5 * f3, 0.5 * f + 2 * f2 - 1.5 * f3, -0.5 * f2 + 0.5 * f3];
};
const wrap = (a: number, n: number) => ((a % n) + n) % n;

/** The original's `_sample`: Catmull-Rom, wrapped, of up to three fields of `rows` × `cols` at (u, v) in cells. */
export function sampleFields(fields: Float32Array[], cols: number, rows: number, u: number, v: number, out: number[]): void {
  const i = Math.floor(u);
  const j = Math.floor(v);
  const wx = cubic(f32(u - i));
  const wy = cubic(f32(v - j));
  for (let k = 0; k < fields.length; k++) out[k] = 0;
  for (let b = 0; b < 4; b++) {
    const row = wrap(j + b - 1, rows) * cols;
    for (let a = 0; a < 4; a++) {
      const w = wx[a]! * wy[b]!;
      const idx = row + wrap(i + a - 1, cols);
      for (let k = 0; k < fields.length; k++) out[k]! += w * fields[k]![idx]!;
    }
  }
}

/** The original's `Breath.curve`: near the door the crests curve round it. The place to read, and what turns the slopes. */
export function curve(b: BreathParams, x: number, y: number): [number, number, number, number, number, number] {
  const [cx, cy] = b.bend_centre;
  const w0 = b.wind * RAD;
  const dx = x - cx;
  const dy = y - cy;
  const r = Math.hypot(dx, dy) + 1e-6;
  const th = Math.atan2(dy, dx) - w0;
  const w = (b.bend ?? 0) * Math.exp(-((r / b.bend_radius) ** 2));
  const t2 = th - 0.5 * w * Math.sin(2 * th);
  const tr = ((w * r) / b.bend_radius ** 2) * Math.sin(2 * th);
  const tt = 1 - w * Math.cos(2 * th);
  const ux = dx / r;
  const uy = dy / r;
  const c = Math.cos(t2);
  const s = Math.sin(t2);
  const C = Math.cos(w0);
  const S = Math.sin(w0);
  const along = r * c;
  const across = r * Math.sin(th);
  const ax = c * ux - s * (tr * r * ux - tt * uy);
  const ay = c * uy - s * (tr * r * uy + tt * ux);
  return [cx + along * C - across * S, cy + along * S + across * C, f32(ax * C + S * S), f32(ay * C - C * S), f32(ax * S - S * C), f32(ay * S + C * C)];
}

/** A sampler of a frame's fields: height and both slopes at any place. */
export class Surface {
  readonly #o = [0, 0, 0];
  readonly water: Water;
  readonly fields: Fields;
  constructor(water: Water, fields: Fields) {
    this.water = water;
    this.fields = fields;
  }

  /** Height, dh/dx, dh/dy at (x, y), metres, into `out`. */
  sample(x: number, y: number, out: number[]): void {
    const w = this.water;
    const p = w.p;
    const f = this.fields;
    const o = this.#o;
    const a = w.ambient.L / w.ambient.n;
    sampleFields(f.ambient, w.ambient.n, w.ambient.n, x / a, y / a, o);
    let h = o[0]!;
    let sx = o[1]!;
    let sy = o[2]!;
    let bh = 0;
    let bx = 0;
    let by = 0;
    let keep = 1;
    if (f.breath && w.breath) [bh, bx, by] = this.#breath(x, y);
    if (f.fine) {
      const g = w.grid;
      const X1 = g.x0 + g.nx * g.d;
      const Y1 = g.y0 + g.ny * g.d;
      const e = Math.min(Math.min(x - g.x0, X1 - x), Math.min(y - g.y0, Y1 - y)) / p.margin;
      if (e > 0) {
        let k = Math.min(Math.max(e, 0), 1);
        k = f32(k * k * (3 - 2 * k));
        sampleFields(f.fine, g.nx, g.ny, (x - g.x0) / g.d, (y - g.y0) / g.d, o);
        const H = o[0]!;
        const SX = o[1]!;
        const SY = o[2]!;
        const ease = k / Math.sqrt(1 + (SX * SX + SY * SY) / f32(p.max_slope) ** 2);
        h += H * ease;
        sx += SX * ease;
        sy += SY * ease;
        if (f.breath && p.breath) keep = 1 / (1 + ((SX * SX + SY * SY + (150 * H) ** 2) * k * k) / f32(p.breath.rings) ** 2);
      }
    }
    out[0] = h + bh * keep;
    out[1] = sx + bx * keep;
    out[2] = sy + by * keep;
  }

  /** The original's `Breath.sample` at one place. */
  #breath(x: number, y: number): [number, number, number] {
    const w = this.water;
    const b = w.p.breath!;
    const B = w.breath!;
    const f = this.fields.breath!;
    const o = this.#o;
    const wx = x;
    const wy = y;
    let J = [1, 0, 0, 1];
    if (b.bend) {
      const c = curve(b, x, y);
      x = c[0];
      y = c[1];
      J = c.slice(2);
    }
    const cell = B.mask.L / B.mask.m;
    sampleFields([f.mask], B.mask.m, B.mask.m, wx / cell, wy / cell, o);
    let q = Math.min(Math.max((o[0]! - b.cover[0]) / (b.cover[1] - b.cover[0]), 0), 1);
    q = (b.calm + (1 - b.calm) * q * q * (3 - 2 * q)) * f32(f.level);
    if (f.draught) q = f32(q * draughtFactor(f.draught, wx, wy));
    let h = 0;
    let sx = 0;
    let sy = 0;
    B.tiles.forEach((tile, k) => {
      const d = tile.L / tile.n;
      const c = Math.cos(tile.turn);
      const s = Math.sin(tile.turn);
      sampleFields(f.tiles[k]!, tile.n, tile.n, (x * c + y * s) / d, (y * c - x * s) / d, o);
      h += o[0]!;
      sx += o[1]! * c - o[2]! * s;
      sy += o[1]! * s + o[2]! * c;
    });
    if (b.bend) {
      const u = J[0]! * sx + J[2]! * sy;
      const v = J[1]! * sx + J[3]! * sy;
      const k = Math.sqrt((sx * sx + sy * sy) / Math.max(u * u + v * v, 1e-12));
      sx = u * k;
      sy = v * k;
    }
    return [h * q, sx * q, sy * q];
  }
}
