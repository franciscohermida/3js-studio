// Closed meshes as signed distance fields, and fields combined in order: sculpting by adding and cutting shapes
// (Houdini's VDB from Polygons and VDB Combine, Blender's Mesh to SDF Grid and SDF Grid Boolean).
//
// The side of a grid point is counted, not guessed: along each row of the grid the mesh's crossings are found exactly
// (its corners put on a grid of whole numbers, 2²⁶ to its longest side, and a row that meets an edge or a corner moved
// aside by less than anything, always the same way), so a closed mesh gives every point its right side however near
// the skin it lies, and faces that lie on the grid's own points do no harm. `signByFlood` is for the rest: open walls,
// piles of furniture, anything whose inside is only what the air can't reach.

import { BLOCK, SparseField, fieldFromKernel, kernelFieldOf, trianglesField } from "./field.ts";
import { Geometry } from "./geometry.ts";
import { triangleSoup } from "./growth.ts";
import { type KernelField, kernels } from "./kernels.ts";
import { type Snapped, round, snap } from "./snapped.ts";
import type { Box3, V3 } from "./vec.ts";

const CELLS = BLOCK ** 3;

/** A mesh with no inside: `open` edges have a face on one side only, `against` lie between faces wound against each other. */
export class NotClosedError extends Error {
  readonly open: number;
  readonly against: number;
  /** The middle of the first such edge. */
  readonly at: V3;
  constructor(open: number, against: number, at: V3, name = "the mesh") {
    const edges = (n: number) => `${n} edge${n === 1 ? "" : "s"}`;
    const why = [open ? `${edges(open)} with a face on one side only` : "", against ? `${edges(against)} between faces wound against each other` : ""].filter(Boolean).join(", and ");
    super(`${name} is not closed, so it has no inside: ${why}; the first at (${at.map((x) => Number(x.toPrecision(6))).join(", ")})`);
    this.name = "NotClosedError";
    this.open = open;
    this.against = against;
    this.at = at;
  }
}

/** Throws unless every edge is met as often one way as the other: what gives a mesh an inside. */
function mustBeClosed(s: Snapped) {
  const n = s.grid.length / 3;
  const uses = new Map<number, number>();
  const net = new Map<number, number>();
  const sides = (each: (a: number, b: number, key: number) => void) => {
    for (let t = 0; t < s.tris.length; t += 3)
      for (let e = 0; e < 3; e++) {
        const a = s.tris[t + e]!, b = s.tris[t + ((e + 1) % 3)]!;
        each(a, b, Math.min(a, b) * n + Math.max(a, b));
      }
  };
  sides((a, b, key) => {
    uses.set(key, (uses.get(key) ?? 0) + 1);
    net.set(key, (net.get(key) ?? 0) + (a < b ? 1 : -1));
  });
  let open = 0, against = 0;
  let at: V3 | undefined;
  sides((a, b, key) => {
    if (!net.get(key)) return;
    if (uses.get(key)! % 2) open++;
    else against++;
    net.set(key, 0); // counted once
    at ??= [0, 1, 2].map((k) => (s.at[a * 3 + k]! + s.at[b * 3 + k]!) / 2) as V3;
  });
  if (at) throw new NotClosedError(open, against, at);
}

/** What `crossing` found: where along X, and +1 where the row goes into the solid, −1 where it comes out. */
const hit = { x: 0, way: 0 };

/**
 * Where the row at (y, z) crosses a triangle. A row on an edge or a corner is taken a hair further along Y, and a hair of
 * that along Z.
 */
