// Joints: a node that turns about one axis at its pivot, or slides along one line, and how far (Max's Hierarchy > IK >
// Rotational Joints and Sliding Joints: Active, Limited, From, To). The joint holds however the node is moved: every edit goes
// through `heldByJoint` (the editor's SceneModel), and so does what an input writes (interface.ts), so a person, a script, an
// agent and a game's inputs all stop at the same place. In Max the limits hold inverse kinematics alone; here they are the
// part's own. A turning joint holds the rotation and leaves the position free; a sliding one the other way round.
//
// The node's own transform stays the one record of how it stands. The angle is read from its rotation, about the joint's axis
// from its rotation at 0°, and named within the limits: 200° in a joint from 0 to 270 is 200, not -160. A range is therefore a
// whole turn at most. How far a part has slid is read from its position, in a line from its position at 0.
//
// What a published input drives along with a joint (the plates of a lamp's arm) follows the joint however it was turned:
// `jointFollows` reads the input's value back from the angle and gives the rest of its writes.
import { type AnimTrack, sampleTrack } from "./animation.ts";
import type { Id, NodeJoint, Quat, SceneDocument, SceneNode, SlideJoint, Transform, TurnJoint, Value, Vec3 } from "./document.ts";
import { type DriveStop, inputKey, inputValue, interfaceProblem, type PathDrive, type SceneInput, type SceneInterface, writerOf } from "./interface.ts";
import { type Change, type Path, peek, write } from "./paths.ts";

const DEG = 180 / Math.PI;

// ── Turns ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const quatTimes = (a: readonly number[], b: readonly number[]): Quat => [
  a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
  a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
  a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
  a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
];
export const quatBack = (q: readonly number[]): Quat => [-q[0]!, -q[1]!, -q[2]!, q[3]!];
const unit = (q: readonly number[]): Quat => {
  const length = Math.hypot(...q) || 1;
  return q.map((v) => v / length) as Quat;
};
/** A turn of some degrees about a unit axis. */
export const turnAbout = (axis: readonly number[], degrees: number): Quat => {
  const s = Math.sin(degrees / DEG / 2);
  return [axis[0]! * s, axis[1]! * s, axis[2]! * s, Math.cos(degrees / DEG / 2)];
};
/** How far a rotation turns about a unit axis, in degrees from -180 to 180: that of the nearest turn that is about it alone. */
export function twist(q: readonly number[], axis: readonly number[]): number {
  const about = q[0]! * axis[0]! + q[1]! * axis[1]! + q[2]! * axis[2]!;
  const degrees = 2 * Math.atan2(about, q[3]!) * DEG;
  return degrees > 180 ? degrees - 360 : degrees <= -180 ? degrees + 360 : degrees;
}
/** Whether two rotations are one, within about a ten-thousandth of a degree. */
const alike = (a: readonly number[], b: readonly number[], off = 1e-12) => Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!) >= 1 - off;

/** A vector turned by a rotation. */
const turnedBy = (q: readonly number[], v: readonly number[]): Vec3 => quatTimes(quatTimes(q, [...v, 0]), quatBack(q)).slice(0, 3) as Vec3;

/** A direction in Max's axes as the document has it (Y up), and back. */
export const axisToWorld = ([x, y, z]: Vec3): Vec3 => [x, z, -y || 0];
export const axisFromWorld = ([x, y, z]: Vec3): Vec3 => [x, -z || 0, y];

// ── One joint ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const isLimited = (joint: NodeJoint): joint is NodeJoint & { from: number; to: number } => joint.from !== undefined && joint.to !== undefined;

/** An angle or a length held within a joint's limits, as a number: 300 in a joint from 0 to 90 is 90. */
export const clampJoint = (joint: NodeJoint, value: number): number => (isLimited(joint) ? Math.min(joint.to, Math.max(joint.from, value)) : value);

/** The angle a rotation stands at, by the name it has within the limits; past them, the one nearest to an end. */
function angleNamed(joint: TurnJoint, degrees: number): number {
  if (!isLimited(joint)) return degrees;
  let best = degrees;
  let least = Infinity;
  for (let d = degrees - 360 * Math.ceil((degrees - joint.from) / 360 + 1); d <= joint.to + 360; d += 360) {
    const past = Math.max(joint.from - d, d - joint.to, 0);
    if (past < least - 1e-9) [best, least] = [d, past];
  }
  return best;
}

