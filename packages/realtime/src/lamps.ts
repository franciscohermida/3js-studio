// A scene's lights and the things that shadow them, read from its documents at any frame, for real-time shading that
// lights as boa-ray does: a plane light a rectangle sending radiance L·((1 − s) + s(n + 1)cosⁿθ) about its facing (V-Ray's
// Directional, boa-ray's RectLight::spread), a Spot its cone from a point, a Direct light parallel rays in its Light Cone; each flag
// a box, a flat quad or a flat outline with its holes (an opening) that casts shadows and may be hidden from cameras and reflections. Every lamp carries a group (`pass`), so a renderer can
// treat each group on its own (PASS_ORDER).
//
// Everything is in one space: the documents' world, in Max's axes (metres, Z up). A renderer that stands the scene somewhere else
// (a place in a wider world, place.ts) moves its shading points into this space.
import { MAX_TO_THREE } from "@3js-studio/cook/space";
import { directCone, type Id, renderFlagsOf, sampleTrack, type SceneDocument, type SceneNode } from "@3js-studio/scene";
import * as THREE from "three";

export type V3 = [number, number, number];

/** boa-ray's cosⁿ exponent for a `directional` amount (boa-ray-import directional_exponent): interpolated in log(n + 1). */
const EXPONENTS: [number, number][] = [
  [0, 0],
  [0.1, 0.3],
  [0.2, 0.73],
  [0.25, 1.0],
  [0.3, 1.34],
  [0.4, 2.27],
  [0.5, 3.82],
  [0.6, 6.67],
  [0.7, 12.8],
  [0.75, 19.0],
  [0.8, 30.4],
  [0.9, 124.0],
  [0.95, 500.0],
  [1.0, 7100.0],
];
export function directionalExponent(d: number): number {
  const x = Math.min(Math.max(d, 0), 1);
  let i = EXPONENTS.findIndex((_, k) => k > 0 && x <= EXPONENTS[k]![0]) - 1;
  if (i < 0) i = EXPONENTS.length - 2;
  const [d0, n0] = EXPONENTS[i]!;
  const [d1, n1] = EXPONENTS[i + 1]!;
  const t = (x - d0) / (d1 - d0);
  const log = (n: number) => Math.log(n + 1);
  return Math.exp(log(n0) + (log(n1) - log(n0)) * t) - 1;
}

/** How a lamp's row reads (table texel 0's w): a rectangle, a Spot, a Direct light whose cone is round or a rectangle. */
export const LAMP_KIND = { rect: 0, spot: 1, round: 2, shaft: 3 } as const;

export interface Lamp {
  pass: string;
  name: string;
  /**
   * What it is, a rectangle when left out. A Spot's `intensity` is its radiant intensity (I / d² falls on what faces it) and `cone` its
   * half-angles' cosines (full inside the first, none past the second); a Direct light's `intensity` is its irradiance and `cone` its
   * half-sizes in metres (Hotspot across X and Y, Falloff across X and Y).
   */
  kind?: keyof typeof LAMP_KIND;
  cone?: [number, number, number, number];
  /** Its own settings, before keys. */
  color: THREE.Color;
  intensity: number;
  width: number;
  length: number;
  /** cosⁿ lobe and the share of the light in it (0 for a plain light). */
  n: number;
  s: number;
  invisible: boolean;
  reflections: boolean;
  doubleSided: boolean;
  diffuse: number;
  specular: number;
  /** Whether its light is scattered by the fog (fogPointGlow draws the lamps marked so). */
  scatters?: boolean;
  /**
   * A beam from high above (skylight.ts): its light scatters only in a haze layer `depth` metres deep, `gain` times the fog's density,
   * its shape and the haze's own the air volume's (litAir.ts `LitAir.makeBeam`); the lamp stands `above` metres over the layer's top (in height,
   * back along its axis). With `volume`, it is the one strand of the beam that falls through the main lamp's opening, and `reach` how much of it goes
   * on below the layer to where that lamp's light lands (0 to 1).
   */
  haze?: { depth: number; gain: number; above: number; reach: number };
  /**
   * How the fog shows a lamp without a haze layer: `gain` times the fog's density along its light (dustier air there), from `begin` metres
   * down its way, coming in over `fade` (an opening its light falls through: above it the light is out of sight).
   */
  air?: { gain: number; begin: number; fade: number };
  /**
   * Its light through what stands still before it is worked out as a volume (litAir.ts), which the fog and the dust read in place of a shadow
   * ray against every opening: only what isn't in the volume (Occluder.inVolume) is still tested.
   */
  volume?: boolean;
  /** The narrow part of a rectangle's light that gets past what stands in its way, where the fog looks for it: which way, and the cosine of how wide. */
  through?: { way: [number, number, number]; cos: number };
}

