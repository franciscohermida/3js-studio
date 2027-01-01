// The studio's scripting API, as MAXScript is to Max: objects to make and handles to change them, working on any
// document-holding editor (the app's SceneModel, or a room's draft on the server), through path writes only. So what a
// script does undoes, saves and shares as any edit. Axes are Max's (Z up) wherever a position, turn or scale is
// given; the document's world is Y up, and this is the one place that crosses over. No three.js, no Vue, no wasm:
// it runs in a Worker.
//
// `tools.ts` lists the same things as typed tools, for MCP and WebMCP.
import {
  CABLE,
  clampJoint,
  clicksOf,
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
  jointPath,
  jointPlace,
  jointProblem,
  interfaceProblem,
  takesClick,
  withClicks,
  jointValue,
  type KeyKind,
  type ChangeChannel,
  changeInsideWrite,
  exposedAs,
  handleChain,
  handleParts,
  handleSays,
  newHandle,
  type NodeHandle as HandleSetting,
  pulledBy,
  pullingOf,
  type ExposedObject,
  exposeWrite,
  heldByInput,
  INSIDE,
  insideNamed,
  metresPerUnit,
  type ObjectChange,
  type Params,
  placedIn,
  poseKey,
  reach,
  reachable,
  type Reached,
  revertWrites,
  valueSaid,
  type SceneOf,
  unexposeWrite,
  type OutOfRange,
  lightTypeOf,
  type ModifierRecord,
  newJoint,
  newSlide,
  ownAxis,
  type NodeJoint,
  publishJoint,
  reframeWrites,
  isCable,
  isShapeType,
  linkRefusal,
  standWrites,
  lightDefaults,
  newId,
  newAnimation,
  objectSpec,
  type Path,
  type PolyMesh,
  peek,
  pointMatrix,
  RECORD_TABLES,
  recordOf,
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
  slotHolds,
  slotLoop,
  slotsTake,
  type SplineData,
  trackId,
  trackPath,
  wiredId,
  type Value,
  shiftedTrack,
  withKey,
  withKeys,
} from "@3js-studio/scene";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";
import panelsData from "@3js-studio/behaviour/data/panels/max.json" with { type: "json" };
import { keepWorld, standsIn } from "./link.ts";
import { documentProblem as problemOf, graphProblem, handleProblem, emptyDocument as newDocument, placedAt, RENDER_DEFAULTS, type RenderFlags, renderFlagsOf, unitsOf, writeHeld } from "@3js-studio/scene";

export { cableRead } from "./points.ts";
import { cableGiven, cableRead, pointNamed, standsOnRead, withoutLine } from "./points.ts";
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
const maxPanels = panelsData as unknown as { modifiers: Record<string, { parameters: (string | { parameter?: string; when?: Record<string, unknown> })[]; enabled?: Record<string, Record<string, unknown>> }[] | undefined>; objects: Record<string, Record<string, Record<string, unknown>> | undefined> };

/** The switches each setting hangs on, by the setting's name. */
type Switches = Record<string, [name: string, value: boolean][]>;
// Only what is ticked: a choice (Array's Type) says which settings are read, and isn't turned by giving one of them.
const ticks = (when: Record<string, unknown> = {}) => Object.entries(when).filter((e): e is [string, boolean] => typeof e[1] === "boolean");

/** The switches each of a modifier's settings hangs on: greyed until they are on (`enabled`), or shown only then (Array's Start Angle). */
function switchesOf(type: string): Switches {
  const out: Switches = {};
  const add = (name: string, when?: Record<string, unknown>) => (out[name] ??= []).push(...ticks(when));
  for (const group of maxPanels.modifiers[type] ?? []) {
    for (const [name, when] of Object.entries(group.enabled ?? {})) add(name, when);
    for (const item of group.parameters) if (typeof item !== "string" && item.parameter) add(item.parameter, item.when);
  }
  return out;
}

/** A setting by its name, or by its label in the panel, as it stands there ("Level 2 Height") or in camel case ("level2Height"), in any case; names come first. */
function settingNamed<P extends { name: string; label: string }>(parameters: readonly P[], name: string): P | undefined {
  const lower = name.toLowerCase();
  const label = labelName(name).toLowerCase();
  return parameters.find((p) => p.name === name) ?? parameters.find((p) => p.name.toLowerCase() === lower) ?? parameters.find((p) => label && labelName(p.label).toLowerCase() === label);
}

/**
 * A modifier's settings with the switches they need turned on: a value given while what it hangs on is off (Chamfer's
 * Min Angle Value under Limit Effect and Min Angle, both off by default, as in Max) does nothing, and an agent who gave
 * it meant it to act (in testing, 2026-12-07, an agent's hex nut had its Chamfer cut every edge). The switches come from the
 * panel's own rules (behaviour/data/panels); one given in the same call is kept, and so is one two given settings want
 * opposite ways (Smooth's Threshold and its groups). `now` is what the modifier holds: a switch already as it should be
 * isn't touched or named. A setting given as 0 or as the true or false it
 * has anyway asks for nothing: a Bevel written out whole, its Level 2 Height 0, stays at one level (a second of no
 * height is a ring of faces with no area). Returns the settings and the switches turned on, to say so.
 */
export function withSwitches(type: string, params: Record<string, unknown>, now: Record<string, unknown> = STARTING_SETTINGS[type] ?? {}): { params: Record<string, unknown>; switched: string[] } {
  const spec = (modifierParameters as Record<string, ModifierSpec | undefined>)[type];
  return spec ? turnedOn(spec.parameters, switchesOf(type), params, now, (_name, value, start) => value !== 0 || value !== start) : { params, switched: [] };
}

/**
 * The same for an object's own settings (an Ellipse's Thickness and its Outline, a camera's Focus Distance and its Custom Focus);
 * `now` is what the object holds, nothing for a new one. A 0 is none of what a switch turns on (an Egg's wall, the sun's sky), so
 * it asks for nothing; where the setting needs its switch off, 0 is a value as any other (a sharp inner corner, Corner Radius 2
 * at 0, which Sync Corner Fillets would round).
 */
export function withObjectSwitches(type: string, params: Record<string, unknown>, now: Record<string, unknown> = {}): { params: Record<string, unknown>; switched: string[] } {
  const spec = objectSpec(type);
  const switches = Object.fromEntries(Object.entries(maxPanels.objects[lightTypeOf(type)] ?? {}).map(([name, when]) => [name, ticks(when)]));
  return spec ? turnedOn(spec.parameters, switches, params, now, (name, value) => value !== 0 || !!switches[name]?.some(([, on]) => !on)) : { params, switched: [] };
}

/** `asks` says whether a number given wants its switches: what a 0 means differs. */
function turnedOn(parameters: readonly { name: string; label: string; default?: unknown }[], switches: Switches, params: Record<string, unknown>, now: Record<string, unknown>, asks: (name: string, value: unknown, start: unknown) => boolean): { params: Record<string, unknown>; switched: string[] } {
  // Each given setting by its own name, whether it was given by name or by its panel label.
  const settings = Object.entries(params).map(([k, value]) => ({ spec: settingNamed(parameters, k), name: settingNamed(parameters, k)?.name ?? k, value }));
  const given = new Set(settings.map((s) => s.name));
  const asked = settings.filter(({ spec: setting, name, value }) => value !== undefined && (typeof value === "boolean" ? value !== setting?.default : asks(name, value, setting?.default)));
  const opposed = (on: string) => new Set(asked.flatMap((s) => (switches[s.name] ?? []).filter(([name]) => name === on).map(([, value]) => value))).size > 1;
  const out = { ...params };
  const switched: string[] = [];
  const need = (name: string) => {
    for (const [onWhat, value] of switches[name] ?? []) {
      if (given.has(onWhat) || opposed(onWhat)) continue;
      given.add(onWhat);
      if ((now[onWhat] ?? settingNamed(parameters, onWhat)?.default) !== value) {
        out[onWhat] = value;
        switched.push(`${onWhat}: ${JSON.stringify(value)}`);
      }
      need(onWhat);
    }
  };
  for (const { name } of asked) need(name);
  return { params: out, switched };
}


const refused = (says: string) => new ScriptError(says);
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
          // Only a spline or shape can be one: anything else was dropped without a word.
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
      const found = settingNamed(spec.parameters, name);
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

