// boa-ray as a progressive, interactive renderer for a page: a pool of Web Workers (./worker.ts) each
// rendering bands of rows, one sample per pixel per pass, summed here into an image that refines pass
// by pass, as V-Ray's progressive sampler and IPR do. Edits (camera, resolution, the whole scene)
// start a new image; with `coarse` the first pass after an edit is rendered smaller, so a moving view
// stays responsive.
//
// The scene's light cache (V-Ray's, when the scene asks for one) is built after the coarse pass of a
// loaded or edited scene: each worker builds one part, and every worker gets all of them. With 7
// workers the Cornell box's takes about 110 ms where one worker took 760. A camera move or a new
// resolution keeps it; its cells are fixed in the world.
//
// Where the page has WebGPU and the scene is one the GPU kernel renders (crates/boa-ray-gpu), the same
// renderer runs on the GPU instead: no workers, one pass at a time in growing batches, read back as the
// frame, and small pictures while the view moves (./view.ts says what comes next). It is many times
// faster than the workers. `backend` says which it took, `gpuReason` why not the GPU.
import { gpuRendererFor, type BoaRayProblem, type GpuRenderer, type Look, type Picture } from "./gpu";
import { askAgain, askCoarse, askPasses, askScene, askStop, askView, edited, failed, next, released, REST_MS, rested, traced, viewOf, type Camera, type Edit, type Size, type Trace, type View } from "./view";
import type { FromWorker, ToWorker } from "./worker";

/** A bitmap or mesh the scene names, found by its file name whatever the path in the scene says. */
export type BoaRayFile = { name: string; bytes: Uint8Array };

/** Part of a scene that changed, for `BoaRayRenderer.update`: what it leaves out stays as it was. */
export type BoaRayEdit = {
  /** .vrscene text of the plugins that changed or are new, each in full: one of a name already there replaces it. */
  plugins?: string;
  /** Names of the plugins that are gone. */
  removed?: string[];
  /** Files that are new or changed, under the names the scene calls them. */
  files?: BoaRayFile[];
};

export type BoaRayOptions = {
  /** Web Workers to render with (default: the cores less one, at most 16). */
  workers?: number;
  /** Bounces per path. By default 8 on the workers, whose light cache stands for the rest, and 32 on the GPU, which has none. */
  maxDepth?: number;
  /** Passes (samples per pixel) before the image is final; Infinity renders until edited or stopped. */
  passes?: number;
  /** The first pass after an edit at 1/coarse of the size (default 4; 1 renders full size at once). On the GPU that is where
   *  it begins: while the view moves its pictures are as large as can be made in time, up to the whole size. */
  coarse?: number;
  /** Rows per job (default 8). */
  band?: number;
  /**
   * Whether frames carry the denoiser's guides, `albedo` and `normal` (default true). Without them a
   * frame costs less to build; turn them on with `renderer.guides` when the denoiser is.
   */
  guides?: boolean;
  /**
   * Render on the GPU (WebGPU) when the page has it and the GPU kernel renders the scene ("auto", the
   * default), always (true: create fails otherwise, saying why; a MaterialX graph the kernel can't draw is magenta there,
   * and named in `scene.problems`) or never (false).
   */
  gpu?: boolean | "auto";
};

/**
 * The image so far, linear and with the scene's pixel filter applied: `color` RGB (3 floats per pixel,
 * top row first), `alpha` straight; `albedo` and `normal` are the denoiser's guides (unfiltered), so
 * `denoiser.run(width, height, color, albedo, normal)` takes a frame as it is. A coarse frame is
 * smaller than the scene's resolution: draw it scaled up.
 *
 * With a look (`setLook`) it comes drawn instead, as `bitmap`, and `color` and the rest are empty: `read` gives them.
 */
export type BoaRayFrame = {
  width: number;
  height: number;
  /** Samples per pixel in the least refined row. */
  passes: number;
  coarse: boolean;
  /** The last frame of this image: `passes` reached the target. */
  final: boolean;
  color: Float32Array;
  alpha: Float32Array;
  /** Empty when the renderer's `guides` are off. */
  albedo: Float32Array;
  normal: Float32Array;
  /** The colour through the renderer's own denoiser (`setDenoiser`); empty without. */
  clean: Float32Array;
  /** Whether `clean`, or `bitmap`, is denoised: not until the denoiser is loaded. */
  denoised: boolean;
  /** The picture drawn, with a look. It is the page's: transfer it to a canvas (`transferFromImageBitmap`), or draw and close it. */
  bitmap: ImageBitmap | null;
};

export type BoaRayLook = Look;

export type BoaRayScene = {
  width: number;
  height: number;
  warnings: string;
  /**
   * What is wrong with the scene's code maps (its BoaCodeMap plugins), after each `create` and `update`: a function that
   * doesn't read, a file that isn't there, a loop that does too much. The scene renders without them: such a map stays as
   * it last was, or is magenta. With `gpu: true`, a MaterialX graph the GPU can't draw is among them too, by its material.
   */
  problems: BoaRayProblem[];
};

type Done = Extract<FromWorker, { type: "done" }>;

