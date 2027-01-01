// Playing a scene's controls: what it publishes, moving as it will in a game that loads it, over the open scene or a scene placed in it.
// The states, events and easing are the runtime's own `Controls`, so nothing here knows how a lid opens; what they set is
// drawn by a pose (playPose.ts, playPlaced.ts) that is on the scene only while it is drawn. The document isn't written, so
// there is nothing to undo, save or send, and closing puts everything back by doing nothing. Keep This Pose is the one edit.
import { AssetCopy, Clips, Controls, type Grab } from "@3js-studio/runtime";
import { type Change, clickOn, clipTracks, type Id, type InputValue, type InputValues, inputOf, inputValue, interfaceOf, moveBetween, moveFor, type Path, pathsOf, type SceneDocument, type SceneInput, type SceneInterface, stateIn, type Value, wants, writerOf } from "@3js-studio/scene";
import type * as THREE from "three";
import { computed, ref, shallowRef, watch } from "vue";

import { controlsOf, setInputs, standingValues } from "./controls.ts";
import { placedScenes, placedVersion } from "./generatorTypes.ts";
import { playedOver } from "./ikHandles.ts";
import { Carried, carriedPaths } from "./playFollow.ts";
import { PlacedPose, unplayablePlacement } from "./playPlaced.ts";
import { ScenePose, unplayable, viewsUp } from "./playPose.ts";
import { sceneArriving } from "./settled.ts";
import { actions, docVersion, drawnListeners, model, onClear, posing, sceneView, selected, viewports } from "./studio.ts";

/** What plays: a game's copy of a scene has the same members, and is one for a placed scene. */
interface Driver {
  inputs: Record<string, any>;
  state: Record<string, string>;
  can(event: string): boolean;
  send(event: string): boolean;
  at(part: string): string | null;
  moving(part?: string): boolean;
  play(clip: string): void;
  stop(clip?: string): void;
  playing(clip?: string): boolean;
  update(dt: number): void;
}
/** What a click there does. */
export interface PlayClick {
  /** The event or the switch. */
  key: string;
  label: string;
  /** The object that takes the click, by its name. */
  on: string;
  /** Does it; whether it moved anything. */
  run(): boolean;
}
interface Pose {
  begin(): void;
  end(): void;
  cook(now: boolean): void;
  readonly waits: boolean;
}
interface Play {
  node: Id | null;
  doc: SceneDocument;
  of: SceneInterface;
  driver: Driver;
  pose: Pose;
  /** The inputs' values it started from: the scene as it is. */
  rest: InputValues;
  /** What shows nothing here, by the input that sets it. */
  silent: ReadonlyMap<string, string>;
  /** Something its inputs don't say has moved since it was put back, and stays where it was left: by a clip of its own, or by a click in a scene inside it. */
  clipped: boolean;
  /** Whether anything of it takes a click. */
  clicks: boolean;
  /** What a click on a part sets off now: the open scene's by its node, a placed scene's by the object of its copy that was hit. */
  clickOf(node: Id, object: THREE.Object3D | null): PlayClick | null;
  /** Put back at `rest`, the drawing the scene's own. */
  putBack(): void;
  /** The document changed under it; false when it can't go on. */
  changed(changes: readonly Change[], cause: string): boolean;
  prepare(): Promise<void>;
  /** Brings along what stands on a point of what moved, and the cables that leave from one. */
  carry(moving: boolean): void;
  /** What is drawn by itself from then on, out of the views' batches. */
  apart(): Iterable<Id>;
  dispose(): void;
  /** What it draws is compiled: until then the views go on drawing the scene, and the clock waits. */
  ready: boolean;
}

