// Editable Poly's operations, as Max's Edit Vertices, Edit Edges, Edit Borders, Edit Polygons,
// Edit Elements and Edit Geometry rollouts list them. Each runs in open-formats' geometry engine
// (one implementation with its replay of a .max file's Edit Poly), which takes the mesh, the level
// and what is picked and gives back the new mesh and what Max leaves picked (usually the new
// parts). A button is live at the levels the engine runs it at (`polyOperationList()`); until then
// it shows, greyed, where Max keeps it.
//
// On an Editable Poly the result replaces the base's mesh; on an Edit Poly modifier the operation is
// recorded as one more step (`ops`), which the stack replays over whatever is below it.
//
// Running one: a click applies it with the settings last used (Max's button), or for Extrude, Bevel, Chamfer, Inset and
// Outline turns its drag mode on (drags.ts), as Max's do; the settings button beside it opens the caddy, which previews
// each change in the views and commits on OK.
import { editPoly, type PolyEditStep } from "@open-formats/three-modifiers";
import { type Change, newId, type PolyMesh } from "@3js-studio/scene";
import { nextName } from "../organise.ts";
import { cancelPicking } from "../picking.ts";
import { available, canRun, levelsOf, readOperations } from "./engine.ts";
import type { ClickModeKind } from "./modes.ts";

export { available, canRun, levelsOf, readOperations };
import { reactive, ref } from "vue";

import { actions, model } from "../studio.ts";
import { endLive, liveEdit, type LiveEdit, startLive, updateLive } from "../liveEdit.ts";
import { pickedPoints, polyContext, polyRowContext, setPolyDrag, setPolyPicked } from "../subobjects.ts";
import type { PolyLevel } from "./editPoly.ts";
import { fromBytes, toBytes } from "@3js-studio/poly";

export interface OpSetting {
  name: string;
  label: string;
  /** "edge": an edge picked in the views (Hinge From Edge's hinge), -1 for none yet. */
  kind: "number" | "integer" | "choice" | "boolean" | "edge";
  default: number | string | boolean;
  /** The levels it applies at, when not all of the operation's (Extrude's Width: edges and vertices). */
  levels?: PolyLevel[];
  /** Shown and sent only while another setting has this value (Chamfer's Open: Standard only); at a level without that setting, always. */
  onlyWith?: { name: string; value: unknown };
  unit?: "length" | "degrees" | "percent";
  min?: number;
  max?: number;
  /** How far its spinner goes for a pixel, when not as the others. */
  step?: number;
  choices?: { id: string; label: string }[];
}

export interface PolyOp {
  /** The engine's name for it. */
  op: string;
  label: string;
  /** The levels whose rollout lists it ("geometry": Edit Geometry, at every level and at none). */
  levels: (PolyLevel | "geometry")[];
  settings?: OpSetting[];
  /** Max's default key, as an action `poly.<op>`. */
  hint?: string;
  /** A button that starts a mode of clicks in the views (modes.ts) rather than running at once. */
  mode?: ClickModeKind | "attach";
  /** A button that turns a drag mode on (drags.ts): a drag on a part sets the amounts. */
  drag?: true;
}

const length = (name: string, label: string, value: number, min?: number): OpSetting => ({ name, label, kind: "number", unit: "length", default: value, min });
const segments: OpSetting = { name: "segments", label: "Segments", kind: "integer", default: 1, min: 1, max: 100 };

