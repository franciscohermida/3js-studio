/// <reference path="./assets.d.ts" />
// boa-ray (@boxofapps/ray-wasm): on the CPU, in Web Workers, reading a .vrscene as V-Ray does. A plain three.js
// scene goes through @boxofapps/ray-three's exporter; an app that knows more about its scene (lights, V-Ray
// object properties) gives its own `write` and `place`. Notes: docs/renderers/README.md.
import { cameraOf, BoaRayExporter } from "@boxofapps/ray-three";
import type { BoaRayFile, BoaRayFrame, BoaRayLook, BoaRayProblem, BoaRayRenderer } from "@boxofapps/ray-wasm";
import type { Denoiser } from "@boxofapps/ray-wasm/denoise";

import { neutral } from "./viewTransform.ts";
import { errorText, FirstImage, type MakeTracer, samplesLimit, type TraceImage, type TraceInput, type TraceOptions } from "./types.ts";

/**
 * The scene as boa-ray's input. `files` are those boa-ray hasn't had yet. Asked for an `edit`, a writer that knows what
 * boa-ray has may give only what changed, and is told (`accepted`) when boa-ray took it.
 */
export type BoaRayWrite = (
  size: { width: number; height: number },
  edit: boolean,
) => Promise<{ text: string; files: BoaRayFile[]; allFiles: BoaRayFile[]; notes: string[]; edit?: { plugins: string; removed: string[]; files: BoaRayFile[] }; accepted?: () => void }>;
/** The camera as BoaRayRenderer.setCamera takes it. */
export type BoaRayPlace = (size: { width: number; height: number }) => { transform: number[]; fov: number; shift: [number, number] };

