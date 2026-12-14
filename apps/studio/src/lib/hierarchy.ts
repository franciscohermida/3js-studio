// Max's hierarchy tools. Select and Link (drag from a child onto its parent in the views) and
// Unlink Selection; the Hierarchy panel's Pivot: Affect Pivot Only (the gizmo moves the pivot and
// leaves the object and its children where they are), Affect Object Only (it moves the object
// and leaves the pivot), Center to Object, Align to World, Reset Pivot.
//
// A node's pivot is its transform; where its object sits relative to the pivot is its object
// offset (in Max's object space). Moving one without the other is a change to both.
import { type Id, pickTarget, type Transform } from "@3js-studio/scene";
import type { PointerTool } from "@3js-studio/viewport";
import * as THREE from "three";
import { ref, watch } from "vue";

import { linkTo, localUnder, selectedRoots, worldOf } from "./organise.ts";
import { attachGizmo, model, nodeIdOf, objectOf, onToolChange, partsOf, selected, setTool, viewports } from "./studio.ts";

export type PivotMode = "none" | "pivot" | "object";
/** Hierarchy > Pivot > Adjust Pivot: what the transform tools move. */
export const pivotMode = ref<PivotMode>("none");
watch(pivotMode, () => attachGizmo());

/** Max's object space in three's (the inside of every node). */
const R = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
const R_INVERSE = R.clone().invert();

const matrixOf = (t: Transform | undefined) =>
  t ? new THREE.Matrix4().compose(new THREE.Vector3(...t.position), new THREE.Quaternion(...t.rotation), new THREE.Vector3(...t.scale)) : new THREE.Matrix4();

function transformOf(m: THREE.Matrix4): Transform {
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  return { position: p.toArray(), rotation: q.toArray() as Transform["rotation"], scale: s.toArray() };
}

interface Before {
  id: Id;
  world: THREE.Matrix4;
  local: Transform;
  offset: THREE.Matrix4;
  children: { id: Id; local: THREE.Matrix4 }[];
}

/** Where things were before a pivot drag or command. */
function before(id: Id): Before {
  const node = model.doc.nodes[id]!;
  return {
    id,
    world: worldOf(id),
    local: structuredClone(node.transform),
    offset: matrixOf(node.objectOffset),
    children: Object.values(model.doc.nodes)
      .filter((n) => n.parent === id)
      .map((n) => ({ id: n.id, local: matrixOf(n.transform) })),
  };
}

/** The pivot moved to `world`; the object and the children stay where they were. */
function keepObject(b: Before, world: THREE.Matrix4) {
  const back = world.clone().invert().multiply(b.world);
  model.set(`node:${b.id}/transform`, localUnder(model.doc.nodes[b.id]!.parent, world));
  model.set(`node:${b.id}/objectOffset`, transformOf(R_INVERSE.clone().multiply(back).multiply(R).multiply(b.offset)));
  for (const c of b.children) model.set(`node:${c.id}/transform`, transformOf(back.clone().multiply(c.local)));
}

/** The object moved by `delta` (in the world); the pivot and the children stay. */
function keepPivot(b: Before, delta: THREE.Matrix4) {
  model.set(`node:${b.id}/transform`, b.local);
  const inObject = b.world.clone().invert().multiply(delta).multiply(b.world);
  model.set(`node:${b.id}/objectOffset`, transformOf(R_INVERSE.clone().multiply(inObject).multiply(R).multiply(b.offset)));
}

let dragging: Before[] | null = null;

/** A transform drag began while a pivot mode is on (studio.ts' recordTransforms calls it). */
export function beginPivotDrag(ids: Id[]): void {
  dragging = pivotMode.value === "none" ? null : ids.filter((id) => model.doc.nodes[id]).map(before);
}

/** After the drag moved the nodes' Groups: turns that into a pivot or an object move. */
export function applyPivotDrag(): void {
  if (!dragging) return;
  for (const b of dragging) {
    const group = objectOf(b.id);
    if (!group) continue;
    group.updateMatrixWorld(true);
    const world = group.matrixWorld.clone();
    if (pivotMode.value === "pivot") keepObject(b, world);
    else keepPivot(b, world.clone().multiply(b.world.clone().invert()));
  }
}

