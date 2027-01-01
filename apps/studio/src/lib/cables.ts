// The open scene's cables, laid off the page's thread (cable.worker.ts) on what the views draw. A cable's line is kept in the
// scene once it has settled, and drawn from there: opening a scene settles nothing. It settles again when an edit moves one of
// its ends, changes a setting of it or moves what it lies on, and then the line joins that edit's undo step; undone, the line it
// had is back to the last digit. While an end is on its way (a drag, a key played) the line follows in each frame, drawn and
// neither undone nor sent, and settles from there when it is let go.
import { type CableLaid, type CableNow, cableNow, cableParams, cableRadius, cableSays, cablesOf, cableSpace, cableStale, type Change, holdsReach, type Id, isCableNode, isShown, isSolid, laidOf, laidPath, layAmong, leanTo, lineInWorld, lineKept, matrixBack, matrixPoint, matrixTimes, metresPerUnit, nodeBodies, reachOf, type Path, type SceneDocument, subtree, type Value, worldMatrix } from "@3js-studio/scene";
import { objectSpace, operandNodesOf, picksOf } from "@3js-studio/cook";
import { cableRead } from "@3js-studio/script";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { shallowRef } from "vue";

import type { Among, CableAnswer, CableAskMessage, LayAsk, SentBody } from "./cableMessage.ts";
import { placedScenes } from "./generatorTypes.ts";
import { sayInside } from "./inside.ts";
import { pause, sceneArriving, stillArriving, waitBeforeDrawing } from "./settled.ts";
import { model, sceneView } from "./studio.ts";

const sceneOf = (file: string) => placedScenes.docOf(file);

/** Its line as it last settled, which an undo goes back to, whatever is drawn meanwhile. */
const kept = new Map<Id, CableLaid | undefined>();
/** A cable on its way: taken up by the worker where it lay. */
interface Going {
  turn: number;
  lane: Lane;
  /** The box what is there was read in: gone out of it, it is taken up again among what is there. */
  reach: { min: number[]; max: number[] };
  /** What moves with it, as the worker was told. */
  moving: Set<Id>;
  /** A frame of it is being worked out. */
  asked: boolean;
  /** When it was let go of (0: it is held), and how many frames since it last moved by enough to see. */
  coast: number;
  calm: number;
  /** Since when nothing that moves it has moved: held still, its swing dies out as one let go does. */
  still: number;
  /** Its ends as last sent, and where what moves with it stood. */
  sent: string;
  line: Float64Array;
  /** What was last drawn of it, and where its ends were then. */
  shown?: { line: Float64Array; at: string };
}
const going = new Map<Id, Going>();
/** Those to be looked at, each with the step it came of (null: nobody's here), and those only the views are to have. */
const waiting = new Map<Id, { step: number | null; drawnOnly?: boolean; anew?: boolean }>();
/** Those the workers are laying or bringing to rest; `by`: the ends and settings each is laid by. */
const laying = new Map<Id, { turn: number; by: string; lane: Lane; staged?: boolean }>();
/** Those come to rest whose lines the scene hasn't been given yet: a room's leads are written together, each write being a round of the whole studio. */
const ready = new Map<Id, { laid: CableLaid; before: CableLaid | undefined; step: number | null; drawnOnly: boolean; anew: boolean }>();
let readySince = 0;
/** How long the first of them waits for the others, in milliseconds. */
const TOGETHER = 1500;
let turns = 0;
/** The nodes moved or changed since the last look, and in the drag under way; and by someone else in a shared scene, who settles what that moves. */
const touched = new Set<Id>(), theirs = new Set<Id>();
/** The ends someone else's edit left a cable with: theirs to settle, until they have been quiet for a while. */
const movedByThem = new Map<Id, string>();
/** Ends the time's values put somewhere: no edit of theirs, so they settle nothing. */
const timed = new Map<Id, string>();
/** What the time's values have moved since the scene opened: a cable on its way by them is among these as they move. */
const movedByTime = new Set<Id>();
/** The scene as its controls are played over it (playFollow.ts): nothing here is written, and what is worked out is only drawn. */
export interface Stage {
  /** The document with what is played in it. */
  doc: SceneDocument;
  /** The nodes that stand elsewhere, or look otherwise, than the document has them. */
  moved: ReadonlySet<Id>;
  /** Whether the controls are on their way. */
  moving: boolean;
  /** A placed scene's surfaces as it is played; null for one that isn't. */
  partsOf(id: Id): Part[] | null;
  draw(path: Path, value: Value): void;
}
let stage: Stage | null = null;
/** Has the cables follow what is played, a frame at a time; null puts them back. */
export function stageCables(next: Stage | null): void {
  if (!next && !stage) return;
  stage = next;
  if (next) return tick();
  for (const id of [...going.keys()]) drop(id);
  for (const [id, { staged }] of laying) if (staged) stopLaying(id);
  void pump();
}

/** Bumped when a cable settled or began to, for the panels. */
export const cablesVersion = shallowRef(0);
/** Whether a cable is on its way or about to settle. */
export const cableBusy = (id: Id): boolean => going.has(id) || waiting.has(id) || ready.has(id) || laying.has(id);

