// Joints from the studio's side (scene's joints.ts holds them): what the Hierarchy tab's IK page sets, the one ring Rotate
// shows on a part that turns, and the mark in the views of the axis and of how far it may sweep, or of the way it slides.
import { axisToWorld, clampJoint, drivenHinge, type Id, isLimited, jointAngle, jointPath, jointPlace, jointRotation, jointValue, newJoint, newSlide, type NodeJoint, ownAxis, type Quat, type TurnJoint, type Vec3 } from "@3js-studio/scene";
import { LAYER, type View } from "@3js-studio/viewport";
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";

import { model, objectOf, selected, world } from "./studio.ts";

export const jointOf = (id: Id | undefined): NodeJoint | undefined => (id ? model.doc.nodes[id]?.joint : undefined);
/** The joint of a part that turns; undefined for one that slides. */
export const turnOf = (id: Id | undefined): TurnJoint | undefined => {
  const joint = jointOf(id);
  return joint?.kind === "turn" ? joint : undefined;
};
/** Where a jointed part stands: its angle in degrees, or how far it has slid, in the scene's units. */
export const standOf = (id: Id): number => jointValue(jointOf(id)!, model.doc.nodes[id]!.transform);
/** The axis of a part's joint, in its own axes as it is turned now. */
export const axisOf = (id: Id): Vec3 => ownAxis(jointOf(id)!, model.doc.nodes[id]!.transform.rotation);

// ── What the panel sets ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Rotational Joints' and Sliding Joints' Active: on, about or along the part's own Z, at 0 as it stands, without limits, as in
 * Max; a part a published input turns already gets the axis, the angles and the limits that input gives it. A part has one
 * joint: the other kind goes.
 */
export function activateJoint(id: Id, kind: NodeJoint["kind"], on: boolean): void {
  const { transform } = model.doc.nodes[id]!;
  const joint = !on ? undefined : kind === "slide" ? newSlide(transform, [0, 0, 1]) : (drivenHinge(model.doc, id)?.joint ?? newJoint(transform.rotation, [0, 0, 1]));
  model.set(`node:${id}/joint`, joint, { label: on ? "Add Joint" : "Remove Joint" });
}
/** About or along another of its axes, standing where it does. */
export function setJointAxis(id: Id, axis: Vec3): void {
  const { kind, from, to } = jointOf(id)!;
  const { transform } = model.doc.nodes[id]!;
  const limits = from === undefined ? {} : { from, to };
  model.set(`node:${id}/joint`, kind === "slide" ? newSlide(transform, axis, limits, standOf(id)) : newJoint(transform.rotation, axis, limits, standOf(id)), { label: "Joint Axis" });
}
/** Limited: on, a quarter turn either way, or out by the part's own length, and as far as it stands now. */
export function limitJoint(id: Id, on: boolean): void {
  const { from: _from, to: _to, ...joint } = jointOf(id)!;
  const at = standOf(id);
  const limits = joint.kind === "slide" ? { from: Math.min(0, at), to: Math.max(at, lengthAlong(id)) } : { from: Math.min(-90, Math.floor(at)), to: Math.max(90, Math.ceil(at)) };
  model.set(`node:${id}/joint`, on ? { ...joint, ...limits } : joint, { label: "Limit Joint" });
}
/** How long a part is along the way it slides, in the lengths of what it is linked to; 1 for one with nothing drawn. */
function lengthAlong(id: Id): number {
  const object = objectOf(id);
  const axis = object && new THREE.Vector3(...axisToWorld(axisOf(id)));
  const box = object && boxOf(object, id);
  if (!axis || !box || box.isEmpty()) return 1;
  const size = box.getSize(new THREE.Vector3());
  return Number((Math.abs(axis.x) * size.x * Math.abs(object.scale.x) + Math.abs(axis.y) * size.y * Math.abs(object.scale.y) + Math.abs(axis.z) * size.z * Math.abs(object.scale.z)).toPrecision(3)) || 1;
}
/** From or To: the other goes along where it would be passed, or, of a turn, be more than a whole one away. */
export function setLimit(id: Id, which: "from" | "to", value: number): void {
  const joint = { ...jointOf(id)! };
  const most = joint.kind === "slide" ? Infinity : 360;
  const v = Math.min(most, Math.max(-most, value));
  joint[which] = v;
  if (which === "from") joint.to = Math.min(v + most, Math.max(v, joint.to ?? v));
  else joint.from = Math.max(v - most, Math.min(v, joint.from ?? v));
  model.set(`node:${id}/joint`, joint, { label: "Joint Limit", merge: `joint:${id}/${which}` });
}
/** Turns a part to an angle, or slides it so far. */
export function standAt(id: Id, value: number): void {
  const joint = jointOf(id)!;
  model.set(jointPath(id, joint), jointPlace(joint, clampJoint(joint, value)), { label: joint.kind === "slide" ? "Move" : "Rotate", merge: `joint:${id}/stand` });
}