/** A joint's angle at a rotation of its node, in degrees. */
export const jointAngle = (joint: TurnJoint, rotation: readonly number[]): number => angleNamed(joint, twist(quatTimes(quatBack(joint.zero), rotation), axisToWorld(joint.axis)));
/** The node's rotation with its joint at an angle. */
export const jointRotation = (joint: TurnJoint, degrees: number): Quat => {
  return unit(quatTimes(joint.zero, turnAbout(axisToWorld(joint.axis), degrees)));
};
/** How far along its line a position stands, and the position that stands that far. */
const slidTo = (joint: SlideJoint, position: readonly number[]): number => axisToWorld(joint.axis).reduce((sum, v, k) => sum + v * (position[k]! - joint.zero[k]!), 0);
const slidePosition = (joint: SlideJoint, far: number): Vec3 => axisToWorld(joint.axis).map((v, k) => joint.zero[k]! + v * far) as Vec3;

/** What of a node's place its joint holds. */
export const jointChannel = (joint: NodeJoint): "rotation" | "position" => (joint.kind === "slide" ? "position" : "rotation");
export const jointPath = (id: Id, joint: NodeJoint): Path => `node:${id}/transform/${jointChannel(joint)}`;
/** Where a joint stands with its node there: its angle in degrees, or how far it has slid, in the scene's units. */
export const jointValue = (joint: NodeJoint, { rotation, position }: { rotation: readonly number[]; position: readonly number[] }): number => (joint.kind === "slide" ? slidTo(joint, position) : jointAngle(joint, rotation));
/** What the node's rotation, or its position, is with its joint at a value. */
export const jointPlace = (joint: NodeJoint, value: number): Quat | Vec3 => (joint.kind === "slide" ? slidePosition(joint, value) : jointRotation(joint, value));
/** The rotation, or the position, nearest to one asked for that the joint allows; the one asked for, untouched, where it allows it. */
export function heldPlace<T extends Quat | Vec3>(joint: NodeJoint, asked: T): T {
  const at = joint.kind === "slide" ? slidTo(joint, asked) : jointAngle(joint, asked);
  const held = jointPlace(joint, clampJoint(joint, at));
  return (stands(joint, held, asked) ? asked : held) as T;
}
/** Whether two places are one to a joint, to the last digits of the numbers. */
function stands(joint: NodeJoint, a: readonly number[], b: readonly number[]): boolean {
  if (joint.kind === "turn") return alike(a, b);
  const size = Math.max(1e-6, ...a.map(Math.abs), ...b.map(Math.abs));
  return a.every((v, k) => Math.abs(v - b[k]!) <= 1e-12 * size);
}

/** A joint about an axis of a node's own, which stands at `angle` in it as it is now. */
export const newJoint = (rotation: readonly number[], axis: Vec3, limits: { from?: number; to?: number } = {}, angle = 0): TurnJoint => ({ kind: "turn", axis, zero: quatTimes(rotation, turnAbout(axisToWorld(axis), -angle)), ...limits });
/** One that slides along an axis of the node's own as it is turned now, and stands `far` along it. */
export function newSlide({ rotation, position }: Pick<Transform, "rotation" | "position">, axis: Vec3, limits: { from?: number; to?: number } = {}, far = 0): SlideJoint {
  const way = turnedBy(unit(rotation), axisToWorld(axis));
  return { kind: "slide", axis: axisFromWorld(way), zero: position.map((v, k) => v - way[k]! * far) as Vec3, ...limits };
}
/** A joint's axis in its node's own axes as it is turned now (Max's, Z up). */
export const ownAxis = (joint: NodeJoint, rotation: readonly number[]): Vec3 => (joint.kind === "slide" ? axisFromWorld(turnedBy(quatBack(unit(rotation)), axisToWorld(joint.axis))) : joint.axis);

const isNumbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
/** What is wrong with a node's joint, or null. */
export function jointProblem(joint: unknown): string | null {
  if (!joint || typeof joint !== "object" || Array.isArray(joint)) return "is malformed";
  const { kind, axis, zero, from, to } = joint as Record<string, unknown>;
  if (kind !== "turn" && kind !== "slide") return `is of no known kind (${typeof kind === "string" ? kind : "none"}): "turn" or "slide"`;
  if (!isNumbers(axis, 3) || Math.abs(Math.hypot(...axis) - 1) > 1e-3) return "needs an axis one long, [x, y, z]";
  if (kind === "slide") {
    if (!isNumbers(zero, 3)) return "needs its position at 0 (zero), [x, y, z]";
  } else if (!isNumbers(zero, 4) || Math.abs(Math.hypot(...zero) - 1) > 1e-3) return "needs its rotation at 0° (zero), a quaternion";
  if (from === undefined && to === undefined) return null;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return "needs both its limits, from and to, or neither";
  if ((from as number) > (to as number)) return `goes from ${from as number} to ${to as number}: from is the lower`;
  if (kind === "turn" && (Math.abs(from as number) > 360 || Math.abs(to as number) > 360 || (to as number) - (from as number) > 360)) return "turns further than a whole turn: its limits are at most 360° apart, and each within 360 of 0";
  return null;
}
const whole = (joint: unknown): joint is NodeJoint => joint !== undefined && !jointProblem(joint);

/** A turning joint in the frame its node is given anew (linked under another, its pivot turned), at the angle it stood at. */
const reframedTurn = (joint: TurnJoint, was: Quat, now: Quat): TurnJoint => ({ ...joint, zero: newJoint(now, joint.axis, {}, jointAngle(joint, was)).zero });
/** A sliding joint taken along with its node to another place, its way turned with the node, as far along it as it stood. */
function carriedSlide(joint: SlideJoint, was: Transform, now: Transform): SlideJoint {
  const f = flips(was.scale, now.scale);
  const way = turnedBy(unit(now.rotation), turnedBy(quatBack(unit(was.rotation)), axisToWorld(joint.axis)).map((v, i) => v * f[i]!));
  const far = slidTo(joint, was.position);
  return { ...joint, axis: axisFromWorld(way), zero: now.position.map((v, i) => v - way[i]! * far) as Vec3 };
}
/**
 * A sliding joint as another frame has it, its node standing where it stood; `k`: a length along it there to the same one here. The two places say how
 * the frames lie to each other, along each axis by itself: under a parent twice as wide and no deeper, only what slides sideways has half as far to go.
 */
function reframedSlide(joint: SlideJoint, was: Transform, now: Transform): { joint: SlideJoint; k: number } {
  const across = turnedBy(quatBack(unit(was.rotation)), axisToWorld(joint.axis)).map((v, i) => (v * now.scale[i]!) / was.scale[i]!);
  const size = Math.hypot(...across);
  // Of no size one way or the other, there is no telling.
  if (!Number.isFinite(size) || size < 1e-12) return { joint: carriedSlide(joint, was, now), k: 1 };
  const k = Math.abs(size - 1) > 1e-9 ? size : 1;
  const way = turnedBy(unit(now.rotation), across.map((v) => v / size));
  const far = slidTo(joint, was.position) * k;
  return { joint: { ...joint, axis: axisFromWorld(way), zero: now.position.map((v, i) => v - way[i]! * far) as Vec3, ...(isLimited(joint) && { from: joint.from * k, to: joint.to * k }) }, k };
}

/**
 * A node's place written in another frame, its joint with it: what linking and unlinking write in place of the transform alone. `pivot`: only its pivot is
 * moved, under the same parent. The rail a part slides on is the parent's and stays, where the axis one turns about is the pivot's and goes with it.
 */
export function reframeWrites(doc: SceneDocument, id: Id, transform: Transform, { pivot = false } = {}): { path: Path; value: Value | object }[] {
  const node = doc.nodes[id];
  // A handle's place written is a pull, and this moves nothing: said as the whole of it.
  if (node?.handle) return [{ path: `node:${id}`, value: placedAt(node, transform) }];
  if (node && whole(node.joint) && node.joint.kind === "slide") {
    const { zero } = node.joint;
    const by = pivot ? { joint: { ...node.joint, zero: transform.position.map((v, i) => zero[i]! + v - node.transform.position[i]!) as Vec3 }, k: 1 } : reframedSlide(node.joint, node.transform, transform);
    const published = republished(doc, id, node.joint, by.joint, by.k);
    // The node in one piece, as it stands as it stood: written apart, the joint would have what publishes it follow a second time.
    return [...(published ? [{ path: "scene/asset/interface", value: published }] : []), { path: `node:${id}`, value: { ...node, transform, joint: by.joint } }];
  }
  // Under a parent that is mirrored it turns over: `jointFollows` takes the joint along then.
  const joint = node && whole(node.joint) && node.joint.kind === "turn" && mirrored(node.transform.scale) === mirrored(transform.scale) && !alike(node.transform.rotation, transform.rotation) ? reframedTurn(node.joint, node.transform.rotation, transform.rotation) : null;
  return [...(joint ? [{ path: `node:${id}/joint`, value: joint }] : []), { path: `node:${id}/transform`, value: transform }];
}

