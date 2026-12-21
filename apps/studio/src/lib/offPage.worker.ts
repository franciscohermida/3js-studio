// Work kept off the page's thread, so a heavy scene doesn't stall the views (offPage.ts): a scene file zipped, a file sent to the
// dev server, an image encoded as PNG.
import { zipSync } from "three/addons/libs/fflate.module.js";

type Job =
  | { id: number; kind: "zip"; files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]>; level: number }
  | { id: number; kind: "put"; url: string; body: ArrayBuffer | string }
  | { id: number; kind: "png"; bitmap?: ImageBitmap; pixels?: { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } };

self.onmessage = async (e: MessageEvent<Job>) => {
  const job = e.data;
  const post = (value: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage({ id: job.id, value }, transfer);
  try {
    if (job.kind === "zip") {
      const bytes = zipSync(job.files, { level: job.level as 6 });
      return post(bytes, [bytes.buffer]);
    }
    if (job.kind === "put") {
      const r = await fetch(job.url, { method: "PUT", body: job.body });
      return post(r.ok);
    }
    const width = job.bitmap?.width ?? job.pixels!.width;
    const height = job.bitmap?.height ?? job.pixels!.height;
    const canvas = new OffscreenCanvas(width, height);
    const g = canvas.getContext("2d")!;
    if (job.bitmap) {
      g.drawImage(job.bitmap, 0, 0);
      job.bitmap.close();
    } else g.putImageData(new ImageData(job.pixels!.data, width, height), 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    post(bytes, [bytes.buffer]);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id: job.id, error: error instanceof Error ? error.message : String(error) });
  }
};
