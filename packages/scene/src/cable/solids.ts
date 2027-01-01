// What a cable lies on: triangles, by the surfaces they come from, in metres with y up. It answers two things: which triangles
// come near a box, and how near a stretch of cable is to them, and knows nothing of scenes: whoever lays a cable hands it the
// real shapes. No three.js, no DOM.

/** One surface: its points (x, y, z), its triangles by index (in threes as the points stand when left out), and what it is called when it is told of. */
export interface Surface {
  id: string;
  positions: ArrayLike<number>;
  index?: ArrayLike<number> | null;
  /** Where it stands, a 4 by 4 matrix by columns, as three.js and WebGPU keep one; as its numbers are when left out. */
  matrix?: ArrayLike<number>;
  /** Four of its places, x y z each, that tell where it stands: the least corner of what it measures by its own numbers and the three next to that, when left out. */
  marks?: ArrayLike<number>;
}
export interface Box {
  min: readonly number[];
  max: readonly number[];
}

const LEAF = 4;

/** Triangles in a tree of boxes. */
class Tree {
  /** Nine numbers each, in the order the leaves hold them. */
  readonly at: Float64Array;
  /** Which triangle of those given each was. */
  readonly order: Uint32Array;
  readonly #boxes: Float64Array;
  /** A leaf's first triangle and how many; for a branch its second child (the first is the next node) and 0. */
  readonly #first: Uint32Array;
  readonly #count: Uint32Array;
  #size = 0;