/** A node taken out of its frame into another (its parent left behind), its joint with it. */
export function framedAt<T extends SceneNode>(node: T, transform: Transform): T {
  const { joint } = node;
  return whole(joint) && joint.kind === "slide" ? { ...node, transform, joint: reframedSlide(joint, node.transform, transform).joint } : placedAt(node, transform);
}

/** A copy of a node standing somewhere else (cloned turned, mirrored, in an array): its joint goes with it, standing as it stood. */
export function placedAt<T extends SceneNode>(node: T, transform: Transform): T {
  const { joint, transform: was } = node;
  if (!whole(joint)) return { ...node, transform };
  if (joint.kind === "slide") return { ...node, transform, joint: carriedSlide(joint, was, transform) };
  // Read out of a matrix, sides may come turned over; one more or fewer of them is a mirror, which turns the axis's way round too.
  const f = flips(was.scale, transform.scale);
  const over = f[0]! * f[1]! * f[2]!;
  const axis = axisFromWorld(axisToWorld(joint.axis).map((v, k) => over * v * f[k]! || 0) as Vec3);
  return { ...node, transform, joint: { ...joint, ...newJoint(transform.rotation, axis, {}, jointAngle(joint, was.rotation)) } };
}

// ── An edit, held and followed ───────────────────────────────────────────────────────────────────────────────────────

const mirrored = (s: readonly number[]) => s[0]! * s[1]! * s[2]! < 0;
/** Which axes a scale has changed the sign of. */
const flips = (a: readonly number[], b: readonly number[]) => a.map((v, k) => (v * b[k]! < 0 ? -1 : 1));

/**
 * What an edit writes at a path once the joint it moves has had its say: the value as it was given, but for a jointed node's
 * rotation or, where it slides, position, alone, in its transform or in the whole node.
 */
export function heldByJoint(doc: SceneDocument, path: Path, value: unknown): unknown {
  const found = /^node:([^/]+)(?:\/transform(?:\/(rotation|position))?)?$/.exec(path);
  if (!found || !value || typeof value !== "object") return value;
  if (!path.includes("/")) {
    const node = value as SceneNode;
    if (!whole(node.joint)) return value;
    const channel = jointChannel(node.joint);
    const asked = node.transform?.[channel];
    if (!isNumbers(asked, channel === "position" ? 3 : 4)) return value;
    const held = heldPlace(node.joint, asked);
    return held === asked ? value : { ...node, transform: { ...node.transform, [channel]: held } };
  }
  const node = doc.nodes[found[1]!];
  if (!whole(node?.joint)) return value;
  const channel = jointChannel(node!.joint);
  if (found[2]) return found[2] === channel && isNumbers(value, channel === "position" ? 3 : 4) ? heldPlace(node!.joint, value as Quat | Vec3) : value;
  let next = value as Transform;
  if (!isNumbers(next.rotation, 4) || !isNumbers(next.scale, 3)) return value;
  const was = node!.transform.scale;
  // Turned over as it was mirrored: the joint goes with it (`jointFollows`).
  if (mirrored(was) !== mirrored(next.scale)) return value;
  if (channel === "position") {
    const position = isNumbers(next.position, 3) ? heldPlace(node!.joint, next.position) : next.position;
    return position === next.position ? next : { ...next, position };
  }
  // Taken out of a matrix, a part with two sides turned over reads as one turned half round: said as the node says it.
  const f = flips(was, next.scale);
  if (f.includes(-1)) next = { ...next, rotation: quatTimes(next.rotation, f[0] === 1 ? [1, 0, 0, 0] : f[1] === 1 ? [0, 1, 0, 0] : [0, 0, 1, 0]), scale: next.scale.map((v, k) => v * f[k]!) as Vec3 };
  const rotation = heldPlace(node!.joint, next.rotation);
  return rotation === next.rotation ? next : { ...next, rotation };
}

/** A track's value at a time as it is played: a turn or a move it gives a jointed node stops at the joint's limits, as any other edit does. The keys themselves are left as they were set. */
export const playedAt = (doc: SceneDocument, track: AnimTrack, t: number): number | number[] | undefined => heldByJoint(doc, track.path, sampleTrack(track, t)) as number | number[] | undefined;

