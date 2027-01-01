/// <reference path="./assets.d.ts" />
// MuTracer (@meimu/mutracer): on WebGPU only (its WebGL 2 fallback is refused: it compiled for minutes and drew nothing), with its own canvas and device. THREESync
// converts the scene and follows edits incrementally; RenderLoop draws a low-resolution preview while
// things change, then refines. Notes: docs/renderers/README.md.
import { Camera, createEasuPass, type Denoiser, Engine, RenderLoop } from "@meimu/mutracer";
import { THREESync } from "@meimu/mutracer/three";
import { autoexposure } from "./exposure.ts";
import { DiskLight, OpenPBRMaterial, SphereLight, Texture } from "@meimu/mutracer";
import { parseMaterialX } from "@meimu/mutracer/materialx";

/**
 * MuTracer's material for a MaterialX document, made once per document, with what it left out (its parser warns where
 * it can't follow a node or a type, rather than failing); why, when it couldn't read one at all. The last 256 kept:
 * every value dragged on a MaterialX material is a new document.
 */
type FromMaterialX = { material: OpenPBRMaterial; warnings: string[]; images?: Promise<string[]> } | { problem: string };
const fromMaterialX = new Map<string, FromMaterialX>();
/**
 * `base` is where the document's image files are, relative to it (the material's `userData.materialXBase`, a URL ending in
 * "/" for a folder, or the document's own URL): its images are fetched, set into the graph, and `images` settles once
 * they are in, with the files that failed. Until then the graph draws each image node's default (a textured .mtlx
 * traced before its images arrive shows its maps' defaults). Without a base, images stay their defaults and are said.
 */
function materialFromMaterialX(text: string, base?: string): FromMaterialX {
  const key = base ? `${base}
${text}` : text;
  let made = fromMaterialX.get(key);
  if (!made) {
    try {
      const parsed = parseMaterialX(text);
      const graph = parsed.graph;
      const used = graph ? [...parsed.images].filter(([node]) => graph.nodes.some((n) => n.id === node)) : [];
      const warnings = [...parsed.warnings];
      if (used.length && !base) warnings.push(`${used.length} image${used.length > 1 ? "s" : ""} not loaded: give the material userData.materialXBase, where its files are`);
      const images =
        graph && used.length && base
          ? Promise.all(
              used.map(async ([node, image]) => {
                try {
                  // Named by the scene: without the page's cookie, and on the page's own site only where the base is there.
                  const from = new URL(base, location.href);
                  const at = new URL(image.file, from);
                  if (at.host === location.host && from.host !== at.host) throw new Error("not beside the document");
                  const asset = await fetch(at, { credentials: "omit" });
                  if (!asset.ok) throw new Error(String(asset.status));
                  const texture = new Texture(await createImageBitmap(await asset.blob()));
                  texture.colorSpace = image.srgb ? "srgb" : "linear";
                  texture.flipY = true;
                  if (image.wrapS) texture.wrapS = image.wrapS;
                  if (image.wrapT) texture.wrapT = image.wrapT;
                  graph.setInput(node, "file", { type: "filename", value: texture });
                  return null;
                } catch (error) {
                  return `${image.file} (${error instanceof Error ? error.message : String(error)})`;
                }
              }),
            ).then((failed) => failed.filter((f): f is string => f !== null))
          : undefined;
      made = { material: new OpenPBRMaterial({ ...parsed.values, ...(graph && { graph }) }), warnings, ...(images && { images }) };
    } catch (error) {
      made = { problem: error instanceof Error ? error.message : String(error) };
    }
    fromMaterialX.set(key, made);
    if (fromMaterialX.size > 256) fromMaterialX.delete(fromMaterialX.keys().next().value!);
  }
  return made;
}
import type * as THREE from "three";

import { NEUTRAL_WGSL } from "./viewTransform.ts";
import { errorText, FirstImage, type MakeTracer, samplesLimit, type TraceImage, type Tracer, type TraceInput, type TraceOptions } from "./types.ts";