// ── The workers, and what each was sent ──

/** One worker, with the geometry it has. */
interface Lane {
  worker: Worker | null;
  sent: Map<string, THREE.BufferGeometry>;
  gone: string[];
}
/** Two: cables that can't reach one another are laid side by side, as the leads of a room's two corners are. */
const lanes: Lane[] = [0, 1].map(() => ({ worker: null, sent: new Map(), gone: [] }));
const laysOn = (lane: Lane): number => [...laying.values()].filter((l) => l.lane === lane).length;
/** The one with the least under way. */
const idlest = (): Lane => {
  const load = (lane: Lane) => laysOn(lane) + [...going.values()].filter((g) => g.lane === lane).length;
  return lanes.reduce((a, b) => (load(b) < load(a) ? b : a));
};
function tell(lane: Lane, message: CableAskMessage, transfer: Transferable[] = []): void {
  if (!lane.worker) {
    const worker = (lane.worker = new Worker(new URL("./cable.worker.ts", import.meta.url), { type: "module" }));
    worker.onmessage = (e: MessageEvent<CableAnswer>) => told(e.data);
    worker.onerror = (e) => {
      console.error(`The worker that lays cables stopped: ${e.message}`);
      worker.terminate();
      lane.worker = null;
      lane.sent.clear();
      lane.gone.length = 0;
      // Those it was laying are left as they were until an edit asks again: laid at once, what stopped it would stop the next.
      for (const [id, it] of laying)
        if (it.lane === lane) {
          laying.delete(id);
          waiting.delete(id);
          sayInside(`${model.doc.nodes[id]?.name ?? "A cable"} couldn't be laid: the worker that lays cables stopped.`);
        }
      for (const [id, it] of going) if (it.lane === lane) going.delete(id);
      cablesVersion.value++;
      void pump();
    };
  }
  lane.worker.postMessage(message, transfer);
}
function stopLaying(id: Id): void {
  const it = laying.get(id);
  if (it && laying.delete(id)) tell(it.lane, { kind: "drop", cable: id });
}
function send(lane: Lane, geometry: THREE.BufferGeometry): string {
  const { sent } = lane;
  const id = String(geometry.id);
  if (sent.get(id) === geometry) return id;
  sent.set(id, geometry);
  const at = geometry.getAttribute("position");
  const positions = new Float32Array(at.count * 3);
  if (at instanceof THREE.BufferAttribute && at.itemSize === 3 && at.array instanceof Float32Array) positions.set(at.array.subarray(0, positions.length));
  else for (let i = 0; i < at.count; i++) positions.set([at.getX(i), at.getY(i), at.getZ(i)], i * 3);
  const index = geometry.index ? (geometry.index.array.slice() as Uint16Array | Uint32Array) : null;
  tell(lane, { kind: "geometry", id, positions, index }, [positions.buffer, ...(index ? [index.buffer as ArrayBuffer] : [])]);
  const gone = () => {
    geometry.removeEventListener("dispose", gone);
    if (sent.get(id) !== geometry) return;
    sent.delete(id);
    // Together, a moment later: a cook lets go of many.
    if (!lane.gone.length) setTimeout(() => lane.worker && lane.gone.length && tell(lane, { kind: "forget", ids: lane.gone.splice(0) }), 1000);
    lane.gone.push(id);
  };
  geometry.addEventListener("dispose", gone);
  return id;
}

// ── What is there to lie on ──

