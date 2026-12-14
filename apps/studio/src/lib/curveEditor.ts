// Track View - Curve Editor (Graph Editors), as Max's: the selected objects' animation as curves, one a value (X, Y
// and Z Position, Rotation and Scale, each setting keyed), keys picked and moved in time and value, their tangents
// (Auto, Linear, Step) and the tracks' out-of-range types set. The document keeps a place's key as three.js's
// numbers, local to the parent (y up, a turn a quaternion); the curves show them as Max does: its axes, a turn as Euler
// XYZ in degrees, a scale in percent, a length in the display unit. An edit goes back the same way.
import { type AnimKey, type AnimTrack, type KeyKind, type OutOfRange, sampleTrack, trackId, trackPath, withKeys } from "@3js-studio/scene";
import * as THREE from "three";
import { computed, ref, shallowRef } from "vue";

import { evaluate } from "./animation.ts";
import { actions, docVersion, model, selected } from "./studio.ts";
import { toDisplay } from "./units.ts";

export const curveEditorOpen = ref(false);
/** Track View's two modes: the Curve Editor (values over time) or the Dope Sheet (keys on rows, moved in time). */
export const trackViewMode = ref<"curves" | "dope">("curves");

/** One curve: a value of a track (a component of a place, or a setting). */
export interface Channel {
  /** `${track key}:${component}`. */
  id: string;
  /** The track's key in the document's table. */
  track: string;
  component: number;
  label: string;
  group: string;
  color: string;
  kind: "position" | "rotation" | "scale" | "param";
}

/** Max's curve colours: X red, Y green, Z blue; a setting yellow. */
const COLORS = ["#e2524a", "#5fbf5a", "#4f86e8"];
const AXES = ["X", "Y", "Z"];

// Max's axes (z up) from three's (y up), and back.
const R = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const R_INVERSE = R.clone().invert();
const deg = THREE.MathUtils.radToDeg;
const rad = THREE.MathUtils.degToRad;

/** A key's value as the curves show it (all three components of a place, or one setting). */
export function shown(kind: Channel["kind"], v: number | number[]): number[] {
  if (kind === "param") return [typeof v === "number" ? v : (v[0] ?? 0)];
  const a = v as number[];
  if (kind === "position") return [a[0]! * toDisplay.value, -a[2]! * toDisplay.value, a[1]! * toDisplay.value];
  if (kind === "scale") return [a[0]! * 100, a[2]! * 100, a[1]! * 100];
  // A turn in Max's axes, as Euler XYZ (about X, then Y, then Z, fixed axes: three's "ZYX").
  const q = R_INVERSE.clone().multiply(new THREE.Quaternion(a[0], a[1], a[2], a[3])).multiply(R);
  const e = new THREE.Euler().setFromQuaternion(q, "ZYX");
  return [deg(e.x), deg(e.y), deg(e.z)];
}

/** A key's value from the curves' numbers (all three components of a place, or one setting). */
export function stored(kind: Channel["kind"], values: number[]): number | number[] {
  if (kind === "param") return values[0]!;
  if (kind === "position") return [values[0]! / toDisplay.value, values[2]! / toDisplay.value, -values[1]! / toDisplay.value];
  if (kind === "scale") return [values[0]! / 100, values[2]! / 100, values[1]! / 100];
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(values[0]!), rad(values[1]!), rad(values[2]!), "ZYX"));
  return R.clone().multiply(q).multiply(R_INVERSE).toArray();
}

const kindOf = (path: string): Channel["kind"] => (path.endsWith("/transform/position") ? "position" : path.endsWith("/transform/rotation") ? "rotation" : path.endsWith("/transform/scale") ? "scale" : "param");

const tracks = () => model.doc.animation?.tracks ?? {};

