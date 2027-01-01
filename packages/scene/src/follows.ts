// Things that follow a point: a node that stands where another object's pivot is, turned as it is, and goes where it goes. The
// point can be a Point helper, any node, or what a placed scene hands out ("<placement>|<socket>"): a plug in a wall, a cup on
// a tray, the end of a cable. A point's direction is its own Z (Max's), the way a socket faces and the way a lead leaves it.
//
// The node's own transform stays the truth of where it is drawn: following writes it, and is written again when the point
// moves. So a reader that knows nothing of following still shows it in its last place, and a point that has gone leaves what
// stood on it where it was. Plain numbers, no three.js.
import { type Id, METRES_PER, type NodeFollows, type Quat, type SceneDocument, type SceneNode, type Transform, unitsOf, type Vec3 } from "./document.ts";
import { exposedAs, INSIDE, placedIn, type SceneOf } from "./exposed.ts";
import { scenesTo } from "./handles.ts";
import type { Path } from "./paths.ts";

type Write = { path: Path; value: Transform["position"] | Transform["rotation"] | Pick<Transform, "position" | "rotation"> | NodeFollows | undefined };

/** A place, a turn and a size in the world: 16 numbers by columns, as three.js keeps them. */
export type Matrix = number[];

const STILL = (): Matrix => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function matrixOf({ position: [px, py, pz], rotation: [x, y, z, w], scale: [sx, sy, sz] }: Transform): Matrix {
  return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + w * z) * sx, 2 * (x * z - w * y) * sx, 0, 2 * (x * y - w * z) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + w * x) * sy, 0, 2 * (x * z + w * y) * sz, 2 * (y * z - w * x) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, px, py, pz, 1];
}
export function matrixTimes(a: ArrayLike<number>, b: ArrayLike<number>): Matrix {
  const out = STILL();
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r]! * b[c * 4]! + a[r + 4]! * b[c * 4 + 1]! + a[r + 8]! * b[c * 4 + 2]! + a[r + 12]! * b[c * 4 + 3]!;
  return out;
}
/** The way back through a place; null for one flattened to nothing. */
export function matrixBack(m: ArrayLike<number>): Matrix | null {
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[4]!, m[8]!, m[1]!, m[5]!, m[9]!, m[2]!, m[6]!, m[10]!];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!(Math.abs(det) > 1e-30)) return null;
  const n = [(e * i - f * h) / det, (f * g - d * i) / det, (d * h - e * g) / det, (c * h - b * i) / det, (a * i - c * g) / det, (b * g - a * h) / det, (b * f - c * e) / det, (c * d - a * f) / det, (a * e - b * d) / det];
  const [x, y, z] = [m[12]!, m[13]!, m[14]!];
  return [n[0]!, n[1]!, n[2]!, 0, n[3]!, n[4]!, n[5]!, 0, n[6]!, n[7]!, n[8]!, 0, -(n[0]! * x + n[3]! * y + n[6]! * z), -(n[1]! * x + n[4]! * y + n[7]! * z), -(n[2]! * x + n[5]! * y + n[8]! * z), 1];
}
export const matrixPoint = (m: ArrayLike<number>, [x, y, z]: readonly number[]): Vec3 => [m[0]! * x! + m[4]! * y! + m[8]! * z! + m[12]!, m[1]! * x! + m[5]! * y! + m[9]! * z! + m[13]!, m[2]! * x! + m[6]! * y! + m[10]! * z! + m[14]!];
/** The turn of a place without its size, a mirrored one's told by its X: three.js's way (MIT, THIRD-PARTY-NOTICES.md). */
export function matrixTurn(m: ArrayLike<number>): Quat {
  const long = (k: number) => Math.sqrt(m[k]! ** 2 + m[k + 1]! ** 2 + m[k + 2]! ** 2) || 1;
  const det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
  const [sx, sy, sz] = [long(0) * (det < 0 ? -1 : 1), long(4), long(8)];
  const [a, d, g, b, e, h, c, f, i] = [m[0]! / sx, m[1]! / sx, m[2]! / sx, m[4]! / sy, m[5]! / sy, m[6]! / sy, m[8]! / sz, m[9]! / sz, m[10]! / sz];
  const trace = a + e + i;
  let q: Quat;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = [(h - f) * s, (c - g) * s, (d - b) * s, 0.25 / s];
  } else if (a > e && a > i) {
    const s = 2 * Math.sqrt(1 + a - e - i);
    q = [0.25 * s, (b + d) / s, (c + g) / s, (h - f) / s];
  } else if (e > i) {
    const s = 2 * Math.sqrt(1 + e - a - i);
    q = [(b + d) / s, 0.25 * s, (f + h) / s, (c - g) / s];
  } else {
    const s = 2 * Math.sqrt(1 + i - a - e);
    q = [(c + g) / s, (f + h) / s, 0.25 * s, (d - b) / s];
  }
  return q;
}
const placed = (position: Vec3, rotation: Quat): Matrix => matrixOf({ position, rotation, scale: [1, 1, 1] });

