// Graphs that read the scene (World, Guide, Host Generator, Volume from Objects): what each reads of the studio's scene
// (`graphContextFor`: the world's triangles in reach, a guide's points, an object's mesh, a host's generator cooked), keyed
// by what is drawn so a graph cooks again only when what it reads changed; and the readers drawn again a moment after the
// scene settles (`scheduleReaders`). Also the graphs that can take seconds (signed volumes), which only a worker cooks
// (`cookedElsewhere`). generators.ts calls it when what generators draw changes; graphs are no world to each other.
import * as THREE from "three";
import { type Change, type GraphRecord, type Id, type Value } from "@3js-studio/scene";
import { evaluateGraph, type GraphContext, graphIsSlow, graphLookupIn, graphMerges, graphReadsScene, graphThreeGeometry, madeFrom, objectSpace, outsideWorld, trianglesOf } from "@3js-studio/cook";
import { geometryFromThree, realize } from "@open-formats/geo";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { shallowReactive } from "vue";
import { generatorTypes, type HostGuide, type HostGuideSpec, type V3 } from "./generatorTypes.ts";
import { type GenInstance, readGuide, worldMeshes, worldQuery, type WorldQuery } from "./core/hosts.ts";
import { editor } from "./studio.ts";
import { loaded, scenesLoading } from "./generators.ts";
import { fromCooked, toCooked } from "./cookMessage.ts";
import { type CookedGraph, cookInPool, dropFromPool, type PoolAnswer, type SceneAnswer, type SceneAsk } from "./cookPool.ts";
import type { GraphReport } from "./graphReport.ts";
import { pause, stillArriving } from "./settled.ts";


/** The graph objects that read the scene, with their nodes. */
export function sceneReaders(): { object: Id; nodes: Id[] }[] {
  const doc = editor.model.doc;
  return Object.values(doc.objects)
    .filter((o) => o.base.kind === "graph" && graphReadsScene(o.base.graph))
    .map((o) => ({ object: o.id, nodes: Object.values(doc.nodes).filter((n) => n.object === o.id).map((n) => n.id) }));
}

/** One thing a graph asked of the scene as it cooked: the answer's key, and how to ask a later context for it again. */
interface SceneRead {
  key: string;
  now(context: GraphContext): string;
}
/**
 * What each reader asked of the scene when it was last drawn. Written by the cook that drew it, so a graph cooked before
 * its world was (a file just opened) is seen to have read something else once the world is there.
 */
const reads = new Map<Id, SceneRead[]>();

/** A context that notes everything asked of it. `reach` finds the same context from a later one (an Object Merge's own). */
function noting(context: GraphContext, into: SceneRead[], reach: (from: GraphContext) => GraphContext | undefined = (c) => c): GraphContext {
  const ask = <T>(answer: T, keyOf: (answer: T) => string, again: (c: GraphContext) => T): T => {
    into.push({
      key: keyOf(answer),
      now: (from) => {
        const c = reach(from);
        return c ? keyOf(again(c)) : "";
      },
    });
    return answer;
  };
  const keyed = (a: { key: string } | null | undefined) => a?.key ?? "none";
  return {
    lookup: (ref) => ask(context.lookup?.(ref) ?? null, (g) => JSON.stringify(g), (c) => c.lookup?.(ref) ?? null),
    contextFor: (ref) => {
      const other = context.contextFor?.(ref);
      return other && noting(other, into, (from) => reach(from)?.contextFor?.(ref));
    },
    world: (box) => ask(context.world?.(box) ?? null, keyed, (c) => c.world?.(box) ?? null),
    guide: (ref) => ask(context.guide?.(ref) ?? null, keyed, (c) => c.guide?.(ref) ?? null),
    mesh: (ref) => ask(context.mesh?.(ref) ?? null, (a) => (a && "refused" in a ? a.refused : keyed(a)), (c) => c.mesh?.(ref) ?? null),
    host: (...of) => ask(context.host?.(...of) ?? null, keyed, (c) => c.host?.(...of) ?? null),
  };
}

/** `graphContextFor` for the cook that draws an object: what it reads is kept, for `scheduleReaders` to compare. */
export function drawnContextFor(object: Id): GraphContext {
  readerCooked(object);
  const into: SceneRead[] = [];
  reads.set(object, into);
  return noting(graphContextFor(object), into);
}