export interface Part {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
}
/** A node's surfaces on the stage: as they are played, or carried to where their node is there. */
function partsIn(doc: SceneDocument, id: Id): Part[] {
  if (doc === model.doc || !stage?.moved.has(id)) return partsOf(id);
  const played = stage.partsOf(id);
  if (played) return played;
  const by = new THREE.Matrix4().fromArray(worldMatrix(doc, id)).multiply(new THREE.Matrix4().fromArray(worldMatrix(model.doc, id)).invert());
  return partsOf(id).map(({ geometry, matrix }) => ({ geometry, matrix: by.clone().multiply(matrix) }));
}
/** A node's surfaces as the scene has them, at their stack's end, hidden or not. */
function partsOf(id: Id): Part[] {
  const { doc } = model;
  const kind = doc.objects[doc.nodes[id]?.object ?? ""]?.base.kind;
  if (!kind) return [];
  if (kind !== "import" && kind !== "scene" && kind !== "generator" && kind !== "output") return sceneView.surfaceOf(id, () => null)?.surfaces().filter((p) => p.geometry.getAttribute("position")?.count) ?? [];
  return sceneView.drawnFor(id).flatMap((o): Part[] => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.userData.helper || !o.layers.isEnabled(LAYER.content) || !mesh.geometry.getAttribute("position")?.count) return [];
    o.updateWorldMatrix(true, false);
    const many = o as THREE.InstancedMesh;
    if (!many.isInstancedMesh) return [{ geometry: mesh.geometry, matrix: o.matrixWorld }];
    return Array.from({ length: many.count }, (_, k) => {
      const m = new THREE.Matrix4();
      many.getMatrixAt(k, m);
      return { geometry: mesh.geometry, matrix: m.premultiply(o.matrixWorld) };
    });
  });
}
const metres = (m: THREE.Matrix4, k: number): number[] => m.elements.map((v, i) => (i % 4 < 3 ? v * k : v));
function boxOf(parts: readonly Part[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const { geometry, matrix } of parts) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    box.union(geometry.boundingBox!.clone().applyMatrix4(matrix));
  }
  return box;
}
/** Four corners of a node's own box, in its object space, as `CableRest.at` measures it: found again only when its surfaces are others. */
const corners = new Map<Id, { of: string; at: number[] }>();
/** Where something a cable lies on stands now, in that cable's space. */
function restNow(node: Id, back: number[]): number[] | null {
  const { doc } = model;
  const parts = doc.nodes[node] ? partsOf(node) : [];
  if (!parts.length) return null;
  const k = metresPerUnit(doc), space = metres(objectSpace(doc, node), k), away = matrixBack(space);
  if (!away) return null;
  const of = parts.map((p) => `${p.geometry.id} ${matrixTimes(away, metres(p.matrix, k)).map((v) => v.toFixed(5))}`).join();
  let had = corners.get(node);
  if (had?.of !== of) {
    const all = parts.map((p) => ({ positions: p.geometry.getAttribute("position").array as Float32Array, index: null, matrix: metres(p.matrix, k) }));
    const [body] = nodeBodies(node, all, space);
    if (!body) return null;
    corners.set(node, (had = { of, at: [0, 3, 6, 9].flatMap((o) => matrixPoint(away, Array.from(body.marks.subarray(o, o + 3)))) }));
  }
  const to = matrixTimes(back, space);
  return [0, 3, 6, 9].flatMap((o) => matrixPoint(to, had.at.slice(o, o + 3)));
}
const bodyOf = (lane: Lane, doc: SceneDocument, id: Id, parts: readonly Part[]): SentBody => {
  const k = metresPerUnit(doc);
  return { node: id, parts: parts.map((p) => ({ geometry: send(lane, p.geometry), matrix: metres(p.matrix, k) })), space: metres(objectSpace(doc, id), k) };
};
/** What a cable can come to lie on. */
function amongFor(lane: Lane, id: Id, now: CableNow, doc: SceneDocument = model.doc, within = reachOf(now.ask)): LayAsk {
  const k = metresPerUnit(doc);
  const { min, max } = within;
  const reach = new THREE.Box3(new THREE.Vector3(...min).divideScalar(k), new THREE.Vector3(...max).divideScalar(k));
  const { solids, cables } = layAmong(doc, id);
  const bodies: Among["bodies"] = [];
  for (const node of solids) {
    const parts = partsIn(doc, node);
    if (parts.length && boxOf(parts).intersectsBox(reach)) bodies.push(bodyOf(lane, doc, node, parts));
  }
  const lines = cables.flatMap((node) => {
    // Still to be laid itself, so out of reach of this one: where it lay is no matter.
    if (!going.has(id) && doc === model.doc && !going.has(node) && (waiting.has(node) || laying.has(node))) return [];
    const laid = doc === model.doc ? (kept.get(node) ?? laidOf(cableParams(doc, node))) : laidOf(cableParams(doc, node));
    const radius = cableRadius(doc, node);
    return laid && radius > 0 ? [{ node, line: lineInWorld(laid.line, cableSpace(doc, node)), radius }] : [];
  });
  return { cable: id, now, among: { bodies, cables: lines, reach: within }, k, names: Object.fromEntries([...bodies, ...lines].map(({ node }) => [node, doc.nodes[node]?.name ?? node])) };
}
/** One it lay on is a placed scene that isn't here (its file missing or unread): laid now, the cable would fall through it. */
const missingUnder = (id: Id, laid: CableLaid | undefined): string | null => {
  const { doc } = model;
  const rest = laid?.on.find((r) => doc.objects[doc.nodes[r.node]?.object ?? ""]?.base.kind === "scene" && !partsOf(r.node).length);
  return rest ? (doc.nodes[rest.node]?.name ?? rest.name) : null;
};

// ── What an edit touched ──

