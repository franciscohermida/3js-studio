// The Modify panel's stack: an object's modifiers in the scene document, whether it was made here or came from an
// opened file. Edits go through the model and can be undone. Rows are as Max lists them, top first, the base object
// last; what a file's stack holds that the engine can't run stands just above the base, unedited.
import { MAX_TO_THREE, objectSpace } from "@3js-studio/cook";
import { fromBytes } from "@3js-studio/poly";
import * as THREE from "three";
import { initialValues, inSceneUnits, metresPerUnit, type ModifierRecord, type SceneObject, newId, objectSpec, peek, type PrimitiveParameter, type PrimitiveSpec, type SceneDocument, type Value } from "@3js-studio/scene";
import { sweepSectionSize } from "@3js-studio/script";
import { type Modifier, modifierParameters, polyEdges } from "@open-formats/three-modifiers";
import { computed, shallowRef } from "vue";

import { type ModifierChoice, modifierChoices, SHAPE_MODIFIERS } from "./modifierChoices.ts";
import type { OperandNote, PassedSelection } from "./cookMessage.ts";
import { docVersion, model, sceneView, selectedRow, showEndResult } from "./studio.ts";
import { builderTypes, generatorType, placedScenes, placedVersion } from "./generatorTypes.ts";

export { modifierChoices } from "./modifierChoices.ts";
export { selectedRow, showEndResult } from "./studio.ts";

export interface StackRow {
  key: string;
  label: string;
  /** The base object, under every modifier. */
  base: boolean;
  /** Where the modifier sits on the ModifierStack (0 at the bottom), when it can be edited. */
  live: number | null;
  /** Already folded into the base (an Edit Poly, or anything under one). */
  inBase: boolean;
  /** Why it is not drawn as Max draws it, if so. */
  note: string | null;
}

/** Read by the panel so it follows every stack edit. */
export const stackVersion = computed(() => docVersion.value + selectedRow.value.size);

const objectOf = (id: string) => {
  const object = model.doc.nodes[id]?.object;
  return object ? model.doc.objects[object] : undefined;
};
const labelOf = (type: string) => modifierParameters[type as Modifier["type"]]?.label ?? type;
const rowOf = (id: string) => selectedRow.value.get(id) ?? 0;

/** The stack's rows, or null for a node with nothing to modify. */
export function rowsOf(id: string): StackRow[] | null {
  const object = objectOf(id);
  if (!object) return null;
  const count = object.modifiers.length;
  const rows: StackRow[] = [...object.modifiers].reverse().map((m, k) => ({
    key: m,
    label: model.doc.modifiers[m]?.name || labelOf(model.doc.modifiers[m]?.type ?? m),
    base: false,
    live: count - 1 - k,
    inBase: false,
    note: null,
  }));
  object.imported?.rows.forEach((r, k) => rows.push({ key: `file${k}`, label: r.label, base: false, live: null, inBase: r.inBase, note: r.note }));
  const base = object.base;
  rows.push({
    key: "base",
    label: object.imported?.label ?? (base.kind === "primitive" || base.kind === "light" || base.kind === "camera" || base.kind === "shape" || base.kind === "helper" ? (objectSpec(base.type)?.label ?? base.type) + (base.kind === "light" ? " Light" : base.kind === "camera" ? " Camera" : "") : base.kind === "generator" ? (generatorType(base.type)?.pkg.name ?? (builderTypes.value.has(base.type) ? `${base.type} (builder)` : `${base.type} (not loaded)`)) : base.kind === "output" ? `Output: ${base.key}` : base.kind === "scene" ? "Scene" : base.kind === "reference" ? "Reference" : base.kind === "graph" ? "Geometry Graph" : base.kind === "poly" ? "Editable Poly" : base.kind === "spline" ? (base.label ?? "Editable Spline") : "Editable Mesh"),
    base: true,
    live: null,
    inBase: false,
    note: null,
  });
  return rows;
}

const recordAt = (id: string, row: StackRow) => {
  const object = objectOf(id);
  const m = row.live === null ? undefined : object?.modifiers[row.live];
  return m ? model.doc.modifiers[m] : undefined;
};

export function enabledOf(id: string, row: StackRow): boolean {
  return recordAt(id, row)?.enabled ?? false;
}