let readersTimer = 0;
/** The readers wait for what is still on its way to the views: placed scenes being read or cooked, and a file's objects as it opens. */
let readersWait = false;
const worldArriving = (): boolean => {
  const { objects, preparing } = editor.sceneView.arriving();
  return scenesLoading() > 0 || objects + preparing > 0;
};
/**
 * After anything that may have ended the last read or cook of a placed scene (generators.ts): one let go, its edit undone,
 * draws nothing, and the graphs would stay as they were. After each drawing of the views too: a file's last object may have
 * landed with it, long after the graphs first cooked.
 */
export function scenesSettled(): void {
  if (!readersWait || worldArriving()) return;
  readersWait = false;
  scheduleReaders();
}
/**
 * A moment after the scene settles, the readers that would now read something else (a guide moved, the world changed) are
 * drawn again. What they read is compared, never cooked: cooking to find out blocked the page for seconds on any edit,
 * as one graph's distance fields can outgrow the cache by themselves.
 */
export function scheduleReaders() {
  // A graph deleted, undone or gone with its scene takes its cook with it: nothing else would ask after it again.
  for (const object of [...cooking.keys()]) if (!graphOf(object)) overtake(object, true);
  clearTimeout(readersTimer);
  readersTimer = window.setTimeout(() => {
    readersTimer = 0;
    // What is still on its way is world they would read again: looked at once all is drawn (`scenesSettled`).
    if (worldArriving()) return void (readersWait = true);
    for (const kept of [reads, drawnReports, drawnWants]) for (const id of kept.keys()) if (!editor.model.doc.objects[id]) kept.delete(id);
    for (const { object } of sceneReaders()) {
      // Under way, it is up to date while what it has asked so far is; what it hasn't asked yet it will be told as it is then.
      const read = cooking.get(object)?.reads ?? reads.get(object);
      if (!read || changedSince(object, read)) cookReader(object);
    }
  }, 180);
}

/**
 * The graphs a worker is cooking or is about to, each by its latest cook: what that is of (`want`, for one that holds a
 * volume), and what it has read of the scene so far.
 */
const cooking = new Map<Id, { reads: SceneRead[]; want?: string }>();
const someBeingCooked = (n: number) => `${n} ${n === 1 ? "graph that reads the scene or makes a volume is" : "graphs that read the scene or make a volume are"} still being cooked`;
stillArriving(() => {
  if (cooking.size) return someBeingCooked(cooking.size);
  // About to look whether what they read changed.
  return (readersTimer || readersWait) && sceneReaders().length ? "the graphs that read the scene are still to follow its last edit" : "";
});

/** What a worker made of a graph, for the evaluation that draws it (sceneView's `graphCooked`), which takes it once. */
const cooked = new Map<Id, CookedGraph>();
export function cookedGraph(object: Id): { geometry: THREE.BufferGeometry; instances: { geometry: THREE.BufferGeometry; matrices: Float32Array; count: number }[]; said: string[] } | null {
  const made = cooked.get(object);
  cooked.delete(object);
  return made ? { geometry: fromCooked(made.surface), instances: made.instances.map((i) => ({ ...i, geometry: fromCooked(i.geometry) })), said: made.said } : null;
}

const graphOf = (object: Id): GraphRecord | undefined => {
  const base = editor.model.doc.objects[object]?.base;
  return base?.kind === "graph" ? base.graph : undefined;
};
/** The graphs a graph merges, and those they merge, by the names they are called by; a name that is no graph's is left out. */
function mergesOf(graph: GraphRecord): Record<string, GraphRecord> {
  const lookup = graphLookupIn(editor.model.doc);
  const found: Record<string, GraphRecord> = {};
  const all = [graph];
  // An array takes what is added while it is walked.
  for (const g of all)
    for (const ref of graphMerges(g)) {
      const other = found[ref] ? null : lookup(ref);
      if (other) all.push((found[ref] = other));
    }
  return found;
}
/** Whether a worker can cook a graph: what it reads is the scene's world, guides and objects, and other graphs. A host's generator is code on this page. */
const cooksOffPage = (graph: GraphRecord) => ![graph, ...Object.values(mergesOf(graph))].some((g) => Object.values(g.nodes).some((n) => n.op === "hostGenerator@1"));

/** Whether a graph object can take seconds (it holds a signed volume), so that only a worker cooks it. */
export function cooksElsewhere(object: Id): boolean {
  const graph = graphOf(object);
  return !!graph && graphIsSlow(graph, graphLookupIn(editor.model.doc)) && cooksOffPage(graph);
}

