// A scene's lengths taken into another unit, as 3ds Max rescales what it merges from a file in another System Unit: the
// numbers change so the things keep their size (a 1 m box merged into a centimetre scene is 100 cm, not 1 cm). Merge
// uses it; anything that brings one document into another can.
import type { AnimTrack } from "./animation.ts";
import { isCable, laidOf, rescaledLaid, settingsMark } from "./cables.ts";
import { type LengthUnit, METRES_PER, type SceneDocument, type Transform, unitsOf, type Vec3 } from "./document.ts";
import { objectSpec } from "./lights.ts";
import { scaledMesh } from "./surfaces.ts";

/** The settings of a modifier type that are lengths (from the engine's table, which this package doesn't import). */
export type ModifierLengths = (type: string) => { lengths: string[]; matrices: string[]; extents: string[] };

const times = (v: unknown, k: number): unknown => (typeof v === "number" ? v * k : Array.isArray(v) && v.every((c) => typeof c === "number") ? v.map((c) => c * k) : v);
/** A matrix as rows (x, y, z, then the move): only the move is a length. */
const moved = (m: unknown, k: number): unknown => (Array.isArray(m) && m.length === 4 && Array.isArray(m[3]) ? [m[0], m[1], m[2], times(m[3], k)] : m);
/** A box as two corners. */
const boxed = (b: unknown, k: number): unknown => (Array.isArray(b) && b.length === 2 ? [times(b[0], k), times(b[1], k)] : b);
const context = (c: unknown, k: number): unknown => (c && typeof c === "object" && "frame" in c ? { ...(c as object), frame: moved((c as { frame: unknown }).frame, k), box: boxed((c as unknown as { box: unknown }).box, k) } : c);

/**
 * The document in the unit `to`, its own unit's lengths scaled to it: places, object offsets, primitives', shapes',
 * lights' and cameras' length settings, Editable Poly vertices, spline knots, modifiers' lengths (with their gizmo
 * moves, boxes and contexts), and keys on any of these. A mesh from a file keeps its numbers and is scaled at its object
 * offset; a placed scene is cooked into the placer's unit already; a host app's generator works in the host's own.
 * Edit Poly's and Edit Spline's recorded steps keep their numbers (said by the caller if it matters).
 */
export function rescaled(source: SceneDocument, to: LengthUnit, modifierLengths: ModifierLengths): SceneDocument {
  const from = unitsOf(source);
  const k = METRES_PER[from] / METRES_PER[to];
  const doc = structuredClone(source);
  doc.units = to;
  if (k === 1) return doc;
  const scaleOffset = (t: Transform | undefined): Transform => ({ position: t?.position ?? [0, 0, 0], rotation: t?.rotation ?? [0, 0, 0, 1], scale: (t?.scale ?? [1, 1, 1]).map((s) => s * k) as Transform["scale"] });
  // A note's view moves with the numbers; its marks are objects, rescaled with the rest.
  for (const note of Object.values(doc.notes ?? {})) {
    const v = (p: Vec3) => times(p, k) as Vec3;
    if (note.camera) {
      const view = note.camera.view as { target?: Vec3; distance?: number; height?: number } | undefined;
      note.camera = {
        ...note.camera,
        position: v(note.camera.position),
        target: v(note.camera.target),
        ...(note.camera.height !== undefined && { height: note.camera.height * k }),
        ...(view && { view: { ...view, ...(view.target && { target: v(view.target) }), ...(view.distance !== undefined && { distance: view.distance * k }), ...(view.height !== undefined && { height: view.height * k }) } }),
      };
    }
  }
  const objectLengths = new Map<string, Set<string>>();
  for (const node of Object.values(doc.nodes)) {
    node.transform.position = times(node.transform.position, k) as Transform["position"];
    if (node.joint?.kind === "slide") {
      const { zero, from, to } = node.joint;
      node.joint = { ...node.joint, zero: times(zero, k) as Vec3, ...(from !== undefined && { from: from * k }), ...(to !== undefined && { to: to * k }) };
    }
    if (node.objectOffset) node.objectOffset.position = times(node.objectOffset.position, k) as Transform["position"];
    const object = node.object ? doc.objects[node.object] : undefined;
    if (node.follows?.offset) node.follows.offset.position = times(node.follows.offset.position, k) as Transform["position"];
    // A file's mesh keeps its numbers: scaled where it sits on its node.
    if (object?.base.kind === "import") node.objectOffset = scaleOffset(node.objectOffset);
  }
  for (const object of Object.values(doc.objects)) {
    const base = object.base;
    if (base.kind === "primitive" || base.kind === "shape" || base.kind === "light" || base.kind === "camera" || base.kind === "helper") {
      const lengths = new Set((objectSpec(base.type)?.parameters ?? []).filter((p) => p.unit === "length").map((p) => p.name));
      objectLengths.set(object.id, lengths);
      const was = isCable(base) ? settingsMark(base.params) : "";
      for (const name of lengths) if (name in base.params) base.params[name] = times(base.params[name], k) as never;
      if (isCable(base)) {
        const fresh = laidOf(base.params)?.by === was;
        rescaledLaid(base.params, k);
        const laid = laidOf(base.params);
        if (fresh && laid) laid.by = settingsMark(base.params);
      }
    } else if (base.kind === "poly") base.mesh = scaledMesh(base.mesh, k);
    else if (base.kind === "spline") {
      for (const spline of base.shape.splines)
        for (const knot of spline.knots) {
          knot.point = times(knot.point, k) as typeof knot.point;
          if (knot.in) knot.in = times(knot.in, k) as typeof knot.in;
          if (knot.out) knot.out = times(knot.out, k) as typeof knot.out;
        }
      if (base.shape.render) base.shape.render.thickness *= k;
    }
    if (object.contexts) for (const [id, c] of Object.entries(object.contexts)) object.contexts[id] = context(c, k) as never;
  }
  const modifierLengthsOf = new Map<string, Set<string>>();
  for (const m of Object.values(doc.modifiers)) {
    const spec = modifierLengths(m.type);
    modifierLengthsOf.set(m.id, new Set(spec.lengths));
    for (const name of spec.lengths) if (name in m.params) m.params[name] = times(m.params[name], k) as never;
    for (const name of spec.matrices) if (name in m.params) m.params[name] = moved(m.params[name], k) as never;
    for (const name of spec.extents) if (name in m.params) m.params[name] = boxed(m.params[name], k) as never;
    if (m.params.context) m.params.context = context(m.params.context, k) as never;
  }
  // Keys on a length: a node's place, or a length setting of an object or a modifier.
  const isLength = (path: string): boolean => {
    const parts = path.split("/");
    const [table, id] = parts[0]!.split(":");
    if (table === "node") return path.endsWith("/transform/position") || path.endsWith("/objectOffset/position");
    if (table === "object" && parts[1] === "base" && parts[2] === "params") return !!objectLengths.get(id!)?.has(parts[3]!);
    if (table === "modifier" && parts[1] === "params") return !!modifierLengthsOf.get(id!)?.has(parts[2]!);
    return false;
  };
  for (const track of Object.values(doc.animation?.tracks ?? {}) as AnimTrack[]) if (isLength(track.path)) for (const key of track.keys) key.v = times(key.v, k) as never;
  return doc;
}
