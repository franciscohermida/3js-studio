// Editable Poly's selection tools, as Max's Selection rollout has them: Grow and Shrink at every
// level, Loop and Ring on edges, converting a selection between levels (Ctrl+click a level; with
// Shift too, only what is wholly enclosed), and soft selection's falloff. Pure functions of the
// mesh, its topology and a selection of indices at a level.
import type { PolyMesh } from "@3js-studio/scene";

import { borderOf, elementOf, type PolyLevel, type Topology } from "./mesh.ts";

type Sel = Set<number>;

/** How many parts a level has. */
export function countAt(mesh: PolyMesh, t: Topology, level: PolyLevel): number {
  return level === "vertex" ? mesh.positions.length / 3 : level === "edge" || level === "border" ? t.edges.length : mesh.polygons.length;
}

const isOpen = (t: Topology, e: number) => t.edgePolygons[e]!.length === 1;

/** Every part at a level; a Border level takes only open edges. */
export function allAt(mesh: PolyMesh, t: Topology, level: PolyLevel): Sel {
  const out = new Set<number>();
  for (let k = 0; k < countAt(mesh, t, level); k++) if (level !== "border" || isOpen(t, k)) out.add(k);
  return out;
}

export function invertAt(mesh: PolyMesh, t: Topology, level: PolyLevel, sel: Sel): Sel {
  return new Set([...allAt(mesh, t, level)].filter((k) => !sel.has(k)));
}

/** The edges at each vertex. */
function vertexEdges(mesh: PolyMesh, t: Topology): number[][] {
  const out: number[][] = Array.from({ length: mesh.positions.length / 3 }, () => []);
  t.edges.forEach(([a, b], e) => (out[a]!.push(e), out[b]!.push(e)));
  return out;
}

const vertexEdgeCache = new WeakMap<Topology, number[][]>();
function edgesAt(mesh: PolyMesh, t: Topology): number[][] {
  let v = vertexEdgeCache.get(t);
  if (!v) vertexEdgeCache.set(t, (v = vertexEdges(mesh, t)));
  return v;
}

/** The vertices a selection touches. */
export function verticesOfSelection(mesh: PolyMesh, t: Topology, level: PolyLevel, sel: Sel): Sel {
  const out = new Set<number>();
  for (const k of sel) {
    if (level === "vertex") out.add(k);
    else if (level === "edge" || level === "border") for (const v of t.edges[k] ?? []) out.add(v);
    else for (const v of mesh.polygons[k] ?? []) out.add(v);
  }
  return out;
}

/**
 * The selection at another level: what touches it (Max's Ctrl+click on a level), or with
 * `enclosed` only what lies wholly within it (Ctrl+Shift+click).
 */
export function convertSelection(mesh: PolyMesh, t: Topology, from: PolyLevel, to: PolyLevel, sel: Sel, enclosed = false): Sel {
  if (from === to) return new Set(sel);
  const verts = verticesOfSelection(mesh, t, from, sel);
  // Polygons and edges a polygon selection holds are enclosed by its polygons, not only its vertices.
  const polys = from === "polygon" || from === "element" ? sel : null;
  const out = new Set<number>();
  if (to === "vertex") return verts;
  if (to === "edge" || to === "border") {
    t.edges.forEach(([a, b], e) => {
      if (to === "border" && !isOpen(t, e)) return;
      const inside = polys ? (enclosed ? t.edgePolygons[e]!.every((p) => polys.has(p)) : t.edgePolygons[e]!.some((p) => polys.has(p))) : enclosed ? verts.has(a) && verts.has(b) : verts.has(a) || verts.has(b);
      if (inside) out.add(e);
    });
    return to === "border" ? wholeOf(out, (e) => borderOf(t, e)) : out;
  }
  mesh.polygons.forEach((poly, p) => {
    if (enclosed ? poly.every((v) => verts.has(v)) : poly.some((v) => verts.has(v))) out.add(p);
  });
  return to === "element" ? wholeOf(out, (p) => elementOf(mesh, t, p)) : out;
}

/** Every part's whole (its border, its element), each whole walked once however many of its parts are in. */
export function wholeOf(parts: Iterable<number>, whole: (k: number) => number[]): Set<number> {
  const out = new Set<number>();
  for (const k of parts) if (!out.has(k)) for (const j of whole(k)) out.add(j);
  return out;
}

/** Max's Grow: the selection and everything that shares a vertex with it. */
export function grow(mesh: PolyMesh, t: Topology, level: PolyLevel, sel: Sel): Sel {
  if (level === "vertex") {
    const out = new Set(sel);
    const at = edgesAt(mesh, t);
    for (const v of sel) for (const e of at[v]!) for (const w of t.edges[e]!) out.add(w);
    return out;
  }
  const verts = verticesOfSelection(mesh, t, level, sel);
  const out = convertSelection(mesh, t, "vertex", level, verts);
  for (const k of sel) out.add(k);
  return out;
}