  constructor(soup: Float64Array) {
    const n = soup.length / 9;
    const order = (this.order = new Uint32Array(n));
    for (let i = 0; i < n; i++) order[i] = i;
    const middle = new Float64Array(n * 3);
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) middle[t * 3 + k] = Math.min(soup[t * 9 + k]!, soup[t * 9 + 3 + k]!, soup[t * 9 + 6 + k]!) + Math.max(soup[t * 9 + k]!, soup[t * 9 + 3 + k]!, soup[t * 9 + 6 + k]!);
    this.#boxes = new Float64Array(Math.max(1, 2 * n) * 6);
    this.#first = new Uint32Array(Math.max(1, 2 * n));
    this.#count = new Uint32Array(Math.max(1, 2 * n));
    const build = (from: number, to: number): void => {
      const node = this.#size++;
      const b = node * 6;
      let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      let [a0, b0, c0, a1, b1, c1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = from; i < to; i++) {
        const t = order[i]!;
        for (let c = t * 9; c < t * 9 + 9; c += 3) {
          const x = soup[c]!, y = soup[c + 1]!, z = soup[c + 2]!;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          if (z < z0) z0 = z;
          if (z > z1) z1 = z;
        }
        const x = middle[t * 3]!, y = middle[t * 3 + 1]!, z = middle[t * 3 + 2]!;
        if (x < a0) a0 = x;
        if (x > a1) a1 = x;
        if (y < b0) b0 = y;
        if (y > b1) b1 = y;
        if (z < c0) c0 = z;
        if (z > c1) c1 = z;
      }
      this.#boxes.set([x0, y0, z0, x1, y1, z1], b);
      const wide = [a1 - a0, b1 - b0, c1 - c0];
      const axis = wide[0]! >= wide[1]! && wide[0]! >= wide[2]! ? 0 : wide[1]! >= wide[2]! ? 1 : 2;
      if (to - from <= LEAF || !(wide[axis]! > 0)) {
        this.#first[node] = from;
        this.#count[node] = to - from;
        return;
      }
      // Split at the middle of the widest side: near enough to the best for boxes this small, and built in a tenth of its time.
      const cut = ([a0, b0, c0][axis]! + [a1, b1, c1][axis]!) / 2;
      let i = from, j = to - 1;
      while (i <= j) {
        if (middle[order[i]! * 3 + axis]! < cut) i++;
        else {
          const t = order[i]!;
          order[i] = order[j]!;
          order[j--] = t;
        }
      }
      if (i === from || i === to) i = (from + to) >> 1;
      build(from, i);
      this.#first[node] = this.#size;
      build(i, to);
    };
    if (n) build(0, n);
    this.at = new Float64Array(n * 9);
    order.forEach((t, i) => {
      for (let k = 0; k < 9; k++) this.at[i * 9 + k] = soup[t * 9 + k]!;
    });
  }

  readonly #stack = new Uint32Array(128);
  /** The square of how far the nearest triangle is from a point, or `best` when none is nearer than that. */
  distance(x: number, y: number, z: number, best: number): number {
    if (!this.#size) return best;
    const boxes = this.#boxes, stack = this.#stack;
    let top = 0;
    stack[top++] = 0;
    while (top) {
      const node = stack[--top]!;
      if (toBox(x, y, z, boxes, node * 6) >= best) continue;
      const count = this.#count[node]!;
      if (!count) {
        // The nearer child first, so that the other is more often too far to look into.
        const a = node + 1, b = this.#first[node]!;
        const nearer = toBox(x, y, z, boxes, a * 6) <= toBox(x, y, z, boxes, b * 6);
        stack[top++] = nearer ? b : a;
        stack[top++] = nearer ? a : b;
        continue;
      }
      for (let t = this.#first[node]!, end = t + count; t < end; t++) best = Math.min(best, onTriangle(x, y, z, this.at, t * 9));
    }
    return best;
  }
  /** Each triangle whose own box meets a box, until `visit` answers true. */
  meets(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, visit: (triangle: number) => boolean | void): void {
    if (!this.#size) return;
    const { at } = this;
    const boxes = this.#boxes, stack = this.#stack;
    let top = 0;
    stack[top++] = 0;
    while (top) {
      const node = stack[--top]!, b = node * 6;
      if (boxes[b]! > x1 || boxes[b + 3]! < x0 || boxes[b + 1]! > y1 || boxes[b + 4]! < y0 || boxes[b + 2]! > z1 || boxes[b + 5]! < z0) continue;
      const count = this.#count[node]!;
      if (!count) {
        stack[top++] = this.#first[node]!;
        stack[top++] = node + 1;
        continue;
      }
      for (let t = this.#first[node]!, end = t + count; t < end; t++) {
        const c = t * 9;
        if ((at[c]! > x1 && at[c + 3]! > x1 && at[c + 6]! > x1) || (at[c]! < x0 && at[c + 3]! < x0 && at[c + 6]! < x0)) continue;
        if ((at[c + 1]! > y1 && at[c + 4]! > y1 && at[c + 7]! > y1) || (at[c + 1]! < y0 && at[c + 4]! < y0 && at[c + 7]! < y0)) continue;
        if ((at[c + 2]! > z1 && at[c + 5]! > z1 && at[c + 8]! > z1) || (at[c + 2]! < z0 && at[c + 5]! < z0 && at[c + 8]! < z0)) continue;
        if (visit(t)) return;
      }
    }
  }
}

/** The square of how far a point is from a box; 0 inside. */
function toBox(x: number, y: number, z: number, b: Float64Array, o: number): number {
  const dx = x < b[o]! ? b[o]! - x : x > b[o + 3]! ? x - b[o + 3]! : 0;
  const dy = y < b[o + 1]! ? b[o + 1]! - y : y > b[o + 4]! ? y - b[o + 4]! : 0;
  const dz = z < b[o + 2]! ? b[o + 2]! - z : z > b[o + 5]! ? z - b[o + 5]! : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** A matrix by columns taken after the inverse of another: what brings what stood by `from` to where it stands by `to`. Null for one flattened to nothing. */
function between(from: ArrayLike<number>, to: ArrayLike<number>): Float64Array | null {
  const [a, b, c, d, e, f, g, h, i] = [from[0]!, from[4]!, from[8]!, from[1]!, from[5]!, from[9]!, from[2]!, from[6]!, from[10]!];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!(Math.abs(det) > 1e-30)) return null;
  // Rows of the inverse of its turn and scale.
  const inv = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det, (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det, (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
  const out = new Float64Array(12);
  for (let r = 0; r < 3; r++) {
    for (let k = 0; k < 3; k++) out[r * 4 + k] = to[r]! * inv[k]! + to[r + 4]! * inv[3 + k]! + to[r + 8]! * inv[6 + k]!;
    out[r * 4 + 3] = to[r + 12]! - out[r * 4]! * from[12]! - out[r * 4 + 1]! * from[13]! - out[r * 4 + 2]! * from[14]!;
  }
  return out;
}
/** The inverse of three rows of four (a turn, a scale and a place). */
function back(m: Float64Array): Float64Array {
  const whole = [m[0]!, m[4]!, m[8]!, 0, m[1]!, m[5]!, m[9]!, 0, m[2]!, m[6]!, m[10]!, 0, m[3]!, m[7]!, m[11]!, 1];
  return between(whole, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) ?? new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
}
const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Room for the triangles near something: nine numbers each, and the surface each is of. */
export interface Near {
  at: Float64Array;
  of: Uint32Array;
  count: number;
}
export const nearRoom = (): Near => ({ at: new Float64Array(9 * 64), of: new Uint32Array(64), count: 0 });

/** One surface where it stands, its tree made the first time something comes near it. It can be kept from one cable to the next, and moved. */
export class Body {
  readonly id: string;
  /** Round all of it, where it stands now: x y z of the least corner, then of the greatest. */
  readonly box = new Float64Array(6);
  /** Four of its places as it stands: when they are where they were, so is it. */
  readonly marks = new Float64Array(12);
  readonly #soup: Float64Array;
  readonly #marks: Float64Array;
  #tree: Tree | null = null;
  // Where it stood when its triangles were read, how it has gone from there, and what its last move did to a point.
  readonly #from: ArrayLike<number>;
  #at: ArrayLike<number>;
  #gone: Float64Array | null = null;
  #back: Float64Array | null = null;
  #drift: Float64Array | null = null;

  constructor(surface: Surface) {
    this.id = surface.id;
    this.#from = this.#at = Array.from(surface.matrix ?? STILL);
    this.#soup = trianglesOf(surface);
    this.#marks = Float64Array.from(surface.marks ?? marksOf(surface));
    this.#measure();
  }
  get triangles(): number {
    return this.#soup.length / 9;
  }
  /** Its longest side. */
  get size(): number {
    const b = this.box;
    return this.triangles ? Math.max(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!) : 0;
  }

  #measure(): void {
    const { box } = this;
    box.fill(Infinity, 0, 3);
    box.fill(-Infinity, 3, 6);
    const soup = this.#soup, g = this.#gone;
    for (let i = 0; i < soup.length; i += 3)
      for (let r = 0; r < 3; r++) {
        const v = g ? g[r * 4]! * soup[i]! + g[r * 4 + 1]! * soup[i + 1]! + g[r * 4 + 2]! * soup[i + 2]! + g[r * 4 + 3]! : soup[i + r]!;
        if (v < box[r]!) box[r] = v;
        if (v > box[r + 3]!) box[r + 3] = v;
      }
    const m = this.#marks;
    for (let i = 0; i < 12; i += 3) for (let r = 0; r < 3; r++) this.marks[i + r] = g ? g[r * 4]! * m[i]! + g[r * 4 + 1]! * m[i + 1]! + g[r * 4 + 2]! * m[i + 2]! + g[r * 4 + 3]! : m[i + r]!;
  }

  /** Stands it somewhere else; answers whether it moved. */
  move(matrix: ArrayLike<number>): boolean {
    let same = true;
    for (let i = 0; i < 16 && same; i++) same = matrix[i] === this.#at[i];
    this.#drift = same ? null : between(matrix, this.#at);
    if (same) return false;
    this.#at = Array.from(matrix);
    this.#gone = between(this.#from, matrix);
    this.#back = this.#gone && back(this.#gone);
    this.#measure();
    return true;
  }
  /** Where it stands. */
  get matrix(): ArrayLike<number> {
    return this.#at;
  }
  /** Says that it isn't moving any more. */
  rest(): void {
    this.#drift = null;
  }
  /** How far a point of it went in the last move, into three numbers of `out`. */
  drift(x: number, y: number, z: number, out: Float64Array, o: number): void {
    const d = this.#drift;
    if (!d) return;
    out[o] = x - (d[0]! * x + d[1]! * y + d[2]! * z + d[3]!);
    out[o + 1] = y - (d[4]! * x + d[5]! * y + d[6]! * z + d[7]!);
    out[o + 2] = z - (d[8]! * x + d[9]! * y + d[10]! * z + d[11]!);
  }

  /** The square of how far it is from a point, or `best` when it is no nearer than that. One that was moved is asked where it was read, and moves no size. */
  distance(x: number, y: number, z: number, best: number): number {
    if (toBox(x, y, z, this.box, 0) >= best) return best;
    const b = this.#back;
    const tree = (this.#tree ??= new Tree(this.#soup));
    return b ? tree.distance(b[0]! * x + b[1]! * y + b[2]! * z + b[3]!, b[4]! * x + b[5]! * y + b[6]! * z + b[7]!, b[8]! * x + b[9]! * y + b[10]! * z + b[11]!, best) : tree.distance(x, y, z, best);
  }

  /** Its triangles that come into a box, as they stand, added to `out` under a number of the caller's. */
  near(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, out: Near, name: number): void {
    const { box } = this;
    if (box[0]! > x1 || box[3]! < x0 || box[1]! > y1 || box[4]! < y0 || box[2]! > z1 || box[5]! < z0) return;
    const tree = (this.#tree ??= new Tree(this.#soup));
    const gone = this.#gone, away = this.#back;
    const take = (t: number) => {
      if (out.count === out.of.length) {
        const [at, of] = [out.at, out.of];
        (out.at = new Float64Array(at.length * 2)).set(at);
        (out.of = new Uint32Array(of.length * 2)).set(of);
      }
      const o = out.count * 9, c = t * 9, { at } = tree;
      if (!gone) for (let k = 0; k < 9; k++) out.at[o + k] = at[c + k]!;
      else
        for (let v = 0; v < 9; v += 3) {
          const x = at[c + v]!, y = at[c + v + 1]!, z = at[c + v + 2]!;
          for (let r = 0; r < 3; r++) out.at[o + v + r] = gone[r * 4]! * x + gone[r * 4 + 1]! * y + gone[r * 4 + 2]! * z + gone[r * 4 + 3]!;
        }
      out.of[out.count++] = name;
    };
    if (!away) return tree.meets(x0, y0, z0, x1, y1, z1, take);
    // The box round the box, where the triangles were read.
    const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], h = [(x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2];
    const m = [0, 1, 2].map((r) => away[r * 4]! * c[0]! + away[r * 4 + 1]! * c[1]! + away[r * 4 + 2]! * c[2]! + away[r * 4 + 3]!);
    const e = [0, 1, 2].map((r) => Math.abs(away[r * 4]!) * h[0]! + Math.abs(away[r * 4 + 1]!) * h[1]! + Math.abs(away[r * 4 + 2]!) * h[2]!);
    tree.meets(m[0]! - e[0]!, m[1]! - e[1]!, m[2]! - e[2]!, m[0]! + e[0]!, m[1]! + e[1]!, m[2]! + e[2]!, take);
  }
}

/** The surfaces within reach of a cable. */
export class Solids {
  readonly bodies: readonly Body[];
  /** The box each stands in is looked through as one triangle over its corners. */
  readonly #boxes: Tree;
  readonly #still: number[] = [];
  /** The ones that move, asked of one by one. */
  readonly #loose: number[] = [];
  readonly #out: Uint8Array;

  /** `reach`: what comes nowhere into this box is left out. `moving`: the ones to be moved afterwards. */
  constructor(surfaces: readonly (Surface | Body)[], reach?: Box, moving?: (id: string) => boolean) {
    this.bodies = surfaces
      .map((s) => (s instanceof Body ? s : new Body(s)))
      .filter((b) => {
        for (let k = 0; reach && k < 3; k++) if (b.box[k]! > reach.max[k]! || b.box[k + 3]! < reach.min[k]!) return !!moving?.(b.id);
        return b.triangles > 0;
      });
    this.bodies.forEach((b, i) => (moving?.(b.id) ? this.#loose : this.#still).push(i));
    const soup = new Float64Array(this.#still.length * 9);
    this.#still.forEach((i, k) => {
      const b = this.bodies[i]!.box;
      soup.set([b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[0]!, b[4]!, b[2]!], k * 9);
    });
    this.#boxes = new Tree(soup);
    this.#out = new Uint8Array(this.bodies.length);
  }

  get triangles(): number {
    return this.bodies.reduce((sum, b) => sum + b.triangles, 0);
  }
  name(i: number): string {
    return this.bodies[i]!.id;
  }
  /** Leaves these out until it is told otherwise: what a cable's own plugs are to it. */
  leaveOut(indices: Iterable<number>): void {
    this.#out.fill(0);
    for (const i of indices) this.#out[i] = 1;
  }
  drift(surface: number, x: number, y: number, z: number, out: Float64Array, o: number): void {
    if (this.#loose.length) this.bodies[surface]!.drift(x, y, z, out, o);
  }
  /** Round each of the ones that move, where it stands. */
  loose(): Body[] {
    return this.#loose.map((i) => this.bodies[i]!);
  }

  /** How far the nearest thing is from a point, up to a distance worth knowing. */
  distance(x: number, y: number, z: number, upTo: number): number {
    let best = upTo * upTo;
    this.#boxes.meets(x - upTo, y - upTo, z - upTo, x + upTo, y + upTo, z + upTo, (t) => {
      const i = this.#still[this.#boxes.order[t]!]!;
      if (!this.#out[i]) best = this.bodies[i]!.distance(x, y, z, best);
    });
    for (const i of this.#loose) if (!this.#out[i]) best = this.bodies[i]!.distance(x, y, z, best);
    return Math.sqrt(best);
  }

  /** The triangles that come into a box, copied into `out` as they stand. */
  near(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, out: Near): void {
    out.count = 0;
    this.#boxes.meets(x0, y0, z0, x1, y1, z1, (t) => {
      const i = this.#still[this.#boxes.order[t]!]!;
      if (!this.#out[i]) this.bodies[i]!.near(x0, y0, z0, x1, y1, z1, out, i);
    });
    for (const i of this.#loose) if (!this.#out[i]) this.bodies[i]!.near(x0, y0, z0, x1, y1, z1, out, i);
  }
}

function marksOf({ positions, matrix: m }: Surface): number[] {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const v = positions[i]!, c = i % 3;
    if (v < min[c]!) min[c] = v;
    if (v > max[c]!) max[c] = v;
  }
  if (!positions.length) return Array.from({ length: 12 }, () => 0);
  const corners = [min, [max[0]!, min[1]!, min[2]!], [min[0]!, max[1]!, min[2]!], [min[0]!, min[1]!, max[2]!]];
  return corners.flatMap(([x, y, z]) => (m ? [0, 1, 2].map((r) => m[r]! * x! + m[r + 4]! * y! + m[r + 8]! * z! + m[r + 12]!) : [x!, y!, z!]));
}

/** A surface's triangles as they stand, nine numbers each; one with a number missing is left out. */
function trianglesOf({ positions, index, matrix: m }: Surface): Float64Array {
  const count = index?.length ?? positions.length / 3;
  const points = positions.length / 3;
  const at = new Float64Array(points * 3);
  for (let v = 0; v < points; v++) {
    const x = positions[v * 3]!, y = positions[v * 3 + 1]!, z = positions[v * 3 + 2]!;
    for (let r = 0; r < 3; r++) at[v * 3 + r] = m ? m[r]! * x + m[r + 4]! * y + m[r + 8]! * z + m[r + 12]! : r === 0 ? x : r === 1 ? y : z;
  }
  const out = new Float64Array(Math.floor(count / 3) * 9);
  let o = 0;
  for (let i = 0; i + 2 < count; i += 3) {
    const a = (index ? index[i]! : i) * 3, b = (index ? index[i + 1]! : i + 1) * 3, c = (index ? index[i + 2]! : i + 2) * 3;
    let inside = true;
    for (let k = 0; k < 3 && inside; k++) {
      const p = at[a + k]!, q = at[b + k]!, s = at[c + k]!;
      if (!(Number.isFinite(p) && Number.isFinite(q) && Number.isFinite(s))) inside = false;
    }
    if (!inside) continue;
    for (let k = 0; k < 3; k++) {
      out[o + k] = at[a + k]!;
      out[o + 3 + k] = at[b + k]!;
      out[o + 6 + k] = at[c + k]!;
    }
    o += 9;
  }
  return out.slice(0, o);
}

// ── How near ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The answer of `onTriangle` and `onEdge`, kept here so that asking makes nothing: the nearest point, and along a stretch how far from its start (0 to 1). */
export const nearest = { x: 0, y: 0, z: 0, s: 0 };

/** The point of a triangle nearest to a point (Ericson, Real-Time Collision Detection, 5.1.5), and the square of how far. */
export function onTriangle(px: number, py: number, pz: number, T: ArrayLike<number>, t: number): number {
  const ax = T[t]!, ay = T[t + 1]!, az = T[t + 2]!;
  const abx = T[t + 3]! - ax, aby = T[t + 4]! - ay, abz = T[t + 5]! - az;
  const acx = T[t + 6]! - ax, acy = T[t + 7]! - ay, acz = T[t + 8]! - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let v = 0, w = 0;
  if (!(d1 <= 0 && d2 <= 0)) {
    const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) v = 1;
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3 || 1);
      else {
        const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
        const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) w = 1;
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6 || 1);
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              w = (d4 - d3) / (d4 - d3 + (d5 - d6) || 1);
              v = 1 - w;
            } else {
              const all = va + vb + vc || 1;
              v = vb / all;
              w = vc / all;
            }
          }
        }
      }
    }
  }
  const x = (nearest.x = ax + abx * v + acx * w), y = (nearest.y = ay + aby * v + acy * w), z = (nearest.z = az + abz * v + acz * w);
  return (px - x) * (px - x) + (py - y) * (py - y) + (pz - z) * (pz - z);
}

