// Max's Clone: Edit > Clone (Ctrl+V) in place, or Shift with a transform drag, which asks for a
// number of copies and spaces them by the drag. Each clone is a Copy (its own object and
// modifiers), an Instance (the same object: a change to either is a change to both) or a Reference
// (a new object made from the original's whole result, with modifiers of its own above it). A
// group is cloned whole. One undo step.
import { type Id, INSIDE, isCable, newId, type ModifierRecord, placedAt, type SceneNode, type SceneObject, standWrites, subtree, trackId, trackPath, withKeys, withPoints } from "@3js-studio/scene";
import * as THREE from "three";
import { shallowRef } from "vue";

import { placedScenes } from "./generatorTypes.ts";
import { localUnder, nextName, selectedRoots, worldOf } from "./organise.ts";
import { model, selection } from "./studio.ts";

export type CloneMode = "copy" | "instance" | "reference";

/** A clone waiting for the Clone Options dialog: from Edit > Clone, or a Shift+drag's start and end. */
export interface CloneRequest {
  ids: Id[];
  /** Shift+drag: each root's world matrix before and after the drag; none for Edit > Clone. */
  drag: { start: THREE.Matrix4[]; end: THREE.Matrix4[] } | null;
  /** The name the dialog offers, Max's next for the first root. */
  name: string;
}

export const cloneRequest = shallowRef<CloneRequest | null>(null);

/** Edit > Clone: asks, then clones the selection in place. */
export function requestClone(): void {
  const ids = selectedRoots();
  if (ids.length) cloneRequest.value = { ids, drag: null, name: nextName(model.doc.nodes[ids[0]!]!.name) };
}

/** A Shift+drag ended: asks how many and of what kind. */
export function requestDragClone(ids: Id[], start: THREE.Matrix4[], end: THREE.Matrix4[]): void {
  if (ids.length) cloneRequest.value = { ids, drag: { start, end }, name: nextName(model.doc.nodes[ids[0]!]!.name) };
}

/** A copy's modifiers, by the original's, for one clone: their keys come along with the copy. */
const copiedModifiers = new Map<Id, Id>();

/** Deep copies an object and its modifiers under new ids. */
function copyObject(id: Id): Id {
  const object = model.doc.objects[id]!;
  const modifiers = object.modifiers.map((m) => {
    const record = structuredClone(model.doc.modifiers[m]!) as ModifierRecord;
    record.id = newId();
    copiedModifiers.set(m, record.id);
    model.set(`modifier:${record.id}`, record);
    return record.id;
  });
  const copy: SceneObject = { id: newId(), base: structuredClone(object.base), modifiers };
  model.set(`object:${copy.id}`, copy);
  return copy.id;
}

function objectFor(id: Id | null, mode: CloneMode, made: Map<Id, Id>): Id | null {
  if (!id) return null;
  // A generator's place is its guides', which are its own nodes: an instance or a reference would cook from the
  // original's guides, on top of it. Each clone is a copy, cooked from the guides cloned with it.
  if (model.doc.objects[id]?.base.kind === "generator") mode = "copy";
  if (mode === "instance") return id;
  // Objects shared inside one clone stay shared among the clones (an instanced pair inside a group).
  const done = made.get(id);
  if (done) return done;
  let next: Id;
  if (mode === "copy") next = copyObject(id);
  else {
    next = newId();
    model.set(`object:${next}`, { id: next, base: { kind: "reference", object: id }, modifiers: [] } satisfies SceneObject);
  }
  made.set(id, next);
  return next;
}

/** Makes the clones; for a drag, `count` of them, each one more step along it. Returns the new roots. */
export function clone(request: CloneRequest, mode: CloneMode, count: number, name: string): Id[] {
  const roots: Id[] = [];
  const parts: [Id, Id][] = [];
  copiedModifiers.clear();
  const label = mode === "copy" ? "Clone (Copy)" : mode === "instance" ? "Clone (Instance)" : "Clone (Reference)";
  model.transact(label, () => {
    for (let k = 1; k <= (request.drag ? Math.max(1, count) : 1); k++) {
      parts.length = 0;
      request.ids.forEach((rootId, r) => {
        if (comesWithAnother(rootId, request.ids)) return;
        let world: THREE.Matrix4 | null = null;
        if (request.drag) {
          // The drag's change, k times over.
          const step = request.drag.end[r]!.clone().multiply(request.drag.start[r]!.clone().invert());
          world = request.drag.start[r]!.clone();
          for (let j = 0; j < k; j++) world = step.clone().multiply(world);
        }
        roots.push(cloneRoot(rootId, mode, r === 0 && k === 1 ? name : null, world, parts));
      });
      joinPoints(parts);
    }
  });
  selection.set(roots);
  return roots;
}

/** A clone keeps its animation, as Max's does: its place's, and where its object was copied, its settings'. */
function copyTracks(from: Id, to: Id, fromObject: Id | null, toObject: Id | null, copied: boolean) {
  const a = model.doc.animation;
  if (!a) return;
  for (const track of Object.values(a.tracks)) {
    let path: string | null = null;
    if (track.path.startsWith(`node:${from}/`)) path = `node:${to}${track.path.slice(`node:${from}`.length)}`;
    else if (copied && fromObject && toObject && track.path.startsWith(`object:${fromObject}/base/`)) path = `object:${toObject}${track.path.slice(`object:${fromObject}`.length)}`;
    else if (copied && fromObject && toObject) {
      const modifier = /^modifier:([^/]+)/.exec(track.path)?.[1];
      const copied = modifier && model.doc.objects[fromObject]?.modifiers.includes(modifier) ? copiedModifiers.get(modifier) : undefined;
      if (copied) path = `modifier:${copied}${track.path.slice(`modifier:${modifier}`.length)}`;
    }
    if (path) model.set(trackPath(trackId(path)), withKeys(track, structuredClone(track.keys), path));
  }
}

