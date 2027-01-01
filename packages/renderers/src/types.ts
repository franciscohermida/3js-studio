// One small interface over very different path tracers, so an app (or the bench) can swap them. Each
// tracer draws into a canvas it is given, and reads a plain three.js scene. Notes on each one, and how
// to choose: docs/renderers.
import type * as THREE from "three";

export type TracerId = "boa-ray" | "mutracer" | "three-gpu-pathtracer";

export interface TraceInput {
  /** Only what should render: meshes, lights and `scene.environment` (an equirectangular texture). */
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
}

export interface TraceOptions {
  /** The image in pixels. */
  width: number;
  height: number;
  /** Stop after this many samples per pixel (default 2048, or none when measuring): an open preview shouldn't hold the GPU for ever. */
  maxSamples?: number;
  /** The whole image at every sample, with no low-resolution preview: for measuring. */
  measuring?: boolean;
  /**
   * The scene's materials are edited while this draws (ActiveShade in a view): a tracer that can ready itself for that
   * does (MuTracer's editing shader variant). Not for a render that only runs to its end.
   */
  editing?: boolean;
  /** Open Image Denoise over the image, guided by albedo and normals (default off). */
  denoise?: boolean;
  /**
   * Another network for the denoised still than the tracer's own, as the address of its OIDN weights (.tza, for HDR colour
   * with albedo and normals): a larger one for a final.
   */
  denoiseWeights?: string;
  /**
   * Trace at this fraction of the size and upscale to it (default 1, the whole size): for a viewport, where an image
   * that settles four times sooner matters more than every pixel. A tracer that can't upscale ignores it.
   */
  scale?: number;
  /**
   * Bounces a path takes (default 8, Render Setup's Max Depth): 1 is the light straight from lights and glowing surfaces,
   * each more one more bounce off a surface; mirrors facing mirrors go black when they run out. Each tracer counts its own
   * way and its adapter turns this into it (MuTracer's least, 1 of its own, already carries one bounce).
   */
  bounces?: number;
  /**
   * The canvas shown as the views show the scene (ActiveShade in a view): the light at this exposure in stops, then
   * three's Neutral tone mapping, then sRGB (viewTransform.ts). Without it the canvas shows the linear image, cut at 1.
   * Captures stay linear either way.
   */
  view?: { exposure: number };
}

/** Linear RGBA floats, top row first. */
export interface TraceImage {
  width: number;
  height: number;
  data: Float32Array;
}

export interface TraceProgress {
  /** `stopped`: stop() ended it before its samples were done; the image so far stays. */
  phase: "preparing" | "rendering" | "finished" | "stopped" | "error";
  /** Samples per pixel of the current image. */
  samples: number;
  /** From the start, or the last restart, to the first full sample. */
  firstImageMs: number | null;
  /** The GPU or CPU path it took, as far as it says. */
  backend: string;
  problem: string;
  /** What this scene has that the tracer leaves out. */
  notes: string[];
  /** What it is still getting ready while it draws (MuTracer compiling material graphs): the image is not yet the scene's. */
  pending?: string;
  /** Whether the image is from after the last restart, for a tracer that knows: then "finished" can be trusted at once. */
  fresh?: boolean;
  /** The share of pixels that have all their samples (0 to 1), for a tracer that samples pixels unevenly and says. */
  settled?: number;
  /** Time spent tracing since the last restart, in milliseconds, for a tracer that measures it (not time spent waiting). */
  renderMs?: number;
}

export interface Tracer {
  readonly id: TracerId;
  progress(): TraceProgress;
  /**
   * After moving the camera or editing the scene: the image starts again. With a scene edit, `detail` may say that no
   * geometry changed (only places, materials, lights or the environment), which a tracer that can update those without
   * building its acceleration structure again uses (three-gpu-pathtracer: a camera move or an animation's frame needn't
   * rebuild the BVH). boa-ray shows such an edit as it comes, and lets others settle. Left out, anything may have changed.
   */
  changed(what: "camera" | "scene", detail?: { geometry: boolean }): void;
  /**
   * A debug view of the image, as a PNG data URL (optional), for an agent checking a render: `samples` the samples each
   * pixel has taken (a heat map; slow corners show), `albedo` and `normal` what the denoiser is given. Null when the
   * tracer has nothing to show yet (the albedo and normal need the denoiser on).
   */
  debug?(view: "samples" | "albedo" | "normal"): Promise<string | null>;
  /**
   * Stops tracing (optional): the image so far stays, progress says `stopped`, and work already handed out finishes. A camera
   * move or a scene edit starts it again; dispose() ends it for good, its workers at once.
   */
  stop?(): void;
  /** Starts the image again from no samples, at once (optional): a sequence's next frame on a kept tracer. */
  restart?(): void;
  resize(width: number, height: number): void;
  /** Turns the denoiser on or off; the next image shows it. */
  setDenoise(on: boolean): void;
  /** The view's exposure changed (with `options.view`): the image shown again at it, without tracing it again. */
  setViewExposure?(stops: number): void;
  /** The image so far, or null before there is one. */
  capture(): Promise<TraceImage | null>;
  dispose(): void;
}

export type MakeTracer = (canvas: HTMLCanvasElement, input: TraceInput, options: TraceOptions) => Tracer;

export interface TracerKind {
  id: TracerId;
  label: string;
  /** One line on what it is for, shown beside the choice. */
  note: string;
  /** Needs WebGPU to run at all: see canRun. */
  needsWebGPU: boolean;
  /** Loads the tracer and what it depends on; nothing is fetched before this. */
  load(): Promise<MakeTracer>;
}

/** Times a tracer's first image, restarting with each change. */
export class FirstImage {
  #from = performance.now();
  ms: number | null = null;
  restart() {
    this.#from = performance.now();
    this.ms = null;
  }
  reached() {
    this.ms ??= performance.now() - this.#from;
  }
}

export const samplesLimit = (options: TraceOptions) => options.maxSamples ?? (options.measuring ? Infinity : 2048);

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