/** The tracks of the selected objects, their curves, grouped by object and track as Max's controller window lists them. */
export const channels = computed<Channel[]>(() => {
  void docVersion.value;
  const doc = model.doc;
  const out: Channel[] = [];
  for (const id of selected.value) {
    const node = doc.nodes[id];
    if (!node) continue;
    const object = node.object ? doc.objects[node.object] : undefined;
    for (const [key, track] of Object.entries(tracks())) {
      const path = track.path;
      const own = path.startsWith(`node:${id}/`) || (object && (path.startsWith(`object:${object.id}/`) || object.modifiers.some((m) => path.startsWith(`modifier:${m}/`))));
      if (!own) continue;
      const kind = kindOf(path);
      if (kind === "param") {
        // A number an app keeps on the node goes by its whole name ("game/glow"), under Max's Custom Attributes.
        const extension = /^node:[^/]+\/extensions\/(.+)$/.exec(path)?.[1];
        const name = extension ?? path.split("/").pop()!;
        const where = extension ? "custom attributes" : path.startsWith("modifier:") ? (doc.modifiers[path.slice(9, path.indexOf("/"))]?.type ?? "modifier") : "object";
        out.push({ id: `${key}:0`, track: key, component: 0, label: name, group: `${node.name} · ${where}`, color: "#d8b84a", kind });
      } else {
        const what = kind === "position" ? "Position" : kind === "rotation" ? "Rotation" : "Scale";
        for (let c = 0; c < 3; c++) out.push({ id: `${key}:${c}`, track: key, component: c, label: `${AXES[c]} ${what}`, group: `${node.name} · ${what}`, color: COLORS[c]!, kind });
      }
    }
  }
  return out;
});

/** Which curves show: all when none is picked in the list (Max's controller window). */
export const shownChannels = ref<Set<string>>(new Set());
export const visibleChannels = computed(() => (shownChannels.value.size ? channels.value.filter((c) => shownChannels.value.has(c.id)) : channels.value));

/** A curve's keys as points: frame, shown value. A turn's angles unwrapped key to key, so a curve doesn't jump at ±180. */
export function keyPoints(channel: Channel): { t: number; v: number; index: number }[] {
  const track = tracks()[channel.track];
  if (!track) return [];
  let last: number | undefined;
  return track.keys.map((k, index) => {
    let v = shown(channel.kind, k.v)[channel.component]!;
    if (channel.kind === "rotation" && last !== undefined) v += 360 * Math.round((last - v) / 360);
    last = v;
    return { t: k.t, v, index };
  });
}

/** A curve sampled over frames, for drawing: its value at each, unwrapped as its keys are. */
export function curvePoints(channel: Channel, from: number, to: number, count: number): [number, number][] {
  const track = tracks()[channel.track];
  if (!track?.keys.length) return [];
  const out: [number, number][] = [];
  let last: number | undefined;
  for (let k = 0; k <= count; k++) {
    const t = from + ((to - from) * k) / count;
    const sample = sampleTrack(track, t);
    if (sample === undefined) continue;
    let v = shown(channel.kind, sample)[channel.component]!;
    if (channel.kind === "rotation" && last !== undefined) v += 360 * Math.round((last - v) / 360);
    last = v;
    out.push([t, v]);
  }
  return out;
}

/** The Dope Sheet's rows: a track each (a place's three values are one row), its keys' frames, its curves' picks. */
export const dopeRows = computed(() => {
  void docVersion.value;
  const out: { track: string; label: string; color: string; keys: { t: number; index: number }[]; channels: Channel[] }[] = [];
  for (const c of visibleChannels.value) {
    const row = out.find((r) => r.track === c.track);
    if (row) row.channels.push(c);
    else out.push({ track: c.track, label: c.kind === "param" ? `${c.group} · ${c.label}` : c.group, color: c.kind === "param" ? c.color : "#7d848e", keys: (tracks()[c.track]?.keys ?? []).map((k, index) => ({ t: k.t, index })), channels: [c] });
  }
  return out;
});

/** Picked keys: `${track}|${key index}|${component}`. */
export const pickedKeys = shallowRef<Set<string>>(new Set());
export const keyId = (channel: Channel, index: number) => `${channel.track}|${index}|${channel.component}`;
/** A pick's parts, read from the end: a track's key holds `|` itself (a path with its slashes turned). */
const parse = (id: string) => {
  const parts = id.split("|");
  const component = Number(parts.pop());
  const index = Number(parts.pop());
  return { track: parts.join("|"), index, component };
};

/** The tracks the picked keys are on, and for each the key indexes and components picked. */
function pickedByTrack(): Map<string, Map<number, Set<number>>> {
  const out = new Map<string, Map<number, Set<number>>>();
  for (const id of pickedKeys.value) {
    const { track, index, component } = parse(id);
    let keys = out.get(track);
    if (!keys) out.set(track, (keys = new Map()));
    let components = keys.get(index);
    if (!components) keys.set(index, (components = new Set()));
    components.add(component);
  }
  return out;
}