/** Max's operations, rollout by rollout, in its order. Settings and their defaults are Max's caddies'. */
export const POLY_OPS: PolyOp[] = [
  { op: "remove", label: "Remove", levels: ["vertex", "edge"], hint: "Takes the parts away and joins what was around them (Backspace); with Ctrl, Clean Remove also takes the vertices the edges leave (Ctrl+Backspace)" },
  { op: "break", label: "Break", levels: ["vertex"], hint: "Gives each polygon at the vertex its own copy of it" },
  { op: "split", label: "Split", levels: ["edge"], hint: "Cuts the mesh open along the edges" },
  { op: "insertVertex", label: "Insert Vertex", levels: ["edge", "border", "polygon", "element"], mode: "insertVertex", hint: "Click on an edge or a polygon to add a vertex there" },
  {
    op: "extrude",
    label: "Extrude",
    levels: ["vertex", "edge", "border", "polygon"],
    drag: true,
    hint: "Drag up or down on a part (at Vertex, Edge and Border, sideways for the width); right click or Esc to stop",
    settings: [
      { name: "type", label: "Extrusion Type", kind: "choice", levels: ["polygon"], default: "group", choices: [{ id: "group", label: "Group" }, { id: "local", label: "Local Normal" }, { id: "polygon", label: "By Polygon" }] },
      length("height", "Height", 10),
      { ...length("width", "Width", 3, 0), levels: ["vertex", "edge", "border"] },
    ],
  },
  { op: "weld", label: "Weld", levels: ["vertex", "edge"], settings: [length("threshold", "Weld Threshold", 0.1, 0)] },
  { op: "chamfer", label: "Chamfer", levels: ["vertex", "edge", "border"], drag: true, hint: "Drag up on a part; right click or Esc to stop", settings: [{ name: "type", label: "Chamfer Type", kind: "choice", levels: ["edge", "border"], default: "quad", choices: [{ id: "quad", label: "Quad Chamfer" }, { id: "standard", label: "Standard Chamfer" }] }, length("amount", "Chamfer Amount", 1, 0), segments, { name: "depth", label: "Depth", kind: "number", levels: ["vertex"], default: 0.5, min: 0, max: 0.5, step: 0.01 }, { name: "open", label: "Open Chamfer", kind: "boolean", default: false, onlyWith: { name: "type", value: "standard" } }] },
  { op: "targetWeld", label: "Target Weld", levels: ["vertex", "edge"], mode: "targetWeld", hint: "Click a vertex, then the one to weld it to (Max's Ctrl+Shift+W closes the browser window, so no key)" },
  { op: "bridge", label: "Bridge", levels: ["edge", "border", "polygon"], hint: "Two polygons, the borders of the picked edges, or two open edges (picked in order; the strip starts on the second)", settings: [segments, { name: "threshold", label: "Smooth", kind: "number", unit: "degrees", default: 45, min: 0, max: 180 }] },
  { op: "connect", label: "Connect", levels: ["vertex", "edge", "border"], settings: [
      { ...segments, levels: ["edge", "border"] },
      { name: "pinch", label: "Pinch", kind: "integer", default: 0, min: -100, max: 100, levels: ["edge", "border"] },
      { name: "slide", label: "Slide", kind: "integer", default: 0, levels: ["edge", "border"] },
    ] },
  { op: "cap", label: "Cap", levels: ["border"] },
  { op: "autoSmooth", label: "Auto Smooth", levels: ["polygon", "element"], hint: "Smoothing groups by the angle between polygons", settings: [{ name: "threshold", label: "Threshold", kind: "number", unit: "degrees", default: 45 }] },
  { op: "outline", label: "Outline", levels: ["polygon"], drag: true, hint: "Drag up or down on a polygon; right click or Esc to stop", settings: [length("amount", "Outline Amount", 1)] },
  {
    op: "bevel",
    label: "Bevel",
    levels: ["polygon"],
    drag: true,
    hint: "Drag up or down on a polygon for the height, let go, move for the outline and click; right click or Esc to stop",
    settings: [
      { name: "type", label: "Bevel Type", kind: "choice", default: "group", choices: [{ id: "group", label: "Group" }, { id: "local", label: "Local Normal" }, { id: "polygon", label: "By Polygon" }] },
      length("height", "Height", 10),
      length("outline", "Outline", -1),
    ],
  },
  { op: "inset", label: "Inset", levels: ["polygon"], drag: true, hint: "Drag up on a polygon; right click or Esc to stop", settings: [{ name: "type", label: "Inset Type", kind: "choice", default: "group", choices: [{ id: "group", label: "Group" }, { id: "polygon", label: "By Polygon" }] }, length("amount", "Amount", 1, 0)] },
  { op: "flip", label: "Flip", levels: ["polygon", "element"] },
  { op: "hinge", label: "Hinge From Edge", levels: ["polygon"], settings: [{ name: "angle", label: "Angle", kind: "number", unit: "degrees", default: 30 }, segments, { name: "hinge", label: "Hinge", kind: "edge", default: -1 }] },
  { op: "delete", label: "Delete", levels: ["vertex", "edge", "border", "polygon", "element"], hint: "Delete" },
  { op: "attach", label: "Attach", levels: ["geometry"], mode: "attach", hint: "Click another object to join it to this one" },
  { op: "cut", label: "Cut", levels: ["geometry"], mode: "cut", hint: "Click points across the surface, cutting as you go; right-click stops" },
  { op: "slicePlane", label: "Slice Plane", levels: ["geometry"], mode: "slicePlane", hint: "A plane to place with Move and Rotate, then Slice" },
  { op: "swiftLoop", label: "Swift Loop", levels: ["geometry"], mode: "swiftLoop", hint: "Click an edge: a loop of edges goes in around it" },
  { op: "slice", label: "QuickSlice", levels: ["geometry"], mode: "quickSlice", hint: "Two clicks in a view slice along the line between them" },
  { op: "collapse", label: "Collapse", levels: ["geometry"] },
  { op: "detach", label: "Detach", levels: ["geometry"], hint: "Makes the picked polygons an object of their own", settings: [{ name: "asClone", label: "Detach As Clone", kind: "boolean", default: false }] },
  { op: "makePlanar", label: "Make Planar", levels: ["geometry"] },
  { op: "meshSmooth", label: "MSmooth", levels: ["geometry"], hint: "One iteration of MeshSmooth on the polygons using the picked parts" },
  { op: "tessellate", label: "Tessellate", levels: ["geometry"], settings: [{ name: "by", label: "Tessellate By", kind: "choice", default: "edge", choices: [{ id: "edge", label: "Edge" }, { id: "face", label: "Face" }] }] },
];

