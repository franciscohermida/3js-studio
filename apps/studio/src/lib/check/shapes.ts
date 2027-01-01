// The shapes a scene draws, held against what a person would mend: each surface by itself (faults.ts), and all of them against each other
// (partsCheck.ts, inside.ts). It reads triangles and says numbers; findings.ts puts them in words. Run in check.worker.ts, and by Node.
import { Box3, BufferAttribute, BufferGeometry, Matrix4, Mesh, Vector3 } from "three";
import { checkParts, type Part, type Solid, solidOf } from "../partsCheck.ts";
import { type Rim, type SurfaceFaults, surfaceFaults } from "./faults.ts";
import { covered, filled, type Inside, insideOf } from "./inside.ts";
import { worldSurface } from "./worldSurface.ts";

type Vec3 = [number, number, number];

export interface ShapesAsk {
  /** What one unit of the scene is. */
  metres: number;
  geometries: { positions: Float32Array; index: Uint32Array | Uint16Array | null; normals: Float32Array | null }[];
  objects: {
    /** Which model it is part of: what is linked or grouped together goes into each other where it is joined. */
    model: number;
    /** `matrices`: where each copy of it stands, sixteen numbers each. `look`: its material, by any number that tells them apart. */
    parts: { geometry: number; look: number; matrices: Float64Array }[];
    /** Whether it can be seen through: what is inside it shows. */
    clear?: boolean;
    /** Whether it wears no material but its wire colour, which says nothing of what it is. */
    bare?: boolean;
  }[];
}

/** A surface's faults, places in the scene's own units and world where the first of `on` stands. */
export interface SurfaceFound {
  /** Every object and part of it with this very surface at this size, however turned. */
  on: { object: number; part: number }[];
  /** Openings of any kind it has, those taken for meant and those too small to see among them. */
  open: number;
  faults: Omit<SurfaceFaults, "solid" | "inward"> & { inward: SurfaceFaults["inward"] };
}

export interface ShapesFound {
  surfaces: SurfaceFound[];
  /** Two that go into each other, `into` the one gone into; `apart` when they are of two models. */
  crossing: { object: number; into: number; depth: number; share: number; through: boolean; at: Vec3; sizes: [number, number]; apart: boolean }[];
  /** Two that show two materials at one depth. */
  flicker: { between: [number, number]; at: Vec3; area: number }[];
  /** `stands`: as low as the lowest thing there is, on a ground that isn't drawn. */
  floating: { objects: number[]; gap: number; size: number; ends: [Vec3, Vec3]; apart: boolean; stands: boolean }[];
  /** Two that are the same shape in the same place. */
  doubled: [number, number][];
  /** Objects too dense to be held against the others. */
  dense: number[];
  /** Pairs in one plane that don't show: alike, or covered. */
  sameButUnseen: number;
  /** Openings something stands in or against, and those of a room. */
  filled: number;
  /** Each object's surface, in square metres, and how many parts joined by no edge it has. */
  areas: number[];
  pieces: number[];
  /** How large each is, corner to corner, in metres; and what it wears, alike where two wear the same. */
  sizes: number[];
  looks: string[];
  /** Pieces that are sheets and open tubes: open, and meant so. */
  sheets: number;
  tubes: number;
}

/** How near two things touch and two faces share a plane, in metres. */
const TOLERANCE = 0.0001;
/** Triangles held against each other at most, all objects together. */
const MOST = 3_000_000;
/** The least height and width of what a person can stand in, in metres. */
const ROOM = 1.8;