export function settingsOf(id: string, row: StackRow): Modifier | null {
  const record = recordAt(id, row);
  return record ? ({ type: record.type, ...record.params } as Modifier) : null;
}

export function errorOf(id: string, row: StackRow): string | null {
  const object = objectOf(id);
  // A file's object runs its stack when it's edited, not to be looked at.
  if (!object || (object.base.kind === "import" && !sceneView.isEvaluated(object.id)) || row.live === null) return null;
  // Read without building the stack of an object cooked off the page: the engine's word came with its geometry.
  return sceneView.modifierError(object.id, row.live);
}

/** What the engine notes about a modifier that works ("approximate: …"): said, not shown as an error. */
export function noteOf(id: string, row: StackRow): string | null {
  const object = objectOf(id);
  if (!object || (object.base.kind === "import" && !sceneView.isEvaluated(object.id)) || row.live === null) return null;
  if (sceneView.modifierError(object.id, row.live)) return null;
  return sceneView.modifierNote(object.id, row.live);
}

/**
 * A Boolean row's operands the engine applied that did nothing useful (a cut that misses the part, an added piece apart
 * from it, an intersection that leaves nothing), each by its id: notes beside the operand, not errors.
 */
export function operandNotesOf(id: string, row: StackRow): OperandNote[] {
  const object = objectOf(id);
  if (!object || (object.base.kind === "import" && !sceneView.isEvaluated(object.id)) || row.live === null) return [];
  return sceneView.operandNotes(object.id, row.live);
}

/** A sub-object selection on its way up the stack: its level, how many parts are picked, and how many more vertices soft selection reaches. */
export type { PassedSelection } from "./cookMessage.ts";

/**
 * The sub-object selection leaving a row, as the engine evaluated it: the one an Editable Poly, Edit
 * Poly or Poly Select makes, carried on through the modifiers above it until one that changes the
 * polygons drops it. Null at object level. Max marks each such row with the level's icon. Read without building the stack of
 * an object cooked off the page.
 */
export function selectionAt(id: string, row: StackRow): PassedSelection | null {
  const object = objectOf(id);
  const index = row.base ? -1 : row.live;
  if (!object || (object.base.kind === "import" && !sceneView.isEvaluated(object.id)) || index === null) return null;
  return sceneView.selectionLeaving(object.id, index);
}

export function setEnabled(id: string, row: StackRow, enabled: boolean): void {
  const record = recordAt(id, row);
  if (record) model.set(`modifier:${record.id}/enabled`, enabled, { label: `${labelOf(record.type)} ${enabled ? "On" : "Off"}` });
}

export function update(id: string, row: StackRow, modifier: Modifier): void {
  const record = recordAt(id, row);
  if (!record) return;
  const { type: _type, ...params } = modifier;
  // A spinner drag is one undo step.
  model.set(`modifier:${record.id}/params`, params, { label: `Modify ${labelOf(record.type)}`, merge: `modifier:${record.id}` });
}

/** Adds a modifier just above the selected row, as Max's Modifier List does, and selects it. */
export function addModifier(id: string, choice: ModifierChoice): void {
  const object = objectOf(id);
  const rows = rowsOf(id);
  if (!object || !rows) return;
  // Lights and cameras take no modifiers.
  if (object.base.kind === "light" || object.base.kind === "camera" || object.base.kind === "helper") return;
  const at = Math.min(rowOf(id), rows.length - 1);
  const row = rows[at]!;
  const live = row.base || row.live === null ? 0 : row.live + 1;
  const { type, ...params } = choice.make();
  // Its default lengths in the scene's unit (Max's are inches); a Sweep's section's own too.
  inSceneUnits(model.doc, modifierParameters[type].parameters, params);
  if (type === "sweep") (params as Record<string, unknown>).sectionSize = sweepSectionSize(String((params as Record<string, unknown>).section ?? "angle"), model.doc);
  // Max fixes a modifier's frame and box when it is added: centred on the sub-object selection
  // coming up to it, or the object's box. Modifiers that take one keep it as their `context`, so a
  // later change of selection moves nothing.
  if (modifierParameters[type].parameters.some((p) => (p.kind as string) === "context")) {
    try {
      const context = sceneView.stackOf(object.id)?.modContext(live);
      if (context) (params as Record<string, unknown>).context = context;
    } catch {
      // No context to take (the stack not evaluated yet): the modifier fits itself as before.
    }
  }
  // An Unwrap UVW starts as what comes up to it, so adding one changes nothing until it is edited.
  if ((type as string) === "unwrap") {
    try {
      const below = fromBytes(sceneView.stackOf(object.id)!.toBytes(live - 1));
      if (below.uv) Object.assign(params, { coords: Array.from({ length: below.uv.coords.length / 2 }, (_, k) => [below.uv!.coords[2 * k]!, below.uv!.coords[2 * k + 1]!]), faces: below.uv.faces });
    } catch {
      // Nothing to start from: Flatten makes the layout.
    }
  }
  const mid = newId();
  model.transact(`Add ${choice.label}`, () => {
    model.set(`modifier:${mid}`, { id: mid, type, params: params as Record<string, Value>, enabled: true });
    model.set(`object:${object.id}/modifiers`, [...object.modifiers.slice(0, live), mid, ...object.modifiers.slice(live)]);
  });
  selectRow(id, at);
}