/** The tracks as a drag started, so a drag is applied from them each move. */
let dragStart: Record<string, AnimTrack> | null = null;
export function startKeyDrag(): void {
  dragStart = structuredClone(tracks());
}
export function endKeyDrag(): void {
  dragStart = null;
}

/**
 * Moves the picked keys by whole frames and, for the components picked, by a value in the curves' numbers. A key moved
 * onto another of its track takes its place (as Max merges them). One undo step a drag.
 */
export function moveKeys(frames: number, value: number): void {
  const start = dragStart ?? structuredClone(tracks());
  const picked = pickedByTrack();
  const next = new Set<string>();
  model.transact(
    "Move Keys",
    () => {
      for (const [key, indexes] of picked) {
        const track = start[key];
        if (!track) continue;
        const kind = kindOf(track.path);
        const moved: (AnimKey & { from: number })[] = [];
        const stayed: AnimKey[] = [];
        track.keys.forEach((k, index) => {
          const components = indexes.get(index);
          if (!components) return stayed.push(k);
          const values = shown(kind, k.v);
          for (const c of components) values[c] = values[c]! + value;
          moved.push({ ...k, t: k.t + frames, v: value === 0 ? k.v : stored(kind, values), from: index });
        });
        const times = new Set(moved.map((k) => k.t));
        const keys = [...stayed.filter((k) => !times.has(k.t)), ...moved].sort((a, b) => a.t - b.t);
        // The picks follow their keys to their new places in the order.
        keys.forEach((k, index) => {
          const from = (k as { from?: number }).from;
          if (from === undefined) return;
          for (const c of indexes.get(from)!) next.add(`${key}|${index}|${c}`);
        });
        model.set(trackPath(key), withKeys(track, (keys as (AnimKey & { from?: number })[]).map(({ from: _from, ...k }) => k)));
      }
    },
    { merge: "curve-keys" },
  );
  pickedKeys.value = next;
  evaluate();
}

/** Sets one picked key's frame or value exactly (the Curve Editor's key fields). */
export function setKeyField(field: "t" | "v", to: number): void {
  const [only] = pickedKeys.value;
  if (pickedKeys.value.size !== 1 || !only) return;
  const { track: key, index, component } = parse(only);
  const track = tracks()[key];
  const k = track?.keys[index];
  if (!track || !k) return;
  startKeyDrag();
  if (field === "t") moveKeys(Math.round(to) - k.t, 0);
  else {
    const channel = channels.value.find((c) => c.track === key && c.component === component);
    const now = channel ? keyPoints(channel).find((p) => p.index === index)?.v : undefined;
    if (now !== undefined) moveKeys(0, to - now);
  }
  endKeyDrag();
}

// ── Bezier handles: a key's own slopes (Max's Custom tangents). A turn has none: it is paced along its arc. ──

/** A key's slopes as the document holds them, one per component: its own if custom, else as its curve passes it. */
function docSlopes(track: AnimTrack, index: number): { in: number[]; out: number[] } {
  const k = track.keys[index]!;
  const asArray = (v: number | number[]) => (Array.isArray(v) ? v : [v]);
  if (k.kind === "custom" && k.in !== undefined && k.out !== undefined) return { in: asArray(k.in), out: asArray(k.out) };
  const h = 0.25;
  const at = (t: number) => asArray(sampleTrack(track, t)!);
  const here = asArray(k.v);
  const before = at(k.t - h);
  const after = at(k.t + h);
  return { in: here.map((v, c) => (v - before[c]!) / h), out: after.map((v, c) => (v - here[c]!) / h) };
}

/** A slope as the curves show it (a place's in Max's axes and the display unit, a scale's in percent). */
const shownSlope = (kind: Channel["kind"], slope: number[]) => (kind === "param" ? slope : shown(kind, slope));

/** A picked key's handles, as slopes the curves show (value a frame), or null for a turn's key. */
export function tangentsOf(channel: Channel, index: number): { in: number; out: number } | null {
  if (channel.kind === "rotation") return null;
  const track = tracks()[channel.track];
  if (!track?.keys[index]) return null;
  const slopes = docSlopes(track, index);
  return { in: shownSlope(channel.kind, slopes.in)[channel.component]!, out: shownSlope(channel.kind, slopes.out)[channel.component]! };
}

