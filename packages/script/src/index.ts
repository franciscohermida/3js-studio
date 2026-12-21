// The studio's scripting API, as MAXScript is to Max: objects to make and handles to change them, working on any
// document-holding editor (the app's SceneModel, or a room's draft on the server), through path writes only. So what a
// script does undoes, saves and shares as any edit. Axes are Max's (Z up) wherever a position, turn or scale is
// given; the document's world is Y up, and this is the one place that crosses over. No three.js, no Vue, no wasm:
// it runs in a Worker.
//
// `tools.ts` lists the same things as typed tools, for MCP and WebMCP.
import {
  cameraDefaults,
  cameraSpec,
  DEFAULT_LAYER,
  emptyDocument,
  helperDefaults,
  isHelperType,
  isKeyableValue,
  type AnimClip,
  type AnimTrack,
  type TimeTag,
  isLightType,
  type KeyKind,
  type OutOfRange,
  lightTypeOf,
  isShapeType,
  lightDefaults,
  newId,
  newAnimation,
  objectSpec,
  type Path,
  type PolyMesh,
  peek,
  inSceneUnits,
  primitiveDefaults,
  primitiveSpec,
  RENDER_SETUP_DEFAULTS,
  type RenderSetup,
  sampleTrack,
  type SceneDocument,
  type SceneNode,
  type SceneObject,
  type Transform,
  shapeDefaults,
  type SplineData,
  trackId,
  trackPath,
  type Value,
  shiftedTrack,
  withKey,
  withKeys,
} from "@3js-studio/scene";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";
import panelsData from "@3js-studio/behaviour/data/panels/max.json" with { type: "json" };
import { keepWorld } from "./link.ts";
import { documentProblem as problemOf, emptyDocument as newDocument, RENDER_DEFAULTS, type RenderFlags, renderFlagsOf, unitsOf, write as writePath } from "@3js-studio/scene";

import { sweepSectionSize } from "./sweepSections.ts";
export { runTool, type ToolDef, TOOLS, toolByName } from "./tools.ts";
export { SWEEP_SECTIONS, sweepSectionAsDrawn, sweepSectionSize } from "./sweepSections.ts";

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

/** What the API writes through: `SceneModel` has it all. */
export interface Editable {
  doc: SceneDocument;
  set(path: Path, value: Value | object | undefined, options?: { label?: string; merge?: string }): void;
  transact(label: string, body: () => void): void;
}

const WIRE = ["#c4453a", "#d98a3d", "#d9c23d", "#6fb04a", "#3da68f", "#4a8fd9", "#7a5fd9", "#c45fa8"];

// Max (x, y, z) is the document's (x, z, −y): a turn about X by −90° takes one to the other.
export const toWorld = ([x, y, z]: Vec3): Vec3 => [x, z, -y];
export const fromWorld = ([x, y, z]: Vec3): Vec3 => [x, -z, y];
const quatToWorld = ([x, y, z, w]: Quat): Quat => [x, z, -y, w];
const quatFromWorld = ([x, y, z, w]: Quat): Quat => [x, -z, y, w];
// A scale lies along the node's own axes, which the same turn relabels, and has no sign to change.
const scaleToWorld = ([x, y, z]: Vec3): Vec3 => [x, z, y];
const scaleFromWorld = ([x, y, z]: Vec3): Vec3 => [x, z, y];

/** Max's order for Euler angles in degrees: X, then Y, then Z, about the world's axes. */
export function eulerToQuat([rx, ry, rz]: Vec3): Quat {
  const h = Math.PI / 360;
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(rx * h), Math.sin(rx * h), Math.cos(ry * h), Math.sin(ry * h), Math.cos(rz * h), Math.sin(rz * h)];
  return [sx * cy * cz - cx * sy * sz, cx * sy * cz + sx * cy * sz, cx * cy * sz - sx * sy * cz, cx * cy * cz + sx * sy * sz];
}

export function quatToEuler([x, y, z, w]: Quat): Vec3 {
  const d = 180 / Math.PI;
  const sy = 2 * (w * y - z * x);
  return [Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) * d, Math.asin(Math.max(-1, Math.min(1, sy))) * d, Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * d];
}

/** Where to put what is made: its name, place and colour, the rest of the options being its parameters. */
export interface MakeOptions {
  name?: string;
  /** Made linked to this object, with pos, rotation and scale in its frame (an assembly built in place). */
  parent?: string | NodeHandle;
  pos?: Vec3;
  /** Euler degrees, Max's axes. */
  rotation?: Vec3;
  scale?: Vec3;
  wirecolor?: string;
  [parameter: string]: unknown;
}

/** The Max panels' layouts, read for which settings hang on which switches (`withSwitches`). */
const maxPanels = panelsData as unknown as { modifiers: Record<string, { enabled?: Record<string, Record<string, unknown>> }[]> };

/**
 * A modifier's settings with the switches they need turned on: a value given while what it hangs on is off (Chamfer's
 * Min Angle Value under Limit Effect and Min Angle, both off by default, as in Max) does nothing, and an agent who gave
 * it meant it to act (in testing, 2026-12-07, an agent's hex nut had its Chamfer cut every edge). The switches come from the
 * panel's own rules (`enabled`, behaviour/data/panels); one given outright is kept. Returns the settings and the
 * switches turned on, to say so.
 */
export function withSwitches(type: string, params: Record<string, unknown>): { params: Record<string, unknown>; switched: string[] } {
  const spec = (modifierParameters as Record<string, { parameters: readonly { name: string; label: string }[] } | undefined>)[type];
  const rules: Record<string, Record<string, unknown>> = {};
  for (const group of (maxPanels.modifiers as Record<string, { enabled?: Record<string, Record<string, unknown>> }[] | undefined>)[type] ?? []) Object.assign(rules, group.enabled ?? {});
  if (!spec || !Object.keys(rules).length) return { params, switched: [] };
  // Each given setting by its own name, whether it was given by name or by its panel label.
  const nameOf = (k: string) => spec.parameters.find((p) => p.name === k || p.name.toLowerCase() === k.toLowerCase() || p.label.toLowerCase() === k.toLowerCase())?.name ?? k;
  const given = new Set(Object.keys(params).map(nameOf));
  const out = { ...params };
  const switched: string[] = [];
  const need = (name: string) => {
    for (const [onWhat, value] of Object.entries(rules[name] ?? {})) {
      if (given.has(onWhat)) continue;
      out[onWhat] = value;
      given.add(onWhat);
      switched.push(`${onWhat}: ${JSON.stringify(value)}`);
      need(onWhat);
    }
  };
  for (const name of [...given]) need(name);
  return { params: out, switched };
}


const NODE_KEYS = new Set(["name", "pos", "rotation", "scale", "wirecolor", "parent"]);
/** The maps the studio draws; their settings are the Material Editor's (packages/materials/src/specs.ts). */
const MAP_TYPES = ["noise", "gradient", "checker", "bitmap"];
/** Max's Boolean operations, as the modifier's panel adds operands (apps/studio/src/lib/booleans.ts). */
const BOOLEAN_OPERATIONS = ["union", "intersect", "subtract", "split", "merge", "attach", "insert"];
const KEY_KINDS = ["smooth", "linear", "step"];

export type CloneMode = "copy" | "instance" | "reference";

export class ScriptError extends Error {}

/**
 * A modifier's settings as the engine names them, each by its name or its label in the panel ("Angle", "Lower Limit"):
 * a wrong one is refused with what it has, where the engine would pass it over. Values are the engine's to hold to
 * Max's ranges.
 */
function modifierSettings(type: string, params: Record<string, unknown>, nodeOf: (which: unknown) => string, shapeProblem: (id: string) => string | null = () => null): Record<string, unknown> {
  const spec = (modifierParameters as Record<string, ModifierSpec | undefined>)[type];
  if (!spec) throw new ScriptError(`There is no modifier ${type}. Modifiers: ${Object.keys(modifierParameters).join(", ")}.`);
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => {
      // What the engine takes beside its table: a Boolean's operands, an Edit Poly's steps, an Unwrap's layout.
      if (ENGINE_SETTINGS.has(name)) return [name, value];
      // Loft's shapes, each at a level of the path in percent (Get Shape), kept by node as a picked spline is.
      if (type === "loft" && name === "shapes") {
        if (!Array.isArray(value)) throw new ScriptError("Loft's shapes are a list: [{ at: percent of the path, shape: a spline or shape }].");
        return [name, value.map((item) => {
          const { at, shape, node } = (item ?? {}) as { at?: unknown; shape?: unknown; node?: unknown };
          if (!Number.isFinite(at)) throw new ScriptError("Each of Loft's shapes says `at`, its level along the path in percent (0 to 100).");
          const id = nodeOf(shape ?? node);
          // Only a spline or shape can be one: anything else was dropped without a word (a review, 2026-12-07).
          const problem = shapeProblem(id);
          if (problem) throw new ScriptError(problem);
          return { at, node: id };
        })];
      }
      // Loft's deformation curves, [{ at: percent, value, in?, out? }], or null for none.
      if (type === "loft" && LOFT_CURVES.has(name)) {
        if (value !== null && !(Array.isArray(value) && value.every((k) => k && Number.isFinite((k as { at?: unknown }).at) && Number.isFinite((k as { value?: unknown }).value)))) throw new ScriptError(`Loft's ${name} is a curve, [{ at: percent of the path, value }], or null.`);
        return [name, value];
      }
      // Other objects, by name, id or handle: Conform's targets and where they stood before their own stacks.
      if (NODE_LISTS[type]?.includes(name)) {
        if (!Array.isArray(value)) throw new ScriptError(`${spec.label}'s ${name} is a list of objects.`);
        return [name, value.map(nodeOf)];
      }
      // Sweep's built-in section at a size of its own (open-formats' `sectionSize`: the section's own settings, as Max's
      // panel shows them, in the scene's unit: { length, width } for a Bar, { radius } for a Cylinder …). Without it a
      // section keeps Max's default size, 6 units across, far too big on a model in metres.
      if (type === "sweep" && name === "sectionSize") {
        if (value !== null && !(value && typeof value === "object" && Object.values(value).every((v) => typeof v === "boolean" || Number.isFinite(v)))) throw new ScriptError("Sweep's sectionSize is the section's own settings, { length: 0.02, width: 0.03 } for a Bar, or null.");
        return [name, value];
      }
      // A Boolean's switches beside its operands (open-formats' three-modifiers): `clean` (off unless true, as the engine since 0.6.22) joins each
      // input face's pieces back and drops points on straight runs; `selectSeam` passes the seam up as an edge selection,
      // as Max's Boolean does, so a Chamfer above chamfers the cut's edges alone.
      if (type === "boolean" && (name === "clean" || name === "selectSeam")) {
        if (typeof value !== "boolean") throw new ScriptError(`Boolean's ${name} is true or false.`);
        return [name, value];
      }
      const lower = name.toLowerCase();
      const found = spec.parameters.find((p) => p.name === name) ?? spec.parameters.find((p) => p.name.toLowerCase() === lower || labelName(p.label).toLowerCase() === lower);
      if (!found) throw new ScriptError(spec.parameters.length ? `${spec.label} has no setting ${name}. It has: ${spec.parameters.map((p) => p.name).join(", ")}.` : `${spec.label} has no setting ${name}.`);
      // A picked spline (Path Deform's path, Array's spline): kept as the node, never a copy of its shape.
      if (found.kind === "shape" && value !== null && (typeof value === "string" || value instanceof NodeHandle)) return [found.name, { node: nodeOf(value) }];
      if ((found.kind === "number" || found.kind === "integer") && !Number.isFinite(value)) throw new ScriptError(`${spec.label}'s ${found.name} is a number, not ${JSON.stringify(value)}.`);
      // A list setting given another shape (FFD's extent as { min, max } where it is [[min], [max]]) was taken and did
      // nothing, unsaid (an hour lost). Its default says the shape.
      const box = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((c) => Array.isArray(c) && c.length === 3 && c.every(Number.isFinite));
      if (found.kind === "extent" && value !== null && !box(value)) throw new ScriptError(`${spec.label}'s ${found.name} is a box as [[minX, minY, minZ], [maxX, maxY, maxZ]] (Max's axes, the object's own space), or null for the geometry's own; not ${JSON.stringify(value)}.`);
      if (value !== null && !sameShape(found.default, value)) throw new ScriptError(`${spec.label}'s ${found.name} is shaped as ${JSON.stringify(found.default)}, not ${JSON.stringify(value)}.`);
      return [found.name, value];
    }),
  );
}

