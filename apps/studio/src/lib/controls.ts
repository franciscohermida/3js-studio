// What a scene publishes (its `asset.interface`: inputs, parts with states, events), from the studio's side. A placed
// scene is driven here as a game drives it: its inputs are set, its events sent; the placement keeps only its inputs'
// values, and its states are read back from them, so nothing new is stored. The open scene publishes its own: an input
// made from a setting, the scene's present values saved as a state. The panels and an agent's tools use the same calls.
//
// An event here goes straight to where it ends: the way there, eased, is a game's (packages/runtime).
import { needsCook } from "@3js-studio/cook";
import { specOf } from "@3js-studio/materials";
import { type AssetSettings, assetWith, clicksOf, clipTracks, type Id, initialValues, inputKey, type InputValue, type InputValues, inputOf, inputValue, interfaceNotes, interfaceOf, interfaceProblem, isDrivable, keyFrom, moveBetween, moveFor, type Path, pathsOf, peek, placedIn, type SceneDocument, type SceneInput, type SceneInterface, type SceneMove, type ScenePart, publishJoint, standingAt, stateIn, statesBy, type Value, wants, withClicks, writerOf } from "@3js-studio/scene";
import { modifierParameters } from "@open-formats/three-modifiers";
import { shallowRef } from "vue";

import { currentTime, goToTime } from "./animation.ts";
import { placedScenes } from "./generatorTypes.ts";
import { changeInside, insideOf, isInside } from "./inside.ts";
import { baseOf } from "./stacks.ts";
import { model } from "./studio.ts";

/** The open scene's inputs as they were last tried here: the scene stands posed by them (one that turns a joint is read from the joint instead). Not saved: a game starts from the defaults. */
const tried = shallowRef<{ doc: SceneDocument | null; values: InputValues }>({ doc: null, values: {} });

/** What was tried before, newest last: an undo stands the scene in one of these again. */
let trials: InputValues[] = [];

/** Where the inputs were tried before a drag that sets them many times: called at its end, they are as if it had set them once, or not at all. */
export function triedKept(): (keep: boolean) => void {
  const was = [tried.value, trials, controlsOf(null)!.values] as const;
  return (keep) => {
    if (keep) trials = [...(was[0].doc === model.doc ? was[1].slice(-200) : []), was[2], tried.value.values];
    else [tried.value, trials] = [was[0], was[1]];
  };
}

/** An input's own paths and the values it gives them; its clips are the time slider's (`withClips` asks for those too). */
function writesOf(doc: SceneDocument, input: SceneInput, value: InputValue, withClips = false): [Path, Value][] {
  const out: [Path, Value][] = [];
  writerOf(doc, withClips ? input : { ...input, drives: input.drives?.filter((d) => "path" in d) })(value, (path, v) => void out.push([path, v]));
  return out;
}
const holds = (doc: SceneDocument, path: Path, v: Value) => JSON.stringify(peek(doc, path)) === JSON.stringify(v);

model.onChange((changes, cause) => {
  if (tried.value.doc !== model.doc || (cause !== "undo" && cause !== "redo")) return;
  const inputs = interfaceOf(model.doc).inputs.filter((i) => i.type !== "trigger");
  const values = { ...initialValues(interfaceOf(model.doc)), ...tried.value.values };
  // Only the inputs whose paths went back; a thing moved by hand since is its author's, with the input where it was.
  for (const i of inputs.filter((x) => x.drives?.some((d) => "path" in d && changes.some((c) => c.path === d.path || c.path.startsWith(`${d.path}/`) || d.path.startsWith(`${c.path}/`))))) {
    const was = [...trials, initialValues(interfaceOf(model.doc))].reverse().find((t) => t[i.key] !== undefined && writesOf(model.doc, i, t[i.key]!).every(([path, v]) => near(peek(model.doc, path), v)));
    if (was) values[i.key] = was[i.key]!;
  }
  tried.value = { doc: model.doc, values };
});

const near = (a: unknown, b: unknown): boolean => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)) : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, k) => near(v, b[k])) : a === b);
/**
 * The open scene's inputs as the scene stands: for each, the value whose writes are what the document holds, looked for
 * among those it was tried at, starts at, and is given by a state, a stop or the time slider. One that fits none (moved by
 * hand since) is at its first value, which the scene isn't posed by.
 */
