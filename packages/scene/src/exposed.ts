// The objects a scene hands to whoever places it: one list of names, each standing for one of its nodes (a lamp, a
// group, a light, the end of a cable, another placed scene), with a sentence for an agent. What a placement does to them
// is kept on the placement, never in the placed file: an object it moved, hid, or gave other values, by the node's id.
// Plain data and the rules for it, the same for the studio, the cooker and a game's runtime. No three.js.
//
// A key names an object inside: its node's id, or one id after another where a scene hands on what a scene inside it
// hands out (`<desk>|<lamp>`, "Desk/Lamp" by name). What isn't changed follows the file; nothing is said twice.
//
// An exposed IK handle (handles.ts) hands out one thing more: the turns and slides of the joints it pulls, exposed or not. Each is
// kept as the rotation, or the position, of the joint's own node, so an angle has one place however it was turned, and is taken only while a
// handle that pulls it is exposed. Together they are the scene's pose, listed, reverted and applied as one thing.
import { type Id, layerHidden, newId, type Params, type SceneDocument, type SceneNode, subtree, type Transform, type Value } from "./document.ts";
import { handleChain } from "./handles.ts";
import { isInput } from "./ik.ts";
import { initialValues, inputOf, inputValue, interfaceOf, pathsOf, writerOf } from "./interface.ts";
import { heldPlace, jointChannel } from "./joints.ts";
import { type Path, peek, write } from "./paths.ts";

/** One object a scene exposes, under the name whoever places it knows it by. */
export interface ExposedObject {
  node: Id;
  name: string;
  /** What it stands for, in the scene's own words (a hand hold, a cable end, a spawn point): for whoever reads the list, never read by the studio. */
  kind?: string;
  /** One sentence: what it is and what moving it means, for a person's tooltip and for an agent. */
  doc?: string;
}

/**
 * What a placement changes of one object: each channel it says is the placement's own, every other follows the file.
 * Its place is as the node keeps it, under its parent there and in that scene's own unit.
 */
export interface ObjectChange {
  /** What it was called when it was changed, to say which it was once the file has it no more. */
  name?: string;
  position?: Transform["position"];
  rotation?: Transform["rotation"];
  scale?: Transform["scale"];
  hidden?: boolean;
  /** For a placed scene that is exposed: values of its own inputs. */
  values?: Params;
}
export type ObjectChanges = Record<string, ObjectChange>;

/** Between the ids of a key, each inside the last. */
export const INSIDE = "|";
const DEEPEST = 16;
const CHANNELS = ["position", "rotation", "scale"] as const;
/** What a change can say, in the order it is told. */
export const CHANGE_CHANNELS = [...CHANNELS, "hidden", "values"] as const;
export type ChangeChannel = (typeof CHANGE_CHANNELS)[number];

/** A placed scene's document by its file, or nothing where it isn't there (yet). */
export type SceneOf = (file: string) => SceneDocument | null | undefined;

export const exposedObjects = (doc: SceneDocument): readonly ExposedObject[] => doc.asset?.objects ?? [];
export const exposedAs = (doc: SceneDocument, node: Id): ExposedObject | undefined => exposedObjects(doc).find((e) => e.node === node);

/** What the handles a scene exposes move: the nodes of the joints no input moves, and the inputs that move the others. */
export function posedBy(doc: SceneDocument): { nodes: ReadonlySet<Id>; inputs: ReadonlySet<string> } {
  const nodes = new Set<Id>();
  const inputs = new Set<string>();
  for (const { node } of exposedObjects(doc)) {
    const chain = Object.hasOwn(doc.nodes, node) && doc.nodes[node]!.handle ? handleChain(doc, node, { placed: true }) : null;
    for (const j of chain?.joints ?? []) {
      const set = chain!.sets[j.key]!;
      if (j.to <= j.from) continue;
      if (isInput(set)) inputs.add(set.input);
      else nodes.add(set.node);
    }
  }
  return { nodes, inputs };
}

/** A node's placed scene, when it is one. */
export function placedIn(doc: SceneDocument, node: SceneNode | undefined): { file: string; values?: Params; changes?: ObjectChanges } | null {
  const base = node?.object ? doc.objects[node.object]?.base : undefined;
  return base?.kind === "scene" ? base : null;
}

/** The changes that are about what is inside one node, by their keys there. */
export function changesUnder(changes: ObjectChanges | undefined, node: Id): ObjectChanges | undefined {
  const at = node + INSIDE;
  const own = Object.entries(changes ?? {}).filter(([key]) => key.startsWith(at));
  return own.length ? Object.fromEntries(own.map(([key, change]) => [key.slice(at.length), change])) : undefined;
}

/** A scene's own changes with those of whoever places it over them, channel by channel and value by value. */
export function changesOver(own: ObjectChanges | undefined, outer: ObjectChanges | undefined): ObjectChanges | undefined {
  if (!own || !outer) return outer ?? own;
  const out: ObjectChanges = { ...own };
  for (const [key, change] of Object.entries(outer)) out[key] = changeOver(own[key], change);
  return out;
}
const changeOver = (own: ObjectChange | undefined, outer: ObjectChange | undefined): ObjectChange => ({ ...own, ...outer, ...(own?.values && outer?.values && { values: { ...own.values, ...outer.values } }) });

