// Make a Scene of the selection, and the way back. Objects of a flat scene become a scene of their own beside the others,
// placed where they stood with each of them exposed, so a room built side by side can be grouped later and still be worked on.
// Take Apart puts a placed scene's objects back in the scene, as they stand, in its place. Each is one step to undo; a file written
// stays. What can't come along without the scene looking or playing otherwise is refused, with what to do first.
import { MAX_TO_THREE, withValues } from "@3js-studio/cook";
import { documentProblem, exposedAs, exposeWrite, flagsOff, type Id, INSIDE, interfaceOf, isCable, layerHidden, lightsWherePlaced, mergeWrites, newId, pathsOf, placedAt, placedFilesOf, placedIn, recordOf, renderedAs, rescaled, type SceneDocument, type SceneNode, subtree, type Transform, unitsOf, viasOf, vrayPropertiesOf, wiredId, write } from "@3js-studio/scene";
import * as THREE from "three";
import { shallowRef } from "vue";

import { readScene } from "./applyToSource.ts";
import { listAssets, writeNewAsset } from "./assets.ts";
import { selectionDocument } from "./clipboard.ts";
import { assetsInUse, modifierLengths } from "./files.ts";
import { placedHost } from "./generators.ts";
import { placedScenes } from "./generatorTypes.ts";
import { openInside, sayInside } from "./inside.ts";
import { assetOf } from "./materials/assets.ts";
import { diskScene, namedFromHere } from "./project/disk.ts";
import { localUnder, relink, selectedRoots, worldOf } from "./organise.ts";
import { actions, deleteNodes, model, partsOf, selected, selection } from "./studio.ts";

/** The nodes asked about in the window, and the name it offers. */
export const making = shallowRef<{ ids: Id[]; name: string } | null>(null);

function idsIn(value: unknown, into: Set<string>): Set<string> {
  if (typeof value === "string") into.add(value).add(wiredId(value).id).add(value.split(":")[0]!).add(value.split(INSIDE)[0]!);
  else if (value && typeof value === "object") for (const v of Object.values(value)) idsIn(v, into);
  return into;
}

/**
 * What some nodes would have to share to be placed as one: a mesh keeps its own render flags inside a placed scene, but its V-Ray properties, and a
 * light's flags, are the placement's.
 */
const sharedBy = (nodes: readonly SceneNode[]) => {
  const flags = nodes.some((n) => model.doc.objects[n.object!]?.base.kind === "light" && flagsOff(renderedAs(model.doc, n.id)));
  return (n: SceneNode) => ({ ...(flags && { render: renderedAs(model.doc, n.id) }), vray: vrayPropertiesOf(n) });
};
/** The nodes among some that a renderer meets: with an object, and one that is seen or lights. */
const met = (ids: Iterable<Id>): SceneNode[] => [...ids].flatMap((id) => { const n = model.doc.nodes[id]!; return n.object && model.doc.objects[n.object]?.base.kind !== "helper" && !n.hidden ? [n] : []; });