/** A lamp of a scene's document, which keys its intensity and its place. */
export interface SceneLamp extends Lamp {
  doc: SceneDocument;
  node: Id;
  object: Id;
}

/** A lamp at a frame: centre, half-width and half-length vectors, the way it faces, and its radiance. */
export interface LampAt {
  centre: THREE.Vector3;
  u: THREE.Vector3;
  v: THREE.Vector3;
  facing: THREE.Vector3;
  radiance: THREE.Color;
}

export interface Occluder {
  name: string;
  doc: SceneDocument;
  node: Id;
  /**
   * "box": centre and three half-axis vectors; "quad": four corners in order; "outline": a flat piece by its edges, its centre and its
   * two half-axes across. In the node's own space (Max's, Z up).
   */
  kind: "box" | "quad" | "outline";
  local: V3[];
  /** An outline's edges, holes' too, four numbers each: x0, y0, x1, y1 in shares of its half-axes. Inside is by the even-odd rule. */
  edges?: Float32Array;
  /** Lamps of these passes are shadowed by it. */
  shadows: Set<string>;
  /** Mirror rays toward lamps of these passes stop at it. */
  reflections: Set<string>;
  /** It is in the main lamp's light volume (Lamp.volume). */
  inVolume?: boolean;
}

const THREE_TO_MAX = new THREE.Matrix4().makeRotationX(Math.PI / 2);

/** A node's transform at a frame: its own keys (position, rotation, scale) over its document's values, up the hierarchy. */
export function nodeMatrixAt(doc: SceneDocument, id: Id, frame: number): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const tracks = doc.animation?.tracks ?? {};
  for (let n: SceneNode | undefined = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) {
    const key = (part: string) => {
      const track = tracks[`node:${n!.id}|transform|${part}`];
      return track ? (sampleTrack(track, frame) as number[] | undefined) : undefined;
    };
    const p = key("position") ?? n.transform.position;
    const r = key("rotation") ?? n.transform.rotation;
    const s = key("scale") ?? n.transform.scale;
    m.premultiply(new THREE.Matrix4().compose(new THREE.Vector3(...(p as V3)), new THREE.Quaternion(...(r as [number, number, number, number])), new THREE.Vector3(...(s as V3))));
  }
  // A node aimed at another (a target light or camera, `lookAt`) turns to it, as the studio keeps it (targets.ts): its −Z at the target,
  // turned +90° about X into Max's frame.
  const node = doc.nodes[id];
  if (node?.lookAt && doc.nodes[node.lookAt] && node.lookAt !== id) {
    const eye = new THREE.Vector3();
    const scale = new THREE.Vector3();
    m.decompose(eye, new THREE.Quaternion(), scale);
    const at = new THREE.Vector3().setFromMatrixPosition(nodeMatrixAt(doc, node.lookAt, frame));
    const along = at.clone().sub(eye);
    if (along.lengthSq() > 1e-12) {
      const up = Math.abs(along.normalize().y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
      const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(eye, at, up)).multiply(AIM_FRAME);
      m.compose(eye, turn, scale);
    }
  }
  return m;
}
const AIM_FRAME = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

/** A node's object space (Max's, Z up) in Max's world at a frame. */
export function objectToMaxAt(doc: SceneDocument, id: Id, frame: number): THREE.Matrix4 {
  const m = nodeMatrixAt(doc, id, frame).multiply(MAX_TO_THREE);
  const offset = doc.nodes[id]?.objectOffset;
  if (offset) m.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...offset.position), new THREE.Quaternion(...offset.rotation), new THREE.Vector3(...offset.scale)));
  return m.premultiply(THREE_TO_MAX);
}

