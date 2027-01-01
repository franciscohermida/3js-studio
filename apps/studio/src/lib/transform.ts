// How Move, Rotate and Scale work, as Max's main toolbar sets it: the Reference Coordinate System
// (which axes the gizmo shows and moves along) and the Use Center flyout (what rotation and scale
// turn about). And the values Max's status bar shows and takes: a node's position, rotation and
// scale in Max's own axes (Z up), absolute, or as an offset to apply.
//
// The gizmo never sits on the objects themselves: it is attached to a proxy placed at the centre
// and turned to the coordinate system's axes, and each selected object follows the proxy's change
// (about its own pivot when the centre says so). One path serves one object or many, and the
// gizmo's blue Z points up, as in Max, although three.js's world is Y up.
import { goesWith, heldPlace, jointRotation, type Vec3 } from "@3js-studio/scene";
import * as THREE from "three";
import { ref, watch } from "vue";

import { heldByInput, insideOf, isInside, keepHandle, parentOf, sayInside } from "./inside.ts";
import { handleSet, type Hold, holdHandle } from "./ikHandles.ts";
import { jointDrag, jointGizmo, jointOf, turnOf, typedAngle } from "./joints.ts";
import { pivotMode } from "./hierarchy.ts";
import { applyToGizmo, jointRing, snapProxy } from "./snaps.ts";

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
  /** A jointed one's turn under its parent as the drag began, and what its joint makes of one asked for. */
  joint?: { start: THREE.Quaternion; held: ReturnType<typeof jointDrag> };
  /** An IK handle: it stays where its joints put it, and `wanted` is where the drag would have it. */
  pull?: { hold: Hold; wanted: THREE.Matrix4 | null };
}

/** The ids whose parents (all the way up) aren't in the list too. */
export function rootsOf(ids: readonly string[]): string[] {
  const set = new Set(ids);
  return ids.filter((id) => {
    // One that stands on what another carries goes with that.
    if (!isInside(id) && goesWith(model.doc, id, set)) return false;
    for (let p = parentOf(id); p; p = parentOf(p)) if (set.has(p)) return false;
    return true;
  });
}
let followers: Follower[] = [];
/** Whether a snap has the gizmo now, rather than the pointer. */
let snapped = false;
const proxyStart = new THREE.Matrix4();
let center = new THREE.Vector3();
/** Which way round the one ring of a jointed part its angle grows. */
let ringWay: 1 | -1 = 1;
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
  if (parent && ((id && model.doc.nodes[id]) || parent.userData.insideFrame)) return maxFrameOf(id ?? "", parent);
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
    return parent?.userData.studioId || parent?.userData.insideFrame ? pivotOf(parent) : new THREE.Vector3();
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