/** Why nodes can't be made a scene, or null: they are tied to this one, or a placed scene wouldn't show them as they are here. */
function staysHere(roots: readonly Id[]): string | null {
  const doc = model.doc;
  const going = withUnder(roots);
  const wrong = tied(going);
  if (wrong) return wrong;
  const nameOf = (id: Id) => doc.nodes[id]!.name;
  const parents = [...new Set(roots.map((id) => doc.nodes[id]!.parent))];
  if (parents.length > 1) {
    const linked = roots.find((id) => doc.nodes[id]!.parent)!;
    return `${nameOf(linked)} is linked under ${nameOf(doc.nodes[linked]!.parent!)}, and the others aren't: unlink it, or select what is linked together.`;
  }
  const own = selectionDocument([...going])!;
  // What dresses them goes along as a copy, which nothing here reaches any more.
  const dress = (path: string) => { const r = recordOf(path); return r?.kind === "material" ? own.materials?.[r.id]?.name : r?.kind === "map" ? own.maps?.[r.id]?.name : undefined; };
  for (const t of Object.values(doc.animation?.tracks ?? {})) if (dress(t.path) !== undefined) return `${dress(t.path)}, which one of them wears, has keys, and a placed scene doesn't play this one's: take them off first.`;
  for (const i of interfaceOf(doc).inputs) for (const path of pathsOf(doc, i)) if (dress(path) !== undefined) return `This scene's input ${i.label ?? i.key} sets ${dress(path)}, which one of them wears: stop publishing it first.`;
  for (const e of doc.asset?.exposed ?? []) if (dress(e.path) !== undefined) return `This scene publishes a setting of ${dress(e.path)}, which one of them wears (${e.key}): stop publishing it first.`;
  for (const n of Object.values(own.nodes)) {
    const base = n.object ? own.objects[n.object]?.base : undefined;
    if (base?.kind === "light" && !lightsWherePlaced(base.type, base.params)) return `${n.name} lights only the scene it is in${base.params.placed === false ? " (Light Where Placed is off)" : ""}, so this one would go without it: leave it out.`;
    if (n.bake) return `${n.name} has light baked on it, which a placed scene doesn't show: clear its bake first.`;
  }
  for (const key of assetsInUse(own)) {
    const image = assetOf(key);
    if (image) return `They use ${image.name}, an image this scene carries, and a scene in the folder carries none: take it off first, or leave what uses it out.`;
  }
  const seen = met(going);
  const [first, ...rest] = seen;
  const as = sharedBy(seen);
  const unlike = first && rest.find((n) => JSON.stringify(as(n)) !== JSON.stringify(as(first)));
  if (unlike) return `${unlike.name} and ${first.name} render by different Object Properties or layers, and a placed scene has one set for all of it: make them alike, or leave one out.`;
  return null;
}

/** Why nodes can't leave this scene for another, or null: something here moves them, names them, or is told of them. */
function tied(ids: ReadonlySet<Id>): string | null {
  const doc = model.doc;
  const nameOf = (id: Id) => doc.nodes[id]!.name;
  const objects = new Map([...ids].flatMap((id) => (doc.nodes[id]!.object ? [[doc.nodes[id]!.object!, id] as const] : [])));
  const modifiers = new Map([...objects].flatMap(([o, id]) => (doc.objects[o]?.modifiers ?? []).map((m) => [m, id] as const)));
  /** Whose a path is, among those going. */
  const whose = (path: string): Id | undefined => {
    const record = recordOf(path);
    return !record ? undefined : record.kind === "node" ? (ids.has(record.id) ? record.id : undefined) : (objects.get(record.id) ?? modifiers.get(record.id));
  };
  for (const id of ids) {
    if (exposedAs(doc, id)) return `This scene exposes ${nameOf(id)}, and what places it knows it so: stop exposing it first.`;
    const base = doc.nodes[id]!.object ? doc.objects[doc.nodes[id]!.object!]?.base : undefined;
    if (base?.kind === "camera") return `${nameOf(id)} is a camera, which a placed scene can't render through: leave it out.`;
    const on = doc.nodes[id]!.follows?.point.split(INSIDE)[0];
    if (on && doc.nodes[on] && !ids.has(on)) return `${nameOf(id)} stands on a point of ${nameOf(on)}, which stays: take both, or let it go first (Hierarchy > Stands On).`;
    for (const point of base && isCable(base) && base.kind === "shape" ? [base.params.from, base.params.to, ...viasOf(base.params).map((v) => v.point)] : []) {
      const held = typeof point === "string" ? point.split(INSIDE)[0]! : "";
      if (doc.nodes[held] && !ids.has(held)) return `${nameOf(id)} goes to a point of ${nameOf(held)}, which stays: take both, or neither.`;
    }
    if (base?.kind === "import") return `${nameOf(id)} is read from a file this scene carries: convert it to an Editable Poly first.`;
  }
  for (const t of Object.values(doc.animation?.tracks ?? {})) {
    const id = whose(t.path);
    if (id) return `${nameOf(id)} has keys, and a placed scene doesn't play this one's: take them off first.`;
  }
  for (const i of interfaceOf(doc).inputs) {
    for (const path of pathsOf(doc, i)) {
      const id = whose(path);
      if (id) return `This scene's input ${i.label ?? i.key} sets ${nameOf(id)}: stop publishing it first.`;
    }
    const clicked = i.click?.find((id) => ids.has(id));
    if (clicked) return `A click on ${nameOf(clicked)} sets off this scene's ${i.label ?? i.key}: take that off first, in Published Controls.`;
  }
  for (const e of doc.asset?.exposed ?? []) {
    const id = whose(e.path);
    if (id) return `This scene publishes a setting of ${nameOf(id)} (${e.key}): stop publishing it first.`;
  }
  // What stays and names one of them: a wall cut by a window's box, an array along a line.
  for (const n of Object.values(doc.nodes)) {
    if (ids.has(n.id) || n.note) continue;
    const object = n.object ? doc.objects[n.object] : undefined;
    const base = object && isCable(object.base) && object.base.kind === "shape" ? { ...object.base.params, laid: null } : object?.base;
    const named = idsIn([n.lookAt, n.follows?.point, base, ...(object?.modifiers ?? []).map((m) => doc.modifiers[m]?.params)], new Set());
    const hit = [...ids].find((id) => named.has(id)) ?? (object?.base.kind === "reference" ? objects.get(object.base.object) : undefined);
    if (hit) return `${n.name} is made with ${nameOf(hit)}${n.follows && idsIn(n.follows.point, new Set()).has(hit) ? "'s point, which it stands on" : ""}: take both, or neither.`;
  }
  return null;
}