/** What is played now; null with the panel closed. */
const play = shallowRef<Play | null>(null);
/** Counts what the panel shows changing. */
const turn = ref(0);
/** Opened by an agent: the window leaves the keyboard where the person has it. */
export const playQuiet = ref(false);
/** Asked for and on its way (a placed scene is cooked first), and what became of it when it can't be. */
const opening = shallowRef<{ node: Id | null } | null>(null);
export const playProblem = ref("");
export const playOpen = computed(() => !!play.value || !!opening.value || !!playProblem.value);
/** An agent left it at a moment on its way: the clock waits until someone plays on. */
const held = ref(false);

const clipsOf = (doc: SceneDocument) => {
  const driven = new Set(interfaceOf(doc).inputs.flatMap((i) => (i.drives ?? []).flatMap((d) => ("clip" in d ? [d.clip] : []))));
  return (doc.animation?.clips ?? []).filter((c) => !driven.has(c.name) && clipTracks(doc, c.name)?.tracks.length);
};
const publishes = (doc: SceneDocument | null | undefined) => !!doc && (interfaceOf(doc).inputs.length > 0 || !!interfaceOf(doc).parts?.length);

/** What there is to play: the placed scene selected, when it publishes any, else the open scene; undefined for nothing. */
export const playable = computed<{ node: Id | null; name: string } | undefined>(() => {
  void docVersion.value;
  void placedVersion.value;
  const id = selected.value.length === 1 ? selected.value[0]! : undefined;
  const node = id ? model.doc.nodes[id] : undefined;
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  if (node && base?.kind === "scene" && publishes(placedScenes.docOf(base.file))) return { node: node.id, name: node.name };
  return publishes(model.doc) ? { node: null, name: "" } : undefined;
});

// ── The open scene ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Values to have compiled for: each input alone at its ends, its stops and its options. */
function trialsOf(doc: SceneDocument, inputs: readonly SceneInput[]): Map<Path, Value>[] {
  return inputs
    .filter((i) => pathsOf(doc, i).some((p) => p.startsWith("material:")))
    .flatMap((i) => {
      const at = [i.min, i.max, i.default, ...(i.options ?? []), ...(i.type === "boolean" ? [true, false] : []), ...(i.drives ?? []).flatMap((d) => ("path" in d ? (d.stops ?? []).map((s) => s.at) : []))];
      return [...new Set(at.filter((v) => v !== undefined))].map((v) => {
        const out = new Map<Path, Value>();
        writerOf(doc, i)(v, (path, value) => void out.set(path, value));
        return out;
      });
    });
}