/** Whether all that is selected is IK handles: with Select on they have Move's gizmo too, since moving is all a handle is for. */
export const onlyHandles = (): boolean => selected.value.length > 0 && selected.value.every((id) => handleSet(id));
export function attachGizmo(): void {
  const v = viewports.value;
  if (!v) return;
  // The selection's roots only: a node whose parent is selected too moves with it, not twice.
  const objects = rootsOf(selected.value)
    .map((id) => ({ id, object: objectOf(id) }))
    .filter((o): o is { id: string; object: THREE.Object3D } => !!o.object);
  const mode = tool.value !== "select" ? tool.value : onlyHandles() ? "translate" : null;
  // What an input of its own scene sets isn't dragged from here: the panel says which.
  const channel = mode && ({ translate: "position", rotate: "rotation", scale: "scale" } as const)[mode];
  const free = objects.filter(({ id }) => {
    const at = channel && isInside(id) ? insideOf(id) : null;
    // One pulled goes by the joints, which know what an input may set.
    return !at || (channel !== "scale" && !!at.node.handle) || !heldByInput(at, channel!);
  });
  if (free.length < objects.length) objects.splice(0, objects.length, ...free);
  jointRing.value = null;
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
  // A part that turns by a joint does so about it alone, whatever the coordinate system and centre.
  const turned = mode === "rotate" && pivotMode.value === "none" ? objects.filter((o) => turnOf(o.id)) : [];
  const joint = objects.length === 1 && turned[0] ? jointGizmo(turned[0].id, maxFrameOf(turned[0].id, turned[0].object)) : null;
  if (joint) {
    jointRing.value = joint.ring;
    ringWay = joint.way;
    center = objects[0]!.object.getWorldPosition(new THREE.Vector3());
    gizmoProxy.position.copy(center);
    gizmoProxy.quaternion.copy(joint.frame);
  }
  gizmoProxy.scale.set(1, 1, 1);
  gizmoProxy.updateMatrixWorld(true);
  proxyStart.copy(gizmoProxy.matrixWorld);
  followers = objects.map(({ id, object }) => {
    const pivot = object.getWorldPosition(new THREE.Vector3());
    return { object, start: object.matrixWorld.clone(), pivot, frame: new THREE.Matrix4().compose(pivot, maxFrameOf(id, object), new THREE.Vector3(1, 1, 1)), ...(turned.some((o) => o.id === id) && { joint: { start: object.quaternion.clone(), held: jointDrag(id) } }), ...pullOf(id, object, mode) };
  });
  v.setTransform(mode, gizmoProxy);
  applyToGizmo();
  v.onGizmoView = turnToView;
}

/** A handle's pull, where the tool in use pulls it: a pivot being moved, and Scale, are about the handle itself. */
function pullOf(id: string, object: THREE.Object3D, mode: "translate" | "rotate" | "scale"): Pick<Follower, "pull"> {
  const hold = mode !== "scale" && pivotMode.value === "none" ? holdHandle(id, object) : null;
  return hold ? { pull: { hold, wanted: null } } : {};
}
/** Whether the drag under way pulls it, so its own place isn't written. */
export const isPulled = (id: string): boolean => followers.some((f) => f.pull && f.object.userData.studioId === id);
let swinging = false;
/** When the joints were last turned, in ms: 0 before a drag's first. */
let swungAt = 0;
/**
 * Turns the joints of the handles being dragged, in the edit under way: once a frame, however often the pointer says where
 * it is, just before the frame is drawn, so the arm is never a frame behind the gizmo. `last` finishes it at once.
 */
export function pullHandles(last: boolean): void {
  if (last) {
    swinging = false;
    swungAt = 0;
    stepHandles(true);
  } else {
    swinging = true;
    viewports.value?.requestRender();
  }
}
/** At the start of a frame: the pull that waits for it, if any. */
export function swingHandles(): void {
  if (!swinging) return;
  swinging = false;
  if (model.inProgress && viewports.value?.gizmo.dragging) model.transact("Move", () => stepHandles(false));
}
/** The ray of a view's camera through where a matrix stands. */
function rayTo(camera: THREE.Camera, at: THREE.Matrix4): THREE.Ray {
  const p = new THREE.Vector3().setFromMatrixPosition(at);
  const eye = camera.getWorldPosition(new THREE.Vector3());
  if (camera instanceof THREE.PerspectiveCamera) return new THREE.Ray(eye, p.sub(eye).normalize());
  const way = camera.getWorldDirection(new THREE.Vector3());
  return new THREE.Ray(p.addScaledVector(way, -1), way);
}
function stepHandles(last: boolean): void {
  const pulled = followers.filter((f) => f.pull?.wanted);
  if (!pulled.length) return;
  const turn = viewports.value?.gizmo.controls.mode === "rotate";
  let there = true;
  const now = performance.now(), seconds = swungAt ? (now - swungAt) / 1000 : 0;
  if (!last) swungAt = now;
  // Dragged by its middle, any way at all: the pointer's ray says more than the point of the gizmo's plane on it.
  const { controls } = viewports.value!.gizmo;
  const free = !turn && !snapped && controls.axis === "XYZ";
  for (const { pull } of pulled) if (!pull!.hold.to(pull!.wanted!, { turn, last, seconds, ray: free ? rayTo(controls.camera, pull!.wanted!) : null })) there = false;
  refreshSelection();
  transformTick.value++;
  if (!there && !last) pullHandles(false);
}