export function standingValues(): InputValues {
  const { doc } = model;
  const of = interfaceOf(doc);
  const first = initialValues(of);
  const now = controlsOf(null)!.values;
  const out: InputValues = {};
  for (const i of of.inputs) {
    if (i.type === "trigger") continue;
    const stops = (i.drives ?? []).flatMap((d) => ("path" in d ? (d.stops ?? []).map((s) => s.at) : []));
    const clips = (i.drives ?? []).flatMap((d) => ("clip" in d ? (clipTracks(doc, d.clip) ?? []) : []));
    const [min, max] = [i.min ?? 0, i.max ?? 1];
    const times = clips.map((c) => min + ((currentTime.value - c.start) / (c.end - c.start || 1)) * (max - min));
    const may = [now[i.key], first[i.key], ...times, ...(of.parts ?? []).flatMap((p) => p.states.map((s) => s.values[i.key])), ...stops, min, max].map((v) => inputValue(i, v)).filter((v) => v !== undefined);
    const paths = pathsOf(doc, i).length;
    out[i.key] = (paths ? may.find((v) => writesOf(doc, i, v, true).every(([path, w]) => near(peek(doc, path) ?? (path.endsWith("/hidden") ? false : undefined), w))) : now[i.key]) ?? first[i.key]!;
  }
  return out;
}

/** The scene an id places, a node's or one inside another; null for neither. */
const placedBase = (node: string) => {
  const at = isInside(node) ? insideOf(node) : null;
  const inner = at && placedIn(at.doc, at.node);
  if (inner) return { object: null, file: inner.file, values: { ...at.stands.values, ...at.change?.values } };
  const object = model.doc.nodes[node]?.object;
  const record = object ? model.doc.objects[object] : undefined;
  return record?.base.kind === "scene" ? { object: record.id, file: record.base.file, values: record.base.values } : null;
};

export interface Controls {
  doc: SceneDocument;
  of: SceneInterface;
  /** Every input's value now. */
  values: InputValues;
  /** Each part's state by those values; null for one between its states. */
  states: Record<string, string | null>;
}

/** What a placed scene publishes and where it stands, or, with no node, the open scene; null for a scene that isn't here (yet), or a node that places none. */
export function controlsOf(node: string | null): Controls | null {
  const base = node ? placedBase(node) : null;
  const doc = node ? base && placedScenes.docOf(base.file) : model.doc;
  if (!doc) return null;
  const of = interfaceOf(doc);
  const values = initialValues(of);
  const given: Record<string, unknown> = node ? (base?.values ?? {}) : tried.value.doc === doc ? tried.value.values : {};
  for (const i of of.inputs) {
    const v = inputValue(i, given[i.key]);
    if (v !== undefined) values[i.key] = v;
    const stands = node ? null : standingAt(doc, i);
    if (stands !== null && !near(values[i.key], stands)) values[i.key] = inputValue(i, stands)!;
  }
  return { doc, of, values, states: statesBy(of, values) };
}

