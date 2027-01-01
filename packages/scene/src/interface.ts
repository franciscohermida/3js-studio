// What a scene publishes to whoever places it: named inputs with a sentence each, parts with named states, and the
// events that move a part from one state to another. Plain data, read by a person's panel, an agent and a game alike:
// this file says what it holds, what it writes into the document, and which move an event takes. No three.js, no code
// in the data, no expressions.
//
// An input drives document paths, each through a few stops (at this input, that value: Max's Reaction Manager), or a
// clip, which it moves along. A state is a set of input values. A move takes a part to a state by easing its inputs
// there from wherever they are, so one interrupted halfway needs nothing said about it.
import { type AnimTrack, animationOf, isKeyableValue, sampleTrack, slerp } from "./animation.ts";
import type { Id, SceneDocument, Value } from "./document.ts";
import { heldByJoint, playedAt } from "./joints.ts";
import { type Path, peek } from "./paths.ts";

export type InputType = "number" | "boolean" | "choice" | "color" | "trigger";
/** An input's value: a number, on or off, one of its options, or `#rrggbb`. */
export type InputValue = number | boolean | string;
export type InputValues = Record<string, InputValue>;

export interface SceneInput {
  key: string;
  label?: string;
  /** One sentence: what it does, for a person's tooltip and for an agent. */
  doc?: string;
  /** A trigger holds no value: it is an event the scene takes, which `moves` name. */
  type: InputType;
  /** What it is until someone sets it. Every type but a trigger has one. */
  default?: InputValue;
  /** A number's range: a value past it is held at its end. */
  min?: number;
  max?: number;
  step?: number;
  /** What a choice offers. */
  options?: string[];
  drives?: SceneDrive[];
  /** The objects that set it off when one is clicked, or anything linked under it: an event is sent, a switch turned over. No other type takes a click. */
  click?: Id[];
}

/** One thing an input sets: a path, or a clip it moves along (its `min` at the clip's first frame, its `max` at the last). */
export type SceneDrive = PathDrive | ClipDrive;
export interface PathDrive {
  path: Path;
  /**
   * The path's value at some of the input's: between two of a number's it is mixed (a turn by the shorter way, a colour
   * channel by channel), or held until the next with `hold`; a switch's or a choice's is the stop of that value. Left
   * out, the path takes the input's value as it is.
   */
  stops?: DriveStop[];
  hold?: boolean;
}
export interface ClipDrive {
  clip: string;
}
export interface DriveStop {
  at: InputValue;
  value: Value;
}

/** A thing of the scene that is in one state at a time (a lid, a lamp). Each part moves on its own, all of them at once. */
export interface ScenePart {
  key: string;
  label?: string;
  doc?: string;
  start: string;
  states: SceneState[];
  moves?: SceneMove[];
}

export interface SceneState {
  name: string;
  doc?: string;
  /** The inputs this state sets; the others stay as they are. */
  values: InputValues;
}

export interface SceneMove {
  /** The trigger that asks for it. Left out, it is taken by itself once `from` is reached (a warming that ends in on). */
  on?: string;
  /** Left out, from any state. */
  from?: string;
  to: string;
  /** How long the whole way takes; one that starts partway takes that part of it. Left out, at once. */
  seconds?: number;
  /** `smooth` when left out. */
  ease?: Ease;
}

export const EASES = ["smooth", "linear", "in", "out"] as const;
export type Ease = (typeof EASES)[number];

export interface SceneInterface {
  inputs: SceneInput[];
  parts?: ScenePart[];
}

export const EMPTY_INTERFACE: SceneInterface = { inputs: [] };
const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

/**
 * What a scene publishes: its `asset.interface`, and each of its `asset.exposed` settings as an input that writes its
 * path as it is. An exposed setting that isn't a number, a switch or a text (a list) has no input to show it with; a
 * placement's `values` still set it.
 */
