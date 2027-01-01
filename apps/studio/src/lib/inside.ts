// Working on the objects a placed scene exposes, from the scene that places it. A placement is opened as a group is: then
// its exposed objects are picked and moved with the gizmo, snaps and typed values as any object, and what isn't exposed
// can't be. One is selected by an id of its own, the placement's node and then its key inside ("<desk>|<lamp>"): no node of
// the document, so what works on nodes alone leaves it be. What is done to it is kept on the placement (scene's
// exposed.ts), each an edit to undo as any; the placed file never changes.
import {
  type ChangeChannel, changeInsideWrite, changesHere, changeWrite, channelPath, type Difference, differences, exposedAs, exposedObjects, heldByInput as saidByInput, hiddenWith, type Id, INSIDE, metresPerUnit, type ObjectChange, placedIn, type Path, POSE, poseKey, reach, reachable, type Reached, revertWrites,
  type SceneDocument, subtree, type Transform, type Value,
} from "@3js-studio/scene";
import { drawnFromParts, objectSpace } from "@3js-studio/cook";
import type { AssetCopy } from "@3js-studio/runtime";
import * as THREE from "three";
import { ref, shallowRef } from "vue";

import { insideDrawn, placementDrawing } from "./generators.ts";
import { placedScenes } from "./generatorTypes.ts";
import { disposeVisual, lightVisual } from "./lightView.ts";
import { intoObject } from "./livePlacement.ts";
import { attachGizmo, model, refreshSelection, selected, selection, viewports, world } from "./studio.ts";
import { transformTick } from "./transform.ts";

/** Whether an id is an object's inside a placement, not a node's. */
export const isInside = (id: string): boolean => id.includes(INSIDE);
/** The placement an id is in, and its key there; the id itself, and "", for a node's. */
export function splitInside(id: string): [placement: Id, key: string] {
  const at = id.indexOf(INSIDE);
  return at < 0 ? [id, ""] : [id.slice(0, at), id.slice(at + INSIDE.length)];
}

