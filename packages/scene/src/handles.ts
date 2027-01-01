// IK handles: an object that, moved, brings the arm that carries it along, and, turned, aims what is at the arm's end. It is
// linked under the part it pulls, as any object is, and rides with it: where the joints stand is the pose, and the handle
// stands wherever they put it, whoever turned them. So a move of a handle never writes its own place. `writeHeld` turns it
// into the turns and slides of the joints, and since every edit goes through that (the gizmo, a typed value, a script, an agent), no
// tool needs a case for handles.
//
// A handle points the way a light or a camera does, along its own -Z (Max's axes): that is its aim. Moved, every joint above
// it may turn, and the aim is kept as far as they allow, with the turn about it after. Turned, only the joints at the wrist
// do: those nearest to it that turn it about nearly one place, which leaves the arms where they are.
//
// A joint that a published input turns is turned by setting that input, so a slider and a handle say the same. In a placed
// scene the input's value goes where the placement keeps values, and any other joint's turn among its changes (exposed.ts).
import { type Id, newId, type NodeHandle, type Quat, type SceneDocument, type SceneNode, subtree, type Transform, type Value, type Vec3 } from "./document.ts";
import { changeInsideWrite, changesHere, exposedAs, exposeWrite, giveInside, INSIDE, type ObjectChange, type ObjectChanges, placedIn, type SceneOf, valuePath } from "./exposed.ts";
import { type Axes, type IkAnswer, ikChain, ikPlace, ikPoint, isInput, type NodeChain, solveIk } from "./ik.ts";
import { initialValues, inputOf, type InputValues, inputValue, interfaceOf, type SceneInput, writerOf } from "./interface.ts";
import { axisToWorld, jointChannel, jointPath, jointPlace, ownAxis, quatTimes, turnAbout, writeTurned } from "./joints.ts";
import { type Change, type Path, peek, RECORD_TABLES, recordOf, write } from "./paths.ts";

type Write = { path: Path; value: Value | object | undefined };

/** What is wrong with a node's handle setting, or null. */
export function handleProblem(handle: unknown): string | null {
  if (!handle || typeof handle !== "object" || Array.isArray(handle)) return "is malformed";
  const { kind, joints } = handle as Record<string, unknown>;
  if (kind !== "ik") return `is of no known kind (${typeof kind === "string" ? kind : "none"}): "ik"`;
  if (joints !== undefined && !(Number.isInteger(joints) && (joints as number) >= 1)) return "turns a whole number of joints, one at least; left out, all that carry it";
  return null;
}

// ── One handle's joints ──────────────────────────────────────────────────────────────────────────────────────────────

const turns = (j: { from: number; to: number }) => j.to > j.from;
/**
 * The most joints a handle turns, the nearest to it: an answer's work grows with their cube, and a shared scene's room works
 * out what anyone moves there.
 */
const MOST_JOINTS = 48;
/** A chain in which only some joints turn; the others stay as the pose has them. */
const only = (chain: NodeChain, pose: Record<string, number>, keep: (key: string) => boolean): NodeChain => ({ ...chain, joints: chain.joints.map((j) => (keep(j.key) ? j : { ...j, from: pose[j.key]!, to: pose[j.key]! })) });

/** The joints a handle on a node turns, as `ikChain` has them, no more than it is set to; null where none that carries it can turn. */
export function handleChain(doc: SceneDocument, id: Id, options: { values?: Record<string, unknown>; placed?: boolean; after?: Record<string, number> } = {}, handle: NodeHandle | undefined = doc.nodes[id]?.handle): NodeChain | null {
  const chain = ikChain(doc, id, options);
  const free = chain.joints.filter(turns).map((j) => j.key);
  if (!free.length) return null;
  const most = Math.min(handle?.joints ?? MOST_JOINTS, MOST_JOINTS);
  if (most >= free.length) return chain;
  const near = new Set(free.slice(-most));
  return only(chain, chain.pose, (key) => near.has(key));
}