// ── Turned by hand ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The way the axis of a part that turns points in the world: the part turns counterclockwise about it for a larger angle. */
export function jointAxisOf(id: Id): THREE.Vector3 | null {
  const joint = turnOf(id);
  const object = objectOf(id);
  if (!joint || !object) return null;
  const axis = new THREE.Vector3(...axisToWorld(joint.axis)).applyQuaternion(object.quaternion);
  if (!object.parent) return axis;
  axis.transformDirection(object.parent.matrixWorld);
  return object.parent.matrixWorld.determinant() < 0 ? axis.negate() : axis;
}

/** The axes the Rotate gizmo takes on a jointed part, `frame` being the part's own, the one ring it shows, and which way round that ring the angle grows. */
export function jointGizmo(id: Id, frame: THREE.Quaternion): { ring: "x" | "y" | "z"; frame: THREE.Quaternion; way: 1 | -1 } | null {
  const along = jointAxisOf(id);
  if (!along) return null;
  const axis = turnOf(id)!.axis;
  const k = axis.findIndex((v) => Math.abs(v) > 1 - 1e-6);
  const ring = (["x", "y", "z"] as const)[k < 0 ? 2 : k]!;
  const has = new THREE.Vector3(ring === "x" ? 1 : 0, ring === "y" ? 1 : 0, ring === "z" ? 1 : 0).applyQuaternion(frame);
  // A ring looks the same from its other side: the nearer way leaves the part's own axes as they are.
  const way = has.dot(along) < 0 ? -1 : 1;
  return { ring, way, frame: new THREE.Quaternion().setFromUnitVectors(has, along.multiplyScalar(way)).multiply(frame) };
}

/**
 * A drag about a joint, counted from where it began: past a whole turn or past a limit it is still the same drag, and the part
 * waits at the limit. `turned` is how far it has gone in degrees, where one ring says so; else it is counted from the turns.
 */
export function jointDrag(id: Id): (rotation: THREE.Quaternion, turned: number | null) => Quat {
  const joint = turnOf(id)!;
  const start = standOf(id);
  let last = start;
  let angle = start;
  return (rotation, turned) => {
    if (turned !== null) return jointRotation(joint, clampJoint(joint, start + turned));
    const now = jointAngle({ ...joint, from: undefined, to: undefined }, rotation.toArray());
    angle += ((((now - last + 180) % 360) + 360) % 360) - 180;
    last = now;
    return jointRotation(joint, clampJoint(joint, angle));
  };
}

/**
 * The angle a typed turn takes a jointed part to: `by` degrees about a direction in the world. A turn about the joint's own
 * axis counts in full (300° more is past a limit, not 60° back); null about another, which only the nearest turn says.
 */
export function typedAngle(id: Id, about: THREE.Vector3, by: number, absolute: boolean): number | null {
  const joint = turnOf(id)!;
  const along = jointAxisOf(id)?.dot(about) ?? 0;
  if (Math.abs(along) < 1 - 1e-6) return null;
  const to = standOf(id) + by * Math.sign(along);
  // A value typed for where it stands names one place, whole turns apart: the one within the limits.
  const within = absolute && isLimited(joint) ? [to, to - 360, to + 360].find((a) => a >= joint.from - 1e-6 && a <= joint.to + 1e-6) : undefined;
  return clampJoint(joint, within ?? to);
}

// ── The mark in the views ────────────────────────────────────────────────────────────────────────────────────────────

