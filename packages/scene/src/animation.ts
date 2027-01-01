// Animation as data: tracks of keys, each track naming a value in the document by its path, so anything
// a path can reach can be keyed (a node's position, a modifier's angle, a light's multiplier). Times are
// in frames, as Max's time slider counts them. Rotations are quaternions, turned along the shortest arc.
import type { SceneDocument } from "./document.ts";
import type { Path } from "./paths.ts";

/**
 * Max's common tangent kinds: smooth (its default, Auto), straight lines, holding until the next key, or custom (the
 * Curve Editor's Bezier handles: the key's own slopes, `in` and `out`).
 */
export type KeyKind = "smooth" | "linear" | "step" | "custom";

export interface AnimKey {
  t: number;
  v: number | number[];
  /** How the value leaves this key; smooth when left out. */
  kind?: KeyKind;
  /**
   * A custom key's slopes, in value a frame (a number, or one per component of a place): arriving (`in`) and leaving
   * (`out`). Equal unless broken apart. Turns don't take them (a turn's pace is along its arc).
   */
  in?: number | number[];
  out?: number | number[];
}

/**
 * What a track gives outside its keys, two of Max's Parameter Curve Out-of-Range Types: "cycle" repeats the keys as
 * they are, "pingPong" plays them forward and back. Left out, the first and last values hold (Max's Constant).
 */
export type OutOfRange = "cycle" | "pingPong";

export interface AnimTrack {
  path: Path;
  /** In time order. */
  keys: AnimKey[];
  outOfRange?: OutOfRange;
}

/** A track's keys replaced, and its path where it moves to another value: what else the track holds stays. */
export const withKeys = (track: AnimTrack, keys: AnimKey[], path: Path = track.path): AnimTrack => ({ path, keys, ...(track.outOfRange && { outOfRange: track.outOfRange }) });

export interface Animation {
  /** The active time segment, in frames (Max's Time Configuration). */
  start: number;
  end: number;
  fps: number;
  /** By `trackId(path)`. */
  tracks: Record<string, AnimTrack>;
  /** Named ranges of the timeline, an app's states (a loop while waiting, a waking): what the cooker hands out as clips. */
  clips?: AnimClip[];
  /** Named times, as Max's Time Tags: an app takes those inside a clip as events (a character passing through). */
  tags?: TimeTag[];
}

/** A named range of frames; `loop` when an app plays it round. Names are unique. */
export interface AnimClip {
  name: string;
  start: number;
  end: number;
  loop?: boolean;
}

/** A named frame. */
export interface TimeTag {
  name: string;
  t: number;
}

export const newAnimation = (): Animation => ({ start: 0, end: 100, fps: 30, tracks: {} });
export const animationOf = (doc: SceneDocument): Animation => doc.animation ?? newAnimation();

/** A track's key in the table: a path holds slashes, and a table's key can't. */
export const trackId = (path: Path): string => path.replaceAll("/", "|");
export const trackPath = (track: string): Path => `scene/animation/tracks/${track}`;

const isRotation = (path: Path) => path.endsWith("/rotation");

/** One turn on the way to another, by the shorter way round. */
export function slerp(a: number[], b: number[], x: number): number[] {
  let dot = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!;
  const sign = dot < 0 ? -1 : 1;
  dot *= sign;
  const near = dot > 0.9995;
  const angle = near ? 0 : Math.acos(Math.min(dot, 1));
  const s = near ? 0 : Math.sin(angle);
  const p = near ? 1 - x : Math.sin((1 - x) * angle) / s;
  const q = (near ? x : Math.sin(x * angle) / s) * sign;
  const out = [0, 1, 2, 3].map((k) => p * a[k]! + q * b[k]!);
  const length = Math.hypot(...out) || 1;
  return out.map((v) => v / length);
}

/**
 * A slope for a smooth key, as Max's Auto tangents behave: flat at a track's ends and where the value
 * turns back, so it doesn't overshoot, otherwise along its neighbours.
 */
function slope(before: number | undefined, tBefore: number, at: number, after: number | undefined, tAfter: number): number {
  if (before === undefined || after === undefined) return 0;
  if ((at - before) * (after - at) <= 0) return 0;
  return (after - before) / (tAfter - tBefore);
}