/** The objects' map slots (a Fog Volume's Density Map) holding a map, as the paths of their settings. */
export function mapSlotsHolding(doc: SceneDocument, map: string): string[] {
  return Object.values(doc.objects).flatMap((o) => {
    const base = o.base;
    if (!("params" in base) || !("type" in base)) return [];
    const slots = objectSpec(base.type)?.parameters.filter((p) => p.kind === "map") ?? [];
    return slots.filter((p) => base.params[p.name] === map).map((p) => `object:${o.id}/base/params/${p.name}`);
  });
}

/** Whether a value has the shape of a list setting's default: a list where it is one, of lists where it is (numbers and flags are checked by kind). */
function sameShape(model: unknown, value: unknown): boolean {
  if (!Array.isArray(model)) return true;
  if (!Array.isArray(value)) return false;
  // A point or a colour ([x, y, z]) keeps its length.
  if (model.length && model.every((m) => typeof m === "number") && value.length !== model.length) return false;
  return !model.length || value.every((v) => !Array.isArray(model[0]) || sameShape(model[0], v));
}

const ENGINE_SETTINGS = new Set(["operands", "ops", "coords", "faces"]);
/** Loft's deformation curves (Scale, Twist, Teeter, Bevel): Scale in percent, Twist and Teeter in degrees, Bevel a length. */
const LOFT_CURVES = new Set(["scaleX", "scaleY", "twist", "teeterX", "teeterY", "bevel"]);
/** Settings outside the engine's table that list other objects, each kept as its id. */
const NODE_LISTS: Record<string, string[] | undefined> = { conform: ["targets", "before"] };

/**
 * A modifier's length settings at their defaults in the scene's unit, as the Modify panel adds them: the engine's are
 * Max's, in inches, so a Chamfer left at its default in a scene in metres would be a metre wide.
 */
function lengthDefaults(doc: SceneDocument, type: string): Record<string, unknown> {
  const parameters = (modifierParameters as Record<string, ModifierSpec | undefined>)[type]?.parameters ?? [];
  const lengths = parameters.filter((p) => p.unit === "length" && (typeof p.default === "number" ? p.default !== 0 : Array.isArray(p.default) && p.default.some((c) => c !== 0)));
  return inSceneUnits(doc, lengths, Object.fromEntries(lengths.map((p) => [p.name, structuredClone(p.default)])));
}

/**
 * Where a new modifier starts otherwise than Max's own default, in the Modify panel and in scripts alike; written into
 * the record when it is added, so a scene made before keeps its look. A Chamfer limits its effect to edges sharper than
 * 35° (chamfering came out glitchy): Max starts with Limit Effect off, every edge chamfered, a
 * round object's facets too, which crossed and folded; and Max's 20° is an 18-sided cylinder's own facet angle (30° a
 * 12-sided one's), a threshold that picks edges unpredictably.
 */
export const STARTING_SETTINGS: Record<string, Record<string, unknown>> = {
  chamfer: { limitEffect: true, useMinAngle: true, minAngle: 35 },
};

/** A modifier setting's default, the engine's (Max's), where it is a number: what an unset setting is keyed from. */
function modifierDefault(type: string, name: string): number | undefined {
  const d = (modifierParameters as Record<string, ModifierSpec | undefined>)[type]?.parameters.find((p) => p.name === name)?.default;
  return typeof d === "number" ? d : undefined;
}

