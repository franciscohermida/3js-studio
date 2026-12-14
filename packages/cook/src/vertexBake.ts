// Per-vertex bakes over a cooked asset: what a game without textures needs from the light it
// can't trace finely enough itself. Occlusion from short rays against the asset alone, so it holds wherever the asset
// stands; edge convexity from the angles round each vertex; heights from each part's foot and the whole asset's. Each is
// one float a vertex, written as an attribute of the cooked geometry, for a material to read (an app's masters may pack
// them into their own attributes). Opt in: cookAsset doesn't run it, an app calls it on what cookAsset returned.
// A vertex's value spreads over every triangle it touches, so a part standing on a big face would darken nothing but its
// corners: the bake splits triangles where occlusion inside one strays from its corners' blend (`refine`, on by default),
// and the asset carries the vertices its grime needs.
import * as THREE from "three";
import { MeshBVH, SAH } from "three-mesh-bvh";
import type { CookedAsset } from "./cook.ts";

export interface VertexBakeOptions {
  /** Ambient occlusion: `occlusion`, 1 open to 0 closed in. On by default. */
  occlusion?: boolean;
  /** Rays a vertex (32): more is smoother and slower. */
  rays?: number;
  /** How far a ray looks, in metres: what counts as a crevice. By default a tenth of the asset's largest side. */
  distance?: number;
  /** Edge convexity: `edge`, 0.5 flat, toward 1 on outside edges and corners, toward 0 in creases. On by default. */
  edges?: boolean;
  /** Heights: `height` 0 at each part's foot to 1 at its top, `propHeight` the same over the whole asset. On by default. */
  heights?: boolean;
  /**
   * Only these geometries get the attributes; every one still occludes. The studio's views bake only the meshes whose
   * materials read them, with the whole scene round them.
   */
  only?: (geometry: THREE.BufferGeometry) => boolean;
  /**
   * Splits a geometry's triangles where occlusion changes across them, so a big flat face carries the shadow a part
   * standing on it casts instead of one value a corner (on by default; `false` keeps the geometry as it is). The new
   * vertices are added after the old ones, every attribute interpolated, and each triangle's pieces stay in its group.
   */
  refine?: boolean | RefineOptions;
}

export interface RefineOptions {
  /** How far occlusion inside a triangle may stray from its corners' blend before it is split (0.12). */
  tolerance?: number;
  /** No edge shorter than this (metres) is split. By default a third of `distance`. */
  minEdge?: number;
  /** Splits of a triangle into four, at most (6). */
  levels?: number;
  /** Triangles a geometry may grow to, at most: by default four times its own, and never under 2,000. */
  maxTriangles?: number;
}

/** What a bake reads of an asset: its meshes, its pieces at their pivots, its instance groups (a CookedAsset is one). */
export type BakeableAsset = Pick<CookedAsset, "meshes" | "pieces" | "instances"> | {
  meshes: { geometry: THREE.BufferGeometry }[];
  pieces: { pivot: THREE.Matrix4; meshes: { geometry: THREE.BufferGeometry }[] }[];
  instances: { geometry: THREE.BufferGeometry; matrices: THREE.Matrix4[] }[];
};

export interface VertexBakeReport {
  vertices: number;
  rays: number;
  ms: number;
  /** Triangles refining added, over every geometry baked. */
  added: number;
  /** Geometries whose refining stopped at `maxTriangles` before occlusion was smooth everywhere. */
  capped: number;
}

/** A geometry to bake and where it stands in the asset (its matrix into the asset's space). */
type Target = { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 };

/**
 * Bakes per-vertex attributes into an asset's cooked geometry, in place: its meshes, its pieces' (at their pivots) and
 * its instance groups' (once, at their first place, since their copies share the geometry). Rays see the whole asset.
 */