function hermite(p0: number, m0: number, p1: number, m1: number, dt: number, x: number): number {
  const x2 = x * x;
  const x3 = x2 * x;
  return (2 * x3 - 3 * x2 + 1) * p0 + (x3 - 2 * x2 + x) * dt * m0 + (-2 * x3 + 3 * x2) * p1 + (x3 - x2) * dt * m1;
}

/** The turn from one rotation to another, by the shortest way: its angle, and its axis in the first one's space. */
function turn(a: number[], b: number[]): { angle: number; axis: number[] } {
  // conj(a) · b
  let x = a[3]! * b[0]! - a[0]! * b[3]! - a[1]! * b[2]! + a[2]! * b[1]!;
  let y = a[3]! * b[1]! + a[0]! * b[2]! - a[1]! * b[3]! - a[2]! * b[0]!;
  let z = a[3]! * b[2]! - a[0]! * b[1]! + a[1]! * b[0]! - a[2]! * b[3]!;
  let w = a[3]! * b[3]! + a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  if (w < 0) [x, y, z, w] = [-x, -y, -z, -w];
  const s = Math.hypot(x, y, z);
  return { angle: 2 * Math.atan2(s, w), axis: s > 1e-9 ? [x / s, y / s, z / s] : [0, 0, 0] };
}

/**
 * How fast a smooth rotation key is passed, in radians a frame: Auto tangents for a turn. Still at a track's ends
 * and where the turn comes back on itself; otherwise the pace of its two neighbours, so a turn keyed along its way
 * keeps going through each key rather than stopping at it.
 */
function turnSpeed(before: AnimKey | undefined, at: AnimKey, after: AnimKey | undefined): number {
  if (!before || !after || !Array.isArray(before.v) || !Array.isArray(at.v) || !Array.isArray(after.v)) return 0;
  const into = turn(before.v, at.v);
  const out = turn(at.v, after.v);
  // A turn leaves its own axis where it was, so the axis into the key and the axis out of it compare as they are.
  if (into.axis[0]! * out.axis[0]! + into.axis[1]! * out.axis[1]! + into.axis[2]! * out.axis[2]! <= 0) return 0;
  return (into.angle + out.angle) / (after.t - before.t);
}

const component = (v: number | number[] | undefined, c: number): number | undefined => (v === undefined ? undefined : typeof v === "number" ? v : v[c]);

/** Whether two keys hold one value; a rotation and its negation are the same turn. */
const same = (a: number | number[], b: number | number[]) => (Array.isArray(a) && Array.isArray(b) ? a.every((v, c) => Math.abs(v - b[c]!) < 1e-9) || (a.length === 4 && a.every((v, c) => Math.abs(v + b[c]!) < 1e-9)) : a === b);

/**
 * A track's value at a time. Outside its keys the first and last values hold, unless the track repeats
 * (`outOfRange`). A cycle that ends on the value it began with is passed smoothly: its end keys take their pace from
 * the keys round the join, so a loop keyed over one turn has no stop in it.
 */