/** An object that can be reached from outside a scene, with where it stands and what it is there. */
export interface Reached {
  /** The ids to it, joined by `|`. */
  key: string;
  /** The names to it, joined by `/`: "Desk/Lamp". */
  path: string;
  exposed: ExposedObject;
  /** The scene it is in, and its node there. */
  doc: SceneDocument;
  node: SceneNode;
  /** One that isn't exposed itself, but an exposed handle moves: what its joint holds of it (`jointChannel`) alone can be changed. */
  joint?: true;
  /** As the placed file has it, with what the scenes on the way changed of it: what "in sync" means. */
  stands: Required<Omit<ObjectChange, "name">>;
}

function reached(doc: SceneDocument, exposed: ExposedObject, carried: ObjectChanges | undefined, key: string, path: string): Reached | null {
  const node = Object.hasOwn(doc.nodes, exposed.node) ? doc.nodes[exposed.node]! : null;
  if (!node) return null;
  const own = carried?.[exposed.node];
  const placed = placedIn(doc, node);
  return { key, path, exposed, doc, node, stands: { position: own?.position ?? node.transform.position, rotation: own?.rotation ?? node.transform.rotation, scale: own?.scale ?? node.transform.scale, hidden: own?.hidden ?? !!node.hidden, values: { ...placed?.values, ...own?.values } } };
}

/** Everything a scene exposes, and what the scenes it exposes expose in turn, as deep as they go: each before what is inside it. */
export function reachable(doc: SceneDocument, sceneOf: SceneOf, carried?: ObjectChanges): Reached[] {
  const out: Reached[] = [];
  const visit = (here: SceneDocument, over: ObjectChanges | undefined, key: string, path: string, within: readonly string[]) => {
    for (const e of exposedObjects(here)) {
      const one = reached(here, e, over, key + e.node, path + e.name);
      if (!one) continue;
      out.push(one);
      const placed = placedIn(here, one.node);
      const next = placed && !within.includes(placed.file) && within.length < DEEPEST ? sceneOf(placed.file) : null;
      if (next) visit(next, changesOver(placed!.changes, changesUnder(over, e.node)), `${one.key}${INSIDE}`, `${one.path}/`, [...within, placed!.file]);
    }
  };
  visit(doc, carried, "", "", []);
  return out;
}

/** One object inside a scene by its key, or null where no scene on the way exposes it (any more). */
export function reach(doc: SceneDocument, sceneOf: SceneOf, key: string, carried?: ObjectChanges): Reached | null {
  const ids = key.split(INSIDE);
  let here: SceneDocument | null | undefined = doc;
  let over = carried;
  let path = "";
  for (const [k, id] of ids.entries()) {
    const e: ExposedObject | undefined = here ? exposedAs(here, id) : undefined;
    const at = ids.slice(0, k + 1).join(INSIDE);
    if (!e && here && k === ids.length - 1 && posedBy(here).nodes.has(id)) {
      const { name } = here.nodes[id]!;
      return { ...reached(here, { node: id, name }, over, at, path + name)!, joint: true };
    }
    const one: Reached | null = e ? reached(here!, e, over, at, path + e.name) : null;
    if (!one || k === ids.length - 1) return one;
    const placed = placedIn(here!, one.node);
    if (!placed) return null;
    over = changesOver(placed.changes, changesUnder(over, id));
    path = `${one.path}/`;
    here = sceneOf(placed.file);
  }
  return null;
}

/** The input of a scene that says a path already: its own word for that, so a placement sets the input and not the object. */
export function inputSaying(doc: SceneDocument, path: Path): { key: string; label: string } | null {
  for (const i of interfaceOf(doc).inputs) if (pathsOf(doc, i).includes(path)) return { key: i.key, label: i.label ?? i.key };
  return null;
}

/** The path of a node a channel of a change is about; a value's is the setting's of its placed scene. */
export const channelPath = (node: SceneNode, channel: Exclude<ChangeChannel, "values">): Path => (channel === "hidden" ? `node:${node.id}/hidden` : `node:${node.id}/transform/${channel}`);
export const valuePath = (node: SceneNode, key: string): Path => `object:${node.object}/base/values/${key}`;

/** What showing a node shows: itself and what is under it, as hiding it hides them, but for those a modifier takes (a hole's cutter is hidden for good). */
export function shownWith(doc: SceneDocument, node: SceneNode): Id[] {
  const taken = JSON.stringify(Object.values(doc.modifiers).map((m) => m.params));
  return subtree(doc, node.id).flatMap((n) => (n === node || !taken.includes(`"${n.id}"`) ? [n.id] : []));
}