/** What the Modifier List offers at the selected row: the shape modifiers only where it is still a shape, as Max lists them. */
export function choicesFor(id: string): ModifierChoice[] {
  const object = objectOf(id);
  const row = rowsOf(id)?.[rowOf(id)];
  let shape = false;
  if (object && object.base.kind !== "import") {
    // The end result and the base are known without the stack (an object cooked off the page has none until it is needed):
    // a row in between asks the stack.
    const count = object.modifiers.filter((m) => model.doc.modifiers[m]).length;
    const upTo = !row || row.base ? -1 : (row.live ?? -1);
    if (upTo === count - 1 && count > 0) shape = sceneView.endsInShape(object.id);
    else if (upTo === -1 && (object.base.kind === "spline" || object.base.kind === "shape")) shape = true;
    else
      try {
        shape = !!sceneView.stackOf(object.id)?.shape({ upTo });
      } catch {
        // Not evaluated yet: the plain list.
      }
  }
  return modifierChoices.filter((c) => shape || !SHAPE_MODIFIERS.has(c.key));
}

/** Takes the selected modifier off the stack. */
export function removeModifier(id: string): void {
  const object = objectOf(id);
  const rows = rowsOf(id);
  const at = rowOf(id);
  const record = rows?.[at] && recordAt(id, rows[at]);
  if (!object || !rows || !record) return;
  model.transact(`Delete ${labelOf(record.type)}`, () => {
    model.set(`object:${object.id}/modifiers`, object.modifiers.filter((m) => m !== record.id));
    if (object.contexts?.[record.id]) {
      const { [record.id]: _gone, ...rest } = object.contexts;
      model.set(`object:${object.id}/contexts`, Object.keys(rest).length ? rest : undefined);
    }
    if (!Object.values(model.doc.objects).some((o) => o.modifiers.includes(record.id))) model.set(`modifier:${record.id}`, undefined);
  });
  selectRow(id, Math.min(at, rows.length - 2));
}

/**
 * Moves a modifier to another place in the stack, as dragging it in Max's stack does: `from` and
 * `to` are rows, top first (`to` is where it ends up). Only a scene object's modifiers move; the base
 * stays at the bottom. The moved row stays selected.
 */
export function moveModifier(id: string, from: number, to: number): void {
  const object = objectOf(id);
  const rows = rowsOf(id);
  if (!object || !rows || from === to) return;
  const count = object.modifiers.length;
  if (from < 0 || from >= count || to < 0 || to >= count) return;
  // Rows are top first; the stack keeps the bottom first.
  const order = [...object.modifiers].reverse();
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved!);
  model.set(`object:${object.id}/modifiers`, order.reverse(), { label: `Move ${labelOf(model.doc.modifiers[moved!]?.type ?? "")}` });
  selectRow(id, to);
}

export function selectRow(id: string, row: number): void {
  const next = new Map(selectedRow.value);
  next.set(id, row);
  selectedRow.value = next;
  const object = objectOf(id);
  if (object && !showEndResult.value) sceneView.refresh(object.id);
}

export function setShowEndResult(on: boolean): void {
  showEndResult.value = on;
  // A file's object that hasn't run shows its whole stack as the loader built it.
  for (const object of Object.keys(model.doc.objects)) if (model.doc.objects[object]!.base.kind !== "import" || sceneView.isEvaluated(object)) sceneView.refresh(object);
}