/** A node's place in its scene, from the transforms up its parents. */
export function worldMatrix(doc: SceneDocument, id: Id): Matrix {
  let m = STILL();
  for (let n: SceneNode | undefined = doc.nodes[id], k = 0; n && k < 256; n = n.parent ? doc.nodes[n.parent] : undefined, k++) m = matrixTimes(matrixOf(n.transform), m);
  return m;
}

/** Max's object offset (Z up) as the node's own axes have it (Y up). */
const offsetOf = ({ position: [x, y, z], rotation: [a, b, c, w], scale: [i, j, k] }: Transform): Transform => ({ position: [x, z, -y], rotation: [a, c, -b, w], scale: [i, k, j] });

/**
 * Where a point is, in the scene's world and unit: a node by its id, or one a placed scene hands out by the ids on the way to
 * it. `gone` when it isn't there, or no longer handed out; `waiting` while a scene on the way hasn't come.
 */
export function pointMatrix(doc: SceneDocument, sceneOf: SceneOf | undefined, point: string): Matrix | "gone" | "waiting" {
  const first = point.split(INSIDE, 1)[0]!;
  if (!Object.hasOwn(doc.nodes, first)) return "gone";
  if (first === point) return worldMatrix(doc, first);
  const levels = scenesTo(doc, sceneOf, point);
  if (!levels) return missingFile(doc, sceneOf, point) ? "waiting" : "gone";
  let m = STILL();
  levels.forEach((level, i) => {
    // A scene inside stands as its placement has it, with what follows in it where that takes it: as it is, where two files place each other.
    const file = i ? placedIn(levels[i - 1]!.doc, levels[i - 1]!.doc.nodes[levels[i - 1]!.node])?.file : undefined;
    const own = file !== undefined && !entered.has(file) ? within(file, () => followed(level.doc, sceneOf)) : level.doc;
    const last = i === levels.length - 1;
    const node = own.nodes[level.node]!;
    let at = worldMatrix(own, level.node);
    if (!last && node.objectOffset) at = matrixTimes(at, matrixOf(offsetOf(node.objectOffset)));
    // Metres between one scene and the next: a scene is placed by its real size.
    const k = METRES_PER[unitsOf(own)] / METRES_PER[unitsOf(doc)];
    at = at.map((v, c) => (c > 11 && c < 15 ? v * k : v));
    m = matrixTimes(m, at);
  });
  return m;
}
/** The files of the placed scenes whose followers are being worked out, each inside the last. */
const entered = new Set<string>();
function within<T>(file: string, work: () => T): T {
  entered.add(file);
  try {
    return work();
  } finally {
    entered.delete(file);
  }
}
/** Whether a scene on the way to a point can't be read yet, rather than not having it. */
function missingFile(doc: SceneDocument, sceneOf: SceneOf | undefined, point: string): boolean {
  const ids = point.split(INSIDE);
  for (let k = 1; k < ids.length; k++) {
    const levels = k === 1 ? [{ doc, node: ids[0]! }] : scenesTo(doc, sceneOf, ids.slice(0, k).join(INSIDE));
    const at = levels?.at(-1);
    if (!at) return false;
    const base = placedIn(at.doc, at.doc.nodes[at.node]);
    if (!base) return false;
    const file = sceneOf?.(base.file);
    if (!file) return true;
    if (!exposedAs(file, ids[k]!)) return false;
  }
  return false;
}