/** Says something in the status bar. files.ts imports studio.ts, which imports this: taken once both have loaded. */
export const sayInside = (text: string): void => void import("./files.ts").then(({ fileNotice }) => (fileNotice.value = plainly(text)));
/** What the scene package says of an object inside, in the panels' words: it speaks of inputs and of exposing, as its code does. */
export function plainly<T extends string | null | undefined>(said: T): T {
  return said?.replace(/, an input of /g, ", a control of ")
    .replace(/\ban input sets it\b/g, "a control sets it")
    .replace(/\bthe input (?=\S)/g, "the control ")
    .replace(/it has no input (\S+) any more/g, "it has no control $1 any more")
    .replace(/the scene doesn't expose it any more/g, "its scene doesn't offer it any more")
    .replace(/the scene doesn't have it any more/g, "its scene doesn't have it any more")
    .replace(/it isn't there any more, or isn't exposed: its place is kept, for if it comes back/g, "its scene doesn't have it any more, or doesn't offer it: what was changed is kept, for if it comes back")
    .replace(/ isn't exposed: /g, " isn't offered by its scene: ")
    .replace(/, or doesn't expose it\./g, ", or doesn't offer it.") as T;
}

/** The placements opened, theirs inside another by their own ids. How this tab works on the scene, not the scene: neither saved nor undone. */
export const opened = shallowRef<ReadonlySet<string>>(new Set());

/** What a node of the open scene places, when it is a scene: its object's id too, which keeps the changes. */
function placementOf(id: Id) {
  const node = model.doc.nodes[id];
  const base = placedIn(model.doc, node);
  return base && { object: node!.object!, ...base };
}

/** An exposed object as the open scene has it. */
export interface Inside extends Reached {
  id: string;
  placement: Id;
  /** The placement's object, whose base keeps what is changed. */
  object: Id;
  change: ObjectChange | undefined;
}
export function insideOf(id: string): Inside | null {
  const [placement, key] = splitInside(id);
  const base = key ? placementOf(placement) : null;
  const doc = base && placedScenes.docOf(base.file);
  const at = doc && reach(doc, placedScenes.docOf, key);
  return at && { ...at, id, placement, object: base!.object, change: base!.changes?.[key] };
}

/** The scene an id places, a node's or one inside; null for neither, or one not read yet. */
function sceneAt(id: string): SceneDocument | null {
  const at = isInside(id) ? insideOf(id) : null;
  const base = at ? placedIn(at.doc, at.node) : placementOf(id);
  return (base && placedScenes.docOf(base.file)) || null;
}
/** Whether an id is of a placed scene, a node's or one inside. */
export const isPlacement = (id: string): boolean => (isInside(id) ? !!sceneAt(id) : !!placementOf(id));
/** The objects a placement, or a placed scene inside one, exposes: each with the id it is selected by. */
export function exposedIn(id: string): { id: string; name: string; kind?: string; doc?: string; opens: boolean }[] {
  const scene = sceneAt(id);
  if (!scene) return [];
  return exposedObjects(scene).flatMap((e) => {
    if (!scene.nodes[e.node]) return [];
    const base = placedIn(scene, scene.nodes[e.node]);
    const inner = base && placedScenes.docOf(base.file);
    return [{ id: `${id}${INSIDE}${e.node}`, name: e.name, kind: e.kind, doc: e.doc, opens: !!inner && exposedObjects(inner).length > 0 }];
  });
}

/** Why a placement can't be opened, or null. */
export function unopenable(id: string): string | null {
  const [placement] = splitInside(id);
  const object = model.doc.objects[model.doc.nodes[placement]?.object ?? ""];
  if (!sceneAt(id)) return "It places no scene.";
  if (object && !drawnFromParts(model.doc, object)) return "It has modifiers of its own, which bend the scene it places as one piece.";
  if (!exposedIn(id).length) return "Its scene hands out no object to pick by itself: open that scene, and expose one (right click > Expose Object).";
  return null;
}
export function openInside(id: string): void {
  if (unopenable(id)) return;
  const next = new Set(opened.value);
  // Those it is in, open with it: what is in a closed one can't be picked.
  for (let at = id; ; at = at.slice(0, at.lastIndexOf(INSIDE))) {
    next.add(at);
    if (!isInside(at)) break;
  }
  setOpened(next);
}
/** Closes a placement, and what is open in it; what was selected inside gives way to the whole. */
export function closeInside(id: string): void {
  setOpened(new Set([...opened.value].filter((o) => o !== id && !o.startsWith(id + INSIDE))));
  const kept = selected.value.filter((s) => !s.startsWith(id + INSIDE));
  if (kept.length !== selected.value.length) selection.set([...new Set([...kept, id])]);
}
/** Picks one from a list, as a click in the views does: what it is in opens. */
export function pickInside(id: string): void {
  openInside(id.slice(0, id.lastIndexOf(INSIDE)));
  selection.set([id]);
}
/** One level out of a placed scene (Escape): what is picked inside gives way to what it is in, and with nothing picked the one opened last closes. */
export function stepOut(): void {
  const picked = selected.value;
  if (!picked.length) {
    const last = [...opened.value].at(-1);
    if (last) closeInside(last);
    return;
  }
  // Of those picked at several depths, the deepest first.
  const around = picked.flatMap((id) => openAround(id) ?? []);
  const deepest = around.sort((a, b) => b.split(INSIDE).length - a.split(INSIDE).length)[0];
  if (deepest) closeInside(deepest);
}
function setOpened(next: ReadonlySet<string>): void {
  opened.value = next;
  drawIcons();
  refreshSelection();
  viewports.value?.requestRender();
}
/** The opened placement an id is in, or that it is; undefined for one in none. */
export function openAround(id: string): string | undefined {
  if (opened.value.has(id)) return id;
  return isInside(id) ? id.slice(0, id.lastIndexOf(INSIDE)) : undefined;
}

/**
 * What a click on a drawn part of an opened placement picks: the nearest thing exposed that it is in, and inside another
 * opened one, of its. Null where nothing is. `node`: the part's node, after those that place it.
 */
export function insidePick(placement: Id, node: string): string | null {
  let id: string = placement;
  let scene = sceneAt(id);
  for (const [k, own] of node.split(INSIDE).entries()) {
    let hit: Id | null = own;
    while (hit && !(scene && exposedAs(scene, hit))) hit = scene?.nodes[hit]?.parent ?? null;
    if (!hit) return null;
    id += INSIDE + hit;
    if (hit !== own || !opened.value.has(id) || k === DEEP) return id;
    scene = sceneAt(id);
  }
  return id;
}
const DEEP = 16;

/** An id's parent, for one selected with it not to move twice: up its own scene, then the placement it is in. */
export function parentOf(id: string): string | null {
  if (!isInside(id)) return model.doc.nodes[id]?.parent ?? null;
  const cut = id.lastIndexOf(INSIDE);
  const [around, own] = [id.slice(0, cut), id.slice(cut + INSIDE.length)];
  const parent = sceneAt(around)?.nodes[own]?.parent;
  return parent ? around + INSIDE + parent : around;
}

// ── Where one stands ──

/** The copy that holds an exposed object, down through those that place it. */
function copyHolding(id: string): { copy: AssetCopy; node: Id } | null {
  const [placement, key] = splitInside(id);
  const ids = key.split(INSIDE);
  let copy = placementDrawing(placement)?.copy;
  for (const at of ids.slice(0, -1)) copy = copy?.placed.get(at);
  return copy?.objectOf(ids.at(-1)!) ? { copy, node: ids.at(-1)! } : null;
}
/** From a placement's copy (metres) into the views, for things a scene unit long. */
const intoWorld = (placement: Id) => objectSpace(model.doc, placement).multiply(intoObject(metresPerUnit(model.doc)));

/** Where an exposed object stands in the views, its scale with it; null where nothing draws the placement. */
export function insideWorld(id: string): THREE.Matrix4 | null {
  const held = copyHolding(id);
  return held && intoWorld(splitInside(id)[0]).multiply(held.copy.objectOf(held.node)!.matrixWorld);
}

/** What the gizmo and the typed values hold: an object standing where the exposed one does, under a frame standing where its parent does. */
const handles = new Map<string, THREE.Object3D>();
/** The handle as it is, moved by a drag or not. */
export const handleOf = (id: string): THREE.Object3D | undefined => handles.get(id);
/** An exposed object to hold, standing where it is now; undefined where nothing draws it. While a drag moves it, it is the drag's. */
export function insideObject(id: string): THREE.Object3D | undefined {
  let handle = handles.get(id);
  const at = insideOf(id);
  // A handle for IK stands where its joints put it, a drag's too.
  if (handle && !at?.node.handle && (viewports.value?.gizmo.dragging || model.inProgress)) return handle;
  const held = at && copyHolding(id);
  if (!at || !held) return undefined;
  if (!handle) {
    handle = new THREE.Object3D();
    handle.userData.studioId = id;
    const frame = new THREE.Object3D();
    frame.matrixAutoUpdate = false;
    frame.userData.insideFrame = true;
    frame.add(handle);
    // Let go of now and then, but for those held.
    if (handles.size > 200) for (const old of [...handles.keys()]) if (!selected.value.includes(old)) handles.delete(old);
    handles.set(id, handle);
  }
  const metres = metresPerUnit(model.doc);
  const object = held.copy.objectOf(held.node)!;
  const frame = handle.parent!;
  frame.matrix.copy(intoWorld(at.placement)).multiply(object.parent!.matrixWorld).multiply(new THREE.Matrix4().makeScale(metres, metres, metres));
  frame.updateMatrixWorld(true);
  const now = placeOf(at, object);
  handle.position.fromArray(now.position).multiplyScalar(metresPerUnit(at.doc) / metres);
  handle.quaternion.fromArray(now.rotation);
  handle.scale.fromArray(now.scale);
  handle.updateMatrixWorld(true);
  return handle;
}
/** Where one stands under its parent, in its scene's own unit: what was changed of it, and else what draws it, which its scene's inputs move too. */
function placeOf(at: Inside, object: THREE.Object3D | undefined): Transform {
  const acts = at.change ? changesHere(at.doc, { [at.node.id]: at.change }).writes : new Map<Path, Value>();
  const k = metresPerUnit(at.doc);
  const drawn = object && { position: object.position.toArray().map((v) => v / k), rotation: object.quaternion.toArray(), scale: object.scale.toArray() };
  const one = (channel: keyof Transform) => (acts.get(channelPath(at.node, channel)) ?? drawn?.[channel] ?? at.stands[channel]) as never;
  return { position: one("position"), rotation: one("rotation"), scale: one("scale") };
}
export const insidePlace = (at: Inside): Transform => {
  const held = copyHolding(at.id);
  return placeOf(at, held?.copy.objectOf(held.node));
};
/** What hides one that can't be shown by itself, or null. */
export const hiddenBy = (at: Inside): string | null => {
  const base = placementOf(at.placement);
  const doc = base && placedScenes.docOf(base.file);
  return doc ? hiddenWith(doc, placedScenes.docOf, base.changes, at.key) : null;
};
/** Whether one is hidden now, by this scene, its own or an input of its own. */
export function insideHidden(at: Inside): boolean {
  const held = copyHolding(at.id);
  return at.change?.hidden ?? (held ? !held.copy.shows(held.node) : at.stands.hidden);
}

/** What draws an exposed object: every part of it and of what is under it, those hidden left out. */
export function insideParts(id: string): THREE.Object3D[] {
  const at = insideOf(id);
  return at ? drawnUnder(at, at.node.id) : [];
}
/** What draws a node of the scene an exposed object is in, exposed itself or not, and what is under it. */
export function drawnUnder(at: Inside, node: Id): THREE.Object3D[] {
  const [placement, key] = splitInside(at.id);
  const drawing = placementDrawing(placement);
  if (!drawing) return [];
  const ids = key.split(INSIDE);
  const under = new Set(subtree(at.doc, node).map((n) => n.id));
  const out: THREE.Object3D[] = [];
  for (const { mesh, lines, part } of drawing.parts) {
    if (!part.shown) continue;
    const own = part.node.split(INSIDE);
    if (own.length >= ids.length && ids.every((own_, k) => (k === ids.length - 1 ? under.has(own[k]!) : own[k] === own_))) out.push(mesh, ...(lines ? [lines] : []));
  }
  return out;
}

// ── A light, a camera or a helper exposed: nothing draws one in a placement, so it shows its icon while the placement is open ──

const icons = new THREE.Group();
icons.name = "exposed objects";
/** Helpers hidden by their category (studio.ts): of the icons too. */
let helpersAside = false;
export function hideInsideHelpers(hide: boolean): void {
  helpersAside = hide;
  for (const icon of iconOf.values()) icon.visible = !(hide && icon.userData.isHelper);
}
const iconOf = new Map<string, THREE.Group>();
export const insideIcon = (id: string): THREE.Object3D | undefined => iconOf.get(id);
let drawnIcons = "";
function drawIcons(): void {
  if (!icons.parent) world.add(icons);
  const wanted: { id: string; placement: Id; type: string; params: Record<string, Value>; wire: string; metres: number; helper: boolean; matrix: THREE.Matrix4 }[] = [];
  for (const open of opened.value) {
    for (const { id } of exposedIn(open)) {
      const at = insideOf(id);
      const held = at && copyHolding(id);
      if (!held) continue;
      const base = at.node.object ? at.doc.objects[at.node.object]?.base : undefined;
      // A node with nothing of its own and nothing under it (a point imported as one) shows as a Point.
      const bare = !base && !at.node.group && subtree(at.doc, at.node.id).length === 1;
      // A handle's mark is in the views whether the placement is open or not (ikHandles.ts).
      if (at.node.handle && (bare || (base?.kind === "helper" && base.type === "point"))) continue;
      if (!bare && base?.kind !== "light" && base?.kind !== "camera" && base?.kind !== "helper") continue;
      const k = metresPerUnit(at.doc);
      wanted.push({
        id, placement: at.placement, type: bare || !base ? "point" : (base as { type: string }).type, params: bare ? { size: 0.25 / k } : { ...(base as { params: Record<string, Value> }).params, enabled: false }, wire: at.node.wireColor, metres: k, helper: base?.kind !== "light" && base?.kind !== "camera",
        matrix: intoWorld(at.placement).multiply(held.copy.objectOf(held.node)!.matrixWorld).multiply(held.copy.asset.objectIn(held.node)).multiply(new THREE.Matrix4().makeScale(k, k, k)),
      });
    }
  }
  const key = JSON.stringify(wanted.map((w) => [w.id, w.type, w.params, w.wire]));
  if (key !== drawnIcons) {
    drawnIcons = key;
    for (const icon of iconOf.values()) disposeVisual(icon);
    icons.clear();
    iconOf.clear();
    for (const w of wanted) {
      const icon = lightVisual(w.type, w.params, w.wire, w.metres);
      icon.matrixAutoUpdate = false;
      icon.traverse((o) => Object.assign(o.userData, { studioId: w.placement, placedNode: splitInside(w.id)[1] }));
      icon.userData.isHelper = w.helper;
      icon.visible = !(helpersAside && w.helper);
      icons.add(icon);
      iconOf.set(w.id, icon);
    }
  }
  for (const w of wanted) {
    const icon = iconOf.get(w.id)!;
    icon.matrix.copy(w.matrix);
    icon.updateMatrixWorld(true);
  }
}

// ── What is done to one ──

/** Why a channel of one can't be changed from here: an input of its own scene sets it. Null where it can. */
export const heldByInput = (at: Inside, channel: ChangeChannel, value?: string): string | null => saidByInput(at, model.doc.nodes[at.placement]?.name ?? "", channel, value);

/** Changes an exposed object, but for what an input has the say of; one that is as its file has it again is no change. Throws, having changed nothing, where the input has the say of all of it. */
export function changeInside(id: string, more: Omit<ObjectChange, "name">, options: { label?: string; merge?: string } = {}): void {
  const w = changeInsideWrite(model.doc, placedScenes.docOf, ...splitInside(id), more);
  if (w) model.set(w.path, w.value, { label: `Change ${w.at.path}`, ...options });
}
/** Keeps an exposed object where its handle was moved to. */
export function keepHandle(id: string, options: { label?: string; merge?: string } = {}): void {
  const at = insideOf(id);
  const handle = handles.get(id);
  if (!at || !handle) return;
  const k = metresPerUnit(model.doc) / metresPerUnit(at.doc);
  const more: Omit<ObjectChange, "name"> = { position: handle.position.toArray().map((v) => v * k) as never, rotation: handle.quaternion.toArray() as never, scale: handle.scale.toArray() };
  // What an input sets isn't moved by a drag about something else.
  for (const channel of ["position", "rotation", "scale"] as const) if (heldByInput(at, channel)) delete more[channel];
  changeInside(id, more, options);
}

/** What of one a placement changed goes back to what its file says: all of it, one channel, or one value. */
export function revertInside(placement: Id, key: string, what?: string): void {
  const writes = revertWrites(model.doc, placedScenes.docOf, placement, key, what);
  if (writes.length) model.transact(`Revert ${insideOf(`${placement}${INSIDE}${key}`)?.path ?? "Pose"}`, () => writes.forEach((w) => model.set(w.path, w.value)));
}
export function revertAll(placement: Id): void {
  const base = placementOf(placement);
  if (!base) return;
  const keys = Object.keys(base.changes ?? {});
  model.transact("Revert All", () => {
    // A pose first: the inputs that turn some of its joints go back with it.
    for (const d of differencesOf(placement)) if (d.key.endsWith(POSE)) for (const w of revertWrites(model.doc, placedScenes.docOf, placement, d.key)) model.set(w.path, w.value);
    for (const key of keys) model.set(changeWrite(base.object, key, undefined).path, undefined);
  });
}
/** What a placement holds otherwise than its file, to read. */
export function differencesOf(placement: Id): Difference[] {
  const base = placementOf(placement);
  const doc = base && placedScenes.docOf(base.file);
  return doc ? differences(doc, placedScenes.docOf, base.changes, base.values) : [];
}
/** Everything a placement hands out, however deep, as it stands here. */
export function handedOut(placement: Id): Inside[] {
  const base = placementOf(placement);
  const doc = base && placedScenes.docOf(base.file);
  return doc ? reachable(doc, placedScenes.docOf).flatMap((r) => insideOf(`${placement}${INSIDE}${r.key}`) ?? []) : [];
}

/** The key an object's change is listed by: its own, or, of an IK handle, that of the pose it holds. */
export const differenceKey = (o: Inside): string => (o.node.handle ? poseKey(o.key) : o.key);

/** What a placed scene hands out, a node's or one inside another, however deep: each before what is inside it. */
export function objectsInside(id: string): Inside[] {
  const all = handedOut(splitInside(id)[0]);
  return isInside(id) ? all.filter((o) => o.id.startsWith(id + INSIDE)) : all;
}

/** Shows again what placements hid, for Unhide All: inside its step. */
export function unhideInside(): void {
  for (const [object, o] of Object.entries(model.doc.objects)) {
    if (o.base.kind !== "scene") continue;
    for (const [key, change] of Object.entries(o.base.changes ?? {})) {
      if (!change.hidden) continue;
      const { hidden: _, ...left } = change;
      const w = changeWrite(object, key, Object.keys(left).some((k) => k !== "name") ? left : undefined);
      model.set(w.path, w.value);
    }
  }
}
export const hidesInside = (): boolean => Object.values(model.doc.objects).some((o) => o.base.kind === "scene" && Object.values(o.base.changes ?? {}).some((c) => c.hidden));

/** Bumped when a placed scene is drawn otherwise: a control of its may have shown or hidden what is inside it. */
export const insideVersion = ref(0);
/** Once studio.ts has loaded: the two import each other. */
export function registerInside(): void {
  insideDrawn.run = (placement) => {
    insideVersion.value++;
    if ([...opened.value].some((o) => splitInside(o)[0] === placement)) drawIcons();
    // A handle is selected without what it is in being opened.
    if (!selected.value.some((id) => splitInside(id)[0] === placement)) return;
    refreshSelection();
    // A drag holds the gizmo; what it moves is drawn from what it wrote.
    if (viewports.value?.gizmo.dragging || model.inProgress) return;
    attachGizmo();
    transformTick.value++;
  };
  model.onChange((_changes, cause) => {
    if (cause === "load") {
      handles.clear();
      if (opened.value.size) setOpened(new Set());
      return;
    }
    const gone = [...opened.value].filter((o) => (isInside(o) ? !insideOf(o) : !placementOf(o)));
    if (gone.length) setOpened(new Set([...opened.value].filter((o) => !gone.some((g) => o === g || o.startsWith(g + INSIDE)))));
    else if (opened.value.size) drawIcons();
  });
}
