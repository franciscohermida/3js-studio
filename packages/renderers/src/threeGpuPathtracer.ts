/// <reference path="./assets.d.ts" />
// three-gpu-pathtracer's WebGPUPathTracer: on three's own WebGPURenderer, here a second one with a
// canvas of its own, so it stands beside the views' renderer as the other tracers do. WebGPU only.
// Notes: docs/renderers/three-gpu-pathtracer.md.
import { PhysicalCamera } from "three-gpu-pathtracer";
import { FSRUpscaler, OIDNDenoiser, WebGPUPathTracer } from "three-gpu-pathtracer/webgpu";
import { autoexposure } from "./exposure.ts";
import { type BufferGeometry, Color, DataUtils, FloatType, HalfFloatType, type Material, Mesh, type MeshPhysicalMaterial, NeutralToneMapping, NoToneMapping, type RectAreaLight, type ToneMapping, type PerspectiveCamera, RenderTarget, type Scene } from "three";
import { GenerateMeshBVHWorker } from "three-mesh-bvh/worker";
import { WebGPURenderer } from "three/webgpu";

import { errorText, FirstImage, type MakeTracer, samplesLimit, type TraceImage, type Tracer, type TraceInput, type TraceOptions } from "./types.ts";

const DENOISED_SAMPLES = 64;
/**
 * Render Setup's bounces to the tracer's maxBounces. Before 0.0.29 it counted the hit that ends a path on a glowing
 * surface as a bounce and sampled no emissive mesh as a light, so at 1 a wall saw no lamp, and one more made 1 the direct
 * light, as MuTracer's 1 is. Since 0.0.29 it samples emissive surfaces as lights (a light tree): on 0.0.31 at Max Depth 1
 * a wall is lit by a glowing panel with none added, and a wall lit only by a bounce is black at 1 and lit at 2, as in
 * boa-ray (2026-12-12): 1 is the direct light alone, as V-Ray's.
 */
const BOUNCE_OFFSET = 0;

// Its workers take a geometry's arrays away while they build (a raycast then finds nothing), reorder its index and add to it, and it changes
// a camera's coordinate system. So it gets copies, and the app's own objects stay as they are.
const copies = new WeakMap<BufferGeometry, { key: string; copy: BufferGeometry }>();
function geometryCopy(source: BufferGeometry): BufferGeometry {
  const key = [source.index?.version, ...Object.values(source.attributes).map((a) => ("version" in a ? a.version : 0))].join("/");
  let made = copies.get(source);
  if (made?.key !== key) {
    made?.copy.dispose();
    copies.set(source, (made = { key, copy: source.clone() }));
  }
  return made.copy;
}
function sceneCopy(source: Scene, copies: SubsurfaceCopies): Scene {
  const scene = source.clone(true);
  scene.traverse((o) => {
    if (o instanceof Mesh) o.geometry = geometryCopy(o.geometry);
  });
  return withTracerFields(scene, copies);
}

type Subsurface = { weight: number; color: [number, number, number]; meanFreePath: [number, number, number]; anisotropy: number };
/** Each tracer's own (another tracer may still draw with a copy this one has replaced): disposed with the tracer. */
type SubsurfaceCopies = Map<Material, { version: number; copy: Material }>;
/**
 * A material with subsurface (`userData.subsurface`, @3js-studio/materials), as this tracer draws it: a transmissive
 * volume under its surface, extinction one over the mean free path per channel (attenuation at a distance of 1),
 * scattering in the subsurface colour. A copy, so the views keep their opaque material; made again when it changes.
 */
function subsurfaceOf(material: Material, copies: SubsurfaceCopies): Material {
  const sss = material.userData.subsurface as Subsurface | undefined;
  if (!sss) return material;
  const made = copies.get(material);
  if (made?.version === material.version) return made.copy;
  made?.copy.dispose();
  const copy = material.clone() as MeshPhysicalMaterial & { scatterStrength: number; multiscatterColor: Color; scatterAnisotropy: number };
  copy.transmission = Math.max(copy.transmission ?? 0, Math.min(1, sss.weight));
  copy.thickness = Math.max(copy.thickness ?? 0, 1);
  copy.attenuationDistance = 1;
  copy.attenuationColor = new Color(...(sss.meanFreePath.map((d) => Math.exp(-1 / d)) as [number, number, number]));
  copy.scatterStrength = 1;
  copy.multiscatterColor = new Color(...sss.color);
  copy.scatterAnisotropy = sss.anisotropy;
  // The tracer tints what crosses a volume by the base colour (its square root each way); OpenPBR's subsurface takes only
  // the subsurface colour, so the base goes white as far as subsurface weighs (as build.ts does for transmission).
  const w = Math.min(1, sss.weight);
  copy.color = copy.color.clone().lerp(new Color(1, 1, 1), w);
  if (w >= 1) copy.map = null;
  copies.set(material, { version: material.version, copy });
  return copy;
}