/** How near one place the wrist's joints all turn the handle, as a share of the arm's length. */
const WRIST = 0.15;
/**
 * The joints that aim the handle: from it up, those that turn it about nearly one place. The first that turns it at all is
 * one wherever it stands, so an arm with no wrist bends its last joint; one that only carries it along (an arm held level by
 * parallel bars) is none, and nor is anything past it. One that slides turns nothing: it is passed over.
 */
export function aimingJoints(chain: NodeChain, pose: Record<string, number> = chain.pose): string[] {
  const now = ikPlace(chain, pose);
  const length = chain.links.slice(chain.links.findIndex((l) => l.joint !== undefined) + 1).reduce((sum, l) => sum + Math.hypot(...l.position), 0) || 1;
  /** Up to and with the link a joint first turns: where its axis stands. */
  const pivotOf = (j: number) => ({ ...chain, links: chain.links.slice(0, chain.links.findIndex((l) => l.joint === j) + 1) });
  const out: string[] = [];
  let wrist: NodeChain | null = null;
  for (let k = chain.joints.length - 1; k >= 0 && out.length < 3; k--) {
    const j = chain.joints[k]!;
    if (!turns(j) || !chain.links.some((l) => l.joint === k && !l.slides)) continue;
    // A little of its way, towards the side it has more of.
    const value = pose[j.key]!;
    const step = Number.isFinite(j.to - j.from) ? (j.to - j.from) / 200 : 0.5;
    const near = { ...pose, [j.key]: value + (j.to - value >= value - j.from ? step : -step) };
    const there = ikPlace(chain, near);
    const turned = Math.hypot(...there.axes.flatMap((a, i) => a.map((v, n) => v - now.axes[i]![n]!))) / Math.SQRT2;
    const moved = (of: NodeChain) => Math.hypot(...ikPlace(of, near).at.map((v, i) => v - ikPlace(of, pose).at[i]!));
    if (turned < 1e-6) break;
    if (wrist && Math.min(moved(chain), moved(wrist)) > WRIST * length * turned) break;
    wrist ??= pivotOf(k);
    out.push(j.key);
  }
  return out;
}

/**
 * Where a handle on a part stands best, in the part's own space: the wrist, where the joints that aim it meet. There the two
 * ways to use it are apart: turning it doesn't carry it off, and moving it leaves what aims it free to hold the aim. Null
 * where fewer than two joints would move it there (an arm with no wrist): it belongs at the far end of the part.
 */
export function wristPlace(doc: SceneDocument, part: Id): Vec3 | null {
  const chain = handleChain(doc, part, {}, undefined);
  if (!chain) return null;
  const { pose } = chain;
  const now = ikPlace(chain, pose);
  const aims = aimingJoints(chain);
  const nudged = (key: string) => {
    const { from, to } = chain.joints.find((j) => j.key === key)!;
    return { ...pose, [key]: pose[key]! + (to - pose[key]! >= pose[key]! - from ? 1 : -1) * (Number.isFinite(to - from) ? (to - from) / 200 : 0.5) };
  };
  const goes = (own: Vec3, key: string) => Math.hypot(...ikPoint(chain, nudged(key), own).map((v, i) => v - ikPoint(chain, pose, own)[i]!));
  // Each of their pivots, as a point of the part: a scaled part's axes are as long as its scale.
  const origin = now.at;
  const sides = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((v) => ikPoint(chain, pose, v).map((x, i) => x - origin[i]!));
  const pivots = aims.map((key) => {
    const j = chain.joints.findIndex((o) => o.key === key);
    const at = ikPlace({ ...chain, links: chain.links.slice(0, chain.links.findIndex((l) => l.joint === j) + 1) }, pose).at.map((v, i) => v - origin[i]!);
    return sides.map((s) => s.reduce((sum, v, i) => sum + v * at[i]!, 0) / (s.reduce((sum, v) => sum + v * v, 0) || 1)) as Vec3;
  });
  const steady = pivots.map((p) => aims.reduce((sum, key) => sum + goes(p, key), 0));
  const best = pivots[steady.indexOf(Math.min(...steady))];
  if (!best) return null;
  const length = chain.links.reduce((sum, l) => sum + Math.hypot(...l.position), 0) || 1;
  const arms = chain.joints.filter((j) => turns(j) && !aims.includes(j.key) && goes(best, j.key) > 1e-6 * length);
  return arms.length >= 2 ? best : null;
}