/** The settings each operation was last run with, as Max remembers them per session. */
export const lastSettings = reactive<Record<string, Record<string, unknown>>>(Object.fromEntries(POLY_OPS.filter((o) => o.settings).map((o) => [o.op, Object.fromEntries(o.settings!.map((s) => [s.name, s.default]))])));

/** The settings an operation shows at a level. */
export function settingsAt(op: PolyOp, level: PolyLevel | null, values: Record<string, unknown> = {}): OpSetting[] {
  const here = (op.settings ?? []).filter((s) => !s.levels || (level && s.levels.includes(level)));
  return here.filter(({ onlyWith }) => {
    const other = onlyWith && here.find((o) => o.name === onlyWith.name);
    return !other || (values[other.name] ?? other.default) === onlyWith.value;
  });
}

/** The operation whose caddy is open, its settings, and what the mesh was before the preview. */
export const caddy = ref<{ op: PolyOp; settings: Record<string, unknown> } | null>(null);
/** Where an operation starts: the mesh it works on, and where its result goes (the base, or an Edit Poly's steps). */
type Before = { object: string; modifier: string; steps: PolyEditStep[]; mesh: PolyMesh; level: PolyLevel; selection: number[]; objectLevel?: boolean };
type Result = { mesh: PolyMesh; level: PolyLevel; selection: number[]; step: PolyEditStep; detached?: PolyMesh };

/** What the last operation reported: why it couldn't run, or that it isn't checked against Max yet. */
export const lastNote = ref("");
/** The operation run last, for Repeat Last (;). */
let lastOp: { op: PolyOp; settings: Record<string, unknown> } | null = null;