/** A primitive base's settings, for the panel when the base row is selected. */
export function baseOf(id: string): { spec: PrimitiveSpec; params: Record<string, Value> } | null {
  const base = objectOf(id)?.base;
  // A placed scene: the settings it exposes, as Max's Container shows a container's.
  if (base?.kind === "scene") return placedSettings(base.file, base.values);
  // A host's generator: its package's settings, the seed among them.
  if (base?.kind === "generator") {
    const spec = generatorType(base.type)?.spec;
    return spec ? { spec, params: { ...base.params, seed: base.seed } } : null;
  }
  if (base?.kind !== "primitive" && base?.kind !== "light" && base?.kind !== "camera" && base?.kind !== "shape" && base?.kind !== "helper") return null;
  const spec = objectSpec(base.type);
  if (!spec) return null;
  return { spec, params: base.params };
}

export function updateBase(id: string, name: string, value: Value): void {
  const object = objectOf(id);
  if (object?.base.kind === "scene") {
    const inner = placedScenes.docOf(object.base.file);
    const length = inner && placedSettings(object.base.file, object.base.values)?.spec.parameters.find((p) => p.name === name)?.unit === "length";
    const v = length && typeof value === "number" ? value / placedScale(inner) : value;
    model.set(`object:${object.id}/base/values`, { ...(object.base.values ?? {}), [name]: v }, { label: `Modify ${model.doc.nodes[id]?.name ?? "Scene"}`, merge: `object:${object.id}/${name}` });
    return;
  }
  const spec = object && baseOf(id)?.spec;
  if (!object || !spec) return;
  const path = object.base.kind === "generator" && name === "seed" ? `object:${object.id}/base/seed` : `object:${object.id}/base/params/${name}`;
  model.set(path, value, { label: `Modify ${spec.label}`, merge: `object:${object.id}/${name}` });
}

/** A placed scene's lengths in this scene's unit: what one of its units is in this one's. */
export const placedScale = (inner: SceneDocument) => metresPerUnit(inner) / metresPerUnit(model.doc);

/**
 * A placed scene's exposed settings as the panel draws a base's: each key once, labelled as the scene says, ranged as
 * the setting it writes (a primitive's, a generator's, a modifier's; a seed a whole number), at the value this
 * placement gives or else the scene's own. Lengths in this scene's unit. The inputs it publishes come first, each as
 * its own record says it is, with its sentence as the hint.
 */
export function placedSettings(file: string, values: Record<string, Value> | undefined): { spec: PrimitiveSpec; params: Record<string, Value> } | null {
  void placedVersion.value;
  const inner = placedScenes.docOf(file);
  if (!inner?.asset) return null;
  const k = placedScale(inner);
  const parameters: PrimitiveParameter[] = [];
  const params: Record<string, Value> = {};
  const published = inner.asset.interface;
  const start = published ? initialValues(published) : {};
  for (const i of published?.inputs ?? []) {
    if (i.type === "trigger") continue;
    parameters.push({ name: i.key, label: i.label ?? i.key, kind: i.step && Number.isInteger(i.step) ? "integer" : i.type, default: start[i.key]!, ...(i.min !== undefined && { min: i.min }), ...(i.max !== undefined && { max: i.max }), ...(i.options && { choices: i.options }), ...(i.doc && { hint: i.doc }) });
    params[i.key] = values?.[i.key] ?? start[i.key]!;
  }
  for (const e of inner.asset.exposed) {
    if (parameters.some((p) => p.name === e.key)) continue;
    let own: unknown;
    try {
      own = peek(inner, e.path as never);
    } catch {
      continue;
    }
    const like = settingAt(inner, e.path);
    const kind = like?.kind ?? (typeof own === "boolean" ? "boolean" : typeof own === "string" ? "choice" : Number.isInteger(own) ? "integer" : "number");
    const p = { ...(like ?? {}), name: e.key, label: e.label ?? like?.label ?? e.key, kind, default: own as never } as PrimitiveParameter;
    parameters.push(p);
    const v = (values?.[e.key] ?? own) as Value;
    params[e.key] = p.unit === "length" && typeof v === "number" ? v * k : v;
  }
  return parameters.length ? { spec: { type: "scene", label: file.replace(/\.scene\.json$/, ""), steps: [], parameters }, params } : null;
}