/** A point's name for a person: the node's, or "Desk/Socket" for one inside. */
export function pointName(doc: SceneDocument, sceneOf: SceneOf | undefined, point: string): string {
  const ids = point.split(INSIDE);
  const names = [Object.hasOwn(doc.nodes, ids[0]!) ? doc.nodes[ids[0]!]!.name : ids[0]!];
  for (let k = 1; k < ids.length; k++) {
    const at = scenesTo(doc, sceneOf, ids.slice(0, k).join(INSIDE))?.at(-1);
    const base = at && placedIn(at.doc, at.doc.nodes[at.node]);
    const file = base && sceneOf?.(base.file);
    names.push((file && exposedAs(file, ids[k]!)?.name) || ids[k]!);
  }
  return names.join("/");
}

/** The nodes that follow something. */
export const followers = (doc: SceneDocument): SceneNode[] => Object.values(doc.nodes).filter((n) => n.follows);

/** The nodes a node's place hangs on: itself and its parents, and what any of them stands on, each once. `stop` answers one of them. */
function carriedBy(doc: SceneDocument, id: Id, stop: (id: Id) => boolean, extra?: { id: Id; point: string }): Id | null {
  const seen = new Set<Id>();
  const ask: Id[] = [id];
  while (ask.length) {
    for (let n: SceneNode | undefined = Object.hasOwn(doc.nodes, ask.at(-1)!) ? doc.nodes[ask.pop()!] : void ask.pop(); n && !seen.has(n.id); n = n.parent ? doc.nodes[n.parent] : undefined) {
      if (stop(n.id)) return n.id;
      seen.add(n.id);
      const on = extra?.id === n.id ? extra.point : n.follows?.point;
      if (on) ask.push(on.split(INSIDE, 1)[0]!);
    }
  }
  return null;
}

/** Whether a node goes where one of these goes: linked under it, or standing on a point it carries. */
export const goesWith = (doc: SceneDocument, id: Id, others: ReadonlySet<Id>): boolean => carriedBy(doc, id, (n) => n !== id && others.has(n)) !== null;

/** Why a node can't stand on a point, or null when it can. */
export function followRefusal(doc: SceneDocument, id: Id, point: string): string | null {
  const first = point.split(INSIDE, 1)[0]!;
  const [node, on] = [doc.nodes[id], doc.nodes[first]];
  if (!node || !on) return "that isn't in the scene";
  if (first === id) return `${node.name} can't follow ${point === first ? "itself" : "a point of its own"}`;
  if (node.handle) return `${node.name} is an IK handle, which stands where its joints put it`;
  if (carriedBy(doc, first, (n) => n === id)) return `${node.name} and ${on.name} would follow each other: ${on.name} already goes where ${node.name} goes`;
  return null;
}

/** Why a node can't be linked under another, or null when it can: that one goes where the node goes, by a point it stands on. Linked under its own child is another matter. */
export function linkRefusal(doc: SceneDocument, id: Id, parent: Id | null): string | null {
  const [node, over] = [doc.nodes[id], doc.nodes[parent ?? ""]];
  if (!node || !over || !carriedBy(doc, over.id, (n) => n === id)) return null;
  return `${node.name} and ${over.name} would follow each other: ${over.name} already goes where ${node.name} goes`;
}

/** Two nodes that follow each other in a document, by name; null when none do. Each node is walked once: a room asks at every write. */
export function followLoop(doc: SceneDocument): [string, string] | null {
  const done = new Set<Id>(), open = new Set<Id>();
  const carriers = (n: SceneNode): Id[] => [n.parent, n.follows?.point.split(INSIDE, 1)[0]].filter((c): c is Id => !!c && Object.hasOwn(doc.nodes, c));
  for (const start of followers(doc)) {
    if (done.has(start.id)) continue;
    const way = [{ node: start, left: carriers(start) }];
    open.add(start.id);
    while (way.length) {
      const { node, left } = way.at(-1)!;
      const next = left.pop();
      if (next === undefined) {
        way.pop();
        open.delete(node.id);
        done.add(node.id);
      } else if (open.has(next)) {
        const round = way.slice(way.findIndex((w) => w.node.id === next)).map((w) => w.node);
        const by = round.find((n) => n.follows);
        // Parents alone going round are told by the check of links.
        if (by) return [by.name, doc.nodes[by.follows!.point.split(INSIDE, 1)[0]!]?.name ?? by.name];
      } else if (!done.has(next)) {
        open.add(next);
        way.push({ node: doc.nodes[next]!, left: carriers(doc.nodes[next]!) });
      }
    }
  }
  return null;
}