/** Runs an operation in the engine; null (and a note) when it refuses. */
function compute(op: string, label: string, settings: Record<string, unknown>, from: Before): Result | null {
  const step: PolyEditStep = { op, level: from.level, selection: from.selection, ...settings };
  try {
    const result = editPoly(toBytes(from.mesh), JSON.stringify(step)) as ReturnType<typeof editPoly> & { detached?: Uint8Array };
    lastNote.value = result.checked ? "" : `${label} isn't checked against 3ds Max yet.`;
    return { mesh: fromBytes(result.mesh), level: result.level, selection: result.selection, step, detached: result.detached ? fromBytes(result.detached) : undefined };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // After an internal error the engine can't be trusted again (open-formats: drop the instance):
    // its operations go dark until the page is reloaded.
    // three-modifiers 0.9.1 names a panic in the error ("Edit Poly: internal error (…, chamfer.rs:755)").
    if (message.includes("open-formats panicked") || /internal error \(/.test(message)) {
      available.value = new Map();
      lastNote.value = "The geometry engine stopped after an internal error (details in the browser console). Save, then reload the page to keep editing.";
    } else lastNote.value = `${label}: ${message}`;
    return null;
  }
}

/** The result into the document (null: back to how `from` was), and what it leaves picked. */
function put(from: Before, result: Result | null) {
  if (from.modifier === "base") model.set(`object:${from.object}/base/mesh`, (result ?? from).mesh);
  else model.set(`modifier:${from.modifier}/params/ops`, result ? [...from.steps, result.step] : from.steps);
  // At object level nothing is picked afterwards: the level stays off, as in Max.
  if (!from.objectLevel) setPolyPicked((result ?? from).level, (result ?? from).selection);
}

/** Edit Geometry's operations that also work with no level on, on the whole object, as in Max. */
export const OBJECT_LEVEL_OPS = new Set(["attach", "cut", "slice", "meshSmooth", "tessellate", "makePlanar"]);

/** What is picked now, as an operation starts from it; at object level, every polygon (for Edit Geometry's operations only). */
function before(op?: string): Before | null {
  const c = polyContext();
  if (c) return { object: c.object, modifier: c.modifier, steps: structuredClone(c.steps), mesh: c.mesh, level: c.level, selection: [...pickedPoints.value] };
  const r = op && OBJECT_LEVEL_OPS.has(op) ? polyRowContext() : null;
  return r ? { object: r.object, modifier: r.modifier, steps: structuredClone(r.steps), mesh: r.mesh, level: "polygon", selection: r.mesh.polygons.map((_, k) => k), objectLevel: true } : null;
}

/** Where an operation about to run starts: an edit still live is kept first, so this starts from what it leaves. Null when it can't run. */
function starting(op: string): Before | null {
  const at = () => {
    const from = before(op);
    return from && canRun(op, from.level) ? from : null;
  };
  const from = at();
  if (!from || !liveEdit.value) return from;
  endLive(true);
  return at();
}

/** Runs an engine operation by name on what is picked, one undo step (or inside the one open); false when it couldn't. */
export function runOperation(op: string, label: string, settings: Record<string, unknown> = {}): boolean {
  const from = starting(op);
  if (!from) return false;
  const result = compute(op, label, settings, from);
  if (!result) return false;
  model.transact(label, () => {
    put(from, result);
    if (result.detached) detachedObject(result.detached);
  });
  return true;
}

/** Detach: the detached part becomes an Editable Poly of its own where the object stands, with the next free name (Max asks for one). */
function detachedObject(mesh: PolyMesh) {
  const c = polyContext();
  const node = c && model.doc.nodes[c.node];
  if (!node) return;
  const object = newId();
  model.set(`object:${object}`, { id: object, base: { kind: "poly", mesh }, modifiers: [] });
  const id = newId();
  const { group: _group, ...rest } = structuredClone(node);
  model.set(`node:${id}`, { ...rest, id, object, name: nextName(node.name) });
}

/** An operation's settings that apply at a level: only those are sent (Extrude's type is the polygons', its width the edges'). */
function sentAt(op: PolyOp, level: PolyLevel | null, all: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(settingsAt(op, level, all).map((s) => [s.name, all[s.name] ?? s.default]));
}

/**
 * The click modes (poly/modes.ts registers them, so the operations don't import the modes): a mode's
 * button starts its mode, and a new document ends it.
 */
export interface ModeHooks {
  start(mode: ClickModeKind | "attach"): void;
  drag(op: PolyOp): void;
  end(): void;
}
let modes: ModeHooks | null = null;
export const setModeHooks = (hooks: ModeHooks) => (modes = hooks);

/** Runs an operation's button on what is picked with its last settings; a mode's button starts (or ends) the mode instead. */
export function applyOp(op: PolyOp, event?: { ctrlKey: boolean; metaKey: boolean }): void {
  // Ctrl with Remove at Edge or Border is Max's Clean Remove.
  if (op.op === "remove" && (event?.ctrlKey || event?.metaKey)) return void runOperation("remove", "Clean Remove", { clean: true });
  if (op.mode) return modes?.start(op.mode);
  if (op.drag) return modes?.drag(op);
  // Hinge needs its edge: the caddy, where it is picked.
  if (op.op === "hinge" && ((lastSettings.hinge?.hinge as number | undefined) ?? -1) < 0) return openCaddy(op);
  const settings = sentAt(op, polyContext()?.level ?? null, lastSettings[op.op] ?? {});
  if (runOperation(op.op, op.label, settings)) lastOp = { op, settings: { ...(lastSettings[op.op] ?? {}) } };
}

/** An operation from where it starts, as a live edit (liveEdit.ts): the caddy's and the drag modes'. */
function liveOp(op: PolyOp, from: Before, ended: LiveEdit<Record<string, unknown>, Result>["ended"]): LiveEdit<Record<string, unknown>, Result> {
  return {
    label: op.label,
    object: from.object,
    run: (values) => compute(op.op, op.label, sentAt(op, from.level, values), from),
    // A setting the engine refuses shows the mesh as it was before it began.
    preview: (result) => (from.modifier === "base" ? { object: from.object, modifier: "base", mesh: (result ?? from).mesh } : { object: from.object, modifier: from.modifier, steps: result ? [...from.steps, result.step] : from.steps }),
    write: (result) => {
      put(from, result);
      if (result.detached) detachedObject(result.detached);
    },
    shown: (result) => {
      if (!from.objectLevel) setPolyPicked((result ?? from).level, (result ?? from).selection);
    },
    ended,
  };
}

/** What an operation was run with, for its next run and Repeat Last. */
function remember(op: PolyOp, settings: Record<string, unknown>) {
  // A picked edge (Hinge's) names an edge of this mesh only: it isn't kept for the next run.
  const used = Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, op.settings?.find((s) => s.name === name)?.kind === "edge" ? -1 : value]));
  lastSettings[op.op] = used;
  lastOp = { op, settings: { ...used } };
}