/** The nodes a change moved, showed or gave another surface, with what is under them and what is cut or shaped by them. */
function touch(changes: readonly Change[], touched: Set<Id>): void {
  const { doc } = model;
  const add = (id: Id) => {
    if (doc.nodes[id]) for (const n of subtree(doc, id)) touched.add(n.id);
    else touched.add(id);
  };
  const showing = (object: Id) => Object.values(doc.nodes).filter((n) => n.object === object).forEach((n) => touched.add(n.id));
  for (const { path } of changes) {
    const [, kind, id, rest = ""] = /^(node|object|modifier|layer):([^/]+)(\/.*)?$/.exec(path) ?? [];
    if (!id) continue;
    if (kind === "node" && (rest === "" || /^\/(transform|parent|objectOffset|object|hidden|layer|render(\/renderable)?)(\/|$)/.test(rest))) add(id);
    else if (kind === "layer") {
      if (/^(\/(hidden|parent))?$/.test(rest)) for (const n of Object.values(doc.nodes)) if (!n.note) touched.add(n.id);
    }
    else if (kind === "object" && !/^\/base\/params\/laid(\/|$)/.test(rest)) showing(id);
    else if (kind === "modifier") for (const o of Object.values(doc.objects)) if (o.modifiers.includes(id)) showing(o.id);
  }
  if (!touched.size) return;
  for (const o of Object.values(doc.objects)) {
    const reads = o.modifiers.flatMap((m) => (doc.modifiers[m] ? [...operandNodesOf(doc.modifiers[m]!), ...picksOf(doc.modifiers[m]!).map((p) => p.node)] : []));
    if (reads.some((r) => touched.has(r))) showing(o.id);
  }
}
/** What a node or a cable's line takes up, in metres: found once for all the cables of a look or a frame. */
type Boxes = Map<Id, THREE.Box3>;
/** What of these lies under a cable, or may have come into it. */
function* concerning(id: Id, laid: CableLaid | undefined, nodes: ReadonlySet<Id>, doc: SceneDocument = model.doc, boxes: Boxes = new Map()): Generator<Id> {
  if (!laid || !nodes.size) return;
  const under = new Set(laid.on.map((r) => r.node));
  const k = metresPerUnit(doc);
  const line = new THREE.Box3().setFromArray(lineInWorld(laid.line, cableSpace(doc, id)) as unknown as number[]).expandByScalar(cableRadius(doc, id) * 2);
  const all = Object.keys(doc.nodes);
  for (const node of nodes) {
    if (under.has(node)) yield node;
    else {
      const n = doc.nodes[node];
      // It lies over the cables before it, never under those after.
      const cable = isCableNode(doc, n);
      if (!n || node === id || !(cable || isSolid(doc, n)) || !isShown(doc, n)) continue;
      let box = boxes.get(node);
      if (!box) {
        const other = cable ? (doc === model.doc ? kept.get(node) : laidOf(cableParams(doc, node))) : undefined;
        if (other) box = new THREE.Box3().setFromArray(lineInWorld(other.line, cableSpace(doc, node)) as unknown as number[]);
        else if (cable) box = new THREE.Box3();
        else {
          box = boxOf(partsIn(doc, node));
          if (!box.isEmpty()) box.set(box.min.multiplyScalar(k), box.max.multiplyScalar(k));
        }
        boxes.set(node, box);
      }
      if (!box.isEmpty() && box.intersectsBox(line) && (!cable || all.indexOf(node) < all.indexOf(id))) yield node;
    }
  }
}
const concerns = (id: Id, laid: CableLaid | undefined, nodes: ReadonlySet<Id>, boxes?: Boxes): boolean => !concerning(id, laid, nodes, model.doc, boxes).next().done;

// ── Settling ──

const laidBy = (now: CableNow): string => JSON.stringify([now.ends, now.by]);
/** An edit's end: the cables it moved, and those that lie on what it touched, are to settle, in its step. `all`: also what someone else moved and nobody settled. */
function look(step: number | null, all = false): void {
  writeReady();
  if (all) {
    for (const id of theirs) touched.add(id);
    theirs.clear();
    movedByThem.clear();
  }
  const nodes = new Set(touched), boxes: Boxes = new Map();
  touched.clear();
  for (const { id } of cablesOf(model.doc)) {
    const now = cableNow(model.doc, sceneOf, id);
    if (!now || now.waiting) continue;
    const it = going.get(id);
    // Where the time's values or someone else put its ends, which is no edit of this one's.
    const elsewhere = () => {
      const ends = JSON.stringify(now.ends);
      return (timed.get(id) === ends || movedByThem.get(id) === ends) && !concerns(id, kept.get(id), nodes, boxes);
    };
    if (it) {
      if (timed.has(id) && cableStale(model.doc, now, id) !== "a setting changed" && elsewhere()) continue;
      // Let go of: it comes to rest from where it is.
      it.coast ||= performance.now();
      waiting.set(id, { step });
      continue;
    }
    const under = laying.get(id);
    if (under) {
      // Being laid already: as this edit has it, or anew.
      if (under.by === laidBy(now) && !concerns(id, kept.get(id), nodes, boxes)) continue;
      stopLaying(id);
    }
    const stale = under ? "an edit since" : cableStale(model.doc, now, id);
    if (stale === "an end moved" && elsewhere()) continue;
    if (!stale && !concerns(id, kept.get(id), nodes, boxes)) continue;
    // The edit's now, and to settle: left as the time's, its frames would follow it and never let it go.
    timed.delete(id);
    movedByThem.delete(id);
    waiting.set(id, { step });
  }
  tick();
  void pump();
}

