// Editable Poly: Convert To Editable Poly collapses an object's stack into a mesh the document keeps
// (the base kind "poly"), and its levels, as Max numbers them: 1 Vertex, 2 Edge, 3 Border, 4 Polygon,
// 5 Element. Here: picking at each level (a click picks the nearest; Ctrl adds or takes away; a
// Border or an Element is picked whole), region selection at a level, what each level draws
// (vertices as dots, the picked parts in red, soft selection's colours), and the vertices a pick
// moves. subobjects.ts routes clicks and the gizmo to it.
import { type Id, marksOf, meshSum, type PolyMesh, type SurfaceMarks } from "@3js-studio/scene";
import { LAYER, makeDots, type RegionSelect, type ToolHit } from "@3js-studio/viewport";
import * as THREE from "three";

import { editPoly, ModifierStack, polyEdges } from "@open-formats/three-modifiers";

import { actions, model, sceneView, selected } from "../studio.ts";
import { borderOf, convertSelection, elementOf, fromBytes, type PolyLevel, toBytes, topology, type Topology, wholeOf } from "@3js-studio/poly";

export type { PolyLevel };

const topologies = new WeakMap<number[][], Topology>();
/** The mesh's edges and neighbours, kept while its polygons stay the same (moving vertices keeps them). */
export function topologyOf(mesh: PolyMesh): Topology {
  let t = topologies.get(mesh.polygons);
  if (!t) topologies.set(mesh.polygons, (t = topology(mesh)));
  return t;
}

export const vertexAt = (mesh: PolyMesh, i: number) => new THREE.Vector3(mesh.positions[3 * i], mesh.positions[3 * i + 1], mesh.positions[3 * i + 2]);

/** The vertices a pick at a level stands for: what moves. */
export function verticesOf(mesh: PolyMesh, level: PolyLevel, picked: Set<number>): Set<number> {
  const t = topologyOf(mesh);
  const out = new Set<number>();
  for (const k of picked) {
    if (level === "vertex") out.add(k);
    else if (level === "edge" || level === "border") for (const v of t.edges[k] ?? []) out.add(v);
    else for (const v of mesh.polygons[k] ?? []) out.add(v);
  }
  return out;
}

const screen = (p: THREE.Vector3, camera: THREE.Camera, rect: { width: number; height: number }) => {
  const q = p.clone().project(camera);
  return new THREE.Vector2(((q.x + 1) / 2) * rect.width, ((1 - q.y) / 2) * rect.height);
};

/** Max's Selection rollout settings that change what a click or a region takes. */
export interface PickOptions {
  /** Ignore Backfacing: parts on surfaces facing away from the view aren't taken. */
  ignoreBackfacing: boolean;
  /** By Vertex: at the edge and polygon levels a click on a vertex takes everything using it. */
  byVertex: boolean;
}

/** A polygon's normal by Newell's method: right for any planar or nearly planar polygon, whatever its corners. */
export function polygonNormal(mesh: PolyMesh, poly: number[]): THREE.Vector3 {
  const n = new THREE.Vector3();
  for (let k = 0; k < poly.length; k++) {
    const a = vertexAt(mesh, poly[k]!);
    const b = vertexAt(mesh, poly[(k + 1) % poly.length]!);
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n.normalize();
}

const triangulations = new WeakMap<number[], WeakMap<number[], [number, number, number][]>>();
/**
 * A polygon's triangles, as vertex triples: ear clipping in the polygon's own plane, so a concave
 * polygon (an L, a notch) is covered without crossing its gap, as the engine draws it. Kept while the
 * vertices and the polygon stay the same.
 */
export function trianglesOf(mesh: PolyMesh, poly: number[]): [number, number, number][] {
  if (poly.length === 3) return [[poly[0]!, poly[1]!, poly[2]!]];
  let byPolygon = triangulations.get(mesh.positions);
  if (!byPolygon) triangulations.set(mesh.positions, (byPolygon = new WeakMap()));
  let triangles = byPolygon.get(poly);
  if (triangles) return triangles;
  // The polygon's plane, from its normal; its corners in that plane's two axes.
  const n = polygonNormal(mesh, poly);
  const u = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0).cross(n).normalize() : new THREE.Vector3(0, 1, 0).cross(n).normalize();
  const w = n.clone().cross(u);
  const flat = poly.map((v) => {
    const p = vertexAt(mesh, v);
    return new THREE.Vector2(p.dot(u), p.dot(w));
  });
  const faces = THREE.ShapeUtils.triangulateShape(flat, []);
  triangles = faces.length ? faces.map((f) => [poly[f[0]!]!, poly[f[1]!]!, poly[f[2]!]!] as [number, number, number]) : poly.slice(1, -1).map((v, k) => [poly[0]!, v, poly[k + 2]!] as [number, number, number]);
  byPolygon.set(poly, triangles);
  return triangles;
}