/** Why a `follows` isn't one, for the document's check. */
export function followsProblem(follows: unknown): string | null {
  if (!follows || typeof follows !== "object" || Array.isArray(follows)) return "isn't a record";
  const { point, offset } = follows as Partial<NodeFollows>;
  if (typeof point !== "string" || !point || point.length > 500) return "names no point";
  const numbers = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((c) => Number.isFinite(c));
  if (offset !== undefined && !(offset && typeof offset === "object" && numbers(offset.position, 3) && numbers(offset.rotation, 4))) return "stands off its point by something that isn't a place and a turn";
  return null;
}

const close = (a: readonly number[], b: readonly number[], by: number): boolean => a.every((v, i) => Math.abs(v - b[i]!) <= by);
/** The same turn, whichever way its four numbers are signed. */
const turnedAlike = (a: Quat, b: Quat): boolean => Math.abs(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) - 1) < 1e-13;

/**
 * What puts each follower where its point is now: its transform's place and turn, for those not there already, in an order in
 * which one that stands on another comes after it. `only`: just these. One whose point has gone, or hasn't come, is left.
 */
export function followWrites(doc: SceneDocument, sceneOf?: SceneOf, only?: (n: SceneNode) => boolean): { path: Path; value: Vec3 | Quat }[] {
  const waiting = followers(doc);
  if (!waiting.length) return [];
  const out: { path: Path; value: Vec3 | Quat }[] = [];
  // Written into a copy as they are found, so that what stands on a follower, or under one, is worked out from where that will be.
  const now: SceneDocument = { ...doc, nodes: { ...doc.nodes } };
  const done = new Set<Id>(), busy = new Set<Id>(), round = new Set<Id>();
  const place = (id: Id): void => {
    for (let n: SceneNode | undefined = now.nodes[id]; n; n = n.parent ? now.nodes[n.parent] : undefined) if (n.follows && !done.has(n.id)) put(n);
  };
  const put = (n: SceneNode): void => {
    // Two that follow each other are refused when they are linked; where a file has them, the one met first stays where it is.
    if (busy.has(n.id)) return void round.add(n.id);
    busy.add(n.id);
    const { point, offset } = n.follows!;
    const first = point.split(INSIDE, 1)[0]!;
    if (n.parent) place(n.parent);
    if (Object.hasOwn(now.nodes, first)) place(first);
    busy.delete(n.id);
    if (done.has(n.id)) return;
    done.add(n.id);
    if (round.has(n.id) || (only && !only(n))) return;
    const on = pointMatrix(now, sceneOf, point);
    if (typeof on === "string") return;
    const { position, rotation } = standing(now, n, on, offset);
    const far = Math.max(1, ...position.map(Math.abs));
    const moved = !close(position, n.transform.position, far * 1e-9), turned = !turnedAlike(rotation, n.transform.rotation);
    if (!moved && !turned) return;
    now.nodes[n.id] = { ...n, transform: { ...n.transform, position, rotation } };
    if (moved) out.push({ path: `node:${n.id}/transform/position`, value: position });
    if (turned) out.push({ path: `node:${n.id}/transform/rotation`, value: rotation });
  };
  for (const n of waiting) if (!done.has(n.id)) put(now.nodes[n.id]!);
  return out;
}
/** A place and turn under a node's parent that stand on a point: a point's size isn't passed on, a cup on a doubled tray stays a cup. */
function standing(doc: SceneDocument, n: SceneNode, on: Matrix, offset: NodeFollows["offset"]): { position: Vec3; rotation: Quat } {
  let world = placed([on[12]!, on[13]!, on[14]!], matrixTurn(on));
  if (offset) world = matrixTimes(world, placed(offset.position, offset.rotation));
  const back = n.parent ? matrixBack(worldMatrix(doc, n.parent)) : null;
  if (!back) return { position: [world[12]!, world[13]!, world[14]!], rotation: matrixTurn(world) };
  const parent = matrixTurn(worldMatrix(doc, n.parent!));
  const turn = matrixTimes(placed([0, 0, 0], [-parent[0], -parent[1], -parent[2], parent[3]]), placed([0, 0, 0], matrixTurn(world)));
  return { position: matrixPoint(back, [world[12]!, world[13]!, world[14]!]), rotation: matrixTurn(turn) };
}