const num = (p: Record<string, unknown>, k: string, d: number) => (typeof p[k] === "number" ? (p[k] as number) : d);

/** A Spot or a Direct light as a lamp (null for another type): lengths in metres, as the scenes real time reads are. */
function beamOf(type: string, p: Record<string, unknown>): Pick<Lamp, "kind" | "cone"> | null {
  if (type === "spotLight") {
    // Full angles in Max; the light fades from Hotspot out to Falloff.
    const fall = THREE.MathUtils.degToRad(Math.max(num(p, "falloff", 45), 0.5)) / 2;
    const hot = Math.min(THREE.MathUtils.degToRad(num(p, "hotspot", 43)) / 2, fall - 1e-4);
    return { kind: "spot", cone: [Math.cos(hot), Math.cos(fall), 0, 0] };
  }
  if (type === "directLight") {
    const c = directCone(p);
    const all = 1e6;
    return c ? { kind: c.shape === "circle" ? "round" : "shaft", cone: [...c.hot, ...c.fall] } : { kind: "round", cone: [all, all, all, all] };
  }
  return null;
}

/** Every enabled plane, disc, Spot and Direct light of a document, as a lamp of `pass`. */
export function lampsOf(doc: SceneDocument, pass: string): SceneLamp[] {
  const out: SceneLamp[] = [];
  for (const node of Object.values(doc.nodes)) {
    const obj = node.object ? doc.objects[node.object] : undefined;
    const base = obj?.base as { kind?: string; type?: string; params?: Record<string, unknown> } | undefined;
    if (!obj || base?.kind !== "light" || !base.type) continue;
    const p = base.params ?? {};
    const beam = beamOf(base.type, p);
    if (!beam && base.type !== "planeLight" && base.type !== "discLight") continue;
    if (p.enabled === false || node.hidden) continue;
    const d = num(p, "directional", 0);
    const w = base.type === "discLight" ? num(p, "radius", 0) * Math.sqrt(Math.PI) : num(p, "width", 0);
    const l = base.type === "discLight" ? w : num(p, "length", 0);
    out.push({
      ...beam,
      pass,
      name: node.name,
      doc,
      node: node.id,
      object: obj.id,
      color: new THREE.Color(typeof p.color === "string" ? p.color : "#ffffff"),
      intensity: num(p, "intensity", 1),
      width: w,
      length: l,
      n: d > 0 ? directionalExponent(d) : 0,
      s: d > 0 ? (d >= 1 ? 1 : Math.min(Math.max(num(p, "directionalStrength", 0.9), 0), 1)) : 0,
      // A point or parallel rays have no shape to see, in a mirror or out of it.
      invisible: beam !== null || p.invisible === true,
      reflections: !beam && p.affectReflections !== false,
      doubleSided: p.doubleSided === true,
      diffuse: p.affectDiffuse === undefined ? 1 : num(p, "affectDiffuse", 1),
      specular: p.affectSpecular === undefined ? 1 : num(p, "affectSpecular", 1),
    });
  }
  return out;
}

/** A lamp's intensity at a frame: its key there, or its own setting. */
export function intensityAt(lamp: SceneLamp, frame: number): number {
  const track = lamp.doc.animation?.tracks?.[`object:${lamp.object}|base|params|intensity`];
  return track ? ((sampleTrack(track, frame) as number | undefined) ?? lamp.intensity) : lamp.intensity;
}

