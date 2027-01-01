// Evaluating a graph: each node's result kept under a key of its operator, settings, the settings its expressions read
// and its inputs' keys; the scene a graph reads (World, Guide, Host Generator, Object Merge); settings and formulas.
// Part of packages/cook's procedural graphs (graph.ts re-exports them; docs/graphs.md).
import { baseObjectOf, type GraphNode, type GraphRecord, type Id, type Params, type SceneDocument } from "@3js-studio/scene";
import { compileExpression } from "../expression.ts";
import { forgetKept, Geometry, merge, type V3 } from "@open-formats/geo";
import { type GraphOperator } from "./types.ts";
import { num, int, str, clamp, polygons, splitTopLevel } from "./util.ts";
import { graphOperator, graphNodeLabel } from "./registry.ts";
import { rowsOf } from "./ops/volumes.ts";

export interface GraphNodeStats {
  points: number;
  primitives: number;
  ms: number;
  /** Found under its key rather than run (`ms` is then what it took when it ran). */
  cached: boolean;
  /** Point attributes it hands on, for the editor's info. */
  attributes: string[];
  problem?: string;
}

/** Finds another graph object's graph by its node's name or id (Object Merge); null when there is none. */
export type GraphLookup = (ref: string) => GraphRecord | null;

/**
 * What a graph reads of the scene it stands in, for the operators that do (World, Guide, Host Generator, Object Merge):
 * the editor or a host app gives it; each answer carries a key that changes when the answer does, which goes into the
 * reading node's own key. Everything is in the graph object's own space (Max's: Z up), where the graph works.
 */
export interface GraphContext {
  lookup?: GraphLookup;
  /** The world's triangles in a box, nine numbers each, read only when nothing is kept under the key. */
  world?(box: { min: V3; max: V3 }): { key: string; triangles(): Float32Array } | null;
  /** A Point's place or a Line's knots, by its node's name or id. */
  guide?(ref: string): { points: V3[]; closed: boolean; key: string } | null;
  /**
   * An object's triangles by its node's name or id, hidden or not (Volume from Objects), nine numbers each; `refused`: why
   * it can't be read (it is made from the graph that asks).
   */
  mesh?(ref: string): { key: string; triangles(): Float32Array } | { refused: string } | null;
  /** A host's generator: its key (its instance and the world it reads), and its cook, run only when nothing is kept under the key. */
  host?(pkg: string, seed: number, settings: Params, guides: Record<string, string>): { key: string; cook(): Geometry } | null;
  /** Another graph object's own context, for an Object Merge of it: its World and Guides are where it stands, not here. */
  contextFor?(ref: string): GraphContext | undefined;
}

/** Triangles (nine numbers each) as polygons over shared points, welded where corners meet. */
export function trianglesGeometry(tris: Float32Array): Geometry {
  const index = new Map<string, number>();
  const points: number[] = [];
  const faces: number[][] = [];
  const at = (k: number) => {
    const key = `${Math.round(tris[k]! * 1e5)},${Math.round(tris[k + 1]! * 1e5)},${Math.round(tris[k + 2]! * 1e5)}`;
    let p = index.get(key);
    if (p === undefined) {
      p = points.length / 3;
      index.set(key, p);
      points.push(tris[k]!, tris[k + 1]!, tris[k + 2]!);
    }
    return p;
  };
  for (let t = 0; t + 8 < tris.length; t += 9) {
    const a = at(t), b = at(t + 3), c = at(t + 6);
    if (a !== b && b !== c && a !== c) faces.push([a, b, c]);
  }
  return polygons(points, faces);
}

/** The lookup for a document: a node by id, else by name, through references to a graph object. */
export function graphLookupIn(doc: SceneDocument): GraphLookup {
  return (ref) => {
    const node = doc.nodes[ref] ?? Object.values(doc.nodes).find((n) => n.name === ref);
    const base = node?.object ? baseObjectOf(doc, node.object)?.base : undefined;
    return base?.kind === "graph" ? base.graph : null;
  };
}