/** As the panel calls it, in camel case: "Fillet Radius 1" is filletRadius1, "Hotspot/Beam" hotspotBeam. */
const labelName = (label: string) => label.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w, k) => (k ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join("");

/**
 * A parameter by its name, or by its label as the Modify panel shows it (and MAXScript mostly names it): a light's
 * "multiplier" is its intensity. Case doesn't matter.
 */
function parameterName(spec: NonNullable<ReturnType<typeof objectSpec>>, name: string): string {
  const lower = name.toLowerCase();
  const found = spec.parameters.find((p) => p.name === name) ?? spec.parameters.find((p) => p.name.toLowerCase() === lower || labelName(p.label).toLowerCase() === lower);
  if (!found) throw new ScriptError(`${spec.label} has no parameter ${name}.${didYouMean(name, spec.parameters.map((p) => p.name))} It has: ${spec.parameters.map((p) => (labelName(p.label).toLowerCase() === p.name.toLowerCase() ? p.name : `${p.name} (${p.label})`)).join(", ")}.`);
  return found.name;
}

export class Studio {
  readonly model: Editable;
  constructor(model: Editable) {
    this.model = model;
  }

  get doc(): SceneDocument {
    return this.model.doc;
  }

  /** The value at a document path. */
  get(path: Path): unknown {
    return peek(this.doc, path);
  }

  /** Writes any document path; undefined removes. */
  set(path: Path, value: unknown, label = "Script"): void {
    this.model.set(path, value as never, { label });
  }

  /** Makes everything in `body` one undo step. */
  step<T>(label: string, body: () => T): T {
    let out!: T;
    this.model.transact(label, () => {
      out = body();
    });
    return out;
  }

  /** Every node, as handles. */
  /**
   * The scene's objects. A note's marks (on the Notes layer) are left out: they are notes, read with the `notes` tool,
   * not the model; `studio.node(name)` still finds one by name.
   */
  nodes(): NodeHandle[] {
    return Object.values(this.doc.nodes).filter((n) => !n.note).map((n) => new NodeHandle(this, n.id));
  }

  /** A node by id or exact name, or null. */
  node(idOrName: string): NodeHandle | null {
    if (this.doc.nodes[idOrName]) return new NodeHandle(this, idOrName);
    const found = Object.values(this.doc.nodes).find((n) => n.name === idOrName);
    return found ? new NodeHandle(this, found.id) : null;
  }

  /** As `node`, refusing what isn't there. */
  need(idOrName: string): NodeHandle {
    const found = this.node(idOrName);
    if (!found) throw new ScriptError(`No object is named ${idOrName}.`);
    return found;
  }

  /** Max's next free name for a label: Box001. */
  freeName(label: string): string {
    const taken = new Set(Object.values(this.doc.nodes).map((n) => n.name));
    const stem = label.replace(/\d+$/, "");
    for (let k = 1; ; k++) {
      const name = `${stem}${String(k).padStart(3, "0")}`;
      if (!taken.has(name)) return name;
    }
  }

  #place(object: SceneObject, label: string, o: MakeOptions): NodeHandle {
    const node: SceneNode = {
      id: newId(),
      name: o.name ?? this.freeName(label),
      parent: o.parent === undefined || o.parent === null ? null : o.parent instanceof NodeHandle ? o.parent.id : this.need(o.parent).id,
      object: object.id,
      layer: this.doc.layers[this.doc.currentLayer] ? this.doc.currentLayer : DEFAULT_LAYER,
      wireColor: o.wirecolor ?? WIRE[Math.floor(Math.random() * WIRE.length)]!,
      transform: {
        position: toWorld(o.pos ?? [0, 0, 0]),
        rotation: quatToWorld(eulerToQuat(o.rotation ?? [0, 0, 0])),
        scale: scaleToWorld(o.scale ?? [1, 1, 1]),
      },
    };
    this.step(`Create ${label}`, () => {
      this.model.set(`object:${object.id}`, object);
      this.model.set(`node:${node.id}`, node);
    });
    return new NodeHandle(this, node.id);
  }

  /** Makes any primitive, shape, light or camera by its type ("box", "circle", "omniLight", "physicalCamera"). */
  create(type: string, options: MakeOptions = {}): NodeHandle {
    const spec = objectSpec(type);
    if (!spec || type === "line") throw new ScriptError(`There is no object type ${type}. Types: ${objectTypes().join(", ")}.`);
    const light = isLightType(type);
    const camera = !!cameraSpec(type);
    const shape = isShapeType(type);
    const helper = isHelperType(type);
    // Max's default sizes, in the scene's unit; what the script gives stands as given.
    const params = inSceneUnits(this.doc, spec.parameters, { ...(light ? lightDefaults(type) : camera ? cameraDefaults(type) : shape ? shapeDefaults(type) : helper ? helperDefaults(type) : primitiveDefaults(type)) } as Record<string, Value>);
    for (const [name, value] of Object.entries(options)) {
      if (NODE_KEYS.has(name) || value === undefined) continue;
      const key = parameterName(spec, name);
      params[key] = spec.parameters.find((p) => p.name === key)?.kind === "map" ? this.mapSlotValue(value) : (value as Value);
    }
    return this.#place({ id: newId(), base: light ? { kind: "light", type: lightTypeOf(type), params } : camera ? { kind: "camera", type, params } : shape ? { kind: "shape", type, params } : helper ? { kind: "helper", type, params } : { kind: "primitive", type, params }, modifiers: [] }, spec.label, options);
  }

  /** A Line through points, in the object's space (Max's axes): corners, unless a point gives `{ point, in, out }`. */
  line(points: (Vec3 | { point: Vec3; in?: Vec3; out?: Vec3 })[], options: MakeOptions & { closed?: boolean } = {}): NodeHandle {
    if (!Array.isArray(points) || points.length < 2) throw new ScriptError("A line takes at least two points.");
    const isPoint = (p: unknown) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
    for (const p of points) {
      const knot = Array.isArray(p) ? { point: p } : (p ?? {});
      if (!isPoint(knot.point) || ("in" in knot && knot.in !== undefined && !isPoint(knot.in)) || ("out" in knot && knot.out !== undefined && !isPoint(knot.out))) throw new ScriptError("A line's point is [x, y, z], or { point, in, out } with each of those as [x, y, z].");
    }
    const knots = points.map((p) => (Array.isArray(p) ? { kind: "corner" as const, point: p } : { kind: p.in || p.out ? ("bezierCorner" as const) : ("corner" as const), ...p }));
    const shape: SplineData = { splines: [{ closed: !!options.closed, knots }], steps: 6, optimize: true };
    return this.#place({ id: newId(), base: { kind: "spline", label: "Line", shape }, modifiers: [] }, "Line", options);
  }

  /**
   * Tubes along points, as one object: a Line of one spline a path (Max's Attach) with Renderable Spline on it, so it
   * stays a live object whose points and thickness can be changed. `paths` is one list of points or several; `radius`
   * the tube's (Renderable Spline's thickness is its diameter); `smooth` passes a curve through the points (smooth
   * knots), else straight segments; `sides` (12). The tube along a curve every agent wrote for itself on a bicycle
   * (2026-12-08: stays, bars, cables, spokes), built in.
   */
  tubeAlong(paths: Vec3[] | Vec3[][], options: MakeOptions & { radius?: number; sides?: number; smooth?: boolean; closed?: boolean } = {}): NodeHandle {
    // A loop given by repeating its first point at the end is closed instead (a repeated point turned faces inside out,
    // the lean espresso, 2026-12-08).
    const same = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-9;
    let closed = !!options.closed;
    const list = ((Array.isArray(paths[0]?.[0]) ? paths : [paths]) as Vec3[][]).map((path) => {
      if (Array.isArray(path) && path.length > 3 && Array.isArray(path[0]) && Array.isArray(path.at(-1)) && same(path[0]!, path.at(-1)!)) {
        closed = true;
        return path.slice(0, -1);
      }
      return path;
    });
    const isPoint = (p: unknown) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
    if (!list.length || list.some((path) => !Array.isArray(path) || path.length < 2 || !path.every(isPoint))) throw new ScriptError("A tube takes a path of at least two points [x, y, z], or a list of such paths.");
    const radius = options.radius ?? 0.01;
    if (!(radius > 0)) throw new ScriptError("A tube's radius is above 0.");
    const kind = options.smooth ? ("smooth" as const) : ("corner" as const);
    // Smooth knots crowded together overshoot into small loops, and the tube folds inside out there (Max's Smooth rule
    // does the same; the desk-kit's cables, 2026-12-12): a smooth path spaced unevenly is resampled evenly first.
    const paths2 = options.smooth ? list.map((path) => evenly(path, closed)) : list;
    const shape: SplineData = { splines: paths2.map((path) => ({ closed, knots: path.map((point) => ({ kind, point })) })), steps: 6, optimize: true };
    const { radius: _r, sides, smooth: _s, closed: _c, ...rest } = options;
    const node = this.#place({ id: newId(), base: { kind: "spline", label: "Line", shape }, modifiers: [] }, "Tube", rest);
    node.addModifier("renderablespline", { thickness: radius * 2, sides: sides ?? 12 });
    return node;
  }

  /**
   * An Editable Poly from points and polygons, in the object's space (Max's axes), as Max's mesh from vertex and face
   * lists: `polygons` index `vertices`, each counter-clockwise seen from outside; `materials` gives each polygon's
   * material id (0-based). A cage for an Edit Poly and TurboSmooth, or a loft between outlines a script samples alike.
   */
  poly(vertices: Vec3[], polygons: number[][], options: MakeOptions & { materials?: number[] } = {}): NodeHandle {
    if (!Array.isArray(vertices) || !vertices.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) throw new ScriptError("A poly's vertices are [x, y, z] each.");
    if (!Array.isArray(polygons) || !polygons.length || !polygons.every((p) => Array.isArray(p) && p.length >= 3 && p.every((i) => Number.isInteger(i) && i >= 0 && i < vertices.length)))
      throw new ScriptError("A poly's polygons are lists of at least three vertex indices each, within its vertices.");
    const mesh: PolyMesh = { positions: vertices.flat(), polygons: polygons.map((p) => [...p]) };
    if (options.materials) mesh.materials = [...options.materials];
    return this.#place({ id: newId(), base: { kind: "poly", mesh }, modifiers: [] }, "Editable Poly", options);
  }

  /**
   * A material ("physical", Max's Physical Material), its settings by name. `maps` feeds settings from maps, by the
   * setting's name and the map's id or name: `{ baseColor: studio.map("noise", { params: { size: 10 } }) }`.
   */
  material(type = "openPBR", options: { name?: string; params?: Record<string, unknown>; maps?: Record<string, string> } = {}): string {
    const id = newId();
    const taken = new Set(Object.values(this.doc.materials ?? {}).map((m) => m.name));
    let k = 1;
    while (taken.has(`Material #${k}`)) k++;
    this.model.set(`material:${id}`, { id, name: options.name ?? `Material #${k}`, type, params: (options.params ?? {}) as Record<string, Value>, maps: this.#mapIds(options.maps) }, { label: "Create Material" });
    return id;
  }

  /**
   * A map for a material's setting: Max's texture maps ("noise", "gradient", "checker", "bitmap", whose `asset` is an
   * image's content hash) here; in the page every map type of the registry (`mapTypes`: Max's, V-Ray's, MaterialX's
   * nodes), its settings by name. Returns its id.
   */
  map(type: string, options: { name?: string; params?: Record<string, unknown>; maps?: Record<string, string> } = {}): string {
    const types = this.mapTypes();
    if (!types.includes(type)) throw new ScriptError(`There is no map type ${type}. Types: ${types.join(", ")} (script_reference "materials").`);
    const id = newId();
    const label = type[0]!.toUpperCase() + type.slice(1);
    const taken = new Set(Object.values(this.doc.maps ?? {}).map((m) => m.name));
    let k = 1;
    while (taken.has(`Map #${k} (${label})`)) k++;
    this.model.set(`map:${id}`, { id, name: options.name ?? `Map #${k} (${label})`, type, params: (options.params ?? {}) as Record<string, Value>, maps: this.#mapIds(options.maps) }, { label: "Create Map" });
    return id;
  }

  /**
   * The scene's materials and maps, readable without document paths (without it, an agent tried
   * `studio.get` on paths that aren't there, read nothing, and made a new material for every colour change): each one's
   * id, name, type, settings and wired maps, the objects using a material, and whether anything uses it at all.
   */
  materials(): { id: string; name: string; type: string; params: Record<string, unknown>; maps: Record<string, string>; usedBy: string[]; unused: boolean }[] {
    const nodes = Object.values(this.doc.nodes);
    const all = Object.values(this.doc.materials ?? {});
    const inMulti = new Set(all.flatMap((m) => (m.type === "multi" ? Object.values(m.maps) : [])));
    return all.map((m) => {
      const usedBy = nodes.filter((n) => n.material === m.id).map((n) => n.name);
      return { id: m.id, name: m.name, type: m.type, params: { ...m.params }, maps: { ...m.maps }, usedBy, unused: !usedBy.length && !inMulti.has(m.id) };
    });
  }
  /** One material by name or id, as `materials` lists it. */
  materialOf(which: string): ReturnType<Studio["materials"]>[number] {
    const found = this.materials().find((m) => m.id === which || m.name === which);
    if (!found) throw new ScriptError(`No material is named ${which}.`);
    return found;
  }
  /** The scene's maps: id, name, type, settings and the maps wired into them. */
  maps(): { id: string; name: string; type: string; params: Record<string, unknown>; maps: Record<string, string> }[] {
    return Object.values(this.doc.maps ?? {}).map((m) => ({ id: m.id, name: m.name, type: m.type, params: { ...m.params }, maps: { ...m.maps } }));
  }
  /**
   * Changes a material's settings (merged: those not named stay) and the maps wired into its slots (a map's name or id;
   * null unwires a slot), as one undo step. Returns its id.
   */
  setMaterial(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    const id = this.materialOf(which).id;
    const wired = this.#mapIds(Object.fromEntries(Object.entries(maps).filter((e): e is [string, string] => e[1] !== null)));
    this.step("Change Material", () => {
      for (const [name, value] of Object.entries(params)) this.model.set(`material:${id}/params/${name}`, value as Value);
      for (const [slot, map] of Object.entries(maps)) this.model.set(`material:${id}/maps/${slot}`, map === null ? undefined : wired[slot]);
    });
    return id;
  }
  /** Changes a map's settings (merged) and the maps wired into its inputs, as `setMaterial`. Returns its id. */
  setMap(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    const found = Object.values(this.doc.maps ?? {}).find((m) => m.id === which || m.name === which);
    if (!found) throw new ScriptError(`No map is named ${which}.`);
    const wired = this.#mapIds(Object.fromEntries(Object.entries(maps).filter((e): e is [string, string] => e[1] !== null)));
    this.step("Change Map", () => {
      for (const [name, value] of Object.entries(params)) this.model.set(`map:${found.id}/params/${name}`, value as Value);
      for (const [input, map] of Object.entries(maps)) this.model.set(`map:${found.id}/maps/${input}`, map === null ? undefined : wired[input]);
    });
    return found.id;
  }
  /**
   * Deletes a material: objects using it are left with none, a Multi/Sub-Object slot holding it is emptied. "unused"
   * deletes every material nothing uses. Returns how many were deleted.
   */
  deleteMaterial(which: string): number {
    const doomed = which === "unused" ? this.materials().filter((m) => m.unused).map((m) => m.id) : [this.materialOf(which).id];
    this.step("Delete Material", () => {
      for (const id of doomed) {
        for (const n of Object.values(this.doc.nodes)) if (n.material === id) this.model.set(`node:${n.id}/material`, undefined);
        for (const m of Object.values(this.doc.materials ?? {})) for (const [slot, sub] of Object.entries(m.maps)) if (sub === id) this.model.set(`material:${m.id}/maps/${slot}`, undefined);
        this.model.set(`material:${id}`, undefined);
      }
    });
    return doomed.length;
  }

  /**
   * Deletes a map, or ("unused") every map nothing uses: no material's slot and no other map wires it. A material or map
   * that wired the one named has that slot emptied. Returns how many were deleted.
   */
  deleteMap(which: string): number {
    const maps = this.doc.maps ?? {};
    let doomed: string[];
    if (which === "unused") {
      // A map only an unused map wires goes too: deleted until none is left over.
      const left = new Set(Object.keys(maps));
      doomed = [];
      for (let changed = true; changed; ) {
        changed = false;
        for (const id of [...left]) {
          const used = Object.values(this.doc.materials ?? {}).some((m) => Object.values(m.maps).includes(id)) || [...left].some((o) => o !== id && Object.values(maps[o]!.maps ?? {}).includes(id)) || mapSlotsHolding(this.doc, id).length > 0;
          if (!used) {
            left.delete(id);
            doomed.push(id);
            changed = true;
          }
        }
      }
    } else {
      const id = maps[which] ? which : Object.values(maps).find((m) => m.name === which)?.id;
      if (!id) throw new ScriptError(`No map is named ${which}.`);
      doomed = [id];
    }
    this.step("Delete Map", () => {
      for (const id of doomed) {
        for (const m of Object.values(this.doc.materials ?? {})) for (const [slot, sub] of Object.entries(m.maps)) if (sub === id) this.model.set(`material:${m.id}/maps/${slot}`, undefined);
        for (const m of Object.values(this.doc.maps ?? {})) for (const [slot, sub] of Object.entries(m.maps ?? {})) if (sub === id) this.model.set(`map:${m.id}/maps/${slot}`, undefined);
        for (const path of mapSlotsHolding(this.doc, id)) this.model.set(path, "");
        this.model.set(`map:${id}`, undefined);
      }
    });
    return doomed.length;
  }

  /**
   * What a map slot of an object (a Fog Volume's Density Map) holds for a value given: a map's id or name, a new map as
   * `{ type, params }`, or null or "" for none. Returns the map's id ("" for none).
   */
  mapSlotValue(value: unknown): string {
    if (value === null || value === undefined || value === "") return "";
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const { type, params, name } = value as { type?: unknown; params?: unknown; name?: unknown };
      if (typeof type !== "string") throw new ScriptError("A map for a slot is a map's name or id, or { type, params } for a new one.");
      return this.map(type, { ...(typeof name === "string" ? { name } : {}), params: (params as Record<string, unknown>) ?? {} });
    }
    if (typeof value !== "string") throw new ScriptError(`A map slot takes a map's name or id, or { type, params }; not ${JSON.stringify(value)}.`);
    return this.#mapIds({ slot: value }).slot!;
  }

  /** The map types `map` makes: the four the package draws without three.js; the page offers its whole registry. */
  protected mapTypes(): string[] {
    return MAP_TYPES;
  }

  #mapIds(maps: Record<string, string> = {}): Record<string, string> {
    const all = this.doc.maps ?? {};
    return Object.fromEntries(
      Object.entries(maps).map(([setting, wire]) => {
        // One output of a multi-output node (separate3's `outy`): `<map>#<output>`, the map by id or name (2026-12-13:
        // the wire was looked up whole and refused).
        const hash = wire.lastIndexOf("#");
        const output = hash > 0 && /^out[a-z0-9_]*$/i.test(wire.slice(hash + 1)) ? wire.slice(hash + 1) : null;
        const which = output ? wire.slice(0, hash) : wire;
        const id = all[which] ? which : Object.values(all).find((m) => m.name === which)?.id;
        if (!id) throw new ScriptError(`No map is named ${which}.`);
        return [setting, output ? `${id}#${output}` : id];
      }),
    );
  }

  /** The active time segment and rate (Time Configuration). */
  /**
   * Time Configuration: the active segment and frames a second; `clips`, the named ranges an app plays as states
   * ({ name, start, end, loop }), and `tags`, named frames (Max's Time Tags) it takes as events, each list replaced whole
   * when given ([] clears it).
   */
  timeRange(range: { start?: number; end?: number; fps?: number; clips?: AnimClip[]; tags?: TimeTag[] } = {}): { start: number; end: number; fps: number; clips: AnimClip[]; tags: TimeTag[] } {
    this.step("Time Configuration", () => {
      if (!this.doc.animation && Object.keys(range).length) this.model.set("scene/animation", newAnimation());
      for (const [name, value] of Object.entries(range)) {
        if (value === undefined) continue;
        // An empty list is no list: the document keeps none.
        if (Array.isArray(value) && !value.length) this.model.set(`scene/animation/${name}`, undefined as never);
        else this.model.set(`scene/animation/${name}`, value as never);
      }
    });
    const a = this.doc.animation ?? newAnimation();
    return { start: a.start, end: a.end, fps: a.fps, clips: a.clips ?? [], tags: a.tags ?? [] };
  }

  /**
   * Render Setup: the output size, passes, bounces, what to render (`time`: "single", "segment" or "range", with
   * `rangeStart`, `rangeEnd` and `every`), View to Render (`camera`, a camera by name or id; null for the active view)
   * and V-Ray's GI caustics (`reflectCaustics` and `refractCaustics`, both on by default, as in 3ds Max).
   */
  renderSettings(patch: Partial<Omit<RenderSetup, "camera">> & { camera?: string | null } = {}): RenderSetup {
    const { camera, ...rest } = patch;
    const next: RenderSetup = { ...RENDER_SETUP_DEFAULTS, ...this.doc.renderSettings, ...rest };
    if (camera === null) delete next.camera;
    else if (camera !== undefined) {
      const node = this.need(camera);
      if (node.summary().kind !== "camera") throw new ScriptError(`${node.name} isn't a camera.`);
      next.camera = node.id;
    }
    if (Object.keys(patch).length) this.model.set("scene/renderSettings", next, { label: "Render Setup" });
    return next;
  }

  /**
   * Removes all of a scene, as Max's Reset, but its notes: they are what a rebuild is for. A mark linked to an object
   * stays where it stands, unlinked.
   */
  clear(): void {
    const empty = emptyDocument();
    const marks = Object.values(this.doc.nodes).filter((n) => n.note);
    const keptObjects = new Set(marks.map((n) => n.object).filter((o): o is string => !!o));
    this.step("Reset", () => {
      for (const n of marks)
        if (n.parent && !this.doc.nodes[n.parent]?.note) {
          const world = worldTransformOf(this.doc, n.id);
          this.model.set(`node:${n.id}/parent`, null);
          this.model.set(`node:${n.id}/transform`, world);
        }
      for (const id of Object.keys(this.doc.nodes)) if (!this.doc.nodes[id]?.note) this.model.set(`node:${id}`, undefined);
      for (const id of Object.keys(this.doc.objects)) if (!keptObjects.has(id)) this.model.set(`object:${id}`, undefined);
      for (const id of Object.keys(this.doc.modifiers)) this.model.set(`modifier:${id}`, undefined);
      if (this.doc.animation) this.model.set("scene/animation", undefined);
    });
    void empty;
  }

  /** What is in the scene, briefly. */
  summary() {
    return { units: unitsOf(this.doc), axes: "Max (Z up)", nodes: this.nodes().map((n) => n.summary()), layers: Object.values(this.doc.layers).map((l) => ({ id: l.id, name: l.name, hidden: l.hidden, frozen: l.frozen })), materials: Object.values(this.doc.materials ?? {}).map((m) => ({ id: m.id, name: m.name, type: m.type })), animation: this.doc.animation ? { start: this.doc.animation.start, end: this.doc.animation.end, fps: this.doc.animation.fps, tracks: Object.keys(this.doc.animation.tracks).length } : null };
  }
}

/** The name a script most likely meant among `names`: two edits away at most, or one it starts or ends. */
export function nearestName(name: string, names: Iterable<string>): string | null {
  const lower = name.toLowerCase();
  const distance = (a: string, b: string) => {
    const row = Array.from({ length: b.length + 1 }, (_, k) => k);
    for (let i = 1; i <= a.length; i++) {
      let diagonal = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const above = row[j]!;
        row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
        diagonal = above;
      }
    }
    return row[b.length]!;
  };
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const candidate of names) {
    const c = candidate.toLowerCase();
    const d = c.startsWith(lower) || lower.startsWith(c) ? 1 : distance(lower, c);
    if (d < bestDistance) [best, bestDistance] = [candidate, d];
  }
  return bestDistance <= 2 ? best : null;
}

