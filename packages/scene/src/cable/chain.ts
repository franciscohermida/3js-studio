// A cable as a chain of points that weighs, bends and lies on things. Each step it falls a little, straightens by its
// stiffness, is brought back to its length, and is pushed out of what it touches. No point ever moves farther in a step than
// the way to the nearest thing, so the line never crosses a surface, however thin. No three.js, no DOM, and only sums,
// products and square roots, which every machine rounds alike.

import { crosses, nearest, nearRoom, onEdge, onTriangle, type Solids } from "./solids.ts";

type P = readonly number[];
/** One end: where the cable leaves what holds it, and the way it leaves (a unit direction), or null for an end free to turn. */
export interface End {
  at: P;
  out: P | null;
}

/** What a step is made of; lengths in metres. */
export interface Step {
  /** How far a point falls from rest. */
  fall: number;
  /** How much of the last step's movement is kept. */
  keep: number;
  /** The length over which the cable carries its own weight straight (0 for a chain). */
  stiff: number;
  /** The grip of what it lies on. */
  grip: number;
  /** The length the chain is to have. */
  length: number;
  /** How far the seeded sway pushes a point sideways. */
  sway?: number;
}

const CHUNK = 4;
/** What is kept of a triangle near the chain: its corners, its plane, its box. */
const NUMBERS = 19;
/** The most a point goes in one step. */
const FASTEST = 0.012;
const THREE = [1, -2, 1];
/** How much of the pull along the cable, and of the push of what it lies on, is there from the start of the next step, for the stiffness to work against: without it a cable bends as sharply over an edge as a chain does. */
const CARRY = 0.9;

export class Chain {
  /** The points, x y z each. With an end that has a direction, its first point is inside what holds it. */
  x: Float64Array;
  /** The movement kept from the last step. */
  v: Float64Array;
  n: number;
  /** 1 for the points that are held where they are. */
  held: Uint8Array;
  from: End;
  to: End;
  readonly solids: Solids;
  readonly r: number;
  readonly seed: number;
  /** The most any point moved in the last step. */
  moved = Infinity;
  /** Whether it touches itself; asked of every pair, so only where there is slack enough. */
  self = true;

  // What each stretch of four segments is near, as copies of the triangles, with their planes.
  #near = nearRoom();
  #tri: Float64Array[] = [];
  #of: Uint32Array[] = [];
  #count: number[] = [];
  #margin: number[] = [];
  #ref: Float64Array = new Float64Array(0);
  // The contacts of this step: point i (or the stretch from it), how far along, the way out, where, and what.
  #ci = new Int32Array(256);
  #cj = new Int32Array(256);
  #cs = new Float64Array(256);
  #cu = new Float64Array(256);
  #cn = new Float64Array(256 * 4);
  #cd = new Float64Array(256 * 3);
  #contacts = 0;
  #cap: Float64Array;
  #old: Float64Array;
  #pull: Float64Array;
  #bent: Float64Array;
  #band = new Float64Array(0);
  #tension = new Float64Array(0);
  #a: Float64Array;
  #b: Float64Array;
  #l: Float64Array;
  #u: Float64Array;
  #gap: Float64Array;
  /** The surfaces touched in the last step. */
  readonly touched = new Set<number>();