export function bakeVertexAttributes(asset: BakeableAsset, options: VertexBakeOptions = {}): VertexBakeReport {
  const started = performance.now();
  const has = (t: Target) => !!t.geometry.getAttribute("position");
  const own: Target[] = [
    ...asset.meshes.map((m) => ({ geometry: m.geometry, matrix: new THREE.Matrix4() })),
    ...asset.pieces.flatMap((p) => p.meshes.map((m) => ({ geometry: m.geometry, matrix: p.pivot.clone() }))),
  ].filter(has);
  const instanced = asset.instances.map((g) => ({ geometry: g.geometry, matrix: g.matrices[0]?.clone() ?? new THREE.Matrix4() })).filter(has);
  const targets = [...own, ...instanced].filter((t) => !options.only || options.only(t.geometry));
  // Every place an instance stands occludes, not only the first: the asset as it is assembled.
  const occluders: Target[] = [...own, ...asset.instances.flatMap((g) => g.matrices.map((m) => ({ geometry: g.geometry, matrix: m }))).filter(has)];
  const box = new THREE.Box3();
  for (const t of occluders) box.union(placedBox(t));
  const size = box.getSize(new THREE.Vector3());
  let vertices = 0;
  let rays = 0;
  let added = 0;
  let capped = 0;
  // SAH: slower to build, faster to trace, and a bake traces millions of rays.
  const bvh = options.occlusion === false ? null : new MeshBVH(merged(occluders), { strategy: SAH });
  const distance = options.distance ?? Math.max(size.x, size.y, size.z) / 10;
  const count = Math.max(1, Math.round(options.rays ?? 32));
  const refining = options.refine === false ? null : options.refine === true || options.refine === undefined ? {} : options.refine;
  for (const t of targets) {
    if (!t.geometry.getAttribute("normal")) t.geometry.computeVertexNormals();
    if (bvh) {
      const probe = new Probe(t, bvh, distance, count);
      // Inside a triangle occlusion is only tested, never kept: half the rays do.
      const tester = new Probe(t, bvh, distance, Math.max(8, Math.round(count / 2)));
      const result = refining && refinable(t.geometry) ? refine(t, probe, tester, distance, refining, options.edges !== false) : null;
      if (result) {
        added += result.added;
        if (result.capped) capped++;
      }
      const values = result?.values ?? Float32Array.from({ length: t.geometry.getAttribute("position").count }, (_, v) => probe.vertex(v));
      fillBuried(values, t.geometry);
      t.geometry.setAttribute("occlusion", new THREE.BufferAttribute(values, 1));
      rays += probe.rays + tester.rays;
    }
    const position = t.geometry.getAttribute("position");
    vertices += position.count;
    if (options.edges !== false) t.geometry.setAttribute("edge", new THREE.BufferAttribute(convexity(t.geometry), 1));
    if (options.heights !== false) heights(t, box);
  }
  bvh?.geometry.dispose();
  return { vertices, rays, ms: performance.now() - started, added, capped };
}

function placedBox(t: Target): THREE.Box3 {
  t.geometry.computeBoundingBox();
  return t.geometry.boundingBox!.clone().applyMatrix4(t.matrix);
}

/** The occluders as one triangle soup in the asset's space, for one BVH. */
function merged(occluders: Target[]): THREE.BufferGeometry {
  const parts: Float32Array[] = [];
  const p = new THREE.Vector3();
  for (const { geometry, matrix } of occluders) {
    const position = geometry.getAttribute("position");
    const index = geometry.index;
    const n = index ? index.count : position.count;
    const out = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      p.fromBufferAttribute(position, index ? index.getX(k) : k).applyMatrix4(matrix);
      out.set([p.x, p.y, p.z], 3 * k);
    }
    parts.push(out);
  }
  const all = new Float32Array(parts.reduce((s, a) => s + a.length, 0));
  let at = 0;
  for (const a of parts) {
    all.set(a, at);
    at += a.length;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(all, 3));
  return geometry;
}

/** Directions over the hemisphere about +Z, cosine-weighted, the same for every vertex (a bake is repeatable). */
function hemisphere(count: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < count; k++) {
    const r = Math.sqrt((k + 0.5) / count);
    const a = k * golden;
    out.push(new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), Math.sqrt(Math.max(0, 1 - r * r))));
  }
  return out;
}

/**
 * `occlusion` at points of one target's surface: the share of rays that leave without meeting the asset within reach,
 * or NaN at a point buried inside another part.
 */
class Probe {
  rays = 0;
  readonly #directions: THREE.Vector3[];
  readonly #normalMatrix: THREE.Matrix3;
  readonly #ray = new THREE.Ray();
  readonly #p = new THREE.Vector3();
  readonly #n = new THREE.Vector3();
  readonly #basis = new THREE.Quaternion();
  readonly #up = new THREE.Vector3(0, 0, 1);
  // Off the surface by a little of the reach, so a ray doesn't meet the face it leaves from.
  readonly #lift: number;

