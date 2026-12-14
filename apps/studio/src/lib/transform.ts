// How Move, Rotate and Scale work, as Max's main toolbar sets it: the Reference Coordinate System
// (which axes the gizmo shows and moves along) and the Use Center flyout (what rotation and scale
// turn about). And the values Max's status bar shows and takes: a node's position, rotation and
// scale in Max's own axes (Z up), absolute, or as an offset to apply.
//
// The gizmo never sits on the objects themselves: it is attached to a proxy placed at the centre
// and turned to the coordinate system's axes, and each selected object follows the proxy's change
// (about its own pivot when the centre says so). One path serves one object or many, and the
// gizmo's blue Z points up, as in Max, although three.js's world is Y up.
import * as THREE from "three";
import { ref, watch } from "vue";

import { applyToGizmo, snapProxy } from "./snaps.ts";

import { model, objectOf, partsOf, refreshSelection, selected, tool, viewports } from "./studio.ts";

export type CoordSystem = "view" | "screen" | "world" | "parent" | "local";
export type CenterMode = "pivot" | "selection" | "transform";

/** Max's list, in its order; those not built yet are shown and can't be chosen. */
export const COORD_SYSTEMS: { id: CoordSystem | "gimbal" | "grid" | "working" | "localAligned" | "pick"; label: string; ready: boolean }[] = [
  { id: "view", label: "View", ready: true },
  { id: "screen", label: "Screen", ready: true },
  { id: "world", label: "World", ready: true },
  { id: "parent", label: "Parent", ready: true },
  { id: "local", label: "Local", ready: true },
  { id: "gimbal", label: "Gimbal", ready: false },
  { id: "grid", label: "Grid", ready: false },
  { id: "working", label: "Working", ready: false },
  { id: "localAligned", label: "Local Aligned", ready: false },
  { id: "pick", label: "Pick", ready: false },
];

export const CENTERS: { id: CenterMode; label: string }[] = [
  { id: "pivot", label: "Use Pivot Point Center" },
  { id: "selection", label: "Use Selection Center" },
  { id: "transform", label: "Use Transform Coordinate Center" },
];

/** Max's defaults: View, and Pivot Point Center. */
export const coordSystem = ref<CoordSystem>("view");
export const centerMode = ref<CenterMode>("pivot");
/** Bumped while objects move, for the status bar's readout. */
export const transformTick = ref(0);
/** Where the cursor is on the grid of the view under it, in Max's axes; null off the views. */
export const cursorPoint = ref<[number, number, number] | null>(null);

/** Tracks the cursor for the readout (ViewportsHost calls it on every pointer move). */
export function trackCursor(event: PointerEvent): void {
  const hit = viewports.value?.hitAt(event);
  const p = hit?.point;
  cursorPoint.value = p ? [p.x, -p.z, p.y] : null;
}

// A new coordinate system or centre moves the gizmo at once.
watch([coordSystem, centerMode], () => attachGizmo());

/** Max's world axes as seen in three.js's: X stays, Max's Y is three's −Z, Max's Z is three's Y. */
const MAX_WORLD = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const MAX_WORLD_MATRIX = new THREE.Matrix4().makeRotationFromQuaternion(MAX_WORLD);
const MAX_WORLD_INVERSE = MAX_WORLD_MATRIX.clone().invert();

/** The proxy the gizmo is attached to. */
export const gizmoProxy = new THREE.Object3D();
gizmoProxy.name = "transform gizmo";

interface Follower {
  object: THREE.Object3D;
  start: THREE.Matrix4;
  pivot: THREE.Vector3;
  /** Its own Max axes at its pivot, for Local: each object moves along its own axes. */
  frame: THREE.Matrix4;
}

/** The ids whose parents (all the way up) aren't in the list too. */
function rootsOf(ids: readonly string[]): string[] {
  const set = new Set(ids);
  return ids.filter((id) => {
    for (let p = model.doc.nodes[id]?.parent; p; p = model.doc.nodes[p]?.parent) if (set.has(p)) return false;
    return true;
  });
}
let followers: Follower[] = [];
const proxyStart = new THREE.Matrix4();
let center = new THREE.Vector3();
/** Each object turns and scales about its own pivot. */
let perPivot = false;

/**
 * The node's own Max axes, in three's world: nodes are Groups in three's axes whose contents are
 * turned into Max's object space.
 */
function maxFrameOf(_id: string, object: THREE.Object3D): THREE.Quaternion {
  return object.getWorldQuaternion(new THREE.Quaternion()).multiply(MAX_WORLD);
}

/** A node's world matrix with Max's axes as its local axes. */
function maxMatrixOf(_id: string, object: THREE.Object3D): THREE.Matrix4 {
  object.updateMatrixWorld(true);
  return object.matrixWorld.clone().multiply(MAX_WORLD_MATRIX);
}

function parentFrameOf(object: THREE.Object3D): THREE.Quaternion {
  const parent = object.parent;
  const id = parent?.userData.studioId as string | undefined;
  if (parent && id && model.doc.nodes[id]) return maxFrameOf(id, parent);
  return MAX_WORLD.clone();
}