/** Max's View system differs per viewport: the gizmo turns as each view draws it (not mid-drag). */
function turnToView(index: number) {
  if (coordSystem.value !== "view" || jointRing.value || viewports.value?.gizmo.dragging || !followers.length) return;
  gizmoProxy.quaternion.copy(frameFor(index));
  gizmoProxy.updateMatrixWorld(true);
  proxyStart.copy(gizmoProxy.matrixWorld);
}

/** An object whose joint slides, put back on its line, within its limits, as the document will have it. */
function onRail(object: THREE.Object3D): void {
  const joint = jointOf(object.userData.studioId as string | undefined);
  if (joint?.kind === "slide") object.position.fromArray(heldPlace(joint, object.position.toArray() as Vec3));
}
/** Moves each selected object by the proxy's change since the drag began. */
export function followGizmo(): void {
  if (!followers.length) return;
  // Snaps move the proxy to the grid, a vertex or a pivot, along the axes being dragged.
  const controls = viewports.value?.gizmo.controls;
  snapped = controls?.mode === "translate" && snapProxy(gizmoProxy, controls.axis);
  gizmoProxy.updateMatrixWorld(true);
  const change = gizmoProxy.matrixWorld.clone().multiply(proxyStart.clone().invert());
  // The drag in the gizmo's own axes, for Local to replay in each object's.
  const inGizmo = proxyStart.clone().invert().multiply(gizmoProxy.matrixWorld);
  const offset = new THREE.Matrix4();
  for (const { object, start, pivot, frame, joint, pull } of followers) {
    let own = change;
    if (coordSystem.value === "local" && !jointRing.value) own = frame.clone().multiply(inGizmo).multiply(frame.clone().invert());
    else if (perPivot) {
      // The same change about the object's own pivot instead of the centre.
      const d = pivot.clone().sub(center);
      own = offset.makeTranslation(d.x, d.y, d.z).multiply(change).multiply(new THREE.Matrix4().makeTranslation(-d.x, -d.y, -d.z));
    }
    const world = own.clone().multiply(start);
    if (pull) {
      pull.wanted = world;
      continue;
    }
    const local = object.parent ? object.parent.matrixWorld.clone().invert().multiply(world) : world;
    if (joint) {
      // The turn alone, under its parent: a mirrored or scaled one taken apart again could read as another turn and scale.
      const parent = object.parent?.matrixWorld ?? new THREE.Matrix4();
      const by = new THREE.Matrix4().extractRotation(parent.clone().invert().multiply(own).multiply(parent));
      object.position.setFromMatrixPosition(local);
      object.quaternion.fromArray(joint.held(new THREE.Quaternion().setFromRotationMatrix(by).multiply(joint.start), jointRing.value ? THREE.MathUtils.radToDeg(controls?.rotationAngle ?? 0) * ringWay : null));
    } else {
      local.decompose(object.position, object.quaternion, object.scale);
      if (pivotMode.value === "none") onRail(object);
    }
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

const typedAs = (id: string, kind: TransformKind) => ({ label: LABELS[kind], merge: `type-in:${id}:${LABELS[kind]}` });
const WORLD_AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)] as const;
/** A turn typed about a world axis for a jointed part, where that is its joint's axis; false where it isn't, or there is no joint. */
function turnJoint(id: string, axis: 0 | 1 | 2, by: number, stands: readonly number[] | null): boolean {
  const joint = turnOf(id);
  // A value typed for where it stands is one of three turns, each about an axis that those after it have turned (X, then Y, then Z).
  const about = WORLD_AXES[axis].clone();
  if (stands) about.applyMatrix4(MAX_WORLD_INVERSE).applyEuler(new THREE.Euler(0, axis === 0 ? THREE.MathUtils.degToRad(stands[1]!) : 0, axis === 2 ? 0 : THREE.MathUtils.degToRad(stands[2]!), "ZYX")).applyMatrix4(MAX_WORLD_MATRIX);
  const angle = joint && typedAngle(id, about, by, stands !== null);
  if (!joint || angle === null || angle === undefined) return false;
  model.set(`node:${id}/transform/rotation`, jointRotation(joint, angle), typedAs(id, "rotation"));
  transformTick.value++;
  return true;
}

