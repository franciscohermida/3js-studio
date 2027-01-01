// boa-ray on the page's GPU (WebGPU): the renderer runs in a dedicated worker (GpuRemote, ./gpu-worker.ts), so reading a
// scene and building it don't hold the page's thread; whether a scene is one the GPU kernel renders; the bindings loaded
// on the page for the bake (./bake.ts), which still runs there.
import init, { last_panic, memory_bytes } from "./wasm/boa_ray_wasm.js";
import type { Look } from "./card";
import type { Compiled, ToCompile } from "./compile-worker";
import type { Decoded, Encoded } from "./decode-worker";
import type { FromGpu, GpuPicture, GpuState, Picture, ToGpu } from "./gpu-worker";

let ready: Promise<unknown> | null = null;
/** Why the module can't be used again, once it has run out of memory or panicked. */
let ended: Error | null = null;

/** The bindings, loaded on the page once. */
export async function loaded() {
  if (ended) throw ended;
  ready ??= init();
  await ready;
}

/**
 * `work`, or a rejection when the module ends while it runs. A WebAssembly trap (out of memory, a panic) inside an async
 * call is thrown where nobody awaits it, and the call's own promise never settles: the page only sees an uncaught error.
 */
export function guarded<T>(work: Promise<T>): Promise<T> {
  if (typeof globalThis.addEventListener !== "function") return work;
  return new Promise((resolve, reject) => {
    const trapped = (e: Event) => {
      const error = e instanceof ErrorEvent ? (e.error as unknown) : (e as PromiseRejectionEvent).reason;
      if (!(error instanceof WebAssembly.RuntimeError)) return;
      ended = new Error(`boa-ray ${trapCause()} (${error.message}); reload the page to use the GPU again`, { cause: error });
      stop();
      reject(ended);
    };
    const stop = () => {
      globalThis.removeEventListener("error", trapped);
      globalThis.removeEventListener("unhandledrejection", trapped);
    };
    globalThis.addEventListener("error", trapped);
    globalThis.addEventListener("unhandledrejection", trapped);
    work.then(resolve, reject).finally(stop);
  });
}

/** Why the module trapped: a panic's own message, or memory that ran out (an allocation that fails aborts without one). */
function trapCause(): string {
  let panic = "";
  let memory = 0;
  try {
    panic = last_panic();
    memory = memory_bytes();
  } catch {
    // The module may not answer after its trap; then neither is known
  }
  const megabytes = `${Math.round(memory / 2 ** 20)} MB of memory`;
  return panic ? `failed on the page: ${panic}, with ${megabytes}` : `ran out of memory or failed on the page, with ${megabytes}`;
}

/** Whether the page has WebGPU at all. */
export function hasWebGpu(): boolean {
  return typeof navigator !== "undefined" && "gpu" in navigator && !!(navigator as { gpu?: unknown }).gpu;
}

/** Something wrong with a code map (a BoaCodeMap plugin), or a MaterialX graph the GPU can't draw. */
export type BoaRayProblem = {
  /** The plugin's name; a graph's is its material's */
  map: string;
  /** Where, in the text of its own file, from 1; 0 where it is about the whole of it */
  line: number;
  column: number;
  message: string;
};

// The page's worker for compiles (./compile-worker.ts), and what it is on, by what it is: renderers that need the same
// kernel, one after another or at once, wait for the same compile
let compiler: Worker | null = null;
let compiles = 0;
const compiling = new Map<string, Promise<void>>();
const waiting = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();

function compile(source: string, pipelines: string): Promise<void> {
  const key = `${pipelines}\n${source}`;
  const already = compiling.get(key);
  if (already) return already;
  const one = new Promise<void>((resolve, reject) => {
    if (!compiler) {
      const made = (compiler = new Worker(new URL("./compile-worker.ts", import.meta.url), { type: "module" }));
      made.onmessage = (e: MessageEvent<Compiled>) => {
        const w = waiting.get(e.data.id);
        waiting.delete(e.data.id);
        if (e.data.error === null) w?.resolve();
        else w?.reject(new Error(e.data.error));
      };
      // It couldn't be loaded: the renderers compile themselves, and the next compile tries again
      made.onerror = (e) => {
        if (compiler === made) compiler = null;
        for (const w of waiting.values()) w.reject(new Error(`boa-ray's compile worker: ${e.message}`));
        waiting.clear();
      };
    }
    waiting.set(++compiles, { resolve, reject });
    compiler.postMessage({ id: compiles, source, pipelines } satisfies ToCompile);
  }).finally(() => compiling.delete(key));
  compiling.set(key, one);
  return one;
}