/** A name as a folder's: "Reading Desk" → "reading-desk". */
export const folderFor = (name: string): string => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Everything that goes with nodes: what is under them, but for a note's marks. */
const withUnder = (ids: readonly Id[]): Set<Id> => new Set(ids.flatMap((id) => subtree(model.doc, id).filter((n) => !n.note).map((n) => n.id)));

/** The scene made of nodes, with where in this one its origin stands. Throws, saying why, where they can't leave. */
function sceneOfNodes(roots: readonly Id[]): { doc: SceneDocument; going: Set<Id>; origin: THREE.Vector3 } {
  const going = withUnder(roots);
  const wrong = staysHere(roots);
  if (wrong) throw new Error(wrong);
  const doc = selectionDocument([...roots]);
  if (!doc) throw new Error("Select the objects to make a scene of.");
  // One object keeps its own pivot; several stand on the middle of the floor under them.
  const origin = new THREE.Vector3();
  const box = new THREE.Box3();
  for (const id of roots) for (const part of partsOf(id)) box.expandByObject(part);
  if (roots.length === 1 || box.isEmpty()) origin.setFromMatrixPosition(worldOf(roots[0]!));
  else {
    box.getCenter(origin);
    origin.y = box.min.y;
  }
  for (const node of Object.values(doc.nodes)) {
    // Taken along because one of them is made with it, and staying here too: there to work, not to be seen twice.
    if (!going.has(node.id)) node.hidden = true;
    if (!node.parent) Object.assign(node, placedAt(node, { ...node.transform, position: node.transform.position.map((v, k) => v - origin.getComponent(k)) as Transform["position"] }));
    delete node.note;
  }
  const w = exposeWrite(doc, roots.map((node) => ({ node })));
  write(doc, w.path, w.value);
  const damaged = documentProblem(doc, { limits: false });
  if (damaged) throw new Error(`That can't be a scene of its own: ${damaged}.`);
  return { doc, going, origin };
}