/** The parts a handle turns, by their nodes, the nearest first: moved, and turned. An input that turns several is told by the first of them. */
export function handleParts(chain: NodeChain): { moved: Id[]; turned: Id[] } {
  const partOf = (key: string) => chain.nodes[chain.links.findIndex((l) => l.joint !== undefined && chain.joints[l.joint]!.key === key)]!;
  const moved = chain.joints.filter(turns).map((j) => partOf(j.key)).reverse();
  return { moved, turned: aimingJoints(chain).map(partOf) };
}
const listed = (names: readonly string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
/** What a handle does, in a sentence. */
export function handleSays(doc: SceneDocument, chain: NodeChain): string {
  const { moved, turned } = handleParts(chain);
  const named = (ids: Id[]) => listed(ids.map((id) => doc.nodes[id]?.name ?? id));
  const moves = `Move it, and ${named(moved)} ${moved.length > 1 ? "follow" : "follows"}`;
  return turned.length ? `${moves}, the end still pointing the same way where they can. Rotate it, and only ${named(turned)} ${turned.length > 1 ? "turn" : "turns"}.` : `${moves}. Nothing that carries it turns.`;
}

/** The way a direction is turned by the shortest turn to another, both one long. */
function shortestTurn(from: Vec3, to: Vec3): Quat {
  const dot = from.reduce((sum, v, k) => sum + v * to[k]!, 0);
  if (dot < -1 + 1e-9) return Math.abs(from[0]) < 0.9 ? turnAbout([1, 0, 0], 180) : turnAbout([0, 0, 1], 180);
  const [a, b, c] = from, [x, y, z] = to;
  const q = [b * z - c * y, c * x - a * z, a * y - b * x, 1 + dot];
  const size = Math.hypot(...q);
  return q.map((v) => v / size) as Quat;
}
/** A node's own turn under one above it, as if nothing on the way were scaled. */
function turnUnder(doc: SceneDocument, node: SceneNode, above: Id): Quat {
  let q: Quat = node.transform.rotation;
  for (let n = node.parent ? doc.nodes[node.parent] : undefined; n && n.id !== above; n = n.parent ? doc.nodes[n.parent] : undefined) q = quatTimes(n.transform.rotation, q);
  return q;
}
export interface NewHandle {
  /** Its name; "<part> Handle" unless given. */
  name?: string;
  /** How many joints it turns, counted from it; all that carry the part unless given. */
  joints?: number;
  /** Where it stands, in the part's own space. */
  at?: Vec3;
  /** The far end of the part, in its own space: where it stands on a part that reaches well past its last joints (an arm with no hand), and the way it points where nothing else says. */
  tip?: Vec3;
}
/**
 * An IK handle for a part: a Point linked under it, at its wrist and pointing the way the one light or camera it carries
 * does, exposed so that it is there too where this scene is placed. Throws where nothing that carries the part can turn.
 */
export function newHandle(doc: SceneDocument, part: Id, { name, joints, at, tip }: NewHandle = {}): { id: Id; writes: Write[] } {
  const on = doc.nodes[part]!;
  const chain = handleChain(doc, part, {}, { kind: "ik" });
  if (!chain) throw new Error(`Nothing that carries ${on.name} has a joint that can move: give the parts that should turn or slide one first (Hierarchy, Rotational Joint or Sliding Joint).`);
  const length = chain.links.slice(chain.links.findIndex((l) => l.joint !== undefined) + 1).reduce((sum, l) => sum + Math.hypot(...l.position), 0);
  const wrist = at ? null : wristPlace(doc, part);
  const from = (a: Vec3, b: Vec3) => Math.hypot(...a.map((v, k) => v - b[k]!));
  if (!at && !wrist && !tip) throw new Error(`${on.name} ends with no wrist to stand at: say where on it, in its own frame, with \`at\` (the far end of an arm).`);
  const position = at ?? (wrist && !(tip && from(tip, wrist) > length / 3) ? wrist : (tip ?? wrist ?? [0, 0, 0]));
  const aims = subtree(doc, part).filter((n) => ["light", "camera"].includes(doc.objects[n.object ?? ""]?.base.kind ?? ""));
  const start: Vec3 = tip && from(tip, position) < 1e-6 ? [0, 0, 0] : position;
  const reach = tip ? from(tip, start) : 0;
  // One on a part that slides points the way it comes out.
  const slides = on.joint?.kind === "slide" ? on.joint : null;
  const out = slides && Math.sign((slides.to ?? 1) + (slides.from ?? 0)) < 0 ? -1 : 1;
  const rotation = slides && !aims.length ? shortestTurn(HANDLE_AIM, axisToWorld(ownAxis(slides, on.transform.rotation)).map((v) => v * out) as Vec3) : aims.length === 1 && aims[0]!.id !== part ? turnUnder(doc, aims[0]!, part) : reach > 1e-9 ? shortestTurn(HANDLE_AIM, tip!.map((v, k) => (v - start[k]!) / reach) as Vec3) : ([0, 0, 0, 1] as Quat);
  const id = newId(), object = newId();
  const taken = new Set(Object.values(doc.nodes).map((n) => n.name));
  const stem = name?.trim() || `${on.name} Handle`;
  let own = stem;
  for (let k = 2; !name?.trim() && taken.has(own); k++) own = `${stem} ${k}`;
  const node: SceneNode = { id, name: own, parent: part, transform: { position: [...position], rotation, scale: [1, 1, 1] }, object, layer: on.layer, wireColor: on.wireColor, handle: { kind: "ik", ...(joints !== undefined && { joints }) } };
  const wrong = handleProblem(node.handle);
  if (wrong) throw new Error(`An IK handle ${wrong}.`);
  return {
    id,
    writes: [
      { path: `object:${object}`, value: { id: object, base: { kind: "helper", type: "point", params: { size: Number((length / 10 || 1).toPrecision(2)) } }, modifiers: [] } },
      { path: `node:${id}`, value: node },
      exposeWrite({ ...doc, nodes: { ...doc.nodes, [id]: node } }, [{ node: id, kind: "IK handle" }]),
    ],
  };
}

/** Where a handle is asked to be, in the space of the scene it is in: its place, where its axes point, or both; what is left out is kept as far as may be. */
export interface PullTo {
  at?: Vec3;
  axes?: Axes;
}
export interface PullOptions {
  /** In a drag, the pose and the turn it began with: kept to, so what a limit pushed away comes back. */
  rest?: Record<string, number>;
  kept?: Axes;
  /** As `IkAsk` has them. */
  most?: number;
  search?: boolean;
}
/** The way a handle points, in its own axes (three's, Y up). */
export const HANDLE_AIM: Vec3 = [0, -1, 0];
/** The joints' values that bring a handle to a place, or as near as they go. */
export function pullTo(chain: NodeChain, { at, axes }: PullTo, { kept, ...how }: PullOptions = {}): IkAnswer {
  const now = ikPlace(chain, chain.pose);
  const ask = { pose: chain.pose, target: at ?? now.at, turned: axes ?? kept ?? now.axes, facing: HANDLE_AIM, ...how };
  if (at) return solveIk(chain, ask);
  const aims = aimingJoints(chain);
  return solveIk(only(chain, chain.pose, (key) => aims.includes(key)), { ...ask, aimOnly: true });
}

// ── In the open scene, or in one it places ───────────────────────────────────────────────────────────────────────────

/** A handle that can be pulled, wherever it is. */
export interface Pulling {
  /** The scene it is in, as it stands there: its placement's values and changes written. */
  scene: SceneDocument;
  node: SceneNode;
  chain: NodeChain;
  /** What turns the joints to these values, in the open scene. */
  writes(values: Record<string, number>): Write[];
}

/** A scene as a placement of it has it: its inputs at the values given, and what is changed of its objects. Only what differs is copied. */
export function sceneAsPlaced(doc: SceneDocument, { values = {}, changes }: { values?: Record<string, unknown>; changes?: ObjectChanges }): { doc: SceneDocument; values: InputValues } {
  const copy: SceneDocument = { ...doc };
  const own = new Set<string>();
  const put = (path: Path, value: Value) => {
    const of = recordOf(path);
    if (!of) return;
    const table = RECORD_TABLES[of.kind];
    if (!own.has(table)) copy[table] = { ...copy[table] } as never;
    const record = (copy[table] as Record<string, object> | undefined)?.[of.id];
    if (!record) return;
    if (!own.has(path.split("/", 1)[0]!)) (copy[table] as Record<string, object>)[of.id] = structuredClone(record);
    own.add(table).add(path.split("/", 1)[0]!);
    // The first value given to a scene it places.
    const base = of.kind === "object" && path.includes("/base/values/") ? copy.objects[of.id]!.base : null;
    if (base?.kind === "scene") base.values ??= {};
    try {
      write(copy, path, value);
    } catch {
      // What the scene no longer has is said by interfaceNotes.
    }
  };
  const of = interfaceOf(doc);
  const all = initialValues(of);
  for (const i of of.inputs) {
    if (i.type === "trigger") continue;
    all[i.key] = inputValue(i, values[i.key]) ?? all[i.key]!;
    writerOf(doc, i)(all[i.key]!, put);
  }
  for (const e of doc.asset?.exposed ?? []) if (Object.hasOwn(values, e.key)) put(e.path, values[e.key] as Value);
  const { writes, inside } = changesHere(doc, changes);
  for (const [path, value] of writes) put(path, value);
  for (const [id, given] of inside) {
    copy.nodes = { ...copy.nodes, [id]: { ...copy.nodes[id]! } };
    copy.objects = { ...copy.objects };
    giveInside(copy, id, given);
  }
  return { doc: copy, values: all };
}

/** A scene on the way to an object inside placements, and the node of it that is next. */
interface Level {
  /** As its file has it, and as it stands. */
  file: SceneDocument;
  doc: SceneDocument;
  values: InputValues;
  node: Id;
}
/** The scenes an id goes through ("<placement>|<lamp>|<handle>"), from the open one; null where one isn't there, or isn't handed out. */
function levelsTo(doc: SceneDocument, sceneOf: SceneOf | undefined, id: string): Level[] | null {
  const ids = id.split(INSIDE);
  const out: Level[] = [{ file: doc, doc, values: {}, node: ids[0]! }];
  for (const next of ids.slice(1)) {
    const at = out.at(-1)!;
    const base = placedIn(at.doc, at.doc.nodes[at.node]);
    const file = base && sceneOf?.(base.file);
    if (!file || !exposedAs(file, next)) return null;
    out.push({ file, ...sceneAsPlaced(file, base), node: next });
  }
  return Object.hasOwn(out.at(-1)!.doc.nodes, out.at(-1)!.node) ? out : null;
}

/** The scenes an id goes through, from the open one, each as it stands there, with the node of it the next is placed by, and last the object's own; null where it isn't there. */
export const scenesTo = (doc: SceneDocument, sceneOf: SceneOf | undefined, id: string): { doc: SceneDocument; node: Id }[] | null => levelsTo(doc, sceneOf, id)?.map(({ doc, node }) => ({ doc, node })) ?? null;

/** How a placed scene's input is set from outside: between which values, and what sets it. */
interface Route {
  from: number;
  to: number;
  set(value: number, out: Settings): void;
}
interface Settings {
  /** The open scene's own inputs, the placement's values, and its changes by their keys. */
  inputs: InputValues;
  values: InputValues;
  changes: Record<string, ObjectChange>;
}
/** An outer input that says an inner one's value, as numbers there and back; null where it isn't a number for a number. */
function through(input: SceneInput, path: Path): { at: number[]; is: number[] } | null {
  const drive = input.type === "number" ? input.drives?.find((d) => "path" in d && d.path === path) : undefined;
  if (!drive || !("path" in drive) || drive.hold) return null;
  const [min, max] = [input.min ?? -1e9, input.max ?? 1e9];
  if (!drive.stops?.length) return { at: [min, max], is: [min, max] };
  const at = drive.stops.map((s) => s.at as number);
  const is = drive.stops.map((s) => s.value as number);
  const way = Math.sign(is.at(-1)! - is[0]!);
  return way && is.every((v, k) => typeof v === "number" && (!k || (v - is[k - 1]!) * way > 0)) ? { at, is } : null;
}
const along = (from: number[], to: number[], v: number): number => {
  let k = 1;
  while (k < from.length - 1 && (from.at(-1)! > from[0]! ? v > from[k]! : v < from[k]!)) k++;
  const x = Math.min(1, Math.max(0, (v - from[k - 1]!) / (from[k]! - from[k - 1]!)));
  return to[k - 1]! + (to[k]! - to[k - 1]!) * x;
};
function routeOf(levels: Level[], level: number, key: string): Route | null {
  if (level === 0) return { from: -Infinity, to: Infinity, set: (v, out) => void (out.inputs[key] = v) };
  const outer = levels[level - 1]!;
  const path = valuePath(outer.file.nodes[outer.node]!, key);
  const by = interfaceOf(outer.file).inputs.find((i) => i.drives?.some((d) => "path" in d && d.path === path));
  if (!by) {
    const at = levels.slice(1, level).map((l) => l.node).join(INSIDE);
    return { from: -Infinity, to: Infinity, set: (v, out) => void (at ? ((out.changes[at] ??= {}).values = { ...out.changes[at]!.values, [key]: v }) : (out.values[key] = v)) };
  }
  // Said by an input of the scene outside it: that one is set, and this one follows.
  const table = through(by, path);
  const route = table && routeOf(levels, level - 1, by.key);
  if (!route) return null;
  const ends = [Math.max(route.from, by.min ?? -Infinity, table.at[0]!), Math.min(route.to, by.max ?? Infinity, table.at.at(-1)!)].map((v) => along(table.at, table.is, v));
  return { from: Math.min(...ends), to: Math.max(...ends), set: (v, out) => route.set(along(table.is, table.at, v), out) };
}

const near = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** What brings joints of a document to these values: each input's own writes, and the turn or the slide of every other. */
function turning(doc: SceneDocument, sets: NodeChain["sets"], values: Record<string, number>): Write[] {
  return Object.entries(values).flatMap(([key, v]): Write[] => {
    const to = sets[key]!;
    if (isInput(to)) return inputWrites(doc, to.input, v);
    const joint = doc.nodes[to.node]?.joint;
    return joint ? [{ path: jointPath(to.node, joint), value: jointPlace(joint, v) }] : [];
  });
}
function inputWrites(doc: SceneDocument, key: string, value: Value): Write[] {
  const input = inputOf(interfaceOf(doc), key);
  const now = input && inputValue(input, value);
  const out: Write[] = [];
  if (now !== undefined) writerOf(doc, { ...input!, drives: input!.drives?.filter((d) => "path" in d) })(now, (path, v) => peek(doc, path.split("/", 1)[0]!) !== undefined && !near(peek(doc, path), v) && out.push({ path, value: v }));
  return out;
}

/**
 * A handle by its id, a node's or one inside placements ("<placement>|<handle>"); null for what is none, or one no joint
 * carries. `after`: the values a drag last gave, for joints that go round and round.
 */
export function pullingOf(doc: SceneDocument, sceneOf: SceneOf | undefined, id: string, after: Record<string, number> = {}): Pulling | null {
  if (!id.includes(INSIDE)) {
    const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id]! : undefined;
    const chain = node?.handle ? handleChain(doc, id, { after }) : null;
    return chain && { scene: doc, node: node!, chain, writes: (values) => turning(doc, chain.sets, values) };
  }
  const levels = levelsTo(doc, sceneOf, id);
  const last = levels?.at(-1);
  const node = last?.doc.nodes[last.node];
  if (!levels || !last || !node?.handle) return null;
  const chain = handleChain(last.doc, last.node, { values: last.values, placed: true, after });
  if (!chain) return null;
  const routes = new Map<string, Route>();
  // What can't be set from here stays as it is.
  chain.joints = chain.joints.map((j) => {
    const set = chain.sets[j.key]!;
    if (!isInput(set)) return j;
    const route = routeOf(levels, levels.length - 1, set.input);
    const value = chain.pose[j.key]!;
    if (route) routes.set(j.key, route);
    return route ? { ...j, from: Math.min(value, Math.max(j.from, route.from)), to: Math.max(value, Math.min(j.to, route.to)) } : { ...j, from: value, to: value };
  });
  if (!chain.joints.some(turns)) return null;
  const [placement, ...within] = id.split(INSIDE);
  const above = within.slice(0, -1).map((k) => k + INSIDE).join("");
  return {
    scene: last.doc,
    node,
    chain,
    writes(values) {
      const out: Settings = { inputs: {}, values: {}, changes: {} };
      for (const [key, v] of Object.entries(values)) {
        const set = chain.sets[key]!;
        const joint = chain.joints.find((j) => j.key === key)!;
        if (!turns(joint)) continue;
        if (isInput(set)) routes.get(key)!.set(v, out);
        else {
          const own = last.doc.nodes[set.node]!.joint!;
          out.changes[above + set.node] = { [jointChannel(own)]: jointPlace(own, v) };
        }
      }
      const made = Object.entries(out.inputs).flatMap(([key, v]) => inputWrites(doc, key, v));
      const object = doc.nodes[placement!]!.object!;
      const base = placedIn(doc, doc.nodes[placement!])!;
      if (Object.keys(out.values).length && !near({ ...base.values, ...out.values }, base.values)) made.push({ path: `object:${object}/base/values`, value: { ...base.values, ...out.values } });
      for (const [key, change] of Object.entries(out.changes)) {
        const w = changeInsideWrite(doc, sceneOf!, placement!, key, change);
        if (w) made.push({ path: w.path, value: w.value });
      }
      return made;
    },
  };
}