/** The setting a path in a document writes, as its spec has it, for its range, unit and choices. */
function settingAt(doc: SceneDocument, path: string): PrimitiveParameter | undefined {
  const base = /^object:([^/]+)\/base\/params\/([^/]+)$/.exec(path);
  if (base) {
    const b = doc.objects[base[1]!]?.base;
    const spec = b?.kind === "generator" ? generatorType(b.type)?.spec : b && "type" in b ? objectSpec(b.type) : undefined;
    return spec?.parameters.find((p) => p.name === base[2]);
  }
  if (/^object:[^/]+\/base\/seed$/.test(path)) return { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 };
  // A procedural graph's own setting: its label, range and step, as its graph gives them.
  const graph = /^object:([^/]+)\/base\/graph\/settings\/([^/]+)\/value$/.exec(path);
  if (graph) {
    const b = doc.objects[graph[1]!]?.base;
    const s = b?.kind === "graph" ? b.graph.settings?.[graph[2]!] : undefined;
    if (!s) return undefined;
    const whole = s.step !== undefined && Number.isInteger(s.step) && Number.isInteger(s.value);
    return { name: graph[2]!, label: s.label ?? graph[2]!, kind: whole ? "integer" : "number", default: s.value, ...(s.min !== undefined ? { min: s.min } : {}), ...(s.max !== undefined ? { max: s.max } : {}), ...(s.step !== undefined ? { step: s.step } : {}) } as PrimitiveParameter;
  }
  const mod = /^modifier:([^/]+)\/params\/([^/]+)$/.exec(path);
  const type = mod && doc.modifiers[mod[1]!]?.type;
  const found = type ? (modifierParameters as Record<string, { parameters: readonly { name: string }[] } | undefined>)[type]?.parameters.find((p) => p.name === mod![2]) : undefined;
  return found as PrimitiveParameter | undefined;
}

// ── Several objects selected ──────────────────────────────────────────────────────────────────────────────────────────
// As Max's Modify panel with several objects selected: the Modifier List adds one modifier to all of them, an instance
// each holds (one record, so a change to its settings changes them all), and the stack shows the modifiers every one
// of them holds. Their base objects aren't shown, being different.

/** The objects behind these nodes that take modifiers (not lights, cameras or helpers), each once. */
function modifiableObjects(ids: string[]) {
  const seen = new Set<string>();
  return ids.flatMap((id) => {
    const object = objectOf(id);
    if (!object || seen.has(object.id) || object.base.kind === "light" || object.base.kind === "camera" || object.base.kind === "helper") return [];
    seen.add(object.id);
    return [object];
  });
}

/** The modifiers every one of these nodes' objects holds, top first. */
export function sharedModifiers(ids: string[]): { id: string; type: string; label: string; enabled: boolean }[] {
  void docVersion.value;
  const objects = modifiableObjects(ids);
  if (!objects.length) return [];
  return [...objects[0]!.modifiers]
    .reverse()
    .filter((m) => objects.every((o) => o.modifiers.includes(m)))
    .flatMap((m) => {
      const record = model.doc.modifiers[m];
      return record ? [{ id: m, type: record.type, label: labelOf(record.type), enabled: record.enabled !== false }] : [];
    });
}

/** Adds one modifier on top of each of these nodes' stacks, an instance they share: one undo step. */
export function addSharedModifier(ids: string[], choice: ModifierChoice): string | null {
  const objects = modifiableObjects(ids);
  if (!objects.length) return null;
  const { type, ...params } = choice.make();
  inSceneUnits(model.doc, modifierParameters[type].parameters, params);
  const mid = newId();
  // One gizmo over them all, as Max fits an instanced modifier to the whole selection: each object keeps its own
  // context, its space into the one frame round their joint box.
  const contexts = modifierParameters[type].parameters.some((p) => (p.kind as string) === "context") ? sharedContexts(ids, objects) : null;
  model.transact(`Add ${choice.label}`, () => {
    model.set(`modifier:${mid}`, { id: mid, type, params: params as Record<string, Value>, enabled: true });
    for (const o of objects) {
      model.set(`object:${o.id}/modifiers`, [...o.modifiers, mid]);
      const own = contexts?.get(o.id);
      if (own) model.set(`object:${o.id}/contexts`, { ...(o.contexts ?? {}), [mid]: own as never });
    }
  });
  return mid;
}