function crossing(s: Snapped, t: number, y: number, z: number): boolean {
  const { grid: g, at, tris } = s;
  const a = tris[t * 3]! * 3, b = tris[t * 3 + 1]! * 3, c = tris[t * 3 + 2]! * 3;
  // Which side of the edge p → q the point lies on, seen along X: twice the triangle's area, exact.
  const side = (p: number, q: number, y: number, z: number) => (g[q + 1]! - g[p + 1]!) * (z - g[p + 2]!) - (g[q + 2]! - g[p + 2]!) * (y - g[p + 1]!);
  const area = side(a, b, g[c + 1]!, g[c + 2]!);
  if (area === 0) return false;
  const within = (p: number, q: number, e: number) => (e !== 0 ? e > 0 : g[q + 2] !== g[p + 2] ? g[q + 2]! < g[p + 2]! : g[q + 1]! > g[p + 1]!) === area > 0;
  const ea = side(b, c, y, z);
  if (!within(b, c, ea)) return false;
  const eb = side(c, a, y, z);
  if (!within(c, a, eb)) return false;
  const ec = side(a, b, y, z);
  if (!within(a, b, ec)) return false;
  hit.x = (ea * at[a]! + eb * at[b]! + ec * at[c]!) / area;
  hit.way = area > 0 ? -1 : 1;
  return true;
}

/**
 * The mesh's separate solids, as triangle numbers: each shell wound outward with the shells wound inward that lie in it.
 * A shell wound inward that lies in none is a solid turned inside out, and counts as one.
 */
function solids(s: Snapped): number[][] {
  const parent = Uint32Array.from({ length: s.grid.length / 3 }, (_, i) => i);
  const root = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const join = (a: number, b: number) => {
    const p = root(a), q = root(b);
    parent[Math.max(p, q)] = Math.min(p, q);
  };
  const n = s.tris.length / 3;
  for (let t = 0; t < n; t++) {
    join(s.tris[t * 3]!, s.tris[t * 3 + 1]!);
    join(s.tris[t * 3 + 1]!, s.tris[t * 3 + 2]!);
  }
  const shells: { tris: number[]; volume: number; low: V3; high: V3 }[] = [];
  const of = new Map<number, number>();
  for (let t = 0; t < n; t++) {
    const r = root(s.tris[t * 3]!);
    let i = of.get(r);
    if (i === undefined) {
      of.set(r, (i = shells.length));
      shells.push({ tris: [], volume: 0, low: [Infinity, Infinity, Infinity], high: [-Infinity, -Infinity, -Infinity] });
    }
    const shell = shells[i]!;
    shell.tris.push(t);
    // From the mesh's own corner, so that far from the origin nothing is lost.
    const p = (c: number, k: number) => s.at[s.tris[t * 3 + c]! * 3 + k]! - s.min[k]!;
    shell.volume +=
      p(0, 0) * (p(1, 1) * p(2, 2) - p(1, 2) * p(2, 1)) + p(0, 1) * (p(1, 2) * p(2, 0) - p(1, 0) * p(2, 2)) + p(0, 2) * (p(1, 0) * p(2, 1) - p(1, 1) * p(2, 0));
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) {
        const g = s.grid[s.tris[t * 3 + c]! * 3 + k]!;
        shell.low[k] = Math.min(shell.low[k]!, g);
        shell.high[k] = Math.max(shell.high[k]!, g);
      }
  }
  const owner = shells.map((_, i) => i);
  shells.forEach((hollow, i) => {
    if (hollow.volume >= 0) return;
    const p = s.tris[hollow.tris[0]! * 3]! * 3;
    let best = Infinity;
    shells.forEach((outer, m) => {
      if (outer.volume <= -hollow.volume || outer.volume >= best) return;
      if ([0, 1, 2].some((k) => hollow.low[k]! < outer.low[k]! || hollow.high[k]! > outer.high[k]!)) return;
      let around = 0;
      for (const t of outer.tris) if (crossing(s, t, s.grid[p + 1]!, s.grid[p + 2]!) && hit.x < s.at[p]!) around += hit.way;
      if (around !== 0) {
        best = outer.volume;
        owner[i] = m;
      }
    });
  });
  const groups: number[][] = shells.map(() => []);
  shells.forEach((shell, i) => {
    for (const t of shell.tris) groups[owner[i]!]!.push(t);
  });
  return groups.filter((g) => g.length);
}