export function sampleTrack(track: AnimTrack, t: number): number | number[] | undefined {
  const keys = track.keys;
  if (!keys.length) return undefined;
  const first = keys[0]!;
  const last = keys.at(-1)!;
  const span = last.t - first.t;
  if (track.outOfRange && span > 0 && (t < first.t || t > last.t)) {
    const turns = Math.floor((t - first.t) / span);
    const within = t - first.t - turns * span;
    t = first.t + (track.outOfRange === "pingPong" && turns % 2 !== 0 ? span - within : within);
  }
  if (t <= first.t) return first.v;
  if (t >= last.t) return last.v;
  let i = 0;
  while (keys[i + 1]!.t <= t) i++;
  const a = keys[i]!;
  const b = keys[i + 1]!;
  const kind = a.kind ?? "smooth";
  if (kind === "step") return a.v;
  const dt = b.t - a.t;
  const x = (t - a.t) / dt;
  // Round a seamless cycle's join, the neighbour of an end key is the key next to the other end, a span away.
  const seamless = track.outOfRange === "cycle" && keys.length > 2 && same(first.v, last.v);
  const before = keys[i - 1] ?? (seamless ? { ...keys.at(-2)!, t: keys.at(-2)!.t - span } : undefined);
  const after = keys[i + 2] ?? (seamless ? { ...keys[1]!, t: keys[1]!.t + span } : undefined);
  if (isRotation(track.path) && Array.isArray(a.v) && Array.isArray(b.v)) {
    if (kind === "linear") return slerp(a.v, b.v, x);
    const { angle } = turn(a.v, b.v);
    if (angle < 1e-9) return a.v;
    // The way along the arc, leaving and arriving at each key's own pace (held under 3, past which the way would turn back).
    const pace = (speed: number) => Math.min((speed * dt) / angle, 3);
    return slerp(a.v, b.v, hermite(0, pace(turnSpeed(before, a, b)), 1, pace(turnSpeed(a, b, after)), 1, x));
  }
  const value = (c: number) => {
    const p0 = component(a.v, c)!;
    const p1 = component(b.v, c)!;
    if (kind === "linear") return p0 + (p1 - p0) * x;
    // A custom key leaves at its own slope; the next key, if custom, is reached at its own.
    const m0 = kind === "custom" && a.out !== undefined ? component(a.out, c)! : slope(before && component(before.v, c), before?.t ?? 0, p0, p1, b.t);
    const m1 = b.kind === "custom" && b.in !== undefined ? component(b.in, c)! : slope(p0, a.t, p1, after && component(after.v, c), after?.t ?? 0);
    return hermite(p0, m0, p1, m1, dt, x);
  };
  return Array.isArray(a.v) ? a.v.map((_, c) => value(c)) : value(0);
}

/** A track with a key set at a time: replaced if one is there, otherwise put in order. */
export function withKey(track: AnimTrack, t: number, v: number | number[]): AnimTrack {
  const keys = track.keys.filter((k) => k.t !== t);
  const kept = track.keys.find((k) => k.t === t);
  keys.push(kept ? { ...kept, t, v } : { t, v });
  keys.sort((a, b) => a.t - b.t);
  return withKeys(track, keys);
}

/** A track with every key moved in time: later for a positive number of frames. */
export const shiftedTrack = (track: AnimTrack, frames: number): AnimTrack => withKeys(track, track.keys.map((k) => ({ ...k, t: k.t + frames })));

/**
 * Whether a path's value can be keyed: a node's place, a number among an object's, modifier's or material's settings,
 * or a number an app keeps on a node (`node:<id>/extensions/game/glow`, as Max's custom attributes), which the
 * app's own shaders read.
 */
export function isKeyable(path: Path): boolean {
  return (
    /^node:[^/]+\/transform\/(position|rotation|scale)$/.test(path) ||
    /^node:[^/]+\/extensions(\/[^/]+)+$/.test(path) ||
    /^(object:[^/]+\/base\/params|modifier:[^/]+\/params|material:[^/]+\/params|map:[^/]+\/params)\/[^/]+$/.test(path) ||
    // A procedural graph's own settings (its Grown, its reach): what a graph animates by.
    /^object:[^/]+\/base\/graph\/settings\/[^/]+\/value$/.test(path)
  );
}

/** Whether a value can be a key of a path: a place as 3 numbers (a turn as 4), a setting as one number. */
export function isKeyableValue(path: Path, v: unknown): v is number | number[] {
  // A turn is a unit quaternion: [0, 0, 0, 0] would collapse the node.
  if (/\/transform\/rotation$/.test(path)) return Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) && Math.abs(Math.hypot(...(v as number[])) - 1) < 1e-3;
  if (/\/transform\/(position|scale)$/.test(path)) return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  return Number.isFinite(v);
}

/** Whether a track belongs to a node: its place, its object's settings, or its object's modifiers'. */
export function trackBelongsTo(doc: SceneDocument, track: AnimTrack, nodeId: string): boolean {
  const node = doc.nodes[nodeId];
  if (!node) return false;
  if (track.path.startsWith(`node:${nodeId}/`)) return true;
  const object = node.object ? doc.objects[node.object] : undefined;
  if (!object) return false;
  if (track.path.startsWith(`object:${object.id}/`)) return true;
  if (object.modifiers.some((m) => track.path.startsWith(`modifier:${m}/`))) return true;
  return !!node.material && track.path.startsWith(`material:${node.material}/`);
}