/** What a scene edit on the GPU came to: whether a tree was built, and whether it is sent, or waits for its kernel. */
type Made = { rebuilt: boolean; sent: boolean };
/** An edit on the GPU: how a scene edit is made, and who waits for it, or for one part of a view's. */
type Job = { make?: (g: GpuRenderer) => Promise<Made>; waits: { part?: "camera" | "size"; resolve: (rebuilt: boolean) => void; reject: (e: unknown) => void }[] };

// Floats per pixel from a worker (boa_ray_cpu::ROW_STRIDE): RGBA, albedo, normal, then the alpha's parts
const STRIDE = 17;

export function pack(files: BoaRayFile[]) {
  const sizes = files.map((f) => f.bytes.byteLength);
  const total = sizes.reduce((a, b) => a + b, 0);
  // On a cross-origin isolated page the workers read one copy; otherwise each is sent its own
  const shared = globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined";
  const blob = new Uint8Array(shared ? new SharedArrayBuffer(total) : new ArrayBuffer(total));
  let at = 0;
  for (const f of files) {
    blob.set(f.bytes, at);
    at += f.bytes.byteLength;
  }
  return { names: files.map((f) => f.name), sizes, blob };
}

/**
 * A pixel's alpha over its passes, as boa_ray_cpu::alpha_from_parts: a shadow catcher's shadow divides its
 * terms summed over all passes, once. Averaging each one-sample pass's own shadow biased it dark.
 */
function alphaOf(sum: Float32Array, j: number, passes: number) {
  const at = (k: number) => sum[j + k]!;
  const [lit, total, bounced, brightness, hits] = [at(12), at(13), at(14), at(15), at(16)];
  const shadow = hits > 0 && total > 0 ? (Math.min(Math.max(1 - (lit + bounced) / total, 0), 1) * brightness) / hits : 0;
  return (at(10) + at(11) * shadow) / passes;
}

/**
 * `kernel` along rows then columns over `channels` floats per pixel, holding the edge pixels
 * (boa_ray_cpu::PixelKernel::apply). `out` and `scratch` (each as long as `src`) are reused when given,
 * so a page that filters every frame allocates nothing.
 */
export function convolve(
  src: Float32Array,
  w: number,
  h: number,
  channels: number,
  kernel: number[],
  out = new Float32Array(src.length),
  scratch = new Float32Array(src.length),
): Float32Array {
  if (kernel.length <= 1) return src;
  const taps = kernel.length;
  const reach = (taps - 1) / 2;
  const weights = Float32Array.from(kernel);
  // Each tap's source along an axis, edges held: no clamping in the loops
  const sources = (n: number) => {
    const at = new Int32Array(n * taps);
    for (let i = 0; i < n; i++) for (let k = 0; k < taps; k++) at[i * taps + k] = Math.min(Math.max(i + k - reach, 0), n - 1);
    return at;
  };
  const xs = sources(w);
  const ys = sources(h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const to = channels * (row + x);
      for (let c = 0; c < channels; c++) {
        let v = 0;
        for (let k = 0; k < taps; k++) v += src[channels * (row + xs[x * taps + k]!) + c]! * weights[k]!;
        scratch[to + c] = v;
      }
    }
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const to = channels * (y * w + x);
      for (let c = 0; c < channels; c++) {
        let v = 0;
        for (let k = 0; k < taps; k++) v += scratch[channels * (ys[y * taps + k]! * w + x) + c]! * weights[k]!;
        out[to + c] = v;
      }
    }
  return out;
}

export class BoaRayRenderer {
  readonly scene: BoaRayScene;
  private readonly workers: Worker[];
  private readonly options: Required<BoaRayOptions>;
  private kernel: number[];
  private listeners = new Set<(frame: BoaRayFrame) => unknown>();
  private failures = new Set<(message: string) => void>();
  private nextId = 0;
  // Edits sent to every worker, by id: how many have yet to answer, and the last answer
  private pending = new Map<number, { left: number; rebuilt: boolean; last: Done | null; resolve: (d: { rebuilt: boolean; last: Done | null }) => void; reject: (e: Error) => void }>();
  // The image being rendered: its number (bands of older ones are dropped), size and sums
  private image = 0;
  private size = { width: 0, height: 0, coarse: false };
  private sum = new Float32Array(0);
  private rowPasses = new Uint32Array(0);
  // The finished coarse pass (unfiltered RGBA, albedo, normal): it stands in for the rows the first
  // full-size pass hasn't reached, which would otherwise show black on every edit
  private coarseImage: { width: number; height: number; rgba: Float32Array; albedo: Float32Array; normal: Float32Array } | null = null;
  private nextJob = 0;
  private jobsTotal = 0;
  private busy = 0;
  private disposed = false;
  private dirty = false;
  private frameRequest = 0;
  // When the next frame may be built: building and drawing one is main-thread time, so frames come
  // no more often than four times its cost (at 800×600 the page kept 57 fps where it fell to 6.5)
  private nextEmit = 0;
  // The unfiltered image and the filter's buffers, kept between frames
  private rgba = new Float32Array(0);
  private filtered = new Float32Array(0);
  private filterScratch = new Float32Array(0);
  /** Whether frames carry `albedo` and `normal`, the denoiser's guides (see `BoaRayOptions.guides`). */
  guides: boolean;
  private edits: Promise<unknown> = Promise.resolve();
  private stopped = false;
  // The size setResolution asked for, which an edit that leaves the scene's own size alone keeps
  private resized: { width: number; height: number } | null = null;
  // The scene's version, raised by each scene edit, and the version the light cache was built for:
  // parts built for an older version are dropped
  private version = 0;
  private cached = -1;
  private parts = new Map<number, (data: Uint8Array | null) => void>();
  /** Where it renders: on the page's GPU (from a worker of its own), or in Web Workers on the CPU. */
  backend: "gpu" | "cpu" = "cpu";
  /** Why it isn't on the GPU, when it isn't: no WebGPU, or what the scene uses that the GPU kernel lacks, one entry per
   * cause with how many materials, objects or lights have it ("a MaterialX texture (47 materials)"). */
  gpuReason = "";
  /** Which materials, objects and lights have each cause in `gpuReason`, one a line: for debugging. */
  gpuDetails = "";
  // The GPU path: the renderer, what its view has and wants, who waits for each edit, and what starts it after it had
  // nothing to do
  private gpu: GpuRenderer | null = null;
  private view: View = viewOf({ width: 0, height: 0 }, 0, 1);
  private jobs = new Map<number, Job>();
  private nextEdit = 0;
  private wake: (() => void) | null = null;
  private pictureAt = 0;
  private resting: ReturnType<typeof setTimeout> | undefined;
  private askedAt = 0;
  private last: BoaRayFrame | null = null;
  private look: Look | null = null;
  // Edits of the scene on the GPU: their count, and the last one
  private gpuEdits = 0;
  private gpuEdit: Promise<boolean> = Promise.resolve(false);
  private gpuGuides: { albedo: Float32Array; normal: Float32Array; at: number } | null = null;