type Write = { path: Path; value: Value | object };
const near = (a: unknown, b: unknown): boolean => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)) : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, k) => near(v, b[k])) : a === b);

/**
 * What an edit of a jointed node brings with it, in its own undo step: the node back within limits that were drawn in, the
 * input that moves it given the joint's new limits, and everything else that input drives.
 */
export function jointFollows(doc: SceneDocument, change: Change): Write[] {
  const found = /^node:([^/]+)\/(joint|transform)(?:\/(.+))?$/.exec(change.path);
  const node = found && doc.nodes[found[1]!];
  if (!node || !whole(node.joint)) return [];
  const [, id, what, rest] = found;
  const out: Write[] = [];
  let joint = node.joint;
  let was = joint;
  const channel = jointChannel(joint);
  let before: readonly number[] = node.transform[channel];
  if (what === "joint") was = (rest === undefined ? change.before : { ...joint, [rest]: change.before }) as NodeJoint;
  else if (rest === undefined) {
    const from = change.before as Transform | undefined;
    if (!from) return [];
    before = from[channel];
    if (mirrored(from.scale) !== mirrored(node.transform.scale) && (channel === "position" || !alike(before, node.transform.rotation))) {
      // Its axis seen in the mirror, and moving the same way along or about it: it stands as it stood.
      joint = placedAt({ ...node, transform: from }, node.transform).joint!;
      out.push({ path: `node:${id}/joint`, value: joint });
    }
  } else if (rest === channel) before = change.before as number[];
  else if (rest.startsWith(`${channel}/`)) before = node.transform[channel].map((v, k) => (k === Number(rest.slice(9)) ? (change.before as number) : v));
  else return [];

  const own = jointPath(id!, joint);
  const now = heldPlace(joint, node.transform[channel]);
  if (now !== node.transform[channel]) out.push({ path: own, value: now });
  const published = joint !== was && whole(was) ? republished(doc, id!, was, joint) : null;
  if (published) out.push({ path: "scene/asset/interface", value: published });
  if (!published && Array.isArray(before) && stands(joint, before, now)) return out;
  const value = jointValue(joint, { ...node.transform, [channel]: now });
  for (const input of (published ?? doc.asset?.interface)?.inputs ?? []) {
    const table = turnTable(input, own, joint);
    if (!table) continue;
    const others = { ...input, drives: input.drives!.filter((d) => "path" in d && d.path !== own) };
    writerOf(doc, others)(valueAt(table, value), (path, value) => {
      const now = peek(doc, path);
      // One the scene no longer has is said by interfaceNotes.
      if (!near(now ?? (path.endsWith("/hidden") ? false : undefined), value) && peek(doc, path.split("/", 1)[0]!) !== undefined) out.push({ path, value });
    });
  }
  return out;
}

/** An edit written with all a joint has it bring: every change made, the edit's own first. `writeHeld` (handles.ts) is the one edits go through. */
export function writeTurned(doc: SceneDocument, path: Path, value: unknown): Change[] {
  const change = write(doc, path, heldByJoint(doc, path, value) as Value | object | undefined);
  return [change, ...jointFollows(doc, change).map((w) => write(doc, w.path, w.value))];
}

// ── A joint as an input ──────────────────────────────────────────────────────────────────────────────────────────────

/** How an input turns a node about one axis: at these values of it, these angles, in between along a line; or how it slides one, the lengths for angles. */
export interface TurnTable {
  at: number[];
  angle: number[];
  slides?: true;
}

/** An input's values with the angles its stops turn a jointed node to, or the lengths they slide it; null where it doesn't, or not by the joint's axis alone. `path`: the joint's (`jointPath`). */
export function turnTable(input: SceneInput, path: Path, joint: NodeJoint): TurnTable | null {
  const drive = input.type === "number" ? input.drives?.find((d): d is PathDrive => "path" in d && d.path === path) : undefined;
  if (!drive?.stops?.length || drive.hold) return null;
  const at: number[] = [];
  const angle: number[] = [];
  if (joint.kind === "slide") {
    for (const stop of drive.stops) {
      const p = stop.value as Vec3;
      const far = slidTo(joint, p);
      const size = Math.max(1e-3, ...p.map(Math.abs), ...joint.zero.map(Math.abs));
      if (slidePosition(joint, far).some((v, k) => Math.abs(v - p[k]!) > 1e-6 * size)) return null;
      at.push(stop.at as number);
      angle.push(far);
    }
    return { at, angle, slides: true };
  }
  for (const stop of drive.stops) {
    const q = unit(stop.value as Quat);
    const degrees = twist(quatTimes(quatBack(joint.zero), q), axisToWorld(joint.axis));
    if (!alike(jointRotation(joint, degrees), q, 1e-7)) return null;
    // From one stop to the next by the shorter way, as an input mixes them.
    const last = angle.at(-1);
    at.push(stop.at as number);
    angle.push(last === undefined ? angleNamed(joint, degrees) : degrees + 360 * Math.round((last - degrees) / 360));
  }
  return { at, angle };
}