/** A lamp at a frame: its keyed intensity, and its place if it rides on something keyed. */
export function lampAt(lamp: SceneLamp, frame: number, level = 1): LampAt {
  const m = objectToMaxAt(lamp.doc, lamp.node, frame);
  const intensity = intensityAt(lamp, frame);
  const centre = new THREE.Vector3().setFromMatrixPosition(m);
  // A rectangle's half-sizes; a beam's own X and Y, a metre each.
  const [w, l] = lamp.kind && lamp.kind !== "rect" ? [1, 1] : [lamp.width / 2, lamp.length / 2];
  const u = new THREE.Vector3(1, 0, 0).transformDirection(m).multiplyScalar(w);
  const v = new THREE.Vector3(0, 1, 0).transformDirection(m).multiplyScalar(l);
  // It shines down its own −Z (as the studio's views and boa-ray have it).
  const facing = new THREE.Vector3(0, 0, -1).transformDirection(m);
  return { centre, u, v, facing, radiance: lamp.color.clone().multiplyScalar(intensity * level) };
}

/** Whether a lamp's rays are all one way (a Direct light), not from a point. */
export const isParallel = (lamp: Lamp): boolean => lamp.kind === "round" || lamp.kind === "shaft";

/** The strongest radiant intensity a lamp sends (a rectangle's on its axis, W/sr), or a Direct light's irradiance. */
export function peakOf(lamp: Lamp): number {
  if (lamp.kind && lamp.kind !== "rect") return lamp.intensity;
  return lamp.intensity * lamp.width * lamp.length * (1 - lamp.s + lamp.s * (lamp.n + 1));
}

/** Whether an object is seen by neither the camera nor reflections and still casts shadows: it is there only to shape light. */
export function shapesLight(node: SceneNode): boolean {
  const f = renderFlagsOf(node);
  return !node.hidden && f.renderable && f.castShadows && !f.visibleToCamera && !f.visibleToReflections;
}

/** The Boxes of a document that are there only to shape light, as occluders of `passes`' lamps that no mirror ray meets. */
export function shapingBoxesOf(doc: SceneDocument, passes: Set<string>): Occluder[] {
  const out: Occluder[] = [];
  for (const node of Object.values(doc.nodes)) {
    const base = node.object ? (doc.objects[node.object]?.base as { kind?: string; type?: string; params?: Record<string, unknown> } | undefined) : undefined;
    if (base?.kind === "primitive" && base.type === "box" && shapesLight(node)) out.push(boxOccluder(node.name, doc, node.id, base.params ?? {}, passes, new Set()));
  }
  return out;
}

/** A Box primitive as an occluder: Max's box stands on its pivot, width along X, length along Y, height up Z. */
export function boxOccluder(name: string, doc: SceneDocument, node: Id, p: Record<string, unknown>, shadows: Set<string>, reflections: Set<string>, part?: { x: [number, number]; y?: [number, number]; z?: [number, number] }): Occluder {
  const w = num(p, "width", 0);
  const l = num(p, "length", 0);
  const h = num(p, "height", 0);
  // A part of the box (a jamb of a frame cut between its jambs): its own extents along each axis, local.
  const x = part?.x ?? [-w / 2, w / 2];
  const y = part?.y ?? [-l / 2, l / 2];
  const z = part?.z ?? [0, h];
  const c: V3 = [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2];
  return { name, doc, node, kind: "box", local: [c, [(x[1] - x[0]) / 2, 0, 0], [0, (y[1] - y[0]) / 2, 0], [0, 0, (z[1] - z[0]) / 2]], shadows, reflections };
}

/** How far (m) an outline may stray from the piece's own edges: less than any lamp softens, and a ray tests every edge left. */
const OUTLINE_WITHIN = 0.0015;