export interface GraphResult {
  /** The result's content key: equal keys, equal geometry. */
  key: string;
  geometry: Geometry | null;
  problems: string[];
  stats: Record<Id, GraphNodeStats>;
  /** Why it holds nothing, where no node failed. */
  empty?: EmptyGraph;
}
/** The node that left nothing ("" for the graph itself), and what of it; `meant` where that is a Guide the graph says it can do without. */
export interface EmptyGraph {
  node: Id;
  why: string;
  meant?: true;
}

/** What is wrong with a graph's result, in words: the nodes that failed, or why it came out empty where it isn't meant to. */
export const graphSays = (r: Pick<GraphResult, "problems" | "empty">): string[] => (r.problems.length ? r.problems : r.empty && !r.empty.meant ? [`comes out empty: ${r.empty.why}`] : []);

const holdsNothing = (g: Geometry | null | undefined): boolean => !g || (!g.pointCount && !g.primitiveCount);

/**
 * What a geometry's own arrays hold in memory, about (arrays shared with another count in both). Its fields are counted
 * by the cache, once each: geometries derived from one share its `volumes`.
 */
export function bytesOf(g: Geometry): number {
  let n = g.pointOf.byteLength + g.primStart.byteLength + g.primKind.byteLength + g.primClosed.byteLength;
  for (const d of ["point", "vertex", "primitive", "detail"] as const) for (const a of g.attributes[d].values()) n += a.data.byteLength;
  return n;
}

type Field = Geometry["volumes"][number];

/**
 * Results by content key, the oldest dropped past the budget: a count and a size, whichever is reached first. By count
 * alone (256) a graph over a 100,000-point skin with twenty attributes, edited a few times, filled the page's memory.
 * Fields count too, once each however many results share one, and a field no result still holds is freed (`free()`):
 * one living in geo's kernel is otherwise kept until JavaScript's collector runs, which a tab cooking again and again
 * outran ("Array buffer allocation failed" in World, a tab after a dozen edits of a graph). Freeing waits
 * for the outermost evaluation to finish (`release`), as a result dropped mid-cook may still be some node's input.
 */
