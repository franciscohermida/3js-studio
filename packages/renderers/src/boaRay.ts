/// <reference path="./assets.d.ts" />
// boa-ray (@boxofapps/ray-wasm): on the CPU, in Web Workers, reading a .vrscene as V-Ray does. A plain three.js
// scene goes through @boxofapps/ray-three's exporter; an app that knows more about its scene (lights, V-Ray
// object properties) gives its own `write` and `place`. Notes: docs/renderers/README.md.
import { cameraOf, BoaRayExporter } from "@boxofapps/ray-three";
import type { BoaRayFile, BoaRayFrame, BoaRayRenderer } from "@boxofapps/ray-wasm";
import type { Denoiser } from "@boxofapps/ray-wasm/denoise";

import { neutral } from "./viewTransform.ts";
import { errorText, FirstImage, type MakeTracer, samplesLimit, type TraceImage, type TraceInput, type TraceOptions } from "./types.ts";

/** The scene as boa-ray's input. `files` are those boa-ray hasn't had yet. */
export type BoaRayWrite = (size: { width: number; height: number }) => Promise<{ text: string; files: BoaRayFile[]; allFiles: BoaRayFile[]; notes: string[] }>;
/** The camera as BoaRayRenderer.setCamera takes it. */
export type BoaRayPlace = (size: { width: number; height: number }) => { transform: number[]; fov: number; shift: [number, number] };

export interface BoaRaySource {
  write: BoaRayWrite;
  place: BoaRayPlace;
  /**
   * boa-ray's device: "auto" (the GPU when the scene allows, its workers otherwise; the default), true (the GPU, or the
   * workers saying why when it refuses), false (the workers).
   */
  gpu?: () => boolean | "auto";
}

/** A plain three.js scene as boa-ray reads it, through @boxofapps/ray-three. */
export function plainSource(input: TraceInput, options?: { lightCache?: boolean }): BoaRaySource {
  const exporter = new BoaRayExporter();
  return {
    async write({ width, height }) {
      const out = await exporter.export(input.scene, input.camera, { width, height, lightCache: options?.lightCache });
      return { text: out.vrscene, files: out.files, allFiles: out.allFiles, notes: out.warnings };
    },
    place: ({ width, height }) => cameraOf(input.camera, width / height) as ReturnType<BoaRayPlace>,
  };
}

const toSrgb = new Uint8ClampedArray(4097);
for (let k = 0; k <= 4096; k++) {
  const x = k / 4096;
  toSrgb[k] = 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) + 0.5;
}

// The small network, loaded once for the page. oidn-webgpu on WebGPU; ONNX Runtime's wasm build, in its own
// worker, where there's none (the studio's lib/render/denoise.ts says why that build).
let network: Promise<Denoiser> | null = null;
function loadNetwork(): Promise<Denoiser> {
  network ??= (async () => {
    const ort = await import("onnxruntime-web/wasm");
    ort.env.wasm.proxy = true;
    const url = (await import("@boxofapps/ray-wasm/models/oidn-rt-hdr-calb-cnrm.tza?url")).default;
    const model = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const { createDenoiser } = await import("@boxofapps/ray-wasm/denoise");
    return createDenoiser(ort, model);
  })();
  network.catch(() => (network = null));
  return network;
}

const encode = (x: number) => toSrgb[Math.min(4096, Math.max(0, x * 4096) | 0)]!;

/** The frame on the canvas: linear, or with `view` as the views show it (viewTransform.ts). */
function draw(canvas: HTMLCanvasElement, frame: Pick<BoaRayFrame, "width" | "height" | "color">, view?: { exposure: number }) {
  const { width, height, color } = frame;
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  const image = new ImageData(width, height);
  const out = image.data;
  const k = view ? 2 ** view.exposure : 1;
  const rgb: [number, number, number] = [0, 0, 0];
  for (let p = 0; p < width * height; p++) {
    if (view) {
      rgb[0] = color[p * 3]! * k;
      rgb[1] = color[p * 3 + 1]! * k;
      rgb[2] = color[p * 3 + 2]! * k;
      const [r, g, b] = neutral(rgb);
      out[p * 4] = encode(r);
      out[p * 4 + 1] = encode(g);
      out[p * 4 + 2] = encode(b);
    } else for (let c = 0; c < 3; c++) out[p * 4 + c] = encode(color[p * 3 + c]!);
    out[p * 4 + 3] = 255;
  }
  canvas.getContext("2d")?.putImageData(image, 0, 0);
}

