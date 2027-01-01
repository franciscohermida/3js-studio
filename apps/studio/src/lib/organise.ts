// Organising the scene as Max's Group menu, layers and display commands do it, each one undo step:
// Group, Ungroup, Open, Close, Detach, Explode; Hide and Freeze (the selection, or everything back);
// Isolate Selection (a view state, not in the document, as in Max); layers made, renamed, set
// current, hidden, frozen, and nodes moved onto them; nodes linked under others.
import { childrenOf, DEFAULT_LAYER, linkRefusal, newId, reframeWrites, type SceneNode, subtree, type Transform } from "@3js-studio/scene";
import * as THREE from "three";
import { ref } from "vue";

import { changeInside, closeInside, heldByInput, hidesInside, insideOf, isInside, isPlacement, openAround, opened, openInside, sayInside, splitInside, unhideInside, unopenable } from "./inside.ts";
import { isolation, model, objectOf, partsOf, sceneView, selected, selection, viewports, WIRE_COLORS } from "./studio.ts";

const matrixOf = (t: Transform) => new THREE.Matrix4().compose(new THREE.Vector3(...t.position), new THREE.Quaternion(...t.rotation), new THREE.Vector3(...t.scale));

function transformOf(m: THREE.Matrix4): Transform {
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  return { position: p.toArray(), rotation: q.toArray() as Transform["rotation"], scale: s.toArray() };
}

/** A node's world matrix, from the document (parents' transforms down to it). */
export function worldOf(id: string | null): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  for (let n = id ? model.doc.nodes[id] : undefined; n; n = n.parent ? model.doc.nodes[n.parent] : undefined) m.premultiply(matrixOf(n.transform));
  return m;
}

/** The transform that puts a node at `world` under `parent`. */
export function localUnder(parent: string | null, world: THREE.Matrix4): Transform {
  return transformOf(worldOf(parent).invert().multiply(world));
}

/** Writes a node's place as another frame has it (its parent changed; `pivot`, its own pivot moved), its joint standing where it was. */
export const reframe = (id: string, transform: Transform, of: { pivot?: boolean } = {}): void => reframeWrites(model.doc, id, transform, of).forEach((w) => model.set(w.path, w.value));

/** Links a node under another (or to the top), keeping where it is in the world. */
export function relink(id: string, parent: string | null) {
  const world = worldOf(id);
  model.set(`node:${id}/parent`, parent);
  reframe(id, localUnder(parent, world));
}

/** The selected nodes that aren't inside another selected one. */
export function selectedRoots(): string[] {
  const set = new Set(selected.value);
  return selected.value.filter((id) => {
    for (let p = model.doc.nodes[id]?.parent; p; p = model.doc.nodes[p]?.parent) if (set.has(p)) return false;
    return !!model.doc.nodes[id];
  });
}

/** The next free name in Max's style: Group001, Box002. */
export function nextName(base: string): string {
  const stem = base.replace(/\d+$/, "");
  const taken = new Set(Object.values(model.doc.nodes).map((n) => n.name));
  for (let k = 1; ; k++) {
    const name = `${stem}${String(k).padStart(3, "0")}`;
    if (!taken.has(name)) return name;
  }
}

/** Max's Group: a head at the centre of the selection's box, the selection linked under it, closed. */
export function group(): void {
  const roots = selectedRoots();
  if (!roots.length) return;
  const box = new THREE.Box3();
  for (const id of roots) {
    objectOf(id)?.updateMatrixWorld(true);
    for (const part of partsOf(id)) box.expandByObject(part);
  }
  const center = box.isEmpty() ? new THREE.Vector3().setFromMatrixPosition(worldOf(roots[0]!)) : box.getCenter(new THREE.Vector3());
  const parents = new Set(roots.map((id) => model.doc.nodes[id]!.parent));
  const parent = parents.size === 1 ? [...parents][0]! : null;
  const first = model.doc.nodes[roots[0]!]!;
  const head: SceneNode = {
    id: newId(),
    name: nextName("Group"),
    parent,
    transform: localUnder(parent, new THREE.Matrix4().makeTranslation(center.x, center.y, center.z)),
    object: null,
    layer: first.layer,
    wireColor: first.wireColor,
    group: { open: false },
  };
  model.transact("Group", () => {
    model.set(`node:${head.id}`, head);
    for (const id of roots) relink(id, head.id);
  });
  selection.set([head.id]);
}

const heads = () => selectedRoots().filter((id) => model.doc.nodes[id]?.group);

/** Max's Ungroup: the selected groups' members step out to where the group was linked. */
export function ungroup(): void {
  const list = heads();
  if (!list.length) return;
  const freed: string[] = [];
  model.transact("Ungroup", () => {
    for (const id of list) {
      const head = model.doc.nodes[id]!;
      for (const child of childrenOf(model.doc, id)) {
        relink(child.id, head.parent);
        freed.push(child.id);
      }
      model.set(`node:${id}`, undefined);
    }
  });
  selection.set(freed);
}