/** What the last cook of a graph in a worker had to say: the graph editor shows it for one that never cooks on the page. */
export const drawnReports = shallowReactive(new Map<Id, GraphReport>());
/** What each such graph's drawing is of: evaluated again for nothing new (its material's attributes, a merge gone over twice), it stays. */
const drawnWants = new Map<Id, string>();

/**
 * Cooks a graph object in a worker, told what it asks of the scene by the same context a cook here has. `done` has its
 * answer; nothing calls it once it isn't `wanted`.
 */
function cookInWorker(object: Id, graph: GraphRecord, reads: SceneRead[], cook: { of: string; at: Id; reportOnly?: boolean; wanted: () => boolean; done: (answer: PoolAnswer) => void; failed: () => void }): void {
  const { colour, attributes } = editor.sceneView.graphLooks(object);
  const sent = structuredClone({ graph, merges: mergesOf(graph) });
  cookInPool({
    of: cook.of,
    held: (worker) => (worker.graphs.has(object) ? 1 : 0),
    ask(worker) {
      worker.graphs.add(object);
      return { kind: "graph", ...sent, at: cook.at, colour, attributes, reportOnly: cook.reportOnly };
    },
    said(answer) {
      if ("asks" in answer) {
        // The scene as it is now. No longer wanted, it is told of none: soon done, and let go.
        const context = cook.wanted() ? noting(graphContextFor(object), reads) : {};
        const tell = (ask: SceneAsk): SceneAnswer => {
          const from = ask.of === undefined ? context : (context.contextFor?.(ask.of) ?? {});
          if (ask.kind === "guide") return from.guide?.(ask.ref) ?? null;
          const read = ask.kind === "mesh" ? from.mesh?.(ask.ref) : from.world?.(ask.box);
          return !read || "refused" in read ? (read ?? null) : { key: read.key, triangles: read.triangles() };
        };
        return { kind: "answers", answers: answer.asks.map(tell) };
      }
      if (cook.wanted()) cook.done(answer);
    },
    failed: () => void (cook.wanted() && cook.failed()),
  });
}

/** Once it has run this long a cook that was overtaken is stopped, its worker with it; done before that, its worker keeps the steps it made. */
const LET_FINISH_MS = 1000;
/** Lets go of the cook an object waits for, and of what it would have drawn; `stop`: at once, for an object that is gone. */
function overtake(object: Id, stop = false): void {
  if (!cooking.delete(object)) return;
  clearTimeout(starting.get(object));
  starting.delete(object);
  dropFromPool(`graph:${object}`, stop || LET_FINISH_MS);
}
/** Drawn otherwise than by a slow cook: what the last of those was of isn't what the views show any more, though an undo may ask for it again. */
function drawnOtherwise(object: Id): void {
  drawnWants.delete(object);
  drawnReports.delete(object);
}

/**
 * Cooks a graph in a worker and draws it: one that reads the scene after the scene changed (a room's 14 cables, each keeping
 * off what it runs along, were 16 s of the page's time as it opened), and one that can take seconds always. An edit of the
 * graph itself, or a newer cook, overtakes it.
 */
function cookReader(object: Id): void {
  const graph = graphOf(object);
  if (!graph) return overtake(object, true);
  overtake(object);
  if (!cooksOffPage(graph)) return editor.sceneView.refresh(object);
  const slow = cooksElsewhere(object);
  const cook = { reads: [] as SceneRead[], ...(slow && { want: wantOf(object, graph) }) };
  cooking.set(object, cook);
  /** Drawn again: from what a worker made of it, or evaluated here. */
  const draw = (made?: CookedGraph) => {
    cooking.delete(object);
    if (!editor.model.doc.objects[object]) return;
    if (made) cooked.set(object, made);
    if (made && slow) {
      drawnReports.set(object, made.report);
      drawnWants.set(object, cook.want!);
      // As an edit of its base: what is made from it (a Boolean, a Reference, an Object Merge) was made from what it was before.
      editor.sceneView.update([{ path: `object:${object}/base`, before: undefined, after: undefined } as unknown as Change]);
      // A graph that lists it as a piece hears of it as of any other object.
      scheduleReaders();
    } else {
      if (made) drawnOtherwise(object);
      editor.sceneView.refresh(object);
    }
    // What it read, for the next look (a cook here notes its own: `drawnContextFor`).
    if (made) reads.set(object, cook.reads);
  };
  /** A slow one that a worker couldn't cook would hold the page, or end it: it is drawn as nothing, and says so. */
  const lost = (why: string) => {
    const empty = graphThreeGeometry(null);
    const said = [`its cook stopped: ${why}`];
    draw(slow ? { surface: toCooked(empty), instances: [], said, report: { problems: said, empty: null, stats: {}, colour: null } } : undefined);
    empty.dispose();
  };
  cookInWorker(object, graph, cook.reads, {
    of: `graph:${object}`,
    at: editor.sceneView.graphLooks(object).at ?? graph.output!,
    wanted: () => cooking.get(object) === cook,
    done: (answer) => ("graph" in answer ? draw(answer.graph) : lost("error" in answer ? answer.error : "nothing came of it")),
    failed: () => lost("the worker it ran in ended (out of memory, most often: a larger Voxel Size takes less)"),
  });
}