/** Its size in the views, in pixels: outside the Rotate gizmo's ring. */
const RADIUS = 92;
const SWEEP = 0x5ec8f0;
const STANDS = 0xf0b23e;
const AT_LIMIT = 0xe5674b;
const line = (color: number, opacity: number) => new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false });
const parts = {
  sweep: new THREE.LineSegments(new THREE.BufferGeometry(), line(SWEEP, 0.95)),
  axis: new THREE.LineSegments(new THREE.BufferGeometry(), line(SWEEP, 0.55)),
  stands: new THREE.LineSegments(new THREE.BufferGeometry(), line(STANDS, 1)),
  fan: new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: SWEEP, transparent: true, opacity: 0.12, depthTest: false, depthWrite: false, side: THREE.DoubleSide })),
};
const mark = new THREE.Group();
mark.name = "joint";
for (const [k, o] of Object.values(parts).entries()) {
  o.layers.set(LAYER.overlay);
  o.renderOrder = 390 + k;
  o.frustumCulled = false;
  o.raycast = () => {};
  mark.add(o);
}
let drawn = "";
/** Which way out of its axis a part reaches, in its own space, as it was when it was selected: what the mark's hand points along. */
let reach: { id: Id; way: THREE.Vector3 } | null = null;

/** The box of a part and what goes with it, in its own space, up to the next joint: a lamp's lower arm reaches to its elbow, wherever the head hangs. */
function boxOf(object: THREE.Object3D, id: Id): THREE.Box3 {
  const box = new THREE.Box3();
  const back = object.matrixWorld.clone().invert();
  const add = (o: THREE.Object3D) => {
    const part = o === object ? undefined : (o.userData.studioId as string | undefined);
    if (part && part !== id && model.doc.nodes[part] && (jointOf(part) || drivenHinge(model.doc, part))) return;
    const geometry = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (geometry?.attributes?.position?.count) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      box.union(geometry.boundingBox!.clone().applyMatrix4(back.clone().multiply(o.matrixWorld)));
    }
    o.children.forEach(add);
  };
  add(object);
  return box;
}

function reachOf(id: Id, object: THREE.Object3D, axis: THREE.Vector3): THREE.Vector3 {
  if (reach?.id === id && Math.abs(reach.way.dot(axis)) < 1e-6) return reach.way;
  const box = boxOf(object, id);
  const way = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  const flat = (v: THREE.Vector3) => v.addScaledVector(axis, -v.dot(axis));
  const size = box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length();
  // One its axis runs through the middle of (a wheel): any way out will do.
  if (flat(way).length() <= 0.02 * size || size === 0) flat(Math.abs(axis.x) < 0.9 ? way.set(1, 0, 0) : way.set(0, 0, 1));
  reach = { id, way: way.normalize() };
  return reach.way;
}

const points = (geometry: THREE.BufferGeometry, at: THREE.Vector3[]) => geometry.setAttribute("position", new THREE.Float32BufferAttribute(at.flatMap((p) => [p.x, p.y, p.z]), 3));

/** World units a pixel of a view is wide, at a point. */
function pixelAt(view: View, renderer: WebGPURenderer, p: THREE.Vector3): number {
  const camera = view.camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
  const height = renderer.getViewport(new THREE.Vector4()).w || 1;
  const depth = -p.clone().applyMatrix4(camera.matrixWorldInverse).z;
  return camera instanceof THREE.PerspectiveCamera ? (2 * Math.abs(depth) * Math.tan((camera.fov * Math.PI) / 360)) / height : (camera.top - camera.bottom) / camera.zoom / height;
}