let pumping = false;
/** The scene isn't whole yet but for the cables themselves. */
let asking = false;
const worldArriving = (): boolean => {
  asking = true;
  try {
    return sceneArriving().length > 0;
  } finally {
    asking = false;
  }
};
const meets = (a: ReturnType<typeof reachOf>, b: ReturnType<typeof reachOf>): boolean => [0, 1, 2].every((c) => a.min[c]! <= b.max[c]! && b.min[c]! <= a.max[c]!);
/** Whether no cable before this one, which it may come to lie on, is still to settle. `reaches`: those found already, for one that asks of many. */
function isNext(id: Id, now: CableNow, doc: SceneDocument = model.doc, reaches = new Map<Id, ReturnType<typeof reachOf> | null>()): boolean {
  const reach = reachOf(now.ask);
  for (const { id: other } of cablesOf(doc)) {
    if (other === id) return true;
    if (!waiting.has(other) && !laying.has(other)) continue;
    let its = reaches.get(other);
    if (its === undefined) {
      const there = cableNow(doc, sceneOf, other);
      reaches.set(other, (its = there && !there.waiting ? reachOf(there.ask) : null));
    }
    if (its && meets(reach, its)) return false;
  }
  return true;
}
/** Lays what waits in the scene's order, each once those before it that it may lie on have settled: the same lines, whatever is laid beside it. */
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (waiting.size) {
      if (model.inProgress) return writeReady();
      const lane = lanes.find((l) => !laysOn(l));
      if (!lane) return;
      const all = cablesOf(model.doc).filter(({ id }) => waiting.has(id));
      if (!all.length) {
        waiting.clear();
        break;
      }
      // One on its way is settled by its own frames (`tick`), and those that may lie on it wait for it.
      const reaches = new Map();
      const next = all.find(({ id }) => {
        if (going.has(id) || laying.has(id)) return false;
        const now = cableNow(model.doc, sceneOf, id);
        return !now || now.waiting || isNext(id, now, model.doc, reaches);
      })?.id;
      if (!next) return void (laying.size || writeReady());
      if (ready.size && performance.now() - readySince > TOGETHER) writeReady();
      // What it will lie on may still be on its way to the views.
      if (worldArriving()) {
        await pause(60);
        continue;
      }
      const now = cableNow(model.doc, sceneOf, next);
      const { anew } = waiting.get(next)!;
      const lost = missingUnder(next, kept.get(next));
      if (!now || now.waiting || (lost && !anew)) {
        waiting.delete(next);
        if (lost) sayInside(`${model.doc.nodes[next]!.name} stays as it lies: ${lost}, which it lies on, isn't here.`);
        continue;
      }
      const stale = anew || cableStale(model.doc, now, next);
      laying.set(next, { turn: ++turns, by: laidBy(now), lane });
      cablesVersion.value++;
      const was = kept.get(next);
      tell(lane, { kind: "lay", turn: turns, ...amongFor(lane, next, now), ...(!stale && was && { unless: was }) });
    }
    writeReady();
  } finally {
    pumping = false;
  }
}

/** Draws a cable's line without it being an edit. */
let drawing = false;
const draw = (id: Id, laid: CableLaid | undefined): void => drawAll([[id, laid]]);
/** `carrying`: they are on their way, and drawn as cheaply as that allows. */
function drawAll(lines: readonly (readonly [Id, CableLaid | undefined])[], carrying = false): void {
  const writes = lines.flatMap(([id, laid]) => (model.doc.nodes[id] ? [{ path: laidPath(model.doc, id), value: laid as unknown as Value }] : []));
  if (stage) return writes.forEach(({ path, value }) => stage!.draw(path, value));
  if (!writes.length) return;
  drawing = true;
  sceneView.carrying = carrying;
  try {
    model.applyAnimated(writes);
  } finally {
    drawing = false;
    sceneView.carrying = false;
  }
}

/** How far round what a cable reaches its ground is read, in metres, when its ends are on their way. */
const AROUND = 0.5;
/** How long one goes on for once it is let go of, before it is brought to rest, in milliseconds. */
const COAST = 650;

/** A cable came to rest. */
function rested(id: Id, laid: CableLaid | null): void {
  const { step, drawnOnly, anew } = waiting.get(id) ?? { step: null };
  waiting.delete(id);
  const before = kept.get(id);
  if (laid && model.doc.nodes[id]) {
    // Laid twice before it was written: what it lay as in the scene is the first one's.
    const had = ready.get(id);
    kept.set(id, laid);
    if (!ready.size) readySince = performance.now();
    ready.set(id, { laid, before: had ? had.before : before, step, drawnOnly: !!drawnOnly, anew: !!anew });
    // Those laid over it lie on something that moved.
    const all = cablesOf(model.doc).map((n) => n.id);
    const it = new Set([id]);
    for (const other of all.slice(all.indexOf(id) + 1)) if (!waiting.has(other) && !going.has(other) && concerns(other, kept.get(other), it)) waiting.set(other, { step, drawnOnly });
  } else if (going.size === 0 && !laid) draw(id, before);
  cablesVersion.value++;
}