export function makeBoaRayTracer(canvas: HTMLCanvasElement, source: BoaRaySource, options: TraceOptions): ReturnType<MakeTracer> {
  let size = { width: options.width, height: options.height };
  let view = options.view;
  const first = new FirstImage();
  let renderer: BoaRayRenderer | null = null;
  let frame: BoaRayFrame | null = null;
  let samples = 0;
  let finished = false;
  let problem = "";
  let notes: string[] = [];
  let backend = "";
  let disposed = false;
  let lastCamera = "";
  let pending = 0;
  let denoise = !!options.denoise;
  let clean: { width: number; height: number; passes: number; color: Float32Array } | null = null;
  let denoising = false;
  let networkReady = false;
  let image = 0;

  /** Denoises the latest frame; passes that finish meanwhile are picked up by the next run. */
  async function runDenoiser() {
    const f = frame;
    if (!denoise || denoising || disposed || !f || !f.passes || !f.albedo.length) return;
    if (clean && clean.width === f.width && clean.passes >= f.passes) return;
    const mine = image;
    denoising = true;
    try {
      const d = await loadNetwork();
      networkReady = true;
      if (mine !== image || !denoise || disposed) return;
      const color = await d.run(f.width, f.height, f.color, f.albedo, f.normal);
      if (mine !== image || !denoise || disposed) return;
      clean = { width: f.width, height: f.height, passes: f.passes, color };
      draw(canvas, clean, view);
    } catch (error) {
      // Not again until it's asked for again: a blocked download would otherwise be fetched without pause.
      problem = errorText(error);
      denoise = false;
      return;
    } finally {
      denoising = false;
    }
    if (frame && (frame.width !== clean?.width || frame.passes > clean.passes)) void runDenoiser();
  }

  // The views move without telling anyone: their camera is compared a few times a second.
  const watch = window.setInterval(() => {
    if (!renderer) return;
    const placement = source.place(size);
    const key = JSON.stringify(placement);
    if (key === lastCamera) return;
    lastCamera = key;
    restart();
    void renderer.setCamera(placement.transform, placement.fov, placement.shift);
  }, 100);

  function restart() {
    image++;
    clean = null;
    first.restart();
    samples = 0;
    finished = false;
  }

  void (async () => {
    const [{ BoaRayRenderer }, written] = await Promise.all([import("@boxofapps/ray-wasm"), source.write(size)]);
    if (disposed) return;
    notes = written.notes;
    const settings = { passes: samplesLimit(options), coarse: options.measuring ? 1 : 4, guides: denoise };
    const device = source.gpu?.() ?? "auto";
    let refused = "";
    const made =
      device === true
        ? await BoaRayRenderer.create(written.text, written.allFiles, { ...settings, gpu: true }).catch((error: unknown) => {
            refused = errorText(error);
            return BoaRayRenderer.create(written.text, written.allFiles, { ...settings, gpu: false });
          })
        : await BoaRayRenderer.create(written.text, written.allFiles, { ...settings, gpu: device });
    if (refused) notes = [...notes, `The GPU refused the scene, so it renders on the CPU: ${refused}`];
    if (disposed) return made.dispose();
    renderer = made;
    // What boa-ray chose: its GPU kernel when the page has WebGPU and the kernel takes the scene, else its workers, and why
    // (`gpuReason`). It said "cpu" whatever it chose.
    const chose = made as unknown as { backend?: string; gpuReason?: string };
    backend = chose.backend === "gpu" ? "gpu" : "cpu";
    notes = [...notes, ...(made.scene.warnings ? [made.scene.warnings] : []), ...(backend === "cpu" && chose.gpuReason ? [`On the CPU: ${chose.gpuReason}`] : [])];
    lastCamera = JSON.stringify(source.place(size));
    made.onFrame((f) => {
      frame = f;
      // With the network ready, the last denoised image stays up until the next: no raw frames, even as the image starts again.
      if (!denoise || !networkReady) draw(canvas, f, view);
      void runDenoiser();
      if (!f.coarse) {
        samples = f.passes;
        if (f.passes >= 1) first.reached();
      }
      if (f.final) finished = true;
    });
  })().catch((error) => (problem = errorText(error)));

  return {
    id: "boa-ray",
    progress() {
      return { phase: problem ? "error" : finished ? "finished" : first.ms === null ? "preparing" : "rendering", samples, firstImageMs: first.ms, backend, problem, notes };
    },
    changed(what) {
      // The camera goes by the comparison above; a scene edit settles for a moment, as ActiveShade's does.
      if (what !== "scene") return;
      window.clearTimeout(pending);
      pending = window.setTimeout(async () => {
        const r = renderer;
        if (!r || disposed) return;
        const written = await source.write(size).catch((error) => {
          problem = errorText(error);
          return null;
        });
        if (!written || disposed) return;
        restart();
        await r.update(written.text, written.files).catch((error: unknown) => (problem = errorText(error)));
      }, 250);
    },
    resize(width, height) {
      size = { width, height };
      restart();
      void renderer?.setResolution(width, height);
    },
    setViewExposure(stops) {
      if (!view) return;
      view = { exposure: stops };
      const shown = denoise && clean && frame && clean.width === frame.width ? clean : frame;
      if (shown) draw(canvas, shown, view);
    },
    setDenoise(on) {
      denoise = on;
      problem = "";
      clean = null;
      image++;
      if (frame) draw(canvas, frame, view);
      if (renderer) renderer.guides = on;
      // Frames so far have no guides for it, and a finished image makes no more: start it again.
      if (on && renderer && !frame?.albedo.length) {
        restart();
        const placement = source.place(size);
        void renderer.setCamera(placement.transform, placement.fov, placement.shift);
      }
      void runDenoiser();
    },
    async capture(): Promise<TraceImage | null> {
      if (!frame || frame.coarse) return null;
      const { width, height, alpha } = frame;
      const color = clean?.width === width && clean.height === height ? clean.color : frame.color;
      const data = new Float32Array(width * height * 4);
      for (let p = 0; p < width * height; p++) {
        data[p * 4] = color[p * 3]!;
        data[p * 4 + 1] = color[p * 3 + 1]!;
        data[p * 4 + 2] = color[p * 3 + 2]!;
        data[p * 4 + 3] = alpha[p]!;
      }
      return { width, height, data };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      window.clearInterval(watch);
      window.clearTimeout(pending);
      renderer?.dispose();
    },
  };
}

export const makeTracer: MakeTracer = (canvas, input, options) => makeBoaRayTracer(canvas, plainSource(input), options);