/** What the input stands at with the joint at an angle or a length; an end of it for one it doesn't reach. */
export function valueAt({ at, angle, slides }: TurnTable, degrees: number): number {
  let best = at[0]!;
  let least = Infinity;
  for (const name of slides ? [degrees] : [degrees, degrees - 360, degrees + 360])
    for (let k = 0; k < angle.length; k++) {
      const [a, b] = [angle[k]!, angle[k + 1] ?? angle[k]!];
      const x = a === b ? 0 : Math.min(1, Math.max(0, (name - a) / (b - a)));
      const off = Math.abs(a + (b - a) * x - name);
      if (off < least - 1e-9) [best, least] = [at[k]! + ((at[k + 1] ?? at[k]!) - at[k]!) * x, off];
    }
  return best;
}

const PLACES = /^node:([^/]+)\/transform\/(rotation|position)$/;
/** What an input that turns a node about one axis, or slides one along its joint, stands at, read from the node: one turned with no joint of its own must stand on that axis's way. Null for an input that does neither. */
export function standingAt(doc: SceneDocument, input: SceneInput): number | null {
  for (const d of input.drives ?? []) {
    const [, of, channel] = ("path" in d && PLACES.exec(d.path)) || [];
    const node = doc.nodes[of ?? ""];
    if (!node) continue;
    const path = `node:${node.id}/transform/rotation`;
    const table = whole(node.joint) && channel === jointChannel(node.joint) ? turnTable(input, jointPath(node.id, node.joint), node.joint) : null;
    if (table) return valueAt(table, jointValue(node.joint!, node.transform));
    const hinge = node.joint || channel !== "rotation" ? null : hingeOf(input, path);
    if (hinge && alike(jointRotation(hinge.joint, jointAngle(hinge.joint, node.transform.rotation)), unit(node.transform.rotation), 1e-9)) return valueAt(hinge.table, jointAngle(hinge.joint, node.transform.rotation));
  }
  return null;
}
/** The input that moves a jointed node. */
export function jointInput(doc: SceneDocument, id: Id): SceneInput | null {
  const joint = doc.nodes[id]?.joint;
  return (whole(joint) && doc.asset?.interface?.inputs.find((i) => turnTable(i, jointPath(id, joint), joint))) || null;
}

/** An input's range for a joint: its limits, or, for one with none, a turn either way; a part that slides without end has none to give (null). */
const rangeOf = (joint: NodeJoint) => (isLimited(joint) ? { min: joint.from, max: joint.to } : joint.kind === "turn" ? { min: -180, max: 180 } : null);
/** The joint at angles near enough that an input, mixing by the shorter way, goes round the right one; a line needs its two ends. */
function stopsOf(joint: NodeJoint, { min, max }: { min: number; max: number }): DriveStop[] {
  const parts = joint.kind === "slide" ? 1 : Math.max(1, Math.ceil((max - min) / 60 - 1e-9));
  return Array.from({ length: parts + 1 }, (_, k) => min + ((max - min) * k) / parts).map((at) => ({ at, value: jointPlace(joint, at) }));
}
const saysRange = (joint: NodeJoint, min: number, max: number) => (joint.kind === "slide" ? `How far it slides, from ${Number(min.toPrecision(4))} to ${Number(max.toPrecision(4))}.` : `Degrees it turns, from ${round(min)} to ${round(max)}.`);