export interface BoaRaySource {
  write: BoaRayWrite;
  place: BoaRayPlace;
  /**
   * boa-ray's device: "auto" (the GPU when the scene allows, its workers otherwise; the default), true (the GPU, or nothing
   * and why), false (the workers).
   */
  gpu?: () => boolean | "auto";
  /** Lets go of what else holds the GPU's memory for boa-ray (a renderer kept ready), when the GPU has none left. Whether there was any. */
  makeRoom?: () => Promise<boolean>;
  /** The scene's textures are more than the GPU takes: the next writing has them smaller. False when they are at their smallest. */
  smaller?: () => boolean;
  /** Whether the scene has code maps, drawn yet or not: what its first needs is compiled as soon as there is one. */
  codeMaps?: () => boolean;
  /** Told what boa-ray says is wrong with the maps of the scene last written, each time it has taken one; answers with what to say of it. */
  heard?: (problems: BoaRayProblem[]) => string[];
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

/** Made once for the page and kept, but not a failure: asked again, it is tried again. */
function once<K, T>(make: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const held = new Map<K, Promise<T>>();
  return (key) => {
    let made = held.get(key);
    if (!made) {
      held.set(key, (made = make(key)));
      made.catch(() => held.delete(key));
    }
    return made;
  };
}

/** OIDN's small network, and its large one. */
export type DenoiserQuality = "fast" | "high";
/** A network's weights, a .tza archive: for boa-ray's own denoiser, on the GPU it traces on (`setDenoiser`). */
export const denoiserWeights = once(async (quality: DenoiserQuality) => {
  const { default: url } = quality === "high" ? await import("@boxofapps/ray-wasm/models/oidn-rt-hdr-calb-cnrm-large.tza?url") : await import("@boxofapps/ray-wasm/models/oidn-rt-hdr-calb-cnrm.tza?url");
  const got = await fetch(url);
  if (!got.ok) throw new Error(`The denoiser's network didn't load (${got.status}).`);
  return new Uint8Array(await got.arrayBuffer());
});
/** A network on the page's GPU, for frames the page has the numbers of: those of boa-ray's workers, and a production render's. */
export const pageDenoiser = once(async (quality: DenoiserQuality): Promise<Denoiser> => {
  const { createDenoiser } = await import("@boxofapps/ray-wasm/denoise");
  // No ONNX Runtime to fall back on: the studio is WebGPU only.
  return createDenoiser(null, await denoiserWeights(quality));
});

const denoisers = new WeakMap<BoaRayRenderer, { has: DenoiserQuality | "off"; under: Promise<void> | null }>();
/**
 * boa-ray's own denoiser, on the GPU it traces on, as `wanted` says, which may change meanwhile: High is the large network, with
 * the small one for a moving view's pictures. They are raw until it has loaded. One at a time: of two that load, boa-ray keeps
 * the one that ends last.
 */
export function denoiseThere(made: BoaRayRenderer, wanted: () => DenoiserQuality | "off"): Promise<void> {
  const held = denoisers.get(made) ?? { has: "off", under: null };
  denoisers.set(made, held);
  return (held.under ??= (async () => {
    // So that `under` is set before this can end.
    await null;
    try {
      for (let next = wanted(); next !== held.has; next = wanted()) {
        try {
          const [weights, moving] = next === "off" ? [null, null] : await Promise.all([denoiserWeights(next), next === "high" ? denoiserWeights("fast") : null]);
          if (wanted() !== next) continue;
          await made.setDenoiser(weights, moving);
          held.has = next;
        } catch (error) {
          if (wanted() === next) throw error;
        }
      }
    } finally {
      held.under = null;
    }
  })());
}

const encode = (x: number) => toSrgb[Math.min(4096, Math.max(0, x * 4096) | 0)]!;

/** A frame's numbers on a canvas: linear, or with `view` as the views show it (viewTransform.ts). */
function draw(canvas: HTMLCanvasElement | OffscreenCanvas, frame: Picture, view?: { exposure: number }) {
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
  (canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null)?.putImageData(image, 0, 0);
}

/** A scene that takes longer to write is sent when its edits have settled, not while something is dragged: the page would halt at each step. */
const LIVE_WRITE_MS = 50;

type Picture = Pick<BoaRayFrame, "width" | "height" | "color">;
/** A frame, and which image it is of: each edit taken starts another. */
type ImageFrame = BoaRayFrame & { image: number };

/**
 * boa-ray on a canvas. On the GPU it keeps up with a moving view by itself: it is sent the camera each display frame and takes
 * the newest, and while the view moves its pictures are as small as they must be (`coarse`), stretched here over the same
 * place. So `TraceOptions.scale` says nothing to it. It denoises and draws them there too, and they come ready for the canvas.
 *
 * Its workers take every edit in turn, and each throws away the picture under way: a camera that never rests would show none.
 * So there one edit is under way at a time, and the next goes when its first picture is in, the newest by then (`waiting`).
 */
export function makeBoaRayTracer(canvas: HTMLCanvasElement, source: BoaRaySource, options: TraceOptions): ReturnType<MakeTracer> {
  let size = { width: options.width, height: options.height };
  let view = options.view;
  let first = new FirstImage();
  /** The clock of the last image that has a sample: a moving camera starts one many times a second. */
  let reached = first;
  let renderer: BoaRayRenderer | null = null;
  let image = 0;
  /** The workers' latest frame to show, raw or denoised. */
  let next: ImageFrame | null = null;
  let samples = 0;
  let finished = false;
  let stopped = false;
  /** The camera when it was stopped: another one starts it again. */
  let stoppedCamera = "";
  /** When the edit boa-ray is taking began: one that needs another kernel compiles it apart, the scene before it going on meanwhile. */
  let updatingSince = 0;
  let problem = "";
  /**
   * What went wrong, the first of it: once boa-ray has failed, every call after says only that it can't be used, and that hid the cause.
   */
  function failed(error: unknown) {
    const text = typeof error === "string" ? error : errorText(error);
    if (!problem) console.error("boa-ray:", text);
    problem ||= text;
  }
  let notes: string[] = [];
  /** Of the renderer made, whatever scene it holds. */
  let deviceNotes: string[] = [];
  let backend = "";
  let disposed = false;
  let denoise = !!options.denoise;

  /** The workers' picture on the canvas. */
  let shown: Picture | null = null;
  const show = (picture: Picture) => draw(canvas, (shown = picture), view);

  /** A picture boa-ray drew, on the canvas. A canvas whose size is set is emptied, so only for another size. */
  function put(bitmap: ImageBitmap) {
    const { width, height } = bitmap;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    canvas.getContext("bitmaprenderer")?.transferFromImageBitmap(bitmap);
  }
  /** How boa-ray draws its pictures on the GPU: as the views show the scene, or linear and cut at 1. */
  const look = (): BoaRayLook => (view ? { exposure: view.exposure, tone: "neutral" } : { exposure: 0, tone: "none" });
  /** One that came with its numbers, before boa-ray was told how to draw: the canvas takes bitmaps alone. */
  function drawn(f: BoaRayFrame) {
    const sheet = new OffscreenCanvas(f.width, f.height);
    draw(sheet, f, view);
    return sheet.transferToImageBitmap();
  }
  const denoiseAsAsked = (made: BoaRayRenderer) =>
    void denoiseThere(made, () => (denoise ? "fast" : "off")).catch((error: unknown) => {
      failed(error);
      denoise = false;
    });

  /**
   * The workers' last denoised picture. While the denoiser is on, only its pictures are shown, a camera or two behind if need be:
   * a raw one between them flickers.
   */
  let clean: (Picture & { frame: BoaRayFrame; image: number }) | null = null;
  /** The network has given a picture once. Loading and compiling it takes a while, and raw frames are shown until then. */
  let networkReady = false;

  /** Denoises the workers' latest frame to show, unless that is done. Never fails. */
  async function denoiseLatest() {
    const f = next;
    if (!denoise || disposed || !f || !f.passes || !f.albedo.length || clean?.frame === f) return;
    try {
      const network = await pageDenoiser("fast");
      const color = await network.run(f.width, f.height, f.color, f.albedo, f.normal);
      if (!denoise || disposed) return;
      clean = { width: f.width, height: f.height, color, frame: f, image: f.image };
      // The first one took long, and newer raw frames are up: not back to it, on to the latest.
      if (networkReady || next === f) show(clean);
      networkReady = true;
    } catch (error) {
      // Not again until it's asked for again: a blocked download would otherwise be fetched without pause.
      failed(error);
      denoise = false;
      if (next) show(next);
    }
  }
  let denoised = Promise.resolve();
  /** The latest frame denoised after those before it. */
  const queueDenoise = () => (denoised = denoised.then(denoiseLatest));

  let camera = { key: "", placement: source.place(size) };
  camera.key = JSON.stringify(camera.placement);
  /** The camera boa-ray has; empty when that isn't known. */
  let sentCamera = "";
  /** The size asked of it last: one it refused isn't asked for again. */
  let sentSize = size;
  /** Edits sent that boa-ray hasn't taken yet: a frame meanwhile is of an older image. */
  let asked = 0;
  /** The workers' one edit is under way: sent, and its first picture not in yet. */
  let waiting = false;

  /** The views move without telling anyone: their camera is compared each display frame, and what changed is sent. */
  function follow() {
    if (!renderer || disposed) return;
    const placement = source.place(size);
    const key = JSON.stringify(placement);
    if (key !== camera.key) camera = { key, placement };
    send();
  }
  let following = requestAnimationFrame(function each() {
    following = requestAnimationFrame(each);
    follow();
  });
  // A hidden page has no display frames.
  const watch = window.setInterval(() => document.hidden && follow(), 100);

  /** Sends boa-ray the newest of what it lacks. */
  function send() {
    const r = renderer;
    if (!r || disposed || waiting || (stopped && camera.key === stoppedCamera)) return;
    if (written) {
      const { scene, cameraKey, of, dragged } = written;
      written = null;
      restart();
      updatingSince = performance.now();
      const update = scene.edit ? r.update(scene.edit) : r.update(scene.text, scene.files);
      give(
        update
          .then(
            () => {
              scene.accepted?.();
              hear(r, scene.notes);
            },
            (error: unknown) => {
              // A picture just added took the scene past what the GPU takes: written again, smaller.
              if (source.gpu?.() !== true || !tooManyTextures(error) || !source.smaller?.()) throw error;
              staleScene = true;
            },
          )
          .finally(() => {
            updatingSince = 0;
            writing = false;
            if (staleScene) sceneChanged(0);
          }),
      );
      // An edit may carry the camera and the output's size it was written with, by now older ones. The newest go again with it, so
      // that no picture is of the older ones. A drag's step takes the camera along in any case: boa-ray counts a view as moving by its
      // cameras alone, and without one each step showed small, then whole. Steps further apart than its rest (150 ms) still do.
      if (dragged || cameraKey !== sentCamera) sentCamera = "";
      if (of !== size) sentSize = of;
      if (waiting) return;
    }
    const move = camera.key !== sentCamera;
    const resize = sentSize.width !== size.width || sentSize.height !== size.height;
    if (!move && !resize) return;
    finished = stopped = resuming = false;
    // Timed from the first camera since the last picture: a moving view sends several for each one it gets.
    if (first.ms !== null) first = new FirstImage();
    const edits: Promise<unknown>[] = [];
    if (resize) {
      sentSize = size;
      edits.push(r.setResolution(size.width, size.height));
    }
    if (move) {
      const { transform, fov, shift } = camera.placement;
      sentCamera = camera.key;
      edits.push(r.setCamera(transform, fov, shift));
    }
    give(Promise.all(edits));
  }

  /** What there is to say of the scene the renderer has now. */
  function hear(r: BoaRayRenderer, of: string[]) {
    notes = [...of, ...deviceNotes, ...(r.scene.warnings ? [r.scene.warnings] : []), ...(source.heard?.(r.scene.problems) ?? [])];
  }

  /** Compiles what a first code map needs before one is drawn: a person writing its function doesn't wait for it then. */
  const prepareCodeMaps = () => void (source.codeMaps?.() && renderer?.prepareCodeMaps().catch(() => undefined));

  function give(edit: Promise<unknown>) {
    asked++;
    waiting = backend !== "gpu";
    void edit
      .catch((error: unknown) => {
        // Refused: boa-ray goes on with what it had.
        if (!disposed) failed(error);
        waiting = false;
      })
      .then(() => {
        asked--;
        image++;
        // Stopped meanwhile: the workers' edit set them going again.
        if (stopped) {
          waiting = false;
          renderer?.stop();
        }
      });
  }

  /** The image starts again from something else than a move: nothing of it is there yet. */
  function restart() {
    reached = first = new FirstImage();
    samples = 0;
    finished = stopped = false;
  }

  function onFrame(f: BoaRayFrame) {
    const gpu = backend === "gpu";
    // From the workers, one from before the edit under way, or their small first picture, black where they haven't been yet.
    if (!gpu && (asked || (f.coarse && !f.passes))) return;
    waiting = false;
    // Until boa-ray has an edited scene, the GPU goes on with the one before: shown, and not counted as the edited one's.
    if (!updatingSince && (gpu || !f.coarse)) {
      samples = f.passes;
      if (f.passes >= 1) {
        first.reached();
        reached = first;
      }
    }
    if (f.final && !asked) finished = true;
    if (gpu) return put(f.bitmap ?? drawn(f));
    // The workers' whole size begins from its small picture, with no passes: nothing the denoiser takes in place of that one.
    if (f.passes || !denoise) next = Object.assign(f, { image });
    if (!denoise || !networkReady) show(f);
    // Just after this returns: the workers count their images around this call, and would begin the whole size of the last one.
    queueMicrotask(follow);
    if (denoise) void queueDenoise();
  }

  let pending = 0;
  /** What writing the scene took last. The page stands still for most of it. */
  let writeMs = 0;
  let staleScene = false;
  let writing = false;
  /** Stopped until the edit now being written: one that changes nothing leaves it so. */
  let resuming = false;
  /** The edited scene, for boa-ray's next turn, the camera it was written with (empty when that moved meanwhile), the size it is of, and whether it is a step of a drag. */
  let written: { scene: Awaited<ReturnType<BoaRayWrite>>; cameraKey: string; of: typeof size; dragged: boolean } | null = null;
  /**
   * A scene edit, sent once edits have settled for `settle` ms. With 0 (`changed`), as they come, no more often than leaves the
   * page most of its time. One made before the renderer is ready, or while another is on its way, waits for it (`staleScene`).
   */
  function sceneChanged(settle: number) {
    if (!settle && pending) return;
    window.clearTimeout(pending);
    pending = window.setTimeout(async () => {
      pending = 0;
      if (disposed) return;
      staleScene = !renderer || writing;
      if (staleScene) return;
      writing = true;
      const of = size;
      const cameraNow = () => JSON.stringify(source.place(of));
      const before = cameraNow();
      const from = performance.now();
      try {
        const scene = await source.write(of, true);
        writeMs = performance.now() - from;
        if (disposed) return;
        prepareCodeMaps();
        // Nothing boa-ray holds has changed: the image goes on, or stays stopped.
        if (scene.edit && !scene.edit.plugins.trim() && !scene.edit.removed.length && !scene.edit.files.length) {
          scene.accepted?.();
          if (renderer) hear(renderer, scene.notes);
          stopped ||= resuming;
          resuming = writing = false;
          if (staleScene) sceneChanged(0);
          return;
        }
        resuming = false;
        written = { scene, cameraKey: cameraNow() === before ? before : "", of, dragged: !settle };
        follow();
      } catch (error) {
        failed(error);
        writing = false;
        if (staleScene) sceneChanged(0);
      }
    }, settle || 3 * writeMs);
  }

  void (async () => {
    const cameraKey = camera.key;
    const [{ BoaRayRenderer }, whole] = await Promise.all([import("@boxofapps/ray-wasm"), source.write(size, false)]);
    if (disposed) return;
    let scene = whole;
    notes = scene.notes;
    const rewritten = async () => {
      if (disposed || !source.smaller?.()) return false;
      scene = await source.write(size, false);
      return !disposed;
    };
    const settings = { passes: samplesLimit(options), coarse: options.measuring ? 1 : 4, guides: false };
    const device = source.gpu?.() ?? "auto";
    const made =
      device === true
        ? await onGpuOnly(() => BoaRayRenderer.create(scene.text, scene.allFiles, { ...settings, gpu: true }), source.makeRoom, rewritten)
        : await BoaRayRenderer.create(scene.text, scene.allFiles, { ...settings, gpu: device });
    if (disposed) return made.dispose();
    renderer = made;
    if (stopped) made.stop();
    // What boa-ray chose: its GPU kernel when the page has WebGPU and the kernel takes the scene, else its workers, and why
    // (`gpuReason`). It said "cpu" whatever it chose.
    const chose = made as unknown as { backend?: string; gpuReason?: string };
    backend = chose.backend === "gpu" ? "gpu" : "cpu";
    if (backend === "gpu") {
      made.setLook(look()).catch(failed);
      if (denoise) denoiseAsAsked(made);
    } else made.guides = denoise;
    if (backend === "cpu" && chose.gpuReason) deviceNotes = [...deviceNotes, `On the CPU: ${chose.gpuReason}`];
    hear(made, scene.notes);
    prepareCodeMaps();
    // The camera the scene was written with: one moved while the renderer was being made goes on the next look, and so does an edit.
    sentCamera = cameraKey;
    sentSize = { width: made.scene.width, height: made.scene.height };
    if (staleScene) sceneChanged(0);
    // boa-ray's GPU stopping on an error (its device lost, out of memory): no more frames come, so it is the trace's problem.
    made.onError((message) => {
      failed(message);
      waiting = false;
    });
    made.onFrame(onFrame);
  })().catch(failed);

  return {
    id: "boa-ray",
    progress() {
      const pending = updatingSince && performance.now() - updatingSince > 500 ? "preparing the renderer for the change" : undefined;
      return { phase: problem ? "error" : finished ? "finished" : stopped ? "stopped" : reached.ms === null ? "preparing" : "rendering", samples, firstImageMs: reached.ms, backend, problem, notes, ...(pending && { pending }) };
    },
    changed(what, detail) {
      if (what === "camera") return follow();
      resuming ||= stopped;
      stopped = false;
      // Things only moved or coloured anew go as they are dragged, where the scene is written quickly enough for it.
      sceneChanged(detail?.geometry === false && writeMs < LIVE_WRITE_MS ? 0 : 250);
    },
    stop() {
      // The renderer's own stop: no more passes are handed out, bands already running finish, and the last frame stays.
      // Stopped before the renderer is made, it is never started: dispose() then frees what is made. A scene edit made before
      // this waits for whatever starts it again.
      if (finished || disposed) return;
      stopped = true;
      stoppedCamera = JSON.stringify(source.place(size));
      renderer?.stop();
      // No first picture comes of an edit boa-ray had taken.
      if (!asked) waiting = false;
    },
    resize(width, height) {
      if (width === size.width && height === size.height) return;
      size = { width, height };
      stopped = false;
      follow();
    },
    setViewExposure(stops) {
      if (!view) return;
      view = { exposure: stops };
      if (backend === "gpu") renderer?.setLook(look()).catch(failed);
      else if (shown) show(shown);
    },
    setDenoise(on) {
      denoise = on;
      problem = "";
      if (renderer && backend === "gpu") return denoiseAsAsked(renderer);
      clean = null;
      if (renderer) renderer.guides = on;
      if (!on && next) show(next);
      // Frames so far have no guides for it. The next one has; a finished image makes no more, so it starts again.
      if (on && next && !next.albedo.length && (finished || stopped)) {
        sentCamera = "";
        stopped = false;
        follow();
      }
      if (on) void queueDenoise();
    },
    async capture(): Promise<TraceImage | null> {
      // On the GPU the small image while a view's camera moves, and until the whole one takes its place.
      const read = backend === "gpu" ? await renderer?.read() : null;
      const f = read ?? next;
      if (!f?.color.length || (f === next && f.coarse)) return null;
      const { width, height, alpha } = f;
      const color = read?.denoised ? read.clean : denoise && clean && clean.image === next?.image && clean.width === width ? clean.color : f.color;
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
      cancelAnimationFrame(following);
      window.clearInterval(watch);
      window.clearTimeout(pending);
      renderer?.dispose();
    },
  };
}

export const makeTracer: MakeTracer = (canvas, input, options) => makeBoaRayTracer(canvas, plainSource(input), options);

/** boa-ray's refusal of a scene whose pictures are more than the browser lets it bind: about 8 GB, or 2 GB where few buffers are allowed. */
export const tooManyTextures = (error: unknown) => /the scene's textures \(/.test(errorText(error));

/**
 * A renderer for who asked for the GPU by name: never the processor instead, which on a real scene is a long wait for a picture too
 * slow to work with. Refused for want of memory it is tried once more, when `makeRoom` let something go; refused
 * for its textures, for as long as `rewritten` has written the scene again with smaller ones.
 */
export async function onGpuOnly(create: () => Promise<BoaRayRenderer>, makeRoom?: () => Promise<boolean>, rewritten?: () => Promise<boolean>): Promise<BoaRayRenderer> {
  const fitting = async (): Promise<BoaRayRenderer> => {
    try {
      return await create();
    } catch (error) {
      if (!tooManyTextures(error) || !(await rewritten?.())) throw error;
      return fitting();
    }
  };
  try {
    return await fitting().catch(async (error: unknown) => {
      if (!/memory/i.test(errorText(error)) || !(await makeRoom?.())) throw error;
      return fitting();
    });
  } catch (error) {
    const why = errorText(error);
    throw new Error(
      /memory/i.test(why)
        ? `The GPU has no memory left for this scene. Other tabs and programs may be holding it: close what you can and start again. (${why})`
        : `${why}. Choose boa-ray, without GPU, to render it on the CPU.`,
      { cause: error },
    );
  }
}

/** A boa-ray renderer prepared ahead of a render, or why it couldn't be. */
export type BoaRayPrepared = { state: "ready"; ms: number; renderer: BoaRayRenderer } | { state: "refused" | "cancelled"; ms: number; reason?: string };

/**
 * Prepares boa-ray's GPU renderer for a scene before anyone asks for a render: the scene read, decoded and uploaded in boa-ray's own
 * worker and its kernel compiled (apart from the page's views), then one pass traced at whatever size the scene says, and the
 * renderer kept. A render takes it with `setResolution` and `setPasses` (BoaRayRenderer), so nothing is read, decoded or compiled
 * again. The GPU only: a scene its kernel refuses isn't prepared on the processor. `signal` lets it go as soon as boa-ray answers.
 */
export async function prepareBoaRay(vrscene: string, files: BoaRayFile[], options: { maxDepth?: number; guides?: boolean; signal?: AbortSignal } = {}): Promise<BoaRayPrepared> {
  const t0 = performance.now();
  const { signal } = options;
  const ms = () => performance.now() - t0;
  if (signal?.aborted) return { state: "cancelled", ms: 0 };
  const { BoaRayRenderer } = await import("@boxofapps/ray-wasm");
  let made: BoaRayRenderer;
  try {
    made = await BoaRayRenderer.create(vrscene, files, { passes: 1, coarse: 1, guides: !!options.guides, maxDepth: options.maxDepth ?? 8, gpu: true });
  } catch (error) {
    return { state: "refused", ms: ms(), reason: errorText(error) };
  }
  type Outcome = { state: "ready" | "refused" | "cancelled"; reason?: string };
  const outcome: Outcome = signal?.aborted
    ? { state: "cancelled" }
    : await new Promise<Outcome>((done) => {
        const offFrames = made.onFrame((f) => f.final && finish({ state: "ready" }));
        const offErrors = made.onError((message) => finish({ state: "refused", reason: message }));
        const onAbort = () => finish({ state: "cancelled" });
        signal?.addEventListener("abort", onAbort, { once: true });
        function finish(w: Outcome) {
          offFrames();
          offErrors();
          signal?.removeEventListener("abort", onAbort);
          done(w);
        }
      });
  if (outcome.state === "ready") return { state: "ready", ms: ms(), renderer: made };
  made.dispose();
  return { state: outcome.state, ms: ms(), reason: outcome.reason };
}