function playScene(): Play {
  const { doc } = model;
  const of = interfaceOf(doc);
  const inputs = of.inputs.filter((i) => i.type !== "trigger");
  const free = clipsOf(doc);
  const paths = [...new Set([...inputs.flatMap((i) => pathsOf(doc, i)), ...free.flatMap((c) => clipTracks(doc, c.name)!.tracks.map((t) => t.path))])];
  const pose = new ScenePose([...paths, ...carriedPaths(doc)], () => viewports.value?.requestRender());
  const carried = new Carried(pose, () => refresh());
  // What an input writes is read off the document, which an edit elsewhere changes.
  let writers = new Map<SceneInput, ReturnType<typeof writerOf>>();
  const apply = (input: SceneInput, value: InputValue) => {
    if (!writers.has(input)) writers.set(input, writerOf(model.doc, input));
    writers.get(input)!(value, (path, v) => pose.set(path, v));
  };
  const rest = standingValues();
  let controls = new Controls(of, apply, rest);
  let clips = new Clips(doc, (path, v) => pose.set(path, v));
  const driver: Driver = {
    get inputs() {
      return controls.inputs;
    },
    get state() {
      return controls.state;
    },
    can: (event) => controls.can(event),
    send: (event) => controls.send(event),
    at: (part) => controls.at(part),
    moving: (part) => controls.moving(part),
    play: (clip) => clips.play(clip),
    stop: (clip) => clips.stop(clip),
    playing: (clip) => clips.playing(clip),
    update(dt) {
      controls.update(dt);
      clips.update(dt);
    },
  };
  const silent = () => silentOf(doc, inputs, (path) => unplayable(doc, path) ?? (pose.coated(path) ? "what wears it is drawn see-through, culled or with its baked light, in a copy of the material" : null));
  const it: Play = {
    node: null,
    doc,
    of,
    driver,
    pose,
    rest,
    silent: silent(),
    clipped: false,
    clicks: of.inputs.some((i) => i.click?.length),
    clickOf(node) {
      const found = clickOn(of, model.doc.nodes, node, (event) => controls.can(event));
      const input = found?.input;
      if (!input) return null;
      const run = () => (input.type === "trigger" ? controls.send(input.key) : ((controls.inputs[input.key] = !controls.inputs[input.key]), true));
      return { key: input.key, label: input.label ?? input.key, on: model.doc.nodes[found.on]!.name, run };
    },
    putBack() {
      it.clipped = false;
      pose.clear();
      writers = new Map();
      it.rest = standingValues();
      controls = new Controls(of, apply, it.rest);
      clips = new Clips(model.doc, (path, v) => pose.set(path, v));
    },
    changed(changes, cause) {
      const touches = (path: Path) => changes.some((c) => c.path === path || c.path.startsWith(`${path}/`) || path.startsWith(`${c.path}/`));
      // Another interface, or clips and keys: made again from the start.
      if (touches("scene/asset") || (changes.some((c) => c.path.startsWith("scene/animation")) && doc.animation)) return false;
      pose.drawnAnew(changes, cause === "animate");
      writers = new Map();
      // The time slider writes what a clip of the scene moves: what is played shows over it, and what isn't goes with it.
      if (paths.some(touches) && (cause !== "animate" || !(driver.moving() || awayFrom(it)))) it.putBack();
      if (cause !== "animate") it.silent = silent();
      if (it.ready) sceneView.keepApart(pose.apart());
      return true;
    },
    prepare: () => pose.prepare(trialsOf(model.doc, inputs)),
    carry: (moving) => carried.update(moving),
    apart: () => pose.apart(),
    dispose: () => (carried.dispose(), pose.dispose()),
    ready: false,
  };
  return it;
}

function silentOf(doc: SceneDocument, inputs: readonly SceneInput[], why: (path: Path) => string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const i of inputs) {
    const reasons = pathsOf(doc, i).map(why);
    // One that shows in part is no silent one.
    const first = reasons.find((r) => r);
    if (first && reasons.every((r) => r)) out.set(i.key, first);
  }
  return out;
}

// ── A placed scene ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a copy, or one inside it, has anything to click. */
const takesClicks = (copy: AssetCopy): boolean => copy.asset.interface.inputs.some((i) => i.click?.length) || [...copy.placed.values()].some(takesClicks);

