// Work a heavy scene would otherwise do on the page's thread, stalling the views for seconds as it opens (measured on a
// scene of 65 MB with its maps): its file zipped for autosave and Save, that file sent to the dev server's copy of the sessions, and
// its maps encoded as PNG for boa-ray. Each goes to one worker, in order; what the page still holds is copied, never given away.
import { zipSync } from "three/addons/libs/fflate.module.js";

import type { Charts } from "./bake/pages.ts";
import { NotKept } from "./keeping.ts";
import { notLoaded, workerMissing } from "./notLoaded.ts";
import type { Comparison } from "./photoNumbers.ts";

/** A zip's files as fflate takes them: bytes, or bytes stored as they are (`level: 0`, for what is compressed already). */
export type ZipFiles = Record<string, Uint8Array | [Uint8Array, { level: 0 }]>;

/** How long the worker may say nothing with work in hand before it is taken for dead: some ways of dying (short of memory) tell the page nothing. */
const SILENT_MS = 5 * 60_000;
let worker: Worker | null = null;
let watchdog: ReturnType<typeof setTimeout> | null = null;
/** Its file didn't come, the last time it was asked for. */
let gone = false;
let nextId = 0;
const waiting = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();

/** The worker's file didn't come: it is loaded at the first job, which may be long after the page, with another version on the site by then. */
class NeverCame extends NotKept {}
/** What the worker sends as it starts (`HERE` in offPage.worker.ts): without it, one that failed is one whose file never came. That is said on the page. */
const isHere = (e: MessageEvent<{ id?: number }>) => e.data.id === -1;
function neverCame(came: boolean, e: ErrorEvent): boolean {
  const missing = !came && !e.message;
  if (missing) workerMissing();
  return missing;
}
const NOT_HERE = "part of 3js Studio couldn't be loaded";
/** The worker is gone: what waits for it fails, to be tried again, and the next job starts another. */
function lost(which: Worker, why: string, Failed = NotKept): void {
  if (which !== worker) return;
  worker = null;
  which.terminate();
  const jobs = [...waiting.values()];
  waiting.clear();
  watch();
  for (const w of jobs) w.fail(new Failed(why));
}
function watch(): void {
  if (watchdog) clearTimeout(watchdog);
  const of = worker;
  watchdog = of && waiting.size ? setTimeout(() => lost(of, "the part of the page that packs it stopped answering"), SILENT_MS) : null;
}

function run<T>(job: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    const made = (worker = new Worker(new URL("./offPage.worker.ts", import.meta.url), { type: "module" }));
    let came = false;
    made.onerror = (e) => {
      gone = neverCame(came, e);
      lost(made, `the part of the page that packs it failed${e.message ? `: ${e.message}` : ""}`, gone ? NeverCame : NotKept);
    };
    made.onmessageerror = () => lost(made, "the part of the page that packs it gave back what can't be read");
    made.onmessage = (e: MessageEvent<{ id: number; value?: unknown; error?: string }>) => {
      came = true;
      if (isHere(e)) return;
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.error !== undefined) w?.fail(new Error(e.data.error));
      else w?.done(e.data.value);
      watch();
    };
  }
  const id = nextId++;
  return new Promise<T>((done, fail) => {
    waiting.set(id, { done: done as (v: unknown) => void, fail });
    try {
      worker!.postMessage({ id, ...job }, transfer);
    } catch (error) {
      // Not taken (too large to copy).
      waiting.delete(id);
      throw error;
    }
    if (!watchdog) watch();
  });
}

/**
 * fflate's zipSync, in the worker: the files are copied to it (the page keeps its own). Here, where the worker's file can't be had: autosave, Save
 * and the reload that would mend it all go through this, and a stall is better than a scene that can't be kept. Once the site has another version
 * it won't come any more, so the scene isn't copied for it again.
 */
export async function zipOffPage(files: ZipFiles, level = 6): Promise<Uint8Array> {
  const here = () => zipSync(files, { level: level as 6 });
  if (gone && notLoaded.value === "updated") return here();
  return run<Uint8Array>({ kind: "zip", files, level }).catch((error: unknown) => {
    if (error instanceof NeverCame) return here();
    throw error;
  });
}

/** A PUT to the dev server, in the worker; true when it took it. */
export const putOffPage = (url: string, body: Uint8Array | string): Promise<boolean> => {
  const own = typeof body === "string" ? body : body.slice().buffer;
  return run({ kind: "put", url, body: own }, typeof own === "string" ? [] : [own]);
};

