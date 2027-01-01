// Work kept off the page's thread, so a heavy scene doesn't stall the views (offPage.ts): a scene file zipped, a file sent to the
// dev server, an image encoded as PNG, a picture as a small WebP, its mean colour, a surface unwrapped for an export, a material held
// against a photograph.
import { zipSync } from "three/addons/libs/fflate.module.js";
import { unwrapped } from "./bake/pages.ts";
import type { PhotoAsk } from "./offPage.ts";
import { photoCompared } from "./photoPictures.ts";

type Job =
  | { id: number; kind: "zip"; files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]>; level: number }
  | { id: number; kind: "put"; url: string; body: ArrayBuffer | string }
  | { id: number; kind: "webp"; bitmap: ImageBitmap; width: number; most: number }
  | { id: number; kind: "mean"; bitmap: ImageBitmap; srgb: boolean }
  | { id: number; kind: "unwrap"; positions: Float32Array }
  | { id: number; kind: "photo"; ask: PhotoAsk }
  | { id: number; kind: "png"; bitmap?: ImageBitmap; pixels?: { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } };

/** Said as it starts, so the page can tell a worker that died (short of memory, which says nothing) from one whose file never came. */
const HERE = -1;
(self as unknown as Worker).postMessage({ id: HERE });

self.onmessage = async (e: MessageEvent<Job>) => {
  const job = e.data;
  const post = (value: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage({ id: job.id, value }, transfer);
  try {
    if (job.kind === "zip") {
      const bytes = zipSync(job.files, { level: job.level as 6 });
      return post(bytes, [bytes.buffer]);
    }
    if (job.kind === "unwrap") return post(unwrapped(job.positions));
    if (job.kind === "photo") return post(await photoCompared(job.ask));
    if (job.kind === "put") {
      const r = await fetch(job.url, { method: "PUT", body: job.body });
      return post(r.ok);
    }
    if (job.kind === "webp") {
      const canvas = new OffscreenCanvas(job.width, Math.max(1, Math.round((job.width * job.bitmap.height) / job.bitmap.width)));
      const g = canvas.getContext("2d")!;
      g.imageSmoothingQuality = "high";
      g.drawImage(job.bitmap, 0, 0, canvas.width, canvas.height);
      job.bitmap.close();
      for (const quality of [0.85, 0.7, 0.5, 0.3, 0.1]) {
        const blob = await canvas.convertToBlob({ type: "image/webp", quality });
        // A browser that writes no WebP answers with a PNG.
        if (blob.type !== "image/webp") break;
        if (blob.size <= job.most) return post(blob);
      }
      return post(null);
    }
    if (job.kind === "mean") {
      const { width, height } = job.bitmap;
      const g = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
      g.drawImage(job.bitmap, 0, 0);
      job.bitmap.close();
      const { data } = g.getImageData(0, 0, width, height);
      const counts = [0, 1, 2].map(() => new Float64Array(256));
      for (let k = 0; k < data.length; k += 4) for (let c = 0; c < 3; c++) counts[c]![data[k + c]!]!++;
      const light = (v: number) => (!job.srgb ? v : v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return post(counts.map((of) => of.reduce((sum, n, v) => sum + n * light(v / 255), 0) / (width * height)));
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