/** The points where a stretch from p to q and an edge of a triangle come nearest (Ericson, 5.1.9): the edge's in `nearest`, how far along the stretch in its `s`; the square of how far. */
export function onEdge(px: number, py: number, pz: number, qx: number, qy: number, qz: number, T: ArrayLike<number>, i: number, j: number): number {
  const ux = qx - px, uy = qy - py, uz = qz - pz;
  const vx = T[j]! - T[i]!, vy = T[j + 1]! - T[i + 1]!, vz = T[j + 2]! - T[i + 2]!;
  const rx = px - T[i]!, ry = py - T[i + 1]!, rz = pz - T[i + 2]!;
  const a = ux * ux + uy * uy + uz * uz, e = vx * vx + vy * vy + vz * vz, f = vx * rx + vy * ry + vz * rz;
  const c = ux * rx + uy * ry + uz * rz, b = ux * vx + uy * vy + uz * vz;
  let s = 0, t = 0;
  if (a <= 1e-18) t = e > 1e-18 ? Math.min(1, Math.max(0, f / e)) : 0;
  else if (e <= 1e-18) s = Math.min(1, Math.max(0, -c / a));
  else {
    const den = a * e - b * b;
    s = den > 1e-12 * a * e ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0.5;
    t = (b * s + f) / e;
    if (t < 0) {
      t = 0;
      s = Math.min(1, Math.max(0, -c / a));
    } else if (t > 1) {
      t = 1;
      s = Math.min(1, Math.max(0, (b - c) / a));
    }
  }
  nearest.s = s;
  const x = (nearest.x = T[i]! + vx * t), y = (nearest.y = T[i + 1]! + vy * t), z = (nearest.z = T[i + 2]! + vz * t);
  const dx = px + ux * s - x, dy = py + uy * s - y, dz = pz + uz * s - z;
  return dx * dx + dy * dy + dz * dz;
}