const didYouMean = (name: string, names: Iterable<string>) => {
  const near = nearestName(name, names);
  return near ? ` Did you mean ${near}?` : "";
};

/**
 * A vector a handle gives (pos, rotation, scale) that writes through: `pot.pos[2] = 5` moves the pot. It changed a
 * copy and did nothing, without a word (write-through vectors, as an agent runtime's scripts expect them).
 */
function writeThrough(value: Vec3, write: (next: Vec3) => void): Vec3 {
  return new Proxy(value, {
    set(target, key, v) {
      if (typeof key === "string" && /^[012]$/.test(key)) {
        if (typeof v !== "number" || !Number.isFinite(v)) throw new ScriptError(`A vector's ${key} is a number, not ${JSON.stringify(v)}.`);
        const next = [...target] as Vec3;
        next[Number(key)] = v;
        write(next);
        target[Number(key)] = v;
        return true;
      }
      throw new ScriptError(`A vector has 0, 1 and 2, not ${String(key)}.`);
    },
  });
}

/** Every property a handle answers to, its methods and accessors up its class chain. */
function handleNames(handle: object): Set<string> {
  const out = new Set<string>(Object.keys(handle));
  for (let p = Object.getPrototypeOf(handle); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) for (const k of Object.getOwnPropertyNames(p)) if (k !== "constructor") out.add(k);
  return out;
}

/** A node in the scene: reads and writes go to the document, so it stays good across edits by anyone. */
export class NodeHandle {
  readonly studio: Studio;
  readonly id: string;
  constructor(studio: Studio, id: string) {
    this.studio = studio;
    this.id = id;
    // A property the handle doesn't have is refused, with the one meant: `pot.positon = …` added a property of its own
    // and moved nothing, without a word (scripts run as sloppy code, where nothing else would say so). Methods and
    // accessors run on the handle itself, so its private fields work.
    // eslint-disable-next-line no-constructor-return
    return new Proxy(this, {
      get: (target, key) => {
        const v = Reflect.get(target, key, target);
        return typeof v === "function" && key !== "constructor" ? v.bind(target) : v;
      },
      set: (target, key, value) => {
        if (typeof key === "symbol" || key in target) return Reflect.set(target, key, value, target);
        throw new ScriptError(`An object has no ${key} to set.${didYouMean(key, handleNames(target))}`);
      },
    });
  }

