// An Editable Poly's mesh (the document's PolyMesh) to and from open-formats' mesh bytes ("OFM1",
// crates/geometry/src/transfer.rs: little-endian u32 counts, each followed by its items; an Editable
// Poly's edge list after the mesh, in Max's numbering, then the exact surfaces its polygons lie on), which a ModifierStack and the engine's
// `editPoly` take and give back; and the topology the sub-object levels need: edges, borders (edges
// with one polygon) and elements (polygons joined by their vertices).
import { marksOf, meshSum, type PolyMesh, SURFACE_ROW } from "@3js-studio/scene";

/** Max's Editable Poly levels, numbered 1 to 5 in Max. */
export type PolyLevel = "vertex" | "edge" | "border" | "polygon" | "element";

/** The mesh's bytes. With marks that hold (`marksOf`) they end in those, which an engine before three-modifiers 0.9.16 can't read. */
export function toBytes(mesh: PolyMesh): Uint8Array {
  const words: number[] = [];
  const floats = new Set<number>(); // indices of words that are f32
  const u = (n: number) => words.push(n);
  const f = (n: number) => (floats.add(words.length), words.push(n));
  const faces = (list: number[][]) => {
    u(list.length);
    for (const face of list) {
      u(face.length);
      for (const i of face) u(i);
    }
  };
  u(0); // the magic, written below
  u(mesh.positions.length / 3);
  for (const p of mesh.positions) f(p);
  faces(mesh.polygons);
  for (const list of [mesh.materials ?? [], mesh.smoothing ?? []]) {
    u(list.length);
    for (const n of list) u(n);
  }
  u(0); // diagonals: Max's triangulation is made again
  const maps = [...(mesh.uv ? [{ channel: 1, ...mesh.uv }] : []), ...(mesh.channels ?? [])];
  u(maps.length);
  for (const map of maps) {
    u(map.channel);
    u(map.coords.length / 2);
    for (const c of map.coords) f(c);
    faces(map.faces);
  }
  if (mesh.edges) {
    u(mesh.edges.length / 2);
    for (const v of mesh.edges) u(v);
  }
  const marks = marksOf(mesh);
  if (marks) {
    // They come after the edges: without any, a count of none.
    if (!mesh.edges) u(0);
    u(marks.list.length);
    for (const [kind, ...numbers] of marks.list) {
      u(kind!);
      for (const n of numbers) f(n);
    }
    for (const m of marks.polygons) u(m);
  }
  const bytes = new Uint8Array(words.length * 4);
  const view = new DataView(bytes.buffer);
  words.forEach((w, k) => (floats.has(k) ? view.setFloat32(4 * k, w, true) : view.setUint32(4 * k, w, true)));
  bytes.set([0x4f, 0x46, 0x4d, 0x31], 0); // "OFM1"
  return bytes;
}

export function fromBytes(bytes: Uint8Array): PolyMesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "OFM1") throw new Error("not a mesh written by open-formats");
  let at = 4;
  const u = () => ((at += 4), view.getUint32(at - 4, true));
  const f = () => ((at += 4), view.getFloat32(at - 4, true));
  const faces = () => Array.from({ length: u() }, () => Array.from({ length: u() }, u));
  const positions = Array.from({ length: u() * 3 }, f);
  const polygons = faces();
  const materials = Array.from({ length: u() }, u);
  const smoothing = Array.from({ length: u() }, u);
  for (let d = u(); d > 0; d--) for (let k = u(); k > 0; k--) (u(), u());
  const mesh: PolyMesh = { positions, polygons };
  if (materials.length) mesh.materials = materials;
  if (smoothing.length) mesh.smoothing = smoothing;
  for (let c = u(); c > 0; c--) {
    const channel = u();
    const coords = Array.from({ length: u() * 2 }, f);
    const map = { coords, faces: faces() };
    if (channel === 1) mesh.uv = map;
    // Map channels 2 to 99 (1000 and up are attributes the engine carries for a host, not maps: not kept here).
    else if (channel >= 2 && channel <= 99) (mesh.channels ??= []).push({ channel, ...map });
  }
  // The edge list, when the bytes carry one (an Editable Poly's).
  if (at < bytes.byteLength) {
    const edges = Array.from({ length: u() * 2 }, u);
    if (edges.length) mesh.edges = edges;
  }
  // The exact surfaces its polygons lie on, when it has any.
  if (at < bytes.byteLength) {
    const list = Array.from({ length: u() }, () => [u(), ...Array.from({ length: SURFACE_ROW - 1 }, f)]);
    const marks = polygons.map(u);
    // JSON has no infinity: a row holding one would come back from a file malformed.
    if (list.every((row) => row.every(Number.isFinite))) mesh.surfaces = { list, polygons: marks, of: meshSum(mesh) };
  }
  return mesh;
}