/** Whether a stretch goes through a triangle. */
export function crosses(px: number, py: number, pz: number, qx: number, qy: number, qz: number, T: ArrayLike<number>, t: number): boolean {
  const ax = T[t]!, ay = T[t + 1]!, az = T[t + 2]!;
  const ex = T[t + 3]! - ax, ey = T[t + 4]! - ay, ez = T[t + 5]! - az;
  const fx = T[t + 6]! - ax, fy = T[t + 7]! - ay, fz = T[t + 8]! - az;
  const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
  const p = (px - ax) * nx + (py - ay) * ny + (pz - az) * nz, q = (qx - ax) * nx + (qy - ay) * ny + (qz - az) * nz;
  if ((p > 0 && q > 0) || (p < 0 && q < 0) || p === q) return false;
  const k = p / (p - q);
  const x = px + (qx - px) * k - ax, y = py + (qy - py) * k - ay, z = pz + (qz - pz) * k - az;
  const ee = ex * ex + ey * ey + ez * ez, ef = ex * fx + ey * fy + ez * fz, ff = fx * fx + fy * fy + fz * fz;
  const xe = x * ex + y * ey + z * ez, xf = x * fx + y * fy + z * fz;
  const den = ee * ff - ef * ef;
  if (!(den > 0)) return false;
  const v = (ff * xe - ef * xf) / den, w = (ee * xf - ef * xe) / den;
  return v >= 0 && w >= 0 && v + w <= 1;
}