/** A place that holds a map or a material, by its path, and the id of what it holds: a wire to one of a map's outputs (`<id>#outy`) holds the map too. */
type Wire = { path: Path; id: string };
const wireAt = (path: Path, wire: unknown): Wire[] => (typeof wire === "string" && wire ? [{ path, id: wiredId(wire).id }] : []);

/** The objects' map slots that are filled (a Fog Volume's Density Map), as the paths of their settings. */
const objectMapWires = (doc: SceneDocument): Wire[] =>
  Object.values(doc.objects).flatMap((o) => {
    const base = o.base;
    if (!("params" in base) || !("type" in base)) return [];
    const slots = objectSpec(base.type)?.parameters.filter((p) => p.kind === "map") ?? [];
    return slots.flatMap((p) => wireAt(`object:${o.id}/base/params/${p.name}`, base.params[p.name]));
  });

/** The objects that wear a material, as the paths they name it at. */
const nodeMaterialWires = (doc: SceneDocument): Wire[] => Object.values(doc.nodes).flatMap((n) => (n.material ? [{ path: `node:${n.id}/material`, id: n.material }] : []));

/** Every place in the scene that holds a map (materials', maps' and objects' slots), or a material (Multi/Sub-Objects' slots, and the objects that wear it). */
const wiresInto = (doc: SceneDocument, from: "materials" | "maps"): Wire[] => [
  ...(["material", "map"] as const).flatMap((kind) =>
    Object.values(doc[RECORD_TABLES[kind]] ?? {})
      .filter((r) => slotsTake(RECORD_TABLES[kind], r.type) === from)
      .flatMap((r) => Object.entries(r.maps ?? {}).flatMap(([slot, wire]) => wireAt(`${kind}:${r.id}/maps/${slot}`, wire))),
  ),
  ...(from === "maps" ? objectMapWires(doc) : nodeMaterialWires(doc)),
];

/** The objects' map slots (a Fog Volume's Density Map) holding a map or one of its outputs, as the paths of their settings. */
export function mapSlotsHolding(doc: SceneDocument, map: string): string[] {
  return objectMapWires(doc).filter((w) => w.id === map).map((w) => w.path);
}

/** The material or map a path is at or in, written either way (`map:<id>`, `scene/maps/<id>`): its kind, its id (none for the whole table), and the keys inside it. */
function slottedAt(path: Path): { kind: "material" | "map"; id: string | undefined; inside: string[] } | null {
  const [head = "", ...rest] = path.split("/");
  const at = recordOf(path);
  const kind = at?.kind ?? (head === "scene" ? ({ materials: "material", maps: "map" } as const)[rest.shift() ?? ""] : undefined);
  if (kind !== "material" && kind !== "map") return null;
  const [id, ...inside] = at ? [at.id, ...rest] : rest;
  return { kind, id, inside };
}

/** What tells which slots a material or a map has: its type, and its settings (a Multi/Sub-Object has as many as its count). */
export interface Slotted {
  type: string;
  params: Record<string, unknown>;
}

/**
 * A Multi/Sub-Object's slot by its name ("slot1") or its label in the panel ("ID 1"), refused where it has none: one for each
 * material ID, 1 to its count, or a file's own IDs, which may have gaps. No view or renderer reads any other.
 */