/** Gives the scene the lines that came to rest: each step's together, into that step. */
function writeReady(): void {
  if (!ready.size) return;
  const all = [...ready].filter(([id]) => model.doc.nodes[id]);
  ready.clear();
  drawAll(all.flatMap(([id, r]) => (r.drawnOnly ? [[id, r.laid] as const] : [])));
  const edits = all.filter(([, r]) => !r.drawnOnly);
  drawing = true;
  try {
    const anew = edits.filter(([, r]) => r.anew);
    if (anew.length) model.transact("Settle Cable", () => anew.forEach(([id, r]) => model.set(laidPath(model.doc, id), r.laid as never)));
    for (const step of new Set(edits.flatMap(([, r]) => (r.anew ? [] : [r.step])))) {
      const own = edits.filter(([, r]) => !r.anew && r.step === step);
      if (model.settle(step, own.map(([id, r]) => ({ path: laidPath(model.doc, id), value: r.laid, before: r.before })))) continue;
      // Undone meanwhile: they go back with that.
      for (const [id, r] of own) kept.set(id, r.before);
      drawAll(own.map(([id, r]) => [id, r.before]));
      touched.clear();
      queueMicrotask(() => look(model.history.last));
    }
  } finally {
    drawing = false;
  }
  const wrong = (l: CableLaid | undefined) => `${!!l?.taut}|${l?.stuck?.length ?? 0}`;
  for (const [id, { laid, before }] of edits) if ((laid.taut || laid.stuck) && kept.get(id) === laid && wrong(laid) !== wrong(before)) sayInside(`${model.doc.nodes[id]!.name}: ${cableSays(model.doc, sceneOf, id).wrong[0]}.`);
  cablesVersion.value++;
}
/** Those lines are not to be: the scene is about to be another. */
function forgetReady(): void {
  for (const [id, { before }] of ready) kept.set(id, before);
  ready.clear();
}

function told(answer: CableAnswer): void {
  const { cable, turn } = answer;
  if (answer.kind === "line") {
    const it = going.get(cable);
    if (!it || it.turn !== turn) return;
    it.asked = false;
    it.calm = answer.moved < 2e-4 ? it.calm + 1 : 0;
    it.line = answer.line;
    return tick();
  }
  const it = laying.get(cable);
  if (it?.turn !== turn) {
    // One on its way that can't be followed: laid from the shortest way once it is let go.
    if (answer.kind === "failed" && going.get(cable)?.turn === turn && going.delete(cable)) void pump();
    return;
  }
  const { staged } = it;
  laying.delete(cable);
  if (staged) {
    if (stage && answer.kind === "laid" && answer.laid) stage.draw(laidPath(stage.doc, cable), answer.laid as unknown as Value);
  } else if (answer.kind === "same") {
    waiting.delete(cable);
    cablesVersion.value++;
  } else {
    if (answer.kind === "failed" && answer.error) sayInside(`${model.doc.nodes[cable]?.name ?? "A cable"} couldn't be laid: ${answer.error}.`);
    rested(cable, answer.kind === "laid" ? answer.laid : null);
  }
  void pump();
}

// ── On its way ──

let frame: { request: number; timer: ReturnType<typeof setTimeout> } | null = null;
/** The cables' next frame, if one is due: the views ask for it as they are about to draw, so that a lead is drawn where what it is plugged into is, whichever of the two the browser calls first. */
export function cablesForDrawing(): void {
  if (!frame) return;
  cancelAnimationFrame(frame.request);
  clearTimeout(frame.timer);
  frame = null;
  step();
}
/** At the next frame, or after a moment where none comes. */
function tick(): void {
  frame ??= { request: requestAnimationFrame(cablesForDrawing), timer: setTimeout(cablesForDrawing, 50) };
}