/** The square of how near a stretch from p to q comes to a triangle; 0 where it goes through. */
export function stretchToTriangle(px: number, py: number, pz: number, qx: number, qy: number, qz: number, T: ArrayLike<number>, t: number): number {
  if (crosses(px, py, pz, qx, qy, qz, T, t)) return 0;
  return Math.min(onTriangle(px, py, pz, T, t), onTriangle(qx, qy, qz, T, t), onEdge(px, py, pz, qx, qy, qz, T, t, t + 3), onEdge(px, py, pz, qx, qy, qz, T, t + 3, t + 6), onEdge(px, py, pz, qx, qy, qz, T, t + 6, t));
}

/** The six corners round a tube, written out: every machine rounds a square root alike, and not a sine. */
const HALF = Math.sqrt(3) / 2;
const ROUND = [[1, 0], [0.5, HALF], [-0.5, HALF], [-1, 0], [-0.5, -HALF], [0.5, -HALF]] as const;

/** A line of points as a tube others can lie on, in triangles, each side's middle at the radius: another cable. */
export function tubeOf(id: string, points: ArrayLike<number>, radius: number): Surface {
  const sides = ROUND.length;
  const n = points.length / 3;
  const r = radius / HALF;
  const positions = new Float64Array(n * sides * 3);
  let ux = 0, uy = 0, uz = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1) * 3, b = Math.min(n - 1, i + 1) * 3;
    let tx = points[b]! - points[a]!, ty = points[b + 1]! - points[a + 1]!, tz = points[b + 2]! - points[a + 2]!;
    const l = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
    tx /= l; ty /= l; tz /= l;
    // The side carried along from ring to ring, so the tube doesn't twist.
    if (!i) [ux, uy, uz] = Math.abs(ty) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const along = ux * tx + uy * ty + uz * tz;
    ux -= tx * along; uy -= ty * along; uz -= tz * along;
    const k = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    ux /= k; uy /= k; uz /= k;
    const vx = ty * uz - tz * uy, vy = tz * ux - tx * uz, vz = tx * uy - ty * ux;
    for (let s = 0; s < sides; s++) {
      const c = ROUND[s]![0] * r, d = ROUND[s]![1] * r;
      const o = (i * sides + s) * 3;
      positions[o] = points[i * 3]! + ux * c + vx * d;
      positions[o + 1] = points[i * 3 + 1]! + uy * c + vy * d;
      positions[o + 2] = points[i * 3 + 2]! + uz * c + vz * d;
    }
  }
  const index = new Uint32Array(Math.max(0, n - 1) * sides * 6);
  let o = 0;
  for (let i = 0; i + 1 < n; i++)
    for (let s = 0; s < sides; s++) {
      const a = i * sides + s, b = i * sides + ((s + 1) % sides), c = a + sides, d = b + sides;
      index.set([a, b, d, a, d, c], o);
      o += 6;
    }
  // Where its line runs, rather than the box round it, which a loop fallen the other way can fill as well.
  const marks = [0, 1, 2, 3].flatMap((k) => [0, 1, 2].map((c) => points[Math.round(((n - 1) * k) / 3) * 3 + c]!));
  return { id, positions, index, marks };
}

/** Which way a triangle faces along a direction: under nothing when its front is met. */
export function facing(T: ArrayLike<number>, t: number, d: readonly number[]): number {
  const ex = T[t + 3]! - T[t]!, ey = T[t + 4]! - T[t + 1]!, ez = T[t + 5]! - T[t + 2]!;
  const fx = T[t + 6]! - T[t]!, fy = T[t + 7]! - T[t + 1]!, fz = T[t + 8]! - T[t + 2]!;
  return (ey * fz - ez * fy) * d[0]! + (ez * fx - ex * fz) * d[1]! + (ex * fy - ey * fx) * d[2]!;
}