export function interfaceOf(doc: SceneDocument): SceneInterface {
  const own = doc.asset?.interface;
  const exposed: SceneInput[] = [];
  for (const e of doc.asset?.exposed ?? []) {
    const known = exposed.find((i) => i.key === e.key);
    if (known) {
      known.drives!.push({ path: e.path });
      continue;
    }
    const value = peek(doc, e.path);
    const type = typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : isHex(value) ? "color" : typeof value === "string" ? "choice" : null;
    if (type) exposed.push({ key: e.key, ...(e.label !== undefined && { label: e.label }), type, default: value as InputValue, drives: [{ path: e.path }] });
  }
  if (!own) return { inputs: exposed };
  return exposed.length ? { ...own, inputs: [...own.inputs, ...exposed] } : own;
}

export const inputOf = (of: SceneInterface, key: string): SceneInput | undefined => of.inputs.find((i) => i.key === key);
export const partOf = (of: SceneInterface, key: string): ScenePart | undefined => of.parts?.find((p) => p.key === key);
export const stateIn = (part: ScenePart, name: string): SceneState | undefined => part.states.find((s) => s.name === name);

/** Every input as the scene starts: its default, then what each part's first state sets. */
export function initialValues(of: SceneInterface): InputValues {
  const out: InputValues = {};
  for (const i of of.inputs) if (i.type !== "trigger" && i.default !== undefined) out[i.key] = i.default;
  for (const part of of.parts ?? []) Object.assign(out, stateIn(part, part.start)?.values);
  return out;
}

/** A value as an input takes it: a number held within its range; undefined for one of another kind. */
export function inputValue(input: SceneInput, value: unknown): InputValue | undefined {
  if (input.type === "number") {
    if (!Number.isFinite(value)) return undefined;
    const from = input.min ?? 0;
    // A whole step holds it to whole ones (a count of segments); a finer one is only how a slider moves.
    const v = input.step && Number.isInteger(input.step) ? from + Math.round(((value as number) - from) / input.step) * input.step : (value as number);
    return Math.min(input.max ?? Infinity, Math.max(input.min ?? -Infinity, v));
  }
  if (input.type === "boolean") return typeof value === "boolean" ? value : undefined;
  if (input.type === "color") return isHex(value) ? value : undefined;
  if (input.type === "choice") return typeof value === "string" && (!input.options || input.options.includes(value)) ? value : undefined;
  return undefined;
}

/** Whether a click can set an input off: an event it sends, a switch it turns over. */
export const takesClick = (input: SceneInput): boolean => input.type === "trigger" || input.type === "boolean";

/**
 * What a click on a node sets off: of the node and what it is linked to, upwards, the first that a control names (`on`), and of the controls that
 * name it the first that does something now (`input`; null when none does). `can` says whether an event would. Null for a node that takes no click.
 * So one click does one thing: a sash that `raise` and `lower` both name goes the way it can.
 */
export function clickOn(of: SceneInterface, nodes: SceneDocument["nodes"], node: Id, can: (event: string) => boolean = () => true): { on: Id; input: SceneInput | null } | null {
  const clicked = of.inputs.filter((i) => i.click?.length);
  if (!clicked.length) return null;
  for (let id: Id | null | undefined = node; id; id = nodes[id]?.parent) {
    const by = clicked.filter((i) => i.click!.includes(id!));
    if (by.length) return { on: id, input: by.find((i) => i.type !== "trigger" || can(i.key)) ?? null };
  }
  return null;
}
/** The controls that a click on a node itself sets off, by their keys. */
export const clicksOf = (of: SceneInterface, node: Id): string[] => of.inputs.filter((i) => i.click?.includes(node)).map((i) => i.key);
/** An interface where a click on a node sets off these controls and no others. */
export const withClicks = (of: SceneInterface, node: Id, keys: readonly string[]): SceneInterface => ({
  ...of,
  inputs: of.inputs.map((input) => {
    const has = !!input.click?.includes(node);
    if (has === keys.includes(input.key)) return input;
    const { click = [], ...rest } = input;
    const next = has ? click.filter((id) => id !== node) : [...click, node];
    return next.length ? { ...rest, click: next } : rest;
  }),
});