/** The document with every follower where its point is: itself when they all are. */
export function followed(doc: SceneDocument, sceneOf?: SceneOf): SceneDocument {
  const writes = followWrites(doc, sceneOf);
  if (!writes.length) return doc;
  const nodes = { ...doc.nodes };
  for (const { path, value } of writes) {
    const [, id, channel] = /^node:(.+)\/transform\/(position|rotation)$/.exec(path)!;
    nodes[id!] = { ...nodes[id!]!, transform: { ...nodes[id!]!.transform, [channel!]: value } };
  }
  return { ...doc, nodes };
}

/** How far off its point a node stands now, as `follows.offset` keeps it: what moving a follower by hand changes. Undefined right on it. */
export function offsetNow(doc: SceneDocument, sceneOf: SceneOf | undefined, id: Id, point: string): NodeFollows["offset"] {
  const on = pointMatrix(doc, sceneOf, point);
  if (typeof on === "string") return undefined;
  const world = worldMatrix(doc, id);
  const back = matrixBack(placed([on[12]!, on[13]!, on[14]!], matrixTurn(on)))!;
  const off = matrixTimes(back, placed([world[12]!, world[13]!, world[14]!], matrixTurn(world)));
  const position: Vec3 = [off[12]!, off[13]!, off[14]!], rotation = matrixTurn(off);
  return close(position, [0, 0, 0], 1e-9 * Math.max(1, ...world.slice(12, 15).map(Math.abs))) && turnedAlike(rotation, [0, 0, 0, 1]) ? undefined : { position, rotation };
}

/**
 * Stands a node on a point (null: on none, left where it is), as the writes of it. `keep` leaves it where it is now and has it
 * go with the point from there. Throws, saying why, when it can't follow it.
 */
export function standWrites(doc: SceneDocument, sceneOf: SceneOf | undefined, id: Id, point: string | null, { keep = false }: { keep?: boolean } = {}): Write[] {
  if (point === null) return [{ path: `node:${id}/follows`, value: undefined }];
  const refused = followRefusal(doc, id, point);
  if (refused) throw new Error(refused);
  const on = pointMatrix(doc, sceneOf, point);
  if (on === "gone") throw new Error(`${pointName(doc, sceneOf, point)} isn't a point to stand on: it isn't in the scene, or the scene it is in doesn't hand it out`);
  const offset = keep ? offsetNow(doc, sceneOf, id, point) : undefined;
  const follows: NodeFollows = offset ? { point, offset } : { point };
  if (on === "waiting") return [{ path: `node:${id}/follows`, value: follows }];
  const { position, rotation } = standing(doc, doc.nodes[id]!, on, offset);
  return [{ path: `node:${id}/follows`, value: follows }, { path: `node:${id}/transform/position`, value: position }, { path: `node:${id}/transform/rotation`, value: rotation }];
}

/** What to say of a node that follows: what it stands on, or that it has gone. */
export function followSays(doc: SceneDocument, sceneOf: SceneOf | undefined, id: Id): { point: string; gone: boolean; says: string } | null {
  const node = doc.nodes[id];
  if (!node?.follows) return null;
  const { point, offset } = node.follows;
  const name = pointName(doc, sceneOf, point);
  if (pointMatrix(doc, sceneOf, point) === "gone") return { point, gone: true, says: `${node.name} stood on ${point.includes(INSIDE) ? `a point of ${name.split("/")[0]}` : "a point"} that has gone: it stays where it was` };
  return { point, gone: false, says: `${node.name} stands on ${name}${offset ? ", off it by its own distance" : ""}` };
}