/** Which polygons face the camera, as seen through `space`. */
export function facing(mesh: PolyMesh, space: THREE.Matrix4, camera: THREE.Camera): boolean[] {
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(space);
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const look = new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
  const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera;
  return mesh.polygons.map((poly) => {
    const n = polygonNormal(mesh, poly).applyMatrix3(normalMatrix);
    const toEye = ortho ? look.clone().negate() : eye.clone().sub(vertexAt(mesh, poly[0]!).applyMatrix4(space));
    return n.dot(toEye) > 0;
  });
}

/** Parts at a level that sit on a polygon facing the camera (a loose vertex always counts). */
function visibleParts(t: Topology, level: PolyLevel, front: boolean[]): (k: number) => boolean {
  if (level === "vertex") return (k) => !t.vertexPolygons[k]!.length || t.vertexPolygons[k]!.some((p) => front[p]);
  if (level === "edge" || level === "border") return (k) => t.edgePolygons[k]!.some((p) => front[p]);
  return (k) => !!front[k];
}

const NO_OPTIONS: PickOptions = { ignoreBackfacing: false, byVertex: false };

/** What a click picks at a level: indices (vertices, edges or polygons), empty when it misses. */
export function pickAt(mesh: PolyMesh, level: PolyLevel, space: THREE.Matrix4, hit: ToolHit, camera: THREE.Camera, rect: { width: number; height: number }, options: PickOptions = NO_OPTIONS): number[] {
  const at = new THREE.Vector2(hit.x, hit.y);
  const t = topologyOf(mesh);
  const world = (i: number) => vertexAt(mesh, i).applyMatrix4(space);
  const front = options.ignoreBackfacing ? facing(mesh, space, camera) : null;
  const shown = (l: PolyLevel) => (front ? visibleParts(t, l, front) : () => true);
  if (level !== "vertex" && options.byVertex) {
    const v = pickAt(mesh, "vertex", space, hit, camera, rect, { ...options, byVertex: false });
    return v.length ? [...convertSelection(mesh, t, "vertex", level, new Set(v))] : [];
  }
  if (level === "vertex") {
    let best = -1;
    let bestD = 10;
    const ok = shown("vertex");
    for (let i = 0; i < mesh.positions.length / 3; i++) {
      if (!ok(i)) continue;
      const d = screen(world(i), camera, rect).distanceTo(at);
      if (d < bestD) [best, bestD] = [i, d];
    }
    return best < 0 ? [] : [best];
  }
  if (level === "edge" || level === "border") {
    let best = -1;
    let bestD = 8;
    const s = new THREE.Line3();
    const p = new THREE.Vector3();
    const ok = shown("edge");
    t.edges.forEach(([a, b], e) => {
      if (!ok(e)) return;
      const sa = screen(world(a), camera, rect);
      const sb = screen(world(b), camera, rect);
      s.set(new THREE.Vector3(sa.x, sa.y, 0), new THREE.Vector3(sb.x, sb.y, 0));
      s.closestPointToPoint(new THREE.Vector3(at.x, at.y, 0), true, p);
      const d = Math.hypot(p.x - at.x, p.y - at.y);
      if (d < bestD) [best, bestD] = [e, d];
    });
    if (best < 0) return [];
    return level === "border" ? borderOf(t, best) : [best];
  }
  // Polygons: the nearest one the click's ray meets, each tried as its triangles.
  const ray = hit.ray.clone().applyMatrix4(space.clone().invert());
  let best = -1;
  let bestT = Infinity;
  const point = new THREE.Vector3();
  mesh.polygons.forEach((poly, p) => {
    for (const [a, b, c] of trianglesOf(mesh, poly)) {
      // With Ignore Backfacing only a polygon's front is hit.
      if (!ray.intersectTriangle(vertexAt(mesh, a), vertexAt(mesh, b), vertexAt(mesh, c), options.ignoreBackfacing, point)) continue;
      const d = point.distanceTo(ray.origin);
      if (d < bestT) [best, bestT] = [p, d];
    }
  });
  if (best < 0) return [];
  return level === "element" ? elementOf(mesh, t, best) : [best];
}