/** Max's Explode: ungroups every group inside the selected ones too. */
export function explode(): void {
  const list = heads();
  if (!list.length) return;
  const freed: string[] = [];
  model.transact("Explode", () => {
    for (const id of list) {
      const outer = model.doc.nodes[id]!;
      const inside = subtree(model.doc, id);
      for (const n of inside) {
        if (n.group || n.id === id) continue;
        // Everything that isn't a group comes out to where the outermost group was linked, unless
        // its parent is a real object (a hierarchy inside the group stays).
        const parent = n.parent ? model.doc.nodes[n.parent] : undefined;
        if (!parent || parent.group) {
          relink(n.id, outer.parent);
          freed.push(n.id);
        }
      }
      for (const n of inside) if (n.group) model.set(`node:${n.id}`, undefined);
    }
  });
  selection.set(freed);
}

/** Max's Open: the selected groups' members can be picked one by one. */
export function openGroup(): void {
  // A placed scene opens the same way: what it exposes is then picked one by one.
  const placements = selected.value.filter((id) => !opened.value.has(id) && !unopenable(id));
  placements.forEach(openInside);
  const no = selected.value.length === 1 && !placements.length && !opened.value.has(selected.value[0]!) && isPlacement(selected.value[0]!) ? unopenable(selected.value[0]!) : null;
  if (no) sayInside(no);
  const list = heads().filter((id) => !model.doc.nodes[id]!.group!.open);
  if (!list.length) return;
  model.transact("Open Group", () => list.forEach((id) => model.set(`node:${id}/group/open`, true)));
}

/** Max's Close: the open group a selected member is in (or a selected open group) closes again. */
export function closeGroup(): void {
  const around = new Set(selected.value.flatMap((id) => openAround(id) ?? []));
  if (around.size) return void [...around].forEach(closeInside);
  const found = new Set<string>();
  for (const id of selected.value) {
    for (let n = model.doc.nodes[id]; n; n = n.parent ? model.doc.nodes[n.parent] : undefined)
      if (n.group?.open) {
        found.add(n.id);
        break;
      }
  }
  if (!found.size) return;
  model.transact("Close Group", () => found.forEach((id) => model.set(`node:${id}/group/open`, false)));
  selection.set([...found]);
}

/** Max's Detach: selected members of an open group leave it. */
export function detach(): void {
  const list = selected.value.filter((id) => {
    const parent = model.doc.nodes[model.doc.nodes[id]?.parent ?? ""];
    return parent?.group;
  });
  if (!list.length) return;
  model.transact("Detach", () => {
    for (const id of list) relink(id, model.doc.nodes[model.doc.nodes[id]!.parent!]!.parent);
  });
}

/** Links the selection (or `ids`) under `parent`, keeping where it is; a group head takes them in. */
export function linkTo(parent: string | null, ids: string[] = selectedRoots()): void {
  // A node can't go under itself or anything inside it.
  const inside = (id: string) => parent !== null && subtree(model.doc, id).some((n) => n.id === parent);
  const free = ids.filter((id) => model.doc.nodes[id] && !inside(id) && model.doc.nodes[id]!.parent !== parent);
  const refused = free.map((id) => linkRefusal(model.doc, id, parent));
  const list = free.filter((_, k) => !refused[k]);
  const why = refused.find((r) => r);
  if (why) sayInside(`${why}.`);
  if (!list.length) return;
  model.transact(parent ? "Link" : "Unlink", () => list.forEach((id) => relink(id, parent)));
}

// Hide and freeze.
/** The selection, with every group's members (hiding or freezing a group takes them along; a linked parent doesn't). */
export const withGroupMembers = () => selected.value.filter((id) => model.doc.nodes[id]).flatMap((id) => (model.doc.nodes[id]?.group ? subtree(model.doc, id).map((n) => n.id) : [id]));

export function hideSelection(): void {
  const ids = withGroupMembers();
  const inside = selected.value.filter(isInside);
  if (!ids.length && !inside.length) return;
  const held = new Set(inside.filter((id) => heldByInput(insideOf(id)!, "hidden")));
  model.transact("Hide Selection", () => {
    ids.forEach((id) => model.set(`node:${id}/hidden`, true));
    inside.forEach((id) => held.has(id) || changeInside(id, { hidden: true }));
  });
  if (held.size) sayInside(heldByInput(insideOf([...held][0]!)!, "hidden")!);
  selection.set([...held]);
}