// Lens shift: its camera has no such setting and its conversion ignores three's view offset, but every ray and pass
// takes the projection from Camera.getProjectionMatrix, so the off-centre part of three's matrix can go in there.
// A patch on the class, as THREESync and the engine make and copy the Camera themselves, so a copy is recognised by
// standing where its source does. Check it when moving to a new version.
const shifted = new Set<THREE.PerspectiveCamera>();
/** Samples behind the first still image. */
const FIRST_STILL_SAMPLES = 32;

/** What this reaches into on a Render. Private in MuTracer, and pinned with it: check these on each new version. */
type RenderInternals = { _nextSampleTarget(): number; _denoisedSamples: number; _complete: boolean; samples: number; maxSamples: number };

/**
 * A denoise of one sample loses colour and highlights, and MuTracer's schedules can't avoid it: `progressive` filters sample 1 first, then
 * waits at least 500 ms for the next, and that image stays up while the count climbs (its viewer stops at 64 samples, so it hardly shows).
 * `converged` shows the raw image until it finishes. So: `progressive`, whose image stays up between denoises, with its first one at more
 * samples, and the moving preview on screen until then.
 */
function holdFirstDenoise(loop: RenderLoop, denoising: () => boolean) {
  const final = loop.final as unknown as RenderInternals;
  const nextFinal = final._nextSampleTarget.bind(final);
  final._nextSampleTarget = () => (denoising() && final._denoisedSamples === 0 ? Math.min(FIRST_STILL_SAMPLES, final.maxSamples) : nextFinal());
  const shown = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(final), "_presentable")!;
  Object.defineProperty(final, "_presentable", { get: () => (denoising() ? final._complete && final._denoisedSamples > 0 : shown.get!.call(final)) });
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-3 * (1 + Math.abs(b));

/** A world matrix without its scale (column-major): MuTracer's disc and sphere take their size from their radius. */
function rigid(elements: ArrayLike<number>): DiskLight["transform"] {
  const out = Array.from(elements);
  for (const c of [0, 4, 8]) {
    const k = Math.hypot(out[c]!, out[c + 1]!, out[c + 2]!) || 1;
    for (let i = 0; i < 3; i++) out[c + i] = out[c + i]! / k;
  }
  return out as unknown as DiskLight["transform"];
}
/** With one tracer on the page, every Camera is its; with more, a copy is told by standing where its source does (not while a tiled preview holds an older camera). */
const isCopyOf = (camera: Camera, source: THREE.PerspectiveCamera) => {
  if (shifted.size === 1) return true;
  const at = source.matrixWorld.elements;
  return near(camera.transform[12]!, at[12]!) && near(camera.transform[13]!, at[13]!) && near(camera.transform[14]!, at[14]!);
};
const projectionOf = Camera.prototype.getProjectionMatrix;
Camera.prototype.getProjectionMatrix = function (this: Camera, aspect?: number) {
  const matrix = projectionOf.call(this, aspect);
  for (const source of shifted)
    if (this.projection === "perspective" && source.view?.enabled && isCopyOf(this, source)) {
      const from = source.projectionMatrix.elements;
      // Each axis scaled to its own field of view: a fixed-size render widens a copy of the camera, x and y apart, for a margin.
      matrix[8] = from[8]! * (matrix[0]! / from[0]!);
      matrix[9] = from[9]! * (matrix[5]! / from[5]!);
    }
  return matrix;
};

/** The most pixels the moving preview runs at, so a large canvas doesn't ask its whole-image network for more memory than a GPU has. */
const PREVIEW_PIXELS = 1.5e6;
const previewScale = (width: number, height: number) => Math.min(1, Math.sqrt(PREVIEW_PIXELS / Math.max(width * height, 1)));

/**
 * OIDN on the scene's linear light. Its built-in filters run on the composed image, after tone mapping, which clips each
 * pixel at white first: at one sample, the sparse bright hits of a highlight are all clipped, and it comes out dull and
 * pale. And `readPixels("denoised")` then returns that clipped image, so the Frame Window's exposure worked on light
 * already cut at 1: a white backdrop taken down 0.6 stops went grey, highlights flattened
 * (2026-12-10). A custom filter is given the linear HDR ray colour and `readPixels("denoised")` returns it, so this one
 * serves the still image (the standard network) as well as the moving preview (the small one).
 */