/**
 * The fields this tracer reads beside three's own, from what the app put in `userData`:
 * - a mesh's `userData.render.castShadows` false: `visibleToShadowRays` false (no shadow from sampled lights; it still
 *   blocks bounced light, as V-Ray's shadow visibility);
 * - a material's `userData.subsurface`: its transmissive copy (subsurfaceOf);
 * - an area light's `userData.area` (shape, radius, invisible): a disc is `isCircular` in a square of its diameter, and
 *   only a light not Invisible is seen by camera rays (`visibleToCameraRays`, which it otherwise leaves false: every
 *   light was unseen, where V-Ray shows an area light unless it is Invisible). A light with no `area` (the stand-in key
 *   of a scene with no lights) stays unseen.
 */
function withTracerFields(scene: Scene, copies: SubsurfaceCopies): Scene {
  scene.traverse((o) => {
    if ((o as Mesh).isMesh) {
      const mesh = o as Mesh & { visibleToShadowRays?: boolean };
      mesh.visibleToShadowRays = o.userData.render?.castShadows !== false;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => subsurfaceOf(m, copies)) : subsurfaceOf(mesh.material, copies);
    }
    const light = o as RectAreaLight & { isCircular?: boolean; visibleToCameraRays?: boolean; target?: import("three").Object3D };
    if (!light.isLight) return;
    // A spot's or sun's target: three's copy and clone give the light a detached clone of it, which no scene update
    // reaches, and this tracer aims the light by its world matrix.
    light.target?.updateMatrixWorld(true);
    const area = o.userData.area as { shape: string; radius: number; invisible: boolean } | undefined;
    light.visibleToCameraRays = !!area && !area.invisible && (area.shape === "plane" || area.shape === "disc");
    if (light.isRectAreaLight) {
      light.isCircular = area?.shape === "disc";
      if (area?.shape === "disc") light.width = light.height = Math.max(2 * area.radius, 0.01);
    }
  });
  return scene;
}
function followCamera(copy: PhysicalCamera, source: PerspectiveCamera) {
  const system = copy.coordinateSystem;
  copy.copy(source as PhysicalCamera, false);
  copy.coordinateSystem = system;
  // Depth of field, from the lens the app put in `userData.lens` (its copy above took a plain camera's missing aperture).
  // The tracer reads the aperture in metres (the focal length over the f-number, in millimetres): a scene in other units
  // takes an f-number scaled by its metres a unit. Without a lens, an aperture too small to blur.
  const lens = source.userData.lens as { fNumber: number; focusDistance: number; metersPerUnit: number } | null | undefined;
  copy.fStop = lens ? lens.fNumber * lens.metersPerUnit : 1e9;
  copy.focusDistance = lens?.focusDistance ?? source.focus;
  copy.apertureBlades = 0;
  copy.apertureRotation = 0;
  copy.anamorphicRatio = 1;
  copy.updateProjectionMatrix();
}