export function multiSlot(params: Record<string, unknown>, slot: string): string {
  const id = Number(/^(?:slot|id) ?([1-9]\d*)$/i.exec(slot)?.[1]);
  const count = Math.max(1, Math.round(Number(params.count ?? 4)));
  const ids = Array.isArray(params.slotIds) ? (params.slotIds as unknown[]) : null;
  if (ids ? ids.includes(id) : id <= count) return `slot${id}`;
  throw new ScriptError(`Multi/Sub-Object has no slot ${slot}. It has ${ids ? `${ids.map((k) => `slot${String(k)}`).join(", ")}, the material IDs its file gave it (its params/slotIds)` : `slot1 to slot${count}, one for each material ID; a higher \`count\` in its params gives it more`}.`);
}

const isTable = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A table without the ids that name no record: one left undefined is gone from the saved file, and null is none. */
const recordsIn = (table: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(table).filter(([, record]) => record !== undefined && record !== null));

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
  const found = settingNamed(spec.parameters, name);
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

  /**
   * Writes any document path; undefined removes, but not a material or a map in use: `deleteMaterial` and `deleteMap` empty
   * what holds it too. A material's or a map's slot takes only what `setMaterial` would put there, by id.
   */
  set(path: Path, value: unknown, label = "Script"): void {
    if (!this.checkedAtEnd) this.#checkUsed(path, value);
    this.#checkSlots(path, value);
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

  /** A placed scene's document by its file, where one can be read: the page says how. */
  static sceneOf: SceneOf = () => null;
  /** The far end of what draws a part, in its own space, where there are views to say: the page says how. */
  static tipOf: (node: string) => Vec3 | undefined = () => undefined;

  /** An object that a placed scene exposes, by the names to it: `studio.inside("Desk/Lamp")`, `"Desk/Lamp/Bulb"` for what a scene in it exposes. Refuses what isn't there. */
  inside(names: string): InsideHandle {
    const found = this.findInside(names);
    if (found) return found;
    const [head = "", ...rest] = names.split("/");
    const node = this.node(head);
    const base = node && placedIn(this.doc, this.doc.nodes[node.id]);
    if (!base) throw new ScriptError(node ? `${head} places no scene, so it exposes nothing.` : `No object is named ${head}.`);
    const has = node.inside().map((o) => o.path);
    if (!Studio.sceneOf(base.file)) throw new ScriptError(`The scene ${head} places (${base.file}) can't be read here${this.checkedAtEnd ? "" : ", or not yet"}.`);
    throw new ScriptError(`${head} exposes no ${rest.join("/")}: ${has.length ? `it exposes ${has.join(", ")}.${didYouMean(rest.join("/"), has)}` : "its scene exposes nothing (expose an object there: `handle.expose()`)."}`);
  }
  /** As `inside`, or null. */
  findInside(names: string): InsideHandle | null {
    const found = names.includes("/") ? insideNamed(this.doc, Studio.sceneOf, names) : null;
    return found && new InsideHandle(this, found.placement, found.at.key);
  }

  /** The id of a point an object can stand on or a cable leave from: any object by name or handle, or "Lamp/Lead", one that a placed scene exposes. */
  pointId(which: unknown): string {
    if (which instanceof NodeHandle) return which.id;
    if (which instanceof InsideHandle) return `${which.placement}${INSIDE}${which.key}`;
    return pointNamed(this.doc, Studio.sceneOf, this, which, refused);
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
    if (type === CABLE) options = cableGiven(options as Record<string, unknown>, (p) => this.pointId(p), refused);
    const spec = objectSpec(type);
    if (!spec || type === "line") throw new ScriptError(`There is no object type ${type}. Types: ${objectTypes().join(", ")}.`);
    const light = isLightType(type);
    const camera = !!cameraSpec(type);
    const shape = isShapeType(type);
    const helper = isHelperType(type);
    // Max's default sizes, in the scene's unit; what the script gives stands as given.
    const params = inSceneUnits(this.doc, spec.parameters, { ...(light ? lightDefaults(type) : camera ? cameraDefaults(type) : shape ? shapeDefaults(type) : helper ? helperDefaults(type) : primitiveDefaults(type)) } as Record<string, Value>);
    const given = Object.fromEntries(Object.entries(options).filter(([name, value]) => !NODE_KEYS.has(name) && value !== undefined));
    for (const [name, value] of Object.entries(withObjectSwitches(type, given).params)) {
      const key = type === CABLE && name === "via" ? name : parameterName(spec, name);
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
    // 2026-12-08).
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
    // does the same; seen on cables, 2026-12-12): a smooth path spaced unevenly is resampled evenly first.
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
   * A procedural graph object from its nodes by names of your own, each `{ op: "sphere@1", params, inputs }`, `inputs` the
   * names of the nodes wired into it; `output` names the node the object is. The editor lays out what has no place of its own.
   */
  graph(graph: { nodes: Record<string, { op: string; params?: Record<string, unknown>; inputs?: (string | null)[]; name?: string; bypass?: boolean }>; output: string; settings?: Record<string, { value: number; [key: string]: unknown }> }, options: MakeOptions = {}): NodeHandle {
    if (!graph || typeof graph !== "object" || !graph.nodes || typeof graph.nodes !== "object") throw new ScriptError('A graph is { output: a node\'s name, nodes: { name: { op: "sphere@1", params, inputs } } } (script_reference "graph").');
    // A name is part of the path its settings are written and keyed at.
    const unnamed = Object.keys(graph.nodes).find((name) => !name || /[/|]/.test(name) || ["__proto__", "prototype", "constructor"].includes(name));
    if (unnamed !== undefined) throw new ScriptError(`A graph's node can't be called ${JSON.stringify(unnamed)}: its name is part of the path to its settings, so without "/" or "|".`);
    const nodes = Object.fromEntries(Object.entries(graph.nodes).map(([name, n]) => [name, n && typeof n === "object" ? { ...n, params: n.params ?? {}, inputs: n.inputs ?? [] } : n]));
    const made = { ...structuredClone(graph), nodes: structuredClone(nodes) };
    const problem = typeof graph.output === "string" ? graphProblem(made) : "names no output";
    if (problem) throw new ScriptError(`The graph ${problem}. Its nodes: ${Object.keys(nodes).join(", ") || "none"}.`);
    return this.#place({ id: newId(), base: { kind: "graph", graph: made as never }, modifiers: [] }, "Graph", options);
  }

  /**
   * A material ("physical", Max's Physical Material), its settings by name. `maps` feeds settings from maps, by the
   * setting's name and the map's id or name: `{ baseColor: studio.map("noise", { params: { size: 10 } }) }`. A
   * Multi/Sub-Object's ("multi") take materials, one for each material ID: `{ slot1: "Steel", slot2: "Glass" }`.
   */
  material(type = "openPBR", options: { name?: string; params?: Record<string, unknown>; maps?: Record<string, string> } = {}): string {
    const id = newId();
    const taken = new Set(Object.values(this.doc.materials ?? {}).map((m) => m.name));
    let k = 1;
    while (taken.has(`Material #${k}`)) k++;
    this.model.set(`material:${id}`, { id, name: options.name ?? `Material #${k}`, type, params: (options.params ?? {}) as Record<string, Value>, maps: this.#wires("material", { type, params: options.params ?? {} }, options.maps) }, { label: "Create Material" });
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
    this.model.set(`map:${id}`, { id, name: options.name ?? `Map #${k} (${label})`, type, params: (options.params ?? {}) as Record<string, Value>, maps: this.#wires("map", { type, params: options.params ?? {} }, options.maps) }, { label: "Create Map" });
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
   * Changes a material's settings (merged: those not named stay) and the maps wired into its slots (a map's name or id, a
   * material's for a Multi/Sub-Object; null unwires a slot), as one undo step. Returns its id.
   */
  setMaterial(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    const id = this.materialOf(which).id;
    const wired = this.#rewired("material", id, params, maps);
    this.step("Change Material", () => {
      for (const [name, value] of Object.entries(params)) this.model.set(`material:${id}/params/${name}`, value as Value);
      for (const [slot, wire] of Object.entries(wired)) this.model.set(`material:${id}/maps/${slot}`, wire);
    });
    return id;
  }
  /** Changes a map's settings (merged) and the maps wired into its inputs, as `setMaterial`. Returns its id. */
  setMap(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    const found = Object.values(this.doc.maps ?? {}).find((m) => m.id === which || m.name === which);
    if (!found) throw new ScriptError(`No map is named ${which}.`);
    const wired = this.#rewired("map", found.id, params, maps);
    this.step("Change Map", () => {
      for (const [name, value] of Object.entries(params)) this.model.set(`map:${found.id}/params/${name}`, value as Value);
      for (const [input, wire] of Object.entries(wired)) this.model.set(`map:${found.id}/maps/${input}`, wire);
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
        for (const wire of wiresInto(this.doc, "materials")) if (wire.id === id) this.model.set(wire.path, undefined);
        this.model.set(`material:${id}`, undefined);
      }
    });
    return doomed.length;
  }

  /**
   * Deletes a map, or ("unused") every map nothing uses: no slot of a material, another map or an object holds it or one of its
   * outputs. The slots that held the one named are emptied. Returns how many were deleted.
   */
  deleteMap(which: string): number {
    const maps = this.doc.maps ?? {};
    let doomed: string[];
    if (which === "unused") {
      // What materials and objects hold, and the maps those are fed by. A map only an unused map wires goes too.
      const used = new Set(wiresInto(this.doc, "maps").filter((w) => recordOf(w.path)!.kind !== "map").map((w) => w.id));
      for (const id of used) for (const wire of Object.values(maps[id]?.maps ?? {})) used.add(wiredId(wire).id);
      doomed = Object.keys(maps).filter((id) => !used.has(id));
    } else {
      const id = maps[which] ? which : Object.values(maps).find((m) => m.name === which)?.id;
      if (!id) throw new ScriptError(`No map is named ${which}.`);
      doomed = [id];
    }
    this.step("Delete Map", () => {
      for (const id of doomed) {
        // An object's slot is one of its settings, and holds "" for none.
        for (const wire of wiresInto(this.doc, "maps")) if (wire.id === id) this.model.set(wire.path, recordOf(wire.path)!.kind === "object" ? "" : undefined);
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
    return this.#wire("maps", "The slot", value);
  }

  /** The map types `map` makes: the four the package draws without three.js; the page offers its whole registry. */
  protected mapTypes(): string[] {
    return MAP_TYPES;
  }

  /**
   * A slot by its own name, refused where a record of this type has none. Only a Multi/Sub-Object's are known here;
   * CheckedStudio knows every type's.
   */
  protected slotName(kind: "material" | "map", record: Slotted, slot: string): string {
    return kind === "material" && record.type === "multi" ? multiSlot(record.params, slot) : slot;
  }

  /** What a slot holds for a value given: the id of the map, or of the material, it names by name or id. */
  #wire(from: "materials" | "maps", slot: string, value: unknown, doc = this.doc): string {
    const [kind, other, otherFrom] = from === "maps" ? (["map", "material", "materials"] as const) : (["material", "map", "maps"] as const);
    if (typeof value !== "string" || !value) throw new ScriptError(`${slot} takes a ${kind}, by its name or id, not ${JSON.stringify(value)}.`);
    // One output of a multi-output node (separate3's `outy`): `<map>#<output>`, the map by id or name (2026-12-13:
    // the wire was looked up whole and refused).
    const hash = value.lastIndexOf("#");
    const output = from === "maps" && hash > 0 && /^out[a-z0-9_]*$/i.test(value.slice(hash + 1)) ? value.slice(hash + 1) : null;
    const which = output ? value.slice(0, hash) : value;
    const named = (table: "materials" | "maps") => {
      const all = doc[table] ?? {};
      return Object.hasOwn(all, which) ? all[which] : Object.values(all).find((r) => r.name === which);
    };
    const found = named(from);
    if (found) return output ? `${found.id}#${output}` : found.id;
    const wrong = named(otherFrom);
    throw new ScriptError(wrong ? `${slot} takes a ${kind}, and ${wrong.name} is a ${other}.` : `No ${kind} is named ${which}. ${slot} takes a ${kind} that is in the scene, by its name or id.`);
  }

  /** What a new record's slots hold, each by its own name and its wire by id. */
  #wires(kind: "material" | "map", record: Slotted, maps: Record<string, string> = {}): Record<string, string> {
    const from = slotsTake(RECORD_TABLES[kind], record.type);
    return Object.fromEntries(Object.entries(maps).map(([slot, wire]) => {
      const name = this.slotName(kind, record, slot);
      return [name, this.#wire(from, name, wire)];
    }));
  }

  /** The same for a record that is there, with these settings changed: undefined for a slot to empty (null). */
  #rewired(kind: "material" | "map", id: string, params: Record<string, unknown>, maps: Record<string, string | null>): Record<string, string | undefined> {
    const record = this.doc[RECORD_TABLES[kind]]![id]!;
    const next = { ...record, params: { ...record.params, ...params } };
    const wired: Record<string, string | undefined> = {};
    for (const [slot, wire] of Object.entries(maps)) {
      // What a slot it no longer has still holds can be taken out.
      if (wire === null) wired[Object.hasOwn(record.maps, slot) ? slot : this.slotName(kind, next, slot)] = undefined;
      else Object.assign(wired, this.#wires(kind, next, { [slot]: wire }));
    }
    this.#checkLoop(kind, id, { ...next, maps: { ...record.maps, ...wired } });
    return wired;
  }

  /** Refuses a record whose slots would lead back to it. */
  #checkLoop(kind: "material" | "map", id: string, record: object, doc = this.doc): void {
    const table = RECORD_TABLES[kind];
    if (slotLoop({ ...doc, [table]: { ...doc[table], [id]: record } }, table, id)) throw new ScriptError(`${(record as { name?: string }).name ?? id} would ${kind === "map" ? "feed itself through its wires" : "hold itself through its slots"}.`);
  }

  /**
   * Refuses to put in a material's or a map's slot (by its path, its record's, or a type its wires don't suit) what a file
   * can't hold (documentProblem): a whole document is looked at only once a script has ended, and not at all after a call
   * from the tab's console, so the scene was kept and didn't open again. A record removed while a slot still names it is
   * another matter: #checkUsed.
   */
  #checkSlots(path: Path, value: unknown, doc = this.doc): void {
    const at = slottedAt(path);
    if (!at || (value === undefined && !["maps", "type"].includes(at.inside.at(-1) ?? ""))) return;
    const { kind, id } = at;
    const table = RECORD_TABLES[kind];
    const [field, slot, ...deeper] = at.inside;
    // The whole table: each record in it, wired among themselves as they will be.
    if (id === undefined) {
      if (!isTable(value)) throw new ScriptError(`scene/${table} is a table of ${table} by their ids; undefined removes it.`);
      const left = recordsIn(value);
      for (const [each, record] of Object.entries(value)) this.#checkSlots(`${kind}:${each}`, record, { ...doc, [table]: left });
      return;
    }
    const old = this.doc[table]?.[id];
    if (deeper.length || (field !== undefined && ((field !== "maps" && field !== "type") || !old))) return;
    const record = field === undefined ? value : field === "type" ? { ...old, type: value } : { ...old, maps: slot === undefined ? value : { ...old!.maps, [slot]: value } };
    if (field === "type" && typeof value !== "string") throw new ScriptError(`A ${kind}'s type is a type's name.`);
    if (!isTable(record) || typeof record.type !== "string") throw new ScriptError(`A ${kind} is a record, { id, name, type, params, maps }; undefined removes it.`);
    if (!isTable(record.maps)) throw new ScriptError(`A ${kind}'s maps are its slots, { slot: id }, or {} for none.`);
    const from = slotsTake(table, record.type);
    const slotted = { type: record.type, params: isTable(record.params) ? record.params : {} };
    for (const [name, wire] of Object.entries(record.maps)) {
      // One the record already fills keeps its name: a Multi/Sub-Object whose count came down still holds the slots past it.
      // A type changed by itself keeps them too: the new one's slots are filled after.
      const own = field === "type" || (old?.type === record.type && Object.hasOwn(old.maps, name) && slot === undefined) ? name : this.slotName(kind, slotted, name);
      if (own !== name) throw new ScriptError(`In a path or a record, the slot ${name} is ${own}.`);
      // A material has no outputs to name (`<id>#outx`): the views would find none.
      if (slotHolds(doc, from, wire) && (from === "maps" || !wiredId(wire).output)) continue;
      const meant = this.#wire(from, name, wire, doc);
      throw new ScriptError(`In a path or a record, ${name} takes a ${from === "maps" ? "map" : "material"} by its id: ${String(wire)}'s is ${meant}.`);
    }
    this.#checkLoop(kind, id, record, doc);
  }

  /**
   * Whether the whole document is looked at once the calls being made have ended, and they are taken back if it is broken. A script
   * may then remove a material or a map before it fills what held it.
   */
  protected get checkedAtEnd(): boolean {
    return false;
  }

  /** Refuses to remove a material or a map (or put null in its place), by its path or with the whole table, that something left in the scene still holds. */
  #checkUsed(path: Path, value: unknown): void {
    const at = slottedAt(path);
    if (!at || at.inside.length || (at.id !== undefined && value !== undefined && value !== null)) return;
    const table = RECORD_TABLES[at.kind];
    const records = this.doc[table] ?? {};
    const next = at.id !== undefined ? { ...records, [at.id]: value } : isTable(value) ? value : {};
    const left = recordsIn(next);
    const wires = wiresInto({ ...this.doc, [table]: left }, table);
    for (const [id, record] of Object.entries(records)) {
      if (Object.hasOwn(left, id)) continue;
      const [use, ...more] = wires.filter((w) => w.id === id).map((w) => w.path);
      if (!use) continue;
      const by = recordOf(use)!;
      const holder = by.kind === "object" ? Object.values(this.doc.nodes).find((n) => n.object === by.id)?.name : this.doc[RECORD_TABLES[by.kind as "node" | "material" | "map"]]?.[by.id]?.name;
      throw new ScriptError(`${record.name} is in use: ${holder ?? by.id}'s ${use.slice(use.lastIndexOf("/") + 1)} holds it${more.length ? `, and ${more.length} more` : ""}. Empty what holds it first, or studio.${at.kind === "map" ? "deleteMap" : "deleteMaterial"}(${JSON.stringify(id)}) does both.`);
    }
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

/**
 * An object whose every field, one it doesn't hold too, is set through `write`, which refuses it or returns the fields as
 * they are after. Its own fields are accessors and its prototype catches the rest, so it is copied as a plain object is
 * (`studio.set` of one, a spread, structuredClone), which a Proxy refuses.
 */
function settable<T extends Record<string, unknown>>(values: T, write: (name: string, value: unknown) => Record<string, unknown>): T {
  const held: Record<string, unknown> = {};
  const set = (name: string, value: unknown) => hold(write(name, value));
  const out = Object.create(new Proxy({}, { set: (_target, key, value) => (set(String(key), value), true) })) as T;
  const hold = (now: Record<string, unknown>) => {
    for (const name of Object.keys(now)) if (!Object.hasOwn(out, name)) Object.defineProperty(out, name, { enumerable: true, get: () => held[name], set: (value) => set(name, value) });
    Object.assign(held, now);
  };
  hold(values);
  return out;
}

/** A handle that refuses a property it doesn't have, with the one meant: scripts run as sloppy code, where nothing else would say so. Methods and accessors run on the handle itself, so its private fields work. */
function strict<T extends object>(handle: T, what: string): T {
  return new Proxy(handle, {
    get: (target, key) => {
      const v = Reflect.get(target, key, target);
      return typeof v === "function" && key !== "constructor" ? v.bind(target) : v;
    },
    set: (target, key, value) => {
      if (typeof key === "symbol" || key in target) return Reflect.set(target, key, value, target);
      throw new ScriptError(`${what} has no ${key} to set.${didYouMean(key, handleNames(target))}`);
    },
  });
}

/** Every property a handle answers to, its methods and accessors up its class chain. */
function handleNames(handle: object): Set<string> {
  const out = new Set<string>(Object.keys(handle));
  for (let p = Object.getPrototypeOf(handle); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) for (const k of Object.getOwnPropertyNames(p)) if (k !== "constructor") out.add(k);
  return out;
}

/** A joint as a script reads and writes it. */
export interface JointSettings {
  /** It turns about its axis (a door), or slides along it (a drawer). */
  kind: "turn" | "slide";
  /** One of the object's own axes at its pivot, or a direction in them. */
  axis: "x" | "y" | "z" | Vec3;
  /** Its limits; null for none: in degrees, at most a whole turn apart, or, of one that slides, in the scene's units. */
  from: number | null;
  to: number | null;
  /** Of one that turns: the angle it stands at, in degrees. Setting it turns the object, as far as the limits let it. */
  angle?: number;
  /** Of one that slides: how far along it stands, in the scene's units (its parent's, where that is scaled). Setting it slides the object. */
  distance?: number;
}
/** What says where a joint of a kind stands. */
const STANDS = { turn: "angle", slide: "distance" } as const;
const AXES: Record<string, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const axisName = (axis: Vec3): JointSettings["axis"] => (Object.keys(AXES).find((k) => AXES[k]!.every((v, i) => Math.abs(v - axis[i]!) < 1e-9)) as "x") ?? [...axis];
function axisOf(axis: unknown): Vec3 {
  const named = typeof axis === "string" ? AXES[axis.toLowerCase()] : undefined;
  if (named) return [...named];
  const length = Array.isArray(axis) && axis.length === 3 && axis.every((v) => typeof v === "number" && Number.isFinite(v)) ? Math.hypot(...axis) : 0;
  if (!length) throw new ScriptError(`A joint's axis is "x", "y" or "z", or a direction [x, y, z] in the object's own axes, not ${JSON.stringify(axis)}.`);
  return (axis as Vec3).map((v) => v / length) as Vec3;
}
/** An IK handle as a script reads it. */
export interface IkHandleSettings {
  /** How many of the joints that carry it it turns, counted from it; null for all of them. */
  joints: number | null;
  /** The parts that turn as it is moved, and as it is rotated, the nearest first. */
  moves: string[];
  aims: string[];
}
function handleRead(doc: SceneDocument, node: SceneNode): (IkHandleSettings & { says: string }) | null {
  if (!node.handle) return null;
  const chain = handleChain(doc, node.id);
  const { moved, turned } = chain ? handleParts(chain) : { moved: [], turned: [] };
  const names = (ids: string[]) => ids.map((id) => doc.nodes[id]!.name);
  return { joints: node.handle.joints ?? null, moves: names(moved), aims: names(turned), says: chain ? handleSays(doc, chain) : "Nothing that carries it has a joint that can move: it moves as any object." };
}
const tidy = (v: number) => Math.round(v * 1e6) / 1e6 || 0;

/** A node in the scene: reads and writes go to the document, so it stays good across edits by anyone. */
export class NodeHandle {
  readonly studio: Studio;
  readonly id: string;
  constructor(studio: Studio, id: string) {
    this.studio = studio;
    this.id = id;
    // A property the handle doesn't have is refused, with the one meant: `pot.positon = …` added a property of its own
    // and moved nothing, without a word.
    // eslint-disable-next-line no-constructor-return
    return strict(this, "An object");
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

  /**
   * The one axis it turns about at its pivot, or slides along, and how far (Hierarchy > IK > Rotational Joint and Sliding
   * Joint), with the angle or the distance it stands at; null for none. Its fields set through: `arm.joint.angle = 40` turns
   * it, `drawer.joint.distance = 12` slides it, `arm.joint.to = 60` draws a limit in.
   */
  get joint(): JointSettings | null {
    const joint = this.#node.joint;
    if (!joint) return null;
    const now = (): JointSettings => {
      const n = this.#node;
      const { kind, from, to } = n.joint!;
      const axis = ownAxis(n.joint!, n.transform.rotation);
      return { kind, axis: axisName(kind === "slide" ? (axis.map(tidy) as Vec3) : axis), from: from ?? null, to: to ?? null, [STANDS[kind]]: tidy(jointValue(n.joint!, n.transform)) };
    };
    return settable(now() as unknown as Record<string, unknown>, (name, value) => {
      this.#setJoint({ [name]: value });
      return now() as unknown as Record<string, unknown>;
    }) as unknown as JointSettings;
  }
  /**
   * `{ axis: "y", from: -90, to: 90 }`, or `{ kind: "slide", axis: "y", from: 0, to: 35 }`: 0 is as it stands now, unless
   * `angle` or `distance` says what this is; from and to left out, no limits. Null takes it off.
   */
  set joint(settings: Partial<JointSettings> | null) {
    if (settings === null) {
      this.#m.set(`node:${this.id}/joint`, undefined, { label: "Remove Joint" });
      return;
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new ScriptError(`${this.name}'s joint takes { axis: "x" | "y" | "z", from, to }, with kind: "slide" for one that slides, or null for none.`);
    this.#setJoint(settings, true);
  }
  #setJoint(settings: Partial<Record<string, unknown>>, fresh = false) {
    const node = this.#node;
    const kind = (settings.kind ?? (fresh ? undefined : node.joint?.kind) ?? "turn") as NodeJoint["kind"];
    if (kind !== "turn" && kind !== "slide") throw new ScriptError(`A joint's kind is "turn" or "slide", not ${JSON.stringify(kind)}.`);
    const stand = STANDS[kind];
    const known = ["kind", "axis", "from", "to", stand];
    for (const key of Object.keys(settings))
      if (!known.includes(key)) throw new ScriptError(`A joint that ${kind}s has no ${key}: it has ${known.join(", ")}.${key === "distance" ? ' One with kind: "slide" slides.' : didYouMean(key, known)}`);
    // Of the other kind, it is another joint: neither its axis nor its limits are this one's.
    if (kind !== node.joint?.kind) fresh = true;
    const value = settings[stand];
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) throw new ScriptError(`A joint's ${stand} is a number${kind === "turn" ? " of degrees" : ""}, not ${JSON.stringify(value)}.`);
    if (fresh && settings.axis === undefined) throw new ScriptError(`${this.name}'s joint needs its axis: "x", "y" or "z", or a direction [x, y, z] in its own axes.`);
    const make = (axis: Vec3, at: number): NodeJoint => (kind === "slide" ? newSlide(node.transform, axis, {}, at) : newJoint(node.transform.rotation, axis, {}, at));
    // What it stands at now is said to be `angle` or `distance`; on a joint it has already, that moves it.
    let joint: NodeJoint = fresh ? make(axisOf(settings.axis), value ?? 0) : { ...node.joint! };
    if (!fresh && settings.axis !== undefined) joint = { ...joint, ...make(axisOf(settings.axis), jointValue(joint, node.transform)) } as NodeJoint;
    for (const key of ["from", "to"] as const) {
      const value = settings[key];
      if (value === undefined) continue;
      if (value === null) delete joint[key];
      else joint[key] = value as number;
    }
    // One limit taken off takes both; one given alone has the other where the part stands, or past it.
    if ((settings.from === null || settings.to === null) && !(typeof settings.from === "number" || typeof settings.to === "number")) for (const key of ["from", "to"] as const) delete joint[key];
    const stands = jointValue({ ...joint, from: undefined, to: undefined }, node.transform);
    if (joint.from === undefined && typeof joint.to === "number") joint.from = Math.min(stands, joint.to);
    if (joint.to === undefined && typeof joint.from === "number") joint.to = Math.max(stands, joint.from);
    const wrong = jointProblem(joint);
    if (wrong) throw new ScriptError(`${this.name}'s joint ${wrong}.`);
    this.#m.transact("Joint", () => {
      if (Object.keys(settings).some((key) => key !== stand) || fresh) this.#m.set(`node:${this.id}/joint`, joint, { label: "Joint" });
      if (!fresh && value !== undefined) this.#m.set(jointPath(this.id, joint), jointPlace(joint, clampJoint(joint, value)), { label: kind === "slide" ? "Move" : "Rotate" });
    });
  }
  /** Where it stands in the scene, whatever it is linked to, Max's axes. An IK handle put somewhere brings the arm that carries it along, as far as it goes. */
  get worldPos(): Vec3 {
    return writeThrough(fromWorld(standsIn(this.studio.doc, undefined, this.id)!.at.position), (p) => (this.worldPos = p));
  }
  set worldPos(p: Vec3) {
    this.#m.set(`node:${this.id}/transform/position`, standsIn(this.studio.doc, undefined, this.id)!.under({ position: toWorld(p) }).position, { label: "Move" });
  }
  /** Its turn in the scene, whatever it is linked to, Euler degrees in Max's axes. */
  get worldRotation(): Vec3 {
    return writeThrough(quatToEuler(quatFromWorld(standsIn(this.studio.doc, undefined, this.id)!.at.rotation)), (r) => (this.worldRotation = r));
  }
  set worldRotation(r: Vec3) {
    this.#m.set(`node:${this.id}/transform/rotation`, standsIn(this.studio.doc, undefined, this.id)!.under({ rotation: quatToWorld(eulerToQuat(r)) }).rotation, { label: "Rotate" });
  }

  /**
   * An IK handle for this part, the end of an arm: a helper linked under it that brings the arm along when it is moved
   * (`worldPos`), each joint within its limits, and turns the head alone when it is rotated (`worldRotation`). It stands at the
   * wrist unless `at` gives a point, [x, y, z] in the part's own frame. `joints`: how many it turns, counted from it.
   */
  createHandle({ name, joints, at }: { name?: string; joints?: number; at?: Vec3 } = {}): NodeHandle {
    try {
      const { id, writes } = newHandle(this.studio.doc, this.id, { name, joints, tip: Studio.tipOf(this.id), ...(at && { at: toWorld(at) }) });
      this.studio.step("Create IK Handle", () => writes.forEach((w) => this.#m.set(w.path, w.value)));
      return new NodeHandle(this.studio, id);
    } catch (error) {
      throw new ScriptError((error as Error).message);
    }
  }
  /**
   * The published controls that a click on it, or on anything linked under it, sets off in a game and in Play Controls: `switch.click = "lamp"`, an
   * event to send or a boolean to turn over, or several: of those, the first the scene publishes that does something then is the one. `[]` or null for none.
   */
  get click(): string[] {
    return clicksOf(this.studio.doc.asset?.interface ?? { inputs: [] }, this.id);
  }
  set click(keys: string | readonly string[] | null) {
    const list = typeof keys === "string" ? [keys] : (keys ?? []);
    const asset = this.studio.doc.asset ?? { exposed: [] };
    const of = asset.interface ?? { inputs: [] };
    const takes = of.inputs.filter(takesClick).map((i) => i.key);
    if (!Array.isArray(list)) throw new ScriptError("click is a control's key, or a list of them.");
    const other = list.find((key) => !takes.includes(key));
    if (other !== undefined) throw new ScriptError(`A click can't set off ${JSON.stringify(other)}: it can ${takes.join(", ") || "nothing yet, for the scene publishes no event (a trigger) and no switch (a boolean)"}.`);
    const next = withClicks(of, this.id, list);
    const wrong = interfaceProblem(next);
    if (wrong) throw new ScriptError(`${wrong[0]!.toUpperCase()}${wrong.slice(1)}.`);
    if (next.inputs.some((i, k) => i !== of.inputs[k])) this.#m.set("scene/asset", { ...asset, interface: next }, { label: list.length ? "Click" : "Remove Click" });
  }
  /** What it does as an IK handle, or null. Set `{}` (or `{ joints: 2 }`) to make this object one, null to make it one no longer. */
  get handle(): IkHandleSettings | null {
    const read = handleRead(this.studio.doc, this.#node);
    if (!read) return null;
    const { says: _, ...settings } = read;
    return settings;
  }
  set handle(settings: { joints?: number | null } | null) {
    const { joints, ...more } = settings ?? {};
    const [other] = Object.keys(more).filter((k) => k !== "moves" && k !== "aims");
    if (other) throw new ScriptError(`A handle has no ${other}: it takes { joints }, how many of the joints that carry it it turns, or null.`);
    const handle: HandleSetting | undefined = settings ? { kind: "ik", ...(joints != null && { joints }) } : undefined;
    const wrong = handle && handleProblem(handle);
    if (wrong) throw new ScriptError(`${this.name}'s handle ${wrong}.`);
    this.#m.set(`node:${this.id}/handle`, handle, { label: handle ? "IK Handle" : "Remove IK Handle" });
  }

  /**
   * Publishes its joint as a control of the scene: a number, in degrees or the scene's units, with the joint's limits for its
   * range, which a game sets and a placed scene shows. One that slides needs limits first. Returns the control's key: one made from the object's name, unless given.
   */
  publishJoint({ key, label }: { key?: string; label?: string } = {}): string {
    let made: ReturnType<typeof publishJoint>;
    try {
      made = publishJoint(this.studio.doc, this.id, { key, label });
    } catch (error) {
      throw new ScriptError((error as Error).message);
    }
    this.#m.set("scene/asset", { ...(this.studio.doc.asset ?? { exposed: [] }), interface: made.interface }, { label: "Publish Joint" });
    return made.key;
  }
  /**
   * Exposes it to whoever places this scene, who can then open the scene there and move, turn, scale or hide it, and set its inputs
   * where it is a placed scene: under its own name, or `expose("Lamp")`, `expose({ name, kind, doc })` (`kind`: what sort of thing it
   * is, in your own words; `doc`: a sentence for whoever moves it). Again on an exposed object, it changes what is given.
   */
  expose(as: string | { name?: string; kind?: string; doc?: string } = {}): this {
    const { name, kind, doc } = typeof as === "string" ? { name: as } : { ...as };
    try {
      const w = exposeWrite(this.studio.doc, [{ node: this.id, name, kind, doc }]);
      this.#m.set(w.path, w.value, { label: "Expose Object" });
    } catch (error) {
      throw new ScriptError(`${this.name} can't be exposed so: ${(error as Error).message}.`);
    }
    return this;
  }
  unexpose(): this {
    const w = unexposeWrite(this.studio.doc, [this.id]);
    if (this.exposed) this.#m.set(w.path, w.value, { label: "Stop Exposing" });
    return this;
  }
  /** What it is exposed as, or null. */
  get exposed(): Omit<ExposedObject, "node"> | null {
    const e = exposedAs(this.studio.doc, this.id);
    if (!e) return null;
    const { node: _, ...as } = e;
    return as;
  }
  /** For a placed scene: one object it exposes, by name (`desk.inside("Lamp/Bulb")`), or with no name all of them, those of the scenes in it too. */
  inside(): InsideHandle[];
  inside(name: string): InsideHandle;
  inside(name?: string): InsideHandle[] | InsideHandle {
    const base = placedIn(this.studio.doc, this.#node);
    const source = base && Studio.sceneOf(base.file);
    const all = source ? reachable(source, Studio.sceneOf) : [];
    if (name === undefined) return all.map((r) => new InsideHandle(this.studio, this.id, r.key));
    const one = all.find((r) => r.path === name);
    return one ? new InsideHandle(this.studio, this.id, one.key) : this.studio.inside(`${this.name}/${name}`);
  }
  /** Writes a node's place in another frame, its joint standing where it was. */
  #reframe(id: string, transform: Transform) {
    for (const w of reframeWrites(this.studio.doc, id, transform)) this.#m.set(w.path, w.value, { label: "Link" });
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

  /**
   * Stands it on a point, which it then follows, turned as the point is: `cup.standOn("Tray/Rim")`, any object or one that a
   * placed scene exposes. `keep` leaves it where it is now and has it go with the point from there; null lets it go, in place.
   */
  standOn(point: string | NodeHandle | InsideHandle | null, { keep = false }: { keep?: boolean } = {}): this {
    let writes: ReturnType<typeof standWrites>;
    try {
      writes = standWrites(this.studio.doc, Studio.sceneOf, this.id, point === null ? null : this.studio.pointId(point), { keep });
    } catch (error) {
      if (error instanceof ScriptError) throw error;
      throw new ScriptError(`${this.name} can't stand there: ${(error as Error).message}.`);
    }
    this.studio.step(point === null ? "Stand On Nothing" : "Stand On", () => writes.forEach((w) => this.#m.set(w.path, w.value as Value)));
    return this;
  }
  /** What it stands on, and whether that has gone; null for one that stands by itself. */
  get standsOn() {
    return standsOnRead(this.studio.doc, Studio.sceneOf, this.id);
  }
  /** For a Cable: its two ends and what it passes by, by name, how long it is, what it lies on, and what is wrong with it. Null for any other object. */
  get cable() {
    return cableRead(this.studio.doc, Studio.sceneOf, this.id);
  }

  /** The base's parameters, for a primitive, shape, light or camera. */
  get params(): Record<string, unknown> {
    const base = this.#object?.base;
    // `box.params.width = 2` sets it, as `param` does (checked, the name refused with the one meant): it changed a copy.
    return new Proxy(base && "params" in base ? withoutLine(base.params) : {}, {
      set: (target, key, value) => {
        if (typeof key === "symbol") return false;
        this.param(key, value);
        // The switch it turned on too.
        Object.assign(target, this.params, { [key]: value });
        return true;
      },
    });
  }
  /**
   * Sets several of the base's parameters in one step, each as `param` sets it: `box.params = { width: 2 }`. A switch given
   * among them is kept. It changed nothing before, without a word.
   */
  set params(values: Record<string, unknown>) {
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new ScriptError(`${this.name}'s params take an object of parameters, { name: value }.`);
    this.#setParams(values);
  }
  /** Sets one of the base's parameters, and turns on the switch it hangs on (`withObjectSwitches`). */
  param(name: string, value: unknown): this {
    return this.#setParams({ [name]: value });
  }
  #setParams(values: Record<string, unknown>): this {
    if (!Object.keys(values).length) return this;
    const object = this.#object;
    const base = object?.base;
    if (!object || !base || !("params" in base)) throw new ScriptError(`${this.name} has no parameters to set.`);
    const spec = "type" in base ? objectSpec(base.type) : undefined;
    const cable = isCable(base);
    if (cable) values = cableGiven(values, (p) => this.studio.pointId(p), refused);
    const given = "type" in base ? withObjectSwitches(base.type, values, base.params).params : values;
    // Every name is checked before anything is written.
    const settings = Object.entries(given).map(([name, value]) => [spec && !(cable && name === "via") ? parameterName(spec, name) : name, value] as const);
    this.studio.step(`Modify ${this.name}`, () => {
      for (const [key, value] of settings) {
        // A map slot (a Fog Volume's Density Map) holds a map's id, given by name, id or { type, params }.
        const slot = spec?.parameters.find((p) => p.name === key)?.kind === "map";
        this.#m.set(`object:${object.id}/base/params/${key}`, (slot ? this.studio.mapSlotValue(value) : value) as Value, { label: `Modify ${this.name}` });
      }
    });
    return this;
  }

  /**
   * The stack, bottom first: each modifier's id, type and settings. Setting one's `enabled` or its `params` does as
   * `enableModifier` and `modify` do (checked, a step to undo): `enabled` changed a copy, without a word. Its id and type are only read.
   */
  get modifiers(): { id: string; type: string; enabled: boolean; params: Record<string, unknown> }[] {
    return (this.#object?.modifiers ?? []).flatMap((id) => {
      const m = this.studio.doc.modifiers[id];
      return m ? [this.#modifierEntry(m)] : [];
    });
  }
  #modifierEntry(m: ModifierRecord): { id: string; type: string; enabled: boolean; params: Record<string, unknown> } {
    const now = () => this.studio.doc.modifiers[m.id]!;
    // Read back after, for the switch a setting turned on too.
    const params = settable<Record<string, unknown>>(m.params, (name, value) => this.modify(m.id, { [name]: value }) && now().params);
    return settable({ id: m.id, type: m.type, enabled: m.enabled, params }, (name, value) => {
      if (name === "params") return { params: this.modify(m.id, value as Record<string, unknown>).#modifierEntry(now()).params };
      if (name !== "enabled") throw new ScriptError(`A modifier's ${name} can't be set. Its enabled and its params can: handle.enableModifier(which, on) and handle.modify(which, settings).`);
      this.enableModifier(m.id, value as boolean);
      return { enabled: value };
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
    params = modifierSettings(m.type, withSwitches(m.type, params, m.params).params, this.#nodeOf, this.#shapeProblem);
    this.studio.step(`Modify ${m.type}`, () => {
      for (const [name, value] of Object.entries(params)) this.#m.set(`modifier:${m.id}/params/${name}`, value as Value);
    });
    return this;
  }

  /**
   * Turns a modifier off or on, by its id or its type (the topmost of that type), as the light bulb in the stack does: off, the
   * object is drawn as if it weren't there, and it keeps its place and its settings.
   */
  enableModifier(which: string, on = true): this {
    const m = this.#modifier(which);
    if (typeof on !== "boolean") throw new ScriptError(`A modifier is turned on or off by true or false, not ${JSON.stringify(on)}.`);
    if (m.enabled !== on) this.#m.set(`modifier:${m.id}/enabled`, on, { label: `${modifierParameters[m.type as keyof typeof modifierParameters]?.label ?? m.type} ${on ? "On" : "Off"}` });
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
    const refused = linkRefusal(this.studio.doc, this.id, parent);
    if (refused) throw new ScriptError(`${refused}.`);
    const transform = keepWorld(this.studio.doc, this.id, parent);
    // The parent first: a place written under the old one would be read as a move off the point it stands on.
    this.#m.transact("Link", () => {
      this.#m.set(`node:${this.id}/parent`, parent, { label: "Link" });
      this.#reframe(this.id, transform);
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
      const { follows, ...stands } = placedAt(structuredClone(node), transform);
      this.#m.set(`node:${id}`, { ...stands, id, name: options.name ?? this.studio.freeName(node.name), object });
      // One that stands on a point: its clone too, from where it was put, or as this one does.
      if (follows && options.pos === undefined && options.move === undefined && options.rotation === undefined) this.#m.set(`node:${id}/follows`, follows);
      else if (follows && typeof pointMatrix(doc(), Studio.sceneOf, follows.point) !== "string") for (const w of standWrites(doc(), Studio.sceneOf, id, follows.point, { keep: true })) this.#m.set(w.path, w.value as Value);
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
        this.#m.set(`node:${child.id}/parent`, parent);
        this.#reframe(child.id, transform);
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
      params: base && "params" in base ? (isCable(base) ? withoutLine(base.params) : base.params) : undefined,
      ...(isCable(base) && { cable: this.cable }),
      ...(this.#node.follows && { standsOn: this.standsOn }),
      polygons: base?.kind === "poly" ? base.mesh.polygons.length : undefined,
      splines: base?.kind === "spline" ? base.shape.splines.length : undefined,
      modifiers: this.modifiers.map((m) => ({ id: m.id, type: m.type, enabled: m.enabled, params: { ...m.params } })),
      material: this.material,
      parent: this.parent,
      wirecolor: this.wirecolor,
      ...this.#handleSummary(),
      ...(this.exposed && { exposed: this.exposed }),
      ...this.#placedSummary(),
    };
  }
  #handleSummary() {
    const read = handleRead(this.studio.doc, this.#node);
    return read && { ikHandle: read.says, worldPos: this.worldPos.map(round), worldRotation: this.worldRotation.map(round) };
  }
  #placedSummary() {
    const base = placedIn(this.studio.doc, this.#node);
    if (!base) return {};
    const exposes = this.inside().map((o) => o.brief());
    return {
      file: base.file,
      values: base.values,
      ...(exposes.length && { exposes }),
      // Its file can't be read here: what was changed is all there is to say.
      ...(!Studio.sceneOf(base.file) && base.changes && { changed: Object.values(base.changes).map((c) => c.name) }),
    };
  }
}

/**
 * An object that a placed scene exposes, worked on from the scene that places it (`studio.inside("Desk/Lamp")`): what is set is kept on
 * the placement, and the placed scene's file stays as it is. Its place is under its parent in that scene, as any object's is
 * under its own, in this scene's units and Max's axes.
 */
export class InsideHandle {
  readonly studio: Studio;
  readonly placement: string;
  readonly key: string;
  constructor(studio: Studio, placement: string, key: string) {
    this.studio = studio;
    this.placement = placement;
    this.key = key;
    // eslint-disable-next-line no-constructor-return
    return strict(this, "An object inside a placed scene");
  }
  get #at(): Reached & { change: ObjectChange | undefined; within: string } {
    const node = this.studio.doc.nodes[this.placement];
    const base = placedIn(this.studio.doc, node);
    const source = base && Studio.sceneOf(base.file);
    const at = source && reach(source, Studio.sceneOf, this.key);
    if (!at) throw new ScriptError(`${base?.changes?.[this.key]?.name ?? this.key} isn't in ${node?.name ?? this.placement} any more.`);
    return { ...at, change: base!.changes?.[this.key], within: node!.name };
  }
  /** One of this scene's units in the scene it is in. */
  #units(at: Reached): number {
    return metresPerUnit(this.studio.doc) / metresPerUnit(at.doc);
  }
  #set(more: Omit<ObjectChange, "name">, label: string) {
    let w: ReturnType<typeof changeInsideWrite>;
    try {
      w = changeInsideWrite(this.studio.doc, Studio.sceneOf, this.placement, this.key, more);
    } catch (error) {
      throw new ScriptError((error as Error).message);
    }
    if (w) this.studio.model.set(w.path, w.value as Value, { label: `${label} ${w.at.path}` });
  }

  /** An IK handle's place, given under its parent in its own scene's unit: the joints turned to bring it there. False for any other object. */
  #pull(to: Partial<Transform>, label: string): boolean {
    const at = this.#at;
    const pulling = at.node.handle && pullingOf(this.studio.doc, Studio.sceneOf, this.#id);
    if (!pulling) return false;
    const values = pulledBy(pulling, to);
    if (values) this.studio.step(`${label} ${at.path}`, () => pulling.writes(values).forEach((w) => this.studio.model.set(w.path, w.value)));
    return true;
  }
  get #id(): string {
    return `${this.placement}${INSIDE}${this.key}`;
  }
  #place(to: { position: Vec3 } | { rotation: Quat }, label: string) {
    if (!this.#pull(to, label)) this.#set(to, label);
  }
  /** Where it stands in this scene, whatever it is linked to there, Max's axes. An IK handle put somewhere brings its arm along, as far as it goes. */
  get worldPos(): Vec3 {
    return writeThrough(fromWorld(standsIn(this.studio.doc, Studio.sceneOf, this.#id)!.at.position), (p) => (this.worldPos = p));
  }
  set worldPos(p: Vec3) {
    this.#place({ position: standsIn(this.studio.doc, Studio.sceneOf, this.#id)!.under({ position: toWorld(p) }).position }, "Move");
  }
  /** Its turn in this scene, whatever it is linked to there, Euler degrees in Max's axes. */
  get worldRotation(): Vec3 {
    return writeThrough(quatToEuler(quatFromWorld(standsIn(this.studio.doc, Studio.sceneOf, this.#id)!.at.rotation)), (r) => (this.worldRotation = r));
  }
  set worldRotation(r: Vec3) {
    this.#place({ rotation: standsIn(this.studio.doc, Studio.sceneOf, this.#id)!.under({ rotation: quatToWorld(eulerToQuat(r)) }).rotation }, "Rotate");
  }

  get name(): string {
    return this.#at.exposed.name;
  }
  /** The names to it in the placement: "Lamp/Bulb". */
  get path(): string {
    return this.#at.path;
  }
  get pos(): Vec3 {
    const at = this.#at;
    const k = this.#units(at);
    return writeThrough(fromWorld((at.change?.position ?? at.stands.position).map((v) => v / k) as Vec3), (p) => (this.pos = p));
  }
  set pos(p: Vec3) {
    const k = this.#units(this.#at);
    this.#place({ position: toWorld(p).map((v) => v * k) as Vec3 }, "Move");
  }
  move(by: Vec3): this {
    const p = this.pos;
    this.pos = [p[0] + by[0], p[1] + by[1], p[2] + by[2]];
    return this;
  }
  get rotation(): Vec3 {
    const at = this.#at;
    return writeThrough(quatToEuler(quatFromWorld((at.change?.rotation ?? at.stands.rotation) as Quat)), (r) => (this.rotation = r));
  }
  set rotation(r: Vec3) {
    this.#place({ rotation: quatToWorld(eulerToQuat(r)) }, "Rotate");
  }
  get scale(): Vec3 {
    const at = this.#at;
    return writeThrough(scaleFromWorld((at.change?.scale ?? at.stands.scale) as Vec3), (s) => (this.scale = s));
  }
  set scale(s: Vec3) {
    this.#set({ scale: scaleToWorld(s) }, "Scale");
  }
  get hidden(): boolean {
    const at = this.#at;
    return at.change?.hidden ?? at.stands.hidden;
  }
  set hidden(on: boolean) {
    this.#set({ hidden: !!on }, on ? "Hide" : "Unhide");
  }
  /** For a placed scene that is exposed: the values it gives that scene's inputs. Setting merges into them. */
  get values(): Record<string, unknown> {
    const at = this.#at;
    return settable({ ...at.stands.values, ...at.change?.values }, (name, value) => ((this.values = { [name]: value }), { ...this.#at.stands.values, ...this.#at.change?.values }));
  }
  set values(values: Record<string, unknown>) {
    const at = this.#at;
    if (!placedIn(at.doc, at.node)) throw new ScriptError(`${at.path} is no placed scene, so it has no inputs.`);
    const inner = Studio.sceneOf(placedIn(at.doc, at.node)!.file);
    const known = [...(inner?.asset?.interface?.inputs ?? []), ...(inner?.asset?.exposed ?? [])].map((i) => i.key);
    if (inner) for (const key of Object.keys(values)) if (!known.includes(key)) throw new ScriptError(`${at.path} has no input ${key}: it has ${known.join(", ") || "none"}.${didYouMean(key, known)}`);
    this.#set({ values: values as Params }, "Set");
  }
  /** What of it is changed here: "position", "rotation", "scale", "hidden", or an input's key (`values.scale` for one called as one of those); of an IK handle, "pose". */
  get changed(): string[] {
    const { change, node } = this.#at;
    const posed = node.handle && revertWrites(this.studio.doc, Studio.sceneOf, this.placement, poseKey(this.key)).length ? ["pose"] : [];
    return [...posed, ...Object.keys(change ?? {}).flatMap((k) => (k === "name" ? [] : k === "values" ? Object.keys(change!.values!).map(valueSaid) : [k]))];
  }
  /** Puts it back to what the scene it comes from says: all of it, or one thing `changed` names. */
  revert(what?: string): this {
    const { path } = this;
    // A handle's own place is the pose it stands in.
    const posed = this.#at.node.handle && (what === undefined || what === "pose");
    const writes = [...(posed ? revertWrites(this.studio.doc, Studio.sceneOf, this.placement, poseKey(this.key)) : []), ...(what === "pose" ? [] : revertWrites(this.studio.doc, Studio.sceneOf, this.placement, this.key, what))];
    if (writes.length) this.studio.step(`Revert ${path}`, () => writes.forEach((w) => this.studio.model.set(w.path, w.value)));
    return this;
  }

  #handleBrief() {
    const pulling = this.#at.node.handle && pullingOf(this.studio.doc, Studio.sceneOf, this.#id);
    return pulling && { ikHandle: handleSays(pulling.scene, pulling.chain), worldPos: this.worldPos.map(round), worldRotation: this.worldRotation.map(round) };
  }
  /** What `list_scene` says of it: what is as usual left out. */
  brief() {
    const at = this.#at;
    const setBy = (["position", "rotation", "scale", "hidden"] as ChangeChannel[]).filter((c) => heldByInput(at, at.within, c));
    const [rotation, scale, changed] = [this.rotation.map(round), this.scale.map(round), this.changed];
    return {
      name: at.path,
      ...(at.exposed.kind && { kind: at.exposed.kind }),
      ...(at.exposed.doc && { doc: at.exposed.doc }),
      ...this.#handleBrief(),
      pos: this.pos.map(round),
      ...(rotation.some((v) => v) && { rotation }),
      ...(scale.some((v) => v !== 1) && { scale }),
      ...(this.hidden && { hidden: true }),
      ...(changed.length && { changed }),
      ...(setBy.length && { setByInputs: setBy }),
    };
  }
  /** A JSON-able description. */
  summary() {
    const at = this.#at;
    const placed = placedIn(at.doc, at.node);
    return {
      id: `${this.placement}${INSIDE}${this.key}`,
      in: at.within,
      ...this.brief(),
      rotation: this.rotation.map(round),
      scale: this.scale.map(round),
      hidden: this.hidden,
      changed: this.changed,
      setByInputs: (["position", "rotation", "scale", "hidden"] as ChangeChannel[]).flatMap((c) => heldByInput(at, at.within, c) ?? []),
      ...(placed && { file: placed.file, values: { ...this.values } }),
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
  /** A lead between two points, `from` and `to` ("Lamp/Lead", a Point helper), by `length` or `slack`; it lies on what is there (`handle.cable` says on what). */
  cable(options?: MakeOptions): NodeHandle;
  /** Lettering as a shape: `text`, `size` (the letters' height), `alignment`. */
  text(options?: MakeOptions): NodeHandle;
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
const OBJECT_TYPES = ["box", "cone", "sphere", "geosphere", "cylinder", "tube", "torus", "pyramid", "teapot", "plane", "rectangle", "circle", "ellipse", "arc", "donut", "ngon", "star", "helix", "egg", "cable", "text", "wrectangle", "channel", "angle", "tee", "wideflange", "planeLight", "discLight", "sphereLight", "domeLight", "omniLight", "spotLight", "directLight", "sunLight", "iesLight", "physicalCamera", "dummy", "point", "fogVolume", "volumeGrid"];
for (const type of OBJECT_TYPES)
  (Studio.prototype as unknown as Record<string, unknown>)[type] = function (this: Studio, options?: MakeOptions) {
    return this.create(type, options);
  };

/** Every type `create` takes. */
export function objectTypes(): string[] {
  return OBJECT_TYPES.filter((t) => objectSpec(t));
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

/** The API `sceneFromScript` gives, which looks at the document it made. */
class SceneScriptStudio extends Studio {
  protected override get checkedAtEnd(): boolean {
    return true;
  }
}

/** The scene a script builds, in metres unless it sets another unit; refused if what it made isn't a valid document. */
export function sceneFromScript<V extends Record<string, unknown>>(script: SceneScript<V>, values: V = {} as V): SceneDocument {
  const doc = newDocument();
  const model: Editable = {
    doc,
    set: (path, value) => void writeHeld(doc, path, value),
    transact: (_label, body) => body(),
  };
  script(new SceneScriptStudio(model), values);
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