/**
 * What a region takes at a level. Crossing: a vertex inside; an edge with a point along it inside;
 * a polygon with a corner or its centre inside. Window: every vertex of the part inside.
 */
export function regionAt(mesh: PolyMesh, level: PolyLevel, space: THREE.Matrix4, region: RegionSelect, camera: THREE.Camera, rect: { width: number; height: number }, options: PickOptions = NO_OPTIONS): number[] {
  const t = topologyOf(mesh);
  const count = mesh.positions.length / 3;
  const shot = Array.from({ length: count }, (_, i) => {
    const q = vertexAt(mesh, i).applyMatrix4(space).project(camera);
    return { x: ((q.x + 1) / 2) * rect.width, y: ((1 - q.y) / 2) * rect.height, front: q.z > -1 && q.z < 1 };
  });
  const inside = shot.map((p) => p.front && region.contains(p.x, p.y));
  const front = options.ignoreBackfacing ? facing(mesh, space, camera) : null;
  const ok = front ? visibleParts(t, level === "element" ? "polygon" : level, front) : () => true;
  const out: number[] = [];
  if (level === "vertex") {
    inside.forEach((v, i) => v && ok(i) && out.push(i));
    return out;
  }
  if (level === "edge" || level === "border") {
    t.edges.forEach(([a, b], e) => {
      if (!ok(e) || (level === "border" && t.edgePolygons[e]!.length !== 1)) return;
      let take = region.window ? inside[a]! && inside[b]! : inside[a]! || inside[b]!;
      // Crossing: an edge passing through the region without an end in it.
      if (!take && !region.window && shot[a]!.front && shot[b]!.front) {
        for (let s = 1; s < 8 && !take; s++) {
          const u = s / 8;
          take = region.contains(shot[a]!.x + (shot[b]!.x - shot[a]!.x) * u, shot[a]!.y + (shot[b]!.y - shot[a]!.y) * u);
        }
      }
      if (take) out.push(e);
    });
    return level === "border" ? [...wholeOf(out, (e) => borderOf(t, e))] : out;
  }
  mesh.polygons.forEach((poly, p) => {
    if (!ok(p)) return;
    let take = region.window ? poly.every((v) => inside[v]) : poly.some((v) => inside[v]);
    if (!take && !region.window && poly.every((v) => shot[v]!.front)) {
      const cx = poly.reduce((a, v) => a + shot[v]!.x, 0) / poly.length;
      const cy = poly.reduce((a, v) => a + shot[v]!.y, 0) / poly.length;
      take = region.contains(cx, cy);
    }
    if (take) out.push(p);
  });
  return level === "element" ? [...wholeOf(out, (p) => elementOf(mesh, t, p))] : out;
}

const BLUE = new THREE.Color(0x4f8df0);
const RED = new THREE.Color(0xf04a3e);

/** Max's soft-selection colours: red at full weight through orange, yellow and green to blue at none. */
function softColor(w: number): THREE.Color {
  if (w <= 0) return BLUE;
  return new THREE.Color().setHSL((1 - w) * (2 / 3), 0.85, 0.55);
}

/**
 * What a level draws over the object: vertices as dots (picked red), picked edges red, picked
 * polygons tinted red; with soft selection, every vertex in its weight's colour, at every level.
 * Dots and edges are hidden behind the surface in shaded views, as Max hides them (the surface is
 * drawn pushed back a little, so what lies on it shows).
 */