function playPlaced(node: Id): Play | null {
  const pose = PlacedPose.of(node);
  if (!pose) return null;
  const { copy, asset, doc } = pose;
  // The open scene's own, carried by what is played inside: drawn by a pose of the open scene.
  const around = carriedPaths(model.doc);
  const scene = around.length ? new ScenePose(around, () => viewports.value?.requestRender()) : null;
  const carried = scene && new Carried(scene, () => refresh());
  const object = model.doc.nodes[node]!.object!;
  const both: Pose = {
    begin: () => (scene?.begin(), pose.begin()),
    end: () => (pose.end(), scene?.end()),
    cook: (now) => (pose.cook(now), scene?.cook(now)),
    get waits() {
      return pose.waits || !!scene?.waits;
    },
  };
  const given = () => JSON.stringify(model.doc.objects[model.doc.nodes[node]?.object ?? ""]);
  let was = given();
  const values = () => Object.fromEntries(Object.entries(copy.inputs)) as InputValues;
  const said = new Map(asset.notes().flatMap((p) => /^(\S+) sets (\S+): (.*)$/.exec(p) ? [[RegExp.$2, RegExp.$3] as const] : []));
  const it: Play = {
    node,
    doc,
    of: asset.interface,
    driver: copy,
    pose: both,
    rest: values(),
    silent: silentOf(doc, asset.interface.inputs.filter((i) => i.type !== "trigger"), (path) => said.get(path) ?? null),
    clipped: false,
    clicks: takesClicks(copy),
    clickOf(_, object) {
      const to = object && copy.clickable(object);
      if (!to) return null;
      const input = inputOf(to.copy.asset.interface, to.key)!;
      const run = () => {
        const was = JSON.stringify(values());
        const did = copy.click(object);
        // A switch inside that an input of this one says has turned that input over: nothing here is unsaid by it.
        if (did && did.copy !== copy && JSON.stringify(values()) === was) it.clipped = true;
        return !!did;
      };
      return { key: to.key, label: input.label ?? input.key, on: to.on, run };
    },
    putBack() {
      it.clipped = false;
      pose.rest();
      pose.cook(true);
      scene?.clear();
      it.rest = values();
    },
    changed() {
      if (!model.doc.nodes[node]) return false;
      const now = given();
      if (now === was) return true;
      was = now;
      const object = model.doc.objects[model.doc.nodes[node]!.object ?? ""];
      if (object?.base.kind !== "scene" || placedScenes.docOf(object.base.file) !== doc || unplayablePlacement(node)) return false;
      it.putBack();
      return true;
    },
    prepare: async () => void (await Promise.all([pose.prepare(), scene?.prepare([])])),
    carry: (moving) => (copy.carry(), carried?.update(moving, new Map(Object.entries(values()).filter(([, v]) => v !== undefined).map(([key, v]) => [`object:${object}/base/values/${key}` as Path, v as Value])), pose)),
    apart: () => [node, ...(scene?.apart() ?? [])],
    dispose: () => (carried?.dispose(), pose.dispose(), scene?.dispose()),
    ready: false,
  };
  return it;
}

// ── Opened and closed ────────────────────────────────────────────────────────────────────────────────────────────────

let asked = 0;
/**
 * Opens the panel over the open scene (null) or a scene placed in it. Resolves once it can be played: what it draws is
 * compiled beside the views first, so its first move makes no shader. Throws where it can't, saying why.
 */
export async function openPlay(node: Id | null, quiet = false): Promise<void> {
  if (play.value && play.value.node === node) return;
  shut();
  playQuiet.value = quiet;
  const mine = ++asked;
  playProblem.value = "";
  opening.value = { node };
  try {
    if (node && unplayablePlacement(node)) throw new Error(unplayablePlacement(node)!);
    // The panel first; and a scene still arriving has materials and meshes yet to come.
    await new Promise((done) => setTimeout(done, 0));
    for (let k = 0; k < 600 && mine === asked && (sceneArriving().length || !controlsOf(node)); k++) {
      if (node && unplayablePlacement(node)) throw new Error(unplayablePlacement(node)!);
      await new Promise((done) => setTimeout(done, 100));
    }
    if (node) await PlacedPose.ready();
    if (mine !== asked) return;
    const made = node ? playPlaced(node) : playScene();
    if (!made) throw new Error("The scene it places can't be read here.");
    if (!made.of.inputs.length && !made.of.parts?.length) {
      made.dispose();
      throw new Error("The scene publishes nothing to play with: Utilities > Published Controls is where it does.");
    }
    play.value = made;
    await readied(made);
  } catch (error) {
    if (mine === asked) playProblem.value = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    if (mine === asked) opening.value = null;
  }
}

async function readied(it: Play): Promise<void> {
  // A hidden tab draws no frame to hold up.
  if (viewsUp())
    await it.prepare().catch((error) => console.error("3js Studio: what the played controls draw couldn't be compiled ahead:", error));
  if (play.value !== it) return;
  // Only now: drawn alone before its shaders are there, the views would make them in a draw.
  sceneView.keepApart(it.apart());
  it.ready = true;
  refresh();
}