/** Decodes a scene's pictures in a few workers, the largest first, each given to `done` as it comes: null for one the renderer
 *  is left to decode itself. The workers end with the last: each holds its largest picture's memory until then. */
function decode(pictures: Encoded[], done: (index: number, picture: Decoded | null) => void) {
  const left = pictures.map((_, i) => i).sort((a, b) => pictures[a]!.bytes.length - pictures[b]!.bytes.length);
  const most = Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2), left.length);
  for (let k = 0; k < most; k++) {
    const worker = new Worker(new URL("./decode-worker.ts", import.meta.url), { type: "module" });
    let on: number | undefined;
    const next = () => {
      on = left.pop();
      if (on === undefined) return worker.terminate();
      worker.postMessage(pictures[on]!, [pictures[on]!.bytes.buffer]);
    };
    worker.onmessage = (e: MessageEvent<Decoded | null>) => {
      done(on!, e.data);
      next();
    };
    // It couldn't be loaded, or ended
    worker.onerror = () => {
      worker.terminate();
      if (on !== undefined) done(on, null);
      for (let i = left.pop(); i !== undefined; i = left.pop()) done(i, null);
    };
    next();
  }
}

export type { Look } from "./card";
export type { Picture } from "./gpu-worker";

export type Packed = { names: string[]; sizes: number[]; blob: Uint8Array };

/**
 * boa-ray's GPU renderer in a dedicated worker (./gpu-worker.ts), with the methods BoaRayRenderer calls on it: reading,
 * decoding and building a scene takes a minute on a large one, and on the page's own thread the page didn't answer
 * meanwhile. Its size, warnings and passes are kept here as the worker last said; each call resolves once the worker has
 * done it.
 */
export class GpuRemote {
  private worker: Worker;
  private nextId = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private state: GpuState = { width: 0, height: 0, warnings: "", problems: "[]", interprets: false, compiles: false, passes: 0 };
  /** Why the worker's module ended, once it did */
  private ended: Error | null = null;