export class GraphCache {
  #map = new Map<string, { geometry: Geometry; ms: number; bytes: number }>();
  #bytes = 0;
  /** Each field held: by how many results, and the bytes counted when it was first held (a freed field reads 0). */
  #fields = new Map<Field, { count: number; bytes: number }>();
  #dropped = new Set<Field>();
  readonly budget: number;
  readonly bytes: number;
  constructor(budget = 256, bytes = 384 * 1024 * 1024) {
    this.budget = budget;
    this.bytes = bytes;
  }
  #hold(g: Geometry) {
    for (const f of new Set(g.volumes)) {
      const held = this.#fields.get(f);
      if (held) held.count++;
      else {
        const bytes = f.freed ? 0 : f.byteLength;
        this.#bytes += bytes;
        this.#fields.set(f, { count: 1, bytes });
      }
      this.#dropped.delete(f);
    }
  }
  #let(g: Geometry) {
    for (const f of new Set(g.volumes)) {
      const held = this.#fields.get(f);
      if (!held) continue;
      if (--held.count > 0) continue;
      this.#fields.delete(f);
      this.#bytes -= held.bytes;
      this.#dropped.add(f);
    }
  }
  /**
   * What geo keeps for a geometry (its graph, its triangle tree: `keptOf`) dropped with the last result holding it:
   * memory the budget can't see, as large as the geometry for a room's skin (geo 0.3.7).
   */
  #forget(g: Geometry) {
    for (const e of this.#map.values()) if (e.geometry === g) return;
    forgetKept(g);
  }
  /** Frees the fields no result holds any more: called when the outermost evaluation is done. */
  release(keep: readonly Field[] = []) {
    const kept = new Set(keep);
    for (const f of [...this.#dropped]) {
      if (kept.has(f)) continue;
      if (!this.#fields.has(f) && !f.freed) f.free();
      this.#dropped.delete(f);
    }
  }
  get(key: string) {
    const g = this.#map.get(key);
    if (g) {
      this.#map.delete(key);
      this.#map.set(key, g);
    }
    return g;
  }
  set(key: string, g: { geometry: Geometry; ms: number }) {
    const had = this.#map.get(key);
    const entry = { ...g, bytes: bytesOf(g.geometry) };
    // Held before the old one is let go, so a field both share isn't counted as dropped.
    this.#hold(entry.geometry);
    if (had) {
      this.#bytes -= had.bytes;
      this.#let(had.geometry);
      // Set again, it is the newest: taken out first so it goes to the end of the order.
      this.#map.delete(key);
      if (had.geometry !== entry.geometry) this.#forget(had.geometry);
    }
    this.#map.set(key, entry);
    this.#bytes += entry.bytes;
    while (this.#map.size > 1 && (this.#map.size > this.budget || this.#bytes > this.bytes)) {
      const oldest = this.#map.keys().next().value!;
      const gone = this.#map.get(oldest)!;
      this.#bytes -= gone.bytes;
      this.#let(gone.geometry);
      this.#map.delete(oldest);
      this.#forget(gone.geometry);
    }
  }
  get size() {
    return this.#map.size;
  }
  /** The bytes counted against the budget: the results' arrays and their fields, each field once. */
  get bytesHeld() {
    return this.#bytes;
  }
  /** The fields held, how many. */
  get fieldCount() {
    return this.#fields.size;
  }
  clear() {
    this.shed();
  }
  /** Every result dropped and its fields freed, but those in `keep` (what a cook in progress still reads). */
  shed(keep: readonly Field[] = []) {
    const all = [...this.#map.values()].map((e) => e.geometry);
    for (const g of all) this.#let(g);
    this.#map.clear();
    for (const g of new Set(all)) forgetKept(g);
    this.#bytes = 0;
    this.release(keep);
  }
}

export const shared = new GraphCache();

export function fnv(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + text.length.toString(36);
}

/**
 * The geometry a graph makes at a node (its output when left out), each node above it evaluated once and kept by its
 * content. An operator that fails says so for its node and hands on nothing; what is below it still cooks with what it has.
 */
export function evaluateGraph(graph: GraphRecord, at: Id | null = graph.output, cache: GraphCache = shared, context: GraphContext = {}, depth = 0): GraphResult {
  const lookup = context.lookup;
  /**
   * Out of memory: every cached result dropped and its fields freed but those this cook still reads, then the step tried
   * once more. Only in the outermost evaluation: inside an Object Merge's, the graph that merges it holds results this
   * one can't see, whose fields shedding would free under it.
   */
  const outOfMemory = (error: unknown) => depth === 0 && (error instanceof RangeError || /allocation failed|out of memory/i.test(String(error)));
  const shedFor = (held: (Geometry | null | undefined)[]) => cache.shed([...results.values(), ...held].flatMap((g) => g?.volumes ?? []));
  const settings = settingsOf(graph);
  const colours = coloursOf(graph);
  const stats: Record<Id, GraphNodeStats> = {};
  const problems: string[] = [];
  const keys = new Map<Id, string>();
  const results = new Map<Id, Geometry | null>();
  /** Nodes that failed, or wait on one that did: what is below them doesn't run. */
  const failed = new Set<Id>();
  const visit = (id: Id, depth: number): Geometry | null => {
    if (results.has(id)) return results.get(id)!;
    const node = graph.nodes[id];
    if (!node || depth > 2000) return null;
    if (node.op === "objectMerge@1") return merged(id, node);
    if (node.op === "world@1" || node.op === "guide@1" || node.op === "hostGenerator@1" || node.op === "volumeFromObjects@1") return fromScene(id, node);
    const op = graphOperator(node.op);
    // Its numbers, any written over the graph's settings ("=reach * 1.25") or its first input's detail attributes
    // ("=12 + round(patchCount / 5)", Houdini's detail() in a parameter) worked out once its inputs are cooked. A
    // switch's own are worked out first, from the settings alone: it cooks only the input it picks (Houdini's Switch,
    // Blender's Switch), and the others never run.
    const given = withColours(node.params, colours);
    let params = given;
    let paramProblem: string | undefined;
    const resolve = (detail?: Geometry | null) => {
      try {
        params = op ? resolveParams(op, given, settings, detail ?? undefined) : given;
        paramProblem = undefined;
      } catch (error) {
        paramProblem = error instanceof Error ? error.message : String(error);
      }
    };
    if (node.op === "switch@1") resolve();
    const lazy = node.op === "switch@1" && !paramProblem ? clamp(Math.round(num(params, "index", 0)), 0, Math.max(0, node.inputs.length - 1)) : -1;
    const inputs = node.inputs.map((i, k) => (i && (lazy < 0 || k === lazy) ? visit(i, depth + 1) : null));
    if (node.op !== "switch@1") resolve(inputs[0]);
    const failedInput = node.inputs.find((i, k) => i && (lazy < 0 || k === lazy) && failed.has(i));
    // The settings its expressions read are part of what it is (a setting changed must cook it again).
    const read = settingsReadBy(op, params, settings).map((n) => `${n}=${settings[n]}`).join(";");
    const key = fnv(`${node.op}|${node.bypass ? 1 : 0}|${JSON.stringify(params)}|${read}|${node.inputs.map((i, k) => (i && (lazy < 0 || k === lazy) ? keys.get(i) ?? "?" : "-")).join(",")}`);
    keys.set(id, key);
    let out: Geometry | null = null;
    const started = performance.now();
    let cached = false;
    let ms = 0;
    let problem: string | undefined;
    // An input that failed first: a setting reading its detail can't be worked out without it.
    if (failedInput) problem = `waits on ${graphNodeLabel(graph.nodes[failedInput]!)}, which failed`;
    else if (paramProblem) problem = paramProblem;
    else if (!op) problem = `${node.op} isn't an operator this cooker knows`;
    else if (node.bypass) out = inputs[0] ?? null;
    else {
      const kept = cache.get(key);
      cached = !!kept;
      out = kept?.geometry ?? null;
      ms = kept?.ms ?? 0;
      if (!kept) {
        const attempt = () => {
          out = op.run(inputs, params, { settings });
          ms = performance.now() - started;
          cache.set(key, { geometry: out, ms });
        };
        try {
          attempt();
        } catch (error) {
          // Out of memory (WebAssembly's, where geo's kernels keep their fields, or JavaScript's): every cached result
          // dropped, its fields freed but those this cook still holds, and the operator tried once more. A tab cooking
          // again and again fills WebAssembly's memory with fields only the collector frees, and the next cook, whichever
          // it was, failed ("Array buffer allocation failed").
          if (outOfMemory(error)) {
            console.warn(`${graphNodeLabel(node)}: ${String(error)}; the cache shed and the operator tried again`, error instanceof Error ? error.stack : "");
            shedFor(inputs);
            try {
              attempt();
            } catch (again) {
              problem = again instanceof Error ? again.message : String(again);
            }
          } else problem = error instanceof Error ? error.message : String(error);
        }
      }
      // "No attribute wander" of a node nothing reaches is put right where the points went, not in this one.
      const dry = problem ? nothingIn(node) : "";
      if (dry) problem += ` (${dry})`;
    }
    // Only the node that failed is a problem of the graph; what waits on it says so in its own stats.
    if (problem) failed.add(id);
    if (problem && !failedInput) problems.push(`${graphNodeLabel(node)}: ${problem}`);
    stats[id] = {
      points: out?.pointCount ?? 0,
      primitives: out?.primitiveCount ?? 0,
      ms,
      cached,
      attributes: out ? [...out.attributes.point.keys()].filter((n) => !out!.get("point", n)?.anonymous) : [],
      ...(problem ? { problem } : {}),
    };
    results.set(id, out);
    return out;
  };
  /** Object Merge: the other graph's output, under its own key, so this changes exactly when that does. */
  const merged = (id: Id, node: GraphNode): Geometry | null => {
    const ref = typeof node.params.object === "string" ? node.params.object : "";
    const other = ref && lookup ? lookup(ref) : null;
    let out: Geometry | null = null;
    let problem: string | undefined;
    if (!ref) problem = "names no object";
    else if (!other) problem = `no graph object is called "${ref}"`;
    else if (other === graph || depth > 16) problem = "merges itself, however far round";
    else {
      const r = evaluateGraph(other, other.output, cache, context.contextFor?.(ref) ?? { ...(lookup ? { lookup } : {}), ...(context.contextFor ? { contextFor: context.contextFor } : {}) }, depth + 1);
      out = node.bypass ? null : r.geometry;
      keys.set(id, `merge|${r.key}`);
      if (r.problems.length) problem = `${ref}: ${r.problems[0]}`;
      else if (r.empty) mergedEmpty.set(id, { why: `${ref} comes out empty: ${r.empty.why}`, ...(r.empty.meant && { meant: true }) });
    }
    if (!keys.has(id)) keys.set(id, `merge|${ref}|none`);
    if (problem) (failed.add(id), problems.push(`${graphNodeLabel(node)}: ${problem}`));
    stats[id] = { points: out?.pointCount ?? 0, primitives: out?.primitiveCount ?? 0, ms: 0, cached: true, attributes: out ? [...out.attributes.point.keys()] : [], ...(problem ? { problem } : {}) };
    results.set(id, out);
    return out;
  };
  /** World, Guide and Host Generator: what the context answers, kept under its key (a host's cook is the costly one). */
  const fromScene = (id: Id, node: GraphNode): Geometry | null => {
    let p = node.params;
    let out: Geometry | null = null;
    let problem: string | undefined;
    let key = "";
    let ms = 0;
    let cached = false;
    let ms0: number | undefined;
    /** It failed for want of its input, which says why itself. */
    let waits = false;
    const started = performance.now();
    // Out of memory reading the scene (World's triangles, a host's cook): shed and asked once more, as an operator is.
    for (let tries = 0; tries < 2; tries++)
    try {
      problem = undefined;
      // Its numbers may be formulas over the graph's settings, as any node's.
      const op = graphOperator(node.op);
      if (op) p = resolveParams(op, node.params, settings);
      // Bypassed, it hands on nothing and asks the scene nothing (a host's cook is the costly one).
      if (node.bypass) {
        key = fnv(`${node.op}|bypassed`);
        // One with an input of its own kind passes that on, as any operator does.
        const from = node.op === "volumeFromObjects@1" ? node.inputs[0] : null;
        if (from) {
          out = visit(from, 1);
          key = keys.get(from) ?? key;
          if (failed.has(from)) {
            problem = `waits on ${graphNodeLabel(graph.nodes[from]!)}, which failed`;
            waits = true;
          }
        }
      }
      else if (node.op === "world@1") {
        const s = num(p, "size", 6) / 2;
        let box = { min: [-s, -s, -num(p, "below", 1)] as V3, max: [s, s, num(p, "above", 3)] as V3 };
        // Fit To: the box round what is wired in, grown by the margin.
        const fitId = node.inputs[0];
        const fit = fitId ? visit(fitId, 1) : null;
        const FP = fit?.get("point", "position")?.data;
        if (fit && FP && fit.pointCount) {
          const m = Math.max(0, num(p, "margin", 0.5));
          const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
          for (let i = 0; i < fit.pointCount; i++)
            for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k]!, FP[i * 3 + k]!)), (hi[k] = Math.max(hi[k]!, FP[i * 3 + k]!));
          box = { min: [lo[0] - m, lo[1] - m, lo[2] - m], max: [hi[0] + m, hi[1] + m, hi[2] + m] };
        }
        const answer = context.world?.(box);
        if (!answer) problem = "this graph stands in no world (the scene gives none here)";
        else {
          key = fnv(`world|${JSON.stringify(box)}|${answer.key}`);
          const kept = cache.get(key);
          out = kept?.geometry ?? trianglesGeometry(answer.triangles());
          // The box it read, for what makes a skin of it to keep to (a wall's triangles reach far past it).
          if (!kept) {
            out.add("detail", "worldMin", { size: 3 }).data.set(box.min);
            out.add("detail", "worldMax", { size: 3 }).data.set(box.max);
          }
          cached = !!kept;
          if (!kept) cache.set(key, { geometry: out, ms: performance.now() - started });
        }
      } else if (node.op === "guide@1") {
        const ref = str(p, "object", "");
        const answer = ref ? context.guide?.(ref) : null;
        if (!ref) problem = "names no object";
        else if (!answer && p.optional === true) {
          key = fnv(`guide|${ref}|none`);
          out = new Geometry();
        } else if (!answer) problem = `no Point or Line is called "${ref}"`;
        else {
          key = fnv(`guide|${answer.key}`);
          const g = new Geometry();
          g.addPoints(answer.points.flat());
          if (answer.points.length > 1) g.addPrimitive("polyline", answer.points.map((_, k) => k), answer.closed);
          out = g;
        }
      } else if (node.op === "volumeFromObjects@1") {
        const from = node.inputs[0];
        const start = from ? visit(from, 1) : null;
        if (from && failed.has(from)) {
          problem = `waits on ${graphNodeLabel(graph.nodes[from]!)}, which failed`;
          waits = true;
          break;
        }
        // Every one is asked for before the first that can't be read is said: a worker sends the page all it asks at once.
        const read: { key: string; triangles(): Float32Array }[] = [];
        let first: unknown;
        for (const [k, { object }] of rowsOf(p).entries())
          try {
            if (!object) throw new Error(`object ${k + 1} of its list has no name`);
            if (!context.mesh) throw new Error("this graph stands in no scene here to read objects from");
            const answer = context.mesh(object);
            if (!answer) throw new Error(`no object with a surface is called "${object}"`);
            if ("refused" in answer) throw new Error(answer.refused);
            read.push(answer);
          } catch (error) {
            first ??= error;
          }
        if (first) throw first;
        key = fnv(`${node.op}|${JSON.stringify(p)}|${from ? keys.get(from) : "-"}|${read.map((r) => r.key).join("|")}`);
        const kept = cache.get(key);
        cached = !!kept;
        out = kept?.geometry ?? op!.run([start], p, {
          settings,
          meshes: read.map((r, k) => {
            const triangles = r.triangles();
            if (!triangles.length) throw new Error(`${rowsOf(p)[k]!.object} has no surface`);
            return triangles;
          }),
        });
        if (!kept) cache.set(key, { geometry: out, ms: performance.now() - started });
        else ms0 = kept.ms;
      } else {
        const pkg = str(p, "package", "");
        const settings = (p.settings && typeof p.settings === "object" && !Array.isArray(p.settings) ? p.settings : {}) as Params;
        const guides = (p.guides && typeof p.guides === "object" && !Array.isArray(p.guides) ? p.guides : {}) as Record<string, string>;
        if (!pkg) problem = "names no package";
        else if (!context.host) problem = "no host app is loaded here to cook it";
        else {
          const answer = context.host(pkg, int(p, "seed", 1), settings, guides);
          if (!answer) problem = `no host app has a package "${pkg}"`;
          else {
            key = fnv(`host|${answer.key}`);
            const kept = cache.get(key);
            cached = !!kept;
            out = kept?.geometry ?? answer.cook();
            if (!kept) cache.set(key, { geometry: out, ms: performance.now() - started });
            else ms0 = kept.ms;
          }
        }
      }
      break;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      // An allocation that failed says where (the page's log: page_errors), as nothing on screen does.
      if (error instanceof RangeError) console.warn(`${graphNodeLabel(node)}: ${problem}`, error.stack ?? "");
      if (tries > 0 || !outOfMemory(error)) break;
      shedFor([]);
    }
    ms = ms0 ?? performance.now() - started;
    keys.set(id, key || fnv(`${node.op}|${JSON.stringify(p)}|none`));
    if (problem) failed.add(id);
    if (problem && !waits) problems.push(`${graphNodeLabel(node)}: ${problem}`);
    stats[id] = { points: out?.pointCount ?? 0, primitives: out?.primitiveCount ?? 0, ms, cached, attributes: out ? [...out.attributes.point.keys()] : [], ...(problem ? { problem } : {}) };
    results.set(id, out);
    return out;
  };
  /** What a merged graph said of being empty itself, by the node that merges it. */
  const mergedEmpty = new Map<Id, Omit<EmptyGraph, "node">>();
  const socketOf = (node: GraphNode, k: number) => {
    const op = graphOperator(node.op);
    return op?.inputs[op.many ? 0 : k] ?? `input ${k + 1}`;
  };
  const lostInput = (node: GraphNode): string => {
    const k = node.inputs.findIndex((i) => i && !graph.nodes[i]);
    return k < 0 ? "" : `${socketOf(node, k)} is wired to a node that isn't there (${node.inputs[k]})`;
  };
  /** Why a node's first input holds nothing; "" where it holds something, or it takes none. */
  const nothingIn = (node: GraphNode): string => {
    const from = node.inputs[0];
    if (!graphOperator(node.op)?.inputs.length || (from && !holdsNothing(results.get(from)))) return "";
    return lostInput(node) || (from ? whyEmpty(from).why : `nothing is wired into ${socketOf(node, 0)}`);
  };
  /** The node that left nothing on the way to `id`, itself empty though nothing failed. */
  const whyEmpty = (id: Id): EmptyGraph => {
    const node = graph.nodes[id]!;
    const label = graphNodeLabel(node);
    const say = (what: string, meant?: true): EmptyGraph => ({ node: id, why: `${label}: ${what}`, ...(meant && { meant }) });
    const op = graphOperator(node.op);
    if (node.op === "world@1" && !node.bypass) return say("nothing of the scene stands in the box it reads");
    if (node.op === "guide@1" && !node.bypass) return say(`no Point or Line is called "${str(node.params, "object", "")}" (it is optional)`, true);
    const merged = mergedEmpty.get(id);
    if (merged) return say(merged.why, merged.meant);
    const lost = lostInput(node);
    if (lost) return say(lost);
    // Of a switch, the input it picks alone was cooked.
    const wired = node.inputs.flatMap((i, k) => (i && results.has(i) ? [{ from: i, k }] : []));
    if (node.bypass) return wired[0]?.k === 0 ? whyEmpty(wired[0].from) : say("is bypassed, with nothing to pass on");
    const dry = wired.find(({ from }) => holdsNothing(results.get(from)));
    if (dry?.k === 0) return whyEmpty(dry.from);
    if (dry) return say(`nothing comes into ${socketOf(node, dry.k)} (${whyEmpty(dry.from).why})`);
    const taken = wired.length ? results.get(wired[0]!.from)!.pointCount : 0;
    if (wired.length) return say(`nothing is left of ${taken ? `the ${taken} points` : "the volume"} it takes in`);
    return say(op?.inputs.length ? `nothing is wired into ${socketOf(node, 0)}` : "makes nothing with these settings");
  };
  const geometry = at ? visit(at, 0) : null;
  const empty = !holdsNothing(geometry) || problems.length ? undefined : !at ? { node: "", why: "no node is its output" } : !graph.nodes[at] ? { node: "", why: `its output is a node that isn't there (${at})` } : whyEmpty(at);
  // The outermost evaluation frees what the cache let go, except the fields of what it hands back.
  if (depth === 0) cache.release(geometry?.volumes);
  return { key: (at && keys.get(at)) || "", geometry, problems, stats, ...(empty && { empty }) };
}

