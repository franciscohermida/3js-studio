// The bench: one scene through one tracer for a fixed time, measured the same way each time. The
// compare page (apps/studio/src/compare) runs it, shows the images, and reads past runs saved as files. What the
// numbers mean: docs/renderers/README.md.
import { REVISION } from "three";

import { tracerKind, type TraceImage, type TracerId } from "../index.ts";
import { BENCH_SCENES } from "./scenes.ts";

export * from "./scenes.ts";

export interface Checkpoint {
  /** Seconds since the first image. */
  seconds: number;
  samples: number;
  /** How far this image still is from the run's last image: root mean square, 0 to 1, as shown (sRGB). */
  noise: number | null;
}

export interface Measurement {
  scene: string;
  triangles: number;
  tracer: TracerId;
  backend: string;
  /** Ready to run: conversion, BVH, shaders, the first full sample. */
  firstImageMs: number | null;
  samples: number;
  samplesPerSecond: number | null;
  /** The first checkpoint within 2% of the last image, in seconds after the first image. */
  settledSeconds: number | null;
  /** The page's JavaScript memory grew by this much, where the browser says (Chromium). GPU memory isn't visible to a page. */
  heapMB: number | null;
  checkpoints: Checkpoint[];
  problem: string;
  notes: string[];
}

export interface BenchRun {
  date: string;
  machine: { gpu: string; cores: number; browser: string };
  versions: Record<string, string>;
  size: { width: number; height: number };
  seconds: number;
  /** Open Image Denoise on, for all of them. */
  denoise?: boolean;
  measurements: Measurement[];
  /** How far apart two tracers' last images are, per scene: `scene/a/b`. */
  differences: Record<string, number>;
}

/** The versions in this repo's catalog (pnpm-workspace.yaml). boa-ray is linked: its commit is added by the run. */
export const VERSIONS: Record<string, string> = {
  three: `r${REVISION}`,
  "@meimu/mutracer": "0.4.0",
  "three-gpu-pathtracer": "0.0.31",
};

const srgb = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.max(x, 0) ** (1 / 2.4) - 0.055);

/** An image as it is shown: sRGB bytes, top row first, at `width` by `height`. */
export function shown(image: TraceImage, width: number, height: number): ImageData {
  const out = new ImageData(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const from = (Math.min(image.height - 1, Math.floor((y * image.height) / height)) * image.width + Math.min(image.width - 1, Math.floor((x * image.width) / width))) * 4;
      const to = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) out.data[to + c] = 255 * Math.min(1, srgb(image.data[from + c]!)) + 0.5;
      out.data[to + 3] = 255;
    }
  return out;
}

/** Root mean square difference of two images as shown, 0 to 1. */
export function difference(a: ImageData, b: ImageData): number {
  if (a.width !== b.width || a.height !== b.height) return NaN;
  let sum = 0;
  const n = a.width * a.height;
  for (let p = 0; p < n; p++)
    for (let c = 0; c < 3; c++) {
      const d = (a.data[p * 4 + c]! - b.data[p * 4 + c]!) / 255;
      sum += d * d;
    }
  return Math.sqrt(sum / (n * 3));
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const heap = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;

export interface MeasureOptions {
  width: number;
  height: number;
  seconds: number;
  denoise?: boolean;
  /** Called with what it has so far, a few times a second. */
  onProgress?: (text: string) => void;
}

/**
 * Runs one scene through one tracer into a canvas. A tracer with no first image after three times the
 * budget (at least a minute) counts as failed. The clock starts at the first image, so a slow build
 * doesn't eat the budget; the build has its own number.
 */
export async function measure(sceneId: string, tracerId: TracerId, canvas: HTMLCanvasElement, options: MeasureOptions): Promise<{ measurement: Measurement; image: ImageData | null }> {
  const { width, height, seconds } = options;
  const kind = tracerKind(tracerId)!;
  const heapBefore = heap();
  const built = BENCH_SCENES.find((s) => s.id === sceneId)!.build(width / height);
  const measurement: Measurement = {
    scene: sceneId,
    triangles: built.triangles,
    tracer: tracerId,
    backend: "",
    firstImageMs: null,
    samples: 0,
    samplesPerSecond: null,
    settledSeconds: null,
    heapMB: null,
    checkpoints: [],
    problem: "",
    notes: [],
  };
  let image: ImageData | null = null;
  try {
    const make = await kind.load();
    const started = performance.now();
    const tracer = make(canvas, { scene: built.scene, camera: built.camera }, { width, height, measuring: true, denoise: options.denoise });
    try {
      const elapsed = () => (performance.now() - started) / 1000;
      for (;;) {
        const p = tracer.progress();
        if (p.phase === "error") throw new Error(p.problem || "It stopped.");
        if (p.firstImageMs !== null) break;
        if (elapsed() > Math.max(seconds * 3, 60)) throw new Error(`No image after ${Math.round(elapsed())} s.`);
        options.onProgress?.(`Preparing, ${elapsed().toFixed(0)} s`);
        await wait(100);
      }
      const from = performance.now();
      const fromSamples = tracer.progress().samples;
      const since = () => (performance.now() - from) / 1000;
      const until = async (at: number) => {
        while (since() < at) {
          const p = tracer.progress();
          if (p.phase === "error") throw new Error(p.problem || "It stopped.");
          options.onProgress?.(`${p.samples.toFixed(0)} samples, ${since().toFixed(0)} of ${seconds} s`);
          await wait(100);
        }
      };
      const images: { checkpoint: Checkpoint; image: ImageData | null }[] = [];
      for (let at = 1; at < seconds; at *= 2) {
        await until(at);
        const captured = await tracer.capture();
        images.push({ checkpoint: { seconds: since(), samples: tracer.progress().samples, noise: null }, image: captured && shown(captured, width, height) });
      }
      await until(seconds);
      const last = await tracer.capture();
      const end = tracer.progress();
      const spent = since();
      image = last && shown(last, width, height);
      for (const { checkpoint, image: at } of images) {
        checkpoint.noise = at && image ? difference(at, image) : null;
        measurement.checkpoints.push(checkpoint);
      }
      measurement.checkpoints.push({ seconds: spent, samples: end.samples, noise: 0 });
      // The last checkpoint is the reference itself, so it says nothing.
      measurement.settledSeconds = measurement.checkpoints.slice(0, -1).find((c) => c.noise !== null && c.noise < 0.02)?.seconds ?? null;
      measurement.firstImageMs = end.firstImageMs;
      measurement.samples = end.samples;
      measurement.samplesPerSecond = (end.samples - fromSamples) / spent;
    } finally {
      const end = tracer.progress();
      measurement.backend = end.backend;
      measurement.notes = end.notes;
      tracer.dispose();
    }
  } catch (error) {
    measurement.problem = error instanceof Error ? error.message : String(error);
  }
  const heapAfter = heap();
  measurement.heapMB = heapBefore !== null && heapAfter !== null ? Math.max(0, Math.round((heapAfter - heapBefore) / 2 ** 20)) : null;
  built.dispose();
  return { measurement, image };
}

/** What machine this is, as far as a page can tell. */
export async function machine(): Promise<BenchRun["machine"]> {
  const adapter = await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ info?: { description?: string; vendor?: string; architecture?: string } } | null> } }).gpu?.requestAdapter();
  const info = adapter?.info;
  const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands.find((b) => /Chrome|Edge/.test(b.brand));
  return {
    gpu: [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(" ") || "no WebGPU",
    cores: navigator.hardwareConcurrency,
    browser: brands ? `${brands.brand} ${brands.version}` : navigator.userAgent,
  };
}