// ── Any edit of a handle's place ─────────────────────────────────────────────────────────────────────────────────────

const apart = (a: readonly number[], b: readonly number[]) => Math.max(...a.map((v, k) => Math.abs(v - b[k]!)));
/**
 * What an edit that puts a handle somewhere else under its part comes to: the joints turned so that it stands there, and
 * whatever else was written of it. Null where the place isn't changed, or where nothing can turn: then it is any object.
 */
export function pulledBy(pulling: Pulling, to: Partial<Transform>): Record<string, number> | null {
  const was = pulling.node.transform;
  const moved = to.position && apart(to.position, was.position) > 1e-9 * Math.max(1, ...was.position.map(Math.abs));
  const sign = to.rotation && to.rotation.reduce((sum, v, k) => sum + v * was.rotation[k]!, 0) < 0 ? -1 : 1;
  const turned = to.rotation && apart(to.rotation, was.rotation.map((v) => v * sign)) > 1e-7;
  if (!moved && !turned) return null;
  const { chain } = pulling;
  const there = ikPlace(chain, chain.pose, { position: to.position ?? was.position, rotation: to.rotation ?? was.rotation });
  return pullTo(chain, { ...(moved && { at: there.at }), ...(turned && { axes: there.axes }) }, { search: true }).values;
}

const PLACE = /^node:([^/|]+)\/transform(?:\/(position|rotation))?$/;
const isPlace = (v: unknown): v is Transform => !!v && typeof v === "object" && !Array.isArray(v) && ["position", "rotation", "scale"].every((k) => Array.isArray((v as Record<string, unknown>)[k]));
/**
 * An edit written with all a joint has it bring: every change made, the edit's own first. One that moves or turns a handle
 * is written as what it does to the joints.
 */
export function writeHeld(doc: SceneDocument, path: Path, value: unknown): Change[] {
  const [, id, channel] = PLACE.exec(path) ?? [];
  const node = id !== undefined && Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
  if (node?.handle && (channel ? Array.isArray(value) : isPlace(value))) {
    const to = (channel ? { [channel]: value } : value) as Partial<Transform>;
    const pulling = pullingOf(doc, undefined, id!);
    const values = pulling && pulledBy(pulling, to);
    if (values) {
      const scale = !channel && apart(to.scale!, node.transform.scale) > 0 ? [{ path: `node:${id}/transform/scale`, value: to.scale! }] : [];
      return [...pulling.writes(values), ...scale].flatMap((w) => writeTurned(doc, w.path, w.value));
    }
  }
  return writeTurned(doc, path, value);
}