/** Sets a node's world transform from Max values, as one undo step for a document node. */
function setMaxTransform(id: string, values: MaxTransform, kind: TransformKind) {
  const object = objectOf(id);
  if (!object) return;
  const rad = THREE.MathUtils.degToRad;
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(values.rotation[0]), rad(values.rotation[1]), rad(values.rotation[2]), "ZYX"));
  const maxWorld = new THREE.Matrix4().compose(new THREE.Vector3(...values.position), q, new THREE.Vector3(...values.scale).multiplyScalar(0.01));
  placeAt(id, MAX_WORLD_MATRIX.clone().multiply(maxWorld).multiply(MAX_WORLD_INVERSE), kind, typedAs(id, kind));
}

/** Brings one to a place in the world: a handle by its joints (`kind`: moved or turned), any other as it is given. */
export function placeAt(id: string, world: THREE.Matrix4, kind: TransformKind, step: { label: string; merge?: string }): void {
  const object = objectOf(id);
  if (!object) return;
  const { pull } = kind === "scale" ? {} as Pick<Follower, "pull"> : pullOf(id, object, kind === "rotation" ? "rotate" : "translate");
  if (pull) {
    model.transact(step.label, () => pull.hold.to(world, { turn: kind === "rotation", last: true, once: true }), step);
    refreshSelection();
    transformTick.value++;
    return;
  }
  const local = object.parent ? object.parent.matrixWorld.clone().invert().multiply(world) : world;
  if (!object.matrixAutoUpdate) object.matrixAutoUpdate = true;
  local.decompose(object.position, object.quaternion, object.scale);
  onRail(object);
  object.updateMatrixWorld(true);
  if (isInside(id)) {
    try {
      const at = insideOf(id);
      const held = at && heldByInput(at, kind);
      if (held) throw new Error(held);
      keepHandle(id, step);
    } catch (error) {
      sayInside(error instanceof Error ? error.message : String(error));
      // The handle goes back to where the object is.
      refreshSelection();
      attachGizmo();
    }
  } else if (model.doc.nodes[id]) {
    model.set(`node:${id}/transform`, { position: object.position.toArray(), rotation: object.quaternion.toArray(), scale: object.scale.toArray() }, step);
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
  if (kind === "rotation" && turnJoint(id, axis, value - current.rotation[axis], current.rotation)) return;
  current[kind][axis] = value;
  setMaxTransform(id, current, kind);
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
      else if (turnJoint(id, axis, value, null)) continue;
      else {
        const rad = THREE.MathUtils.degToRad;
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...current.rotation.map(rad) as [number, number, number], "ZYX"));
        const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0), rad(value));
        const e = new THREE.Euler().setFromQuaternion(turn.multiply(q), "ZYX");
        current.rotation = [e.x, e.y, e.z].map(THREE.MathUtils.radToDeg) as [number, number, number];
      }
      setMaxTransform(id, current, kind);
    }
  };
  // A spinner drag is one undo step.
  if (ids.some((id) => model.doc.nodes[id] || isInside(id))) model.transact(LABELS[kind], apply, { merge: `offset:${kind}:${axis}` });
  else apply();
}