/** Sets inputs of a placed scene, or of the open one (which poses it): one undo step, but for a clip, which only moves the time slider. The step takes in the one before it when that set the same inputs (a slider dragged), unless `apart`. Throws for one it doesn't publish or a value it doesn't take. */
export function setInputs(node: string | null, set: Record<string, unknown>, label?: string, { apart = false } = {}): void {
  const controls = controlsOf(node);
  if (!controls) throw new Error("That object places no scene the studio can read.");
  const values: InputValues = {};
  for (const [key, raw] of Object.entries(set)) {
    const input = inputOf(controls.of, key);
    if (!input || input.type === "trigger") throw new Error(`The scene has no input ${key}: it has ${controls.of.inputs.flatMap((i) => (i.type === "trigger" ? [] : [i.key])).join(", ") || "none"}.`);
    const value = inputValue(input, raw);
    if (value === undefined) throw new Error(`${key} takes ${wants(input)}, not ${JSON.stringify(raw)}.`);
    values[key] = value;
  }
  const keys = Object.keys(values).join(" ");
  if (node) {
    const base = placedBase(node)!;
    // One inside another: kept on the placement it is reached through, as what the panel sets of it is.
    if (!base.object) return changeInside(node, { values }, { label: label ?? `Set ${keys}`, ...(!apart && { merge: `inside:${node}/${keys}` }) });
    model.set(`object:${base.object}/base/values`, { ...(base.values ?? {}), ...values }, { label: label ?? `Set ${keys}`, ...(!apart && { merge: `object:${base.object}/${keys}` }) });
    return;
  }
  // Before the scene is written: whoever hears of the change reads where the inputs are now.
  if (tried.value.doc !== model.doc) trials = [];
  tried.value = { doc: model.doc, values: { ...controls.values, ...values } };
  trials = [...trials.slice(-200), controls.values, tried.value.values];
  model.transact(
    label ?? `Pose by ${keys}`,
    () => {
      for (const [key, value] of Object.entries(values))
        for (const [path, v] of writesOf(model.doc, inputOf(controls.of, key)!, value)) {
          if (holds(model.doc, path, v)) continue;
          try {
            model.set(path, v);
          } catch {
            // What the scene no longer has is said by interfaceNotes: the rest of the pose still stands.
          }
        }
    },
    apart ? {} : { merge: `pose:${keys}` },
  );
  // A clip is keys: the scene stands in it by the time slider.
  for (const [key, value] of Object.entries(values)) {
    const input = inputOf(controls.of, key)!;
    for (const d of input.drives ?? []) {
      const clip = "clip" in d ? clipTracks(model.doc, d.clip) : null;
      if (clip) goToTime(clip.start + ((Number(value) - (input.min ?? 0)) / ((input.max ?? 1) - (input.min ?? 0))) * (clip.end - clip.start));
    }
  }
}

/** The states an event takes a part through from where it is, those it goes on to by itself included; none where it means nothing. */
function way(part: ScenePart, from: string | null, event: string): string[] {
  const out: string[] = [];
  for (let move: SceneMove | null = from ? moveFor(part, from, event) : moveBetween(part, event); move && out.length <= part.states.length; move = moveFor(part, move.to)) out.push(move.to);
  return out;
}

/** Whether an event would move anything now. */
export const canSend = (controls: Controls, event: string): boolean => (controls.of.parts ?? []).some((p) => way(p, controls.states[p.key] ?? null, event).length > 0);

/** Sends an event to a placed scene, or to the open one: it stands at once where the event ends. Returns the parts it moved. */
export function sendEvent(node: string | null, event: string): Record<string, string> {
  const controls = controlsOf(node);
  if (!controls) throw new Error("That object places no scene the studio can read.");
  const triggers = controls.of.inputs.filter((i) => i.type === "trigger");
  if (!triggers.some((i) => i.key === event)) throw new Error(`The scene takes no event ${event}: it takes ${triggers.map((i) => i.key).join(", ") || "none"}.`);
  const values: InputValues = {};
  const moved: Record<string, string> = {};
  for (const part of controls.of.parts ?? [])
    for (const state of way(part, controls.states[part.key] ?? null, event)) {
      Object.assign(values, stateIn(part, state)!.values);
      moved[part.key] = state;
    }
  if (Object.keys(values).length) setInputs(node, values, triggers.find((i) => i.key === event)!.label ?? event, { apart: true });
  return moved;
}

/** Puts a part in one of its states. */
export function setState(node: string | null, part: ScenePart, state: string): void {
  // A press, not a drag: each is a step of its own to undo.
  setInputs(node, stateIn(part, state)!.values, `${part.label ?? part.key}: ${state}`, { apart: true });
}