/** Whether a graph reads the scene around it (World, Guide, Host Generator or Volume from Objects): cooked again when the scene changes. */
export const graphReadsScene = (graph: GraphRecord): boolean =>
  Object.values(graph.nodes).some((n) => n.op === "world@1" || n.op === "guide@1" || n.op === "hostGenerator@1" || n.op === "volumeFromObjects@1");

/** The objects a graph's Volume from Objects nodes list, by name or id. */
export const graphPieces = (graph: GraphRecord): string[] => Object.values(graph.nodes).flatMap((n) => (n.op === "volumeFromObjects@1" ? rowsOf(n.params).flatMap((r) => (r.object ? [r.object] : [])) : []));

/** Whether a graph can take seconds to cook: it holds an operator that does (`slow`), or merges a graph that does. */
export function graphIsSlow(graph: GraphRecord, lookup?: GraphLookup, seen = new Set<GraphRecord>()): boolean {
  if (seen.has(graph)) return false;
  seen.add(graph);
  const slow = (n: GraphNode) => {
    const of = graphOperator(n.op)?.slow;
    return !n.bypass && (typeof of === "function" ? of(n.params) : !!of);
  };
  if (Object.values(graph.nodes).some(slow)) return true;
  return graphMerges(graph).some((ref) => {
    const other = lookup?.(ref);
    return !!other && graphIsSlow(other, lookup, seen);
  });
}