/** As makeTracer, keeping its three.js renderer within reach: `renderer.toneMapping` applies to the image. */
export function makeGpuPathTracer(canvas: HTMLCanvasElement, input: TraceInput, options: TraceOptions): Tracer & { renderer: WebGPURenderer } {
  const renderer = new WebGPURenderer({ canvas, antialias: false, trackTimestamp: true });
  // WebGPU only: no silent WebGL 2 fallback (as @3js-studio/viewport webgpuRenderer).
  (renderer as unknown as { _getFallback: unknown })._getFallback = null;
  renderer.toneMapping = NoToneMapping;
  renderer.setPixelRatio(1);
  renderer.setSize(options.width, options.height, false);
  // A device the browser takes away stops it drawing for good: said as its problem, not left as an image that never comes.
  renderer.onDeviceLost = (info) => fail(new Error(`The GPU device was lost (${[info.reason, info.message].filter(Boolean).join(": ") || "no reason given"}).`));
  const first = new FirstImage();
  const camera = new PhysicalCamera();
  camera.coordinateSystem = input.camera.coordinateSystem;
  followCamera(camera, input.camera);
  let tracer: WebGPUPathTracer | null = null;
  let problem = "";
  let ready = false;
  let frame = 0;
  let disposed = false;
  let sceneDirty = false;
  let refresh = false;
  /** The copy the tracer holds, kept so a change without new geometry is copied onto it rather than captured anew. */
  let held: Scene | null = null;
  const subsurface: SubsurfaceCopies = new Map();
  const capture = () => (held = sceneCopy(input.scene, subsurface));
  /** Places and lights from the scene onto the copy it holds, walked in the same order (clone keeps it). */
  const refreshCopies = () => {
    if (!held) return;
    const from: import("three").Object3D[] = [];
    input.scene.traverse((o) => from.push(o));
    let k = 0;
    let same = true;
    held.traverse((o) => {
      const source = from[k++];
      if (!source || source.type !== o.type) return void (same = false);
      o.matrix.copy(source.matrix);
      o.matrixWorld.copy(source.matrixWorld);
      o.matrixAutoUpdate = source.matrixAutoUpdate;
      o.visible = source.visible;
      if ((o as Mesh).isMesh) {
        (o as Mesh).material = (source as Mesh).material;
        o.userData.render = source.userData.render;
      }
      if ((o as import("three").Light).isLight) (o as import("three").Light).copy(source as import("three").Light, false);
    });
    withTracerFields(held, subsurface);
    held.environment = input.scene.environment;
    held.background = input.scene.background;
    held.environmentIntensity = input.scene.environmentIntensity;
    held.backgroundIntensity = input.scene.backgroundIntensity;
    held.environmentRotation.copy(input.scene.environmentRotation);
    held.backgroundRotation.copy(input.scene.backgroundRotation);
    // Objects came or went after all: captured again.
    if (!same || k !== from.length) sceneDirty = true;
    held.updateMatrixWorld(true);
  };
  let samples = 0;
  let settled: number | undefined;
  let renderMs: number | undefined;
  let finished = false;
  let denoise = !!options.denoise;
  let denoiser: OIDNDenoiser | null = null;
  let upscaler: FSRUpscaler | null = null;
  /** ActiveShade's fraction of the pixels traced (TraceOptions.scale); a render that runs to its end traces them all. */
  const scale = !options.measuring && options.editing && options.scale && options.scale < 1 ? Math.max(options.scale, 0.25) : 1;
  // It only denoises once the render stops, and drops its result when the render goes on (each pass starts from
  // the raw image and wipes across it by tiles), so denoising in stages flashes the raw image between them.
  // With the denoiser on, a view being edited stops once, early (a moving view is its raw low-resolution preview, by
  // design); a render that runs to its end takes all its passes and is denoised once at the end.
  const limit = () => (denoise && options.editing ? Math.min(DENOISED_SAMPLES, samplesLimit(options)) : samplesLimit(options));
  // The image as floats: the tracer draws it into our target itself (`renderTo`), linear, before any tone mapping. The
  // raw samples ("accumulated") into a float target; with the denoiser, the presented image ("beauty", the denoised one
  // once it is there), which blends, so into a half float target. The canvas it shows is 8 bits, cut at 1.
  let readTarget: RenderTarget | null = null;
  type Display = { material: { toneMapping: ToneMapping; exposure: number } };
  const displayOf = (t: WebGPUPathTracer) => (t as unknown as { _blitQuad?: Display })._blitQuad;
  /** The views' look on its canvas (`options.view`): its display tone maps with three's Neutral, at the exposure. */
  let view = options.view;
  const showView = (t: WebGPUPathTracer) => {
    const m = displayOf(t)?.material;
    if (!m || !view) return;
    m.toneMapping = NeutralToneMapping;
    // A uniform in the display material since 0.0.29: a change of the view's exposure compiles nothing.
    m.exposure = 2 ** view.exposure;
  };
  const readImage = async (t: WebGPUPathTracer): Promise<TraceImage | null> => {
    const beauty = denoise;
    const type = beauty ? HalfFloatType : FloatType;
    if (!readTarget || readTarget.texture.type !== type) {
      readTarget?.dispose();
      readTarget = new RenderTarget(1, 1, { type, depthBuffer: false });
    }
    // Linear for the capture, whatever the canvas shows: the display's tone mapping is put aside while it draws.
    const m = displayOf(t)?.material;
    const tone = m?.toneMapping;
    if (m && view) m.toneMapping = NoToneMapping;
    t.renderTo(readTarget, { output: beauty ? "beauty" : "accumulated" });
    if (m && view && tone !== undefined) m.toneMapping = tone;
    const { width, height } = readTarget;
    const raw = (await renderer.readRenderTargetPixelsAsync(readTarget, 0, 0, width, height)) as Float32Array | Uint16Array;
    const data = raw instanceof Uint16Array ? Float32Array.from(raw, (h) => DataUtils.fromHalfFloat(h)) : new Float32Array(raw);
    return { width, height, data };
  };
  const applyDenoise = async () => {
    const t = tracer;
    if (!t) return;
    if (denoise) {
      if (!denoiser) {
        // three-gpu-pathtracer's OIDNDenoiser asks for 0.6's initUNetFromURL(url, { device }, options), which oidn-webgpu
        // 0.7.1 deprecates: it is handed loadDenoiser in that shape. (The wrapper's tileExecute still warns until it moves.)
        // The network it runs is wrapped, to give each pass OIDN's exposure, which it doesn't (exposure.ts).
        const [{ loadDenoiser }, weights] = await Promise.all([import("oidn-webgpu"), options.denoiseWeights ? { default: options.denoiseWeights } : import("@meimu/mutracer/oidn/weights/rt_hdr_alb_nrm.tza?url")]);
        const initUNetFromURL = async (url: string, { device }: { device: GPUDevice }, network: { aux?: boolean; hdr?: boolean }) => {
          const unet = await loadDenoiser(url, { device, ...network });
          type Pass = Parameters<typeof unet.tileExecute>[0];
          return {
            dispose: () => unet.dispose(),
            tileExecute(pass: Pass) {
              let stopped = false;
              let stop: (() => void) | null = null;
              const { data, width, height } = pass.color as unknown as { data: GPUTexture; width: number; height: number };
              void autoexposure(device, data, width, height)
                .then((inputScale) => {
                  if (!stopped) stop = unet.tileExecute({ ...pass, inputScale } as Pass);
                })
                .catch((error: unknown) => (problem = errorText(error)));
              return () => {
                stopped = true;
                stop?.();
              };
            },
          };
        };
        denoiser = new OIDNDenoiser({ initUNetFromURL: initUNetFromURL as never, auxWeightsUrl: weights.default });
        denoiser.addEventListener("error", (e) => (problem = errorText((e as unknown as { error: unknown }).error)));
      }
      if (disposed || !denoise) return;
      t.setDenoiser(denoiser);
    } else t.setDenoiser(null);
    t.maxSamples = Number.isFinite(limit()) ? limit() : 0;
    t.reset();
    samples = 0;
    settled = renderMs = undefined;
    finished = false;
  };
  const captures: ((image: TraceImage | null) => void)[] = [];
  /**
   * How often light scatters on in fog after its first time: the bounces where any of the scene's fogs asks for it
   * (`userData.fogVolume.scatterGI`), else none. One number for the whole scene, as the tracer has it.
   */
  const fogBounces = () => {
    let on = false;
    input.scene.traverse((o) => void (on ||= (o.userData.fogVolume as { scatterGI?: boolean } | undefined)?.scatterGI === true));
    return on ? Math.max(1, Math.min(64, Math.round(options.bounces ?? 8))) : 0;
  };

  const loop = () => {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    if (!ready || !tracer) return;
    if (sceneDirty || refresh) tracer.maxFogBounces = fogBounces();
    if (sceneDirty) {
      sceneDirty = false;
      refresh = false;
      ready = false;
      void tracer.setScene(capture(), camera).then(() => (ready = true), fail);
      return;
    }
    if (refresh) {
      // No geometry changed (a camera move with the rest kept, an animation's frame): places, materials, lights and the
      // environment read again, the BVH kept. The copies follow the scene's objects by order (each holds the same
      // materials and lights; its meshes' places are copied over).
      refresh = false;
      refreshCopies();
      tracer.updateTransforms();
      tracer.updateMaterials();
      tracer.updateLights();
      tracer.updateEnvironment();
    }
    tracer.renderSample();
    if (captures.length) {
      const waiting = captures.splice(0);
      void readImage(tracer).then(
        (image) => waiting.forEach((done) => done(image)),
        (error: unknown) => {
          fail(error);
          waiting.forEach((done) => done(null));
        },
      );
    }
  };
  const fail = (error: unknown) => {
    problem = errorText(error);
    // A capture waits on the loop, which stops drawing after a failed scene: answered now, or the caller waits for ever.
    captures.splice(0).forEach((done) => done(null));
  };

  void (async () => {
    await renderer.init();
    if (disposed) return;
    tracer = new WebGPUPathTracer(renderer);
    showView(tracer);
    tracer.setBVHWorker(GenerateMeshBVHWorker);
    tracer.addEventListener("progress", (e) => {
      if (e.stage !== "rendering" || !e.samples) return;
      samples = e.samples.avg;
      // Its share of pixels at their last sample (it samples where the image needs it) and its time tracing.
      settled = e.samples.finished;
      renderMs = e.samples.renderTime;
      if (e.samples.min >= 1) first.reached();
    });
    tracer.addEventListener("complete", () => (finished = true));
    if (Number.isFinite(limit())) tracer.maxSamples = limit();
    // Render Setup's bounces (Max Depth): left unset it traced its own 15, whatever the scene said (2026-12-05).
    if (options.bounces !== undefined) tracer.maxBounces = Math.max(1, Math.min(64, Math.round(options.bounces))) + BOUNCE_OFFSET;
    // Scattering in fog is counted apart, and the tracer's own default is one, whatever the bounces: a fog's Scatter GI says.
    tracer.maxFogBounces = fogBounces();
    if (denoise) await applyDenoise();
    // A render that runs to its end: no low-resolution preview or fade from it, which a quick render's last image still showed.
    if (options.measuring || !options.editing) {
      tracer.dynamicLowRes = false;
      tracer.minSamples = 0;
      tracer.fadeDuration = 0;
      tracer.renderDelay = 0;
    }
    // A viewport (ActiveShade) traces a fraction of its pixels and FSR's spatial pass sharpens it up to size, so the
    // image settles about four times sooner. Without @pmndrs/upscaler (an optional peer) it is stretched instead.
    if (scale < 1) {
      tracer.renderScale = scale;
      try {
        const { Upscaler } = await import("@pmndrs/upscaler");
        if (disposed) return;
        upscaler = new FSRUpscaler({ Upscaler });
        tracer.setUpscaler(upscaler);
      } catch {
        // Stretched by the display, as before.
      }
    }
    await tracer.setScene(capture(), camera);
    ready = true;
  })().catch(fail);
  frame = requestAnimationFrame(loop);

  return {
    renderer,
    id: "three-gpu-pathtracer",
    progress() {
      return {
        phase: problem ? "error" : finished ? "finished" : first.ms === null ? "preparing" : "rendering",
        samples,
        firstImageMs: first.ms,
        backend: renderer.backend?.constructor?.name === "WebGPUBackend" ? "webgpu" : "needs WebGPU",
        problem,
        notes: [],
        settled,
        renderMs,
      };
    },
    changed(what, detail) {
      first.restart();
      samples = 0;
      settled = renderMs = undefined;
      finished = false;
      if (what === "camera") {
        followCamera(camera, input.camera);
        // Before its first scene there's nothing to update, and it throws; the scene takes the camera as it then stands.
        if (ready) tracer?.updateCamera();
      } else if (detail && !detail.geometry && held) refresh = true;
      else sceneDirty = true;
    },
    resize(width, height) {
      renderer.setSize(width, height, false);
      tracer?.reset();
      first.restart();
      samples = 0;
      settled = renderMs = undefined;
      finished = false;
    },
    setViewExposure(stops) {
      if (!view) return;
      view = { exposure: stops };
      if (tracer) showView(tracer);
    },
    setDenoise(on) {
      denoise = on;
      problem = "";
      first.restart();
      void applyDenoise().catch(fail);
    },
    async debug(view) {
      const t = tracer;
      if (!t || !ready) return null;
      if (view !== "samples" && !denoise) return null;
      const frameLater = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      // Its heat map measures on each call and draws with the measure before (the read lands a frame later).
      if (view === "samples") {
        t.renderSampleDensity();
        await frameLater();
        t.renderSampleDensity();
      } else t.renderAuxBuffer(view);
      // Drawn to its canvas; copied in the same task, before the next sample draws over it.
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext("2d")?.drawImage(canvas, 0, 0);
      return copy.toDataURL("image/png");
    },
    capture() {
      // Read after its next sample, as floats (readImage).
      return tracer ? new Promise<TraceImage | null>((done) => captures.push(done)) : Promise.resolve(null);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      tracer?.dispose();
      denoiser?.dispose();
      // Its dispose leaves an attached upscaler to its owner (0.0.31).
      upscaler?.dispose();
      for (const { copy } of subsurface.values()) copy.dispose();
      readTarget?.dispose();
      renderer.dispose();
    },
  };
}

export const makeTracer: MakeTracer = makeGpuPathTracer;