function shut(): void {
  asked++;
  opening.value = null;
  playProblem.value = "";
  held.value = false;
  const it = play.value;
  if (!it) return;
  play.value = null;
  it.dispose();
  sceneView.keepApart([]);
  aside();
  viewports.value?.requestRender();
}
/** Closes the panel: the scene shows as it is, which it was all along. */
export const closePlay = (): void => shut();

/** Made again where it is open, over a scene whose controls changed under it. */
function again(): void {
  const node = play.value?.node ?? null;
  shut();
  if (node === null ? publishes(model.doc) : model.doc.nodes[node]) void openPlay(node).catch(() => {});
}

/** What Keep This Pose is writing: the document then holds the pose, which is no edit from outside. */
let keeping: Change[] | null = null;

// ── On the scene while it is drawn ───────────────────────────────────────────────────────────────────────────────────

let atRest = false;
/** Draws one picture of the scene as it is, whatever is played over it (the picture an account shows for it). */
export function withoutPlay<T>(draw: () => T): T {
  atRest = true;
  try {
    return draw();
  } finally {
    atRest = false;
  }
}
function aside(): void {
  const v = viewports.value;
  const pose = play.value?.pose;
  if (v) v.selectionAside = pose instanceof ScenePose && pose.movesSelected();
}

let frame = 0;
let last = 0;
/** After anything played: shown, and moved on while it moves. */
function refresh(now = false): void {
  const it = play.value;
  if (!it) return;
  it.carry(it.driver.moving() || it.driver.playing());
  it.pose.cook(now || !(it.driver.moving() || it.driver.playing()));
  aside();
  turn.value++;
  viewports.value?.requestRender();
  const hanging = it.driver instanceof AssetCopy && it.driver.carrying;
  if (frame || held.value || !it.ready || !(it.driver.moving() || it.driver.playing() || it.pose.waits || hanging)) return;
  last = performance.now();
  frame = requestAnimationFrame(tick);
}
function tick(now: number): void {
  frame = 0;
  const it = play.value;
  if (!it || held.value) return;
  // Its own seconds, however long the frame; but not the minutes a tab spent in the background.
  it.driver.update(Math.min(Math.max(now - last, 0) / 1000, 1));
  last = now;
  refresh();
  last = now;
}

// ── What can be done with it ─────────────────────────────────────────────────────────────────────────────────────────

function act(run: (it: Play) => void): void {
  const it = play.value;
  if (!it) return;
  held.value = false;
  run(it);
  refresh();
}
export const playInput = (key: string, value: unknown): void => act((it) => void (it.driver.inputs[key] = value));
/** Opens it, and waits until the views draw what is played. */
export async function openReady(node: Id | null): Promise<Play> {
  await openPlay(node, true);
  const it = play.value;
  for (let k = 0; k < 200 && it && play.value === it && !it.ready; k++) await new Promise((done) => setTimeout(done, 50));
  if (!it || play.value !== it) throw new Error("The scene changed, or Play Controls was closed, as it was being opened to play: ask again.");
  return it;
}
/** Several at once, as a part drawn by the views moves its joints (playDrag.ts). */
export const playInputs = (values: Readonly<Record<string, unknown>>): void => act((it) => void Object.assign(it.driver.inputs, values));
/** Takes hold of a part of the placed scene that is played, by a mesh of its live copy (which hangs in the scene only while `posing` has it). */
export function grabPlayed(object: THREE.Object3D, at: THREE.Vector3): Grab | null {
  const driver = play.value?.driver;
  return driver instanceof AssetCopy ? driver.grab(object, at, { published: true }) : null;
}
/** What a click on a part would set off, by the node hit and the object drawn for it. */
export const playClickOf = (node: Id, object: THREE.Object3D): PlayClick | null => play.value?.clickOf(node, object) ?? null;
export const playClick = (click: PlayClick): void => act(() => void click.run());
export const playEvent = (event: string): void => act((it) => void it.driver.send(event));
export const playState = (part: string, state: string): void =>
  act((it) => {
    const { driver, of } = it;
    // On its way there already: left to arrive.
    if (driver.moving(part) && driver.state[part] === state) return;
    // By the event that takes it there from where it stands, so it is seen going; at once where none does.
    const p = of.parts!.find((x) => x.key === part)!;
    const last = driver.state[part]!;
    const between = !driver.moving(part) && driver.at(part) === null;
    const events = new Set((p.moves ?? []).flatMap((m) => (m.on === undefined ? [] : [m.on])));
    const event = [...events].find((e) => (between ? moveBetween(p, e, last) : moveFor(p, last, e))?.to === state);
    const others = of.parts!.some((x) => x !== p && x.moves?.some((m) => m.on === event));
    if (event && !others) driver.send(event);
    else driver.state[part] = state;
  });