/** Turns the distance of every grid point in the solid under nought, and fills it where none was written. */
function fillInside(f: SparseField, s: Snapped, group: number[], clip?: Box3) {
  const v = f.voxel;
  const low: V3 = [Infinity, Infinity, Infinity];
  const high: V3 = [-Infinity, -Infinity, -Infinity];
  for (const t of group)
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) {
        const x = s.at[s.tris[t * 3 + c]! * 3 + k]!;
        if (x < low[k]!) low[k] = x;
        if (x > high[k]!) high[k] = x;
      }
  if (clip)
    for (let k = 0; k < 3; k++) {
      low[k] = Math.max(low[k]!, clip.min[k]!);
      high[k] = Math.min(high[k]!, clip.max[k]!);
    }
  const first = low.map((x) => Math.ceil(x / v));
  const last = high.map((x) => Math.floor(x / v));
  if ([0, 1, 2].some((k) => !(last[k]! >= first[k]!))) return;
  // The rows in whole numbers, and the first of them at or past one.
  const rows = (k: number) => Float64Array.from({ length: last[k]! - first[k]! + 1 }, (_, n) => round(((first[k]! + n) * v - s.min[k]!) * s.scale));
  const ys = rows(1), zs = rows(2);
  const past = (r: Float64Array, x: number) => {
    let lo = 0, hi = r.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (r[m]! < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const row: number[] = [], xs: number[] = [], ways: number[] = [];
  const g = s.grid;
  for (const t of group) {
    const a = s.tris[t * 3]! * 3, b = s.tris[t * 3 + 1]! * 3, c = s.tris[t * 3 + 2]! * 3;
    const y0 = past(ys, Math.min(g[a + 1]!, g[b + 1]!, g[c + 1]!)), y1 = past(ys, Math.max(g[a + 1]!, g[b + 1]!, g[c + 1]!) + 1);
    const z0 = past(zs, Math.min(g[a + 2]!, g[b + 2]!, g[c + 2]!)), z1 = past(zs, Math.max(g[a + 2]!, g[b + 2]!, g[c + 2]!) + 1);
    for (let z = z0; z < z1; z++)
      for (let y = y0; y < y1; y++)
        if (crossing(s, t, ys[y]!, zs[z]!)) {
          row.push(z * ys.length + y);
          xs.push(hit.x);
          ways.push(hit.way);
        }
  }
  const order = Uint32Array.from(row, (_, i) => i).sort((a, b) => row[a]! - row[b]! || xs[a]! - xs[b]!);
  const background = Math.fround(f.background);
  const least = v * 1e-6;
  let at = -1, around = 0, entered = 0;
  for (const h of order) {
    const r = row[h]!, x = xs[h]!;
    if (r !== at) (at = r), (around = 0);
    const was = around;
    around += ways[h]!;
    if (was === 0) entered = x;
    if (was === 0 || around !== 0) continue;
    const from = Math.max(Math.floor(entered / v) + 1, first[0]!);
    const to = Math.min(Math.ceil(x / v) - 1, last[0]!);
    const j = first[1]! + (r % ys.length), k = first[2]! + Math.floor(r / ys.length);
    for (let i = from; i <= to; i++) f.set(i, j, k, -Math.max(Math.min(f.get(i, j, k), background), least));
  }
}

export interface SolidFieldOptions {
  voxel: number;
  /** Voxels of exact distance either side of the skin; past them the field holds ± that distance. Default 3. */
  band?: number;
  /** Only this box is filled; a solid that runs past it is closed there by the grid. */
  clip?: Box3;
}

const checked = (what: string, voxel: number, band: number) => {
  if (!(voxel > 0 && voxel < Infinity)) throw new Error(`${what}: the voxel must be above 0`);
  if (!(band > 0 && band < Infinity)) throw new Error(`${what}: the band must be above 0`);
};

/**
 * Signed distance to a closed mesh (a geometry's polygons, or nine numbers a triangle), under nought inside. Shells that
 * overlap make one solid; a shell wound inward is a hollow in the solid it lies in, and a solid may stand in the hollow.
 * Which way the whole is wound doesn't matter. A mesh that isn't closed throws a `NotClosedError`, which says how many
 * edges are open and where the first is. One shell that passes through itself has the right side everywhere, but inside it
 * the distance is to the nearest of its faces, buried ones too.
 */
export function solidField(mesh: Geometry | ArrayLike<number>, o: SolidFieldOptions): SparseField {
  const soup = mesh instanceof Geometry ? triangleSoup(mesh) : mesh;
  const band = o.band ?? 3;
  checked("solidField", o.voxel, band);
  const make = kernels()?.sdfSolidField;
  if (make) {
    const made = make(Float64Array.from(soup), o.voxel, band, o.clip ? Float64Array.from([...o.clip.min, ...o.clip.max]) : new Float64Array());
    try {
      if (made.open || made.against) throw new NotClosedError(made.open, made.against, [...made.at] as V3);
      return fieldFromKernel(made.take()!);
    } finally {
      made.free();
    }
  }
  const s = snap(soup);
  if (!s) return new SparseField(o.voxel, band * o.voxel);
  mustBeClosed(s);
  let out: SparseField | undefined;
  for (const group of solids(s)) {
    const own = new Float64Array(group.length * 9);
    group.forEach((t, n) => {
      for (let i = 0; i < 9; i++) own[n * 9 + i] = soup[s.from[t]! * 9 + i]!;
    });
    const f = trianglesField(own, { voxel: o.voxel, band, clip: o.clip });
    fillInside(f, s, group, o.clip);
    if (!out) out = f;
    else
      for (const [bi, bj, bk, b] of f.eachBlock()) {
        const all = out.block(bi, bj, bk, true)!;
        for (let i = 0; i < CELLS; i++) if (b[i]! < all[i]!) all[i] = b[i]!;
      }
  }
  return out ?? new SparseField(o.voxel, band * o.voxel);
}

/** What a solid does to those before it: put on, cut out, or only what both hold kept. */
export type CombineOp = "add" | "cut" | "cross";
const OPS: readonly CombineOp[] = ["add", "cut", "cross"];

export interface CombineOptions {
  /** Default `add`. */
  op?: CombineOp;
  /** How far the two run together where their skins meet, in metres: 0 a sharp edge. Default 0. */
  soft?: number;
}

/** The larger of two, run together over `k` where they are near each other: a quadratic smooth maximum. */
const smoothMax = (a: number, b: number, k: number) => {
  if (k <= 0) return Math.max(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (a - b) / (2 * k)));
  return b + (a - b) * h + k * h * (1 - h);
};