/** An outline's edges chained into its loops, each with the points that stay within `tolerance` of the line dropped (Douglas and Peucker). */
function simplified(edges: { a: THREE.Vector3; b: THREE.Vector3 }[], key: (p: THREE.Vector3) => string, tolerance: number): [THREE.Vector3, THREE.Vector3][] {
  const at = new Map<string, { a: THREE.Vector3; b: THREE.Vector3 }[]>();
  for (const e of edges) for (const p of [e.a, e.b]) at.set(key(p), [...(at.get(key(p)) ?? []), e]);
  const left = new Set(edges);
  const out: [THREE.Vector3, THREE.Vector3][] = [];
  const thin = (line: THREE.Vector3[]): THREE.Vector3[] => {
    const [a, b] = [line[0]!, line.at(-1)!];
    const span = new THREE.Line3(a, b);
    let far = 0;
    let where = 0;
    for (let i = 1; i < line.length - 1; i++) {
      const d = a.distanceToSquared(b) < 1e-12 ? line[i]!.distanceTo(a) : line[i]!.distanceTo(span.closestPointToPoint(line[i]!, true, new THREE.Vector3()));
      if (d > far) [far, where] = [d, i];
    }
    return far > tolerance ? [...thin(line.slice(0, where + 1)).slice(0, -1), ...thin(line.slice(where))] : [a, b];
  };
  while (left.size) {
    const first = left.values().next().value!;
    left.delete(first);
    const loop = [first.a, first.b];
    for (;;) {
      const end = loop.at(-1)!;
      const next = at.get(key(end))!.find((e) => left.has(e));
      if (!next) break;
      left.delete(next);
      loop.push(key(next.a) === key(end) ? next.b : next.a);
    }
    const kept = thin(loop);
    for (let i = 0; i + 1 < kept.length; i++) out.push([kept[i]!, kept[i + 1]!]);
  }
  return out;
}

/**
 * A flat piece of cooked geometry as an outline that casts shadows, holes and all, from its triangles (`points`, three a triangle, in the
 * space its occluder is given in): the edges of one side of it, taken onto its plane. A thick piece (a slab with an opening through it)
 * goes by the side facing `toward` the light, its thickness left out. Null for no triangles.
 */
export function outlineOccluder(name: string, doc: SceneDocument, points: THREE.Vector3[], toward: THREE.Vector3, shadows: Set<string>, reflections: Set<string>): Occluder | null {
  const tris: { p: THREE.Vector3[]; n: THREE.Vector3 }[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const p = points.slice(i, i + 3);
    const n = p[1]!.clone().sub(p[0]!).cross(p[2]!.clone().sub(p[0]!));
    if (n.lengthSq() > 1e-18) tris.push({ p, n });
  }
  // One side: the faces toward the light, or a single sheet's faces when they all look away.
  let side = tris.filter((t) => t.n.dot(toward) > 0.05 * t.n.length());
  if (!side.length) side = tris.filter((t) => t.n.dot(toward) < -0.05 * t.n.length());
  if (!side.length) return null;
  const normal = side.reduce((a, t) => a.add(t.n.clone().multiplyScalar(Math.sign(t.n.dot(toward)))), new THREE.Vector3()).normalize();
  const u = new THREE.Vector3(0, 0, 1).cross(normal);
  if (u.lengthSq() < 1e-6) u.set(1, 0, 0);
  u.normalize();
  const v = normal.clone().cross(u);
  const all = side.flatMap((t) => t.p);
  const span = (a: THREE.Vector3) => all.reduce<[number, number]>(([lo, hi], p) => [Math.min(lo, p.dot(a)), Math.max(hi, p.dot(a))], [Infinity, -Infinity]);
  const [[u0, u1], [v0, v1], [n0, n1]] = [span(u), span(v), span(normal)];
  const centre = u.clone().multiplyScalar((u0 + u1) / 2).addScaledVector(v, (v0 + v1) / 2).addScaledVector(normal, (n0 + n1) / 2);
  const [hu, hv] = [Math.max((u1 - u0) / 2, 1e-6), Math.max((v1 - v0) / 2, 1e-6)];
  // An edge two triangles share is inside; one with a single triangle is on the outline (corners within 0.01 mm are one).
  const key = (p: THREE.Vector3) => `${Math.round(p.x * 1e5)},${Math.round(p.y * 1e5)},${Math.round(p.z * 1e5)}`;
  const edges = new Map<string, { a: THREE.Vector3; b: THREE.Vector3; n: number }>();
  for (const t of side)
    for (let i = 0; i < 3; i++) {
      const [a, b] = [t.p[i]!, t.p[(i + 1) % 3]!];
      const id = [key(a), key(b)].sort().join("|");
      const was = edges.get(id);
      if (was) was.n++;
      else edges.set(id, { a, b, n: 1 });
    }
  const at = (p: THREE.Vector3): [number, number] => [(p.dot(u) - (u0 + u1) / 2) / hu, (p.dot(v) - (v0 + v1) / 2) / hv];
  const out = simplified([...edges.values()].filter((e) => e.n === 1), key, OUTLINE_WITHIN).flatMap(([a, b]) => [...at(a), ...at(b)]);
  if (!out.length) return null;
  const xyz = (p: THREE.Vector3): V3 => [p.x, p.y, p.z];
  return { name, doc, node: "", kind: "outline", local: [xyz(centre), xyz(u.multiplyScalar(hu)), xyz(v.multiplyScalar(hv))], edges: new Float32Array(out), shadows, reflections };
}