export function checkShapes(ask: ShapesAsk, progress: (share: number, doing: string) => void = () => {}): ShapesFound {
  const { metres } = ask;
  // Two meshes of one content are one: what was copied keeps its own.
  const alike = new Map<string, number[]>(), same = ask.geometries.map((g, k) => {
    const key = `${hash(g.positions)} ${g.index ? hash(g.index) : 0} ${g.normals ? hash(g.normals) : 0}`;
    const known = alike.get(key) ?? [], twin = known.find((other) => sameContent(ask.geometries[other]!, g));
    if (twin === undefined) alike.set(key, [...known, k]);
    return twin ?? k;
  });
  const objects = ask.objects.map((o) => ({ ...o, parts: o.parts.map((p) => ({ ...p, geometry: same[p.geometry]! })) }));
  const found: ShapesFound = { surfaces: [], crossing: [], flicker: [], floating: [], doubled: [], dense: [], sameButUnseen: 0, filled: 0, areas: objects.map(() => 0), pieces: objects.map(() => 0), sizes: objects.map(() => 0), looks: objects.map(({ parts }) => [...new Set(parts.map((p) => p.look))].sort().join()), sheets: 0, tubes: 0 };
  const geometries = ask.geometries.map((g) => {
    const made = new BufferGeometry().setAttribute("position", new BufferAttribute(g.positions, 3));
    if (g.normals) made.setAttribute("normal", new BufferAttribute(g.normals, 3));
    if (g.index) made.setIndex(new BufferAttribute(g.index, 1));
    return made;
  });
  const trianglesOf = (geometry: number) => Math.floor((geometries[geometry]!.index ?? geometries[geometry]!.getAttribute("position")).count / 3);

  // The same thing twice in one place.
  const places = new Map<string, number>();
  const twins = new Set<number>();
  objects.forEach(({ parts }, k) => {
    if (!parts.length) return;
    const key = parts.map((p) => `${p.geometry} ${p.look} ${Array.from(p.matrices, (e) => +e.toPrecision(6)).join(" ")}`).join("|");
    const first = places.get(key);
    if (first === undefined) return void places.set(key, k);
    found.doubled.push([first, k]);
    twins.add(k);
  });
  // Which are held against each other, the lightest first so that one dense thing doesn't leave the rest out.
  const weight = objects.map(({ parts }) => parts.reduce((n, p) => n + (trianglesOf(p.geometry) * p.matrices.length) / 16, 0));
  const chosen: number[] = [];
  let sum = 0;
  for (const k of [...objects.keys()].sort((a, b) => weight[a]! - weight[b]!)) {
    if (!weight[k] || twins.has(k)) continue;
    if ((sum += weight[k]) > MOST) found.dense.push(k);
    else chosen.push(k);
  }
  chosen.sort((a, b) => a - b);
  const compared = new Set(chosen);

  // Each surface once for all that wear it at one size, in metres, about its own origin: turning it changes no fault of it.
  const surfaces = new Map<string, { geometry: number; matrix: Matrix4; from: Vector3; on: SurfaceFound["on"] }>();
  objects.forEach(({ parts }, object) =>
    parts.forEach(({ geometry, matrices }, part) => {
      const matrix = new Matrix4().fromArray(matrices), from = new Vector3().setFromMatrixPosition(matrix);
      matrix.setPosition(0, 0, 0).premultiply(new Matrix4().makeScale(metres, metres, metres));
      const key = `${geometry} ${sizeKey(matrix)}`;
      const known = surfaces.get(key);
      if (known) known.on.push({ object, part });
      else surfaces.set(key, { geometry, matrix, from, on: [{ object, part }] });
    }),
  );
  const all = [...surfaces.values()].reduce((n, s) => n + trianglesOf(s.geometry), 0) || 1;
  /** Each object's closed pieces that face out, as triangles in the world, in metres: gathered from its parts. */
  const solids: Float64Array[][] = objects.map(() => []);
  let read = 0;
  for (const { geometry, matrix, from, on } of surfaces.values()) {
    const mesh = new Mesh(geometries[geometry]);
    mesh.matrixWorld.copy(matrix);
    const { solid, ...faults } = surfaceFaults(worldSurface(mesh)), back = matrix.clone().invert();
    for (const { object, part } of on) {
      const { matrices } = objects[object]!.parts[part]!;
      found.areas[object]! += (faults.area * matrices.length) / 16;
      found.pieces[object]! += (faults.pieces * matrices.length) / 16;
      if (!solid.length || !compared.has(object)) continue;
      // Turned as this object stands, then moved to each of its copies that is only moved: a turned or resized copy is left out of what can be gone into.
      const own = placedBy(solid, new Matrix4().fromArray(matrices).setPosition(0, 0, 0).premultiply(new Matrix4().makeScale(metres, metres, metres)).multiply(back));
      for (let k = 0; k < matrices.length; k += 16) {
        if (k && [0, 1, 2, 4, 5, 6, 8, 9, 10].some((e) => Math.abs(matrices[k + e]! - matrices[e]!) > 1e-6)) continue;
        solids[object]!.push(moved(own, [matrices[k + 12]! * metres, matrices[k + 13]! * metres, matrices[k + 14]! * metres]));
      }
    }
    found.sheets += faults.sheets;
    found.tubes += faults.tubes;
    if (somethingIn(faults)) found.surfaces.push({ on, open: faults.holes.length + faults.mouths.length, faults: placed(faults, from, metres) });
    progress((0.5 * (read += trianglesOf(geometry))) / all, "surfaces");
  }

  const parts: Part[] = chosen.map((k) => ({ name: String(k), triangles: triangles(objects[k]!, geometries, metres, weight[k]!) }));
  const whole = parts.map(solidOf);
  progress(0.6, "parts");
  const held = checkParts(parts, TOLERANCE, whole, (share) => progress(0.6 + 0.25 * share, "parts"));

  for (const [k, s] of whole.entries()) found.sizes[chosen[k]!] = s.box.getSize(new Vector3()).length();
  /** Whether a box that faces in is a room, and rightly: things stand in it, and it is large enough for a person or holds most of
      what there is. A crate inside out with a book in it is neither. */
  const lived = ([a, b]: [Vec3, Vec3], on: SurfaceFound["on"]) => {
    const room = new Box3(new Vector3(...a), new Vector3(...b)), own = new Set(on.map((o) => o.object)), middle = new Vector3();
    const others = whole.filter((_, k) => !own.has(chosen[k]!)), within = others.filter((w) => room.containsPoint(w.box.getCenter(middle).divideScalar(metres))).length;
    return within > 0 && (Math.min(...room.getSize(middle).toArray()) * metres >= ROOM || within > others.length / 2);
  };
  const rims = found.surfaces.flatMap(({ faults }) => [...faults.holes, ...faults.mouths]);
  /** One surface kept as two meshes, a knob of two materials: each closes the other. */
  const met = (rim: Rim) => rims.some((r) => r !== rim && Math.abs(r.area - rim.area) < 0.02 * rim.area && Math.hypot(...r.at.map((v, k) => v - rim.at[k]!)) * metres < 0.02 * Math.sqrt(rim.area));
  for (const s of found.surfaces) {
    s.faults.inward = s.faults.inward.filter(({ box }) => !lived(box, s.on));
    const open = (rim: Rim) => {
      const metre = (p: Vec3): Vec3 => [p[0] * metres, p[1] * metres, p[2] * metres];
      if (!met(rim) && !(rim.room && lived(rim.room, s.on)) && !filled({ ...rim, at: metre(rim.at), edges: rim.edges.map((v) => v * metres) }, whole)) return true;
      found.filled++;
      return false;
    };
    s.faults.holes = s.faults.holes.filter(open);
    s.faults.mouths = s.faults.mouths.filter(open);
  }
  found.surfaces = found.surfaces.filter((s) => somethingIn(s.faults));

  const sizeOf = (s: Solid) => s.box.getSize(new Vector3()).length();
  const lookOf = (k: number) => objects[chosen[k]!]!.parts.map((p) => p.look).join();
  const at = new Vector3(), way = new Vector3();
  for (const { between: [a, b], planes } of held.samePlane) {
    // One material over itself shows nothing, and neither does what lies against a floor.
    const seen = lookOf(a) === lookOf(b) ? [] : planes.filter((p) => !covered(at.fromArray(p.at).addScaledVector(way.fromArray(p.facing), 2 * TOLERANCE), way, 0.005, whole));
    if (!seen.length) found.sameButUnseen++;
    else found.flicker.push({ between: [chosen[a]!, chosen[b]!], at: inUnits(seen[0]!.at, metres), area: seen.reduce((n, p) => n + p.area, 0) });
  }
  const model = (k: number) => objects[chosen[k]!]!.model;
  const lowest = Math.min(0, ...whole.map((s) => s.box.min.y));
  for (const { parts: members, nearest } of held.floating) {
    if (!nearest) continue;
    const box = members.reduce((b, k) => b.union(whole[k]!.box), whole[members[0]!]!.box.clone());
    const apart = !parts.some((_, k) => !members.includes(k) && members.some((m) => model(m) === model(k)));
    found.floating.push({ objects: members.map((k) => chosen[k]!), gap: nearest.gap, size: box.getSize(at).length(), ends: [inUnits(nearest.at[0], metres), inUnits(nearest.at[1], metres)], apart, stands: Math.min(Math.abs(box.min.y), box.min.y - lowest) < 0.01 * at.length() });
  }

  const inner = chosen.map((k): Solid | null => (solids[k]!.length ? solidOf({ name: "", triangles: joined(solids[k]!) }) : null));
  for (let a = 0; a < whole.length; a++, progress(0.85 + (0.15 * a) / whole.length, "crossings"))
    for (let b = 0; b < whole.length; b++) {
      const into = inner[b];
      if (a === b || !into || !whole[a]!.box.intersectsBox(into.box)) continue;
      const inside: Inside | null = insideOf(whole[a]!, into, TOLERANCE);
      if (inside) found.crossing.push({ object: chosen[a]!, into: chosen[b]!, depth: inside.depth, share: inside.share, through: inside.through, at: inUnits(inside.at, metres), sizes: [sizeOf(whole[a]!), sizeOf(whole[b]!)], apart: model(a) !== model(b) });
    }
  return found;
}