export const playClip = (clip: string): void => act((it) => (it.driver.playing(clip) ? it.driver.stop(clip) : startClip(it, clip)));
function startClip(it: Play, clip: string): void {
  it.clipped = true;
  it.driver.play(clip);
}
/** Lets go of a moment an agent held it at. */
export const playOn = (): void => act(() => {});
export const putBack = (): void => act((it) => it.putBack());

/** Writes what the played inputs have changed into the scene, or into the placement: one step to undo. What a clip moves is the time slider's to show, as ever. `only`: these inputs, the rest played on as they are. */
export function keepPose(only?: readonly string[]): void {
  const it = play.value;
  const all = it ? Object.entries(changedInputs(it)) : [];
  const changed = Object.fromEntries(all.filter(([key]) => !only || only.includes(key)));
  if (!it || !Object.keys(changed).length) return;
  const made: Change[] = (keeping = []);
  try {
    setInputs(it.node, changed, "Keep This Pose", { apart: true });
  } finally {
    keeping = null;
  }
  // The scene stands so now: nothing left to show over it.
  if (!it.changed(made, "edit")) return again();
  it.putBack();
  for (const [key, value] of all) if (!(key in changed)) it.driver.inputs[key] = value;
  refresh();
}
/** Whether anything is away from where the scene has it. */
const awayFrom = (it: Play): boolean => it.clipped || Object.keys(changedInputs(it)).length > 0;
const changedInputs = (it: Play): InputValues => Object.fromEntries(Object.entries(it.driver.inputs).filter(([k, v]) => v !== it.rest[k])) as InputValues;

/** Whether an input is pulled along a slider: a number between two ends. */
export const slides = (i: SceneInput): boolean => i.type === "number" && i.min !== undefined && i.max !== undefined;