/** A channel's value as the object's joint, where it has one, lets it stand. */
const heldIn = (node: SceneNode, channel: ChangeChannel, v: unknown): unknown => (node.joint && jointChannel(node.joint) === channel ? heldPlace(node.joint, v as Transform["rotation"] | Transform["position"]) : v);

/** What a placement's changes come to in the scene it places: what they write there, and what they hand to the scenes inside it. */
export interface ChangesHere {
  writes: Map<Path, Value>;
  /** For each exposed placement: the values and the changes its own scene takes over what the file says. */
  inside: Map<Id, { values?: Params; changes?: ObjectChanges }>;
  /** The changes that do nothing, and why: an object that is gone or no longer exposed, a setting an input has the say of. */
  idle: { key: string; channel?: ChangeChannel; why: string }[];
}

/**
 * The changes a scene takes from whoever places it, each checked against what it exposes now. An input that drives the
 * same thing has the say, so a place is never told in two ways.
 */
export function changesHere(doc: SceneDocument, changes: ObjectChanges | undefined): ChangesHere {
  const out: ChangesHere = { writes: new Map(), inside: new Map(), idle: [] };
  if (!changes) return out;
  const said = new Map<Path, string>();
  for (const i of interfaceOf(doc).inputs) for (const path of pathsOf(doc, i)) said.set(path, i.label ?? i.key);
  const hands = (id: Id, more: { values?: Params; changes?: ObjectChanges }) => out.inside.set(id, { ...out.inside.get(id), ...more });
  // What is under one is written after it, so one shown inside a hidden group stays hidden with it: hiding goes last.
  const hide: Id[] = [];
  let pose: ReturnType<typeof posedBy> | undefined;
  for (const [key, whole] of Object.entries(changes)) {
    const [id = "", ...rest] = key.split(INSIDE);
    const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
    let change = whole;
    if (!node || !exposedAs(doc, id)) {
      const own = node?.joint && jointChannel(node.joint);
      if (!node || rest.length || !own || !change[own] || !(pose ??= posedBy(doc)).nodes.has(id)) {
        out.idle.push({ key, why: node ? "the scene doesn't expose it any more" : "the scene doesn't have it any more" });
        continue;
      }
      // A joint that an exposed handle pulls: its turn or its slide, and nothing else of it.
      for (const channel of CHANGE_CHANNELS) if (channel !== own && change[channel] !== undefined) out.idle.push({ key, channel, why: "the scene doesn't expose it any more" });
      change = { [own]: change[own] };
    }
    if (rest.length) {
      if (placedIn(doc, node)) hands(id, { changes: { ...out.inside.get(id)?.changes, [rest.join(INSIDE)]: change } });
      else out.idle.push({ key, why: "what it was in isn't a placed scene any more" });
      continue;
    }
    for (const channel of CHANNELS) {
      const v = change[channel];
      if (v === undefined) continue;
      const path = channelPath(node, channel);
      const by = said.get(path);
      if (by) out.idle.push({ key, channel, why: `the input ${by} sets it` });
      else out.writes.set(path, heldIn(node, channel, v) as Value);
    }
    if (change.hidden !== undefined) {
      const by = said.get(channelPath(node, "hidden"));
      if (by) out.idle.push({ key, channel: "hidden", why: `the input ${by} sets it` });
      else if (change.hidden) hide.push(id);
      else for (const n of shownWith(doc, node)) if (!said.has(`node:${n}/hidden`)) out.writes.set(`node:${n}/hidden`, false);
    }
    if (change.values) {
      if (!placedIn(doc, node)) out.idle.push({ key, channel: "values", why: "it isn't a placed scene any more" });
      else {
        const own = Object.entries(change.values).filter(([name]) => {
          const by = said.get(valuePath(node, name));
          if (by) out.idle.push({ key, channel: "values", why: `the input ${by} sets its ${name}` });
          return !by;
        });
        if (own.length) hands(id, { values: Object.fromEntries(own) });
      }
    }
  }
  for (const id of hide) for (const n of subtree(doc, id)) out.writes.set(`node:${n.id}/hidden`, true);
  return out;
}