/**
 * Each object's context for a modifier going on all of them: the joint box of what each stack gives now (each one's own
 * context box, taken into the world, Max's axes), and from each object's space into a frame at that box's centre,
 * turned as the world. Null when a stack isn't there to measure.
 */
function sharedContexts(ids: string[], objects: SceneObject[]): Map<string, { frame: unknown; box: unknown }> | null {
  const doc = model.doc;
  const toMaxWorld = MAX_TO_THREE.clone().invert();
  const world = new Map<string, THREE.Matrix4>();
  const joint = new THREE.Box3();
  for (const o of objects) {
    const node = ids.find((id) => doc.nodes[id]?.object === o.id);
    const stack = sceneView.stackOf(o.id);
    if (!node || !stack) return null;
    const w = toMaxWorld.clone().multiply(objectSpace(doc, node));
    world.set(o.id, w);
    let own: { frame: [number, number, number][]; box: [[number, number, number], [number, number, number]] | null };
    try {
      own = stack.modContext(o.modifiers.length) as never;
    } catch {
      return null;
    }
    if (!own.box) return null;
    // The box's corners, from its frame back to the object's space, then into the world.
    const back = new THREE.Matrix4().makeBasis(new THREE.Vector3(...own.frame[0]!), new THREE.Vector3(...own.frame[1]!), new THREE.Vector3(...own.frame[2]!)).setPosition(...own.frame[3]!).invert();
    const [lo, hi] = own.box;
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) joint.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(back).applyMatrix4(w));
  }
  if (joint.isEmpty()) return null;
  const centre = joint.getCenter(new THREE.Vector3());
  const box = [joint.min.clone().sub(centre).toArray(), joint.max.clone().sub(centre).toArray()];
  const out = new Map<string, { frame: unknown; box: unknown }>();
  for (const o of objects) {
    const m = new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z).multiply(world.get(o.id)!);
    const e = m.elements;
    out.set(o.id, { frame: [[e[0], e[1], e[2]], [e[4], e[5], e[6]], [e[8], e[9], e[10]], [e[12], e[13], e[14]]], box });
  }
  return out;
}

/** Takes a shared modifier off each of these nodes' stacks (and out of the scene when nothing else holds it). */
export function removeSharedModifier(ids: string[], mid: string): void {
  const record = model.doc.modifiers[mid];
  if (!record) return;
  model.transact(`Delete ${labelOf(record.type)}`, () => {
    for (const o of modifiableObjects(ids)) {
      model.set(`object:${o.id}/modifiers`, o.modifiers.filter((m) => m !== mid));
      if (o.contexts?.[mid]) {
        const { [mid]: _gone, ...rest } = o.contexts;
        model.set(`object:${o.id}/contexts`, Object.keys(rest).length ? rest : undefined);
      }
    }
    if (!Object.values(model.doc.objects).some((o) => o.modifiers.includes(mid))) model.set(`modifier:${mid}`, undefined);
  });
}

/** Sets one setting of a shared modifier, for all that hold it. */
export function setSharedSetting(mid: string, name: string, value: unknown): void {
  const record = model.doc.modifiers[mid];
  if (record) model.set(`modifier:${mid}/params/${name}`, value as Value, { label: `Modify ${labelOf(record.type)}`, merge: `modifier:${mid}/${name}` });
}

/** Turns a shared modifier on or off, for all that hold it. */
export function setSharedEnabled(mid: string, enabled: boolean): void {
  const record = model.doc.modifiers[mid];
  if (record) model.set(`modifier:${mid}/enabled`, enabled, { label: `${labelOf(record.type)} ${enabled ? "On" : "Off"}` });
}

// ── The stack's right-click menu (Max's): rename, cut, copy, paste, paste instanced, make unique, collapse ─────────────

/** How many objects hold this modifier: more than one, it is instanced (shown in italics, as Max does). */
export function holdersOf(mid: string): number {
  void docVersion.value;
  return Object.values(model.doc.objects).filter((o) => o.modifiers.includes(mid)).length;
}

/** The modifier record a row shows, if it is one. */
export const modifierAt = (id: string, row: StackRow) => recordAt(id, row);

/** What Copy or Cut took: the record as it was, kept apart from the document (Paste Instanced brings back this id). */
export const modifierClipboard = shallowRef<ModifierRecord | null>(null);