/** What a slow graph's cook is of, but for the scene it reads: itself, those it merges, and how it is shown. */
const wantOf = (object: Id, graph: GraphRecord) => JSON.stringify([graph, mergesOf(graph), editor.sceneView.graphLooks(object)]);
/** Edits that come together (a spinner dragged) cook once. */
const EDITS_SETTLE_MS = 80;
const starting = new Map<Id, ReturnType<typeof setTimeout>>();
/**
 * sceneView's `graphElsewhere`: a graph that can take seconds isn't evaluated on the page. What was drawn of it stays until
 * a worker has cooked it again; `drawn`: something was. Whether it is so.
 */
export function cookedElsewhere(object: Id, drawn: boolean): boolean {
  if (!cooksElsewhere(object)) return false;
  const want = wantOf(object, graphOf(object)!);
  const under = cooking.get(object);
  const same = under ? under.want === want : drawn && drawnWants.get(object) === want;
  const read = under?.reads ?? reads.get(object);
  if (same && (!read || !changedSince(object, read))) return true;
  overtake(object);
  const cook = { reads: [] as SceneRead[], want };
  cooking.set(object, cook);
  starting.set(object, setTimeout(() => {
    starting.delete(object);
    if (cooking.get(object) !== cook) return;
    const graph = graphOf(object);
    // What it reads is still on its way: cooked once that is there, with every reader (`scenesSettled`).
    if (graph && graphReadsScene(graph) && worldArriving()) {
      cooking.delete(object);
      reads.delete(object);
      readersWait = true;
    } else cookReader(object);
  }, EDITS_SETTLE_MS));
  return true;
}
/** Whether a graph would now be told something else than it was. */
function changedSince(object: Id, read: SceneRead[]): boolean {
  const context = read.length ? graphContextFor(object) : {};
  return read.some((r) => r.now(context) !== r.key);
}

/**
 * What a graph that cooks in a worker has to say of a node, its chain cooked there (its steps are kept, so what was drawn
 * costs nothing again); null when the graph went, or its worker did, or `given up`: its cook is let go then.
 */
export function reportFromWorker(object: Id, at: Id, givenUp?: AbortSignal): Promise<GraphReport | null> {
  const graph = graphOf(object);
  if (!graph) return Promise.resolve(null);
  const of = `report:${object}:${at}:${++reportsAsked}`;
  return new Promise((resolve) => {
    givenUp?.addEventListener("abort", () => {
      dropFromPool(of, LET_FINISH_MS);
      resolve(null);
    });
    cookInWorker(object, graph, [], { of, at, reportOnly: true, wanted: () => !givenUp?.aborted, done: (answer) => resolve("report" in answer ? answer.report : null), failed: () => resolve(null) });
  });
}
let reportsAsked = 0;

/** Waits, at most about `limit` milliseconds, for the graphs that only a worker cooks to be drawn as the scene is now: whether they are. */
export async function volumesDrawn(limit: number): Promise<boolean> {
  const doc = editor.model.doc;
  const slow = Object.keys(doc.objects).filter(cooksElsewhere);
  if (!slow.length) return true;
  const follows = slow.some((id) => graphReadsScene(graphOf(id)!));
  const until = performance.now() + limit;
  while (slow.some((id) => cooking.has(id)) || (follows && (readersTimer || readersWait))) {
    if (performance.now() > until) return false;
    await pause(40);
  }
  return true;
}

/** A graph is evaluated on the page: a worker's cook of it is overtaken. One that only a worker cooks is evaluated here for a copy of the scene (played controls), and stays. */
function readerCooked(object: Id): void {
  if (cooksElsewhere(object)) return;
  overtake(object);
  drawnOtherwise(object);
}