/** A joint published: a number, in degrees or the scene's units, its limits the range, standing where it is now. Null for one that can't move (from and to the same) or has no range to give. */
export function inputFromJoint(id: Id, joint: NodeJoint, transform: Transform, key: string, label: string): SceneInput | null {
  const range = rangeOf(joint);
  if (!range || !(range.max > range.min)) return null;
  const { min, max } = range;
  const now = Math.round(jointValue(joint, transform) * 1e6) / 1e6;
  return { key, label, doc: saysRange(joint, min, max), type: "number", default: Math.min(max, Math.max(min, now)), min, max, drives: [{ path: jointPath(id, joint), stops: stopsOf(joint, range) }] };
}
const round = (v: number) => Math.round(v * 100) / 100;

/** The scene's interface with a node's joint published in it, under a name of its own if none is given; throws where it can't be, saying why. */
export function publishJoint(doc: SceneDocument, id: Id, { key, label }: { key?: string; label?: string } = {}): { key: string; interface: SceneInterface } {
  const node = doc.nodes[id];
  if (!whole(node?.joint)) throw new Error(`${node?.name ?? id} has no joint to publish.`);
  const of = doc.asset?.interface ?? { inputs: [] };
  const slides = node!.joint.kind === "slide";
  const path = jointPath(id, node!.joint);
  const by = of.inputs.find((i) => i.drives?.some((d) => "path" in d && d.path === path));
  if (by) throw new Error(`The input ${by.key} ${slides ? "moves" : "turns"} ${node!.name} already.`);
  if (!rangeOf(node!.joint)) throw new Error(`${node!.name} slides without end: give its joint limits, from and to, for the control to go between.`);
  const as = key ?? inputKey(doc, label ?? node!.name);
  const input = inputFromJoint(id, node!.joint, node!.transform, as, label ?? node!.name);
  if (!input) throw new Error(`${node!.name}'s joint can't ${slides ? "slide: its limits are one place" : "turn: its limits are one angle"}.`);
  const next = { ...of, inputs: [...of.inputs, input] };
  const problem = doc.asset?.exposed?.some((e) => e.key === as) ? `the scene already exposes a setting as ${as}` : interfaceProblem(next);
  if (problem) throw new Error(`${problem[0]!.toUpperCase()}${problem.slice(1)}.`);
  return { key: as, interface: next };
}

/** The interface with the inputs that move a node following its joint, changed from `was`: null where none does, or nothing changes. `k`: the lengths of the joint now to those before. */
function republished(doc: SceneDocument, id: Id, was: NodeJoint, now: NodeJoint, k = 1): SceneInterface | null {
  const of = doc.asset?.interface;
  const path = jointPath(id, was);
  if (!of || was.kind !== now.kind || JSON.stringify(was) === JSON.stringify(now)) return null;
  let changed = false;
  /** Those whose values are lengths of the joint's own. */
  const lengths = new Set<string>();
  const inputs = of.inputs.map((input) => {
    const table = turnTable(input, path, was);
    if (!table) return input;
    const range = rangeOf(was);
    const next = rangeOf(now);
    // One published from the joint has its range too; one made by hand keeps its own, each stop at its angle. While the limits
    // are one angle the input has no range to take, and waits with the one it had.
    const turns = table.slides ? 0 : 360 * Math.round((table.angle[0]! - table.at[0]!) / 360);
    const off = table.slides ? 1e-6 * (table.at.at(-1)! - table.at[0]!) : 1e-4;
    const ranged = range && range.max > range.min ? near(input.min, range.min) && near(input.max, range.max) : near(input.min, table.at[0]) && near(input.max, table.at.at(-1));
    // Its values stay what they are in another size where it drives something else by them too.
    const own = table.at.every((at, i) => Math.abs(at + turns - table.angle[i]!) < off) && ranged && !!next && next.max > next.min && (k === 1 || input.drives!.length === 1);
    const stops = own ? stopsOf(now, next) : table.at.map((at, i) => ({ at, value: jointPlace(now, table.angle[i]! * k) }));
    const to: SceneInput = { ...input, ...(own && next), drives: input.drives!.map((d) => ("path" in d && d.path === path ? { ...d, stops } : d)) };
    if (own && k !== 1) lengths.add(input.key);
    to.default = inputValue(to, lengths.has(input.key) ? (to.default as number) * k : to.default)!;
    if (own && input.doc === saysRange(was, input.min!, input.max!)) to.doc = saysRange(now, next.min, next.max);
    if (JSON.stringify(to) === JSON.stringify(input)) return input;
    changed = true;
    return to;
  });
  if (!changed) return null;
  const parts = of.parts?.map((p) => ({ ...p, states: p.states.map((s) => ({ ...s, values: Object.fromEntries(Object.entries(s.values).map(([key, v]) => [key, inputValue(inputs.find((i) => i.key === key)!, lengths.has(key) ? (v as number) * k : v) ?? v])) })) }));
  return { ...of, inputs, ...(parts && { parts }) };
}