/** Hide Unselected (Alt+I): everything shown that isn't selected (nor in a selected group, nor above the selection). */
export function hideUnselected(): void {
  // The placement an object inside is in stays with it.
  const keep = new Set([...withGroupMembers(), ...selected.value.filter(isInside).map((id) => splitInside(id)[0])]);
  for (const id of [...keep]) for (let p = model.doc.nodes[id]?.parent; p; p = model.doc.nodes[p]?.parent) keep.add(p);
  const ids = Object.values(model.doc.nodes).filter((n) => !keep.has(n.id) && !n.hidden && n.object).map((n) => n.id);
  if (ids.length) model.transact("Hide Unselected", () => ids.forEach((id) => model.set(`node:${id}/hidden`, true)));
}

export function unhideAll(): void {
  const ids = Object.values(model.doc.nodes).filter((n) => n.hidden).map((n) => n.id);
  if (ids.length || hidesInside())
    model.transact("Unhide All", () => {
      ids.forEach((id) => model.set(`node:${id}/hidden`, undefined));
      unhideInside();
    });
}

export function freezeSelection(): void {
  const ids = withGroupMembers();
  if (!ids.length) return;
  model.transact("Freeze Selection", () => ids.forEach((id) => model.set(`node:${id}/frozen`, true)));
  selection.clear();
}

export function unfreezeAll(): void {
  const ids = Object.values(model.doc.nodes).filter((n) => n.frozen).map((n) => n.id);
  if (ids.length) model.transact("Unfreeze All", () => ids.forEach((id) => model.set(`node:${id}/frozen`, undefined)));
}

/** Isolate Selection (Alt+Q): everything else leaves the views until it is ended; not in the document or undo, as in Max. */
export const isolated = ref<Set<string> | null>(null);

export function toggleIsolate(): void {
  if (isolated.value) {
    isolated.value = null;
  } else {
    // An object inside a placement goes with the whole of it: a view hides nodes.
    const ids = selected.value.flatMap((id) => subtree(model.doc, splitInside(id)[0]).map((n) => n.id));
    if (!ids.length) return;
    isolated.value = new Set(ids);
    viewports.value?.zoomExtents(selected.value.flatMap((id) => partsOf(id)));
  }
  isolation.nodes = isolated.value;
  sceneView.refreshVisibility();
}

// Layers.
export function newLayer(withSelection = true): string {
  const taken = new Set(Object.values(model.doc.layers).map((l) => l.name));
  let k = 1;
  while (taken.has(`Layer${String(k).padStart(3, "0")}`)) k++;
  const id = newId();
  // A note's marks linked under the selection stay on the Notes layer.
  const ids = withSelection ? selected.value.flatMap((s) => subtree(model.doc, s).filter((n) => !n.note || n.id === s).map((n) => n.id)) : [];
  model.transact("Create New Layer", () => {
    model.set(`layer:${id}`, { id, name: `Layer${String(k).padStart(3, "0")}`, parent: null, hidden: false, frozen: false, renderable: true });
    for (const n of ids) model.set(`node:${n}/layer`, id);
    model.set("scene/currentLayer", id);
  });
  return id;
}

export function moveToLayer(layer: string, ids: string[] = selected.value.flatMap((s) => subtree(model.doc, s).filter((n) => !n.note || n.id === s).map((n) => n.id))): void {
  const list = ids.filter((id) => model.doc.nodes[id] && model.doc.nodes[id]!.layer !== layer);
  if (list.length) model.transact("Move to Layer", () => list.forEach((id) => model.set(`node:${id}/layer`, layer)));
}

export const setCurrentLayer = (layer: string) => model.set("scene/currentLayer", layer, { label: "Set Current Layer" });
export const renameLayer = (layer: string, name: string) => model.set(`layer:${layer}/name`, name, { label: "Rename Layer" });
export const renameNode = (id: string, name: string) => model.set(`node:${id}/name`, name, { label: "Rename" });
export const setLayerFlag = (layer: string, flag: "hidden" | "frozen" | "renderable", on: boolean) =>
  model.set(`layer:${layer}/${flag}`, on, { label: `${on ? "" : "Un"}${flag === "hidden" ? "hide" : flag === "frozen" ? "freeze" : "render"} Layer` });
export const setNodeFlag = (id: string, flag: "hidden" | "frozen", on: boolean) =>
  model.set(`node:${id}/${flag}`, on || undefined, { label: `${on ? "" : "Un"}${flag === "hidden" ? "hide" : "freeze"}` });

/** Deletes an empty layer; Max's default layer stays. */
export function deleteLayer(layer: string): void {
  if (layer === DEFAULT_LAYER || Object.values(model.doc.nodes).some((n) => n.layer === layer)) return;
  model.transact("Delete Layer", () => {
    for (const l of Object.values(model.doc.layers)) if (l.parent === layer) model.set(`layer:${l.id}/parent`, null);
    if (model.doc.currentLayer === layer) model.set("scene/currentLayer", DEFAULT_LAYER);
    model.set(`layer:${layer}`, undefined);
  });
}

export const randomWireColor = () => WIRE_COLORS[Math.floor(Math.random() * WIRE_COLORS.length)]!;