/**
 * `b` put on `a`, cut out of it or crossed with it (both signed distances on one grid), into a new field: neither is
 * changed. The result reaches as far as the shorter of the two and is right to `soft` short of that, so a softness wider
 * than either reaches throws. For several in a row, `combineSolids` gives each the reach it needs.
 */
export function combineFields(a: SparseField, b: SparseField, o: CombineOptions = {}): SparseField {
  const op = o.op ?? "add";
  const soft = Math.max(0, o.soft ?? 0);
  if (!OPS.includes(op)) throw new Error(`combineFields: "${op}" is not add, cut or cross`);
  if (Math.abs(a.voxel - b.voxel) > a.voxel * 1e-9) throw new Error(`combineFields: the two are on different grids, voxels of ${a.voxel} and ${b.voxel}: make both with one voxel size`);
  const farA = Math.fround(a.background), farB = Math.fround(b.background);
  const far = Math.min(farA, farB);
  // A thousandth over, for a band that is the softness itself, rounded to 32 bits.
  if (soft > far * 1.001) throw new Error(`combineFields: a softness of ${soft} is wider than the fields reach (${Number(far.toPrecision(4))}, ${Number((far / a.voxel).toPrecision(3))} voxels): give them a wider band`);
  const k = kernels();
  if (k?.sdfCombineFields) {
    const x = kernelFieldOf(k, a);
    let y: { field: KernelField; temporary: boolean } | undefined;
    try {
      y = kernelFieldOf(k, b);
      return fieldFromKernel(k.sdfCombineFields(x.field, y.field, OPS.indexOf(op), soft));
    } finally {
      if (x.temporary) x.field.free();
      if (y?.temporary) y.field.free();
    }
  }
  const out = new SparseField(a.voxel, far);
  // Both as solids to cut (a sum is the cut of their opposites), so that one rule serves all three. A distance held at
  // its field's reach is only known to be further, and takes no part in the run together.
  const sa = op === "add" ? -1 : 1, sb = op === "cross" ? 1 : -1;
  const cells = new Float32Array(CELLS);
  const both = (key: number, ba: Float32Array | undefined, bb: Float32Array | undefined) => {
    let empty = true;
    for (let i = 0; i < CELLS; i++) {
      const x = sa * (ba ? ba[i]! : farA), y = sb * (bb ? bb[i]! : farB);
      const d = x <= -farA ? y : y <= -farB ? x : x >= farA || y >= farB ? Math.max(x, y) : smoothMax(x, y, soft);
      cells[i] = Math.max(-far, Math.min(far, sa * d));
      if (cells[i] !== far) empty = false;
    }
    if (!empty) out.blocks.set(key, cells.slice());
  };
  const A = a.blocks, B = b.blocks;
  for (const [key, ba] of A) both(key, ba, B.get(key));
  if (op === "add") for (const [key, bb] of B) if (!A.has(key)) both(key, undefined, bb);
  return out;
}