export interface PlayView {
  node: Id | null;
  name: string;
  ready: boolean;
  held: boolean;
  /** Whether anything is away from where the scene has it. */
  changed: boolean;
  /** Whether Keep This Pose has anything to write: an input's value, not what a clip has moved. */
  keeps: boolean;
  /** Whether anything in the views takes a click. */
  clicks: boolean;
  parts: { key: string; label: string; doc?: string; at: string | null; to: string | null; /** The one slider that is this part's alone: shown with it, under the part's name. */ slider?: string; states: { name: string; doc?: string }[] }[];
  events: { key: string; label: string; doc?: string; can: boolean }[];
  inputs: { input: SceneInput; value: InputValue; silent?: string }[];
  clips: { name: string; playing: boolean }[];
}
/** What the panel shows, and an agent is told. */
export const playView = computed<PlayView | null>(() => {
  void turn.value;
  void docVersion.value;
  const it = play.value;
  if (!it) return null;
  const { of, driver, node } = it;
  const setBy = (p: NonNullable<SceneInterface["parts"]>[number]) => [...new Set(p.states.flatMap((s) => Object.keys(s.values)))];
  const sliderOf = (p: NonNullable<SceneInterface["parts"]>[number]) => {
    const [key, ...more] = setBy(p);
    const input = key && !more.length ? inputOf(of, key) : undefined;
    return input && slides(input) && !of.parts!.some((o) => o !== p && setBy(o).includes(key!)) ? key : undefined;
  };
  return {
    node,
    name: node ? (model.doc.nodes[node]?.name ?? "") : "",
    ready: it.ready,
    held: held.value,
    changed: awayFrom(it),
    keeps: Object.keys(changedInputs(it)).length > 0,
    clicks: it.clicks,
    parts: (of.parts ?? []).map((p) => ({ key: p.key, label: p.label ?? p.key, ...(p.doc && { doc: p.doc }), at: driver.at(p.key), to: driver.moving(p.key) ? driver.state[p.key]! : null, ...(sliderOf(p) && { slider: sliderOf(p)! }), states: p.states.map((s) => ({ name: s.name, ...(s.doc && { doc: s.doc }) })) })),
    events: of.inputs.filter((i) => i.type === "trigger").map((i) => ({ key: i.key, label: i.label ?? i.key, ...(i.doc && { doc: i.doc }), can: driver.can(i.key) })),
    inputs: of.inputs.filter((i) => i.type !== "trigger").map((input) => ({ input, value: driver.inputs[input.key] as InputValue, ...(it.silent.has(input.key) && { silent: it.silent.get(input.key)! }) })),
    clips: clipsOf(it.doc).map((c) => ({ name: c.name, playing: driver.playing(c.name) })),
  };
});
/** The document of the scene that is played. */
export const playedDoc = (): SceneDocument | null => play.value?.doc ?? null;
/** What is being opened, or can't be. */
export const playOpening = computed(() => opening.value);

// ── An agent's hands ─────────────────────────────────────────────────────────────────────────────────────────────────

const STEP = 1 / 60;
/** Longest it runs on to an end, in the scene's seconds: states that lead to each other never reach one. */
const MOST_SECONDS = 600;
/**
 * Plays as asked, without waiting for real time: `seconds` on from there and held at that moment, or to where everything
 * comes to rest. The panel opens with it, so whoever is watching sees what was done.
 */