/** A picture as a WebP so many pixels wide and at most so many bytes, its bitmap given away; null when this browser can't write one that fits. */
export const webpOffPage = (bitmap: ImageBitmap, width: number, most: number): Promise<Blob | null> => run({ kind: "webp", bitmap, width, most }, [bitmap]);

/**
 * Surfaces cut into flat charts (bake/pages.ts `unwrapped`) in a worker of their own: a dense one takes seconds, a save
 * doesn't wait behind it, and a stop ends it at once.
 */
export class Unwrapper {
  #worker: Worker | null = null;
  #came = false;
  /** One at a time. Null for a surface that can't be cut, whatever the reason; fails where the worker's file didn't come, as every surface would be lost. */
  unwrap(positions: Float32Array, signal?: AbortSignal): Promise<Charts | null> {
    signal?.throwIfAborted();
    const worker = (this.#worker ??= new Worker(new URL("./offPage.worker.ts", import.meta.url), { type: "module" }));
    return new Promise((done, fail) => {
      const stop = () => (this.dispose(), fail(signal!.reason));
      const over = (charts: Charts | null) => (signal?.removeEventListener("abort", stop), done(charts));
      signal?.addEventListener("abort", stop, { once: true });
      worker.onmessage = (e: MessageEvent<{ id: number; value?: Charts | null }>) => (isHere(e) ? (this.#came = true) : over(e.data.value ?? null));
      worker.onmessageerror = () => (this.dispose(), over(null));
      worker.onerror = (e) => {
        const missing = neverCame(this.#came, e);
        this.dispose();
        if (!missing) return over(null);
        signal?.removeEventListener("abort", stop);
        fail(new Error(`Not exported: ${NOT_HERE}, the one that cuts surfaces flat for the file's pictures.`));
      };
      worker.postMessage({ id: 0, kind: "unwrap", positions });
    });
  }
  dispose(): void {
    this.#worker?.terminate();
    this.#worker = null;
    this.#came = false;
  }
}

/** A picture's mean colour, linear, `srgb` when it holds colour and not data; its bitmap given away. */
export const meanOffPage = (bitmap: ImageBitmap, srgb: boolean): Promise<[number, number, number]> => run({ kind: "mean", bitmap, srgb }, [bitmap]);

/** A material's square as the GPU gave it back, four numbers a pixel, and the photograph's crop to hold it against. */
export interface PhotoAsk {
  photo: ImageBitmap;
  material: { data: Uint16Array | Float32Array; width: number; height: number };
  /** The size both are brought to for the comparison. */
  width: number;
  height: number;
  /** How wide both are, in `unit`. */
  across: number;
  unit: string;
  /** The answer's picture: how wide each of the two is, in pixels. */
  shown: number;
}
/**
 * The two compared in numbers, and side by side at one light level as a PNG in base64, the material on the left; both pictures given away.
 * In a worker of its own: a large photograph takes seconds, which a save doesn't wait behind, and what it held goes with it.
 */
export function photoOffPage(ask: PhotoAsk): Promise<{ comparison: Comparison; png: string; width: number; height: number }> {
  const worker = new Worker(new URL("./offPage.worker.ts", import.meta.url), { type: "module" });
  let late: ReturnType<typeof setTimeout>;
  let came = false;
  return new Promise<{ comparison: Comparison; png: string; width: number; height: number }>((done, fail) => {
    const stopped = (why = "") => fail(new Error(`The comparison stopped${why && `: ${why}`}. A smaller crop takes less memory.`));
    worker.onmessage = (e: MessageEvent<{ id: number; value?: unknown; error?: string }>) => (isHere(e) ? (came = true) : e.data.error !== undefined ? fail(new Error(e.data.error)) : done(e.data.value as { comparison: Comparison; png: string; width: number; height: number }));
    worker.onerror = (e) => (neverCame(came, e) ? fail(new Error(`The comparison wasn't made: ${NOT_HERE}.`)) : stopped(e.message));
    worker.onmessageerror = () => stopped();
    late = setTimeout(() => stopped("no answer in a minute"), 60_000);
    worker.postMessage({ id: 0, kind: "photo", ask }, [ask.photo, ask.material.data.buffer]);
  }).finally(() => (clearTimeout(late), worker.terminate()));
}

/** An image as PNG bytes, drawn and encoded in the worker: a bitmap of its own (given away), or RGBA pixels (copied). */
export const pngOffPage = (image: ImageBitmap | { data: ArrayLike<number>; width: number; height: number }): Promise<Uint8Array> =>
  image instanceof ImageBitmap
    ? run({ kind: "png", bitmap: image }, [image])
    : run({ kind: "png", pixels: { data: new Uint8ClampedArray(image.data as ArrayLike<number>), width: image.width, height: image.height } });