/** What a graph makes at its output, whatever node the views show of it, its copies made real and none of the editor's aids: as the cooker reads it. Null for one a worker cooks (it takes seconds, or reads the scene). */
function graphEnd(object: Id): THREE.BufferGeometry | null {
  const graph = graphOf(object);
  if (!graph || graphReadsScene(graph) || cooksElsewhere(object)) return null;
  const made = evaluateGraph(graph, graph.output, undefined, graphContextFor(object)).geometry;
  return graphThreeGeometry(made && realize(made), undefined, [], { aids: false });
}

const roundTo = (c: number) => Math.round(c * 1e5) / 1e5 + 0;
/** A short hash of a long key (FNV-1a, two lanes). */
function fnv32(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36) + text.length.toString(36);
}

/**
 * What a graph object reads of the scene, in its own space (Max's, Z up): the world around it (every mesh drawn but its
 * own), the Points and Lines it names, and the hosts' generators cooked against that world. sceneView hands it to the
 * graph each time it cooks; each answer's key holds the world's version and where the object stands.
 */
/** A batch's instances as a key (how many, and a hash of where each stands: a batch moves them in place). */
function instancesKey(m: THREE.Mesh): string {
  const batch = m as unknown as THREE.InstancedMesh;
  if (!batch.isInstancedMesh) return "";
  const a = batch.instanceMatrix.array;
  let h = 2166136261;
  for (let i = 0; i < batch.count * 16; i++) h = Math.imul(h ^ Math.round(a[i]! * 1e4), 16777619);
  return `${batch.count}/${(h >>> 0).toString(36)}`;
}