/** The way a part slides: a line its pivot runs along, as long as it goes, a bar across each end, and a cross where it stands. */
const cross = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 1], 3));
const rail = {
  line: new THREE.LineSegments(new THREE.BufferGeometry(), line(SWEEP, 0.95)),
  from: new THREE.LineSegments(cross, line(SWEEP, 0.95)),
  to: new THREE.LineSegments(cross, line(SWEEP, 0.95)),
  stands: new THREE.LineSegments(cross, line(STANDS, 1)),
};
const slide = new THREE.Group();
slide.name = "sliding joint";
for (const [k, o] of Object.values(rail).entries()) {
  o.layers.set(LAYER.overlay);
  o.renderOrder = 390 + k;
  o.frustumCulled = false;
  o.raycast = () => {};
  slide.add(o);
}
function markSlide(id: Id | undefined, view: View | null, renderer: WebGPURenderer): void {
  const joint = jointOf(id);
  const object = joint?.kind === "slide" ? objectOf(id!) : null;
  slide.visible = !!object && !!view;
  if (!object || !view || joint?.kind !== "slide") return;
  if (!slide.parent) world.add(slide);
  const parent = object.parent?.matrixWorld ?? new THREE.Matrix4();
  // Read from what is drawn, as in a drag.
  const now = jointValue(joint, { position: object.position.toArray(), rotation: object.quaternion.toArray() });
  const at = (far: number) => new THREE.Vector3(...(jointPlace(joint, far) as Vec3)).applyMatrix4(parent);
  const limited = isLimited(joint);
  const here = at(now);
  const way = at(now + 1).sub(here);
  const size = pixelAt(view, renderer, here);
  const reaches = (RADIUS * size) / (way.length() || 1);
  const [from, to] = limited ? [joint.from, joint.to] : [now - reaches, now + reaches];
  points(rail.line.geometry, [at(from), at(to)]);
  rail.line.geometry.computeBoundingSphere();
  const across = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), way.normalize());
  for (const [mark, far, pixels] of [[rail.from, from, 9], [rail.to, to, 9], [rail.stands, now, 13]] as const) {
    mark.visible = limited || mark === rail.stands;
    mark.position.copy(at(far));
    mark.quaternion.copy(across);
    mark.scale.setScalar(pixels * pixelAt(view, renderer, mark.position));
  }
  const near = limited ? 1e-6 * Math.max(joint.to - joint.from, 1e-9) : 0;
  rail.stands.material.color.setHex(limited && (now - joint.from < near || joint.to - now < near) ? AT_LIMIT : STANDS);
}

/** Draws the selected part's joint for a view about to be drawn, at the same size in each; hides it where there is none. */
export function markJoint(view: View | null, renderer: WebGPURenderer): void {
  const id = selected.value.length === 1 ? selected.value[0]! : undefined;
  markSlide(id, view, renderer);
  const joint = turnOf(id);
  const object = joint && objectOf(id!);
  mark.visible = !!object && !!view;
  if (!object || !joint) [reach, drawn] = [null, ""];
  if (!object || !joint || !view) return;
  if (!mark.parent) world.add(mark);
  const axis = new THREE.Vector3(...axisToWorld(joint.axis));
  const parent = object.parent?.matrixWorld ?? new THREE.Matrix4();
  const now = jointAngle(joint, object.quaternion.toArray());
  const key = JSON.stringify([id, joint, now, parent.elements]);
  if (key !== drawn) {
    drawn = key;
    const way = reachOf(id!, object, axis);
    const zero = new THREE.Quaternion(...joint.zero);
    const at = (degrees: number, far = 1) => way.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(degrees))).applyQuaternion(zero).transformDirection(parent).multiplyScalar(far);
    const [from, to] = isLimited(joint) ? [joint.from, joint.to] : [now - 180, now + 180];
    const steps = Math.max(1, Math.ceil((to - from) / 4));
    const arc = Array.from({ length: steps + 1 }, (_, k) => at(from + ((to - from) * k) / steps));
    const centre = new THREE.Vector3();
    const pairs = arc.slice(1).flatMap((p, k) => [arc[k]!, p]);
    points(parts.sweep.geometry, isLimited(joint) ? [centre, arc[0]!, ...pairs, arc.at(-1)!, centre] : pairs);
    points(parts.fan.geometry, arc.slice(1).flatMap((p, k) => [centre, arc[k]!, p]));
    const along = jointAxisOf(id!)!;
    points(parts.axis.geometry, [along.clone().multiplyScalar(-0.6), along.clone().multiplyScalar(0.6)]);
    points(parts.stands.geometry, [centre, at(now, 1.08)]);
    parts.stands.material.color.setHex(isLimited(joint) && (now - joint.from < 1e-3 || joint.to - now < 1e-3) ? AT_LIMIT : STANDS);
  }
  mark.position.setFromMatrixPosition(object.matrixWorld);
  mark.scale.setScalar(RADIUS * pixelAt(view, renderer, mark.position));
}