/** What a scene publishes as an agent reads it: every input, state and event with its sentence, where each stands now, and what is wrong with it. */
export function describeControls(node: Id | null) {
  const c = controlsOf(node);
  if (!c) return null;
  // As `publish_controls` takes them back: by id where another object has the name too, and without those that are gone, which the notes tell of.
  const names = new Map<string, number>();
  for (const { name } of Object.values(c.doc.nodes)) names.set(name, (names.get(name) ?? 0) + 1);
  const click = (i: SceneInput) => i.click?.length && { click: i.click.flatMap((id) => ((n) => (n ? [names.get(n.name) === 1 && !c.doc.nodes[n.name] ? n.name : id] : []))(c.doc.nodes[id])) };
  return {
    inputs: c.of.inputs
      .filter((i) => i.type !== "trigger")
      .map(({ key, label, doc, type, min, max, options, default: start, drives, ...i }) => ({ key, label, does: doc, type, min, max, options, default: start, now: c.values[key], drives: drives?.map((d) => ("clip" in d ? `clip ${d.clip}` : d.path)), ...click(i as SceneInput), ...(pathsOf(c.doc, inputOf(c.of, key)!).some((p) => needsCook(c.doc, p, placedScenes.docOf)) && { needsCook: true }) })),
    events: c.of.inputs.filter((i) => i.type === "trigger").map((i) => ({ key: i.key, label: i.label, does: i.doc, movesNow: canSend(c, i.key), ...click(i) })),
    parts: (c.of.parts ?? []).map((p) => ({ key: p.key, label: p.label, does: p.doc, now: c.states[p.key] ?? "between its states", states: p.states, moves: p.moves ?? [] })),
    ...(interfaceNotes(c.doc).length && { notes: interfaceNotes(c.doc) }),
  };
}

// ── Publishing the open scene's own ──────────────────────────────────────────────────────────────────────────────────

/** Publishes the open scene's interface in place of the one it has (none, when it is empty): one undo step. Throws for one that can't be, saying why. */
export function publish(of: SceneInterface, label = "Publish Controls"): void {
  const problem = interfaceProblem(of);
  if (problem) throw new Error(`${problem[0]!.toUpperCase()}${problem.slice(1)}.`);
  const { interface: _, ...rest } = model.doc.asset ?? ({ exposed: [] } as AssetSettings);
  const taken = of.inputs.find((i) => rest.exposed.some((e) => e.key === i.key));
  if (taken) throw new Error(`The scene already exposes a setting as ${taken.key}: an input needs a name of its own.`);
  const any = of.inputs.length || of.parts?.length;
  model.set("scene/asset", assetWith(any ? { ...rest, interface: of } : rest) as never, { label });
}

/** The interface the open scene writes itself, for a panel to change a copy of. */
export const ownInterface = (): SceneInterface => structuredClone(model.doc.asset?.interface ?? { inputs: [] });

/** A setting an input can be made from. */
export interface Publishable {
  /** The path it writes, or `clip:<name>`. */
  id: string;
  label: string;
  group: string;
  type: SceneInput["type"];
  value: InputValue;
  min?: number;
  max?: number;
  options?: string[];
  /** 1 for a whole number. */
  step?: number;
  /** Set by poses of the input rather than its value: a place, a turn. */
  posed?: boolean;
}

/** The settings of an object an input can drive, with the scene's clips: its place, its base's and modifiers' settings, its material's. */
export function publishable(node: Id | null): Publishable[] {
  const out: Publishable[] = [];
  const doc = model.doc;
  const n = node ? doc.nodes[node] : undefined;
  const add = (group: string, path: Path, spec: { label: string; kind: string; min?: number; max?: number; choices?: readonly string[]; default?: unknown }) => {
    const value = peek(doc, path) ?? spec.default;
    const type = { number: "number", integer: "number", boolean: "boolean", choice: "choice", color: "color" }[spec.kind] as SceneInput["type"] | undefined;
    if (!type || !isDrivable(path) || value === undefined || value === null) return;
    out.push({ id: path, label: spec.label, group, type, value: value as InputValue, ...(spec.min !== undefined && { min: spec.min }), ...(spec.max !== undefined && { max: spec.max }), ...(spec.choices && { options: [...spec.choices] }), ...(spec.kind === "integer" && { step: 1 }) });
  };
  if (n) {
    out.push({ id: `node:${n.id}/hidden`, label: "Shown", group: n.name, type: "boolean", value: !n.hidden });
    for (const [key, label] of [["position", "Position"], ["rotation", "Rotation"], ["scale", "Scale"]] as const) out.push({ id: `node:${n.id}/transform/${key}`, label, group: n.name, type: "number", value: 0, min: 0, max: 1, posed: true });
    const object = n.object ? doc.objects[n.object] : undefined;
    const base = object && baseOf(n.id);
    if (object && base && object.base.kind !== "scene") for (const p of base.spec.parameters) add(base.spec.label, `object:${object.id}/base/${p.name === "seed" && object.base.kind === "generator" ? "seed" : `params/${p.name}`}`, p);
    for (const m of object?.modifiers ?? []) {
      const record = doc.modifiers[m];
      const spec = record && (modifierParameters as Record<string, { label: string; parameters: readonly { name: string; label: string; kind: string }[] } | undefined>)[record.type];
      if (spec) for (const p of spec.parameters) add(record.name || spec.label, `modifier:${m}/params/${p.name}`, p);
    }
    const material = n.material ? doc.materials?.[n.material] : undefined;
    for (const s of (material && specOf(material.type)?.settings) || []) add(`${material!.name} (material)`, `material:${material!.id}/params/${s.name}`, s);
  }
  for (const clip of doc.animation?.clips ?? []) out.push({ id: `clip:${clip.name}`, label: clip.name, group: "Clips", type: "number", value: 0, min: 0, max: 1 });
  return out;
}