export function graphContextFor(object: Id): GraphContext {
  const doc = editor.model.doc;
  const node = Object.values(doc.nodes).find((n) => n.object === object);
  const toWorld = node ? objectSpace(doc, node.id) : new THREE.Matrix4();
  const toObject = toWorld.clone().invert();
  const place = toWorld.elements.map(roundTo).join(",");
  let world: WorldQuery | null = null;
  let meshes: THREE.Mesh[] | null = null;
  // Graphs that read the scene are no world to each other (nor to themselves), as generators are only what the
  // world-changing ones built: two in one room would each cook again for the other's new drawing, without end. Nor is
  // what is made from one (a decal conformed to it), drawn again each time it is.
  const readers = outsideWorld(doc);
  // What generators and builders drew is world too (a host's room): every owner is let in, the readers taken out.
  const meshesOf = () => (meshes ??= worldMeshes(editor.sceneView.root, new Set(Object.keys(doc.nodes))).filter((m) => !readers.has(m.userData.studioId as Id) && !readers.has(m.userData.generatedBy as Id)));
  const worldOf = () => (world ??= worldQuery(meshesOf()));
  /**
   * What is drawn in reach (every mesh when no box is given), as a key: each mesh's geometry and where it stands. The
   * document's version alone missed what is drawn after it (a reload cooks the graphs before the rest is drawn).
   */
  const worldKey = (reach?: THREE.Box3) => {
    const box = new THREE.Box3();
    return meshesOf()
      .filter((m) => {
        if (!reach) return true;
        // A batch's bounds are where its instances stand, not one copy's.
        const batch = m as unknown as THREE.InstancedMesh;
        if (batch.isInstancedMesh) batch.computeBoundingBox();
        else m.geometry.boundingBox ?? m.geometry.computeBoundingBox();
        return box.copy(batch.isInstancedMesh ? batch.boundingBox! : m.geometry.boundingBox!).applyMatrix4(m.matrixWorld).intersectsBox(reach);
      })
      .map((m) => `${m.geometry.uuid}:${instancesKey(m)}:${m.matrixWorld.elements.map(roundTo).join(",")}`)
      .join("|");
  };
  const v = new THREE.Vector3();
  const intoObject = (p: V3): V3 => v.set(p[0], p[1], p[2]).applyMatrix4(toObject).toArray() as V3;
  const guideOf = (ref: string): HostGuide | null => {
    const n = doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref);
    const o = n?.object ? doc.objects[n.object] : undefined;
    if (!n || !o) return null;
    const kind = o.base.kind === "helper" ? "point" : o.base.kind === "spline" || o.base.kind === "shape" ? "line" : null;
    return kind ? readGuide({ key: "", label: "", kind } as HostGuideSpec, o, editor.sceneView.groupOf(n.id)) : null;
  };
  return {
    lookup: graphLookupIn(doc),
    contextFor: (ref) => {
      const n = doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref);
      return n?.object && doc.objects[n.object]?.base.kind === "graph" ? graphContextFor(n.object) : undefined;
    },
    world: (box) => ({
      key: `${fnv32(worldKey(new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max)).applyMatrix4(toWorld)))}|${place}`,
      triangles: () => {
        const reach = new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max)).applyMatrix4(toWorld);
        const tris = worldOf().triangles?.({ min: reach.min.toArray() as V3, max: reach.max.toArray() as V3 }) ?? new Float32Array();
        const out = new Float32Array(tris.length);
        for (let k = 0; k < tris.length; k += 3) {
          v.set(tris[k]!, tris[k + 1]!, tris[k + 2]!).applyMatrix4(toObject);
          out[k] = v.x;
          out[k + 1] = v.y;
          out[k + 2] = v.z;
        }
        return out;
      },
    }),
    guide: (ref) => {
      const g = guideOf(ref);
      if (!g) return null;
      const points = (g.kind === "point" ? [g.at] : g.kind === "line" ? g.points : g.kind === "spline" ? g.knots.map((k) => k.point) : g.kind === "rect" ? [g.a, g.b] : [g.min, g.max]).map(intoObject);
      const closed = g.kind === "spline" && !!g.closed;
      return { points, closed, key: JSON.stringify(points.map((p) => p.map(roundTo))) + closed };
    },
    mesh: (ref) => {
      const n = doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref);
      if (!n?.object) return null;
      // It would be cooked again for each drawing of itself, without end.
      if (madeFrom(doc, (o) => o.id === object).has(n.id)) return { refused: `${n.name} is made from this graph, so the graph can't be made from it` };
      const made = editor.sceneView.surfaceOf(n.id, graphEnd);
      return made && { key: `${made.key}|${made.matrix.elements.map(roundTo).join(",")}|${place}`, triangles: () => trianglesOf(made.surfaces(), toWorld).triangles };
    },
    host: (pkg, seed, settings, guides) => {
      const found = [...generatorTypes.value].find(([key, t]) => key === pkg || t.pkg.id === pkg);
      const hostOf = found ? loaded.get(found[1].host) : undefined;
      if (!found || !hostOf) return null;
      const [type, t] = found;
      // Named guides are read from the scene. A graph naming none gets the package's sample (its start); one naming some
      // gets only those: a sample guide filled in beside them stood elsewhere (a growth graph's sample patch, by the origin,
      // stretched what it reads from a room 12 m away to there).
      const read: Record<string, HostGuide> = {};
      const named = Object.values(guides).some((r) => !!r);
      for (const spec of t.pkg.guides) {
        const ref = guides[spec.key];
        const n = ref ? (doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref)) : undefined;
        const o = n?.object ? doc.objects[n.object] : undefined;
        const g = (n && readGuide(spec, o, editor.sceneView.groupOf(n.id))) ?? (named ? undefined : t.pkg.start[spec.key]);
        if (g) read[spec.key] = g;
      }
      const params = { ...Object.fromEntries(t.pkg.params.map((p) => [p.key, p.value as Value])), ...settings };
      const instance: GenInstance = { id: node?.name ?? "graph", package: type, seed, params, guides: read };
      const reads = t.pkg.kind !== "renderer";
      return {
        key: `${JSON.stringify(instance)}|${reads ? fnv32(worldKey()) : ""}|${place}`,
        cook: () => {
          const cooked = hostOf.module.cookInstance(instance, reads ? worldOf() : undefined);
          if (!cooked) throw new Error(`${t.pkg.name} made nothing`);
          const { still, swaying } = hostOf.module.meshOf(cooked);
          const parts = [still, swaying].filter((g): g is THREE.BufferGeometry => !!g?.getAttribute("position"));
          const plain = parts.map((g) => {
            const p = new THREE.BufferGeometry().setAttribute("position", g.getAttribute("position").clone());
            if (g.index) p.setIndex(g.index.clone());
            else p.setIndex([...Array(g.getAttribute("position").count).keys()]);
            return p;
          });
          const whole = plain.length > 1 ? mergeGeometries(plain) : plain[0];
          if (!whole) throw new Error(`${t.pkg.name} made nothing`);
          // Its parts stand in the world: into this object's space.
          whole.applyMatrix4(toObject);
          const g = geometryFromThree(whole as never);
          whole.dispose();
          return g;
        },
      };
    },
  };
}