/** What an input takes, in words, for a refusal: "a number from 0 to 1". */
export function wants(input: SceneInput): string {
  if (input.type === "number") return input.min !== undefined && input.max !== undefined ? `a number from ${input.min} to ${input.max}` : "a number";
  if (input.type === "choice") return input.options ? `one of ${input.options.join(", ")}` : "a text";
  return { boolean: "true or false", color: "a colour, #rrggbb", trigger: "to be sent, not set" }[input.type];
}

const byte = (hex: string, k: number) => Number.parseInt(hex.slice(1 + 2 * k, 3 + 2 * k), 16);
/** One colour on the way to another, channel by channel as they are written. */
export const mixHex = (a: string, b: string, x: number): string => `#${[0, 1, 2].map((k) => Math.round(byte(a, k) + (byte(b, k) - byte(a, k)) * x).toString(16).padStart(2, "0")).join("")}`;

function mixed(path: Path, a: Value, b: Value, x: number): Value {
  if (typeof a === "number" && typeof b === "number") return a + (b - a) * x;
  if (isHex(a) && isHex(b)) return mixHex(a, b, x);
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && [...a, ...b].every((v) => typeof v === "number")) {
    if (path.endsWith("/rotation")) return slerp(a as number[], b as number[], x);
    return a.map((v, k) => (v as number) + ((b[k] as number) - (v as number)) * x);
  }
  return x < 1 ? a : b;
}

/** What a drive writes at an input's value; undefined where it has no stop for it (the scene's own value, then). */
function driven(drive: PathDrive, value: InputValue): Value | undefined {
  const stops = drive.stops;
  if (!stops) return value;
  if (typeof value !== "number") return stops.find((s) => s.at === value)?.value;
  let k = 0;
  while (k < stops.length - 1 && (stops[k + 1]!.at as number) <= value) k++;
  const a = stops[k]!;
  const b = stops[k + 1];
  const at = a.at as number;
  return drive.hold || !b || value <= at ? a.value : mixed(drive.path, a.value, b.value, (value - at) / ((b.at as number) - at));
}

/** A clip's tracks: those with a key inside its range, or on their way from one to another through it, so one clip's playing leaves alone what another animates. */
export function clipTracks(doc: SceneDocument, name: string): { start: number; end: number; tracks: AnimTrack[] } | null {
  const clip = doc.animation?.clips?.find((c) => c.name === name);
  if (!clip) return null;
  const moves = (t: AnimTrack) => t.keys.some((k) => k.t >= clip.start && k.t <= clip.end) || JSON.stringify(sampleTrack(t, clip.start)) !== JSON.stringify(sampleTrack(t, clip.end));
  return { start: clip.start, end: clip.end, tracks: Object.values(animationOf(doc).tracks).filter(moves) };
}

/** A key out of a label (Lamp Arm: lampArm), numbered where it is taken. */
export function keyFrom(label: string, taken: (name: string) => boolean): string {
  const words = label.replaceAll(/[^A-Za-z0-9]+/g, " ").trim().split(" ");
  const stem = words.map((w, k) => (k ? w[0]!.toUpperCase() + w.slice(1) : w.toLowerCase())).join("").replace(/^[^A-Za-z]+/, "") || "input";
  let name = stem;
  for (let k = 2; taken(name) || name in Object.prototype; k++) name = `${stem}${k}`;
  return name;
}
/** A key for a new input of a scene, that neither an input nor an exposed setting has. */
export const inputKey = (doc: SceneDocument, label: string): string => keyFrom(label, (name) => !!doc.asset?.interface?.inputs.some((i) => i.key === name) || !!doc.asset?.exposed?.some((e) => e.key === name));