/** Publishes a setting as an input of its own, or, with `into`, as one more thing an input drives, holding its present value where that input stands. */
export function publishSetting(from: Publishable, into?: string): void {
  const of = ownInterface();
  const clip = from.id.startsWith("clip:") ? from.id.slice(5) : null;
  const shown = /^node:[^/]+\/hidden$/.test(from.id);
  const now = peek(model.doc, from.id) as Value;
  const known = into === undefined ? undefined : inputOf(of, into);
  if (known) {
    const at = controlsOf(null)!.values[known.key]!;
    known.drives = [...(known.drives ?? []), clip ? { clip } : { path: from.id, stops: [{ at, value: shown ? !from.value : (now ?? (from.value as Value)) }] }];
  } else {
    const label = from.posed || shown || clip ? (clip ? `${from.label[0]!.toUpperCase()}${from.label.slice(1)}` : `${from.group} ${from.label.toLowerCase()}`) : from.label;
    const number = typeof from.value === "number" ? from.value : 0;
    of.inputs.push({
      key: inputKey(model.doc, label),
      label,
      type: from.type,
      default: from.value,
      ...(from.type === "number" && { min: Math.min(from.min ?? 0, number), max: Math.max(from.max ?? Math.max(1, number * 2), number) }),
      ...(from.step && { step: from.step }),
      ...(from.options && { options: from.options }),
      drives: [clip ? { clip } : shown ? { path: from.id, stops: [{ at: true, value: false }, { at: false, value: true }] } : from.posed ? { path: from.id, stops: [{ at: 0, value: now }] } : { path: from.id }],
    });
  }
  publish(of, "Publish Setting");
}

/** Publishes a part's joint: a number in degrees with its limits for a range, standing where the part does. Returns its key. */
export function publishJointOf(node: Id, name: { key?: string; label?: string } = {}): string {
  const { key, interface: of } = publishJoint(model.doc, node, name);
  publish(of, "Publish Joint");
  return key;
}

/** What a path the document leaves out stands at: a node is shown, a setting is at its default. */
function unsaid(path: Path): Value | undefined {
  if (path.endsWith("/hidden")) return peek(model.doc, path.slice(0, -7)) === undefined ? undefined : false;
  for (const node of Object.keys(model.doc.nodes)) {
    const setting = publishable(node).find((s) => s.id === path);
    if (setting) return setting.value;
  }
  return undefined;
}

/** Keeps what a path is in the scene now as its value where the input stands (Reaction Manager's Create State): move the lid, then this. */
export function keepStop(key: string, path: Path): void {
  const of = ownInterface();
  const drive = inputOf(of, key)?.drives?.find((d) => "path" in d && d.path === path);
  if (!drive || !("path" in drive)) return;
  const at = controlsOf(null)!.values[key]!;
  const value = (peek(model.doc, path) as Value | undefined) ?? unsaid(path);
  if (value === undefined) throw new Error(`The scene no longer has ${path}.`);
  const stops = [...(drive.stops ?? []).filter((s) => s.at !== at), { at, value }];
  drive.stops = typeof at === "number" ? stops.sort((a, b) => (a.at as number) - (b.at as number)) : stops;
  publish(of, "Keep Value at Input");
}