function linearDenoiser(model: "small" | "standard", weightsUrl?: string): Denoiser & { dispose(): void } {
  type Network = { device: GPUDevice; unet: Promise<import("oidn-webgpu").Denoiser> };
  let network: Network | null = null;
  const load = (device: GPUDevice) => {
    if (network?.device === device) return network.unet;
    void network?.unet.then((u) => u.dispose());
    const unet = (async () => {
      const [{ loadDenoiser }, weights] = await Promise.all([
        import("oidn-webgpu"),
        weightsUrl ? { default: weightsUrl } : model === "small" ? import("@meimu/mutracer/oidn/weights/rt_hdr_alb_nrm_small.tza?url") : import("@meimu/mutracer/oidn/weights/rt_hdr_alb_nrm.tza?url"),
      ]);
      return loadDenoiser(weights.default, { device, aux: true, hdr: true });
    })();
    network = { device, unet };
    // A failed load (the network off for a moment) is tried again next time, not kept.
    unet.catch(() => {
      if (network?.unet === unet) network = null;
    });
    return unet;
  };
  return {
    async prepare({ device }) {
      await load(device);
    },
    async denoise({ device, width, height, color, albedo, normal, output }, { signal }) {
      const unet = await load(device);
      if (signal.aborted) return;
      const inputScale = await autoexposure(device, color, width, height);
      if (signal.aborted) return;
      // The preview (at most 1.5 MP) for throughput, as one tile where the device allows it; a still, up to 4K, responsive,
      // in the strips the library chooses (the same output, 0.7.1's notes say), since one tile that size can run the GPU
      // out of memory. 0.7.1's priority replaced 0.7.0's tiling: "none" was "throughput". An abort rejects: the preview has moved on, so it is not a failure.
      const result = await unet
        .denoise({ color: { data: color, width, height }, albedo: { data: albedo, width, height }, normal: { data: normal, width, height } }, { signal, inputScale, priority: model === "small" ? "throughput" : "responsive" })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return null;
          throw error;
        });
      if (!result) return;
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(result.output.data, 0, output, 0, width * height * 16);
      device.queue.submit([encoder.finish()]);
    },
    dispose() {
      void network?.unet.then((u) => u.dispose());
      network = null;
    },
  };
}

/** Neutral on its composed image, which comes sRGB-encoded (extended past 1 when the page allows): decoded, tone mapped, encoded. */
function neutralPass() {
  const code = /* wgsl */ `${NEUTRAL_WGSL}
@group(0) @binding(0) var source: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let c = textureLoad(source, vec2i(at.xy), 0);
  return vec4f(linearToSrgbEncoded(neutralToneMap(srgbToLinear(c.rgb))), c.a);
}
`;
  let made: { device: GPUDevice; format: GPUTextureFormat; pipeline: GPURenderPipeline } | null = null;
  return (ctx: { device: GPUDevice; encoder: GPUCommandEncoder; input: GPUTexture; output: GPUTexture }) => {
    const { device, input, output } = ctx;
    if (made?.device !== device || made.format !== output.format) {
      const module = device.createShaderModule({ code });
      const pipeline = device.createRenderPipeline({
        layout: "auto",
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format: output.format }] },
        primitive: { topology: "triangle-list" },
      });
      made = { device, format: output.format, pipeline };
    }
    const group = device.createBindGroup({ layout: made.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: input.createView() }] });
    const pass = ctx.encoder.beginRenderPass({ colorAttachments: [{ view: output.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }] });
    pass.setPipeline(made.pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
  };
}