/** Max's Shrink: the selection less its outer row (what shares a vertex with something unselected). */
export function shrink(mesh: PolyMesh, t: Topology, level: PolyLevel, sel: Sel): Sel {
  const outside = invertAt(mesh, t, level, sel);
  const touched = verticesOfSelection(mesh, t, level, outside);
  if (level === "vertex") {
    const at = edgesAt(mesh, t);
    return new Set([...sel].filter((v) => at[v]!.every((e) => t.edges[e]!.every((w) => sel.has(w)))));
  }
  return new Set([...sel].filter((k) => [...verticesOfSelection(mesh, t, level, new Set([k]))].every((v) => !touched.has(v))));
}

/** The edge across a quad from edge `e`, in polygon `p`; -1 when `p` isn't a quad. */
function opposite(t: Topology, p: number, e: number): number {
  const edges = t.polygonEdges[p]!;
  if (edges.length !== 4) return -1;
  return edges[(edges.indexOf(e) + 2) % 4]!;
}

/** Max's Ring: edges parallel to the selected ones, across quads, until the ring closes or meets a non-quad. */
export function ring(mesh: PolyMesh, t: Topology, sel: Sel): Sel {
  const out = new Set(sel);
  for (const start of sel) {
    for (const firstPoly of t.edgePolygons[start]!) {
      let e = start;
      let p = firstPoly;
      for (let guard = 0; guard < t.edges.length; guard++) {
        const next = opposite(t, p, e);
        // A non-quad ends the ring; an edge already in it means the ring has closed.
        if (next < 0 || out.has(next)) break;
        out.add(next);
        const across = t.edgePolygons[next]!.find((q) => q !== p);
        if (across === undefined) break;
        [e, p] = [next, across];
      }
    }
  }
  return out;
}

/**
 * Max's Loop: edges continuing the selected ones end to end, through vertices with four edges,
 * taking at each the edge that shares no polygon with the one arriving; along a border, the border.
 */
export function loop(mesh: PolyMesh, t: Topology, sel: Sel): Sel {
  const at = edgesAt(mesh, t);
  const out = new Set(sel);
  const shares = (a: number, b: number) => t.edgePolygons[a]!.some((p) => t.edgePolygons[b]!.includes(p));
  for (const start of sel) {
    for (const end of t.edges[start]!) {
      let e = start;
      let v = end;
      for (let guard = 0; guard < t.edges.length; guard++) {
        const around = at[v]!.filter((x) => x !== e);
        let next: number | undefined;
        if (isOpen(t, e)) {
          // Along a border: the other open edge at this vertex, when there is exactly one.
          const open = around.filter((x) => isOpen(t, x));
          next = open.length === 1 ? open[0] : undefined;
        } else if (at[v]!.length === 4) next = around.find((x) => !shares(x, e));
        if (next === undefined || out.has(next)) break;
        out.add(next);
        const [a, b] = t.edges[next]!;
        v = a === v ? b : a;
        e = next;
      }
    }
  }
  return out;
}

/**
 * Max's soft-selection curve (the SDK's AffectRegionFunction): 1 at the selection, 0 at Falloff,
 * Pinch sharpening the tip and Bubble swelling the shoulder.
 */
export function affectRegion(distance: number, falloff: number, pinch: number, bubble: number): number {
  if (distance > falloff || falloff <= 0) return 0;
  const u = (falloff - distance) / falloff;
  const u2 = u * u;
  const s = 1 - u;
  return (3 * u * bubble * s + 3 * u2 * (1 - pinch)) * s + u * u2;
}

export interface SoftSettings {
  falloff: number;
  pinch: number;
  bubble: number;
  /** Max's Edge Distance: only vertices within this many edges are affected; 0 for any. */
  edges: number;
}

/**
 * Each vertex's weight: 1 for the selected ones, the curve of its distance to the nearest
 * selected vertex for the rest (in world space, through `world`), 0 beyond Falloff.
 */
export function softWeights(mesh: PolyMesh, t: Topology, selected: Sel, s: SoftSettings, world: (i: number) => [number, number, number]): Float32Array {
  const count = mesh.positions.length / 3;
  const weights = new Float32Array(count);
  if (!selected.size) return weights;
  let reach: Set<number> | null = null;
  if (s.edges > 0) {
    // Breadth first along edges, Edge Distance steps out.
    const at = edgesAt(mesh, t);
    reach = new Set(selected);
    let ring = [...selected];
    for (let step = 0; step < s.edges && ring.length; step++) {
      const next: number[] = [];
      for (const v of ring) for (const e of at[v]!) for (const w of t.edges[e]!) if (!reach.has(w)) (reach.add(w), next.push(w));
      ring = next;
    }
  }
  const sel = [...selected].map(world);
  for (let i = 0; i < count; i++) {
    if (selected.has(i)) {
      weights[i] = 1;
      continue;
    }
    if (reach && !reach.has(i)) continue;
    const [x, y, z] = world(i);
    let d = Infinity;
    for (const [a, b, c] of sel) d = Math.min(d, Math.hypot(x - a, y - b, z - c));
    weights[i] = affectRegion(d, s.falloff, s.pinch, s.bubble);
  }
  return weights;
}