/** The paths of what an operation works on: the object's base and, for an Edit Poly, the modifiers up to its own. */
function worksOn(from: Before): string[] {
  const object = `object:${from.object}`;
  if (from.modifier === "base") return [`${object}/base`];
  const stack = model.doc.objects[from.object]?.modifiers ?? [];
  return [`${object}/base`, `${object}/modifiers`, ...stack.slice(0, stack.indexOf(from.modifier) + 1).map((m) => `modifier:${m}`)];
}
/** Whether a change is to one of those, or replaces what holds one; what someone else picks on the same mesh changes nothing of it. */
function touches(works: string[], from: Before, { path }: Change): boolean {
  const under = (inner: string, outer: string) => inner === outer || inner.startsWith(`${outer}/`);
  const picks = from.modifier === "base" ? `object:${from.object}/base/mesh/selection` : `modifier:${from.modifier}/params/selection`;
  return !under(path, picks) && works.some((w) => under(path, w) || under(w, path));
}

/**
 * Starts an operation live on `picks` for a drag (drags.ts), with the settings last used but for `amounts`. Answers the
 * settings, to change and give to updateLive; null when it can't run. `ended` hears whether it was kept.
 */
export function startOpLive(op: PolyOp, picks: number[], amounts: Record<string, number>, ended?: (kept: boolean) => void): Record<string, unknown> | null {
  const start = starting(op.op);
  if (!start) return null;
  const settings = { ...(lastSettings[op.op] ?? {}), ...amounts };
  const works = worksOn(start);
  let taken = false;
  const overtaken = (changes: readonly Change[]) => (taken = changes.some((c) => touches(works, start, c)));
  const edit = liveOp(op, { ...start, mesh: structuredClone(start.mesh), selection: picks }, (kept, result) => {
    ended?.(!!kept && !!result);
    if (kept && result) return remember(op, settings);
    if (kept === null) return;
    if (taken) lastNote.value = `${op.label} was taken back: someone else changed this object.`;
    setPolyPicked(start.level, start.selection, false);
  });
  return startLive({ ...edit, overtaken }, settings) ? settings : null;
}

/** Opens the caddy: the operation previews in the views as its settings change, until OK, Apply or Cancel (liveEdit.ts). */
export function openCaddy(op: PolyOp): void {
  const start = model.inProgress ? null : starting(op.op);
  if (!start) return;
  const from = { ...start, mesh: structuredClone(start.mesh) };
  const settings = { ...(lastSettings[op.op] ?? {}) };
  caddy.value = { op, settings };
  const edit = liveOp(op, from, (kept) => {
    caddy.value = null;
    if (kept === false && !from.objectLevel) setPolyPicked(from.level, from.selection);
    if (kept) remember(op, settings);
  });
  startLive(edit, settings);
}