export const endPivotDrag = () => (dragging = null);

const pivotTargets = () => selected.value.filter((id) => model.doc.nodes[id]?.object);

/** Center to Object: the pivot to the centre of the object's box. */
export function centerToObject(): void {
  const ids = pivotTargets();
  if (!ids.length) return;
  model.transact("Center to Object", () => {
    for (const id of ids) {
      const box = new THREE.Box3();
      for (const part of partsOf(id)) box.expandByObject(part);
      if (box.isEmpty()) continue;
      const b = before(id);
      const world = b.world.clone().setPosition(box.getCenter(new THREE.Vector3()));
      keepObject(b, world);
    }
  });
}

/** Align to World: the pivot turned to the world's axes (Max's, Z up), where it is. */
export function alignToWorld(): void {
  const ids = pivotTargets();
  if (!ids.length) return;
  model.transact("Align to World", () => {
    for (const id of ids) {
      const b = before(id);
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const s = new THREE.Vector3();
      b.world.decompose(p, q, s);
      // A node's Max axes are its Group's turned by R, so the world's axes are a Group unturned.
      keepObject(b, new THREE.Matrix4().compose(p, new THREE.Quaternion(), s));
    }
  });
}

/** Reset Pivot: the pivot back where the object's own space is (no offset). */
export function resetPivot(): void {
  const ids = pivotTargets().filter((id) => model.doc.nodes[id]?.objectOffset);
  if (!ids.length) return;
  model.transact("Reset Pivot", () => {
    for (const id of ids) {
      const b = before(id);
      keepObject(b, b.world.clone().multiply(R).multiply(b.offset).multiply(R_INVERSE));
    }
  });
}

// Select and Link: press on the children, release on the parent.
let linking: Id[] | null = null;
/**
 * The dashed line Max draws while linking, from where the drag began to the pointer, in the page's pixels (ViewportArea
 * draws it): without it nothing showed that a link was being made.
 */
export const linkLine = ref<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

const linkTool: PointerTool = {
  cursor: "alias",
  down(hit) {
    const surface = viewports.value?.surfaceAt(hit.event, hit.view);
    const id = surface && nodeIdOf(surface.object);
    if (!id || !model.doc.nodes[id]) return void (linking = null);
    const target = pickTarget(model.doc, id);
    linking = selected.value.includes(target) ? selectedRoots() : [target];
    linkLine.value = { x1: hit.event.clientX, y1: hit.event.clientY, x2: hit.event.clientX, y2: hit.event.clientY };
  },
  move(hit, pressed) {
    if (!pressed || !linking || !linkLine.value) return;
    linkLine.value = { ...linkLine.value, x2: hit.event.clientX, y2: hit.event.clientY };
  },
  up(hit) {
    const children = linking;
    linking = null;
    linkLine.value = null;
    const surface = viewports.value?.surfaceAt(hit.event, hit.view);
    const id = surface && nodeIdOf(surface.object);
    if (!children || !id) return;
    const parent = pickTarget(model.doc, id);
    if (!children.includes(parent)) linkTo(parent, children);
  },
  cancel() {
    linking = null;
    linkLine.value = null;
    setTool("select");
  },
};

/** Whether Select and Link is the tool in use. */
export const linkingTool = ref(false);

export function startLinking(): void {
  setTool("select");
  linkingTool.value = true;
  const v = viewports.value;
  if (v) v.pointerTool = linkTool;
  attachGizmo();
}

/** Puts Select and Link down when another tool is chosen; studio.ts calls it once it has loaded (the two import each other). */
export function initHierarchy(): void {
  onToolChange(() => {
    if (!linkingTool.value) return;
    linkingTool.value = false;
    const v = viewports.value;
    if (v?.pointerTool === linkTool) v.pointerTool = null;
  });
}

/** Unlink Selection: the selected nodes to the top, keeping where they are. */
export const unlinkSelection = () => linkTo(null);