/** The same field held at a shorter reach, in metres; blocks left with nothing in them are dropped. */
export function narrowField(f: SparseField, reach: number): SparseField {
  const k = kernels();
  if (k?.sdfNarrowField) {
    const x = kernelFieldOf(k, f);
    try {
      return fieldFromKernel(k.sdfNarrowField(x.field, reach));
    } finally {
      if (x.temporary) x.field.free();
    }
  }
  const far = Math.fround(reach);
  const out = new SparseField(f.voxel, far);
  for (const [key, b] of f.blocks) {
    const cells = b.map((x) => Math.max(-reach, Math.min(reach, x)));
    if (cells.some((x) => x !== far)) out.blocks.set(key, cells);
  }
  return out;
}

/** One solid of several: a closed mesh, or a signed field already made (land that lay there before). */
export type SolidPart = CombineOptions & ({ mesh: Geometry | ArrayLike<number>; field?: undefined } | { field: SparseField; mesh?: undefined }) & {
    /** What an error calls it. */
    name?: string;
  };

/**
 * Solids put on, cut out and crossed in the order given, as one signed distance that is right within `band` voxels of the
 * final skin. Each is worked out as far from its own skin as the softness of those after it needs. The first part starts
 * the solid, whatever its `op`; a part given as a `field` must reach as far as it needs itself, and is left as it was.
 */
export function combineSolids(parts: readonly SolidPart[], o: SolidFieldOptions): SparseField {
  const reach = (o.band ?? 3) * o.voxel;
  checked("combineSolids", o.voxel, o.band ?? 3);
  let need = reach;
  for (const p of parts.slice(1)) need += Math.max(0, p.soft ?? 0);
  let sum: SparseField | undefined;
  let ours = false;
  const drop = () => {
    if (ours) sum?.free();
  };
  try {
    parts.forEach((p, n) => {
      const name = p.name ?? `solid ${n + 1}`;
      let f: SparseField;
      try {
        f = p.field ?? solidField(p.mesh!, { voxel: o.voxel, band: need / o.voxel, clip: o.clip });
      } catch (error) {
        throw error instanceof NotClosedError ? new NotClosedError(error.open, error.against, error.at, name) : error;
      }
      if (!sum) {
        sum = f;
        ours = !p.field;
        return;
      }
      let next: SparseField;
      try {
        next = combineFields(sum, f, p);
      } catch (error) {
        throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (!p.field) f.free();
      }
      drop();
      sum = next;
      ours = true;
      need -= Math.max(0, p.soft ?? 0);
    });
    return sum ? narrowField(sum, Math.min(reach, sum.background)) : new SparseField(o.voxel, reach);
  } finally {
    drop();
  }
}
