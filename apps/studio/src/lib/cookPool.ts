// Cooks off the page's thread, shared by a few workers (scene.worker.ts): scenes placed in the open one (generators.ts)
// and the graphs that read it or take seconds (graphContext.ts). A room of 28 placed scenes and 14 graphs held the page for tens of
// seconds as it opened, and for half a second or more at each edit near one. What waits is taken in order; asked again
// for the same thing, the newer takes the waiting one's place, and one under way still answers.
import type { GraphRecord, Id, RenderFlags, SceneDocument, Value } from "@3js-studio/scene";

import type { CookedGeometry } from "./cookMessage.ts";
import type { GraphReport } from "./graphReport.ts";

export type V3 = [number, number, number];

/** What a graph reads of its scene (packages/cook, GraphContext), as a message: what it asks, and what it is told. */
export type SceneAsk = ({ kind: "world"; box: { min: V3; max: V3 } } | { kind: "guide"; ref: string } | { kind: "mesh"; ref: string }) & {
  /** Asked by a graph it merges (Object Merge), named so: answered as from where that one stands. */
  of?: string;
};
export type SceneAnswer = { key: string; triangles: Float32Array } | { key: string; points: V3[]; closed: boolean } | { refused: string } | null;

export type PoolAsk =
  | {
      kind: "placement";
      doc: SceneDocument;
      id: Id;
      /** The open scene's own file, which nothing it places may place. */
      self: string | null;
      /** The placed documents this worker doesn't have yet, or has an older one of; null for one it has that isn't there any more. */
      files: [file: string, doc: SceneDocument | null][];
    }
  /** A placed scene cooked as the parts its copies are hung from (runtime's `cookParts`), with what is written in it. */
  | { kind: "parts"; file: string; written: [path: string, value: Value][]; files: [file: string, doc: SceneDocument | null][] }
  | {
      kind: "graph";
      graph: GraphRecord;
      at: Id;
      colour?: string;
      attributes: string[];
      /** The graphs it merges, and those they merge, by the names they are called by. */
      merges: Record<string, GraphRecord>;
      /** Only what it had to say is wanted, with its attributes' ranges: nothing is drawn of it. */
      reportOnly?: boolean;
    }
  /** To a graph's `asks`, in their order. */
  | { kind: "answers"; answers: SceneAnswer[] };

/** A light of a placed scene: in the open scene's unit, standing in the object space of the node that places it. */
export interface PlacedLight {
  /** The node that places it, then what it is of there: no node's id. */
  id: string;
  type: string;
  params: Record<string, Value>;
  matrix: number[];
}
export interface PlacedMesh {
  material: string;
  surface: CookedGeometry;
  edges: CookedGeometry | null;
  /** Where the two stand, when they come in the object's own space (placement.ts): a matrix's 16 numbers. */
  space?: number[];
  /** The scene whose document has its material (`CookedMesh.scene`). */
  scene?: string;
  /** Its render flags in the scenes placed, where one is off (`CookedMesh.render`). */
  render?: RenderFlags;
}
/** `cookParts`' answer as a message: matrices as their 16 numbers, each mesh with the lines the wireframe views draw, null when they are in its notes (placement.ts linesThatCame). */
export interface SentParts {
  meshes: [node: Id, { material: string; surface: CookedGeometry; edges: CookedGeometry | null; at?: number[] }[]][];
  lights: [node: Id, { type: string; params: Record<string, Value>; at: number[]; inside: string }[]][];
  problems: string[];
}
export interface CookedGraph {
  surface: CookedGeometry;
  instances: { geometry: CookedGeometry; matrices: Float32Array; count: number }[];
  /** What its cook had to say (`graphSays`). */
  said: string[];
  report: GraphReport;
}
export type PoolAnswer = { meshes: PlacedMesh[]; lights: PlacedLight[]; problems: string[] } | { parts: SentParts } | { graph: CookedGraph } | { report: GraphReport } | { asks: SceneAsk[] } | { error: string };