  private constructor(workers: Worker[], options: Required<BoaRayOptions>, scene: BoaRayScene, kernel: number[]) {
    this.workers = workers;
    this.options = options;
    this.scene = scene;
    this.kernel = kernel;
    this.guides = options.guides;
  }

  /** Loads `vrscene` with the bitmaps it names into every worker and starts rendering. */
  static async create(vrscene: string, files: BoaRayFile[] = [], options: BoaRayOptions = {}): Promise<BoaRayRenderer> {
    const cores = Math.max(1, (globalThis.navigator?.hardwareConcurrency || 4) - 1);
    const o: Required<BoaRayOptions> = { workers: Math.min(cores, 16), maxDepth: 8, passes: Infinity, coarse: 4, band: 8, guides: true, gpu: "auto", ...options };
    let gpuReason = "not asked for";
    let gpuDetails = "";
    if (o.gpu !== false) {
      const found = await gpuRendererFor(vrscene, pack(files), options.maxDepth ?? 32, o.gpu === true);
      if ("renderer" in found) {
        const g = found.renderer;
        const r = new BoaRayRenderer([], o, { width: g.width(), height: g.height(), warnings: g.warnings(), problems: g.problems() }, [1]);
        r.gpu = g;
        r.backend = "gpu";
        r.view = viewOf({ width: g.width(), height: g.height() }, o.passes, o.coarse);
        void r.drive(g);
        return r;
      }
      if (o.gpu === true) throw new Error(`boa-ray can't render this scene on the GPU: ${found.reason}`);
      gpuReason = found.reason;
      gpuDetails = found.details;
    }
    // Each worker gets its own copy of the scene's text and bitmaps: past about 3 GB in all the page's
    // thread stops answering, with no error (a 203 MB scene ran with 15 workers and froze with 16).
    const size = vrscene.length + files.reduce((sum, f) => sum + f.bytes.byteLength, 0);
    const affordable = Math.max(1, Math.floor(2.5e9 / Math.max(size, 1)));
    const workers = Array.from({ length: Math.max(1, Math.min(o.workers, affordable)) }, () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
    const packed = pack(files);
    // The first worker's answer says the scene's size and filter; all of them load the same scene
    const loaded = await Promise.all(
      workers.map(
        (w) =>
          new Promise<Extract<FromWorker, { type: "done" }>>((resolve, reject) => {
            w.onmessage = (e: MessageEvent<FromWorker>) => (e.data.type === "done" ? resolve(e.data) : e.data.type === "error" && reject(new Error(e.data.message)));
            w.onerror = (e) => reject(new Error(`boa-ray worker: ${e.message}`));
            w.postMessage({ type: "load", id: 0, scene: vrscene, ...packed } satisfies ToWorker);
          }),
      ),
    ).catch((e: unknown) => {
      for (const w of workers) w.terminate();
      throw e;
    });
    const first = loaded[0]!;
    const r = new BoaRayRenderer(workers, o, { width: first.width, height: first.height, warnings: first.warnings, problems: first.problems }, first.kernel);
    r.gpuReason = gpuReason;
    r.gpuDetails = gpuDetails;
    for (const w of workers) {
      w.onmessage = (e: MessageEvent<FromWorker>) => r.onMessage(w, e.data);
      w.onerror = (e) => console.error(`boa-ray worker: ${e.message}`);
    }
    r.restart();
    return r;
  }

  /**
   * Calls `listener` with each new frame; returns a function that removes it. A listener that goes on working on a frame (it
   * denoises it) can return a promise of being done, or of having passed it over for a newer one: on the GPU a moving view then
   * makes no pictures that would only be passed over.
   */
  onFrame(listener: (frame: BoaRayFrame) => unknown): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Calls `listener` when rendering on the GPU stops on an error (its device lost, the module out of memory), with the
   * message: no more frames come for this image. Returns a function that removes it.
   */
  onError(listener: (message: string) => void): () => void {
    this.failures.add(listener);
    return () => this.failures.delete(listener);
  }

  /**
   * Edits the scene and starts a new image: the whole edited `.vrscene` with the files that are new or changed, or only
   * what changed ({@link BoaRayEdit}), which saves writing and reading a heavy scene. Either way what is the same isn't
   * decoded or built again, and on the GPU isn't sent again. An edit of some plugins leaves the camera and size set here
   * as they are, unless it holds the camera's plugins or SettingsOutput. Resolves to whether geometry was rebuilt.
   *
   * On the GPU an edit that moves an object keeps that object in a tree of its own from then on, so the next edit sends
   * only it, where a scene made from scratch has it in the one tree with the rest. Rays meet it in its own space instead of
   * the world's, which differs in the last bits, and paths branch differently from there: the image is the same in
   * expectation (the same mean, noise of the same size) but not the same to the bit as the edited scene made new. An edit
   * that moves nothing, or a resize, renders the same to the bit.
   *
   * There too, an edit that uses something the scene had none of (a fog, a first code map: see {@link prepareCodeMaps})
   * needs another kernel, which takes a browser up to a minute to compile. The scene before the edit goes on refining and
   * answering meanwhile, and the promise resolves once the edited one is in; an edit made since takes its place.
   */
  update(scene: string | BoaRayEdit, files: BoaRayFile[] = []): Promise<boolean> {
    const whole = typeof scene === "string";
    const text = whole ? scene : (scene.plugins ?? "");
    const removed = whole ? undefined : (scene.removed ?? []);
    const packed = pack(whole ? files : (scene.files ?? []));
    // A size set here stays, unless the edit sets the scene's own
    const sizes = whole || /\bSettingsOutput\b/.test(text);
    if (this.gpu) return this.updateGpu(text, removed, packed, sizes);
    return this.edit((id) => ({ type: "update", id, scene: text, removed, ...packed }), (m) => {
      // Raised here, once the workers have the edit: raised when it was queued, an edit still building
      // its cache from the old scene would have filed it under the new version
      this.version++;
      if (sizes) this.resized = null;
      Object.assign(this.scene, { ...(this.resized ?? { width: m.width, height: m.height }), warnings: m.warnings, problems: m.problems });
      this.kernel = m.kernel;
    });
  }

  private updateGpu(text: string, removed: string[] | undefined, packed: ReturnType<typeof pack>, sizes: boolean): Promise<boolean> {
    const n = ++this.gpuEdits;
    const sent = async (g: GpuRenderer) => {
      const size = this.resized ?? { width: g.width(), height: g.height() };
      if (size.width !== g.width() || size.height !== g.height()) await g.set_resolution(size.width, size.height);
      Object.assign(this.scene, size);
    };
    let compiled: Promise<void> | null = null;
    const staged = this.sceneEdit(async (g) => {
      const { waits, rebuilt } = await g.update(text, removed, packed.names, Uint32Array.from(packed.sizes), packed.blob);
      if (sizes) this.resized = null;
      // Its warnings and problems are known before it renders
      Object.assign(this.scene, { warnings: g.warnings(), problems: g.problems() });
      if (waits) compiled = g.compiled();
      else await sent(g);
      return { rebuilt, sent: !waits };
    });
    const done = staged.then(async (rebuilt) => {
      if (!compiled) return rebuilt;
      // Disposed of meanwhile, there is nothing to edit
      await (compiled as Promise<void>).catch((e: unknown) => {
        if (!this.disposed) throw e;
      });
      // An edit made since takes this one in with it, unless it is refused
      for (let later = n; later !== this.gpuEdits; ) {
        later = this.gpuEdits;
        const went = await this.gpuEdit.then(
          (rebuilt) => ({ rebuilt }),
          () => null,
        );
        if (went) return went.rebuilt;
      }
      return this.sceneEdit(async (g) => {
        const rebuilt = await g.apply();
        await sent(g);
        return { rebuilt, sent: true };
      }, true);
    });
    this.gpuEdit = done;
    return done;
  }

  /**
   * Compiles what the scene's first code map (a BoaCodeMap plugin) will need, on the GPU: for a page to call when an editor
   * for them opens. Without it the first one shows after a compile, half a minute or more, the scene before it rendering
   * meanwhile; with it, as fast as any edit after it. Rendering goes on. Resolves once it is there; at once on the CPU,
   * which needs nothing.
   */
  async prepareCodeMaps(): Promise<void> {
    await this.gpu?.ahead();
  }

  /**
   * Moves the camera. `transform` is its placement in the scene's axes as a .vrscene writes it (X, Y, Z
   * axes then position, 12 numbers; it looks down −Z with +Y up), `fov` the horizontal field of view in
   * radians, `shift` the frame's shift in fractions of its width and height, positive right and up
   * (three's `setViewOffset(1, 1, x, -y, 1, 1)`, which `cameraOf` reads; 3ds Max's Lens Shift is the
   * opposite sign, and its vertical value is in frame widths).
   *
   * On the GPU it can be called for every frame of a moving view: the newest camera is taken when the picture under way is
   * done, and those it passed over resolve with it. A size set at the same time (`setResolution`) is taken with it.
   */
  setCamera(transform: ArrayLike<number>, fov: number, shift: [number, number] = [0, 0]): Promise<boolean> {
    const t = Array.from(transform);
    if (this.gpu) return this.viewEdit("camera", { transform: t, fov, shift }, null);
    return this.edit((id) => ({ type: "camera", id, transform: t, fov, shift }));
  }

  /** Renders at another size (keep the aspect ratio: the horizontal field of view stays). */
  setResolution(width: number, height: number): Promise<boolean> {
    if (this.gpu) return this.viewEdit("size", null, { width, height });
    return this.edit((id) => ({ type: "resolution", id, width, height }), () => {
      this.resized = { width, height };
      Object.assign(this.scene, { width, height });
    });
  }

  /**
   * Renders the image to `passes` samples a pixel (Infinity: until edited or stopped), going on from where it is: what it
   * has is kept, and one stopped or finished starts again. So a renderer made in the background at a small size and one
   * pass, the scene read, decoded and on the GPU, can be the one that renders: `setResolution`, then `setPasses`.
   */
  setPasses(passes: number) {
    this.options.passes = passes;
    this.stopped = false;
    if (this.gpu) {
      askPasses(this.view, passes);
      this.wake?.();
      return;
    }
    if (this.size.coarse) return; // the full-size image starts with the new count
    const bands = Math.ceil(this.size.height / this.options.band);
    this.jobsTotal = Number.isFinite(passes) ? bands * passes : Infinity;
    for (const w of this.workers) this.dispatch(w);
  }

  /**
   * Another `coarse` (as in the options) from the next image on: 1 for a final render, more for a view that moves. It starts
   * nothing and compiles nothing, so one renderer can do both in turn.
   */
  setCoarse(coarse: number) {
    this.options.coarse = coarse;
    if (!this.gpu) return;
    askCoarse(this.view, coarse);
    this.wake?.();
  }

  /**
   * Denoises every picture on the GPU, where it is traced: `weights` is a network of OIDN's as a .tza archive
   * (`@boxofapps/ray-wasm/models/...`), `moving` another for the small pictures of a moving view, where `weights` is a large one. Null for none.
   * Rendering goes on, not denoised, until it is loaded: then this resolves to true. False on the CPU, where a page denoises
   * the frames it gets (./denoise.ts).
   *
   * Frames then need no `guides`.
   */
  async setDenoiser(weights: Uint8Array | null, moving: Uint8Array | null = null): Promise<boolean> {
    if (!this.gpu) return false;
    await this.gpu.denoiser(weights && { whole: weights, moving });
    if (this.disposed) return false;
    // The picture there is, denoised, or as it was
    this.showAgain();
    return !!weights;
  }

  /**
   * Has pictures drawn on the GPU: frames come with a `bitmap` ready for a canvas in place of their numbers, which saves a
   * moving view most of what a frame costs. Another look (an exposure) draws the last frame again. Null for numbers again.
   * False on the CPU, whose frames a page draws itself.
   */
  async setLook(look: BoaRayLook | null): Promise<boolean> {
    if (!this.gpu) return false;
    const had = this.look;
    this.look = look;
    const bitmap = await this.gpu.look(look);
    if (this.disposed || !look !== !this.look) return !!look;
    // The one there is may have been left raw
    if (bitmap && this.last && had && !had.raw === !look!.raw) this.give({ ...this.last, bitmap }, []);
    else {
      bitmap?.close();
      this.showAgain();
    }
    return !!look;
  }

  /** The last frame with its numbers (all but the guides), which a drawn one comes without. */
  async read(): Promise<BoaRayFrame | null> {
    const last = this.last;
    if (!last || last.color.length || !this.gpu) return last;
    const got = await this.gpu.read();
    // Of the newest by then
    return got && { ...this.last!, ...got.picture, width: got.width, height: got.height, passes: got.passes };
  }

  /** Stops rendering; the last frame stays the last. An edit starts it again. */
  stop() {
    this.stopped = true;
    this.image++;
    if (askStop(this.view).leaves) this.gpu?.interrupt();
  }

  dispose() {
    this.stop();
    this.disposed = true;
    cancelAnimationFrame(this.frameRequest);
    for (const w of this.workers) w.terminate();
    // Freed once what it is doing is done (drive)
    this.gpu = null;
    clearTimeout(this.resting);
    this.wake?.();
    this.listeners.clear();
    this.failures.clear();
    // Nothing answers now: what was waiting ends
    for (const job of this.jobs.values()) for (const w of job.waits) w.resolve(false);
    this.jobs.clear();
    for (const p of this.pending.values()) p.resolve({ rebuilt: false, last: null });
    this.pending.clear();
    for (const resolve of this.parts.values()) resolve(null);
    this.parts.clear();
  }

  /** A camera or a size for the GPU: resolves once it, or a newer one, is taken. */
  private viewEdit(part: "camera" | "size", camera: Camera | null, size: Size | null): Promise<boolean> {
    const { edit, leaves } = askView(this.view, ++this.nextEdit, camera, size);
    this.restLater();
    return this.waitFor(edit, leaves, part);
  }

  /** The view rests once nothing has been asked of it for a while: longer where the last things came further apart. */
  private restLater() {
    const now = performance.now();
    const apart = now - this.askedAt;
    this.askedAt = now;
    clearTimeout(this.resting);
    this.resting = setTimeout(
      () => {
        rested(this.view);
        this.wake?.();
      },
      apart < 3 * REST_MS ? Math.max(REST_MS, 1.5 * apart) : REST_MS,
    );
  }

  /** Shows what the image has once more. */
  private showAgain() {
    askAgain(this.view);
    this.wake?.();
  }

  /** A scene edit for the GPU, made by `make`; `goesOn` for the rest of one that waited for its kernel. */
  private sceneEdit(make: (g: GpuRenderer) => Promise<Made>, goesOn = false): Promise<boolean> {
    const id = ++this.nextEdit;
    const { leaves } = askScene(this.view, id, goesOn);
    if (!goesOn) this.restLater();
    this.jobs.set(id, { make, waits: [] });
    return this.waitFor(id, leaves);
  }

  private waitFor(id: number, leaves: boolean, part?: "camera" | "size"): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (leaves) this.gpu?.interrupt();
    const job = this.jobs.get(id) ?? { waits: [] };
    this.jobs.set(id, job);
    const done = new Promise<boolean>((resolve, reject) => job.waits.push({ part, resolve, reject }));
    this.wake?.();
    return done;
  }