type Content = ShapesAsk["geometries"][number];
const sameContent = (a: Content, b: Content) => sameList(a.positions, b.positions) && sameList(a.index, b.index) && sameList(a.normals, b.normals);
const sameList = (a?: ArrayLike<number> | null, b?: ArrayLike<number> | null) => a === b || (!!a && !!b && a.length === b.length && Array.prototype.every.call(a, (v, k) => v === b[k]));

/** A number for a list's contents. The high bits are brought down at each step: multiplying alone leaves a number's sign in the
    top bit, where a mirrored shape's flips cancel out. */
function hash(list: Float32Array | Uint32Array | Uint16Array): number {
  const bits = list instanceof Float32Array ? new Uint32Array(list.buffer, list.byteOffset, list.length) : list;
  let h = 2166136261;
  for (let k = 0; k < bits.length; k++) {
    h = Math.imul(h ^ bits[k]!, 16777619);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

const somethingIn = (f: Omit<SurfaceFaults, "solid">) => f.holes.length > 0 || f.mouths.length > 0 || f.inward.length > 0 || !!(f.seams || f.turned || f.against || f.folded || f.empty);

const inUnits = (p: Vec3, metres: number): Vec3 => [p[0] / metres, p[1] / metres, p[2] / metres];

/** A surface's places, from metres about its own origin to the scene's units where it stands. */
function placed(f: Omit<SurfaceFaults, "solid">, from: Vector3, metres: number): SurfaceFound["faults"] {
  const point = (p: Vec3): Vec3 => [p[0] / metres + from.x, p[1] / metres + from.y, p[2] / metres + from.z];
  const list = (l: number[]) => l.map((v, k) => v / metres + from.getComponent(k % 3));
  const faces = <T extends { at: Vec3; triangles: number[] }>(x: T): T => ({ ...x, at: point(x.at), triangles: list(x.triangles) });
  const rim = (r: Rim): Rim => ({ ...r, at: point(r.at), edges: list(r.edges), room: r.room && [point(r.room[0]), point(r.room[1])] });
  return {
    ...f,
    holes: f.holes.slice(0, 200).map(rim),
    mouths: f.mouths.slice(0, 200).map(rim),
    seams: f.seams && { ...f.seams, at: point(f.seams.at), edges: list(f.seams.edges) },
    turned: f.turned && faces(f.turned),
    against: f.against && faces(f.against),
    folded: f.folded && faces(f.folded),
    empty: f.empty && { ...f.empty, at: point(f.empty.at) },
    inward: f.inward.map((x) => ({ ...faces(x), box: [point(x.box[0]), point(x.box[1])] })),
  };
}

/** What a surface's faults go by of how it stands: its axes' lengths, the angles between them, and whether it is mirrored. */
function sizeKey(matrix: Matrix4): string {
  const [x, y, z] = [new Vector3(), new Vector3(), new Vector3()];
  matrix.extractBasis(x, y, z);
  const longest = Math.max(x.length(), y.length(), z.length()) || 1;
  const parts = [x.dot(x), y.dot(y), z.dot(z), x.dot(y), y.dot(z), z.dot(x)].map((v) => Math.round((1e4 * v) / longest ** 2) || 0);
  return `${longest.toPrecision(4)} ${parts.join(" ")} ${matrix.determinant() < 0}`;
}

/** Triangles in another place; the very ones given where that is no change. */
function placedBy(triangles: Float64Array, matrix: Matrix4): Float64Array {
  const same = new Matrix4();
  if (matrix.elements.every((e, k) => Math.abs(e - same.elements[k]!) < 1e-9)) return triangles;
  const out = new Float64Array(triangles.length), p = new Vector3();
  for (let k = 0; k < out.length; k += 3) p.fromArray(triangles, k).applyMatrix4(matrix).toArray(out, k);
  return out;
}

const moved = (triangles: Float64Array, by: Vec3) => triangles.map((v, k) => v + by[k % 3]!);
function joined(lists: Float64Array[]): Float64Array {
  if (lists.length === 1) return lists[0]!;
  const out = new Float64Array(lists.reduce((n, l) => n + l.length, 0));
  lists.reduce((at, l) => (out.set(l, at), at + l.length), 0);
  return out;
}

/** An object's triangles in the world, in metres, front faces counter-clockwise, every copy's. */
function triangles({ parts }: ShapesAsk["objects"][number], geometries: BufferGeometry[], metres: number, count: number): Float64Array {
  const out = new Float64Array(9 * count);
  let n = 0;
  for (const { geometry, matrices } of parts) {
    const { index } = geometries[geometry]!, from = geometries[geometry]!.getAttribute("position").array;
    const corners = 3 * Math.floor((index ?? geometries[geometry]!.getAttribute("position")).count / 3);
    for (let k = 0; k < matrices.length; k += 16) {
      const m = matrices.subarray(k, k + 16);
      const turned = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) < 0;
      for (let c = 0; c < corners; c++) {
        const i = turned ? c + 2 - 2 * (c % 3) : c, v = 3 * (index ? index.array[i]! : i);
        const x = from[v]!, y = from[v + 1]!, z = from[v + 2]!;
        for (let a = 0; a < 3; a++) out[n++] = metres * (m[a]! * x + m[4 + a]! * y + m[8 + a]! * z + m[12 + a]!);
      }
    }
  }
  return out;
}