  constructor(solids: Solids, r: number, from: End, to: End, line: readonly P[], size: number, seed = 0, pins: readonly P[] = []) {
    this.solids = solids;
    this.r = r;
    this.from = { ...from };
    this.to = { ...to };
    this.seed = seed;
    // Every corner of the way stays a point, so that no stretch cuts one.
    const points: P[] = [line[0]!];
    const pinned = new Set<number>();
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!, b = line[i]!;
      const length = dist(a, b);
      const pieces = Math.max(1, Math.round(length / size));
      for (let k = 1; k <= pieces; k++) points.push(k === pieces ? b : [0, 1, 2].map((c) => a[c]! + ((b[c]! - a[c]!) * k) / pieces));
      if (pins.includes(b)) pinned.add(points.length - 1);
    }
    while (points.length < 5) {
      const last = points[points.length - 1]!, one = points[points.length - 2]!;
      points.splice(points.length - 1, 0, [0, 1, 2].map((c) => (one[c]! + last[c]!) / 2));
    }
    const lead = from.out ? 1 : 0, tail = to.out ? 1 : 0;
    this.n = points.length + lead + tail;
    this.x = new Float64Array(this.n * 3);
    this.held = new Uint8Array(this.n);
    points.forEach((p, i) => this.x.set(p as number[], (i + lead) * 3));
    for (const i of pinned) this.held[i + lead] = 1;
    this.held[0] = this.held[this.n - 1] = 1;
    if (lead) this.held[1] = 1;
    if (tail) this.held[this.n - 2] = 1;
    this.v = new Float64Array(this.n * 3);
    this.#cap = this.#pull = this.#bent = this.#old = this.#a = this.#b = this.#l = this.#u = this.#gap = new Float64Array(0);
    this.#fit();
    this.#hold(size);
  }

  #fit(): void {
    const { n } = this;
    this.#cap = new Float64Array(n);
    this.#gap = new Float64Array(n);
    this.#old = new Float64Array(n * 3);
    this.#pull = new Float64Array(n * 3);
    this.#bent = new Float64Array(n * 3);
    this.#a = new Float64Array(n);
    this.#b = new Float64Array(n);
    this.#l = new Float64Array(n);
    this.#u = new Float64Array(n * 3);
    this.#ref = new Float64Array(Math.ceil(n / CHUNK + 1) * (CHUNK + 1) * 3);
    this.#tri = [];
    this.#of = [];
    this.#count = [];
    this.#margin = [];
    this.#band = new Float64Array(n * 5);
    this.#tension = new Float64Array(n);
  }

  /** The points outside what holds the ends: the cable itself, from where it leaves one to where it reaches the other. */
  line(): Float64Array {
    return this.x.slice(this.from.out ? 3 : 0, (this.n - (this.to.out ? 1 : 0)) * 3);
  }
  /** How long it is now, between the ends. */
  get length(): number {
    const [a, b] = [this.from.out ? 1 : 0, this.n - (this.to.out ? 2 : 1)];
    let sum = 0;
    for (let i = a; i < b; i++) sum += this.#far(i, i + 1);
    return sum;
  }
  #far(i: number, j: number): number {
    const { x } = this;
    const a = x[j * 3]! - x[i * 3]!, b = x[j * 3 + 1]! - x[i * 3 + 1]!, c = x[j * 3 + 2]! - x[i * 3 + 2]!;
    return Math.sqrt(a * a + b * b + c * c);
  }

  /** Puts the ends where they are to be, with the point inside each holder one stretch behind. */
  #hold(rest: number): void {
    const { x, n, from, to } = this;
    const put = (i: number, p: P, out: P | null, back: number) => {
      for (let c = 0; c < 3; c++) x[i * 3 + c] = p[c]! - (out ? out[c]! * back : 0);
    };
    if (from.out) put(0, from.at, from.out, rest);
    put(from.out ? 1 : 0, from.at, null, 0);
    if (to.out) put(n - 1, to.at, to.out, rest);
    put(n - (to.out ? 2 : 1), to.at, null, 0);
  }

  /** Twice as many points, each stretch cut at its middle. */
  finer(): void {
    const { n, x, v, held } = this;
    const [lead, tail] = [this.from.out ? 1 : 0, this.to.out ? 1 : 0];
    const m = (n - lead - tail - 1) * 2 + 1 + lead + tail;
    const nx = new Float64Array(m * 3), nv = new Float64Array(m * 3), nh = new Uint8Array(m);
    let o = 0;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        nx[o * 3 + c] = x[i * 3 + c]!;
        nv[o * 3 + c] = v[i * 3 + c]!;
      }
      nh[o++] = held[i]!;
      if (i < lead || i >= n - 1 - tail) continue;
      for (let c = 0; c < 3; c++) {
        nx[o * 3 + c] = (x[i * 3 + c]! + x[i * 3 + 3 + c]!) / 2;
        nv[o * 3 + c] = (v[i * 3 + c]! + v[i * 3 + 3 + c]!) / 2;
      }
      o++;
    }
    this.n = m;
    this.x = nx;
    this.v = nv;
    this.held = nh;
    this.#fit();
  }

  still(): void {
    this.v.fill(0);
    this.#pull.fill(0);
    this.#tension.fill(0);
  }
  /** Forgets what it is near, for when something moved. */
  look(): void {
    this.#margin.length = 0;
  }

  /** Finds how hard it is pulled and what presses on it where it lies, so that a line taken up again is at rest from its first step. */
  prime(step: Step, times: number): void {
    const at = this.x.slice();
    for (let i = 0; i < times; i++) {
      this.step({ ...step, keep: 0 });
      this.x.set(at);
    }
    this.v.fill(0);
  }

  step({ fall, keep, stiff, grip, length, sway = 0 }: Step): void {
    const { n, x, v, held } = this;
    const links = n - 1 - (this.from.out ? 1 : 0) - (this.to.out ? 1 : 0);
    const rest = length / links;
    const old = this.#old, pull = this.#pull, tension = this.#tension;
    this.#contact();
    old.set(x);
    // What it would do by itself: go on as it went, fall, sway.
    for (let i = 0; i < n; i++) {
      if (held[i]) continue;
      const o = i * 3;
      for (let c = 0; c < 3; c++) x[o + c] = x[o + c]! + v[o + c]! * keep + pull[o + c]! * CARRY;
      x[o + 1] = x[o + 1]! - fall;
    }
    if (sway) this.#sway(sway);
    this.#hold(rest);
    // Even a chain has links: with no stiffness at all between points a zigzag of them would be as good a line as a smooth one.
    const carries = Math.max(stiff, rest);
    for (let i = 0; i < n - 1; i++) tension[i] = Math.max(0, tension[i]! * CARRY);
    for (let i = 0; i < n * 3; i++) pull[i] = pull[i]! * CARRY;
    if (fall > 0) this.#bend((fall * carries * carries * carries) / (rest * rest * rest * rest), rest);
    const bent = this.#bent;
    for (let k = 0; k < 3; k++) {
      this.#stretch(rest);
      bent.set(x);
      this.#push(grip);
      for (let i = 0; i < n * 3; i++) pull[i] = pull[i]! + x[i]! - bent[i]!;
    }
    // No farther than the way to the nearest thing.
    const cap = this.#cap;
    let most = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      let a = x[o]! - old[o]!, b = x[o + 1]! - old[o + 1]!, c = x[o + 2]! - old[o + 2]!;
      const d = Math.sqrt(a * a + b * b + c * c);
      if (!held[i]) {
        if (d > cap[i]!) {
          const k = cap[i]! / d;
          a *= k;
          b *= k;
          c *= k;
          x[o] = old[o]! + a;
          x[o + 1] = old[o + 1]! + b;
          x[o + 2] = old[o + 2]! + c;
          if (cap[i]! > most) most = cap[i]!;
        } else if (d > most) most = d;
      }
      v[o] = a;
      v[o + 1] = b;
      v[o + 2] = c;
    }
    this.moved = most;
  }

  /** A slow wave sideways along the cable, its shape from the seed. */
  #sway(size: number): void {
    const { n, x, held, seed } = this;
    const links = n - 1;
    const waves = [0, 1, 2].map((k) => ({ a: noise(seed, k * 3) * 2 - 1, at: noise(seed, k * 3 + 1), of: 1 + k + noise(seed, k * 3 + 2) }));
    for (let i = 1; i < links; i++) {
      if (held[i]) continue;
      const tx = x[(i + 1) * 3]! - x[(i - 1) * 3]!, tz = x[(i + 1) * 3 + 2]! - x[(i - 1) * 3 + 2]!;
      const l = Math.sqrt(tx * tx + tz * tz);
      if (l < 1e-6) continue;
      let s = 0;
      for (const w of waves) s += w.a * wave(w.at + (w.of * i) / links);
      x[i * 3] = x[i * 3]! - (tz / l) * s * size;
      x[i * 3 + 2] = x[i * 3 + 2]! + (tx / l) * s * size;
    }
  }

  /** Straightens by the stiffness and by the pull along it, all points at once: (1 + k·D⁴ − pull·D²) x = x, solved in five bands. */
  #bend(k: number, rest: number): void {
    const { n, x, held } = this;
    const m = this.#band, tension = this.#tension;
    m.fill(0);
    for (let i = 0; i < n; i++) m[i * 5 + 2] = 1;
    for (let i = 1; i < n - 1; i++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) m[(i - 1 + a) * 5 + 2 + b - a] = m[(i - 1 + a) * 5 + 2 + b - a]! + k * THREE[a]! * THREE[b]!;
    for (let i = 0; i < n - 1; i++) {
      const t = tension[i]! / rest;
      m[i * 5 + 2] = m[i * 5 + 2]! + t;
      m[i * 5 + 3] = m[i * 5 + 3]! - t;
      m[i * 5 + 7] = m[i * 5 + 7]! + t;
      m[i * 5 + 6] = m[i * 5 + 6]! - t;
    }
    for (let i = 0; i < n; i++) if (held[i]) for (let b = 0; b < 5; b++) m[i * 5 + b] = b === 2 ? 1 : 0;
    // Taken apart with no turning of rows: the middle is always the largest.
    for (let i = 0; i < n; i++)
      for (let d = 1; d <= 2 && i + d < n; d++) {
        const f = (m[(i + d) * 5 + 2 - d] = m[(i + d) * 5 + 2 - d]! / m[i * 5 + 2]!);
        for (let b = 1; b <= 2; b++) m[(i + d) * 5 + 2 - d + b] = m[(i + d) * 5 + 2 - d + b]! - f * m[i * 5 + 2 + b]!;
      }
    for (let c = 0; c < 3; c++) {
      for (let i = 1; i < n; i++) {
        let s = x[i * 3 + c]! - m[i * 5 + 1]! * x[(i - 1) * 3 + c]!;
        if (i > 1) s -= m[i * 5]! * x[(i - 2) * 3 + c]!;
        x[i * 3 + c] = s;
      }
      for (let i = n - 1; i >= 0; i--) {
        let s = x[i * 3 + c]!;
        if (i + 1 < n) s -= m[i * 5 + 3]! * x[(i + 1) * 3 + c]!;
        if (i + 2 < n) s -= m[i * 5 + 4]! * x[(i + 2) * 3 + c]!;
        x[i * 3 + c] = s / m[i * 5 + 2]!;
      }
    }
  }

  /** Brings every stretch back to its length, all at once: one step of Newton's on the lengths, in three bands. */
  #stretch(rest: number): void {
    const { n, x, held } = this;
    const a = this.#a, b = this.#b, l = this.#l, u = this.#u, tension = this.#tension;
    for (let i = 0; i < n - 1; i++) {
      const dx = x[i * 3 + 3]! - x[i * 3]!, dy = x[i * 3 + 4]! - x[i * 3 + 1]!, dz = x[i * 3 + 5]! - x[i * 3 + 2]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
      u[i * 3] = dx / d;
      u[i * 3 + 1] = dy / d;
      u[i * 3 + 2] = dz / d;
      const w = (held[i] ? 0 : 1) + (held[i + 1] ? 0 : 1);
      // A stretch between two held points is as long as it is.
      l[i] = w ? d - rest : 0;
      a[i] = w || 1;
      if (i) {
        const o = held[i] ? 0 : -(u[i * 3]! * u[i * 3 - 3]! + u[i * 3 + 1]! * u[i * 3 - 2]! + u[i * 3 + 2]! * u[i * 3 - 1]!);
        const f = o / a[i - 1]!;
        b[i] = o;
        a[i] = Math.max(1e-4, a[i]! - f * o);
        l[i] = l[i]! - f * l[i - 1]!;
      }
    }
    let after = 0;
    for (let i = n - 2; i >= 0; i--) {
      const s = (l[i]! - (i < n - 2 ? b[i + 1]! * after : 0)) / a[i]!;
      const k = Math.max(-0.05, Math.min(0.05, s));
      if (!held[i] || !held[i + 1]) tension[i] = tension[i]! + k;
      if (!held[i]) for (let c = 0; c < 3; c++) x[i * 3 + c] = x[i * 3 + c]! + u[i * 3 + c]! * k;
      if (!held[i + 1]) for (let c = 0; c < 3; c++) x[i * 3 + 3 + c] = x[i * 3 + 3 + c]! - u[i * 3 + c]! * k;
      after = s;
    }
  }

  /** Pushes it out of what it touches, and holds it there as far as the grip goes. */
  #push(grip: number): void {
    const { x, held } = this;
    const old = this.#old;
    const cn = this.#cn, cd = this.#cd;
    for (let k = 0; k < this.#contacts; k++) {
      const i = this.#ci[k]!, s = this.#cs[k]!, p = i * 3, j = this.#cj[k]!;
      const nx = cn[k * 4]!, ny = cn[k * 4 + 1]!, nz = cn[k * 4 + 2]!;
      const wa = held[i] ? 0 : 1 - s, wb = s && !held[i + 1] ? s : 0;
      if (j < 0) {
        let px = x[p]!, py = x[p + 1]!, pz = x[p + 2]!;
        if (s) {
          px += (x[p + 3]! - px) * s;
          py += (x[p + 4]! - py) * s;
          pz += (x[p + 5]! - pz) * s;
        }
        const depth = cn[k * 4 + 3]! - (px * nx + py * ny + pz * nz);
        if (depth <= 0) continue;
        const sum = wa * wa + wb * wb;
        if (!sum) continue;
        let mx = nx * depth, my = ny * depth, mz = nz * depth;
        if (grip) {
          // How far it slid over the surface in this step, which may itself have moved.
          let ox = old[p]!, oy = old[p + 1]!, oz = old[p + 2]!;
          if (s) {
            ox += (old[p + 3]! - ox) * s;
            oy += (old[p + 4]! - oy) * s;
            oz += (old[p + 5]! - oz) * s;
          }
          let tx = px - ox - cd[k * 3]!, ty = py - oy - cd[k * 3 + 1]!, tz = pz - oz - cd[k * 3 + 2]!;
          const along = tx * nx + ty * ny + tz * nz;
          tx -= nx * along;
          ty -= ny * along;
          tz -= nz * along;
          const slid = Math.sqrt(tx * tx + ty * ty + tz * tz);
          if (slid > 0) {
            const f = Math.min(1, (grip * depth) / slid);
            mx -= tx * f;
            my -= ty * f;
            mz -= tz * f;
          }
        }
        const a = wa / sum, b = wb / sum;
        if (wa) {
          x[p] = x[p]! + mx * a;
          x[p + 1] = x[p + 1]! + my * a;
          x[p + 2] = x[p + 2]! + mz * a;
        }
        if (wb) {
          x[p + 3] = x[p + 3]! + mx * b;
          x[p + 4] = x[p + 4]! + my * b;
          x[p + 5] = x[p + 5]! + mz * b;
        }
        continue;
      }
      // Two stretches of the cable itself.
      const t = this.#cu[k]!, q = j * 3;
      const da = (x[p]! * (1 - s) + x[p + 3]! * s - x[q]! * (1 - t) - x[q + 3]! * t) * nx + (x[p + 1]! * (1 - s) + x[p + 4]! * s - x[q + 1]! * (1 - t) - x[q + 4]! * t) * ny + (x[p + 2]! * (1 - s) + x[p + 5]! * s - x[q + 2]! * (1 - t) - x[q + 5]! * t) * nz;
      const depth = 2 * this.r - da;
      if (depth <= 0) continue;
      const wc = held[j] ? 0 : 1 - t, wd = held[j + 1] ? 0 : t;
      const sum = wa * wa + wb * wb + wc * wc + wd * wd;
      if (!sum) continue;
      const f = depth / sum;
      for (let c = 0; c < 3; c++) {
        const m = cn[k * 4 + c]! * f;
        x[p + c] = x[p + c]! + m * wa;
        x[p + 3 + c] = x[p + 3 + c]! + m * wb;
        x[q + c] = x[q + c]! - m * wc;
        x[q + 3 + c] = x[q + 3 + c]! - m * wd;
      }
    }
  }

  #add(i: number, j: number, s: number, t: number, nx: number, ny: number, nz: number, off: number): number {
    if (this.#contacts === this.#ci.length) {
      const grow = <T extends Int32Array | Float64Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(a.length * 2);
        b.set(a);
        return b;
      };
      this.#ci = grow(this.#ci);
      this.#cj = grow(this.#cj);
      this.#cs = grow(this.#cs);
      this.#cu = grow(this.#cu);
      this.#cn = grow(this.#cn);
      this.#cd = grow(this.#cd);
    }
    const k = this.#contacts++;
    this.#ci[k] = i;
    this.#cj[k] = j;
    this.#cs[k] = s;
    this.#cu[k] = t;
    this.#cn[k * 4] = nx;
    this.#cn[k * 4 + 1] = ny;
    this.#cn[k * 4 + 2] = nz;
    this.#cn[k * 4 + 3] = off;
    this.#cd[k * 3] = this.#cd[k * 3 + 1] = this.#cd[k * 3 + 2] = 0;
    return k;
  }

  /** What each stretch is near: the contacts a step may come to, and how far each point may go. */
  #contact(): void {
    const { n, x, r } = this;
    const cap = this.#cap, gap = this.#gap;
    this.#contacts = 0;
    this.touched.clear();
    const first = this.from.out ? 1 : 0, last = n - 1 - (this.to.out ? 1 : 0);
    const reach = r * 2.2, reach2 = reach * reach;
    gap.fill(1);
    const chunks = Math.ceil((last - first) / CHUNK);
    if (this.#margin.length !== chunks) {
      this.#margin = new Array<number>(chunks).fill(-1);
      while (this.#tri.length < chunks) {
        this.#tri.push(new Float64Array(0));
        this.#of.push(new Uint32Array(0));
        this.#count.push(0);
      }
    }
    for (let k = 0; k < chunks; k++) {
      const a = first + k * CHUNK, b = Math.min(last, a + CHUNK);
      let gone = 0;
      const ref = this.#ref;
      let margin = this.#margin[k]!;
      if (margin >= 0)
        for (let i = a; i <= b; i++) {
          const o = (k * (CHUNK + 1) + i - a) * 3;
          const dx = x[i * 3]! - ref[o]!, dy = x[i * 3 + 1]! - ref[o + 1]!, dz = x[i * 3 + 2]! - ref[o + 2]!;
          gone = Math.max(gone, dx * dx + dy * dy + dz * dz);
        }
      gone = Math.sqrt(gone);
      if (margin < 0 || margin - gone < reach) {
        margin = this.#gather(k, a, b);
        gone = 0;
      }
      const T = this.#tri[k]!, count = this.#count[k]!, of = this.#of[k]!;
      const free = Math.min(margin - gone, FASTEST);
      for (let i = a; i < b; i++) gap[i] = free;
      for (let t = 0; t < count; t++) {
        const o = t * NUMBERS, nx = T[o + 9]!, ny = T[o + 10]!, nz = T[o + 11]!, nd = T[o + 12]!;
        let q = x[a * 3]! * nx + x[a * 3 + 1]! * ny + x[a * 3 + 2]! * nz - nd;
        for (let i = a; i < b; i++) {
          const at = i * 3;
          const p = q;
          q = x[at + 3]! * nx + x[at + 4]! * ny + x[at + 5]! * nz - nd;
          const g = gap[i]! > reach ? gap[i]! : reach;
          if ((p > g && q > g) || (p < -g && q < -g)) continue;
          const px = x[at]!, py = x[at + 1]!, pz = x[at + 2]!, qx = x[at + 3]!, qy = x[at + 4]!, qz = x[at + 5]!;
          if ((px > T[o + 16]! + g && qx > T[o + 16]! + g) || (px < T[o + 13]! - g && qx < T[o + 13]! - g)) continue;
          if ((py > T[o + 17]! + g && qy > T[o + 17]! + g) || (py < T[o + 14]! - g && qy < T[o + 14]! - g)) continue;
          if ((pz > T[o + 18]! + g && qz > T[o + 18]! + g) || (pz < T[o + 15]! - g && qz < T[o + 15]! - g)) continue;
          const dp = onTriangle(px, py, pz, T, o);
          if (dp < reach2 && dp > 1e-16) this.#touch(i, 0, px, py, pz, dp, of[t]!);
          const dq = onTriangle(qx, qy, qz, T, o);
          if (i === b - 1 && dq < reach2 && dq > 1e-16) this.#touch(i + 1, 0, qx, qy, qz, dq, of[t]!);
          let near2 = dp < dq ? dp : dq;
          // Between its points a stretch is no nearer than this, and most are too far for the edges to matter.
          const long = Math.sqrt((qx - px) * (qx - px) + (qy - py) * (qy - py) + (qz - pz) * (qz - pz));
          if ((Math.sqrt(dp) + Math.sqrt(dq) - long) / 2 < g)
            for (let e = 0; e < 3; e++) {
              const d2 = onEdge(px, py, pz, qx, qy, qz, T, o + e * 3, o + (e === 2 ? 0 : e + 1) * 3);
              if (d2 < near2) near2 = d2;
              const s = nearest.s;
              if (d2 < reach2 && d2 > 1e-16 && s > 0.02 && s < 0.98) this.#touch(i, s, px + (qx - px) * s, py + (qy - py) * s, pz + (qz - pz) * s, d2, of[t]!);
            }
          const d = Math.sqrt(near2);
          if (d < gap[i]!) gap[i] = d;
        }
      }
    }
    if (this.self) this.#itself(first, last);
    cap.fill(0);
    for (let i = first; i <= last; i++) cap[i] = 0.9 * Math.min(i > first ? gap[i - 1]! : 1, i < last ? gap[i]! : 1);
  }

  #touch(i: number, s: number, X: number, Y: number, Z: number, d2: number, surface: number): void {
    const d = Math.sqrt(d2);
    const nx = (X - nearest.x) / d, ny = (Y - nearest.y) / d, nz = (Z - nearest.z) / d;
    const k = this.#add(i, -1, s, 0, nx, ny, nz, nearest.x * nx + nearest.y * ny + nearest.z * nz + this.r);
    if (d < this.r * 1.1) this.touched.add(surface);
    this.solids.drift(surface, nearest.x, nearest.y, nearest.z, this.#cd, k * 3);
  }

  /** The triangles round four stretches, with a margin wide enough not to ask again for a while. */
  #gather(k: number, a: number, b: number): number {
    const { x, r } = this;
    const ref = this.#ref;
    let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = a; i <= b; i++) {
      const X = x[i * 3]!, Y = x[i * 3 + 1]!, Z = x[i * 3 + 2]!;
      const o = (k * (CHUNK + 1) + i - a) * 3;
      ref[o] = X;
      ref[o + 1] = Y;
      ref[o + 2] = Z;
      if (X < x0) x0 = X;
      if (X > x1) x1 = X;
      if (Y < y0) y0 = Y;
      if (Y > y1) y1 = Y;
      if (Z < z0) z0 = Z;
      if (Z > z1) z1 = Z;
    }
    const near = this.#near;
    let margin = Math.max(0.03, r * 6);
    for (; ; margin /= 2) {
      this.solids.near(x0 - margin, y0 - margin, z0 - margin, x1 + margin, y1 + margin, z1 + margin, near);
      if (near.count < 60 || margin / 2 < r * 3) break;
    }
    if (this.#tri[k]!.length < near.count * NUMBERS) this.#tri[k] = new Float64Array(Math.ceil(near.count * 1.3) * NUMBERS);
    if (this.#of[k]!.length < near.count) this.#of[k] = new Uint32Array(Math.ceil(near.count * 1.3));
    const T = this.#tri[k]!, of = this.#of[k]!, S = near.at;
    for (let t = 0; t < near.count; t++) {
      const o = t * NUMBERS, s = t * 9;
      for (let c = 0; c < 9; c++) T[o + c] = S[s + c]!;
      const ax = S[s + 3]! - S[s]!, ay = S[s + 4]! - S[s + 1]!, az = S[s + 5]! - S[s + 2]!;
      const bx = S[s + 6]! - S[s]!, by = S[s + 7]! - S[s + 1]!, bz = S[s + 8]! - S[s + 2]!;
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      // One with no width has no plane to be far from: a normal of nothing never says it is.
      const f = l > 1e-14 ? 1 / l : 0;
      nx *= f;
      ny *= f;
      nz *= f;
      T[o + 9] = nx;
      T[o + 10] = ny;
      T[o + 11] = nz;
      T[o + 12] = nx * S[s]! + ny * S[s + 1]! + nz * S[s + 2]!;
      for (let c = 0; c < 3; c++) {
        T[o + 13 + c] = Math.min(S[s + c]!, S[s + 3 + c]!, S[s + 6 + c]!);
        T[o + 16 + c] = Math.max(S[s + c]!, S[s + 3 + c]!, S[s + 6 + c]!);
      }
      of[t] = near.of[t]!;
    }
    this.#count[k] = near.count;
    return (this.#margin[k] = margin);
  }

  /** Where the cable comes near itself: every stretch against those at least a few thicknesses farther along. */
  #itself(first: number, last: number): void {
    const { x, r } = this;
    const gap = this.#gap, reach = r * 3.6, reach2 = reach * reach;
    let longest = 0;
    for (let i = first; i < last; i++) longest = Math.max(longest, this.#far(i, i + 1));
    // By blocks of eight, each with a ball round it.
    const B = 8, blocks = Math.ceil((last - first) / B);
    const ball = new Float64Array(blocks * 4);
    for (let k = 0; k < blocks; k++) {
      const a = first + k * B, b = Math.min(last, a + B), m = (a + b) >> 1;
      let far2 = 0;
      for (let i = a; i <= b; i++) {
        const dx = x[i * 3]! - x[m * 3]!, dy = x[i * 3 + 1]! - x[m * 3 + 1]!, dz = x[i * 3 + 2]! - x[m * 3 + 2]!;
        far2 = Math.max(far2, dx * dx + dy * dy + dz * dz);
      }
      ball.set([x[m * 3]!, x[m * 3 + 1]!, x[m * 3 + 2]!, Math.sqrt(far2)], k * 4);
    }
    const apart = Math.ceil((r * 8) / Math.max(1e-6, longest)) + 1;
    for (let k = 0; k < blocks; k++)
      for (let l = k; l < blocks; l++) {
        const dx = ball[k * 4]! - ball[l * 4]!, dy = ball[k * 4 + 1]! - ball[l * 4 + 1]!, dz = ball[k * 4 + 2]! - ball[l * 4 + 2]!;
        const sum = ball[k * 4 + 3]! + ball[l * 4 + 3]! + reach;
        if (dx * dx + dy * dy + dz * dz > sum * sum) continue;
        for (let i = first + k * B, ie = Math.min(last, i + B); i < ie; i++)
          for (let j = Math.max(first + l * B, i + apart), je = Math.min(last, first + l * B + B); j < je; j++) {
            const p = i * 3, q = j * 3;
            const mx = x[p]! + x[p + 3]! - x[q]! - x[q + 3]!, my = x[p + 1]! + x[p + 4]! - x[q + 1]! - x[q + 4]!, mz = x[p + 2]! + x[p + 5]! - x[q + 2]! - x[q + 5]!;
            const lim = 2 * (longest + reach);
            if (mx * mx + my * my + mz * mz > lim * lim) continue;
            const d2 = onEdge(x[p]!, x[p + 1]!, x[p + 2]!, x[p + 3]!, x[p + 4]!, x[p + 5]!, x, q, q + 3);
            if (d2 > reach2) continue;
            const s = nearest.s, X = nearest.x, Y = nearest.y, Z = nearest.z;
            const d = Math.sqrt(d2);
            const ex = x[q + 3]! - x[q]!, ey = x[q + 4]! - x[q + 1]!, ez = x[q + 5]! - x[q + 2]!;
            const ee = ex * ex + ey * ey + ez * ez || 1;
            const t = Math.min(1, Math.max(0, ((X - x[q]!) * ex + (Y - x[q + 1]!) * ey + (Z - x[q + 2]!) * ez) / ee));
            gap[i] = Math.min(gap[i]!, d / 2);
            gap[j] = Math.min(gap[j]!, d / 2);
            if (d > 1e-8) this.#add(i, j, s, t, (x[p]! + (x[p + 3]! - x[p]!) * s - X) / d, (x[p + 1]! + (x[p + 4]! - x[p + 1]!) * s - Y) / d, (x[p + 2]! + (x[p + 5]! - x[p + 2]!) * s - Z) / d, 0);
          }
      }
  }

  /** Whether any stretch outside the ends goes through something, which only happens when the thing itself moved too far at once. */
  crossed(): boolean {
    const { n, x } = this;
    const near = this.#near;
    for (let i = this.from.out ? 1 : 0; i < n - 1 - (this.to.out ? 1 : 0); i++) {
      const p = i * 3;
      const [a, b, c, d, e, f] = [x[p]!, x[p + 1]!, x[p + 2]!, x[p + 3]!, x[p + 4]!, x[p + 5]!];
      this.solids.near(Math.min(a, d), Math.min(b, e), Math.min(c, f), Math.max(a, d), Math.max(b, e), Math.max(c, f), near);
      for (let t = 0; t < near.count; t++) if (crosses(a, b, c, d, e, f, near.at, t * 9)) return true;
    }
    return false;
  }
}

const dist = (a: P, b: P): number => {
  const x = b[0]! - a[0]!, y = b[1]! - a[1]!, z = b[2]! - a[2]!;
  return Math.sqrt(x * x + y * y + z * z);
};

/** A number from 0 to 1 for a seed and a place in its row, by whole-number sums alone. */
export function noise(seed: number, k: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(k + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
/** Up and down once for each whole number, smoothly, without a sine. */
function wave(t: number): number {
  const u = (t - Math.floor(t)) * 2;
  return u < 1 ? 4 * u * (1 - u) : -4 * (u - 1) * (2 - u);
}