/** The gizmo's axes for the coordinate system, as seen in view `index` (the active view for null); Local and Parent are `source`'s (the first selected node by default). */
export function frameFor(index: number | null, source: string | undefined = selected.value[0]): THREE.Quaternion {
  const first = source && objectOf(source);
  const v = viewports.value;
  switch (coordSystem.value) {
    case "world":
      return MAX_WORLD.clone();
    case "local":
      return first ? maxFrameOf(source!, first) : MAX_WORLD.clone();
    case "parent":
      return first ? parentFrameOf(first) : MAX_WORLD.clone();
    case "screen": {
      const view = v?.activeView;
      return view ? view.camera.quaternion.clone() : MAX_WORLD.clone();
    }
    case "view": {
      // An axis view's own axes (X right, Y up, Z toward you); World in perspective.
      const view = index === null ? v?.activeView : v?.views[index];
      return view && view.kind !== "perspective" && view.kind !== "orthographic" ? view.camera.quaternion.clone() : MAX_WORLD.clone();
    }
  }
}

function centerFor(objects: { id: string; object: THREE.Object3D }[]): THREE.Vector3 {
  const pivotOf = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
  const one = objects.length === 1 ? objects[0]! : null;
  const selectionCenter = () => {
    const box = new THREE.Box3();
    for (const { id } of objects) for (const part of partsOf(id)) box.expandByObject(part);
    return box.isEmpty() ? pivotOf(objects[0]!.object) : box.getCenter(new THREE.Vector3());
  };
  if (coordSystem.value === "local") return pivotOf(objects[0]!.object);
  if (centerMode.value === "pivot") return one ? pivotOf(one.object) : selectionCenter();
  if (centerMode.value === "selection") return selectionCenter();
  // Transform Coordinate Center: the coordinate system's origin.
  if (coordSystem.value === "parent") {
    const parent = objects[0]!.object.parent;
    return parent?.userData.studioId ? pivotOf(parent) : new THREE.Vector3();
  }
  return new THREE.Vector3();
}

/** Puts the gizmo on the selection for the tool in use, or takes it away. */
/** At a sub-object level the gizmo is the level's (subobjects.ts registers it, so the two don't import each other). */
let subObjectGizmo: () => boolean = () => false;
export const setSubObjectGizmo = (attach: () => boolean) => (subObjectGizmo = attach);
/** With a Boolean's operand picked, the gizmo is the operand's (booleanOperands.ts registers it). */
let operandGizmo: () => boolean = () => false;
export const setOperandGizmo = (attach: () => boolean) => (operandGizmo = attach);

export function attachGizmo(): void {
  const v = viewports.value;
  if (!v) return;
  // The selection's roots only: a node whose parent is selected too moves with it, not twice.
  const objects = rootsOf(selected.value)
    .map((id) => ({ id, object: objectOf(id) }))
    .filter((o): o is { id: string; object: THREE.Object3D } => !!o.object);
  const mode = tool.value === "select" ? null : tool.value;
  if (subObjectGizmo() || operandGizmo()) {
    followers = [];
    return;
  }
  if (!mode || !objects.length || v.pointerTool) {
    followers = [];
    return v.setTransform(null, null);
  }
  // Nodes arrive with Max's matrices and matrixAutoUpdate off; the gizmo works on position,
  // quaternion and scale, so a node takes them from its matrix the first time it is moved.
  for (const { object } of objects) {
    if (!object.matrixAutoUpdate) {
      object.matrix.decompose(object.position, object.quaternion, object.scale);
      object.matrixAutoUpdate = true;
    }
    object.updateMatrixWorld(true);
  }
  center = centerFor(objects);
  perPivot = coordSystem.value === "local" || centerMode.value === "pivot";
  gizmoProxy.position.copy(center);
  gizmoProxy.quaternion.copy(frameFor(null));
  gizmoProxy.scale.set(1, 1, 1);
  gizmoProxy.updateMatrixWorld(true);
  proxyStart.copy(gizmoProxy.matrixWorld);
  followers = objects.map(({ id, object }) => {
    const pivot = object.getWorldPosition(new THREE.Vector3());
    return { object, start: object.matrixWorld.clone(), pivot, frame: new THREE.Matrix4().compose(pivot, maxFrameOf(id, object), new THREE.Vector3(1, 1, 1)) };
  });
  v.setTransform(mode, gizmoProxy);
  applyToGizmo();
  v.onGizmoView = turnToView;
}

/** Max's View system differs per viewport: the gizmo turns as each view draws it (not mid-drag). */
function turnToView(index: number) {
  if (coordSystem.value !== "view" || viewports.value?.gizmo.dragging || !followers.length) return;
  gizmoProxy.quaternion.copy(frameFor(index));
  gizmoProxy.updateMatrixWorld(true);
  proxyStart.copy(gizmoProxy.matrixWorld);
}