/** A cable whose end or whose ground is moving is taken up, and each one taken up goes on by a frame. */
function step(): void {
  const doc = stage?.doc ?? model.doc;
  const dragged = stage ? stage.moving : !!model.inProgress;
  let more = false;
  const boxes: Boxes = new Map();
  const lines: [Id, CableLaid][] = [];
  for (const { id } of cablesOf(doc)) {
    // On the stage, as it lies there.
    const was = stage ? (laidOf(cableParams(doc, id)) ?? undefined) : kept.get(id);
    let it = going.get(id);
    if (laying.has(id)) continue;
    const now = cableNow(doc, sceneOf, id);
    if (!now || now.waiting || !was) {
      if (it) drop(id);
      continue;
    }
    const byTime = !stage && timed.has(id);
    // Back where it settled: the time's values, or a drag brought back.
    const home = byTime && !dragged ? !cableStale(doc, now, id, restNow) : !cableStale(doc, now, id) && !it?.moving.size;
    const movers = stage ? stage.moved : dragged ? touched : movedByTime;
    if (stage && !dragged && was !== kept.get(id) && !cableStale(asKept(doc, id), now, id) && !movedNear(id, kept.get(id)!, movers, doc, boxes).size) {
      // Played back to where it was: the line the scene keeps.
      drop(id);
      draw(id, kept.get(id));
      continue;
    }
    if (!it) {
      if (!dragged && !byTime && !stage) continue;
      const moved = home && byTime && !dragged ? new Set<Id>() : movedNear(id, was, movers, doc, boxes);
      if (home && !moved.size) continue;
      // Let go of already (a control that jumps there), or settled so on the stage.
      if (stage && !dragged && home) continue;
      it = take(id, now, was, moved, undefined, doc);
    } else if (byTime && !dragged && home && !waiting.has(id)) {
      drop(id);
      draw(id, was);
      continue;
    } else if (dragged || byTime) {
      const moved = movedNear(id, was, movers, doc, boxes);
      if ([...moved].some((n) => !it!.moving.has(n)) || !holdsReach(it.reach, reachOf(now.ask))) it = take(id, now, was, new Set([...moved, ...it.moving]), it.line, doc);
    }
    if (stage) it.coast = dragged ? 0 : it.coast || performance.now();
    // Drawn as it is, its ends where they are by now.
    const at = JSON.stringify(now.ends);
    if (it.line !== it.shown?.line || at !== it.shown.at) {
      it.shown = { line: it.line, at };
      lines.push([id, { ...was, line: lineKept(leanTo(it.line, now.ask.from.at, now.ask.to.at), now.space, metresPerUnit(doc)), taut: undefined } as CableLaid]);
    }
    const { lane } = it;
    const bodies = [...it.moving].flatMap((n) => {
      const parts = partsIn(doc, n);
      return parts.length ? [bodyOf(lane, doc, n, parts)] : [];
    });
    const sending = JSON.stringify([now.ends, now.space, bodies]);
    const still = sending === it.sent;
    if (it.coast) {
      if (!it.asked && !dragged && (it.calm > 3 || performance.now() - it.coast > COAST)) {
        // What it settles on may be another on its way.
        if (!isNext(id, now, doc)) more = true;
        else {
          laying.set(id, { turn: it.turn, by: laidBy(now), lane, ...(stage && { staged: true }) });
          going.delete(id);
          tell(lane, { kind: "settle", turn: it.turn, cable: id, now });
        }
        continue;
      }
    } else if (still && (it.calm > 3 || (!it.asked && performance.now() - it.still > 2 * COAST))) {
      it.calm = 4;
      continue;
    }
    more ||= true;
    if (it.asked) continue;
    if (!still) (it.calm = 0), (it.still = performance.now());
    it.sent = sending;
    it.asked = true;
    tell(lane, { kind: "follow", turn: it.turn, cable: id, now, moves: bodies, calm: Math.min(1, (performance.now() - (it.coast || it.still)) / COAST) * 0.6 });
  }
  drawAll(lines, true);
  if (more) tick();
}
/** The stage with one cable lying as the scene keeps it. */
const asKept = (doc: SceneDocument, id: Id): SceneDocument => ({ ...doc, objects: { ...doc.objects, [doc.nodes[id]!.object!]: model.doc.objects[doc.nodes[id]!.object!]! } });
/** What of the edit under way moves under a cable, or into it. Other cables follow by themselves; laid on one, it settles after it. */
const movedNear = (id: Id, laid: CableLaid, movers: ReadonlySet<Id>, doc: SceneDocument, boxes: Boxes): Set<Id> => new Set([...concerning(id, laid, movers, doc, boxes)].filter((n) => isSolid(doc, doc.nodes[n])));

function take(id: Id, now: CableNow, laid: CableLaid, moving: Set<Id>, line?: Float64Array, doc: SceneDocument = model.doc): Going {
  const space = cableSpace(doc, id), k = metresPerUnit(doc);
  // Where its ends were when it lay so: it is brought from there to where they are now.
  const from = line ?? lineInWorld(laid.line, space);
  const e = laid.ends;
  const way = (o: number) => {
    const out = [0, 1, 2].map((r) => space[r]! * e[o + 3]! + space[r + 4]! * e[o + 4]! + space[r + 8]! * e[o + 5]!);
    const long = Math.hypot(...out) || 1;
    return out.map((v) => v / long);
  };
  const then: CableNow = line ? now : { ...now, ask: { ...now.ask, from: { at: from.slice(0, 3) as never, out: way(0) as never }, to: { at: from.slice(-3) as never, out: way(6) as never } } };
  const reach = reachOf(now.ask, AROUND);
  // Taken again, it stays where its ground was sent.
  const lane = going.get(id)?.lane ?? idlest();
  const it: Going = { turn: ++turns, lane, reach, moving, asked: false, coast: 0, calm: 0, still: performance.now(), sent: "", line: from };
  going.set(id, it);
  tell(lane, { kind: "take", turn: it.turn, ...amongFor(lane, id, then, doc, reach), now: then, laid: { line: from, length: laid.length * k, holds: [laid.holds[0] * k, laid.holds[1] * k] }, moving: [...moving] });
  return it;
}
function drop(id: Id): void {
  const it = going.get(id);
  if (it && going.delete(id)) tell(it.lane, { kind: "drop", cable: id });
}

// ── What an edit, an undo and the time do ──

/** The lines the scene keeps, read again. */
function read(only?: readonly Change[]): void {
  const { doc } = model;
  const all = cablesOf(doc);
  for (const id of kept.keys()) if (!all.some((n) => n.id === id)) (kept.delete(id), drop(id), waiting.delete(id), timed.delete(id));
  for (const { id, object } of all) {
    const path = laidPath(doc, id);
    if (kept.has(id) && only && !only.some((c) => c.path === path || path.startsWith(`${c.path}/`) || c.path.startsWith(`${path}/`) || c.path === `object:${object}`)) continue;
    kept.set(id, laidOf(cableParams(doc, id)) ?? undefined);
  }
}