export async function playFor(node: Id | null, ask: { inputs?: Record<string, unknown>; states?: Record<string, string>; event?: string; click?: string; clip?: string; seconds?: number }): Promise<{ moved: boolean | undefined; clicked?: { on: string; sets: string }; seconds: number; arrived: boolean }> {
  const it = await openReady(node);
  // All of what was asked, or none of it.
  const names = (list: readonly string[]) => list.join(", ") || "none";
  for (const [key, value] of Object.entries(ask.inputs ?? {})) {
    const input = inputOf(it.of, key);
    if (!input || input.type === "trigger") throw new Error(`The scene has no input ${key}: it has ${names(it.of.inputs.flatMap((i) => (i.type === "trigger" ? [] : [i.key])))}.`);
    if (inputValue(input, value) === undefined) throw new Error(`${key} takes ${wants(input)}, not ${JSON.stringify(value)}.`);
  }
  for (const [key, state] of Object.entries(ask.states ?? {})) {
    const part = it.of.parts?.find((p) => p.key === key);
    if (!part) throw new Error(`The scene has no part ${key}: it has ${names((it.of.parts ?? []).map((p) => p.key))}.`);
    if (!stateIn(part, state)) throw new Error(`${key} has no state ${JSON.stringify(state)}: it has ${names(part.states.map((s) => s.name))}.`);
  }
  const events = it.of.inputs.flatMap((i) => (i.type === "trigger" ? [i.key] : []));
  if (ask.event !== undefined && !events.includes(ask.event)) throw new Error(`The scene takes no event ${ask.event}: it takes ${names(events)}.`);
  const clicked = ask.click === undefined ? undefined : clickNamed(it, ask.click);
  const clips = clipsOf(it.doc).map((c) => c.name);
  if (ask.clip !== undefined && !clips.includes(ask.clip)) throw new Error(`The scene has no clip ${ask.clip} to play by itself: it has ${names(clips)}.`);
  held.value = true;
  for (const [key, value] of Object.entries(ask.inputs ?? {})) it.driver.inputs[key] = value;
  for (const [part, state] of Object.entries(ask.states ?? {})) it.driver.state[part] = state;
  let moved = ask.event === undefined ? undefined : it.driver.send(ask.event);
  // Asked again: what was set above may have changed what the click does.
  const click = clicked?.();
  if (clicked) moved = !!click?.run() || !!moved;
  if (ask.clip !== undefined) startClip(it, ask.clip);
  const most = ask.seconds ?? MOST_SECONDS;
  const goes = () => it.driver.moving() || it.driver.playing();
  let seconds = 0;
  // Once at least: a state that goes on by itself leaves at the first step.
  do {
    const dt = Math.min(STEP, most - seconds);
    it.driver.update(Math.max(dt, 0));
    seconds += Math.max(dt, 0);
  } while (seconds < most - 1e-9 && (ask.seconds !== undefined || goes()));
  const arrived = !goes();
  held.value = !arrived;
  refresh(true);
  return { moved, ...(click && { clicked: { on: click.on, sets: click.key } }), seconds: Math.round(seconds * 1000) / 1000, arrived };
}
/** An object to click by its name or id, and in a scene inside the played one by both ("Lamp/Switch"): what a click on it does, asked when it comes to it. */
function clickNamed(it: Play, name: string): () => PlayClick | null {
  const { driver } = it;
  const found = (doc: SceneDocument, ref: string) => {
    const node = doc.nodes[ref] ?? Object.values(doc.nodes).find((n) => n.name === ref);
    if (!node) throw new Error(`The scene has no object ${ref} to click.`);
    return node.id;
  };
  if (!(driver instanceof AssetCopy)) {
    const node = found(model.doc, name);
    return () => it.clickOf(node, null);
  }
  const names = name.split("/");
  let copy = driver;
  for (const outer of names.slice(0, -1)) {
    const inside = copy.placed.get(found(copy.asset.doc, outer));
    if (!inside) throw new Error(`${outer} places no scene of its own here.`);
    copy = inside;
  }
  const object = copy.objectOf(found(copy.asset.doc, names.at(-1)!));
  if (!object) throw new Error(`${name} isn't drawn: there is nothing to click.`);
  return () => it.clickOf(it.node!, object);
}
/** For a picture taken of what is played: its geometry as its inputs are. */
export async function playSettled(): Promise<PlayView | null> {
  const it = play.value;
  if (!it) return null;
  for (let k = 0; k < 200 && !it.ready; k++) await new Promise((done) => setTimeout(done, 50));
  it.pose.cook(true);
  return playView.value;
}

export function registerPlayControls(): void {
  posing.begin = () => {
    if (play.value?.ready && !atRest) play.value.pose.begin();
  };
  posing.end = () => {
    play.value?.pose.end();
    // The views themselves are drawn again within the same call.
    atRest = false;
  };
  model.onChange((changes, cause) => {
    if (keeping) return void keeping.push(...changes);
    if (cause === "load") return shut();
    const it = play.value;
    if (!it) return;
    if (!it.changed(changes, cause)) again();
    else refresh();
  });
  onClear(shut);
  drawnListeners.push(() => {
    if (play.value?.pose instanceof ScenePose) play.value.pose.drawnAnew(null);
  });
  // Its file was read again.
  watch(placedVersion, () => {
    const it = play.value;
    const base = it?.node ? model.doc.objects[model.doc.nodes[it.node]?.object ?? ""]?.base : undefined;
    if (it?.node && base?.kind === "scene" && placedScenes.docOf(base.file) !== it.doc) again();
  });
  watch(selected, aside);
  watch(() => play.value?.node ?? null, (node) => (playedOver.value = node), { immediate: true });
  actions.register(
    "tool.playControls",
    () => {
      const to = playable.value;
      if (!to) return;
      if (play.value && play.value.node === to.node) closePlay();
      else void openPlay(to.node).catch(() => {});
    },
    () => !!playable.value,
  );
}