/** Gives one placement values and changes over its own, in a copy of the document. Its record becomes its own: another node may show the same one. */
export function giveInside(copy: SceneDocument, id: Id, own: { values?: Params; changes?: ObjectChanges }): void {
  const node = copy.nodes[id]!;
  const base = placedIn(copy, node);
  if (!base) return;
  const object = structuredClone(copy.objects[node.object!]!);
  object.id += INSIDE + id;
  const changes = changesOver(base.changes, own.changes);
  object.base = { kind: "scene", file: base.file, values: { ...base.values, ...own.values }, ...(changes && { changes }) };
  copy.objects[object.id] = object;
  node.object = object.id;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/**
 * Whether a channel says what the file does: numbers to a millionth, which going through matrices and back leaves them
 * short by. Rotations are compared at length one: a file may round its own, and a move writes them back at that length.
 */
function inSync(channel: ChangeChannel, v: unknown, stands: unknown): boolean {
  if (channel === "hidden" || channel === "values") return same(v, stands);
  const unit = (q: number[]) => { const long = channel === "rotation" ? Math.hypot(...q) || 1 : 1; return q.map((n) => n / long); };
  const [a, b] = [unit(v as number[]), unit(stands as number[])];
  const near = (sign: number) => a.every((n, k) => Math.abs(n - sign * b[k]!) <= 1e-6 * Math.max(1, Math.abs(b[k]!)));
  return near(1) || (channel === "rotation" && near(-1));
}

/**
 * A change with more said over it, holding only what differs from where the object stands without it; undefined when
 * nothing does. A value set back to what the file gives it is no change, whichever way it came back.
 */
export function changedFrom(at: Reached, was: ObjectChange | undefined, more: Omit<ObjectChange, "name">): ObjectChange | undefined {
  const all = changeOver(was, more);
  const out: ObjectChange = {};
  for (const channel of ["position", "rotation", "scale", "hidden"] as const) if (all[channel] !== undefined && !inSync(channel, all[channel], at.stands[channel])) out[channel] = all[channel] as never;
  const values = Object.entries(all.values ?? {}).filter(([k, v]) => v !== undefined && !same(v, at.stands.values[k]));
  if (values.length) out.values = Object.fromEntries(values);
  return Object.keys(out).length ? { name: at.path, ...out } : undefined;
}

/** What writes one object's change on the placement that keeps it, or takes it away. Each by a path of its own: two people's never meet (`write` makes their record). */
export const changeWrite = (object: Id, key: string, change: ObjectChange | undefined): { path: Path; value: ObjectChange | undefined } => ({ path: `object:${object}/base/changes/${key}`, value: change });

/**
 * The placed scene with a placement's changes written into it, for its next version: what a change does to one of its
 * own objects is written there, and what it does further in becomes this scene's own change on the placement it is in, so
 * one file is written and those it places stay as they are. `left`: what does nothing now (an object that is gone, a
 * setting an input has the say of), for the placement to keep. A pose goes in whole: the inputs that turn joints of it
 * start in the new version at the `values` the placement gives them; `posed` says which.
 */
export function withApplied(source: SceneDocument, sceneOf: SceneOf, changes: ObjectChanges, values: Params = {}): { doc: SceneDocument; applied: string[]; left: ObjectChanges | undefined; posed: string[] } {
  const doc = structuredClone(source);
  const { writes, inside, idle } = changesHere(source, changes);
  const held = new Set(posesHeld(source, sceneOf, changes, values).flatMap((p) => p.settings.flatMap((s) => (s.at ? [] : [s.key]))));
  const posed: string[] = [];
  if (held.size)
    for (const input of doc.asset?.interface?.inputs ?? []) {
      const value = held.has(input.key) ? inputValue(input, values[input.key]) : undefined;
      if (value === undefined) continue;
      input.default = value;
      writerOf(source, { ...input, drives: input.drives?.filter((d) => "path" in d) })(value, (path, v) => {
        const [record] = path.split("/", 1);
        if (peek(doc, record!) === undefined) return;
        // The first value given to a scene it places.
        const base = path.includes("/base/values/") ? doc.objects[record!.slice("object:".length)]!.base : null;
        if (base?.kind === "scene") base.values ??= {};
        write(doc, path, structuredClone(v));
      });
      posed.push(input.key);
    }
  for (const [path, value] of writes) write(doc, path, structuredClone(value));
  for (const [id, own] of inside) {
    const node = doc.nodes[id]!;
    // Another node of the file may show the same object: this one's becomes its own, or both would change.
    if (Object.values(doc.nodes).some((n) => n.id !== id && n.object === node.object) || Object.values(doc.objects).some((o) => o.base.kind === "reference" && o.base.object === node.object)) {
      const object = { ...structuredClone(doc.objects[node.object!]!), id: newId() };
      doc.objects[object.id] = object;
      node.object = object.id;
    }
    const base = doc.objects[node.object!]!.base as { file: string; values?: Params; changes?: ObjectChanges };
    if (own.values) base.values = { ...base.values, ...own.values };
    if (own.changes) {
      const all = settled(sceneOf(base.file), sceneOf, changesOver(base.changes, own.changes));
      if (all) base.changes = all;
      else delete base.changes;
    }
  }
  const left: ObjectChanges = {};
  for (const [key, change] of Object.entries(changes)) {
    const about = idle.filter((i) => i.key === key);
    if (!about.length) continue;
    if (about.some((i) => !i.channel)) left[key] = change;
    else {
      left[key] = { ...(change.name !== undefined && { name: change.name }), ...Object.fromEntries(about.flatMap((i) => (i.channel === "values" ? [] : [[i.channel, change[i.channel!]]]))) };
      const values = Object.entries(change.values ?? {}).filter(([name]) => !Object.hasOwn(inside.get(key)?.values ?? {}, name));
      if (values.length) left[key]!.values = Object.fromEntries(values);
    }
  }
  return { doc, applied: Object.keys(changes).filter((key) => !same(left[key], changes[key])), left: Object.keys(left).length ? left : undefined, posed };
}
/** Changes without what their file says by now; those of objects that are gone stay. */
export function settled(source: SceneDocument | null | undefined, sceneOf: SceneOf, changes: ObjectChanges | undefined): ObjectChanges | undefined {
  if (!source || !changes) return changes;
  const out = Object.entries(changes).flatMap(([key, change]): [string, ObjectChange][] => {
    const at = reach(source, sceneOf, key);
    const now = at ? changedFrom(at, change, {}) : change;
    return now ? [[key, now]] : [];
  });
  return out.length ? Object.fromEntries(out) : undefined;
}

const SAID_AS: Record<string, string> = { position: "Position", rotation: "Rotation", scale: "Scale", hidden: "Hidden" };
/** Why a channel of an object can't be changed from outside, in a sentence: an input of its own scene sets it. `within`: what that scene is called here. Null where it can. */
export function heldByInput(at: Reached, within: string, channel: ChangeChannel, value?: string): string | null {
  const by = inputSaying(at.doc, channel === "values" ? valuePath(at.node, value!) : channelPath(at.node, channel));
  const scene = at.path.includes("/") ? at.path.slice(0, at.path.lastIndexOf("/")) : within;
  return by && `${channel === "values" ? value : SAID_AS[channel]} of ${at.exposed.name} is set by ${by.label}, an input of ${scene}: set that instead.`;
}

/**
 * What changes an object from the scene that places it, as one write; null where it is so already. What an input of its scene has the
 * say of is left out, and where that is all there is, it throws, saying which input.
 */
export function changeInsideWrite(doc: SceneDocument, sceneOf: SceneOf, placement: Id, key: string, more: Omit<ObjectChange, "name">): { path: Path; value: ObjectChange | undefined; at: Reached } | null {
  const node = Object.hasOwn(doc.nodes, placement) ? doc.nodes[placement]! : undefined;
  const base = placedIn(doc, node);
  const source = base && sceneOf(base.file);
  const at = source && reach(source, sceneOf, key);
  if (!at) throw new Error("That object isn't there: its scene is still being read, or doesn't expose it.");
  const held: string[] = [];
  const free: Omit<ObjectChange, "name"> = {};
  if (at.joint && Object.keys(more).some((k) => k !== jointChannel(at.node.joint!))) throw new Error(`${at.exposed.name} isn't exposed: only a handle moves it.`);
  for (const [channel, v] of Object.entries(more) as [ChangeChannel, never][]) {
    if (v === undefined) continue;
    if (channel === "values") {
      const values = Object.entries(v as Params).filter(([name]) => {
        const by = heldByInput(at, node!.name, "values", name);
        if (by) held.push(by);
        return !by;
      });
      if (values.length) free.values = Object.fromEntries(values);
      continue;
    }
    const by = heldByInput(at, node!.name, channel);
    if (by) held.push(by);
    // A joint holds it here too, so what is kept is what is seen.
    else free[channel] = heldIn(at.node, channel, v) as never;
  }
  if (!Object.keys(free).length && held.length) throw new Error(held.join(" "));
  const was = base!.changes?.[key];
  const now = changedFrom(at, was, free);
  if (free.hidden === false && !now?.hidden) {
    const by = hiddenWith(source!, sceneOf, base!.changes, key);
    if (by) throw new Error(`${at.exposed.name} is hidden by ${by}: show that instead.`);
  }
  return same(now, was) ? null : { ...changeWrite(node!.object!, key, now), at };
}

/** What hides an object whatever is said of itself: something it is in that was hidden from outside, or a layer of its own scene. Null for nothing. */
export function hiddenWith(doc: SceneDocument, sceneOf: SceneOf, changes: ObjectChanges | undefined, key: string): string | null {
  const ids = key.split(INSIDE);
  for (let k = ids.length - 1; k >= 0; k--) {
    const at = reach(doc, sceneOf, ids.slice(0, k + 1).join(INSIDE));
    if (!at) return null;
    // The object itself can be shown; those it is in, down the names to it, first.
    for (let n: SceneNode | undefined = k === ids.length - 1 ? at.doc.nodes[at.node.parent ?? ""] : at.node; n; n = at.doc.nodes[n.parent ?? ""]) {
      const e = exposedAs(at.doc, n.id);
      if (e && changes?.[[...ids.slice(0, k), n.id].join(INSIDE)]?.hidden) return e.name;
    }
    if (layerHidden(at.doc, at.node)) return `the layer ${at.doc.layers[at.node.layer]?.name ?? ""} of its scene, which is off`;
  }
  return null;
}

/** What a changed input is called beside the channels: by its key, or `values.<key>` where that is a channel's name too. */
export const valueSaid = (key: string): string => (key === "name" || (CHANGE_CHANNELS as readonly string[]).includes(key) ? `values.${key}` : key);
/** The key of a whole pose beside those of objects: that of the scene it is in, then this. No id has the sign. */
export const POSE = "*";
export const poseKey = (key: string): string => key.slice(0, key.lastIndexOf(INSIDE) + 1) + POSE;
const isPose = (key: string) => key.endsWith(POSE);
/** A setting that a placement may hold a pose in: an input of the scene it places (`at` empty), or of one inside it, by the key of that one's changes. */
interface PoseSetting {
  at: string;
  key: string;
}
/** A joint of a pose no input moves: the key of its node's change, and what of that is the joint's. */
interface PoseJoint {
  key: string;
  channel: "rotation" | "position";
}
/** What the pose of a scene is held in, the placed scene's own or, by the keys down to it, one inside it: its joints, by the keys of their changes, and the settings that turn the others, each where it is set from. Null where it isn't there. */
function poseSettings(source: SceneDocument, sceneOf: SceneOf, above: string): { joints: PoseJoint[]; settings: PoseSetting[] } | null {
  const ids = above.split(INSIDE).slice(0, -1);
  const docs = [source];
  for (const id of ids) {
    const doc = docs.at(-1)!;
    const placed = Object.hasOwn(doc.nodes, id) ? placedIn(doc, doc.nodes[id]) : null;
    const next = placed && sceneOf(placed.file);
    if (!next) return null;
    docs.push(next);
  }
  const { nodes, inputs } = posedBy(docs.at(-1)!);
  // An input that one of the scene around it says is set by that one.
  const from = (level: number, key: string): PoseSetting => {
    const by = level ? inputSaying(docs[level - 1]!, valuePath(docs[level - 1]!.nodes[ids[level - 1]!]!, key)) : null;
    return by ? from(level - 1, by.key) : { at: ids.slice(0, level).join(INSIDE), key };
  };
  const settings = new Map([...inputs].map((key) => from(ids.length, key)).map((s) => [`${s.at} ${s.key}`, s]));
  return { joints: [...nodes].map((id) => ({ key: above + id, channel: jointChannel(docs.at(-1)!.nodes[id]!.joint!) })), settings: [...settings.values()] };
}
/** Of what a pose is held in, what a placement holds otherwise than the file. */
function poseHeld(source: SceneDocument, sceneOf: SceneOf, above: string, changes: ObjectChanges = {}, values: Params = {}): { joints: PoseJoint[]; settings: PoseSetting[] } | null {
  const all = poseSettings(source, sceneOf, above);
  if (!all) return null;
  const of = interfaceOf(source);
  const start = initialValues(of);
  const differs = ({ at, key }: PoseSetting) => {
    if (at) return changes[at]?.values?.[key] !== undefined;
    const input = inputOf(of, key);
    return !!input && values[key] !== undefined && !same(inputValue(input, values[key]), start[key]);
  };
  const held = { joints: all.joints.filter(({ key, channel }) => changes[key]?.[channel]), settings: all.settings.filter(differs) };
  return held.joints.length || held.settings.length ? held : null;
}
/** Every pose a placement holds otherwise than its file, by the key of the scene it is in with its sign after. */
function posesHeld(source: SceneDocument, sceneOf: SceneOf, changes?: ObjectChanges, values?: Params): { above: string; path: string; joints: PoseJoint[]; settings: PoseSetting[] }[] {
  const scenes = new Map(reachable(source, sceneOf).flatMap((r) => (r.node.handle ? [[r.key.slice(0, r.key.lastIndexOf(INSIDE) + 1), r.path.slice(0, r.path.lastIndexOf("/") + 1)] as const] : [])));
  return [...scenes].flatMap(([above, path]) => {
    const held = poseHeld(source, sceneOf, above, changes, values);
    return held ? [{ above, path, ...held }] : [];
  });
}
/** What puts a scene's pose back as its file has it: every joint its exposed handles turn, those that inputs turn among them. */
function poseReverts(doc: SceneDocument, sceneOf: SceneOf, placement: Id, key: string): { path: Path; value: Value | undefined }[] {
  const node = doc.nodes[placement];
  const base = placedIn(doc, node);
  const source = base && sceneOf(base.file);
  const held = source && poseHeld(source, sceneOf, key.slice(0, -POSE.length), base.changes, base.values);
  if (!base || !held) return [];
  // By the change each is in, so that one holding two of them is written once.
  const left = new Map<string, ObjectChange>();
  const of = (at: string) => left.get(at) ?? left.set(at, structuredClone(base.changes![at]!)).get(at)!;
  for (const { key: at, channel } of held.joints) delete of(at)[channel];
  const values = { ...base.values };
  for (const { at, key: input } of held.settings) {
    if (!at) delete values[input];
    else {
      const change = of(at);
      delete change.values![input];
      if (!Object.keys(change.values!).length) delete change.values;
    }
  }
  const out: { path: Path; value: Value | undefined }[] = [...left].map(([at, change]) => {
    const w = changeWrite(node!.object!, at, Object.keys(change).some((k) => k !== "name") ? change : undefined);
    return { path: w.path, value: w.value as Value | undefined };
  });
  if (held.settings.some((s) => !s.at)) out.push({ path: `object:${node!.object!}/base/values`, value: values });
  return out;
}

/** What takes an object's change back, or one thing of it by the name `differences` gives it, or a whole pose by its key there; nothing where there is none. */
export function revertWrites(doc: SceneDocument, sceneOf: SceneOf, placement: Id, key: string, what?: string): { path: Path; value: Value | undefined }[] {
  if (isPose(key)) return poseReverts(doc, sceneOf, placement, key);
  const w = revertWrite(doc, placement, key, what);
  return w ? [{ path: w.path, value: w.value as Value | undefined }] : [];
}
function revertWrite(doc: SceneDocument, placement: Id, key: string, what?: string): { path: Path; value: ObjectChange | undefined } | null {
  const node = doc.nodes[placement];
  const change = placedIn(doc, node)?.changes?.[key];
  if (!change) return null;
  if (what === undefined) return changeWrite(node!.object!, key, undefined);
  const left = structuredClone(change);
  if ((CHANGE_CHANNELS as readonly string[]).includes(what)) delete left[what as ChangeChannel];
  else if (left.values) {
    delete left.values[what.startsWith("values.") ? what.slice("values.".length) : what];
    if (!Object.keys(left.values).length) delete left.values;
  }
  return changeWrite(node!.object!, key, Object.keys(left).some((k) => k !== "name") ? left : undefined);
}

/** An object inside a placed scene by the names to it, "Desk/Lamp/Bulb", the first a node's of this scene (which may have a / of its own). Null for none. */
export function insideNamed(doc: SceneDocument, sceneOf: SceneOf, names: string): { placement: Id; at: Reached } | null {
  for (let cut = names.indexOf("/"); cut > 0; cut = names.indexOf("/", cut + 1)) {
    const [head, rest] = [names.slice(0, cut), names.slice(cut + 1)];
    for (const node of Object.values(doc.nodes)) {
      if (node.name !== head && node.id !== head) continue;
      const base = placedIn(doc, node);
      const source = base && sceneOf(base.file);
      const at = source && reachable(source, sceneOf).find((r) => r.path === rest || r.key === rest);
      if (at) return { placement: node.id, at };
    }
  }
  return null;
}

/** One object a placement holds otherwise than its file does. */
export interface Difference {
  key: string;
  /** Its names, or what it was called when it was changed, once it is gone. */
  path: string;
  /** What of it the placement changed: "position", "Glow". */
  what: string[];
  /** Why some or all of it does nothing now. */
  idle?: string;
  /** Nothing of it can be shown: the object is gone, or handed out no more. */
  gone?: true;
}

/** Everything a placement of `source` changed, as a list to read. The turns and slides its scene's handles gave its joints are one thing, that scene's pose. */
export function differences(source: SceneDocument, sceneOf: SceneOf, changes: ObjectChanges | undefined, values?: Params): Difference[] {
  const poses = posesHeld(source, sceneOf, changes, values);
  const posed = (key: string, input: string) => poses.some((p) => p.settings.some((s) => s.at === key && s.key === input));
  // What is said of a pose isn't said again of the objects it is held in.
  const left = Object.entries(changes ?? {}).flatMap(([key, change]): [string, ObjectChange][] => {
    const rest: ObjectChange = { ...change };
    for (const p of poses) for (const j of p.joints) if (j.key === key) delete rest[j.channel];
    const own = Object.entries(change.values ?? {}).filter(([input]) => !posed(key, input));
    if (own.length) rest.values = Object.fromEntries(own);
    else delete rest.values;
    return Object.keys(rest).some((k) => k !== "name") ? [[key, rest]] : [];
  });
  const named = (key: string) => reach(source, sceneOf, key)?.exposed.name ?? key;
  const others = left.map(([key, change]): Difference => {
    const at = reach(source, sceneOf, key);
    const what = CHANGE_CHANNELS.flatMap((c) => (change[c] === undefined ? [] : c === "values" ? Object.keys(change.values!).map(valueSaid) : [c]));
    if (!at) return { key, path: change.name ?? key, what, gone: true, idle: "it isn't there any more, or isn't exposed: its place is kept, for if it comes back" };
    // Its own scene says what an input has the say of there.
    const idle = changesHere(at.doc, { [at.node.id]: change }).idle.map((i) => i.why);
    // A value names a setting its scene may have lost since.
    const placed = placedIn(at.doc, at.node);
    const inner = placed && change.values ? sceneOf(placed.file) : null;
    if (inner) for (const k of Object.keys(change.values!)) if (!inputOf(interfaceOf(inner), k) && !inner.asset?.exposed.some((e) => e.key === k)) idle.push(`it has no input ${k} any more`);
    return { key, path: at.path, what, ...(idle.length && { idle: idle.join("; ") }) };
  });
  return [...poses.map((p): Difference => ({ key: p.above + POSE, path: `${p.path}Pose`, what: [...p.joints.map((j) => named(j.key)), ...p.settings.map((s) => s.key)] })), ...others];
}

/** A name to expose an object under, from its own: without what parts names, and numbered where it is taken. */
export function freeExposedName(doc: SceneDocument, from: string, node?: Id): string {
  const stem = from.replaceAll(/[/|]+/g, " ").trim().slice(0, 90) || "Object";
  const taken = new Set(exposedObjects(doc).flatMap((e) => (e.node === node ? [] : [e.name])));
  let name = stem;
  for (let k = 2; taken.has(name); k++) name = `${stem} ${k}`;
  return name;
}

/**
 * What exposes nodes, or says more of ones exposed already: what is left out stays as it was, a new one goes by its
 * node's name, and an empty kind or sentence is none.
 */
export function exposeWrite(doc: SceneDocument, nodes: readonly { node: Id; name?: string; kind?: string; doc?: string }[]): { path: Path; value: Value } {
  const list = exposedObjects(doc).map((e) => ({ ...e }));
  for (const n of nodes) {
    const was = list.find((e) => e.node === n.node);
    const sofar = { ...doc, asset: { exposed: [], objects: list } };
    const e: ExposedObject = was ?? { node: n.node, name: "" };
    e.name = n.name?.trim() ?? (e.name || freeExposedName(sofar, doc.nodes[n.node]?.name ?? "", n.node));
    for (const k of ["kind", "doc"] as const) {
      if (n[k] === undefined) continue;
      if (n[k].trim()) e[k] = n[k].trim();
      else delete e[k];
    }
    if (!was) list.push(e);
  }
  const wrong = exposedProblem(list);
  if (wrong) throw new Error(wrong);
  return listWrite(doc, list);
}
/** What takes nodes off the list. What placements did to them stays on each, and says so. */
export const unexposeWrite = (doc: SceneDocument, nodes: readonly Id[]): { path: Path; value: Value | undefined } => listWrite(doc, exposedObjects(doc).filter((e) => !nodes.includes(e.node)));
/** A scene's published settings, inputs and exposed objects, or undefined once it has none of them: what leaves one list empty keeps the others. */
export const assetWith = (asset: SceneDocument["asset"]): SceneDocument["asset"] => (asset && (asset.exposed.length || asset.interface || asset.objects?.length) ? asset : undefined);
const listWrite = (doc: SceneDocument, list: ExposedObject[]) => {
  const value = list as unknown as Value;
  return doc.asset ? { path: "scene/asset/objects", value } : { path: "scene/asset", value: { exposed: [], objects: value } as Value };
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const numbers = (v: unknown, n: number) => v === undefined || (Array.isArray(v) && v.length === n && v.every(Number.isFinite));
const text = (v: unknown, most: number) => v === undefined || (typeof v === "string" && v.length <= most);
const isId = (v: unknown): v is string => typeof v === "string" && !!v && v.length <= 200 && !v.includes(INSIDE) && !v.includes("/");

/** What is wrong with a name to expose an object under, or null. */
export function exposedNameProblem(name: unknown): string | null {
  if (typeof name !== "string" || !name.trim() || name.length > 100 || name !== name.trim()) return "a name is some text, 100 letters at most";
  if (/[/|]/.test(name)) return `the name ${name} has a / or a |, which part the names of objects inside one another`;
  return null;
}

/** What is wrong with the list of objects a scene exposes, or null. One whose node has gone since is no such thing: it waits for it. */
export function exposedProblem(value: unknown): string | null {
  if (!Array.isArray(value) || value.length > 1000) return "the asset's exposed objects are malformed";
  const names = new Set<string>();
  const nodes = new Set<string>();
  for (const e of value as unknown[]) {
    if (!isRecord(e) || !isId(e.node) || !text(e.kind, 100) || !text(e.doc, 1000)) return "an exposed object of the asset is malformed";
    const wrong = exposedNameProblem(e.name);
    if (wrong) return `an exposed object of the asset is malformed: ${wrong}`;
    if (names.has(e.name as string)) return `the asset exposes two objects as ${e.name as string}`;
    if (nodes.has(e.node)) return `the asset exposes one object twice, the second time as ${e.name as string}`;
    names.add(e.name as string);
    nodes.add(e.node);
  }
  return null;
}

/** Whether a placement's changes are shaped as changes; what they name may be gone. */
export function changesAreWhole(value: unknown): value is ObjectChanges {
  if (!isRecord(value)) return false;
  const all = Object.entries(value);
  if (all.length > 5000) return false;
  return all.every(([key, c]) => {
    const ids = key.split(INSIDE);
    if (ids.length > DEEPEST || !ids.every(isId) || key in Object.prototype || !isRecord(c)) return false;
    if (Object.keys(c).some((k) => k !== "name" && !(CHANGE_CHANNELS as readonly string[]).includes(k))) return false;
    return text(c.name, 2000) && numbers(c.position, 3) && numbers(c.rotation, 4) && numbers(c.scale, 3) && (c.hidden === undefined || typeof c.hidden === "boolean") && (c.values === undefined || isRecord(c.values));
  });
}