/** The objects a graph's Object Merge nodes name (by name or id), for whoever must cook it again when they change. */
export const graphMerges = (graph: GraphRecord): string[] =>
  Object.values(graph.nodes).flatMap((n) => (n.op === "objectMerge@1" && typeof n.params.object === "string" && n.params.object ? [n.params.object] : []));

/** A graph's settings as numbers by name. */
export function settingsOf(graph: GraphRecord): Record<string, number> {
  // With no prototype: an expression naming "constructor" or "toString" must not find one of Object's. Colour settings
  // aren't numbers: expressions don't see them.
  return Object.assign(Object.create(null) as Record<string, number>, Object.fromEntries(Object.entries(graph.settings ?? {}).filter(([, s]) => s.color === undefined).map(([name, s]) => [name, s.value])));
}

/** The graph's colour settings, by name, as "#rrggbb". */
export function coloursOf(graph: GraphRecord): Record<string, string> {
  return Object.fromEntries(Object.entries(graph.settings ?? {}).flatMap(([name, s]) => (typeof s.color === "string" ? [[name, s.color]] : [])));
}

/**
 * A node's settings with every "=name" naming a colour setting replaced by its colour, however deep (a ramp's stops):
 * the node is then keyed by the colour itself, so changing a palette entry cooks again what uses it.
 */