  /** Renders on the GPU: whatever the view wants next, one thing at a time, until disposed of. */
  private async drive(g: GpuRenderer) {
    while (!this.disposed) {
      const step = next(this.view);
      if (step.do === "edit") await this.makeEdit(g, step.edit);
      else if (step.do === "trace") await this.trace(g, step.trace);
      else {
        await new Promise<void>((resolve) => (this.wake = resolve));
        this.wake = null;
      }
    }
    g.free();
  }

  private async makeEdit(g: GpuRenderer, edit: Edit) {
    const job = this.jobs.get(edit.id);
    this.jobs.delete(edit.id);
    let restarted = false;
    // A refused edit leaves what it was for as it was, and the rest is made
    const made = async (work: () => Promise<Made | void>, part?: "camera" | "size") => {
      const waits = job?.waits.filter((w) => w.part === part) ?? [];
      try {
        const { rebuilt, sent } = (await work()) ?? { rebuilt: false, sent: true };
        restarted ||= sent;
        return () => waits.forEach((w) => w.resolve(rebuilt));
      } catch (e) {
        return () => waits.forEach((w) => w.reject(e));
      }
    };
    const answers: (() => void)[] = [];
    if (edit.kind === "scene") answers.push(await made(() => job!.make!(g)));
    else {
      const { size, camera } = edit;
      if (size)
        answers.push(
          await made(async () => {
            await g.set_resolution(size.width, size.height);
            this.resized = size;
            Object.assign(this.scene, size);
          }, "size"),
        );
      if (camera) answers.push(await made(() => g.set_camera(Float32Array.from(camera.transform), camera.fov, ...camera.shift), "camera"));
    }
    if (restarted) this.gpuGuides = null;
    edited(this.view, restarted, { width: g.width(), height: g.height() });
    for (const answer of answers) answer();
  }