  private constructor(worker: Worker) {
    this.worker = worker;
    worker.onmessage = (e: MessageEvent<FromGpu>) => {
      const m = e.data;
      if (m.type === "trapped") return this.end(new Error(`${m.message}; render again to start over`));
      if (m.type === "compile") {
        const built = (error: string | null) => this.worker.postMessage({ type: "built", id: m.id, error } satisfies ToGpu);
        compile(m.source, m.pipelines).then(
          () => built(null),
          (e: unknown) => built(e instanceof Error ? e.message : String(e)),
        );
        return;
      }
      if (m.type === "decode")
        return decode(m.pictures, (index, picture) =>
          this.worker.postMessage({ type: "decoded", id: 0, index, picture } satisfies ToGpu, picture ? [picture.pixels.buffer] : []),
        );
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.type === "ok") {
        this.state = m.state;
        w?.resolve(m.value);
      } else {
        w?.reject(new Error(m.message));
      }
    };
    worker.onerror = (e) => this.end(new Error(`boa-ray's GPU worker: ${e.message}`));
  }

  private end(error: Error) {
    this.ended = error;
    for (const w of this.waiting.values()) w.reject(error);
    this.waiting.clear();
  }

  private call<T>(m: ToGpu extends infer U ? (U extends { id: number } ? Omit<U, "id"> : never) : never, transfer: Transferable[] = []): Promise<T> {
    if (this.ended) return Promise.reject(this.ended);
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...m, id } as ToGpu, transfer);
    });
  }

  /** The renderer for `vrscene`, made in its worker; fails with why it can't render the scene there. */
  static async create(vrscene: string, packed: Packed, maxDepth: number, outright: boolean): Promise<GpuRemote> {
    const r = new GpuRemote(new Worker(new URL("./gpu-worker.ts", import.meta.url), { type: "module" }));
    // The worker owns the files from here: sent, not copied
    const blob = packed.blob.slice();
    const sizes = Uint32Array.from(packed.sizes);
    try {
      await r.call({ type: "create", vrscene, names: packed.names, sizes, blob, maxDepth, outright }, [blob.buffer, sizes.buffer]);
    } catch (e) {
      r.free();
      throw e;
    }
    return r;
  }

  width(): number {
    return this.state.width;
  }

  height(): number {
    return this.state.height;
  }

  warnings(): string {
    return this.state.warnings;
  }

  problems(): BoaRayProblem[] {
    return JSON.parse(this.state.problems) as BoaRayProblem[];
  }

  /** Whether the scene's code maps are interpreted: for now where {@link compiles} says so, otherwise for good */
  interprets(): boolean {
    return this.state.interprets;
  }

  /** Whether a faster kernel is still to come for them, as of the last call: a scene with too many stays interpreted */
  compiles(): boolean {
    return this.state.compiles;
  }

  passes(): number {
    return this.state.passes;
  }

  /** Renders so many passes at a size (0 for the frame as it is), going on from what the frame has at it, and gives the frame; no picture where
   *  `interrupt` left them. */
  trace(width: number, height: number, passes: number, guides: boolean, small: boolean): Promise<GpuPicture> {
    return this.call({ type: "trace", width, height, passes, guides, small });
  }

  /** Loads the denoiser's networks, which pictures go through from then on, or drops them. */
  denoiser(weights: { whole: Uint8Array; moving: Uint8Array | null } | null): Promise<void> {
    return this.call({ type: "denoiser", weights });
  }

  /** Draws pictures so from now on (null: gives their planes instead), and the last one again. */
  look(look: Look | null): Promise<ImageBitmap | null> {
    return this.call({ type: "look", look });
  }

  /** The planes of the last picture. */
  read(): Promise<{ width: number; height: number; passes: number; picture: Picture } | null> {
    return this.call({ type: "read" });
  }

  /** Leaves the passes under way: an edit comes, and their picture isn't wanted. */
  interrupt(): void {
    this.worker.postMessage({ type: "interrupt", id: 0 } satisfies ToGpu);
  }

  /** Makes an edit ready, and sends it unless it `waits` for a kernel: then the scene before it goes on rendering, and
   *  `apply` sends it once `compiled` resolves. */
  update(text: string, removed: string[] | null | undefined, names: string[], sizes: Uint32Array, blob: Uint8Array): Promise<{ waits: boolean; rebuilt: boolean }> {
    const own = blob.slice();
    const counts = Uint32Array.from(sizes);
    return this.call({ type: "update", text, removed: removed ?? undefined, names, sizes: counts, blob: own }, [own.buffer, counts.buffer]);
  }

  compiled(): Promise<void> {
    return this.call({ type: "compiled" });
  }

  apply(): Promise<boolean> {
    return this.call({ type: "apply" });
  }

  /** Compiles what the scene's first code map will need. */
  ahead(): Promise<void> {
    return this.call({ type: "ahead" });
  }

  set_camera(transform: Float32Array, fov: number, shiftX: number, shiftY: number): Promise<void> {
    return this.call({ type: "camera", transform: Float32Array.from(transform), fov, shiftX, shiftY });
  }

  set_resolution(width: number, height: number): Promise<void> {
    return this.call({ type: "resolution", width, height });
  }

  /** Ends the worker, and the module and GPU device in it. */
  free(): void {
    this.end(this.ended ?? new Error("boa-ray's GPU renderer was disposed"));
    this.worker.terminate();
  }
}

/**
 * A GPU renderer for the scene, or why there isn't one: no WebGPU, something in the scene the GPU kernel
 * doesn't do yet (one item a line), or the GPU refused. `outright`, a MaterialX graph the kernel can't draw is no reason: it
 * is left out, and among the renderer's problems.
 */
export async function gpuRendererFor(
  vrscene: string,
  packed: Packed,
  maxDepth: number,
  outright: boolean,
): Promise<{ renderer: GpuRenderer } | { reason: string; details: string }> {
  if (!hasWebGpu()) return { reason: "no WebGPU on this page", details: "" };
  // create checks what the scene lacks itself, and says so: the scene is translated once
  try {
    return { renderer: await GpuRemote.create(vrscene, packed, maxDepth, outright) };
  } catch (e) {
    // The causes on the first line (one each, with how many have it), which materials, objects and lights after it
    const [reason = "", ...details] = (e instanceof Error ? e.message : String(e)).split("\n");
    return { reason, details: details.join("\n") };
  }
}

export type GpuRenderer = GpuRemote;
