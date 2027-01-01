// A graph's result as three.js geometry for the views and a host app: packed copies as instances, an attribute as colour,
// lines and loose points drawn as the editor's aids when asked. Part of packages/cook's procedural graphs (graph.ts
// re-exports them; docs/graphs.md).
import * as THREE from "three";
import { withNormals, instancesOf, Geometry, geometryFromMesh, icosphere, merge, threeFromGeometry, tube, type V3 } from "@open-formats/geo";
import { polygons, bounds } from "./util.ts";

/**
 * A graph's packed copies as three.js data: one geometry per placed geometry (nesting flattened) and a column-major
 * 4×4 matrix per copy, for an InstancedMesh each. The object's modifiers don't reach them, as Houdini's deformers move
 * a packed primitive whole.
 */
export function graphInstances(g: Geometry | null): { geometry: THREE.BufferGeometry; matrices: Float32Array; count: number }[] {
  if (!g || !g.primitiveCount) return [];
  return instancesOf(g).map((group) => {
    const geometry = graphThreeGeometry(group.geometry, undefined, ["normal"], { shade: true });
    return { geometry, matrices: group.matrices, count: group.matrices.length / 16 };
  });
}

/** Faces of a graph meeting at less than this (degrees) are shaded as one where it gives no normals of its own: in the views, from the cooker and under modifiers. */
export const GRAPH_SMOOTHING = 40;

/** A graph's geometry with a normal at every corner: its own where it gives one, else by angle (none given, or a part merged without any, filled with zeros). */
function shadedGeometry(g: Geometry): Geometry {
  const own = g.get("vertex", "normal") ?? g.get("point", "normal"), onPoints = !g.get("vertex", "normal");
  const given = (v: number) => {
    const k = (onPoints ? g.pointOf[v]! : v) * 3;
    return own!.data[k]! ** 2 + own!.data[k + 1]! ** 2 + own!.data[k + 2]! ** 2 > 1e-8 ? k : -1;
  };
  if (own) {
    let all = true;
    for (let v = 0; all && v < g.vertexCount; v++) all = given(v) >= 0;
    if (all) return g;
  }
  const out = withNormals(g, { domain: "vertex", by: "angle", angle: GRAPH_SMOOTHING });
  if (!own) return out;
  const n = out.write("vertex", "normal");
  for (let v = 0; v < g.vertexCount; v++) {
    const k = given(v);
    if (k >= 0) for (let c = 0; c < 3; c++) n.data[v * 3 + c] = own.data[k + c]!;
  }
  return out;
}

/** Writes a graph's own normals over a surface's, corner for corner; one of no length (a part merged without any) keeps the surface's. */
export function takeNormals(geometry: THREE.BufferGeometry, own: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): void {
  const normal = geometry.getAttribute("normal");
  const n = new THREE.Vector3();
  for (let i = 0; i < own.count; i++) if (n.fromBufferAttribute(own, i).lengthSq() > 1e-8) normal.setXYZ(i, ...n.normalize().toArray());
}

/** The colours a value runs through, low to high (dark blue, teal, green, yellow): readable on light and dark. */
export const RAMP: V3[] = [[0.13, 0.11, 0.42], [0.13, 0.42, 0.56], [0.15, 0.64, 0.48], [0.55, 0.8, 0.25], [0.99, 0.9, 0.15]];
export const ramp = (t: number): V3 => {
  const x = Math.min(0.9999, Math.max(0, t)) * (RAMP.length - 1);
  const k = Math.floor(x), f = x - k;
  const a = RAMP[k]!, b = RAMP[k + 1]!;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
};

/** An attribute's range on a geometry (its first number), for the editor's legend; null when it has none. */
export function attributeRange(g: Geometry | null, name: string): { domain: "point" | "vertex" | "primitive"; min: number; max: number; size: number } | null {
  for (const domain of ["point", "vertex", "primitive"] as const) {
    const a = g?.get(domain, name);
    if (!a || a.storage === "string") continue;
    let min = Infinity, max = -Infinity;
    // Values never reached (a distance past its limit: Infinity) are left out of the range, and drawn grey.
    for (let i = 0; i < a.data.length; i += a.size) {
      if (!Number.isFinite(a.data[i]!)) continue;
      min = Math.min(min, a.data[i]!);
      max = Math.max(max, a.data[i]!);
    }
    return { domain, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0, size: a.size };
  }
  return null;
}

/**
 * The geometry with `color` from one attribute: a number through the ramp over its range, a colour as it is, a vector
 * as the size of each part (x red, y green, z blue). On points, vertices or primitives, as the attribute is.
 */