  /**
   * Renders passes and hands on their frame. The guides come with every small picture, and with a whole one that is the
   * first, the last, or a second after those before: they are twice the colour's bytes.
   */
  private async trace(g: GpuRenderer, trace: Trace) {
    const v = this.view;
    const { width, height, passes, small } = trace;
    const pixels = width * height;
    const held = this.gpuGuides?.albedo.length === 3 * pixels ? this.gpuGuides : null;
    const carried = this.guides && !this.look;
    const guides = carried && (small || !held || v.done + passes >= v.passes || performance.now() - held.at > 1000);
    let got: Awaited<ReturnType<GpuRenderer["trace"]>>;
    try {
      got = await g.trace(width, height, passes, guides, small);
    } catch (e) {
      failed(v);
      if (this.disposed) return;
      const message = `boa-ray on the GPU: ${e instanceof Error ? e.message : String(e)}`;
      console.error(message);
      for (const l of this.failures) l(message);
      return;
    }
    const { show, final } = traced(v, got.passes, got.ms, performance.now() - this.pictureAt);
    if (!show) return;
    this.pictureAt = performance.now();
    const done: unknown[] = [];
    if (got.picture && !this.disposed) this.give((this.last = this.frameOf(trace, got.passes, final, got.picture, guides)), done);
    void Promise.allSettled(done).then(() => {
      released(v);
      this.wake?.();
    });
  }