export function copyModifier(id: string, row: StackRow): void {
  const record = recordAt(id, row);
  if (record) modifierClipboard.value = structuredClone(record);
}

export function cutModifier(id: string, row: StackRow): void {
  copyModifier(id, row);
  removeModifier(id);
}

/**
 * Pastes above the selected row: a copy (a new modifier with the same settings), or, instanced, the same modifier, so
 * a change to it changes every object that holds it. A cut one that left the scene comes back as it was.
 */
export function pasteModifier(id: string, instanced: boolean): void {
  const held = modifierClipboard.value;
  const object = objectOf(id);
  const rows = rowsOf(id);
  if (!held || !object || !rows) return;
  if (object.base.kind === "light" || object.base.kind === "camera" || object.base.kind === "helper") return;
  const at = Math.min(rowOf(id), rows.length - 1);
  const row = rows[at]!;
  const live = row.base || row.live === null ? 0 : row.live + 1;
  const mid = instanced ? held.id : newId();
  if (instanced && object.modifiers.includes(mid)) return;
  model.transact(instanced ? `Paste Instanced ${labelOf(held.type)}` : `Paste ${labelOf(held.type)}`, () => {
    if (!model.doc.modifiers[mid]) model.set(`modifier:${mid}`, { ...structuredClone(held), id: mid });
    model.set(`object:${object.id}/modifiers`, [...object.modifiers.slice(0, live), mid, ...object.modifiers.slice(live)]);
  });
  selectRow(id, at);
}

/** An instanced modifier made this object's own: a copy in its place, the others keeping the one they share. */
export function makeUnique(id: string, row: StackRow): void {
  const record = recordAt(id, row);
  const object = objectOf(id);
  if (!record || !object || holdersOf(record.id) < 2) return;
  const mid = newId();
  model.transact(`Make Unique ${labelOf(record.type)}`, () => {
    // Its own context, where it had one, becomes the copy's; the copy keeps the shared gizmo where it stood.
    const own = object.contexts?.[record.id];
    model.set(`modifier:${mid}`, { ...structuredClone(record), id: mid, ...(own ? { params: { ...structuredClone(record.params), context: own } } : {}) });
    model.set(`object:${object.id}/modifiers`, object.modifiers.map((m) => (m === record.id ? mid : m)));
    if (own) {
      const { [record.id]: _gone, ...rest } = object.contexts!;
      model.set(`object:${object.id}/contexts`, Object.keys(rest).length ? rest : undefined);
    }
  });
}

/** Renames a modifier in the stack (every object holding it shows the name); an empty name gives back its kind's. */
export function renameModifier(id: string, row: StackRow, name: string): void {
  const record = recordAt(id, row);
  if (!record) return;
  const next = name.trim() || undefined;
  if (next === record.name) return;
  model.set(`modifier:${record.id}/name`, next, { label: "Rename Modifier" });
}

/**
 * Collapses the stack up to a row into the base, as Max's Collapse To: what it gives there becomes an Editable Poly (or
 * an Editable Spline, where it is still a shape) and the modifiers above stay. Collapse All, at the top row. Modifiers no
 * other object holds go.
 */
export function collapseTo(id: string, row: StackRow): void {
  const object = objectOf(id);
  const stack = object ? sceneView.stackOf(object.id) : null;
  if (!object || !stack || row.base || row.live === null) return;
  const upTo = row.live;
  let base: unknown;
  const shape = (() => {
    try {
      return stack.shape({ upTo });
    } catch {
      return null;
    }
  })();
  if (shape) base = { kind: "spline", shape, label: "Editable Spline" };
  else {
    const bytes = stack.toBytes(upTo);
    base = { kind: "poly", mesh: { ...fromBytes(bytes), edges: polyEdges(bytes).flat() } };
  }
  const gone = object.modifiers.slice(0, upTo + 1);
  model.transact(row.live === object.modifiers.length - 1 ? "Collapse All" : `Collapse To ${row.label}`, () => {
    model.set(`object:${object.id}/base`, base as never);
    model.set(`object:${object.id}/imported`, undefined);
    model.set(`object:${object.id}/modifiers`, object.modifiers.slice(upTo + 1));
    for (const m of gone) if (!Object.values(model.doc.objects).some((o) => o.modifiers.includes(m))) model.set(`modifier:${m}`, undefined);
  });
  selectRow(id, 0);
}