/** Makes a scene of nodes under a name, in the folder beside the others, and places it where they stood, opened. The placement's id. */
export async function makeScene(ids: readonly Id[], name: string): Promise<Id> {
  const roots = ids.filter((id) => model.doc.nodes[id]);
  if (!roots.length) throw new Error("Select the objects to make a scene of.");
  const made = sceneOfNodes(roots);
  const host = placedHost();
  if (diskScene.value) throw new Error("The scene open is a file on the disk, and only that file is written: copy the objects into a new scene and save that where you want it.");
  if (!host) throw new Error("There is no folder of scenes to write it in: open the studio with an app's assets (docs/hosts.md).");
  const folder = folderFor(name);
  if (!folder) throw new Error("Give it a name.");
  if ((await listAssets(host)).some((f) => f.startsWith(`${folder}/`))) throw new Error(`There is a scene ${folder} already: give this one another name.`);
  const file = `${folder}/v1.scene.json`;
  const before = JSON.stringify(made.doc);
  await writeNewAsset(host, file, made.doc);
  await readScene(file);
  if (roots.some((id) => !model.doc.nodes[id]) || JSON.stringify(sceneOfNodes(roots).doc) !== before) throw new Error(`Saved ${file}, but the objects were changed meanwhile, so they were left as they are.`);
  // On the layer of one that is seen: a hidden one's would hide them all.
  const first = roots.map((id) => model.doc.nodes[id]!).find((n) => !layerHidden(model.doc, n)) ?? model.doc.nodes[roots[0]!]!;
  const { parent } = first;
  const object = newId();
  const all = met(made.going);
  const seen = all[0];
  const as = seen && sharedBy(all)(seen);
  const node: SceneNode = { id: newId(), name: name.trim(), parent, transform: localUnder(parent, new THREE.Matrix4().setPosition(made.origin)), object, layer: first.layer, wireColor: first.wireColor, ...(as?.render && flagsOff(as.render) && { render: as.render }), ...(as && seen.vray && { vray: as.vray }) };
  // Said from here on, unless what is placed already may be from another folder.
  const says = model.doc.placesFrom !== host && (!placedFilesOf(model.doc).length || placedScenes.from(model.doc) === host);
  model.transact("Make Scene", () => {
    if (says) model.set("scene/placesFrom", host);
    deleteNodes([...made.going]);
    model.set(`object:${object}`, { id: object, base: { kind: "scene", file }, modifiers: [] });
    model.set(`node:${node.id}`, node);
  });
  openInside(node.id);
  selection.set([node.id]);
  return node.id;
}

/** Why a placed scene can't be taken apart, or null. */
export function wholeBecause(id: Id): string | null {
  const node = model.doc.nodes[id];
  const base = placedIn(model.doc, node);
  if (!base) return "Select a placed scene to take apart.";
  if (!placedScenes.docOf(base.file)) return `${base.file} hasn't been read.`;
  if (model.doc.objects[node!.object!]!.modifiers.length) return `${node!.name} has modifiers of its own, which bend it as one piece: take them off first.`;
  return tied(new Set([id]));
}