/** Runs the caddy's operation again from the mesh as it was, with the caddy's settings (changed in place by the caddy). */
export function preview(): void {
  if (caddy.value) updateLive(caddy.value.settings);
}

/** OK keeps it; Apply keeps it and opens again on the result (Max's +); Cancel takes the preview back. */
export function closeCaddy(how: "ok" | "apply" | "cancel"): void {
  const k = caddy.value;
  if (!k) return;
  endLive(how !== "cancel");
  if (how === "apply") openCaddy(k.op);
}

/**
 * Shift with the Move tool on picked polygons (Extrude, as Max does it: the extrusion starts flat and
 * the drag lifts it) or border edges (copies of them, joined to the border). Runs inside the drag's
 * undo step; true when it ran, the new parts then picked.
 */
export function shiftDragStart(): boolean {
  const from = before();
  if (!from || !from.selection.length) return false;
  const op = from.level === "polygon" ? "extrude" : from.level === "border" || from.level === "edge" ? "clone" : null;
  if (!op || !canRun(op, from.level)) return false;
  const result = compute(op, op === "extrude" ? "Extrude" : "Clone", op === "extrude" ? { type: "group", height: 0 } : {}, from);
  if (!result) return false;
  put(from, result);
  return true;
}

let smartFrom: Before | null = null;
/** Smart Extrude's carve can take tens of milliseconds: the drag runs it at most once per its last duration, and the last height on release. */
let smartPending: number | null = null;
let smartNext = 0;
let smartTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Smart Extrude by dragging (Shift with Move on polygons, when the engine has it): runs again from
 * the polygons as they were at each step of the drag, with the drag's distance along their normal as
 * the height; pushed into the mesh it cuts and stitches, as Max 2021 on does. Inside the drag's undo step.
 */
export function smartExtrudeTo(height: number): void {
  smartFrom ??= before();
  if (!smartFrom?.selection.length) return;
  smartPending = height;
  const now = performance.now();
  if (now < smartNext) {
    smartTimer ??= setTimeout(() => {
      smartTimer = null;
      if (smartPending !== null && smartFrom && model.inProgress) smartExtrudeTo(smartPending);
    }, smartNext - now);
    return;
  }
  smartRun();
}
function smartRun() {
  if (!smartFrom || smartPending === null) return;
  const at = performance.now();
  put(smartFrom, compute("smartExtrude", "Smart Extrude", { height: smartPending }, smartFrom));
  smartPending = null;
  smartNext = performance.now() + Math.max(0, performance.now() - at - 8);
}
/** The drag is ending: the last height it reached is run, inside its undo step. */
export function smartExtrudeFinish(): void {
  if (smartTimer) clearTimeout(smartTimer);
  smartTimer = null;
  smartRun();
}
/** The drag ended: the next one starts from the mesh as it is then. */
export const smartExtrudeEnd = () => {
  smartFrom = null;
  smartPending = null;
  smartNext = 0;
};

/** Registers each operation as an action (`poly.<op>`), so keys and menus reach them. */
export function registerPolyOps(): void {
  setPolyDrag({ shiftDragStart, smartExtrudeTo, smartExtrudeFinish, smartExtrudeEnd });
  for (const op of POLY_OPS) actions.register(`poly.${op.op}`, () => applyOp(op));
  // Repeat Last sends what applies at the level in use now, from the settings the operation last ran with.
  actions.register("poly.removeClean", () => runOperation("remove", "Clean Remove", { clean: true }));
  actions.register("poly.repeatLast", () => {
    if (lastOp) runOperation(lastOp.op.op, lastOp.op.label, sentAt(lastOp.op, polyContext()?.level ?? null, lastOp.settings));
  });
  // A new document (opened, or a shared room's resync) ends any mode of clicks or object picking.
  model.onChange((_changes, cause) => {
    if (cause !== "load") return;
    modes?.end();
    cancelPicking();
    smartExtrudeEnd();
  });
}