/** Lays a cable again from the shortest way, whatever it looks like now: one undo step. */
export function layAgain(ids: readonly Id[]): void {
  for (const id of ids) {
    drop(id);
    waiting.set(id, { step: null, anew: true });
  }
  void pump();
}
/**
 * For an agent's call: what is told of the cables it made or moved, once they have settled. Asked for before the call; answers
 * null when none changed.
 */
export function cablesTold(): (limit: number) => Promise<Record<string, unknown>[] | null> {
  const before = new Map(cablesOf(model.doc).map((n) => [n.id, JSON.stringify(model.doc.objects[n.object!]!.base)]));
  return async (limit) => {
    if (!cablesOf(model.doc).length) return null;
    const done = await cablesSettled(limit);
    const changed = cablesOf(model.doc).filter((n) => before.get(n.id) !== JSON.stringify(model.doc.objects[n.object!]!.base));
    return changed.length ? changed.map((n) => ({ name: n.name, ...cableRead(model.doc, sceneOf, n.id), ...(!done && cableBusy(n.id) && { settling: true }) })) : null;
  };
}
/** Waits until the cables have settled, at most about so many milliseconds; whether they have. */
export async function cablesSettled(limit: number): Promise<boolean> {
  const until = performance.now() + limit;
  // An edit a moment ago is looked at in the next task.
  await pause(0);
  // One the time's values hold away from home hangs there, still, for as long as the time stands.
  const onItsWay = () => [...going.values()].some((g) => g.coast || g.asked || g.calm <= 3);
  while ((waiting.size || ready.size || laying.size || lookLater || onItsWay()) && performance.now() < until) await pause(20);
  return !waiting.size && !ready.size && !laying.size;
}

let lookLater: ReturnType<typeof setTimeout> | 0 = 0;
let late: ReturnType<typeof setTimeout> | 0 = 0;
/** Looked at once the edit is over: a script's many writes, a step that is still open. */
function lookSoon(): void {
  if (lookLater) return;
  lookLater = setTimeout(() => {
    lookLater = 0;
    if (model.inProgress) return;
    look(model.history.last);
  }, 0);
}

export function registerCables(): void {
  model.onChange((changes, cause) => {
    if (drawing) return;
    if (cause === "load" || cause === "undo" || cause === "redo") forgetReady();
    if (cause === "load") {
      for (const id of [...going.keys()]) drop(id);
      for (const map of [waiting, kept, timed, movedByThem]) map.clear();
      for (const set of [touched, theirs, movedByTime]) set.clear();
      corners.clear();
      laying.clear();
      read();
      // One a script made with no studio open has no line yet. Drawn, not an edit: nobody made one.
      for (const [id, laid] of kept) if (!laid) waiting.set(id, { step: null, drawnOnly: true });
      return void pump();
    }
    if (!kept.size && !cablesOf(model.doc).length) return;
    if (cause !== "animate") read(cause === "edit" ? changes.filter((c) => !going.size || !/\/laid(\/|$)/.test(c.path)) : changes);
    if (!kept.size) return;
    if (cause === "animate") {
      // The time's values: followed as they are drawn.
      for (const id of kept.keys()) {
        const now = cableNow(model.doc, sceneOf, id);
        if (now && !now.waiting) timed.set(id, JSON.stringify(now.ends));
      }
      touch(changes, movedByTime);
      return tick();
    }
    touch(changes, cause === "remote" ? theirs : touched);
    if (cause === "undo" || cause === "redo") {
      // The lines went back with the step; what was only drawn goes too.
      for (const id of [...going.keys()]) {
        drop(id);
        draw(id, kept.get(id));
      }
      for (const [id, laid] of kept) if (laidOf(cableParams(model.doc, id)) !== laid && JSON.stringify(laidOf(cableParams(model.doc, id))) !== JSON.stringify(laid ?? null)) draw(id, laid);
      waiting.clear();
      for (const id of laying.keys()) stopLaying(id);
      return lookSoon();
    }
    if (cause === "remote") {
      // Whoever moved it settles it; one nobody settled (an agent with no studio of its own) is settled here.
      for (const id of kept.keys()) {
        const now = cableNow(model.doc, sceneOf, id);
        if (now && cableStale(model.doc, now, id)) movedByThem.set(id, JSON.stringify(now.ends));
        else movedByThem.delete(id);
      }
      const lookLate = () => {
        late = setTimeout(() => ((late = 0), model.inProgress ? lookLate() : look(null, true)), 4000);
      };
      clearTimeout(late || undefined);
      lookLate();
      return;
    }
    if (model.inProgress) tick();
    else lookSoon();
  });
  // A drag's step ends with no change of its own.
  model.history.onChange(() => (kept.size || cablesOf(model.doc).length) && (touched.size || going.size) && lookSoon());
  stillArriving(() => (!asking && (waiting.size || ready.size || laying.size) ? "a cable is still settling" : ""));
  waitBeforeDrawing(async () => {
    for (let k = 0; k < 200 && [...going.values()].some((g) => g.asked || g.calm <= 3); k++) await pause(10);
  });
}