export function overlayFor(mesh: PolyMesh, level: PolyLevel, picked: Set<number>, space: THREE.Matrix4, weights: Float32Array | null = null, shadedFaces = false): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  const t = topologyOf(mesh);
  const world = (i: number) => vertexAt(mesh, i).applyMatrix4(space);
  if (weights && shadedFaces) {
    // Shaded Face Toggle: the faces in the soft selection's colours, blended across each polygon.
    const points: THREE.Vector3[] = [];
    const colors: number[] = [];
    for (const poly of mesh.polygons) {
      if (!poly.some((v) => weights[v]! > 0)) continue;
      for (const triangle of trianglesOf(mesh, poly))
        for (const v of triangle) {
          points.push(world(v));
          colors.push(...softColor(weights[v]!).toArray());
        }
    }
    if (points.length) out.push(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(points).setAttribute("color", new THREE.Float32BufferAttribute(colors, 3)), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })));
  }
  if (level === "vertex" || weights) {
    const count = mesh.positions.length / 3;
    const points = Array.from({ length: count }, (_, i) => world(i));
    const colors = points.flatMap((_, i) => (level === "vertex" && picked.has(i) ? RED : weights ? softColor(weights[i]!) : BLUE).toArray());
    out.push(makeDots(points, colors, 5, LAYER.overlay));
  }
  if (level === "edge" || level === "border") {
    const segments = [...picked].flatMap((e) => (t.edges[e] ? t.edges[e]!.map(world) : []));
    if (segments.length) out.push(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segments), new THREE.LineBasicMaterial({ color: RED })));
  } else if (level !== "vertex" && picked.size) {
    const triangles: THREE.Vector3[] = [];
    const outline: THREE.Vector3[] = [];
    for (const p of picked) {
      const poly = mesh.polygons[p];
      if (!poly) continue;
      for (const [a, b, c] of trianglesOf(mesh, poly)) triangles.push(world(a), world(b), world(c));
      poly.forEach((v, k) => outline.push(world(v), world(poly[(k + 1) % poly.length]!)));
    }
    out.push(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(triangles), new THREE.MeshBasicMaterial({ color: RED, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
    out.push(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(outline), new THREE.LineBasicMaterial({ color: RED })));
  }
  for (const o of out) {
    o.layers.set(LAYER.overlay);
    o.renderOrder = 155;
  }
  return out;
}

/**
 * The exact surfaces a mesh's polygons lie on once its vertices are at `positions`: the engine's Move from where they were,
 * which drops the marks that are no longer true and takes a flat face moved whole to its new plane. Undefined when it had none.
 */
export function marksAfterMove(before: PolyMesh, positions: number[]): SurfaceMarks | undefined {
  if (!marksOf(before)) return undefined;
  const selection: number[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < positions.length / 3; i++) {
    const d = [0, 1, 2].map((k) => positions[3 * i + k]! - before.positions[3 * i + k]!);
    if (d.some((x) => x !== 0)) (selection.push(i), offsets.push(...d));
  }
  const after = fromBytes(editPoly(toBytes(before), JSON.stringify({ op: "move", level: "vertex", selection, offsets })).mesh).surfaces;
  return after && { ...after, of: meshSum({ positions, polygons: before.polygons }) };
}

/** The exact surfaces of a mesh (its bytes) placed by `matrix`, for `placed`, that same mesh with its points already there. */
export function marksPlaced(bytes: Uint8Array, matrix: THREE.Matrix4, placed: PolyMesh): SurfaceMarks | undefined {
  const e = matrix.elements;
  const row = (k: number): [number, number, number] => [e[k]!, e[k + 1]!, e[k + 2]!];
  const stack = ModifierStack.fromMesh(bytes);
  try {
    stack.push({ type: "xform", matrix: [row(0), row(4), row(8), row(12)] });
    const marks = fromBytes(stack.toBytes()).surfaces;
    return marks && { ...marks, of: meshSum(placed) };
  } finally {
    stack.dispose();
  }
}

/** Convert To Editable Poly: each selected object's whole stack, collapsed into a mesh the document keeps. One undo step. */
export function convertToEditablePoly(): void {
  const objects = new Set<Id>();
  for (const id of selected.value) {
    const object = model.doc.nodes[id]?.object;
    if (object && sceneView.stackOf(object)) objects.add(object);
  }
  if (!objects.size) return;
  model.transact("Convert to Editable Poly", () => {
    for (const id of objects) {
      const object = model.doc.objects[id]!;
      const bytes = sceneView.stackOf(id)!.toBytes();
      // Max numbers a converted mesh's edges by walking its polygons; kept from here on, through every operation.
      const mesh = { ...fromBytes(bytes), edges: polyEdges(bytes).flat() };
      model.set(`object:${id}/base`, { kind: "poly", mesh });
      model.set(`object:${id}/imported`, undefined);
      model.set(`object:${id}/modifiers`, []);
      for (const m of object.modifiers) if (!Object.values(model.doc.objects).some((o) => o.modifiers.includes(m))) model.set(`modifier:${m}`, undefined);
    }
  });
}

/** Registers Convert To Editable Poly; studio.ts calls it once it has loaded (the two import each other). */
export function registerPolyActions(): void {
  actions.register("convert.editablePoly", convertToEditablePoly);
}