/** A worker as a job sees it, to choose one: the documents it was sent and the graphs it has cooked, whose steps it keeps. */
export interface Cook {
  worker: Worker;
  files: Map<string, SceneDocument | null>;
  graphs: Set<Id>;
  busy: { turn: number; job: CookJob; since: number } | null;
}

export interface CookJob {
  /** What it cooks: a newer job for the same takes a waiting one's place. */
  of: string;
  /** How much of what it needs a worker has already. */
  held(cook: Cook): number;
  /** Its message, for the worker it goes to. */
  ask(cook: Cook): PoolAsk;
  /** What the worker says: the next message for it, or nothing when that was the last. */
  said(answer: PoolAnswer): PoolAsk | void;
  /** The worker itself failed: the page must cook it. */
  failed(): void;
}

/** A few of the machine's cores: the page, the renderer and the other cooks need theirs. */
const MOST = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 4)));
/** Each holds an engine, the documents it was sent and the graphs' steps: let go when nothing was asked for this long. */
const IDLE_MS = 60_000;

const cooks: Cook[] = [];
const waiting = new Map<string, CookJob>();
let turns = 0;
let idle: ReturnType<typeof setTimeout> | null = null;

export function cookInPool(job: CookJob): void {
  waiting.set(job.of, job);
  // What is asked for in one pass is handed out once, together.
  queueMicrotask(next);
}
/**
 * Lets go of what waits; `stop` also ends one under way: at once for a thing that is gone, or once it has run for that many
 * milliseconds (done before that, its worker keeps the steps it made). Whether it was waiting.
 */
export function dropFromPool(of: string, stop: boolean | number = false): boolean {
  const waited = waiting.delete(of);
  if (stop === false) return waited;
  for (const cook of [...cooks]) {
    const { busy } = cook;
    if (busy?.job.of !== of) continue;
    const stopIt = () => {
      // Done meanwhile, and maybe at another job.
      if (cook.busy !== busy || !cooks.includes(cook)) return;
      end(cook);
      next();
    };
    const left = stop === true ? 0 : busy.since + stop - performance.now();
    if (left > 0) setTimeout(stopIt, left);
    else stopIt();
  }
  return waited;
}

function end(cook: Cook): void {
  cook.worker.terminate();
  cooks.splice(cooks.indexOf(cook), 1);
}

function start(): Cook {
  const cook: Cook = { worker: new Worker(new URL("./scene.worker.ts", import.meta.url), { type: "module" }), files: new Map(), graphs: new Set(), busy: null };
  cook.worker.onmessage = (e: MessageEvent<{ turn: number; answer: PoolAnswer }>) => {
    const { busy } = cook;
    if (busy?.turn !== e.data.turn) return;
    // Anything but a question is the last it says: the next job goes out before the page draws this one.
    if (!("asks" in e.data.answer)) {
      cook.busy = null;
      next();
    }
    const more = busy.job.said(e.data.answer);
    if (more && cook.busy === busy) cook.worker.postMessage({ turn: busy.turn, ask: more });
  };
  cook.worker.onerror = (e) => {
    console.error(`A cook stopped in its worker (the page takes it over): ${e.message}`);
    const { busy } = cook;
    end(cook);
    next();
    busy?.job.failed();
  };
  cooks.push(cook);
  return cook;
}

function next(): void {
  if (idle) clearTimeout(idle);
  idle = null;
  for (const [of, job] of waiting) {
    const cook = cooks.filter((c) => !c.busy).sort((a, b) => job.held(b) - job.held(a))[0] ?? (cooks.length < MOST ? start() : null);
    if (!cook) return;
    waiting.delete(of);
    cook.busy = { turn: ++turns, job, since: performance.now() };
    cook.worker.postMessage({ turn: turns, ask: job.ask(cook) });
  }
  if (cooks.every((c) => !c.busy)) idle = setTimeout(() => [...cooks].forEach(end), IDLE_MS);
}