export type PathWrite = (path: Path, value: Value) => void;

/**
 * An input made ready to write: called with its value, it writes everything it drives. What it reads of the document is read
 * once, here, but for the joint of a node it turns, which holds it as it holds a hand (joints.ts).
 */
export function writerOf(doc: SceneDocument, input: SceneInput): (value: InputValue, write: PathWrite) => void {
  const clips = (input.drives ?? []).flatMap((d) => ("clip" in d ? (clipTracks(doc, d.clip) ?? []) : []));
  const paths = (input.drives ?? []).filter((d): d is PathDrive => "path" in d).map((d) => ({ d, own: (d.path.endsWith("/hidden") ? (peek(doc, d.path) ?? false) : peek(doc, d.path)) as Value | undefined }));
  const min = input.min ?? 0;
  const span = (input.max ?? 1) - min;
  return (value, write) => {
    for (const { d, own } of paths) {
      const v = driven(d, value) ?? own;
      if (v !== undefined) write(d.path, heldByJoint(doc, d.path, v) as Value);
    }
    for (const c of clips) {
      const frame = c.start + ((Number(value) - min) / span) * (c.end - c.start);
      for (const t of c.tracks) {
        const v = playedAt(doc, t, frame);
        if (v !== undefined) write(t.path, v);
      }
    }
  };
}

/** The input that has a path take a value, and what it is set to for that: a switch's, one of a choice's, a stop of a number's. Null where none does. */
export function inputGiving(doc: SceneDocument, path: Path, value: Value): { key: string; value: InputValue } | null {
  for (const i of interfaceOf(doc).inputs)
    for (const d of i.drives ?? []) {
      if (!("path" in d) || d.path !== path) continue;
      const to = (i.type === "boolean" ? [true, false] : i.type === "choice" ? (i.options ?? []) : (d.stops ?? []).map((s) => s.at)).find((at) => driven(d, at) === value);
      if (to !== undefined) return { key: i.key, value: to };
    }
  return null;
}

/** Every path an input writes, its clips' included. */
export const pathsOf = (doc: SceneDocument, input: SceneInput): Path[] =>
  (input.drives ?? []).flatMap((d) => ("path" in d ? [d.path] : (clipTracks(doc, d.clip)?.tracks.map((t) => t.path) ?? [])));

/**
 * The move an event takes a part on from a state (or, with no event, the one it goes on by itself), or null when it
 * means nothing there. The first in the list that fits. This is the whole state machine: where a part is on its way,
 * and so what an interruption does, is the inputs' own.
 */
export const moveFor = (part: ScenePart, from: string, event?: string): SceneMove | null => part.moves?.find((m) => m.on === event && (m.from ?? from) === from && m.to !== from) ?? null;

/**
 * The move an event takes a part on from between its states, where a hand left it: as in the state it was last in, when
 * that is known, or else the first move the event asks for. So a door left ajar shuts when it is asked to shut, though
 * the move that does it is written from open, and one event that does both turns it back from where it was going.
 */
export const moveBetween = (part: ScenePart, event: string, last?: string | null): SceneMove | null => (last ? moveFor(part, last, event) : null) ?? part.moves?.find((m) => m.on === event) ?? null;

/** Whether an input stands at a value: a number within a thousandth of its range, which a slider or a drag stops short by, and always less than half its step. */
function standsAt(input: SceneInput | undefined, now: InputValue | undefined, value: InputValue): boolean {
  if (typeof now !== "number" || typeof value !== "number") return now === value;
  const range = input?.min !== undefined && input.max !== undefined ? input.max - input.min : 0;
  return Math.abs(now - value) <= Math.min(Math.max(range / 1000, Math.abs(value) * 1e-6), (input?.step ?? Infinity) / 2.5);
}