  readonly target: Target;
  readonly bvh: MeshBVH;
  readonly distance: number;

  constructor(target: Target, bvh: MeshBVH, distance: number, count: number) {
    this.target = target;
    this.bvh = bvh;
    this.distance = distance;
    this.#directions = hemisphere(count);
    this.#normalMatrix = new THREE.Matrix3().getNormalMatrix(target.matrix);
    this.#lift = distance * 1e-3;
  }

  /** At a vertex of the target's geometry as it is now. */
  vertex(v: number): number {
    const g = this.target.geometry;
    return this.at(this.#p.fromBufferAttribute(g.getAttribute("position"), v), this.#n.fromBufferAttribute(g.getAttribute("normal"), v));
  }

  /** At a point and normal in the geometry's own space (both are overwritten). */
  at(point: THREE.Vector3, normal: THREE.Vector3): number {
    point.applyMatrix4(this.target.matrix);
    normal.applyMatrix3(this.#normalMatrix).normalize();
    this.#basis.setFromUnitVectors(this.#up, normal);
    let open = 0;
    let inside = 0;
    for (const d of this.#directions) {
      this.#ray.origin.copy(point).addScaledVector(normal, this.#lift);
      this.#ray.direction.copy(d).applyQuaternion(this.#basis);
      const hit = this.bvh.raycastFirst(this.#ray, THREE.DoubleSide, 0, this.distance);
      if (!hit) open++;
      else if (hit.face && hit.face.normal.dot(this.#ray.direction) > 0) inside++;
    }
    this.rays += this.#directions.length;
    // Most rays meeting a face from behind: the point is inside another part (a panel's face under a label sunk into
    // it), never seen. NaN, filled from its neighbours later, so the 0 it would read doesn't spread over what is seen.
    return inside > this.#directions.length / 2 ? NaN : open / this.#directions.length;
  }
}

/** Whether refining can interpolate every attribute: not a skinned or morphed geometry. */
function refinable(g: THREE.BufferGeometry): boolean {
  return !g.getAttribute("skinIndex") && !Object.keys(g.morphAttributes).length;
}

/** An attribute read into a growable list, with what it takes to write it back. */
interface Column {
  name: string;
  size: number;
  normalized: boolean;
  make: (n: number) => THREE.TypedArray;
  integer: boolean;
  data: number[];
}

function column(name: string, a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Column {
  const array = a.array as THREE.TypedArray;
  const Ctor = array.constructor as new (n: number) => THREE.TypedArray;
  const integer = !(array instanceof Float32Array || array instanceof Float64Array) && !a.normalized;
  const data: number[] = [];
  for (let v = 0; v < a.count; v++) for (let c = 0; c < a.itemSize; c++) data.push(a.getComponent(v, c));
  return { name, size: a.itemSize, normalized: a.normalized, make: (n) => new Ctor(n), integer, data };
}

/**
 * Splits the target's triangles where occlusion inside one strays from the blend of its corners (`toSplit` says which
 * edges), level by level; a neighbour splits along a shared edge too, so no crack opens. Edges are matched by position, so a hard edge's two sides (their own vertices, the same places) split
 * together. Returns occlusion at every vertex of the new geometry, written back in place.
 */
function refine(t: Target, probe: Probe, tester: Probe, distance: number, options: RefineOptions, edges: boolean): { values: Float32Array; added: number; capped: boolean } {
  const g = t.geometry;
  const tolerance = options.tolerance ?? 0.12;
  const minEdge = options.minEdge ?? distance / 3;
  const levels = options.levels ?? 6;
  const position = g.getAttribute("position");
  const own = position.count;
  const columns = Object.entries(g.attributes).map(([name, a]) => column(name, a));
  const pos = columns.find((c) => c.name === "position")!;
  const nor = columns.find((c) => c.name === "normal")!;
  const index: number[] = g.index ? Array.from(g.index.array as ArrayLike<number>) : Array.from({ length: own }, (_, k) => k);
  const firstTriangles = index.length / 3;
  const maxTriangles = options.maxTriangles ?? Math.max(4 * firstTriangles, 2000);
  // Each triangle's group, so its pieces stay in it.
  const groups = g.groups.map((gr) => ({ ...gr }));
  let groupOf: number[] = [];
  if (groups.length) {
    groupOf = Array.from({ length: firstTriangles }, () => -1);
    groups.forEach((gr, k) => {
      for (let tri = Math.floor(gr.start / 3); tri < Math.min(firstTriangles, Math.floor((gr.start + gr.count) / 3)); tri++) groupOf[tri] = k;
    });
  }
  const values: number[] = [];
  for (let v = 0; v < own; v++) values.push(probe.vertex(v));
  // Lengths in the asset's space: a piece scaled up is refined as it is seen.
  const scale = new THREE.Vector3().setFromMatrixScale(t.matrix);
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const n = new THREE.Vector3();
  const read = (c: Column, v: number, out: THREE.Vector3) => out.set(c.data[c.size * v]!, c.data[c.size * v + 1]!, c.data[c.size * v + 2]!);
  const length = (a: number, b: number) => read(pos, a, p).sub(read(pos, b, q)).multiply(scale).length();
  const place = (v: number) => `${pos.data[3 * v]!.toFixed(5)},${pos.data[3 * v + 1]!.toFixed(5)},${pos.data[3 * v + 2]!.toFixed(5)}`;
  const edgeKey = (a: number, b: number) => {
    const x = place(a);
    const y = place(b);
    return x < y ? `${x}|${y}` : `${y}|${x}`;
  };
  const pairKey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  /** Occlusion at a blend of vertices, along their blended normal. */
  const sample = (weights: [number, number][], by = probe) => {
    p.set(0, 0, 0);
    n.set(0, 0, 0);
    for (const [v, w] of weights) {
      p.addScaledVector(read(pos, v, q), w);
      n.addScaledVector(read(nor, v, q), w);
    }
    if (n.lengthSq() < 1e-20) n.set(0, 0, 1);
    return by.at(p, n);
  };
  const midSamples = new Map<string, number>();
  const midValue = (a: number, b: number) => {
    const key = pairKey(a, b);
    let value = midSamples.get(key);
    if (value === undefined) midSamples.set(key, (value = sample([[a, 0.5], [b, 0.5]])));
    return value;
  };
  const midVertex = new Map<string, number>();
  const split = (a: number, b: number) => {
    const key = pairKey(a, b);
    let v = midVertex.get(key);
    if (v !== undefined) return v;
    v = values.length;
    for (const c of columns) {
      const item: number[] = [];
      for (let k = 0; k < c.size; k++) item.push((c.data[c.size * a + k]! + c.data[c.size * b + k]!) / 2);
      if (c === nor || c.name === "tangent") {
        const l = Math.hypot(item[0]!, item[1]!, item[2]!) || 1;
        for (let k = 0; k < 3; k++) item[k]! /= l;
        if (c.name === "tangent" && c.size === 4) item[3] = c.data[c.size * a + 3]!;
      }
      c.data.push(...(c.integer ? item.map(Math.round) : item));
    }
    values.push(midValue(a, b));
    midVertex.set(key, v);
    return v;
  };
  /**
   * The edges of a triangle to split where occlusion inside it strays from its corners' blend: each edge whose midpoint
   * strays; else, when its centre or (on a triangle large against the rays' reach) a grid half a reach apart, up to 8
   * across, strays, its longest edge, since a small part standing in the middle of a big face darkens no corner and no
   * midpoint. Edges at or under `minEdge` are never split.
   */
  // `edge` at each vertex of the level being split, when it is baked.
  let convex: Float32Array | null = null;
  const toSplit = (a: number, b: number, c: number): [number, number][] => {
    const value = [values[a]!, values[b]!, values[c]!];
    const corners = [a, b, c];
    const sides: [number, number, number][] = [[a, b, length(a, b)], [b, c, length(b, c)], [c, a, length(c, a)]];
    const long = sides.filter(([, , l]) => l > minEdge);
    if (!long.length) return [];
    // `edge` changing along an edge (a slot's corner fanned out over a flat panel): split, so the crease's grime and the
    // corner's wear stay near it. Its new vertices on the flat read flat.
    const conv = convex;
    const creased = conv ? long.filter(([x, y]) => Math.abs(conv[x]! - conv[y]!) > tolerance) : [];
    // Shut in at every corner (inside a part, under another), or open at every corner of a triangle within the rays'
    // reach (anything darkening its middle would reach a corner too): nothing to find.
    const longest = sides.reduce((m, e) => (e[2] > m[2] ? e : m));
    const only = creased.map(([x, y]): [number, number] => [x, y]);
    if (value.every((v) => v < 0.03)) return only;
    if (value.every((v) => v > 0.97) && longest[2] < distance) return only;
    const out = long.filter(([x, y]) => creased.some(([cx, cy]) => cx === x && cy === y) || Math.abs(midValue(x, y) - (value[corners.indexOf(x)]! + value[corners.indexOf(y)]!) / 2) > tolerance);
    if (out.length) return out.map(([x, y]) => [x, y]);
    const inside = (wa: number, wb: number, wc: number) => Math.abs(sample([[a, wa], [b, wb], [c, wc]], tester) - (wa * value[0]! + wb * value[1]! + wc * value[2]!)) > tolerance;
    if (inside(1 / 3, 1 / 3, 1 / 3)) return [[longest[0], longest[1]]];
    const across = Math.min(8, Math.ceil(longest[2] / (distance / 2)));
    for (let i = 0; i <= across; i++) {
      for (let j = 0; i + j <= across; j++) {
        const k = across - i - j;
        // Corners and edges' midpoints are tested already.
        if (i === across || j === across || k === across || (2 * i === across && 2 * j === across) || (2 * j === across && 2 * k === across) || (2 * i === across && 2 * k === across)) continue;
        if (inside(i / across, j / across, k / across)) return [[longest[0], longest[1]]];
      }
    }
    return [];
  };
  let tris = index;
  let capped = false;
  for (let level = 0; level < levels; level++) {
    if (edges) convex = convexityOf(pos.data, tris, values.length);
    const marked = new Set<string>();
    for (let k = 0; k < tris.length; k += 3) {
      const a = tris[k]!;
      const b = tris[k + 1]!;
      const c = tris[k + 2]!;
      for (const [x, y] of toSplit(a, b, c)) marked.add(edgeKey(x, y));
    }
    if (!marked.size) break;
    const pieces = (a: number, b: number, c: number) => [marked.has(edgeKey(a, b)), marked.has(edgeKey(b, c)), marked.has(edgeKey(c, a))].filter(Boolean).length + 1;
    let next = 0;
    for (let k = 0; k < tris.length; k += 3) next += pieces(tris[k]!, tris[k + 1]!, tris[k + 2]!);
    if (next > maxTriangles) {
      capped = true;
      break;
    }
    const out: number[] = [];
    const outGroup: number[] = [];
    for (let k = 0; k < tris.length; k += 3) {
      const a = tris[k]!;
      const b = tris[k + 1]!;
      const c = tris[k + 2]!;
      const ab = marked.has(edgeKey(a, b)) ? split(a, b) : -1;
      const bc = marked.has(edgeKey(b, c)) ? split(b, c) : -1;
      const ca = marked.has(edgeKey(c, a)) ? split(c, a) : -1;
      const before = out.length;
      // Turned so the split edges come first, the winding kept.
      const cases: [number, number, number, number, number, number][] = [
        [a, b, c, ab, bc, ca],
        [b, c, a, bc, ca, ab],
        [c, a, b, ca, ab, bc],
      ];
      const marks = (ab >= 0 ? 1 : 0) + (bc >= 0 ? 1 : 0) + (ca >= 0 ? 1 : 0);
      if (marks === 0) out.push(a, b, c);
      else if (marks === 3) out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
      else if (marks === 1) {
        const [x, y, z, xy] = cases.find(([, , , m]) => m >= 0)!;
        out.push(x, xy, z, xy, y, z);
      } else {
        // Two: the edge left whole is z–x; x–y and y–z split.
        const [x, y, z, xy, yz] = cases.find(([, , , m1, m2]) => m1 >= 0 && m2 >= 0)!;
        out.push(xy, y, yz);
        // The quad x, xy, yz, z cut along its shorter diagonal.
        if (length(x, yz) <= length(xy, z)) out.push(x, xy, yz, x, yz, z);
        else out.push(x, xy, z, xy, yz, z);
      }
      if (groupOf.length) for (let j = before; j < out.length; j += 3) outGroup.push(groupOf[k / 3]!);
    }
    tris = out;
    if (groupOf.length) groupOf = outGroup;
  }
  const added = tris.length / 3 - firstTriangles;
  if (!added) return { values: Float32Array.from(values), added: 0, capped };
  for (const c of columns) {
    const array = c.make(c.data.length);
    array.set(c.data);
    g.setAttribute(c.name, new THREE.BufferAttribute(array, c.size, c.normalized));
  }
  const count = values.length;
  g.setIndex(count > 65535 ? new THREE.Uint32BufferAttribute(tris, 1) : new THREE.Uint16BufferAttribute(tris, 1));
  if (groups.length) {
    g.clearGroups();
    // Pieces kept their triangle's place, so a group's triangles are still one run.
    let start = 0;
    while (start < groupOf.length) {
      let end = start;
      while (end < groupOf.length && groupOf[end] === groupOf[start]) end++;
      const gr = groups[groupOf[start]!];
      if (gr) g.addGroup(start * 3, (end - start) * 3, gr.materialIndex);
      start = end;
    }
  }
  g.boundingBox = null;
  g.boundingSphere = null;
  // A bounds tree built on the old index (three-mesh-bvh's, as the studio's views keep for picking) would pick wrong.
  const tree = g as THREE.BufferGeometry & { boundsTree?: { geometry?: unknown } };
  if (tree.boundsTree) tree.boundsTree = undefined;
  // The vertices the geometry had before (a view's Vertex snap takes only those).
  g.userData.ownVertices = Math.min(own, (g.userData.ownVertices as number | undefined) ?? own);
  return { values: Float32Array.from(values), added, capped };
}

/**
 * Occlusion at the vertices buried inside another part (NaN from the probe), filled from their neighbours outward, as a
 * texture bake pads its charts: a face under a label shows nothing, and its 0 would have spread over the panel round
 * the label through the triangles it shares with it. A vertex no unburied one reaches reads 0.
 */
function fillBuried(values: Float32Array, geometry: THREE.BufferGeometry): void {
  if (!values.some(Number.isNaN)) return;
  const position = geometry.getAttribute("position");
  const welded = weld(position);
  const index = geometry.index;
  const n = index ? index.count : position.count;
  const at = (k: number) => welded[index ? index.getX(k) : k]!;
  const neighbours = new Map<number, Set<number>>();
  for (let k = 0; k + 2 < n; k += 3) {
    const ids = [at(k), at(k + 1), at(k + 2)];
    for (let j = 0; j < 3; j++) {
      const set = neighbours.get(ids[j]!) ?? neighbours.set(ids[j]!, new Set()).get(ids[j]!)!;
      set.add(ids[(j + 1) % 3]!);
      set.add(ids[(j + 2) % 3]!);
    }
  }
  // A place's value: its unburied vertices' mean (a hard edge's two sides at one point).
  const sum = new Map<number, [number, number]>();
  for (let v = 0; v < values.length; v++) {
    if (Number.isNaN(values[v]!)) continue;
    const s = sum.get(welded[v]!) ?? [0, 0];
    sum.set(welded[v]!, [s[0] + values[v]!, s[1] + 1]);
  }
  const value = new Map<number, number>([...sum].map(([id, [total, count]]) => [id, total / count]));
  let front = [...value.keys()];
  while (front.length) {
    const next = new Map<number, [number, number]>();
    for (const id of front) {
      for (const w of neighbours.get(id) ?? []) {
        if (value.has(w)) continue;
        const s = next.get(w) ?? [0, 0];
        next.set(w, [s[0] + value.get(id)!, s[1] + 1]);
      }
    }
    for (const [id, [total, count]] of next) value.set(id, total / count);
    front = [...next.keys()];
  }
  for (let v = 0; v < values.length; v++) if (Number.isNaN(values[v]!)) values[v] = value.get(welded[v]!) ?? 0;
}

/** Each vertex's welded id: vertices at one position (a hard edge's split normals, a UV seam) are one point here. */
function weld(position: { count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number }): Int32Array {
  const ids = new Int32Array(position.count);
  const seen = new Map<string, number>();
  for (let v = 0; v < position.count; v++) {
    const key = `${position.getX(v).toFixed(5)},${position.getY(v).toFixed(5)},${position.getZ(v).toFixed(5)}`;
    let id = seen.get(key);
    if (id === undefined) seen.set(key, (id = v));
    ids[v] = id;
  }
  return ids;
}

/** `edge` for a geometry as it is. */
function convexity(geometry: THREE.BufferGeometry): Float32Array {
  const position = geometry.getAttribute("position");
  const xyz: number[] = [];
  for (let v = 0; v < position.count; v++) xyz.push(position.getX(v), position.getY(v), position.getZ(v));
  const index = geometry.index;
  const tris = index ? Array.from(index.array as ArrayLike<number>) : Array.from({ length: position.count }, (_, k) => k);
  return convexityOf(xyz, tris, position.count);
}

/**
 * `edge`: how far a vertex's neighbours fall below the plane of its averaged normal, the welded mesh's (so a hard edge
 * counts): 0.5 flat, above on an outside edge or corner, below in a crease. Averaged over the vertex's neighbours, as
 * the cosine of the angle each makes with the plane. Positions as x, y, z a vertex; triangles as three vertices each.
 */
function convexityOf(xyz: ArrayLike<number>, tris: ArrayLike<number>, count: number): Float32Array {
  const position = { count, getX: (i: number) => xyz[3 * i]!, getY: (i: number) => xyz[3 * i + 1]!, getZ: (i: number) => xyz[3 * i + 2]! };
  const welded = weld(position);
  const read = (i: number, out: THREE.Vector3) => out.set(xyz[3 * i]!, xyz[3 * i + 1]!, xyz[3 * i + 2]!);
  // The welded mesh's normals, area-weighted, and its neighbours.
  const normals = new Map<number, THREE.Vector3>();
  const neighbours = new Map<number, Set<number>>();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const face = new THREE.Vector3();
  for (let k = 0; k + 2 < tris.length; k += 3) {
    const ids = [welded[tris[k]!]!, welded[tris[k + 1]!]!, welded[tris[k + 2]!]!];
    read(ids[0]!, a);
    read(ids[1]!, b);
    read(ids[2]!, c);
    face.copy(b).sub(a).cross(c.clone().sub(a));
    for (let j = 0; j < 3; j++) {
      const id = ids[j]!;
      (normals.get(id) ?? normals.set(id, new THREE.Vector3()).get(id)!).add(face);
      const set = neighbours.get(id) ?? neighbours.set(id, new Set()).get(id)!;
      set.add(ids[(j + 1) % 3]!);
      set.add(ids[(j + 2) % 3]!);
    }
  }
  const value = new Map<number, number>();
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  for (const [id, set] of neighbours) {
    const n = normals.get(id)!.normalize();
    read(id, p);
    let sum = 0;
    for (const w of set) {
      read(w, q).sub(p);
      const length = q.length();
      if (length > 0) sum += -q.dot(n) / length;
    }
    value.set(id, 0.5 + 0.5 * (set.size ? sum / set.size : 0));
  }
  const out = new Float32Array(count);
  for (let v = 0; v < count; v++) out[v] = value.get(welded[v]!) ?? 0.5;
  return out;
}

/** `height` from each part's foot to its top, and `propHeight` over the whole asset (three's Y up). */
function heights(t: Target, asset: THREE.Box3) {
  const position = t.geometry.getAttribute("position");
  const own = placedBox(t);
  const height = new Float32Array(position.count);
  const prop = new Float32Array(position.count);
  const p = new THREE.Vector3();
  const span = (lo: number, hi: number, y: number) => (hi - lo > 1e-9 ? (y - lo) / (hi - lo) : 0);
  for (let v = 0; v < position.count; v++) {
    p.fromBufferAttribute(position, v).applyMatrix4(t.matrix);
    height[v] = span(own.min.y, own.max.y, p.y);
    prop[v] = span(asset.min.y, asset.max.y, p.y);
  }
  t.geometry.setAttribute("height", new THREE.BufferAttribute(height, 1));
  t.geometry.setAttribute("propHeight", new THREE.BufferAttribute(prop, 1));
}