/** Changes an input's own record (its label, sentence, range); a new key is followed by its states and moves. */
export function changeInput(key: string, change: Partial<SceneInput>): void {
  const of = ownInterface();
  const input = inputOf(of, key);
  if (!input) return;
  Object.assign(input, change);
  // Its values stay within its range.
  if (input.type === "number") {
    input.default = inputValue(input, input.default);
    for (const p of of.parts ?? []) for (const s of p.states) if (s.values[key] !== undefined) s.values[key] = inputValue(input, s.values[key])!;
  }
  if (change.key && change.key !== key)
    for (const p of of.parts ?? []) {
      for (const s of p.states) s.values = Object.fromEntries(Object.entries(s.values).map(([k, v]) => [k === key ? change.key! : k, v]));
      for (const m of p.moves ?? []) if (m.on === key) m.on = change.key;
    }
  publish(of, `Change ${key}`);
}

/** Has a click on an object set off an event or a switch, or no longer. */
export function setClick(key: string, node: Id, on: boolean): void {
  const of = ownInterface();
  const keys = clicksOf(of, node).filter((k) => k !== key);
  publish(withClicks(of, node, on ? [...keys, key] : keys), on ? "Click" : "Remove Click");
}

/** Stops publishing an input or an event: the states and moves that name it lose it, and a part left with nothing to set goes. */
export function dropInput(key: string): void {
  const of = ownInterface();
  of.inputs = of.inputs.filter((i) => i.key !== key);
  for (const p of of.parts ?? []) {
    for (const s of p.states) delete s.values[key];
    p.moves = p.moves?.filter((m) => m.on !== key);
  }
  of.parts = of.parts?.filter((p) => p.states.some((s) => Object.keys(s.values).length));
  publish(of, `Stop Publishing ${key}`);
}

export function addEvent(label: string): void {
  const of = ownInterface();
  of.inputs.push({ key: inputKey(model.doc, label), label, type: "trigger" });
  publish(of, "Publish Event");
}

/**
 * Saves the inputs' present values as a state of a part: of `inputs`, for a part it makes, or of those the part already
 * sets. A state of that name takes the new values.
 */
export function saveState(part: string, name: string, inputs: readonly string[]): void {
  const of = ownInterface();
  const { values } = controlsOf(null)!;
  const label = part.trim();
  let to = of.parts?.find((p) => p.key === part || p.label === label);
  if (!to) (of.parts ??= []).push((to = { key: keyFrom(label, (k) => !!of.parts?.some((p) => p.key === k)), label, start: name, states: [], moves: [] }));
  const keys = [...new Set([...to.states.flatMap((s) => Object.keys(s.values)), ...inputs])];
  if (!keys.length) throw new Error("Tick the inputs the state sets first.");
  const state = { name, values: Object.fromEntries(keys.map((k) => [k, values[k]!])) };
  const at = to.states.findIndex((s) => s.name === name);
  if (at < 0) to.states.push(state);
  else to.states[at] = { ...to.states[at]!, ...state };
  publish(of, `Save State ${name}`);
}

/** The state a part starts in, for a game and a new placement. */
export function startIn(part: string, name: string): void {
  const of = ownInterface();
  const p = of.parts?.find((x) => x.key === part);
  if (p) p.start = name;
  publish(of, `Start in ${name}`);
}

export function dropState(part: string, name: string): void {
  const of = ownInterface();
  const p = of.parts?.find((x) => x.key === part);
  if (!p) return;
  p.states = p.states.filter((s) => s.name !== name);
  p.moves = p.moves?.filter((m) => m.from !== name && m.to !== name);
  if (p.start === name && p.states[0]) p.start = p.states[0].name;
  if (!p.states.length) of.parts = of.parts!.filter((x) => x !== p);
  publish(of, `Delete State ${name}`);
}

export function addMove(part: string, move: SceneMove): void {
  const of = ownInterface();
  const p = of.parts?.find((x) => x.key === part);
  if (!p) return;
  p.moves = [...(p.moves ?? []).filter((m) => !(m.on === move.on && m.from === move.from)), move];
  publish(of, "Add Move");
}

export function dropMove(part: string, at: number): void {
  const of = ownInterface();
  const p = of.parts?.find((x) => x.key === part);
  p?.moves?.splice(at, 1);
  publish(of, "Delete Move");
}