/** Whether a set of input values is a state's: every one it sets stands where it sets it. */
export const isIn = (of: SceneInterface, state: SceneState, values: InputValues): boolean => Object.entries(state.values).every(([k, v]) => standsAt(inputOf(of, k), values[k], v));

/**
 * The state a part is in by a set of input values: of those whose values they all are, the one that sets most, and of
 * several alike the one it was last in (`last`, when that is known), then where it starts; null for none (between two: on
 * its way, or left there by hand).
 */
export function stateBy(of: SceneInterface, part: ScenePart, values: InputValues, last?: string): string | null {
  const size = (s: SceneState) => Object.keys(s.values).length;
  const fits = part.states.filter((s) => isIn(of, s, values));
  const most = Math.max(...fits.map(size));
  const best = fits.filter((s) => size(s) === most);
  return (best.find((s) => s.name === last) ?? best.find((s) => s.name === part.start) ?? best[0])?.name ?? null;
}

/** The state each part is in by a set of input values (`stateBy`). */
export const statesBy = (of: SceneInterface, values: InputValues): Record<string, string | null> => Object.fromEntries((of.parts ?? []).map((p) => [p.key, stateBy(of, p, values)]));

/**
 * What an input may drive: a node's place, whether it is hidden, an app's own number on it, and the settings of its
 * object, modifiers, material and maps. Never the records' wiring, nor another part of the document.
 */
export const isDrivable = (path: Path): boolean =>
  /^node:[^/]+\/(hidden|transform\/(position|rotation|scale)|extensions(\/[^/]+)+)$/.test(path) ||
  /^object:[^/]+\/base\/(seed|(params|values)\/[^/]+|graph\/settings\/[^/]+\/(value|color))$/.test(path) ||
  /^modifier:[^/]+\/(enabled|params\/[^/]+)$/.test(path) ||
  /^(material|map):[^/]+\/params\/[^/]+$/.test(path);

/** Whether a path takes a value at all: a place its numbers, a switch true or false, a setting anything plain. */
function takes(path: Path, v: unknown): boolean {
  if (path.includes("/transform/")) return isKeyableValue(path, v);
  if (/^node:[^/]+\/hidden$|^modifier:[^/]+\/enabled$/.test(path)) return typeof v === "boolean";
  return typeof v === "number" ? Number.isFinite(v) : v !== null && v !== undefined;
}
const said = (v: unknown) => (typeof v === "string" ? v : "something that isn't a name");
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, most: number) => v === undefined || (typeof v === "string" && v.length <= most);
/** A key or a state's name: it names a property of an object, so never one the prototype has. */
const isName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z][\w -]{0,63}$/.test(v) && !(v in Object.prototype);