  get #node(): SceneNode {
    const n = this.studio.doc.nodes[this.id];
    if (!n) throw new ScriptError(`Object ${this.id} is gone.`);
    return n;
  }
  get #object(): SceneObject | undefined {
    const o = this.#node.object;
    return o ? this.studio.doc.objects[o] : undefined;
  }
  get #m() {
    return this.studio.model;
  }

  get name(): string {
    return this.#node.name;
  }
  set name(name: string) {
    this.#m.set(`node:${this.id}/name`, name, { label: "Rename" });
  }

  /** Where it stands, Max's axes. */
  get pos(): Vec3 {
    return writeThrough(fromWorld(this.#node.transform.position as Vec3), (p) => (this.pos = p));
  }
  set pos(p: Vec3) {
    this.#m.set(`node:${this.id}/transform/position`, toWorld(p), { label: "Move" });
  }
  /** Moves it by an offset, Max's `move`. */
  move(by: Vec3): this {
    const p = this.pos;
    this.pos = [p[0] + by[0], p[1] + by[1], p[2] + by[2]];
    return this;
  }

  /** Its turn as Euler degrees, Max's axes. */
  get rotation(): Vec3 {
    return writeThrough(quatToEuler(quatFromWorld(this.#node.transform.rotation as Quat)), (r) => (this.rotation = r));
  }
  set rotation(r: Vec3) {
    this.#m.set(`node:${this.id}/transform/rotation`, quatToWorld(eulerToQuat(r)), { label: "Rotate" });
  }

  get scale(): Vec3 {
    return writeThrough(scaleFromWorld(this.#node.transform.scale as Vec3), (v) => (this.scale = v));
  }
  set scale(s: Vec3) {
    this.#m.set(`node:${this.id}/transform/scale`, scaleToWorld(s), { label: "Scale" });
  }

  get wirecolor(): string {
    return this.#node.wireColor;
  }
  set wirecolor(color: string) {
    this.#m.set(`node:${this.id}/wireColor`, color, { label: "Object Color" });
  }

  /** The base's parameters, for a primitive, shape, light or camera. */
  get params(): Record<string, unknown> {
    const base = this.#object?.base;
    // `box.params.width = 2` sets it, as `param` does (checked, the name refused with the one meant): it changed a copy.
    return new Proxy(base && "params" in base ? { ...base.params } : {}, {
      set: (target, key, value) => {
        if (typeof key === "symbol") return false;
        this.param(key, value);
        target[key] = value;
        return true;
      },
    });
  }
  /**
   * Sets several of the base's parameters, each as `param` sets it (checked, one at a time): `box.params = { width: 2 }`.
   * It changed nothing before, without a word.
   */
  set params(values: Record<string, unknown>) {
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new ScriptError(`${this.name}'s params take an object of parameters, { name: value }.`);
    for (const [name, value] of Object.entries(values)) this.param(name, value);
  }
  /** Sets one of the base's parameters. */
  param(name: string, value: unknown): this {
    const object = this.#object;
    const base = object?.base;
    if (!object || !base || !("params" in base)) throw new ScriptError(`${this.name} has no parameters to set.`);
    const spec = "type" in base ? objectSpec(base.type) : undefined;
    const key = spec ? parameterName(spec, name) : name;
    // A map slot (a Fog Volume's Density Map) holds a map's id, given by name, id or { type, params }.
    const slot = spec?.parameters.find((p) => p.name === key)?.kind === "map";
    this.studio.step(`Modify ${this.name}`, () => this.#m.set(`object:${object.id}/base/params/${key}`, (slot ? this.studio.mapSlotValue(value) : value) as Value, { label: `Modify ${this.name}` }));
    return this;
  }

  /** The stack, bottom first: each modifier's id, type and settings. */
  get modifiers(): { id: string; type: string; enabled: boolean; params: Record<string, unknown> }[] {
    return (this.#object?.modifiers ?? []).flatMap((id) => {
      const m = this.studio.doc.modifiers[id];
      return m ? [{ id, type: m.type, enabled: m.enabled, params: m.params }] : [];
    });
  }

  /**
   * Adds a modifier on top, Max's `addModifier`; settings left out take the engine's defaults. Returns its id. A setting
   * that names other objects takes them by name, id or handle: Conform's `targets` and `before` (lists), Path Deform's
   * `path` and Array's `referenceSpline` (one spline, as Pick Path and Pick Spline take it).
   */
  addModifier(type: string, params: Record<string, unknown> = {}): string {
    const object = this.#object;
    if (!object) throw new ScriptError(`${this.name} takes no modifiers.`);
    if (object.base.kind === "light" || object.base.kind === "camera" || object.base.kind === "helper") throw new ScriptError(`${this.name} is a ${object.base.kind}: it takes no modifiers.`);
    params = { ...lengthDefaults(this.studio.doc, type), ...STARTING_SETTINGS[type], ...modifierSettings(type, withSwitches(type, params).params, this.#nodeOf, this.#shapeProblem) };
    // A Sweep's built-in section at Max's size in the scene's unit, not 6 units across (sweepSections.ts).
    if (type === "sweep" && params.sectionSize === undefined && !params.customSection) params.sectionSize = sweepSectionSize(String(params.section ?? "angle"), this.studio.doc);
    const id = newId();
    this.studio.step(`Add ${type}`, () => {
      this.#m.set(`modifier:${id}`, { id, type, params: ((type === "editpoly" || type === "editspline") && !params.ops ? { ops: [], ...params } : params) as Record<string, Value>, enabled: true });
      this.#m.set(`object:${object.id}/modifiers`, [...object.modifiers, id]);
    });
    return id;
  }

  /** Changes a modifier's settings, by its id or its type (the topmost of that type). */
  modify(which: string, params: Record<string, unknown>): this {
    const m = this.#modifier(which);
    params = modifierSettings(m.type, withSwitches(m.type, params).params, this.#nodeOf, this.#shapeProblem);
    this.studio.step(`Modify ${m.type}`, () => {
      for (const [name, value] of Object.entries(params)) this.#m.set(`modifier:${m.id}/params/${name}`, value as Value);
    });
    return this;
  }

  /**
   * A Boolean of this object with others, by name or id: "subtract", "union", "intersect", "split", "merge", "attach"
   * or "insert". Goes into the topmost Boolean modifier, or adds one; the operands stay objects of the scene and are
   * hidden, as picking them in the panel does (Hide Reference). Returns the modifier's id.
   */
  boolean(operation: string, ...operands: (string | NodeHandle)[]): string {
    if (!BOOLEAN_OPERATIONS.includes(operation)) throw new ScriptError(`A Boolean's operation is one of ${BOOLEAN_OPERATIONS.join(", ")}, not ${String(operation)}.`);
    if (!operands.length) throw new ScriptError("A Boolean takes at least one operand.");
    const nodes = operands.map((which) => (which instanceof NodeHandle ? which : this.studio.need(which)));
    for (const n of nodes) if (n.id === this.id || this.studio.doc.nodes[n.id]!.object === this.#node.object) throw new ScriptError(`${n.name} can't be its own operand.`);
    // Joins the Boolean on top of the stack, as Max's Add Operands does; once other modifiers sit above it, a new Boolean
    // goes on top (a second call joined a Boolean below a Chamfer).
    const top = this.modifiers.at(-1);
    let id = top?.type === "boolean" ? top.id : undefined;
    this.studio.step(`Boolean ${operation}`, () => {
      id ??= this.addModifier("boolean");
      const held = (this.studio.doc.modifiers[id]!.params.operands as { id: string }[] | undefined) ?? [];
      this.#m.set(`modifier:${id}/params/operands`, [...held, ...nodes.filter((n) => !held.some((o) => o.id === n.id)).map((n) => ({ id: n.id, operation }))] as never);
      for (const n of nodes) this.#m.set(`node:${n.id}/hidden`, true);
    });
    return id!;
  }

  deleteModifier(which: string): void {
    const m = this.#modifier(which);
    const object = this.#object!;
    this.studio.step(`Delete ${m.type}`, () => {
      this.#m.set(`object:${object.id}/modifiers`, object.modifiers.filter((id) => id !== m.id));
      if (!Object.values(this.studio.doc.objects).some((o) => o.modifiers.includes(m.id))) this.#m.set(`modifier:${m.id}`, undefined);
    });
  }

  /** Another object a setting names, by name, id or handle, as its id; this one can't name itself. */
  #nodeOf = (which: unknown): string => {
    if (typeof which !== "string" && !(which instanceof NodeHandle)) throw new ScriptError(`An object is named by its name, its id or its handle, not ${JSON.stringify(which)}.`);
    const node = which instanceof NodeHandle ? which : this.studio.need(which);
    if (node.id === this.id) throw new ScriptError(`${this.name} can't name itself.`);
    return node.id;
  };

  /** Why another node can't be a Loft's shape: not a spline or shape (through References), or this object itself. */
  #shapeProblem = (id: string): string | null => {
    const doc = this.studio.doc;
    const node = doc.nodes[id];
    let object = node?.object ? doc.objects[node.object] : undefined;
    for (let k = 0; object?.base.kind === "reference" && k < 64; k++) object = doc.objects[object.base.object];
    const own = this.studio.doc.nodes[this.id]?.object;
    if (node?.object && node.object === own) return `${node.name} is this object itself (an instance of it), so it can't be its own shape.`;
    return object && (object.base.kind === "spline" || object.base.kind === "shape") ? null : `${node?.name ?? id} isn't a spline or shape, so it can't be a Loft's shape.`;
  };

  /**
   * One Editable Spline operation on this shape, recorded as a step of an Edit Spline on top of its stack (the top one
   * when it is already the top modifier, else a new one), as Max's Edit Spline holds its edits; one undo step. `vertices`
   * ([[spline, vertex], …], or plain indices on spline 0), `segments` (the same, a segment named by its first vertex),
   * `splines` ([spline, …]) or `all: true` pick the parts. Numbers are the shape's as it reaches this step, from 0 in
   * Max's order: an edit that adds vertices (Fillet, Chamfer, Divide) renumbers those after it.
   *   fillet / chamfer { vertices, amount, radius? }: radius true makes `amount` the arc's radius, a true tangent arc;
   *   weld { vertices, threshold } joins neighbours and the ends of open splines within it; fuse { vertices } moves them to
   *   their middle; collapse { vertices } makes them one where they can join; break { vertices }; makeFirst { vertices };
   *   setType { vertices, kind: corner | smooth | bezier | bezierCorner }; divide { segments, count };
   *   refine { segments: one, t }; outline { splines: one, amount }; boolean { splines: [a, b], operation: union |
   *   subtract | intersect }; close / open / reverse { splines }; delete { vertices | segments | splines }.
   */
  splineEdit(op: string, options: Record<string, unknown> = {}): this {
    const object = this.#object;
    if (!object) throw new ScriptError(`${this.name} has no object to edit.`);
    const known: Record<string, { level: "vertex" | "segment" | "spline"; settings: Record<string, "number" | "boolean" | "string"> }> = {
      fillet: { level: "vertex", settings: { amount: "number", radius: "boolean" } },
      chamfer: { level: "vertex", settings: { amount: "number", radius: "boolean" } },
      weld: { level: "vertex", settings: { threshold: "number" } },
      fuse: { level: "vertex", settings: {} },
      collapse: { level: "vertex", settings: {} },
      break: { level: "vertex", settings: {} },
      makeFirst: { level: "vertex", settings: {} },
      setType: { level: "vertex", settings: { kind: "string" } },
      divide: { level: "segment", settings: { count: "number" } },
      refine: { level: "segment", settings: { t: "number" } },
      outline: { level: "spline", settings: { amount: "number" } },
      boolean: { level: "spline", settings: { operation: "string" } },
      close: { level: "spline", settings: {} },
      open: { level: "spline", settings: {} },
      reverse: { level: "spline", settings: {} },
      delete: { level: "vertex", settings: {} },
    };
    const spec = known[op];
    if (!spec) throw new ScriptError(`splineEdit has no operation ${op}. It has: ${Object.keys(known).join(", ")}.`);
    const pairs = (v: unknown, what: string): [number, number][] => {
      if (!Array.isArray(v) || !v.length) throw new ScriptError(`splineEdit ${op}: ${what} is a list, [[spline, index], …] or [index, …] on spline 0.`);
      return v.map((p) => {
        const pair = typeof p === "number" ? [0, p] : p;
        if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((n) => Number.isInteger(n) && n >= 0)) throw new ScriptError(`splineEdit ${op}: ${JSON.stringify(p)} isn't [spline, index] or an index.`);
        return pair as [number, number];
      });
    };
    let level = spec.level;
    let selection: unknown[] | undefined;
    if (op === "delete" && options.segments) level = "segment";
    if (op === "delete" && options.splines) level = "spline";
    if (options.all === true) selection = undefined;
    else if (level === "vertex") selection = pairs(options.vertices, "vertices");
    else if (level === "segment") selection = pairs(options.segments, "segments");
    else {
      const list = options.splines;
      if (!Array.isArray(list) || !list.length || !list.every((n) => Number.isInteger(n) && n >= 0)) throw new ScriptError(`splineEdit ${op}: splines is a list of spline numbers, [0, 1].`);
      selection = list;
    }
    const settings: Record<string, unknown> = {};
    for (const [name, kind] of Object.entries(spec.settings)) {
      const value = options[name];
      if (value === undefined) continue;
      if (kind === "number" ? !Number.isFinite(value) : typeof value !== kind) throw new ScriptError(`splineEdit ${op}: ${name} is a ${kind}, not ${JSON.stringify(value)}.`);
      settings[name] = value;
    }
    if (op === "setType" && !["corner", "smooth", "bezier", "bezierCorner"].includes(String(settings.kind))) throw new ScriptError("splineEdit setType: kind is corner, smooth, bezier or bezierCorner.");
    if (op === "boolean" && !["union", "subtract", "intersect"].includes(String(settings.operation ?? "union"))) throw new ScriptError("splineEdit boolean: operation is union, subtract or intersect.");
    const unknown = Object.keys(options).filter((k) => !["vertices", "segments", "splines", "all", ...Object.keys(spec.settings)].includes(k));
    if (unknown.length) throw new ScriptError(`splineEdit ${op} has no ${unknown.join(", ")}. It takes: ${["vertices/segments/splines or all", ...Object.keys(spec.settings)].join(", ")}.`);
    const step = { op, level, ...(selection !== undefined && { selection }), ...settings };
    const top = object.modifiers.at(-1);
    const record = top ? this.studio.doc.modifiers[top] : undefined;
    this.studio.step(`Edit Spline ${op}`, () => {
      if (record?.type === "editspline") this.#m.set(`modifier:${record.id}/params/ops`, [...((record.params.ops as unknown[] | undefined) ?? []), step] as Value);
      else {
        const id = newId();
        this.#m.set(`modifier:${id}`, { id, type: "editspline", params: { ops: [step] } as Record<string, Value>, enabled: true });
        this.#m.set(`object:${object.id}/modifiers`, [...object.modifiers, id]);
      }
    });
    return this;
  }

  #modifier(which: string) {
    const list = this.modifiers;
    const m = list.find((x) => x.id === which) ?? [...list].reverse().find((x) => x.type === which);
    if (!m) throw new ScriptError(`${this.name} has no modifier ${which}.`);
    return m;
  }

  /** Assigns a material by id or name; null clears it. */
  set material(which: string | null) {
    const materials = this.studio.doc.materials ?? {};
    const id = which === null ? undefined : materials[which] ? which : Object.values(materials).find((m) => m.name === which)?.id;
    if (which !== null && !id) throw new ScriptError(`No material is named ${which}.`);
    this.#m.set(`node:${this.id}/material`, id, { label: "Assign Material" });
  }
  get material(): string | null {
    return this.#node.material ?? null;
  }

  /** Sets a parent by name or id; null for none. */
  /** Links it under another object, by name, id or handle (a handle failed as "No object is named [object Object]"). */
  /** Links it, keeping it where it is in the world, as Max's Link does (its pos, rotation and scale are then its parent's
   * local ones); null unlinks it, also in place. */
  set parent(which: string | NodeHandle | null) {
    const parent = which === null ? null : which instanceof NodeHandle ? which.id : this.studio.need(which).id;
    if (parent === this.id) throw new ScriptError(`${this.name} can't be linked to itself.`);
    for (let p = parent, guard = 0; p && guard < 1000; p = this.studio.doc.nodes[p]?.parent ?? null, guard++)
      if (p === this.id) throw new ScriptError(`${this.name} can't be linked to its own child.`);
    const transform = keepWorld(this.studio.doc, this.id, parent);
    this.#m.transact("Link", () => {
      this.#m.set(`node:${this.id}/transform`, transform, { label: "Link" });
      this.#m.set(`node:${this.id}/parent`, parent, { label: "Link" });
    });
  }
  get parent(): string | null {
    return this.#node.parent;
  }

  /** Hidden by itself (a hidden layer or parent hides it too, without this saying so). Read back undefined before
   * 2026-12-08: there was no getter, and an agent filtering out Boolean cutters got every object. */
  get hidden(): boolean {
    return !!this.#node.hidden;
  }
  set hidden(on: boolean) {
    this.#m.set(`node:${this.id}/hidden`, on, { label: on ? "Hide" : "Unhide" });
  }
  set frozen(on: boolean) {
    this.#m.set(`node:${this.id}/frozen`, on, { label: on ? "Freeze" : "Unfreeze" });
  }
  /**
   * Object Properties' rendering flags: renderable, visibleToCamera, visibleToReflections, castShadows, receiveShadows.
   * Setting merges into what is there; an unknown flag is refused. A studio light's flags and cards (hidden from the
   * camera, seen in reflections) are `{ visibleToCamera: false }`.
   */
  get render(): Readonly<RenderFlags> {
    // `node.render.visibleToCamera = false` would change a copy and do nothing (a frozen object ignores it outside
    // strict code, as scripts run): it throws instead, so the script sees it.
    return new Proxy(renderFlagsOf(this.#node), {
      set: () => {
        throw new Error("Changing node.render's fields does nothing: set them as node.render = { visibleToCamera: false }.");
      },
    });
  }
  set render(flags: Partial<RenderFlags>) {
    const unknown = Object.keys(flags).filter((k) => !(k in RENDER_DEFAULTS));
    if (unknown.length) throw new Error(`No render flag ${unknown.join(", ")}: they are ${Object.keys(RENDER_DEFAULTS).join(", ")}.`);
    const notOnOff = Object.entries(flags).filter(([, v]) => typeof v !== "boolean").map(([k]) => k);
    if (notOnOff.length) throw new Error(`Render flags are true or false: ${notOnOff.join(", ")} isn't. Set them as node.render = { visibleToCamera: false }.`);
    this.#m.set(`node:${this.id}/render`, { ...this.#node.render, ...flags }, { label: "Object Properties" });
  }

  /**
   * A key at a frame on what is given: `pos`, `rotation` and `scale` in Max's axes, or any other document path of
   * this object's base parameters by name (`params: { radius: 20 }`), and its modifiers' settings by the modifier's
   * id or type (`modifiers: { twist: { angle: 180 } }`). A first key away from the segment's start also keeps what the
   * value was at the start, as Auto Key does. `kind` is how the value leaves the key: "smooth" (the default), "linear"
   * or "step".
   */
  key(frame: number, values: { pos?: Vec3; rotation?: Vec3; scale?: Vec3; params?: Record<string, number>; modifiers?: Record<string, Record<string, number>>; settings?: Record<string, number>; extensions?: Record<string, number> }, kind?: KeyKind): this {
    if (!Number.isFinite(frame)) throw new ScriptError("A key's frame is a number.");
    if (kind !== undefined && !KEY_KINDS.includes(kind)) throw new ScriptError(`A key is ${KEY_KINDS.join(", ")}, not ${String(kind)}.`);
    const object = this.#object;
    const writes: [Path, number | number[]][] = [];
    /** Settings a modifier holds only as the engine's default: keyed from it, and written, so the key has something to stand in for. */
    const unset = new Map<Path, number>();
    if (values.pos) writes.push([`node:${this.id}/transform/position`, toWorld(values.pos)]);
    if (values.rotation) writes.push([`node:${this.id}/transform/rotation`, quatToWorld(eulerToQuat(values.rotation))]);
    if (values.scale) writes.push([`node:${this.id}/transform/scale`, scaleToWorld(values.scale)]);
    if (values.params && object) {
      const spec = "type" in object.base ? objectSpec(object.base.type) : undefined;
      for (const [name, v] of Object.entries(values.params)) writes.push([`object:${object.id}/base/params/${spec ? parameterName(spec, name) : name}`, v]);
    }
    // A graph object's own settings (its Grown), by name: one it lacks is refused with those it has.
    if (values.settings) {
      const base = object?.base;
      if (base?.kind !== "graph") throw new ScriptError(`${this.name} is no graph object: only a graph has settings to key.`);
      for (const [name, v] of Object.entries(values.settings)) {
        if (!base.graph.settings?.[name]) throw new ScriptError(`${this.name}'s graph has no setting ${name} (${Object.keys(base.graph.settings ?? {}).join(", ") || "none"}).`);
        writes.push([`object:${object!.id}/base/graph/settings/${name}/value`, v]);
      }
    }
    for (const [which, settings] of Object.entries(values.modifiers ?? {})) {
      const m = this.#modifier(which);
      for (const [name, v] of Object.entries(modifierSettings(m.type, settings, this.#nodeOf, this.#shapeProblem))) {
        writes.push([`modifier:${m.id}/params/${name}`, v as number]);
        const d = modifierDefault(m.type, name);
        if (d !== undefined) unset.set(`modifier:${m.id}/params/${name}`, d);
      }
    }
    // Numbers an app keeps on the node (Max's custom attributes), by name under its extensions: "game/glow".
    const added: Path[] = [];
    for (const [name, v] of Object.entries(values.extensions ?? {})) {
      if (!/^[^/]+(\/[^/]+)*$/.test(name)) throw new ScriptError(`An extension's name is words joined by "/" (game/glow), not ${JSON.stringify(name)}.`);
      writes.push([`node:${this.id}/extensions/${name}`, v]);
    }
    for (const [path, v] of writes) if (!isKeyableValue(path, v)) throw new ScriptError(`${path.split("/").pop()} can't take a key of ${JSON.stringify(v)}: a place is 3 numbers, a setting one.`);
    this.studio.step("Set Key", () => {
      // An extension not there yet is made, holding the key's value: it has no earlier value to keep at the start.
      for (const [path, v] of writes) {
        if (!path.startsWith(`node:${this.id}/extensions/`) || peek(this.studio.doc, path) !== undefined) continue;
        const parts = path.split("/");
        for (let k = 2; k < parts.length; k++) {
          const at = parts.slice(0, k).join("/");
          if (peek(this.studio.doc, at) === undefined) this.#m.set(at, {});
        }
        this.#m.set(path, v as number);
        added.push(path);
      }
      if (!this.studio.doc.animation) this.#m.set("scene/animation", newAnimation());
      const a = this.studio.doc.animation!;
      for (const [path, value] of writes) {
        const id = trackId(path);
        let track = a.tracks[id] ?? { path, keys: [] };
        let held = peek(this.studio.doc, path);
        const unsetDefault = held === undefined ? unset.get(path) : undefined;
        if (unsetDefault !== undefined) {
          held = unsetDefault;
          this.#m.set(path, unsetDefault);
        }
        if (!track.keys.length && frame !== a.start && !added.includes(path) && (typeof held === "number" || Array.isArray(held))) track = withKey(track, a.start, held as number | number[]);
        track = withKey(track, frame, value);
        if (kind) track = withKeys(track, track.keys.map((k) => (k.t === frame ? (kind === "smooth" ? { t: k.t, v: k.v } : { ...k, kind }) : k)));
        this.#m.set(trackPath(id), track);
      }
    });
    return this;
  }

  /**
   * A clone, as Edit > Clone makes it: a "copy" with an object of its own, an "instance" sharing this one's (a change to
   * either's parameters or modifiers changes both), or a "reference" whose stack starts from this one's. It stands where
   * given (`pos`, `rotation`, `scale`), or `move`d from here, under the same parent, and keeps its animation, `keyOffset`
   * frames later when given: the same move passed from clone to clone. Only this object: what is linked under it stays
   * with it.
   */
  clone(options: { mode?: CloneMode; name?: string; pos?: Vec3; move?: Vec3; rotation?: Vec3; scale?: Vec3; keyOffset?: number } = {}): NodeHandle {
    if (options.keyOffset !== undefined && !Number.isFinite(options.keyOffset)) throw new ScriptError("A clone's keyOffset is a number of frames.");
    const node = this.#node;
    const mode = options.mode ?? "copy";
    if (mode !== "copy" && mode !== "instance" && mode !== "reference") throw new ScriptError(`A clone is a copy, an instance or a reference, not ${String(mode)}.`);
    if (node.group || !node.object) throw new ScriptError(`${node.name} is a group: clone its members.`);
    const doc = () => this.studio.doc;
    const id = newId();
    this.studio.step(`Clone (${mode[0]!.toUpperCase()}${mode.slice(1)})`, () => {
      const source = doc().objects[node.object!]!;
      let object = source.id;
      const copied = new Map<string, string>();
      if (mode === "copy") {
        object = newId();
        const modifiers = source.modifiers.map((m) => {
          const record = { ...structuredClone(doc().modifiers[m]!), id: newId() };
          copied.set(m, record.id);
          this.#m.set(`modifier:${record.id}`, record);
          return record.id;
        });
        this.#m.set(`object:${object}`, { id: object, base: structuredClone(source.base), modifiers });
      } else if (mode === "reference") {
        object = newId();
        this.#m.set(`object:${object}`, { id: object, base: { kind: "reference", object: source.id }, modifiers: [] });
      }
      const p = options.pos ?? this.pos;
      const by = options.move ?? [0, 0, 0];
      const transform = {
        position: toWorld([p[0] + by[0], p[1] + by[1], p[2] + by[2]]),
        rotation: options.rotation ? quatToWorld(eulerToQuat(options.rotation)) : structuredClone(node.transform.rotation),
        scale: options.scale ? scaleToWorld(options.scale) : structuredClone(node.transform.scale),
      };
      this.#m.set(`node:${id}`, { ...structuredClone(node), id, name: options.name ?? this.studio.freeName(node.name), object, transform });
      // Its animation, as Max's clones keep theirs: its place's (but what it was given a new value of), and where the
      // object was copied, its settings'. A clone moved from here keeps the whole path it travels, moved with it.
      const placed = { position: !!options.pos, rotation: !!options.rotation, scale: !!options.scale };
      const moved = !options.pos && options.move ? toWorld(options.move) : null;
      const a = doc().animation;
      for (let track of Object.values(a?.tracks ?? {})) {
        let path: string | null = null;
        const own = track.path.startsWith(`node:${node.id}/`) ? track.path.slice(`node:${node.id}`.length) : null;
        if (own !== null) {
          const part = /^\/transform\/(position|rotation|scale)/.exec(own)?.[1] as keyof typeof placed | undefined;
          if (!part || !placed[part]) path = `node:${id}${own}`;
          if (part === "position" && moved) track = withKeys(track, track.keys.map((k) => ({ ...k, v: (k.v as number[]).map((v, c) => v + moved[c]!) })));
        } else if (mode === "copy" && track.path.startsWith(`object:${source.id}/base/`)) path = `object:${object}${track.path.slice(`object:${source.id}`.length)}`;
        else if (mode === "copy") {
          const m = /^modifier:([^/]+)/.exec(track.path)?.[1];
          const to = m ? copied.get(m) : undefined;
          if (to) path = `modifier:${to}${track.path.slice(`modifier:${m}`.length)}`;
        }
        if (path) this.#m.set(trackPath(trackId(path)), shiftedTrack(withKeys(track, structuredClone(track.keys), path), options.keyOffset ?? 0));
      }
    });
    return new NodeHandle(this.studio, id);
  }

  /** This object's own tracks: its place's, its base parameters' and its modifiers' settings'. */
  #tracks(): AnimTrack[] {
    const object = this.#object;
    const owns = (path: string) => path.startsWith(`node:${this.id}/`) || (!!object && (path.startsWith(`object:${object.id}/`) || object.modifiers.some((m) => path.startsWith(`modifier:${m}/`))));
    return Object.values(this.studio.doc.animation?.tracks ?? {}).filter((t) => owns(t.path));
  }

  /** Moves every key of this object in time: later for a positive number of frames. */
  offsetKeys(frames: number): this {
    if (!Number.isFinite(frames)) throw new ScriptError("Keys are offset by a number of frames.");
    this.studio.step("Offset Keys", () => {
      for (const track of this.#tracks()) this.#m.set(trackPath(trackId(track.path)), shiftedTrack(track, frames));
    });
    return this;
  }

  /**
   * What this object's keys give before the first and after the last, Max's Parameter Curve Out-of-Range Types: "cycle"
   * repeats them, "pingPong" plays them forward and back, "constant" holds the end values (as tracks begin).
   */
  outOfRange(type: OutOfRange | "constant"): this {
    if (type !== "cycle" && type !== "pingPong" && type !== "constant") throw new ScriptError(`Out of range, keys are constant, cycle or pingPong, not ${String(type)}.`);
    this.studio.step("Out-of-Range Type", () => {
      for (const track of this.#tracks()) this.#m.set(trackPath(trackId(track.path)), type === "constant" ? { path: track.path, keys: track.keys } : { ...track, outOfRange: type });
    });
    return this;
  }

  /** What its tracks give at a frame, by path. */
  sample(frame: number): Record<string, unknown> {
    const a = this.studio.doc.animation;
    if (!a) return {};
    const out: Record<string, unknown> = {};
    for (const t of Object.values(a.tracks)) if (t.path.startsWith(`node:${this.id}/`)) out[t.path] = sampleTrack(t, frame);
    return out;
  }

  /**
   * Deletes it as the views' Delete does: a group with its members, a target camera or light with its target, and children
   * that stay keep their place, linked to the nearest parent that stays. What only it used goes too.
   */
  delete(): void {
    const doc = () => this.studio.doc;
    const doomed = new Set<string>();
    const add = (id: string) => {
      const node = doc().nodes[id];
      if (!node || doomed.has(id)) return;
      doomed.add(id);
      // A group goes with its members, but not the person's notes linked to it: a mark is unlinked where it stands, as
      // under any other deleted object (a rebuild deleting the model took the person's notes with it).
      if (node.group) for (const child of Object.values(doc().nodes)) if (child.parent === id && !child.note) add(child.id);
      if (node.lookAt && isTarget(doc(), node.lookAt)) add(node.lookAt);
      if (isTarget(doc(), id)) for (const n of Object.values(doc().nodes)) if (n.lookAt === id) add(n.id);
    };
    add(this.id);
    this.studio.step("Delete", () => {
      for (const child of Object.values(doc().nodes)) {
        if (doomed.has(child.id) || !child.parent || !doomed.has(child.parent)) continue;
        let transform = child.transform;
        let parent: string | null = child.parent;
        while (parent && doomed.has(parent)) {
          transform = underParent(doc().nodes[parent]!.transform, transform);
          parent = doc().nodes[parent]!.parent;
        }
        this.#m.set(`node:${child.id}/transform`, transform);
        this.#m.set(`node:${child.id}/parent`, parent);
      }
      for (const n of Object.values(doc().nodes)) if (n.lookAt && doomed.has(n.lookAt) && !doomed.has(n.id)) this.#m.set(`node:${n.id}/lookAt`, undefined);
      for (const o of Object.values(doc().objects)) {
        const gone = o.modifiers.flatMap((m) => {
          const operands = doc().modifiers[m]?.params.operands;
          return Array.isArray(operands) ? operands.filter((p) => isGoneOperand(p, doomed)) : [];
        });
        if (gone.length) for (const m of o.modifiers) {
          const operands = doc().modifiers[m]?.params.operands;
          if (Array.isArray(operands)) this.#m.set(`modifier:${m}/params/operands`, operands.filter((p) => !isGoneOperand(p, doomed)));
        }
      }
      for (const id of doomed) {
        const object = doc().nodes[id]?.object;
        this.#m.set(`node:${id}`, undefined);
        if (!object || Object.values(doc().nodes).some((n) => n.object === object) || Object.values(doc().objects).some((o) => o.base.kind === "reference" && o.base.object === object)) continue;
        const modifiers = doc().objects[object]?.modifiers ?? [];
        this.#m.set(`object:${object}`, undefined);
        for (const m of modifiers) if (!Object.values(doc().objects).some((o) => o.modifiers.includes(m))) this.#m.set(`modifier:${m}`, undefined);
      }
    });
  }

  /** A JSON-able description. */
  summary() {
    const object = this.#object;
    const base = object?.base;
    return {
      id: this.id,
      name: this.name,
      kind: base?.kind ?? "group",
      type: base && "type" in base ? base.type : undefined,
      pos: this.pos.map(round),
      rotation: this.rotation.map(round),
      scale: this.scale.map(round),
      params: base && "params" in base ? base.params : undefined,
      polygons: base?.kind === "poly" ? base.mesh.polygons.length : undefined,
      splines: base?.kind === "spline" ? base.shape.splines.length : undefined,
      modifiers: this.modifiers.map((m) => ({ id: m.id, type: m.type, enabled: m.enabled, params: m.params })),
      material: this.material,
      parent: this.parent,
      wirecolor: this.wirecolor,
    };
  }
}

const round = (v: number) => Math.round(v * 1000) / 1000;

const isTarget = (doc: SceneDocument, id: string) => {
  const object = doc.nodes[id]?.object;
  const base = object ? doc.objects[object]?.base : undefined;
  return base?.kind === "helper" && base.type === "target";
};
const isGoneOperand = (operand: unknown, doomed: Set<string>) => typeof operand === "object" && operand !== null && doomed.has(String((operand as { id?: unknown }).id));

/** A child's transform once its parent is gone: the parent's applied to it, exact unless a scale was uneven under a turn. */
function underParent(parent: SceneNode["transform"], child: SceneNode["transform"]): SceneNode["transform"] {
  const [px, py, pz, pw] = parent.rotation;
  const [cx, cy, cz, cw] = child.rotation;
  const scaled = child.position.map((v, k) => v * parent.scale[k]!);
  const [x, y, z] = scaled as [number, number, number];
  // The quaternion p applied to the point: v + 2 w (q × v) + 2 q × (q × v).
  const t = [2 * (py * z - pz * y), 2 * (pz * x - px * z), 2 * (px * y - py * x)] as const;
  return {
    position: [x + pw * t[0] + (py * t[2] - pz * t[1]) + parent.position[0], y + pw * t[1] + (pz * t[0] - px * t[2]) + parent.position[1], z + pw * t[2] + (px * t[1] - py * t[0]) + parent.position[2]],
    rotation: [pw * cx + px * cw + py * cz - pz * cy, pw * cy - px * cz + py * cw + pz * cx, pw * cz + px * cy - py * cx + pz * cw, pw * cw - px * cx - py * cy - pz * cz],
    scale: child.scale.map((v, k) => v * parent.scale[k]!) as [number, number, number],
  };
}

// `studio.box({ ... })` for every type, as MAXScript's constructors: `Box length:40`.
export interface Studio {
  box(options?: MakeOptions): NodeHandle;
  sphere(options?: MakeOptions): NodeHandle;
  cylinder(options?: MakeOptions): NodeHandle;
  plane(options?: MakeOptions): NodeHandle;
  teapot(options?: MakeOptions): NodeHandle;
  cone(options?: MakeOptions): NodeHandle;
  torus(options?: MakeOptions): NodeHandle;
  tube(options?: MakeOptions): NodeHandle;
  pyramid(options?: MakeOptions): NodeHandle;
  geosphere(options?: MakeOptions): NodeHandle;
  rectangle(options?: MakeOptions): NodeHandle;
  circle(options?: MakeOptions): NodeHandle;
  ellipse(options?: MakeOptions): NodeHandle;
  arc(options?: MakeOptions): NodeHandle;
  donut(options?: MakeOptions): NodeHandle;
  ngon(options?: MakeOptions): NodeHandle;
  star(options?: MakeOptions): NodeHandle;
  helix(options?: MakeOptions): NodeHandle;
  egg(options?: MakeOptions): NodeHandle;
  omniLight(options?: MakeOptions): NodeHandle;
  spotLight(options?: MakeOptions): NodeHandle;
  directLight(options?: MakeOptions): NodeHandle;
  /** The sun and its sky in one light (V-Ray's VRaySun and VRaySky): where it points sets the sun's height, colour and sky. */
  sunLight(options?: MakeOptions): NodeHandle;
  planeLight(options?: MakeOptions): NodeHandle;
  discLight(options?: MakeOptions): NodeHandle;
  sphereLight(options?: MakeOptions): NodeHandle;
  domeLight(options?: MakeOptions): NodeHandle;
  physicalCamera(options?: MakeOptions): NodeHandle;
  iesLight(options?: MakeOptions): NodeHandle;
  dummy(options?: MakeOptions): NodeHandle;
  point(options?: MakeOptions): NodeHandle;
  /** A box or sphere of fog (Max's BoxGizmo with V-Ray's Environment Fog); `densityMap` a map's name or id, or `{ type: "noise", params }`. */
  fogVolume(options?: MakeOptions): NodeHandle;
  /** A volume from an OpenVDB file or sequence (V-Ray's VRayVolumeGrid): `file` its path, `density` its Density ×. boa-ray renders it. */
  volumeGrid(options?: MakeOptions): NodeHandle;
}
for (const type of ["box", "cone", "sphere", "geosphere", "cylinder", "tube", "torus", "pyramid", "teapot", "plane", "rectangle", "circle", "ellipse", "arc", "donut", "ngon", "star", "helix", "egg", "text", "wrectangle", "channel", "angle", "tee", "wideflange", "planeLight", "discLight", "sphereLight", "domeLight", "omniLight", "spotLight", "directLight", "sunLight", "iesLight", "physicalCamera", "dummy", "point", "fogVolume", "volumeGrid"])
  (Studio.prototype as unknown as Record<string, unknown>)[type] = function (this: Studio, options?: MakeOptions) {
    return this.create(type, options);
  };

/** Every type `create` takes. */
export function objectTypes(): string[] {
  return ["box", "cone", "sphere", "geosphere", "cylinder", "tube", "torus", "pyramid", "teapot", "plane", "rectangle", "circle", "ellipse", "arc", "donut", "ngon", "star", "helix", "egg", "wrectangle", "channel", "angle", "tee", "wideflange", "planeLight", "discLight", "sphereLight", "domeLight", "omniLight", "spotLight", "directLight", "sunLight", "iesLight", "physicalCamera", "dummy", "point", "fogVolume", "volumeGrid"].filter((t) => objectSpec(t));
}

/** A type's parameters, as a panel would list them. */
export function objectParameters(type: string) {
  return (objectSpec(type) ?? primitiveSpec(type))?.parameters ?? null;
}

// ── A scene made by a script, with no editor ───────────────────────────────────────────────────────────────────
// What a game runs at cook time (docs/scripting.md, "Scenes from scripts"): a script module beside a scene's files
// (`crate/v5.script.ts`, type-checked with the app, never evaluated from a string) exports a function that builds the
// scene through this API, from a placement's values. `sceneFromScript` runs it on a new document in metres and hands the
// document back, for the cooker (packages/cook) to cook as any scene.

/** A script that builds a scene: the API over a new document, and the values a placement gives it. */
export type SceneScript<V extends Record<string, unknown> = Record<string, unknown>> = (studio: Studio, values: V) => void;

/** The scene a script builds, in metres unless it sets another unit; refused if what it made isn't a valid document. */
export function sceneFromScript<V extends Record<string, unknown>>(script: SceneScript<V>, values: V = {} as V): SceneDocument {
  const doc = newDocument();
  const model: Editable = {
    doc,
    set: (path, value) => void writePath(doc, path, value),
    transact: (_label, body) => body(),
  };
  script(new Studio(model), values);
  const wrong = problemOf(doc);
  if (wrong) throw new ScriptError(`The script made a scene that isn't valid: ${wrong}.`);
  return doc;
}

/**
 * A path's points again, evenly spaced along it at about its mean spacing, its ends kept; as it was when its spacing is
 * already even (the longest step at most three times the shortest).
 */
function evenly(path: Vec3[], closed: boolean): Vec3[] {
  const points = closed ? [...path, path[0]!] : path;
  const lengths = points.slice(1).map((p, k) => Math.hypot(p[0] - points[k]![0], p[1] - points[k]![1], p[2] - points[k]![2]));
  const total = lengths.reduce((a, b) => a + b, 0);
  const shortest = Math.min(...lengths);
  if (!(total > 0) || Math.max(...lengths) <= 3 * shortest) return path;
  const count = Math.max(2, path.length - (closed ? 0 : 1));
  const step = total / count;
  const out: Vec3[] = [];
  let k = 0;
  let before = 0;
  for (let i = 0; i <= count; i++) {
    if (closed && i === count) break;
    const at = Math.min(total, i * step);
    while (k < lengths.length - 1 && before + lengths[k]! < at) before += lengths[k++]!;
    const u = lengths[k]! > 0 ? (at - before) / lengths[k]! : 0;
    const a = points[k]!, b = points[k + 1]!;
    out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]);
  }
  return out;
}

const qmul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qrot = (q: Quat, v: [number, number, number]): [number, number, number] => {
  const [x, y, z] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
  return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
};
/** A node's place in the world (three's axes) as a transform, its parents' applied (a sheared scale taken per axis). */
function worldTransformOf(doc: SceneDocument, id: string): Transform {
  const n = doc.nodes[id]!;
  const t = n.transform;
  const parent = n.parent ? doc.nodes[n.parent] : undefined;
  if (!parent) return structuredClone(t);
  const p = worldTransformOf(doc, parent.id);
  const scaled: [number, number, number] = [t.position[0] * p.scale[0], t.position[1] * p.scale[1], t.position[2] * p.scale[2]];
  const r = qrot(p.rotation as Quat, scaled);
  return { position: [p.position[0] + r[0], p.position[1] + r[1], p.position[2] + r[2]], rotation: qmul(p.rotation as Quat, t.rotation as Quat), scale: [p.scale[0] * t.scale[0], p.scale[1] * t.scale[1], p.scale[2] * t.scale[2]] };
}
