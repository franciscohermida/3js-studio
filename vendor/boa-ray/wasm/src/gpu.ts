// boa-ray on the page's GPU (WebGPU): the renderer runs in a dedicated worker (GpuRemote, ./gpu-worker.ts), so reading a
// scene and building it don't hold the page's thread; whether a scene is one the GPU kernel renders; the bindings loaded
// on the page for the bake (./bake.ts), which still runs there.
import init, { last_panic, memory_bytes } from "./wasm/boa_ray_wasm.js";
import type { FromGpu, GpuState, ToGpu } from "./gpu-worker";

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

export type Packed = { names: string[]; sizes: number[]; blob: Uint8Array };

/**
 * boa-ray's GPU renderer in a dedicated worker (./gpu-worker.ts), with the methods BoaRayRenderer calls on it: reading,
 * decoding and building a scene takes a minute on a large one, and on the page's own thread the page didn't answer
 * meanwhile. Its size, warnings and passes are kept here as the worker last said, and `render` counts its passes at once,
 * as the renderer itself does; each call that waits resolves once the worker has done it.
 */
export class GpuRemote {
  private worker: Worker;
  private nextId = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private state: GpuState = { width: 0, height: 0, warnings: "", passes: 0 };
  /** Why the worker's module ended, once it did */
  private ended: Error | null = null;

  private constructor(worker: Worker) {
    this.worker = worker;
    worker.onmessage = (e: MessageEvent<FromGpu>) => {
      const m = e.data;
      if (m.type === "trapped") return this.end(new Error(`${m.message}; render again to start over`));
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
  static async create(vrscene: string, packed: Packed, maxDepth: number): Promise<GpuRemote> {
    const r = new GpuRemote(new Worker(new URL("./gpu-worker.ts", import.meta.url), { type: "module" }));
    // The worker owns the files from here: sent, not copied
    const blob = packed.blob.slice();
    const sizes = Uint32Array.from(packed.sizes);
    try {
      await r.call({ type: "create", vrscene, names: packed.names, sizes, blob, maxDepth }, [blob.buffer, sizes.buffer]);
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

  passes(): number {
    return this.state.passes;
  }

  /** Queues `n` passes; their frame comes with the next read. */
  render(n: number): void {
    this.state.passes += n;
    void this.call({ type: "render", passes: n }).catch(() => undefined);
  }

  read(): Promise<Float32Array> {
    return this.call({ type: "read" });
  }

  read_guides(): Promise<Float32Array> {
    return this.call({ type: "guides" });
  }

  update(text: string, removed: string[] | null | undefined, names: string[], sizes: Uint32Array, blob: Uint8Array): Promise<boolean> {
    const own = blob.slice();
    const counts = Uint32Array.from(sizes);
    return this.call({ type: "update", text, removed: removed ?? undefined, names, sizes: counts, blob: own }, [own.buffer, counts.buffer]);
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
 * doesn't do yet (one item a line), or the GPU refused.
 */
export async function gpuRendererFor(
  vrscene: string,
  packed: Packed,
  maxDepth: number,
): Promise<{ renderer: GpuRenderer } | { reason: string; details: string }> {
  if (!hasWebGpu()) return { reason: "no WebGPU on this page", details: "" };
  // create checks what the scene lacks itself, and says so: the scene is translated once
  try {
    return { renderer: await GpuRemote.create(vrscene, packed, maxDepth) };
  } catch (e) {
    // The causes on the first line (one each, with how many have it), which materials, objects and lights after it
    const [reason = "", ...details] = (e instanceof Error ? e.message : String(e)).split("\n");
    return { reason, details: details.join("\n") };
  }
}

export type GpuRenderer = GpuRemote;