export function withColours(params: Params, colours: Record<string, string>): Params {
  if (!Object.keys(colours).length) return params;
  const swap = (v: unknown): unknown => {
    if (typeof v === "string" && v.startsWith("=") && colours[v.slice(1).trim()] !== undefined) return colours[v.slice(1).trim()];
    if (Array.isArray(v)) return v.map(swap);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
    return v;
  };
  return swap(params) as Params;
}

export const compiled = new Map<string, ReturnType<typeof compileExpression>>();
/**
 * A node's settings with any number written over the graph's settings (a string starting "=") worked out: an integer
 * rounded, a yes-or-no not 0. A name it doesn't know is refused with the settings there are.
 */
export function resolveParams(op: GraphOperator, params: Params, settings: Record<string, number>, detail?: Geometry): Params {
  let out: Params | null = null;
  for (const spec of op.params) {
    const v = params[spec.name];
    if (typeof v !== "string" || !v.startsWith("=") || (spec.kind !== "number" && spec.kind !== "integer" && spec.kind !== "boolean")) continue;
    const text = v.slice(1);
    let c = compiled.get(text);
    if (!c) {
      c = compileExpression(text);
      if (compiled.size > 2000) compiled.clear();
      compiled.set(text, c);
    }
    const fromDetail = (n: string, k: number) => {
      const a = detail?.get("detail", n);
      return a && k < a.size ? (a.data[k] as number) : undefined;
    };
    for (const name of c.reads)
      if (settings[name] === undefined && fromDetail(name, 0) === undefined)
        throw new Error(`${spec.label}: there is no setting "${name}"${Object.keys(settings).length ? ` (${Object.keys(settings).join(", ")})` : ""}${detail ? ", nor a detail attribute of its first input" : ""}`);
    const value = c.run({ ptnum: 0, npoints: detail?.pointCount ?? 0, attribute: (n, k) => (settings[n] !== undefined ? (k === 0 ? settings[n] : undefined) : fromDetail(n, k)) });
    out ??= { ...params };
    out[spec.name] = spec.kind === "integer" ? Math.round(value) : spec.kind === "boolean" ? value !== 0 : value;
  }
  return out ?? params;
}

/** The graph's settings a node's expressions read (Attribute Math reads a setting where no attribute has its name). */
export function settingsReadBy(op: GraphOperator | undefined, params: Params, settings: Record<string, number>): string[] {
  const names = new Set<string>();
  const texts = (op?.expressions ?? []).flatMap((name) => (typeof params[name] === "string" ? splitTopLevel(params[name] as string) : []));
  for (const text of texts) {
    let c = compiled.get(text);
    if (!c) {
      try {
        c = compileExpression(text);
      } catch {
        continue;
      }
      if (compiled.size > 2000) compiled.clear();
      compiled.set(text, c);
    }
    for (const n of c.reads) if (settings[n] !== undefined) names.add(n);
  }
  return [...names].sort();
}

/** Every node a node's result depends on, itself included. */
export function graphUpstream(graph: GraphRecord, id: Id): Set<Id> {
  const seen = new Set<Id>();
  const walk = (n: Id) => {
    if (seen.has(n) || !graph.nodes[n]) return;
    seen.add(n);
    for (const i of graph.nodes[n]!.inputs) if (i) walk(i);
  };
  walk(id);
  return seen;
}