  private frameOf({ width, height, small }: Trace, passes: number, final: boolean, picture: Picture, guides: boolean): BoaRayFrame {
    const { albedo, normal } = picture;
    if (guides) this.gpuGuides = { albedo, normal, at: performance.now() };
    // None yet where they were turned on while this was traced: the next frame has them
    const has = this.guides && !picture.bitmap && this.gpuGuides?.albedo.length === 3 * width * height ? this.gpuGuides : { albedo, normal };
    return { ...picture, width, height, passes, coarse: small, final, albedo: has.albedo, normal: has.normal };
  }

  /** Hands a frame to the listeners, and what each says of being done with it to `done`. */
  private give(frame: BoaRayFrame, done: unknown[]) {
    for (const l of this.listeners)
      try {
        done.push(l(frame));
      } catch (e) {
        // A listener's own mistake doesn't stop the renderer
        console.error(e);
      }
  }

  /** Sends one edit to every worker, in order after earlier edits, then starts a new image. */
  private edit(message: (id: number) => ToWorker, onDone?: (m: Done) => void): Promise<boolean> {
    this.image++; // bands still in flight belong to the old image
    const run = this.edits.then(async () => {
      if (this.disposed) return false;
      const { rebuilt, last } = await this.broadcast(message).catch(async (e: unknown) => {
        // The workers refused it and keep the scene they had: go on rendering that
        await this.restart();
        throw e;
      });
      if (this.disposed) return false;
      if (last) onDone?.(last);
      this.stopped = false;
      await this.restart();
      return rebuilt;
    });
    this.edits = run.catch(() => undefined);
    return run;
  }