/** Moves each selected object by the proxy's change since the drag began. */
export function followGizmo(): void {
  if (!followers.length) return;
  // Snaps move the proxy to the grid, a vertex or a pivot, along the axes being dragged.
  const controls = viewports.value?.gizmo.controls;
  if (controls?.mode === "translate") snapProxy(gizmoProxy, controls.axis);
  gizmoProxy.updateMatrixWorld(true);
  const change = gizmoProxy.matrixWorld.clone().multiply(proxyStart.clone().invert());
  // The drag in the gizmo's own axes, for Local to replay in each object's.
  const inGizmo = proxyStart.clone().invert().multiply(gizmoProxy.matrixWorld);
  const offset = new THREE.Matrix4();
  for (const { object, start, pivot, frame } of followers) {
    let own = change;
    if (coordSystem.value === "local") own = frame.clone().multiply(inGizmo).multiply(frame.clone().invert());
    else if (perPivot) {
      // The same change about the object's own pivot instead of the centre.
      const d = pivot.clone().sub(center);
      own = offset.makeTranslation(d.x, d.y, d.z).multiply(change).multiply(new THREE.Matrix4().makeTranslation(-d.x, -d.y, -d.z));
    }
    const world = own.clone().multiply(start);
    const local = object.parent ? object.parent.matrixWorld.clone().invert().multiply(world) : world;
    local.decompose(object.position, object.quaternion, object.scale);
    object.updateMatrixWorld(true);
  }
  refreshSelection();
  transformTick.value++;
}

/** Position, rotation (Euler XYZ, degrees) and scale (percent) in Max's world axes. */
export interface MaxTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

export function maxTransformOf(id: string): MaxTransform | null {
  const object = objectOf(id);
  if (!object) return null;
  const m = MAX_WORLD_INVERSE.clone().multiply(maxMatrixOf(id, object));
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  // Max's Euler XYZ turns about X, then Y, then Z, each about the fixed axes: three's order "ZYX".
  const e = new THREE.Euler().setFromQuaternion(q, "ZYX");
  const deg = THREE.MathUtils.radToDeg;
  return { position: [p.x, p.y, p.z], rotation: [deg(e.x), deg(e.y), deg(e.z)], scale: [s.x * 100, s.y * 100, s.z * 100] };
}

/** Sets a node's world transform from Max values, as one undo step for a document node. */
function setMaxTransform(id: string, values: MaxTransform, label: string) {
  const object = objectOf(id);
  if (!object) return;
  const rad = THREE.MathUtils.degToRad;
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(values.rotation[0]), rad(values.rotation[1]), rad(values.rotation[2]), "ZYX"));
  const maxWorld = new THREE.Matrix4().compose(new THREE.Vector3(...values.position), q, new THREE.Vector3(...values.scale).multiplyScalar(0.01));
  const world = MAX_WORLD_MATRIX.clone().multiply(maxWorld).multiply(MAX_WORLD_INVERSE);
  const local = object.parent ? object.parent.matrixWorld.clone().invert().multiply(world) : world;
  if (!object.matrixAutoUpdate) object.matrixAutoUpdate = true;
  local.decompose(object.position, object.quaternion, object.scale);
  object.updateMatrixWorld(true);
  if (model.doc.nodes[id]) {
    model.set(`node:${id}/transform`, { position: object.position.toArray(), rotation: object.quaternion.toArray(), scale: object.scale.toArray() }, { label, merge: `type-in:${id}:${label}` });
  } else {
    refreshSelection();
    viewports.value?.requestRender();
  }
  transformTick.value++;
}

export type TransformKind = "position" | "rotation" | "scale";
const LABELS: Record<TransformKind, string> = { position: "Move", rotation: "Rotate", scale: "Scale" };

/** Max's Absolute mode: the one selected node's value on an axis becomes `value`. */
export function setAbsolute(id: string, kind: TransformKind, axis: 0 | 1 | 2, value: number): void {
  const current = maxTransformOf(id);
  if (!current) return;
  current[kind][axis] = value;
  setMaxTransform(id, current, LABELS[kind]);
}

/**
 * Max's Offset mode: every selected node moves by `value` along a world axis, turns by `value`
 * degrees about it at its pivot, or scales by `value` percent along it.
 */
export function applyOffset(kind: TransformKind, axis: 0 | 1 | 2, value: number): void {
  // Roots only, as the gizmo: a child moves with its selected parent, not twice.
  const ids = rootsOf(selected.value);
  if (!ids.length || !value) return;
  const apply = () => {
    for (const id of ids) {
      const current = maxTransformOf(id);
      if (!current) continue;
      if (kind === "position") current.position[axis] += value;
      else if (kind === "scale") current.scale[axis] *= 1 + value / 100;
      else {
        const rad = THREE.MathUtils.degToRad;
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...current.rotation.map(rad) as [number, number, number], "ZYX"));
        const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0), rad(value));
        const e = new THREE.Euler().setFromQuaternion(turn.multiply(q), "ZYX");
        current.rotation = [e.x, e.y, e.z].map(THREE.MathUtils.radToDeg) as [number, number, number];
      }
      setMaxTransform(id, current, LABELS[kind]);
    }
  };
  // A spinner drag is one undo step.
  if (ids.some((id) => model.doc.nodes[id])) model.transact(LABELS[kind], apply, { merge: `offset:${kind}:${axis}` });
  else apply();
}