/** An occluder at a frame, in Max's world: box and outline (centre and half-axes) or quad (corners). */
export function occluderAt(o: Occluder, frame: number): THREE.Vector3[] {
  // An occluder with no node is given in the documents' world already (a piece of geometry measured once, unmoving).
  const m = o.node ? objectToMaxAt(o.doc, o.node, frame) : new THREE.Matrix4();
  if (o.kind !== "quad") {
    const c = new THREE.Vector3(...o.local[0]!).applyMatrix4(m);
    const linear = new THREE.Matrix3().setFromMatrix4(m);
    return [c, ...o.local.slice(1).map((a) => new THREE.Vector3(...a).applyMatrix3(linear))];
  }
  return o.local.map((p) => new THREE.Vector3(...p).applyMatrix4(m));
}

// ---- Packing for a shader: one RGBA32F row of 8 texels a record ---------------------------------------------------------
// Lamp rows: 0 centre, kind (LAMP_KIND) | 1 u, pass | 2 v, n | 3 facing, s | 4 radiance, flags | 5 shadow mask, reflect mask, diffuse, specular
// | 6 haze depth, gain, reach, height above the layer; or 0, Lamp.air (a fade of 0: none) | 7 a Spot's or a Direct light's cone (Lamp.cone), or a rectangle's Lamp.through
// A lamp's flags: 2 mirrored, 8 double-sided, 16 the fog scatters it, 32 its light volume (Lamp.volume). An occluder's shadow mask: a bit a pass
// (passBit), and LIVE_BIT for one no light volume holds.
// Occluder rows: 0 point 0, kind (1 box, 2 quad, 3 outline) | 1 point 1, shadow mask | 2 point 2, reflect mask | 3 point 3, 0
// Box: point 0 centre, points 1..3 half-axes. Quad: four corners. Outline: centre, two half-axes, its normal; 4 the row its edges start
// at, how many. The edges' rows come after every occluder, an edge a texel (Occluder.edges).
export const RECORD_TEXELS = 8;

export interface LampTable {
  data: Float32Array;
  /** Rows: lamps first, then occluders. */
  rows: number;
  /** Each pass's lamps' first row and count. */
  passes: Record<string, [number, number]>;
  occluders: [number, number];
}

/**
 * The groups in the order their rows are packed, and how the water (waterSurface.ts) draws each: "a" and "e" light it (their light baked on
 * its plane, planeLight.ts, their shadows soft) and are mirrored in it; "c" is only mirrored; "w" lights it unbaked, for what moves with the page. "b", "d" and "f"
 * are spare: packed, and shown alone for checks.
 */
export const PASS_ORDER = "aebcdfw";
/** The mask's bit of an occluder no light volume holds (Occluder.inVolume); and the bit a pass's letter stands for. */
export const LIVE_BIT = 128;
export const passBit = (pass: string) => 1 << Math.max(0, PASS_ORDER.indexOf(pass));

