// Work a heavy scene would otherwise do on the page's thread, stalling the views for seconds as it opens (measured on a
// scene of 65 MB with its maps): its file zipped for autosave and Save, that file sent to the dev server's copy of the sessions, and
// its maps encoded as PNG for boa-ray. Each goes to one worker, in order; what the page still holds is copied, never given away.
/** A zip's files as fflate takes them: bytes, or bytes stored as they are (`level: 0`, for what is compressed already). */
export type ZipFiles = Record<string, Uint8Array | [Uint8Array, { level: 0 }]>;

let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();

function run<T>(job: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL("./offPage.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; value?: unknown; error?: string }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.error !== undefined) w?.fail(new Error(e.data.error));
      else w?.done(e.data.value);
    };
  }
  const id = nextId++;
  return new Promise<T>((done, fail) => {
    waiting.set(id, { done: done as (v: unknown) => void, fail });
    worker!.postMessage({ id, ...job }, transfer);
  });
}

/** fflate's zipSync, in the worker: the files are copied to it (the page keeps its own). */
export const zipOffPage = (files: ZipFiles, level = 6): Promise<Uint8Array> => run({ kind: "zip", files, level });

/** A PUT to the dev server, in the worker; true when it took it. */
export const putOffPage = (url: string, body: Uint8Array | string): Promise<boolean> => {
  const own = typeof body === "string" ? body : body.slice().buffer;
  return run({ kind: "put", url, body: own }, typeof own === "string" ? [] : [own]);
};

/** An image as PNG bytes, drawn and encoded in the worker: a bitmap of its own (given away), or RGBA pixels (copied). */
export const pngOffPage = (image: ImageBitmap | { data: ArrayLike<number>; width: number; height: number }): Promise<Uint8Array> =>
  image instanceof ImageBitmap
    ? run({ kind: "png", bitmap: image }, [image])
    : run({ kind: "png", pixels: { data: new Uint8ClampedArray(image.data as ArrayLike<number>), width: image.width, height: image.height } });