export function withColourOf(g: Geometry, name: string): Geometry {
  const range = attributeRange(g, name);
  if (!range) return g;
  const a = g.get(range.domain, name)!;
  const out = g.derive();
  // Primitive values go onto each primitive's vertices.
  const domain = range.domain === "primitive" ? "vertex" : range.domain;
  const colour = out.add(domain, "color", { size: 3, meaning: "color" });
  const span = range.max - range.min || 1;
  const n = out.count(domain);
  let maxAbs = 0;
  if (a.size === 3 && a.meaning !== "color") for (let i = 0; i < a.data.length; i++) maxAbs = Math.max(maxAbs, Math.abs(a.data[i]!));
  for (let e = 0; e < n; e++) {
    let src = e;
    if (range.domain === "primitive") {
      // The primitive this vertex belongs to.
      let lo = 0, hi = g.primitiveCount - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (g.primStart[mid]! <= e) lo = mid;
        else hi = mid - 1;
      }
      src = lo;
    }
    const c: V3 =
      a.meaning === "color" && a.size >= 3
        ? [a.data[src * a.size]!, a.data[src * a.size + 1]!, a.data[src * a.size + 2]!]
        : a.size === 3
          ? [0, 1, 2].map((k) => Math.abs(a.data[src * 3 + k]!) / (maxAbs || 1)) as V3
          : Number.isFinite(a.data[src * a.size]!)
            ? ramp((a.data[src * a.size]! - range.min) / span)
            : ([0.35, 0.35, 0.37] as V3);
    colour.data.set(c, e * 3);
  }
  return out;
}

/**
 * A graph's geometry as three.js geometry for the views and the modifier stack: its polygons, with points that belong
 * to no polygon drawn as small diamonds and polylines as thin tubes, as Houdini draws a node's points and curves.
 * `shade`: a normal at every corner, by angle where the graph gives none.
 */
export function graphThreeGeometry(g: Geometry | null, colourBy?: string, keep: readonly string[] = [], options: { aids?: boolean; shade?: boolean } = {}): THREE.BufferGeometry {
  const aids = options.aids ?? true;
  const keepAll = keep.includes("*");
  const out = new THREE.BufferGeometry();
  if (!g || !g.pointCount) {
    out.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
    return out;
  }
  // An attribute shown as colour (Houdini's visualiser, Blender's Viewer): written as `color`, which the stack carries.
  if (colourBy) g = withColourOf(g, colourBy);
  const extra: Geometry[] = [];
  const used = new Uint8Array(g.pointCount);
  for (let prim = 0; prim < g.primitiveCount; prim++) for (const p of g.primitivePoints(prim)) used[p] = 1;
  const P = g.get("point", "position")!.data;
  const size = Math.max(bounds(g).size, 1e-3);
  const lines = [];
  for (let prim = 0; prim < g.primitiveCount; prim++) {
    if (!aids || g.kindOf(prim) !== "polyline") continue;
    const pts = [...g.primitivePoints(prim)].map((p) => [P[p * 3]!, P[p * 3 + 1]!, P[p * 3 + 2]!] as V3);
    if (pts.length > 1) lines.push(tube(pts, size * 0.004, 5, false));
  }
  const loose = [...used.keys()].filter((p) => !used[p]);
  if (aids && loose.length) {
    const r = size * 0.008;
    const dot = icosphere(0);
    const points: number[] = [];
    const faces: number[][] = [];
    const n = dot.positions.length / 3;
    loose.forEach((p, k) => {
      for (let v = 0; v < n; v++) points.push(P[p * 3]! + dot.positions[v * 3]! * r, P[p * 3 + 1]! + dot.positions[v * 3 + 1]! * r, P[p * 3 + 2]! + dot.positions[v * 3 + 2]! * r);
      for (let t = 0; t < dot.indices.length; t += 3) faces.push([k * n + dot.indices[t]!, k * n + dot.indices[t + 1]!, k * n + dot.indices[t + 2]!]);
    });
    extra.push(polygons(points, faces));
  }
  for (const l of lines) extra.push(geometryFromMesh({ positions: l.positions, indices: l.indices, attrs: {} }));
  // Only positions, UVs and materials go on: the stack carries nothing else yet.
  const plain = (x: Geometry) => {
    const y = x.derive();
    for (const d of ["point", "vertex"] as const) for (const name of [...y.attributes[d].keys()]) if (name !== "position" && name !== "uv" && !(colourBy && name === "color") && !keepAll && !keep.includes(name)) y.remove(d, name);
    return y;
  };
  const merged = extra.length ? merge([plain(g), ...extra.map(plain)]) : plain(g);
  const whole = options.shade ? shadedGeometry(merged) : merged;
  const data = threeFromGeometry(whole);
  // Each three-part attribute's meaning (a point, vector or normal) kept on the geometry, so a space change can turn it
  // as its kind asks (three's applyMatrix4 turns only position, normal and tangent): `userData.meanings`.
  const meanings: Record<string, string> = {};
  for (const [name, a] of Object.entries(data.attributes)) {
    out.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize));
    const meaning = (whole.get("vertex", name) ?? whole.get("point", name))?.meaning;
    if (a.itemSize === 3 && (meaning === "point" || meaning === "vector" || meaning === "normal")) meanings[name] = meaning;
  }
  if (Object.keys(meanings).length) out.userData.meanings = meanings;
  out.setIndex(new THREE.BufferAttribute(data.index, 1));
  for (const group of data.groups) out.addGroup(group.start, group.count, group.materialIndex);
  return out;
}