/** Puts a placed scene's objects in this one, as they stand with its values and what was changed of them. What it publishes is no more: each stands as it was set. Their ids. */
export async function takeApart(id: Id): Promise<Id[]> {
  const whole = () => {
    const wrong = wholeBecause(id);
    if (wrong) throw new Error(wrong);
    return JSON.stringify(placedIn(model.doc, model.doc.nodes[id])!);
  };
  const was = whole();
  const node = model.doc.nodes[id]!;
  const base = placedIn(model.doc, node)!;
  let doc = await namedFromHere(structuredClone(withValues(placedScenes.docOf(base.file)!, base.values, [], base.changes)));
  if (whole() !== was || model.doc.nodes[id] !== node) throw new Error(`${node.name} was changed meanwhile: take it apart again.`);
  // A placement in it that was given values of its own got a record named after both.
  const plain = new Map(Object.keys(doc.objects).filter((o) => o.includes(INSIDE)).map((o) => [o, newId()]));
  for (const [was, now] of plain) {
    doc.objects[now] = { ...doc.objects[was]!, id: now };
    delete doc.objects[was];
  }
  for (const n of Object.values(doc.nodes)) if (n.object) n.object = plain.get(n.object) ?? n.object;
  // It stood still here whatever its keys said, and so do they: its keys, and what plays them, stay in its file.
  delete doc.animation;
  // What lit its own scene alone comes switched off, or this one would be lit by it from now on.
  for (const o of Object.values(doc.objects)) if (o.base.kind === "light" && !lightsWherePlaced(o.base.type, o.base.params)) o.base.params = { ...o.base.params, enabled: false };
  // Onto the placement's layer, what a layer of theirs hid hidden by itself: one of this scene with the same name may show other things.
  const layer = model.doc.layers[node.layer]!;
  for (const n of Object.values(doc.nodes)) {
    if (layerHidden(doc, n)) n.hidden = true;
    n.layer = layer.id;
    if (node.render) n.render = { ...n.render, ...node.render };
    if (node.vray) n.vray = { ...n.vray, ...node.vray };
  }
  doc.layers = { [layer.id]: { ...layer, parent: null } };
  doc.currentLayer = layer.id;
  delete doc.asset;
  delete doc.notes;
  delete doc.selectionSets;
  // Its notes stay in its file, and their marks with them. What nothing shows any more isn't brought.
  for (const n of Object.values(doc.nodes)) if (n.note) delete doc.nodes[n.id];
  const shown = idsIn([doc.nodes, Object.values(doc.objects).map((o) => o.base)], new Set());
  for (const o of Object.keys(doc.objects)) if (!shown.has(o)) delete doc.objects[o];
  if (unitsOf(doc) !== unitsOf(model.doc)) doc = rescaled(doc, unitsOf(model.doc), modifierLengths);
  const { writes, nodes } = mergeWrites(model.doc, doc, { prefix: newId() });
  const tops: Id[] = [];
  model.transact("Take Apart", () => {
    for (const w of writes) model.set(w.path, w.value as never);
    // The node stands in for the scene's origin while they are taken out from under it, as a group is ungrouped; what was linked to it here stays too.
    const offset = node.objectOffset;
    if (offset) {
      const at = new THREE.Matrix4().compose(new THREE.Vector3(...offset.position), new THREE.Quaternion(...offset.rotation), new THREE.Vector3(...offset.scale));
      const world = worldOf(id).multiply(MAX_TO_THREE).multiply(at).multiply(MAX_TO_THREE.clone().invert());
      for (const n of Object.values(model.doc.nodes)) if (n.parent === id) relink(n.id, node.parent);
      model.set(`node:${id}/transform`, localUnder(node.parent, world));
    }
    for (const n of nodes) {
      if (node.hidden) model.set(`node:${n}/hidden`, true);
      if (model.doc.nodes[n]!.parent) continue;
      model.set(`node:${n}/parent`, id);
      tops.push(n);
    }
    for (const n of Object.values(model.doc.nodes)) if (n.parent === id) relink(n.id, node.parent);
    deleteNodes([id]);
  });
  selection.set(tops);
  return tops;
}

/** Selected nodes that place a scene. */
const placedSelected = () => selected.value.filter((id) => placedIn(model.doc, model.doc.nodes[id]));
export function registerMakeScene(): void {
  actions.register("asset.makeScene", () => {
    const ids = selectedRoots().filter((id) => !model.doc.nodes[id]!.note);
    if (!ids.length) return;
    const wrong = staysHere(ids);
    if (wrong) return void sayInside(wrong);
    making.value = { ids, name: ids.length === 1 ? model.doc.nodes[ids[0]!]!.name : "" };
  }, () => selected.value.some((id) => !!model.doc.nodes[id]));
  actions.register("asset.takeApart", async () => {
    for (const id of placedSelected()) {
      const { name } = model.doc.nodes[id]!;
      const published = interfaceOf(placedScenes.docOf(placedIn(model.doc, model.doc.nodes[id])!.file) ?? model.doc).inputs.length;
      try {
        const out = await takeApart(id);
        sayInside(`${name} is ${out.length} ${out.length === 1 ? "object" : "objects"} of this scene now${published ? "; its inputs are gone, each thing standing as they had set it" : ""}. Its file is as it was.`);
      } catch (error) {
        sayInside(error instanceof Error ? error.message : String(error));
      }
    }
  }, () => placedSelected().length > 0);
}