/**
 * A mesh's polygons read from its bytes in place, for a pass over a heavy one: polygon `f`'s vertices are
 * `corners[starts[f]]` up to `corners[starts[f + 1]]`.
 */
export function polygonsIn(bytes: Uint8Array): { vertices: number; starts: Uint32Array; corners: Uint32Array } {
  // Words can only be read where the bytes start on one.
  const words = bytes.byteOffset % 4 ? new Uint32Array(bytes.slice().buffer) : new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
  const vertices = words[1]!;
  let at = 2 + 3 * vertices;
  const starts = new Uint32Array(words[at++]! + 1);
  const corners = new Uint32Array(words.length - at);
  for (let f = 0; f + 1 < starts.length; f++) {
    const n = words[at]!;
    corners.set(words.subarray(at + 1, at + 1 + n), starts[f]!);
    starts[f + 1] = starts[f]! + n;
    at += 1 + n;
  }
  return { vertices, starts, corners };
}

export interface Topology {
  /** Each edge's two vertices, smaller first. */
  edges: [number, number][];
  /** The polygons on each edge. */
  edgePolygons: number[][];
  /** Each polygon's edges, corner by corner. */
  polygonEdges: number[][];
  /** The polygons around each vertex. */
  vertexPolygons: number[][];
}

export function topology(mesh: PolyMesh): Topology {
  const index = new Map<string, number>();
  const edges: [number, number][] = [];
  const edgePolygons: number[][] = [];
  // The mesh's own numbering (Max's, kept through operations) when it still fits the polygons (the
  // same edges), else the polygons walked: the rule open-formats' engine follows (`Poly::with_edges`),
  // so an edge index here names the edge the engine will act on.
  const own = fits(mesh) ? (mesh.edges ?? []) : [];
  for (let k = 0; k + 1 < own.length; k += 2) {
    const [a, b] = [own[k]!, own[k + 1]!];
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (index.has(key)) continue;
    index.set(key, edges.length);
    edges.push(a < b ? [a, b] : [b, a]);
    edgePolygons.push([]);
  }
  const vertexPolygons: number[][] = Array.from({ length: mesh.positions.length / 3 }, () => []);
  const polygonEdges = mesh.polygons.map((poly, p) =>
    poly.map((a, k) => {
      vertexPolygons[a]!.push(p);
      const b = poly[(k + 1) % poly.length]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let e = index.get(key);
      if (e === undefined) {
        e = edges.length;
        index.set(key, e);
        edges.push(a < b ? [a, b] : [b, a]);
        edgePolygons.push([]);
      }
      edgePolygons[e]!.push(p);
      return e;
    }),
  );
  return { edges, edgePolygons, polygonEdges, vertexPolygons };
}

/** Whether the mesh's edge list names exactly the edges its polygons have. */
function fits(mesh: PolyMesh): boolean {
  const list = mesh.edges;
  if (!list?.length || list.length % 2) return false;
  const key = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  const walked = new Set<number>();
  for (const poly of mesh.polygons) poly.forEach((a, k) => walked.add(key(a, poly[(k + 1) % poly.length]!)));
  if (walked.size !== list.length / 2) return false;
  for (let k = 0; k < list.length; k += 2) if (!walked.has(key(list[k]!, list[k + 1]!))) return false;
  return true;
}

/** The border an edge lies on: every open edge (one polygon) joined to it end to end. */
export function borderOf(t: Topology, edge: number): number[] {
  const open = (e: number) => t.edgePolygons[e]!.length === 1;
  if (!open(edge)) return [];
  const byVertex = new Map<number, number[]>();
  t.edges.forEach(([a, b], e) => {
    if (!open(e)) return;
    for (const v of [a, b]) byVertex.set(v, [...(byVertex.get(v) ?? []), e]);
  });
  const found = new Set([edge]);
  const queue = [edge];
  while (queue.length) {
    const e = queue.pop()!;
    for (const v of t.edges[e]!) for (const next of byVertex.get(v) ?? []) if (!found.has(next)) (found.add(next), queue.push(next));
  }
  return [...found];
}

/** The element a polygon belongs to: every polygon reached through shared vertices. */
export function elementOf(mesh: PolyMesh, t: Topology, polygon: number): number[] {
  const found = new Set([polygon]);
  const queue = [polygon];
  while (queue.length) {
    const p = queue.pop()!;
    for (const v of mesh.polygons[p]!) for (const next of t.vertexPolygons[v]!) if (!found.has(next)) (found.add(next), queue.push(next));
  }
  return [...found];
}