/**
 * A handle dragged: the key becomes custom with that slope (in the curves' numbers) on its curve's component, on both
 * sides, or only on the side dragged when `broken` (Max's Shift). Its other components keep their slopes.
 */
export function setTangent(channel: Channel, index: number, side: "in" | "out", slope: number, broken: boolean): void {
  if (channel.kind === "rotation") return;
  const track = tracks()[channel.track];
  const k = track?.keys[index];
  if (!track || !k) return;
  const slopes = docSlopes(track, index);
  const toDoc = (doc: number[]) => {
    if (channel.kind === "param") return [slope];
    const view = shown(channel.kind, doc);
    view[channel.component] = slope;
    return stored(channel.kind, view) as number[];
  };
  const inSlope = side === "in" || !broken ? toDoc(slopes.in) : slopes.in;
  const outSlope = side === "out" || !broken ? toDoc(slopes.out) : slopes.out;
  const one = (v: number[]) => (Array.isArray(k.v) ? v : v[0]!);
  const keys = track.keys.map((key, i) => (i === index ? { t: key.t, v: key.v, kind: "custom" as const, in: one(inSlope), out: one(outSlope) } : key));
  model.set(trackPath(channel.track), withKeys(track, keys), { label: "Move Tangent", merge: `tangent:${channel.track}:${index}` });
  evaluate();
}

/** Deletes the picked keys (the whole key of a place: its three values are one key here); a track left empty goes. */
export function deletePickedKeys(): void {
  const picked = pickedByTrack();
  if (!picked.size) return;
  model.transact("Delete Keys", () => {
    for (const [key, indexes] of picked) {
      const track = tracks()[key];
      if (!track) continue;
      const keys = track.keys.filter((_, index) => !indexes.has(index));
      model.set(trackPath(key), keys.length ? withKeys(track, keys) : undefined);
    }
  });
  pickedKeys.value = new Set();
  evaluate();
}

/** Max's tangent buttons, on the picked keys: Auto (smooth), Linear, Step. */
export function setKeyKind(kind: KeyKind): void {
  const picked = pickedByTrack();
  if (!picked.size) return;
  model.transact(`Set Tangents to ${kind === "smooth" ? "Auto" : kind === "linear" ? "Linear" : "Step"}`, () => {
    for (const [key, indexes] of picked) {
      const track = tracks()[key];
      if (!track) continue;
      model.set(trackPath(key), withKeys(track, track.keys.map((k, index) => (indexes.has(index) ? (kind === "smooth" ? { t: k.t, v: k.v } : { t: k.t, v: k.v, kind }) : k))));
    }
  });
  evaluate();
}

/** The tracks the out-of-range buttons act on: those with picked keys, else those whose curves show. */
function rangedTracks(): string[] {
  const picked = [...pickedByTrack().keys()];
  return picked.length ? picked : [...new Set(visibleChannels.value.map((c) => c.track))];
}

/** Max's Parameter Curve Out-of-Range Types: Constant (the ends hold), Cycle, Ping Pong. */
export function setOutOfRange(type: OutOfRange | "constant"): void {
  const keys = rangedTracks();
  if (!keys.length) return;
  model.transact("Out-of-Range Types", () => {
    for (const key of keys) {
      const track = tracks()[key];
      if (!track) continue;
      model.set(trackPath(key), { path: track.path, keys: track.keys, ...(type !== "constant" && { outOfRange: type }) });
    }
  });
  evaluate();
}

/** The out-of-range type the buttons light up: the tracks' own when they agree. */
export const rangeType = computed<OutOfRange | "constant" | null>(() => {
  void docVersion.value;
  void pickedKeys.value;
  const types = new Set(rangedTracks().map((key) => tracks()[key]?.outOfRange ?? "constant"));
  return types.size === 1 ? [...types][0]! : null;
});

// Registered when the window's component loads (App.vue), after the studio: importing this from studio.ts would load
// units.ts, which reads the document, before the studio has one.
actions.register("graph.curveEditor", () => (curveEditorOpen.value = !curveEditorOpen.value));

export { trackId };