/** Whether a root is the target of another root, which brings it itself. */
const comesWithAnother = (id: Id, ids: readonly Id[]) => ids.some((other) => other !== id && model.doc.nodes[other]?.lookAt === id);

/**
 * What was cloned together stands on, and leaves from, each other's points as the originals do: a cup on a tray, a lead and
 * the lamp it is in. A point that wasn't cloned stays the one it is, and what stands on it keeps the place its clone was put in.
 */
function joinPoints(parts: readonly [Id, Id][]): void {
  const made = new Map(parts);
  for (const [from, to] of parts) {
    const { follows } = model.doc.nodes[from]!;
    if (follows) {
      const [first = "", ...rest] = follows.point.split(INSIDE);
      const with_ = made.get(first);
      if (with_) model.set(`node:${to}/follows`, { ...follows, point: [with_, ...rest].join(INSIDE) });
      else for (const w of standable(to, follows.point)) model.set(w.path, w.value as never);
    }
    const object = model.doc.nodes[to]!.object;
    const base = object && object !== model.doc.nodes[from]!.object ? model.doc.objects[object]?.base : undefined;
    if (base?.kind === "shape" && isCable(base)) model.set(`object:${object}/base/params`, withPoints(base.params, (id) => made.get(id) ?? id));
  }
}
function standable(id: Id, point: string): ReturnType<typeof standWrites> {
  try {
    return standWrites(model.doc, (file) => placedScenes.docOf(file), id, point, { keep: true });
  } catch {
    // Its point has gone: so has the clone's.
    return [{ path: `node:${id}/follows`, value: { point } }];
  }
}

/** One clone of a root and everything under it, its root placed at `world` (in place when null); named `name`, or Max's next name. What each became is added to `parts`. */
function cloneRoot(rootId: Id, mode: CloneMode, name: string | null, world: THREE.Matrix4 | null, parts: [Id, Id][] = []): Id {
  const made = new Map<Id, Id>();
  const ids = new Map<Id, Id>();
  // A note's marks linked under an object stay with the original: a clone is the model, not what was said about it.
  const rootIsNote = !!model.doc.nodes[rootId]?.note;
  const nodes = subtree(model.doc, rootId).filter((n) => rootIsNote || !n.note);
  for (const n of nodes) ids.set(n.id, newId());
  for (const n of nodes) {
    const isRoot = n.id === rootId;
    let record: SceneNode = {
      ...structuredClone(n),
      id: ids.get(n.id)!,
      parent: isRoot ? n.parent : ids.get(n.parent!)!,
      name: isRoot && name ? name : nextName(n.name),
      object: objectFor(n.object, mode, made),
    };
    // Put on its point once all of them are there (joinPoints).
    delete record.follows;
    parts.push([n.id, record.id]);
    if (isRoot && world) record = placedAt(record, localUnder(n.parent, world));
    // A target camera or light brings a target of its own, moved as it moves, as in Max.
    if (n.lookAt) {
      const held = ids.get(n.lookAt);
      if (held) record.lookAt = held;
      else if (model.doc.nodes[n.lookAt]) {
        const step = world && isRoot ? world.clone().multiply(worldOf(n.id).invert()) : null;
        record.lookAt = cloneRoot(n.lookAt, mode, null, step ? step.multiply(worldOf(n.lookAt)) : null, parts);
      }
    }
    model.set(`node:${record.id}`, record);
    copyTracks(n.id, record.id, n.object, record.object, mode === "copy");
  }
  // A copied generator is driven by the guides cloned with it (a guide outside what was cloned stays shared).
  for (const n of nodes) {
    const copy = n.object ? made.get(n.object) : undefined;
    const base = copy ? model.doc.objects[copy]?.base : undefined;
    if (copy && base?.kind === "generator") model.set(`object:${copy}/base/guides`, Object.fromEntries(Object.entries(base.guides).map(([key, guide]) => [key, ids.get(guide) ?? guide])));
  }
  return ids.get(rootId)!;
}

/**
 * Clones each root once per placement (Mirror's copy, Array's grid): `places[k][r]` is where the
 * k-th clone of root `r` goes, as a world matrix. Runs inside the caller's undo step; returns the new roots.
 */
export function cloneAt(ids: Id[], mode: CloneMode, places: THREE.Matrix4[][]): Id[] {
  copiedModifiers.clear();
  return places.flatMap((place) => {
    const parts: [Id, Id][] = [];
    const roots = ids.flatMap((rootId, r) => (comesWithAnother(rootId, ids) ? [] : [cloneRoot(rootId, mode, null, place[r]!, parts)]));
    joinPoints(parts);
    return roots;
  });
}

/** The roots' world matrices now, for a drag's start. */
export const worldsOf = (ids: Id[]) => ids.map((id) => worldOf(id));