/** As makeTracer, keeping MuTracer's own objects within reach: denoising, converge(), diagnostics, the atlas budget. */
export function makeMuTracer(canvas: HTMLCanvasElement, input: TraceInput, options: TraceOptions): Tracer & { engine: Engine; loop: RenderLoop } {
  // Where materials are edited as it draws (ActiveShade in a view), 0.4.0's editing variant is compiled in the
  // background and then serves those edits without a wait for shaders. It has a price, so nothing else asks for it: a
  // second, universal shader to compile, slower sampling while that one serves, and room for 256 maps in the lean one.
  const engine = new Engine({ canvas, backend: "webgpu", ...(options.editing ? { shaderPrefetch: "editing" as const } : {}) });
  // Linear, as V-Ray's and boa-ray's frame buffers show by default: the same scene compares fairly.
  engine.display.toneMapping = "linear";
  engine.display.setSize(options.width, options.height);
  // In a view, the views' look (`options.view`): it has no Neutral of its own, so its image goes out unclamped (its
  // extended-range output, which skips its tone mapping) at the exposure, and a pass of ours applies Neutral after
  // everything else it does (the upscale included). Where the page has no extended range its image comes clamped, and
  // Neutral then only bends what is under 1.
  let view = options.view;
  const removeView = view ? engine.display.addPostProcess(neutralPass()) : null;
  if (view) {
    engine.display.hdrOutputEnabled = true;
    engine.display.toneMappingExposure = 2 ** view.exposure;
  }
  /** MaterialX documents MuTracer couldn't read, with why; and what it read only partly. */
  const unread = new Set<string>();
  const partly = new Set<string>();
  /** Material graphs handed to MuTracer and not yet installed: until they are, the image shows the materials' constants. */
  let graphsPending = false;
  /** Whether the scene has a fog volume, which MuTracer leaves out. */
  let fogLeftOut = false;
  const sync = new THREESync(engine, {
    ...input,
    // It turns three's point and spot lights into small spheres (radius 0.25) and reads their intensity
    // as radiance, far dimmer than three's candela. A radius of 0 is a true point, where the two agree.
    // A material drawn from a MaterialX document (the studio's OpenPBR with MaterialX maps) goes as MuTracer's own
    // OpenPBR with that document's graph, evaluated per sample on WebGPU.
    convertMaterial(source) {
      // A box of fog (three-gpu-pathtracer's fog material, the studio's Fog Volume): 0.4.0 declares SceneVolume but
      // renders none, so it is left out (null drops the mesh), said in the notes, rather than drawn as a solid box.
      if ((source as { isFogVolumeMaterial?: boolean }).isFogVolumeMaterial) {
        fogLeftOut = true;
        return null;
      }
      const data = (source as { userData?: { materialX?: unknown; materialXForTracers?: unknown; materialXBase?: unknown } }).userData;
      // The document written for the tracers when there is one (3js Studio's materials: a geompropvalue or a bump, which
      // MuTracer 0.4.0 can't read, would drop the whole graph), else the material's own.
      const text = typeof data?.materialXForTracers === "string" ? data.materialXForTracers : data?.materialX;
      if (typeof text !== "string") return undefined;
      const made = materialFromMaterialX(text, typeof data?.materialXBase === "string" ? data.materialXBase : undefined);
      const name = (source as { name?: string }).name || "a material";
      if ("material" in made) {
        // Read with something left out: said, as a difference between two renders never goes unsaid.
        for (const w of made.warnings) partly.add(`${name}: ${w}`);
        if (made.material.graph && !graphsPending) {
          graphsPending = true;
          queueMicrotask(afterGraphs);
        }
        // Its images in: the graph compiles again with them, and the image starts again once it has.
        void made.images?.then((failed) => {
          if (disposed) return;
          for (const f of failed) partly.add(`${name}: image ${f} didn't load`);
          graphsPending = true;
          afterGraphs();
        });
        return made.material;
      }
      // Drawn from the material's constants instead (three's conversion of its twin), and said in the frame window.
      unread.add(`${name}: ${made.problem}`);
      return undefined;
    },
    // A disc and a sphere (the app's `userData.area`, as the studio's lights carry it) go as MuTracer's own DiskLight and
    // SphereLight, radiance as given: three has neither (a disc previews as a square of its area, a sphere as a point).
    // Kept until the light's `userData.mutracerVersion` moves, which the app bumps when it changes.
    convertLight(source) {
      const area = source.userData.area as { shape: string; radius: number; radiance: number } | undefined;
      if (area?.shape === "disc" || area?.shape === "sphere") {
        source.updateMatrixWorld();
        const color = [source.color.r, source.color.g, source.color.b] as [number, number, number];
        const light = area.shape === "disc" ? new DiskLight({ color, intensity: area.radiance, radius: Math.max(area.radius, 1e-4) }) : new SphereLight({ color, intensity: area.radiance, radius: Math.max(area.radius, 0) });
        light.transform = rigid(source.matrixWorld.elements);
        return light;
      }
      source.userData.mutracerRadius ??= 0;
      return undefined;
    },
  });
  // Fewer pixels traced, upscaled by EASU with the texture detail recovered from display-size AOVs (0.3.1); not for a
  // measured or fixed-size image, which must be exact.
  const scale = !options.measuring && options.scale && options.scale < 1 ? Math.max(options.scale, 0.25) : 1;
  const loop = new RenderLoop(engine, {
    sync,
    // A render that only runs to its end (not editing: the Frame Window, a sequence) has no moving view to preview.
    preview: options.measuring || !options.editing ? false : undefined,
    final: {
      batchSamples: true,
      maxSamples: Math.min(samplesLimit(options), 1_000_000),
      // Its default is 3, where a mirror tower reflecting another reflecting a third goes black. Its count starts after
      // the direct light (its 1 is direct and one bounce, measured against three-gpu-pathtracer on a closed room,
      // 2026-12-05), and it takes no less than 1: Max Depth 1, direct light alone, isn't to be had from it.
      bounces: Math.max(1, Math.min(64, Math.round(options.bounces ?? 8) - 1)),
      // Its exact size: left to follow the canvas it rounds up to a multiple of 16 (801 × 601 came out 816 × 608). Not
      // with a resolution scale, which it takes only instead of a size (it throws on both: a trace may
      // ask for a scale without editing).
      ...((options.measuring || !options.editing) && scale === 1 ? { width: options.width, height: options.height } : {}),
      ...(scale < 1 ? { resolutionScale: scale, aovResolution: "display", aovs: ["diffuseColor", "specularColor", "depth"] } : {}),
    },
  } as ConstructorParameters<typeof RenderLoop>[1]);
  const upscale = scale < 1 ? createEasuPass({ albedoDetail: true }) : null;
  const removeUpscale = upscale ? engine.display.addPostProcess(upscale, { outputSize: (_: unknown, display: { width: number; height: number }) => display }) : null;
  shifted.add(input.camera);
  // Its moving preview defaults to 2 bounces, which turns mirrors and glass dull and milky beside the settled image.
  // Its adaptive resolution is what keeps this responsive on a heavy scene.
  if (loop.preview) loop.preview.bounces = 6;
  const filter = linearDenoiser("small");
  const stillFilter = linearDenoiser("standard", options.denoiseWeights);
  let size = { width: options.width, height: options.height };
  let lastShift = "";
  const first = new FirstImage();
  let problem = "";
  let denoise = false;
  holdFirstDenoise(loop, () => denoise);
  // Depth of field: THREESync makes the camera again on each tick with no aperture (its conversion takes the f-number
  // only as an option it isn't given), so the lens the app put in `userData.lens` goes on after each update. Its focus
  // distance comes across as three's `focus`, its film as `filmGauge`. A change starts the image again.
  let lensKey = "";
  const syncUpdate = sync.update.bind(sync);
  sync.update = () => {
    syncUpdate();
    const camera = engine.camera as (Camera & { fStop: number; focusDistance: number; metersPerUnit: number }) | undefined;
    if (!camera) return;
    const lens = input.camera.userData.lens as { fNumber: number; focusDistance: number; metersPerUnit: number } | null | undefined;
    camera.fStop = lens?.fNumber ?? 0;
    if (lens) {
      camera.focusDistance = lens.focusDistance;
      camera.metersPerUnit = lens.metersPerUnit;
    }
    const key = lens ? `${lens.fNumber}/${lens.focusDistance}/${lens.metersPerUnit}` : "";
    if (key !== lensKey) {
      lensKey = key;
      loop.final.restart();
      loop.preview?.restart();
      first.restart();
    }
  };
  /** With the denoiser on, more pixels and light candidates than its default preview: a viewport is small, and at half size or less there's little for the network to go on. */
  const previewSize = () => {
    if (!loop.preview) return;
    const scale = previewScale(size.width, size.height);
    Object.assign(
      loop.preview,
      denoise
        ? { resolutionScale: scale, adaptiveResolution: { targetFrameMs: 80, minScale: scale / 2 }, directLightCandidates: 16 }
        : { resolutionScale: 0.5, adaptiveResolution: { targetFrameMs: 80, minScale: 0.125 }, directLightCandidates: 2 },
    );
  };
  const setDenoise = (on: boolean) => {
    denoise = on;
    problem = "";
    // The moving preview through the small network on every sample, the still image through the standard one as it refines.
    const failed = (error: unknown) => (problem = errorText(error));
    // Not `coalesceSceneUpdates`, which would hold the last filtered image while the next is prepared: with the preview
    // filtered on every sample, one scene change (a new frame of an animation) left it at 0 samples and a black view for
    // good (0.3.0). A move may show a raw frame instead.
    loop.coalesceSceneUpdates = false;
    loop.final.setDenoiser(on ? { type: "custom", denoiser: stillFilter, schedule: "progressive" } : null)?.catch(failed);
    loop.preview?.setDenoiser(on ? { type: "custom", denoiser: filter, schedule: "every-sample" } : null)?.catch(failed);
    previewSize();
  };
  if (options.denoise) setDenoise(true);
  const stopError = engine.on("error", (error: Error) => (problem = error.message));
  /**
   * Whether a sample has come in since the last restart: until one has, "finished" is the last image's. A frame of few
   * passes converges again within a few milliseconds of a restart, between two looks at the progress, so a sequence
   * that waited to see the tracer leave "finished" waited for ever on its second frame (2026-11-26).
   */
  let sampledSinceRestart = true;
  const stopSample = loop.final.on("sample", () => {
    sampledSinceRestart = true;
    first.reached();
  });
  let disposed = false;
  // A material graph (a MaterialX document) compiles in the background, and until it is installed MuTracer draws the
  // material's constants: a render that finished first showed white spheres. Once the graphs it holds are in, the
  // image starts again; a later edit's graphs the same (changed("scene")).
  let graphsInstalled = 0;
  let graphNote = "";
  // One wait at a time: an edit while one is out asks for another after it, rather than a waiter per edit.
  let waiting = false;
  let again = false;
  function afterGraphs(): void {
    if (waiting) {
      again = true;
      return;
    }
    waiting = true;
    const done = () => {
      waiting = false;
      if (again && !disposed) {
        again = false;
        afterGraphs();
      }
    };
    void engine.waitForMaterialGraphs().then((r) => {
      done();
      if (disposed) return;
      if (r.outcome !== "superseded") graphsPending = false;
      // Said only when a graph failed: the frame window shows notes as warnings.
      graphNote = r.state.status === "failed" || r.state.diagnostics.length ? `Material graphs: ${r.state.diagnostics.map((d) => d.message).join("; ") || r.state.status}` : "";
      // The scene moved on while compiling (THREESync commits in steps): wait for the newer one.
      if (r.outcome === "superseded") return afterGraphs();
      if (r.outcome !== "settled" || r.state.installedRevision === graphsInstalled) return;
      graphsInstalled = r.state.installedRevision;
      loop.final.restart();
      loop.preview?.restart();
      first.restart();
    }, () => {
      done();
      graphsPending = false;
    });
  }
  /**
   * What MuTracer is still getting ready, from its own diagnostics. Its shaders compile on the GPU driver while the
   * page sits idle: with the 55 MaterialX samples in one scene, about a minute (2026-11-20, profiled), and until they
   * are in the image is black or shows the materials' constants. Said so a plain image isn't taken for the result.
   */
  let pendingAt = 0;
  let pendingWas = "";
  // Asked twice a second at most: the diagnostics gather the whole pipeline's state, and progress is read every frame.
  const pendingNow = (): string => {
    const now = performance.now();
    if (now - pendingAt < 500) return pendingWas;
    pendingAt = now;
    return (pendingWas = pendingFrom());
  };
  const pendingFrom = (): string => {
    const d = engine.getDiagnostics();
    if (d?.shaderCompilation?.status === "compiling") {
      const { completedPipelineCount: done, pipelineCount: all } = d.shaderCompilation;
      return `compiling shaders${all > 1 ? ` (${done} of ${all})` : ""}`;
    }
    return d?.materialGraphs?.status === "compiling" || graphsPending ? "compiling material graphs" : "";
  };
  loop.start();
  afterGraphs();

  return {
    engine,
    loop,
    id: "mutracer",
    progress() {
      const status = loop.status;
      return {
        phase: problem || status === "error" ? "error" : status === "finished" && sampledSinceRestart ? "finished" : first.ms === null && status !== "previewing" ? "preparing" : "rendering",
        samples: sampledSinceRestart ? loop.final.samples : 0,
        fresh: sampledSinceRestart,
        firstImageMs: first.ms,
        backend: engine.info ? `${engine.info.backend}${engine.info.adapterName ? `, ${engine.info.adapterName}` : ""}` : "",
        problem: problem || loop.lastError?.message || "",
        ...(pendingNow() && { pending: pendingNow() }),
        notes: [...(fogLeftOut ? ["MuTracer leaves fog volumes out (it renders none yet): three-gpu-pathtracer draws them."] : []), ...(graphNote ? [graphNote] : []), ...(partly.size ? [`MaterialX MuTracer read only partly: ${[...partly].slice(0, 6).join("; ")}${partly.size > 6 ? ` and ${partly.size - 6} more` : ""}`] : []), ...(unread.size ? [`MaterialX MuTracer couldn't read, drawn constant: ${[...unread].join("; ")}`] : [])],
      };
    },
    changed(what) {
      // The sync sees camera and scene edits by itself on its next tick, but not a change of lens shift alone.
      if (what === "camera") {
        const p = input.camera.projectionMatrix.elements;
        const shift = input.camera.view?.enabled ? `${p[8]}/${p[9]}` : "";
        if (shift !== lastShift) {
          lastShift = shift;
          loop.final.restart();
          loop.preview?.restart();
        }
      }
      if (what === "scene") afterGraphs();
      first.restart();
    },
    restart() {
      loop.final.restart();
      loop.preview?.restart();
      first.restart();
      sampledSinceRestart = false;
    },
    resize(width, height) {
      size = { width, height };
      previewSize();
      engine.display.setSize(width, height);
      first.restart();
    },
    setDenoise,
    setViewExposure(stops) {
      if (!view) return;
      view = { exposure: stops };
      engine.display.toneMappingExposure = 2 ** stops;
      // A finished image is no longer presented each frame.
      engine.display.present(loop.final);
    },
    async capture(): Promise<TraceImage | null> {
      try {
        const { width, height, data } = await loop.final.readPixels(denoise ? "denoised" : "hdr");
        return data.length ? { width, height, data: data as Float32Array } : null;
      } catch (error) {
        problem = errorText(error);
        return null;
      }
    },
    dispose() {
      removeView?.();
      if (disposed) return;
      disposed = true;
      shifted.delete(input.camera);
      stopError();
      stopSample();
      removeUpscale?.();
      upscale?.dispose();
      loop.dispose();
      filter.dispose();
      stillFilter.dispose();
      engine.dispose();
    },
  };
}

export const makeTracer: MakeTracer = makeMuTracer;