/** The first thing wrong with a published interface, or null. A path or clip that has gone since is no such thing: `interfaceNotes`. */
export function interfaceProblem(value: unknown): string | null {
  if (!isRecord(value) || !Array.isArray(value.inputs) || (value.parts !== undefined && !Array.isArray(value.parts))) return "the scene's interface is malformed";
  if (value.inputs.length > 200 || (value.parts?.length as number) > 100) return "the scene's interface publishes too much (200 inputs and 100 parts at most)";
  const inputs = new Map<string, SceneInput>();
  const writes = new Map<string, string>();
  for (const raw of value.inputs as unknown[]) {
    if (!isRecord(raw) || !isName(raw.key)) return "an input of the scene's interface has no key, or one that isn't a name";
    const i = raw as unknown as SceneInput;
    const its = `the input ${i.key}`;
    if (inputs.has(i.key)) return `${its} is there twice`;
    if (!["number", "boolean", "choice", "color", "trigger"].includes(i.type)) return `${its} is of no known type`;
    if (!text(i.label, 200) || !text(i.doc, 1000)) return `${its}'s label or sentence is malformed`;
    if ([i.min, i.max, i.step].some((n) => n !== undefined && !Number.isFinite(n)) || (i.min !== undefined && i.max !== undefined && !(i.max > i.min))) return `${its}'s range is malformed`;
    if (i.options !== undefined && (!Array.isArray(i.options) || i.options.length > 200 || !i.options.every((o) => typeof o === "string" && text(o, 200)))) return `${its}'s options are malformed`;
    if (i.type === "choice" && !i.options?.length) return `${its} is a choice with nothing to choose`;
    if (i.type === "trigger" ? i.default !== undefined || i.drives !== undefined : inputValue(i, i.default) !== i.default || i.default === undefined) return i.type === "trigger" ? `${its} is a trigger: it holds no value and drives nothing` : `${its}'s default isn't ${wants(i)}`;
    if (i.click !== undefined) {
      if (!Array.isArray(i.click) || i.click.length > 200 || !i.click.every((id) => typeof id === "string" && id && text(id, 200)) || new Set(i.click).size !== i.click.length) return `${its}'s clicks are malformed: they are a list of objects, each once`;
      if (!takesClick(i)) return `${its} is a ${i.type}, which a click can't set: only a trigger or a boolean takes one`;
    }
    if (i.drives !== undefined && (!Array.isArray(i.drives) || i.drives.length > 200)) return `${its}'s drives are malformed`;
    for (const d of (i.drives ?? []) as unknown[]) {
      if (!isRecord(d)) return `${its} has a malformed drive`;
      const target = "clip" in d ? `clip ${said(d.clip)}` : said(d.path);
      if (writes.has(target)) return `${writes.get(target)} and ${its} both drive ${target}: one of them would undo the other`;
      writes.set(target, its);
      if ("clip" in d) {
        if (typeof d.clip !== "string" || "path" in d) return `${its} has a malformed drive`;
        if (i.type !== "number") return `${its} drives a clip, which only a number can move along`;
        if (i.min === undefined || i.max === undefined) return `${its} drives a clip and has no range: its two ends are the clip's`;
        continue;
      }
      if (typeof d.path !== "string" || !isDrivable(d.path)) return `${its} drives ${said(d.path)}, which isn't a setting an input can drive`;
      if (d.hold !== undefined && typeof d.hold !== "boolean") return `${its} has a malformed drive`;
      const path = d.path;
      if (d.stops === undefined) {
        if (path.includes("/transform/") || !takes(path, i.default)) return `${its} drives ${path}, which doesn't take its value: say what it is at some of them (stops)`;
        continue;
      }
      if (!Array.isArray(d.stops) || !d.stops.length || d.stops.length > 200 || !d.stops.every((s) => isRecord(s) && s.value !== undefined && inputValue({ ...i, min: undefined, max: undefined }, s.at) !== undefined)) return `${its} has malformed stops for ${d.path}`;
      const wrong = (d.stops as DriveStop[]).find((s) => !takes(path, s.value));
      if (wrong) return `${its} has a stop for ${path} that it doesn't take`;
      const ats = (d.stops as DriveStop[]).map((s) => s.at);
      if (i.type === "number" ? ats.some((at, k) => k > 0 && !(at > ats[k - 1]!)) : new Set(ats).size !== ats.length) return `${its}'s stops for ${d.path} are out of order, or two are at one value`;
    }
    inputs.set(i.key, i);
  }
  const parts = new Set<string>();
  const owned = new Map<string, string>();
  for (const raw of (value.parts ?? []) as unknown[]) {
    if (!isRecord(raw) || !isName(raw.key) || !Array.isArray(raw.states) || (raw.moves !== undefined && !Array.isArray(raw.moves))) return "a part of the scene's interface is malformed";
    const p = raw as unknown as ScenePart;
    const its = `the part ${p.key}`;
    if (parts.has(p.key)) return `${its} is there twice`;
    parts.add(p.key);
    if (!text(p.label, 200) || !text(p.doc, 1000) || p.states.length > 100 || (p.moves?.length ?? 0) > 500) return `${its} is malformed`;
    const names = new Set<string>();
    for (const s of p.states as unknown[]) {
      if (!isRecord(s) || !isName(s.name) || !isRecord(s.values) || !text(s.doc, 1000)) return `${its} has a malformed state`;
      if (names.has(s.name)) return `${its} has two states called ${s.name}`;
      names.add(s.name);
      for (const [key, v] of Object.entries(s.values)) {
        const input = inputs.get(key);
        if (!input || inputValue(input, v) !== v) return `${its}'s state ${s.name} sets ${key} to what it doesn't take`;
        if ((owned.get(key) ?? p.key) !== p.key) return `the parts ${owned.get(key)} and ${p.key} both set ${key}: each input is one part's`;
        owned.set(key, p.key);
      }
    }
    if (!names.has(p.start)) return `${its} starts in ${said(p.start)}, which isn't one of its states`;
    for (const m of (p.moves ?? []) as unknown[]) {
      if (!isRecord(m) || !names.has(m.to as string) || (m.from !== undefined && !names.has(m.from as string))) return `${its} has a move between states it doesn't have`;
      if (m.on === undefined ? m.from === undefined : inputs.get(m.on as string)?.type !== "trigger") return `${its} has a move to ${said(m.to)} that nothing asks for: \`on\` names a trigger, or without one \`from\` says where it goes on from`;
      if (m.seconds !== undefined && !(Number.isFinite(m.seconds) && (m.seconds as number) >= 0 && (m.seconds as number) <= 3600)) return `${its} has a move of no length of time`;
      if (m.ease !== undefined && !EASES.includes(m.ease as Ease)) return `${its} has a move with no such easing (${said(m.ease)})`;
    }
  }
  return null;
}