  /** Sends a message to every worker; resolves when all have answered. */
  private broadcast(message: (id: number) => ToWorker): Promise<{ rebuilt: boolean; last: Done | null }> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { left: this.workers.length, rebuilt: false, last: null, resolve, reject });
      for (const w of this.workers) w.postMessage(message(id));
    });
  }

  /** A new image: coarse first when asked, then the scene's own size. */
  private async restart() {
    if (this.stopped) return;
    const { width, height } = this.scene;
    const c = Math.max(1, Math.floor(this.options.coarse));
    if (c > 1 && width >= 2 * c) {
      const cw = Math.ceil(width / c);
      const ch = Math.max(1, Math.round((height * cw) / width));
      await this.broadcast((id) => ({ type: "resolution", id, width: cw, height: ch }));
      this.begin(cw, ch, true, 1);
    } else {
      if (this.resized) await this.broadcast((id) => ({ type: "resolution", id, width, height }));
      await this.buildCache();
      if (this.disposed) return;
      this.begin(width, height, false, this.options.passes);
    }
  }

  /**
   * Builds the light cache across the workers, unless it is current: each worker builds one part, then
   * every worker reads all the parts. Parts of a scene edited meanwhile are dropped; the edit builds
   * its own.
   */
  private async buildCache() {
    const version = this.version;
    if (this.cached === version) return;
    const n = this.workers.length;
    const parts = await Promise.all(
      this.workers.map(
        (w, part) =>
          new Promise<Uint8Array | null>((resolve) => {
            const id = ++this.nextId;
            this.parts.set(id, resolve);
            w.postMessage({ type: "cachePart", id, part, parts: n } satisfies ToWorker);
          }),
      ),
    );
    if (version !== this.version) return;
    const built = parts.filter((p): p is Uint8Array => p !== null);
    if (built.length) {
      const sizes = built.map((p) => p.length);
      const blob = new Uint8Array(sizes.reduce((a, b) => a + b, 0));
      let at = 0;
      for (const p of built) blob.set(p, (at += p.length) - p.length);
      await this.broadcast((id) => ({ type: "cacheSet", id, sizes, blob }));
    }
    if (version === this.version) this.cached = version;
  }

  private begin(width: number, height: number, coarse: boolean, passes: number) {
    this.image++;
    if (coarse) this.coarseImage = null;
    this.size = { width, height, coarse };
    this.sum = new Float32Array(width * height * STRIDE);
    this.rowPasses = new Uint32Array(height);
    const bands = Math.ceil(height / this.options.band);
    this.jobsTotal = Number.isFinite(passes) ? bands * passes : Infinity;
    this.nextJob = 0;
    this.busy = 0;
    for (const w of this.workers) this.dispatch(w);
  }

  /** Gives a worker its next band: passes in order, each pass a sweep of bands over the image. */
  private dispatch(w: Worker) {
    if (this.stopped || this.nextJob >= this.jobsTotal) return;
    const { band, maxDepth } = this.options;
    const bands = Math.ceil(this.size.height / band);
    const pass = Math.floor(this.nextJob / bands);
    const y0 = (this.nextJob % bands) * band;
    this.nextJob++;
    this.busy++;
    w.postMessage({ type: "rows", image: this.image, y0, y1: Math.min(this.size.height, y0 + band), seed: pass + 1, samples: 1, maxDepth } satisfies ToWorker);
  }

  private onMessage(w: Worker, m: FromWorker) {
    if (m.type === "cachePart") {
      this.parts.get(m.id)?.(m.data);
      this.parts.delete(m.id);
      return;
    }
    if (m.type === "error" && m.id !== null && this.parts.has(m.id)) {
      // Rendering goes on with the other workers' parts, or without a cache: a worker out of memory
      // here isn't a reason to stop
      console.error(`boa-ray worker, building the light cache: ${m.message}`);
      this.parts.get(m.id)?.(null);
      this.parts.delete(m.id);
      return;
    }
    if (m.type === "done" || (m.type === "error" && m.id !== null)) {
      const p = this.pending.get(m.id!);
      if (!p) return;
      if (m.type === "error") {
        this.pending.delete(m.id!);
        p.reject(new Error(m.message));
        return;
      }
      p.last = m;
      p.rebuilt ||= m.rebuilt;
      if (--p.left === 0) {
        this.pending.delete(m.id);
        p.resolve({ rebuilt: p.rebuilt, last: p.last });
      }
      return;
    }
    if (m.type === "error") {
      console.error(`boa-ray worker: ${m.message}`);
      // A band that failed: that worker gets no more of this image (a wasm trap would fail them all),
      // and the others finish it
      if (m.image === this.image) {
        this.busy--;
        if (this.size.coarse && this.busy === 0 && this.nextJob >= this.jobsTotal) this.afterCoarse();
      }
      return;
    }
    if (m.image !== this.image) return; // a band of an image since replaced; the worker gets new work from the edit
    this.busy--;
    const rowLen = this.size.width * STRIDE;
    for (let y = m.y0; y < m.y1; y++) {
      const off = y * rowLen;
      const src = (y - m.y0) * rowLen;
      for (let i = 0; i < rowLen; i++) this.sum[off + i] = this.sum[off + i]! + m.data[src + i]!;
      this.rowPasses[y]!++;
    }
    this.schedule();
    const finished = this.busy === 0 && this.nextJob >= this.jobsTotal;
    if (finished && this.size.coarse) {
      this.afterCoarse();
      return;
    }
    this.dispatch(w);
  }

  /** The coarse pass is done: show it, then the scene's own size, with its light cache. */
  private afterCoarse() {
    this.emit();
    const image = this.image;
    void this.broadcast((id) => ({ type: "resolution", id, width: this.scene.width, height: this.scene.height }))
      .then(() => (image === this.image ? this.buildCache() : undefined))
      .then(() => {
        if (image === this.image) this.begin(this.scene.width, this.scene.height, false, this.options.passes);
      });
  }

  private schedule() {
    this.dirty = true;
    if (this.frameRequest) return;
    const raf = globalThis.requestAnimationFrame ?? ((f: FrameRequestCallback) => setTimeout(() => f(performance.now()), 16));
    const tick = () => {
      this.frameRequest = 0;
      if (!this.dirty) return;
      // A coarse frame and the last one go out at once; the others wait their turn
      const last = this.busy === 0 && this.nextJob >= this.jobsTotal;
      if (this.size.coarse || last || performance.now() >= this.nextEmit) this.emit();
      else this.frameRequest = raf(tick) as number;
    };
    this.frameRequest = raf(tick) as number;
  }

  /** Builds the frame as it stands and hands it to the listeners. */
  private emit() {
    this.dirty = false;
    if (!this.listeners.size) return;
    const start = performance.now();
    const { width: w, height: h, coarse } = this.size;
    const n4 = 4 * w * h;
    if (this.rgba.length !== n4) [this.rgba, this.filtered, this.filterScratch] = [new Float32Array(n4), new Float32Array(n4), new Float32Array(n4)];
    const rgba = this.rgba;
    const guides = this.guides;
    const albedo = new Float32Array(guides ? 3 * w * h : 0);
    const normal = new Float32Array(guides ? 3 * w * h : 0);
    const sum = this.sum;
    let least = Infinity;
    const stand = coarse ? null : this.coarseImage;
    for (let y = 0; y < h; y++) {
      const n = this.rowPasses[y]!;
      least = Math.min(least, n);
      if (!n) {
        if (stand) {
          // The coarse pass's nearest pixel
          const cy = Math.min(stand.height - 1, Math.floor((y * stand.height) / h));
          const withGuides = guides && stand.albedo.length > 0;
          for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const ci = cy * stand.width + Math.min(stand.width - 1, Math.floor((x * stand.width) / w));
            for (let c = 0; c < 4; c++) rgba[4 * i + c] = stand.rgba[4 * ci + c]!;
            if (withGuides)
              for (let c = 0; c < 3; c++) {
                albedo[3 * i + c] = stand.albedo[3 * ci + c]!;
                normal[3 * i + c] = stand.normal[3 * ci + c]!;
              }
          }
        } else rgba.fill(0, 4 * y * w, 4 * (y + 1) * w);
        continue;
      }
      const k = 1 / n;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const j = STRIDE * i;
        rgba[4 * i] = sum[j]! * k;
        rgba[4 * i + 1] = sum[j + 1]! * k;
        rgba[4 * i + 2] = sum[j + 2]! * k;
        rgba[4 * i + 3] = alphaOf(sum, j, n);
        if (guides)
          for (let c = 0; c < 3; c++) {
            albedo[3 * i + c] = sum[j + 4 + c]! * k;
            normal[3 * i + c] = sum[j + 7 + c]! * k;
          }
      }
    }
    if (coarse && least > 0) this.coarseImage = { width: w, height: h, rgba: rgba.slice(), albedo, normal };
    // The scene's filter over the finished pixels (the workers sample each pixel over its own area)
    const filtered = convolve(rgba, w, h, 4, this.kernel, this.filtered, this.filterScratch);
    const color = new Float32Array(3 * w * h);
    const alpha = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      color[3 * i] = filtered[4 * i]!;
      color[3 * i + 1] = filtered[4 * i + 1]!;
      color[3 * i + 2] = filtered[4 * i + 2]!;
      alpha[i] = filtered[4 * i + 3]!;
    }
    const passes = Number.isFinite(least) ? least : 0;
    const frame: BoaRayFrame = { width: w, height: h, passes, coarse, final: !coarse && passes >= this.options.passes, color, alpha, albedo, normal, clean: new Float32Array(0), denoised: false, bitmap: null };
    this.last = frame;
    for (const l of this.listeners) l(frame);
    // The listeners' time counts too: drawing the frame is main-thread time as well
    const end = performance.now();
    this.nextEmit = end + 3 * (end - start);
  }
}