export function packLamps(lamps: { lamp: Lamp; at: LampAt }[], occluders: { o: Occluder; at: THREE.Vector3[] }[], into?: Float32Array): LampTable {
  const edgeRows = occluders.map(({ o }) => Math.ceil((o.edges?.length ?? 0) / (4 * RECORD_TEXELS)));
  const rows = lamps.length + occluders.length + edgeRows.reduce((a, b) => a + b, 0);
  const data = into && into.length >= rows * RECORD_TEXELS * 4 ? into : new Float32Array(Math.max(1, rows) * RECORD_TEXELS * 4);
  data.fill(0);
  const put = (row: number, texel: number, a: number, b: number, c: number, d: number) => data.set([a, b, c, d], (row * RECORD_TEXELS + texel) * 4);
  const passes: Record<string, [number, number]> = {};
  // A pass nothing shadows needs no shadow rays: its lamps carry no mask.
  let shadowed = 0;
  for (const { o } of occluders) for (const p of o.shadows) shadowed |= passBit(p);
  const order = [...lamps].sort((x, y) => PASS_ORDER.indexOf(x.lamp.pass) - PASS_ORDER.indexOf(y.lamp.pass));
  order.forEach(({ lamp, at }, row) => {
    const span = passes[lamp.pass] ?? [row, 0];
    span[1]++;
    passes[lamp.pass] = span;
    put(row, 0, at.centre.x, at.centre.y, at.centre.z, LAMP_KIND[lamp.kind ?? "rect"]);
    put(row, 1, at.u.x, at.u.y, at.u.z, PASS_ORDER.indexOf(lamp.pass));
    put(row, 2, at.v.x, at.v.y, at.v.z, lamp.n);
    put(row, 3, at.facing.x, at.facing.y, at.facing.z, lamp.s);
    put(row, 4, at.radiance.r, at.radiance.g, at.radiance.b, (lamp.reflections ? 2 : 0) | (lamp.doubleSided ? 8 : 0) | (lamp.scatters ? 16 : 0) | (lamp.volume ? 32 : 0));
    put(row, 5, passBit(lamp.pass) & shadowed, passBit(lamp.pass), lamp.diffuse, lamp.specular);
    if (lamp.cone) put(row, 7, ...lamp.cone);
    else if (lamp.through) put(row, 7, ...lamp.through.way, lamp.through.cos);
    if (lamp.air) put(row, 6, 0, lamp.air.gain, lamp.air.begin, lamp.air.fade);
    if (lamp.haze) put(row, 6, lamp.haze.depth, lamp.haze.gain, lamp.haze.reach, lamp.haze.above);
  });
  let edgeRow = order.length + occluders.length;
  occluders.forEach(({ o, at }, k) => {
    const row = order.length + k;
    let shadow = o.inVolume ? 0 : LIVE_BIT;
    let reflect = 0;
    for (const p of o.shadows) shadow |= passBit(p);
    for (const p of o.reflections) reflect |= passBit(p);
    if (o.kind === "outline") {
      const [c, u, v] = at as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
      const n = u.clone().cross(v).normalize();
      put(row, 0, c.x, c.y, c.z, 3);
      put(row, 1, u.x, u.y, u.z, shadow);
      put(row, 2, v.x, v.y, v.z, reflect);
      put(row, 3, n.x, n.y, n.z, 0);
      put(row, 4, edgeRow, o.edges!.length / 4, 0, 0);
      data.set(o.edges!, edgeRow * RECORD_TEXELS * 4);
      edgeRow += edgeRows[k]!;
      return;
    }
    // The other occluders go as boxes: a flat quad as a box a millimetre thick over its corners.
    let [p0, p1, p2, p3] = at as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
    if (o.kind === "quad") {
      const c = p0.clone().add(p1).add(p2).add(p3).multiplyScalar(0.25);
      const ax = p1.clone().sub(p0).add(p2.clone().sub(p3)).multiplyScalar(0.25);
      const ay = p3.clone().sub(p0).add(p2.clone().sub(p1)).multiplyScalar(0.25);
      const az = ax.clone().cross(ay).normalize().multiplyScalar(0.001);
      [p0, p1, p2, p3] = [c, ax, ay, az];
    }
    put(row, 0, p0.x, p0.y, p0.z, 1);
    put(row, 1, p1.x, p1.y, p1.z, shadow);
    put(row, 2, p2.x, p2.y, p2.z, reflect);
    put(row, 3, p3.x, p3.y, p3.z, 0);
  });
  return { data, rows, passes, occluders: [order.length, occluders.length] };
}