/** What an interface names that the scene no longer has (a deleted modifier, a clip renamed): the rest of it still works. */
export function interfaceNotes(doc: SceneDocument): string[] {
  const out: string[] = [];
  const has = (path: Path) => {
    const [head = "", ...keys] = path.split("/");
    // A setting left out is at its default, so the record is what has to be there; a node shown says nothing of `hidden`.
    return peek(doc, head) !== undefined && (keys[0] !== "transform" || peek(doc, path) !== undefined);
  };
  for (const i of interfaceOf(doc).inputs) {
    for (const id of i.click ?? []) if (!doc.nodes[id]) out.push(`a click on ${id} sets off ${i.key}, and that object isn't there`);
    for (const d of i.drives ?? []) {
      if ("clip" in d) {
        if (!clipTracks(doc, d.clip)) out.push(`the input ${i.key} drives the clip ${d.clip}, which isn't there`);
      } else if (!has(d.path)) out.push(`the input ${i.key} sets ${d.path}, which isn't there`);
      else if (d.stops && (i.type === "boolean" || i.type === "choice")) {
        const missing = (i.type === "boolean" ? [true, false] : (i.options ?? [])).filter((at) => !d.stops!.some((s) => s.at === at));
        if (missing.length) out.push(`the input ${i.key} doesn't say what ${d.path} is at ${missing.join(", ")}: it is the scene's own there`);
      }
    }
  }
  // A clip's tracks are the scene's, so what two inputs both write shows only here.
  const writes = new Map<Path, string>();
  for (const i of doc.asset?.interface?.inputs ?? [])
    for (const path of new Set(pathsOf(doc, i))) {
      const other = writes.get(path);
      if (other) out.push(`the inputs ${other} and ${i.key} both write ${path}: whichever changed last shows`);
      else writes.set(path, i.key);
    }
  return out;
}

/** The nodes an input moves, hides or shows. */
export const nodesDriven = (paths: readonly Path[]): Id[] => [...new Set(paths.flatMap((p) => /^node:([^/]+)\/(?:transform|hidden)/.exec(p)?.[1] ?? []))];