/**
 * The hinge an input turns a node about, read from its stops alone: a scene published before it had joints has them all the
 * same. The angles are counted from the first stop's rotation by default, or so that the input's own value is the angle
 * where it is one (published in degrees). Null where the stops turn about more than one axis, or not at all.
 */
export function hingeOf(input: SceneInput, path: Path): { joint: TurnJoint; table: TurnTable } | null {
  const drive = input.type === "number" ? input.drives?.find((d): d is PathDrive => "path" in d && d.path === path) : undefined;
  const stops = drive?.stops;
  if (!stops || stops.length < 2 || drive.hold) return null;
  const first = unit(stops[0]!.value as Quat);
  // Its axis from the stop that turns furthest from the first, where it reads best.
  let axis: Vec3 | null = null;
  let most = 1e-4;
  let last = first;
  for (const stop of stops.slice(1)) {
    const next = unit(stop.value as Quat);
    const step = quatTimes(quatBack(last), next);
    const sign = step[3] < 0 ? -1 : 1;
    const length = Math.hypot(step[0], step[1], step[2]);
    if (length > most) {
      most = length;
      axis = [step[0], step[1], step[2]].map((v) => (sign * v) / length) as Vec3;
    }
    last = next;
  }
  if (!axis) return null;
  // An axis a hair off one of the node's own is that one, its stops written with fewer figures.
  const main = axis.findIndex((v) => Math.abs(v) > 1 - 1e-7);
  if (main >= 0) axis = axis.map((v, k) => (k === main ? Math.sign(v) : 0)) as Vec3;
  const from = { kind: "turn" as const, axis: axisFromWorld(axis), zero: first };
  const table = turnTable(input, path, from);
  if (!table) return null;
  const rates = table.at.slice(1).map((at, k) => (table.angle[k + 1]! - table.angle[k]!) / (at - table.at[k]!));
  const rate = rates[0]!;
  const start = table.at[0]!;
  // In degrees already: its values are the angles.
  if (rates.every((r) => Math.abs(Math.abs(r) - 1) < 1e-3 && r * rate > 0)) {
    const way = rate < 0 ? (axis.map((v) => -v || 0) as Vec3) : axis;
    const joint: TurnJoint = { kind: "turn", axis: axisFromWorld(way), zero: quatTimes(first, turnAbout(way, -start)) };
    return { joint: { ...joint, ...limitsFrom(input, table.at) }, table: { at: table.at, angle: [...table.at] } };
  }
  return { joint: { ...from, ...limitsFrom(input, table.angle, table.at) }, table };
}
/** The input that turns a node about one axis, and the hinge its stops make: for a node with no joint of its own. */
export function drivenHinge(doc: SceneDocument, id: Id): { input: SceneInput; joint: TurnJoint; table: TurnTable } | null {
  for (const input of doc.asset?.interface?.inputs ?? []) {
    const hinge = hingeOf(input, `node:${id}/transform/rotation`);
    if (hinge) return { input, ...hinge };
  }
  return null;
}
/** A hinge's limits: the angles the input reaches between its ends. */
function limitsFrom(input: SceneInput, angle: number[], at: number[] = angle): { from?: number; to?: number } {
  const lowest = Math.max(input.min ?? -Infinity, at[0]!);
  const highest = Math.min(input.max ?? Infinity, at.at(-1)!);
  const reached = [angleAt({ at, angle }, lowest), ...angle.filter((_, k) => at[k]! > lowest && at[k]! < highest), angleAt({ at, angle }, highest)];
  const [from, to] = [Math.min(...reached), Math.max(...reached)];
  return to - from <= 360 && Math.abs(from) <= 360 && Math.abs(to) <= 360 ? { from, to } : {};
}
/** The angle at a value of the input. */
export function angleAt({ at, angle }: TurnTable, value: number): number {
  if (value <= at[0]!) return angle[0]!;
  for (let k = 1; k < at.length; k++) if (value <= at[k]!) return angle[k - 1]! + ((angle[k]! - angle[k - 1]!) * (value - at[k - 1]!)) / (at[k]! - at[k - 1]!);
  return angle.at(-1)!;
}
