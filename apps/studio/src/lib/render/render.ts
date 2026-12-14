// Rendering with boa-ray, as Max renders with V-Ray: Render (Shift+Q, F9) renders the active
// perspective view into the Rendered Frame Window until it has enough passes; ActiveShade keeps
// rendering and follows the work: a view that moves sends boa-ray the camera (no rebuild), an edit
// sends the scene again (boa-ray rebuilds what changed). boa-ray loads on first use, in Web Workers.
import { beforeReload } from "../reloadOnChange.ts";
import type { BoaRayFrame, BoaRayRenderer } from "@boxofapps/ray-wasm";
import { cameraFov, metresPerUnit, RENDER_SETUP_DEFAULTS, renderFlagsOf, type RenderSetup, vrayPropertiesOf } from "@3js-studio/scene";
import { FORMER_ID, type Tracer, type TracerId, tracerIdOf, tracerKind } from "@3js-studio/renderers";
import * as THREE from "three";
import { useLocalStorage } from "@vueuse/core";
import { zipSync } from "three/addons/libs/fflate.module.js";
import { computed, ref, shallowRef, watch } from "vue";

import type { BoaRaySource } from "@3js-studio/renderers/boa-ray";

import { currentTime, showFrame, timeRange } from "../animation.ts";
import { actions, content, docVersion, model, nodeIdOf, sceneView, viewports } from "../studio.ts";
import { denoised, denoiseInfo, denoiseQuality, onFrame as onDenoiseFrame, resetDenoise, showDenoised } from "./denoise.ts";
import { grade, gradeImage } from "./grade.ts";
import { domesRead, renders, TraceScene } from "./traceScene.ts";
import { type Lens, writeVrscene } from "./vrscene.ts";
import { cameraNode, cameraOfView } from "../cameraViews.ts";

export type RenderMode = "production" | "activeShade";

/** Render Setup's settings, the scene's. */
export const renderSettings = computed<RenderSetup>(() => {
  void docVersion.value;
  return { ...RENDER_SETUP_DEFAULTS, ...model.doc.renderSettings };
});
export function setRenderSettings(patch: Partial<RenderSetup>): void {
  model.set("scene/renderSettings", { ...renderSettings.value, ...patch }, { label: "Render Setup", merge: "render-setup" });
}
/** Render Setup, open or closed. */
export const setupOpen = ref(false);
/** The Production slot of Assign Renderer. */
export const productionRenderer = useLocalStorage<TracerId>("3js-studio:production-renderer", "boa-ray");
productionRenderer.value = tracerIdOf(productionRenderer.value);
/**
 * boa-ray GPU, a renderer of its own in the lists as V-Ray GPU is in Max's: boa-ray always on the page's GPU. Its kernel has no
 * MaterialX graphs, so those materials go plain (their own base colour, roughness and metalness) and the warnings name
 * them: what the GPU can do is seen on any scene. A scene it refuses for another reason renders
 * on the CPU and says why. boa-ray alone stays automatic: the GPU when the scene allows, the CPU otherwise.
 */
export const boaRayOnGpu = useLocalStorage("3js-studio:boa-ray-gpu", localStorage.getItem(`3js-studio:${FORMER_ID}-gpu`) === "true");

/** Render Setup's output size (Max's default is 640 × 480). */
export const outputSize = computed({
  get: () => ({ width: renderSettings.value.width, height: renderSettings.value.height }),
  set: (size: { width: number; height: number }) => setRenderSettings(size),
});
/**
 * V-Ray's "Fit resolution to VFB", for ActiveShade: on, the render follows the window's image area
 * (resizing the window changes the resolution); off, it keeps the output size and the image is
 * scaled to fit the window. A production render always uses the output size, as V-Ray's does.
 */
export const fitToWindow = useLocalStorage("3js-studio:render-fit-window", false);
/** The window's image area in CSS pixels, set by the window as it is resized. */
export const viewSize = ref({ width: 800, height: 600 });
/** The resolution rendered at. */
export const renderSize = computed(() =>
  mode.value === "activeShade" && fitToWindow.value ? viewSize.value : { width: renderSettings.value.width, height: renderSettings.value.height },
);
/** Passes (samples per pixel) a production render stops at. */
export const productionPasses = computed(() => renderSettings.value.passes);

export const windowOpen = ref(false);
export const mode = ref<RenderMode | null>(null);
export const status = ref<"idle" | "preparing" | "rendering" | "done" | "error">("idle");
// A code change's reload waits for a render, or a sequence, to finish (reloadOnChange.ts).
beforeReload.busy.push(() => (status.value === "preparing" || status.value === "rendering" ? "the render" : null));
export const problem = ref("");
export const warnings = ref("");
export const frame = shallowRef<BoaRayFrame | null>(null);
/** When the current image began, for the elapsed time. */
export const startedAt = ref(0);
/** When it reached its passes, or stopped. */
export const finishedAt = ref(0);
/** What a GPU tracer says of its progress beyond passes (three-gpu-pathtracer): pixels settled, time tracing. */
export const tracerStats = ref<{ settled?: number; renderMs?: number } | null>(null);

const THREE_TO_MAX = new THREE.Matrix4().makeRotationX(Math.PI / 2);

let renderer: BoaRayRenderer | null = null;
let sent = new Set<string>();
/**
 * A sequence's boa-ray renderer, kept from frame to frame as the GPU tracers' is: each frame's scene goes to it with
 * `update`. On its workers that keeps every unchanged mesh's BVH and the bitmaps it has (the boa-ray session,
 * 2026-12-10), where a new renderer a frame loaded the whole scene again; on the GPU it builds the GPU's scene again
 * but keeps the device and the renderer.
 */
let heldBoaRay: { key: string; made: BoaRayRenderer; sent: Set<string>; listening: () => void; reason: string } | null = null;
function dropHeldBoaRay() {
  if (heldBoaRay && renderer === heldBoaRay.made) renderer = null;
  heldBoaRay?.listening();
  heldBoaRay?.made.dispose();
  heldBoaRay = null;
}
let session = 0;
let stopFollowing: (() => void) | null = null;

/** Render Setup's View to Render, while that camera is still in the scene. */
const chosenCamera = () => {
  const id = renderSettings.value.camera;
  return id && cameraNode(id) ? id : null;
};

/** The cameras View to Render offers, by name. */
export const sceneCameras = computed(() => {
  void docVersion.value;
  return Object.values(model.doc.nodes)
    .filter((n) => cameraNode(n.id))
    .map((n) => ({ id: n.id, name: n.name }));
});

/**
 * The view rendered: View to Render's camera, wherever the views look; else the active view when it is a perspective
 * view, else the first that is.
 */
function renderCamera(): THREE.PerspectiveCamera | null {
  const v = viewports.value;
  if (!v) return null;
  const chosen = chosenCamera();
  // The camera's object space, where it looks down −Z (as a view bound to it takes it, cameraViews.ts).
  const space = chosen ? sceneView.groupOf(chosen)?.children[0] : undefined;
  if (chosen && space) {
    const { width, height } = renderSize.value;
    const aspect = width / Math.max(height, 1);
    // Max's field of view is horizontal; three's is vertical.
    const horizontal = THREE.MathUtils.degToRad(cameraFov(cameraNode(chosen)!.params));
    // Clipping of its own: the active view's would be an orthographic view's (near 0, a singular perspective) or tied to
    // where that view orbits.
    // A far plane 10⁸ times the near one drew nothing in three-gpu-pathtracer (2026-11-20): 10⁵, and in the scene's
    // units as 10 cm to 10 km, so a scene in millimetres isn't cut at 10 m.
    const unit = metresPerUnit(model.doc);
    const camera = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(horizontal / 2) / aspect)), aspect, 0.1 / unit, 1e4 / unit);
    space.updateWorldMatrix(true, false);
    space.matrixWorld.decompose(camera.position, camera.quaternion, new THREE.Vector3());
    camera.updateMatrixWorld(true);
    return camera;
  }
  const views = [v.activeView, ...v.views];
  const view = views.find((w) => w.camera instanceof THREE.PerspectiveCamera);
  if (!view) return null;
  // Up to date now, not at the next frame: a view just bound to a camera (C) still holds the old one.
  view.update(view.aspect);
  return view.camera as THREE.PerspectiveCamera;
}

/** The camera node the rendered view looks through, if any. */
function renderCameraNode() {
  const v = viewports.value;
  if (!v) return null;
  const chosen = chosenCamera();
  if (chosen) return cameraNode(chosen);
  const index = [v.active, ...v.views.keys()].find((k) => v.views[k]!.kind === "perspective");
  return index === undefined ? null : cameraNode(cameraOfView(index));
}

/** The lens of the camera the rendered view looks through (Max's Physical Camera), or null for a plain view. */
function renderLens(camera = renderCameraNode()): Lens | null {
  if (!camera) return null;
  const n = (name: string, d: number) =>
    typeof camera.params[name] === "number" ? (camera.params[name] as number) : d;
  return {
    focalLength: n("focalLength", 40),
    filmWidth: n("filmWidth", 36),
    shiftX: n("shiftX", 0) / 100,
    shiftY: n("shiftY", 0) / 100,
    ...(camera.params.dof === true && {
      fNumber: Math.max(n("fNumber", 8), 0.5),
      // Max's Use Target Distance unless Custom: the target's distance is kept in Target Distance as the target moves.
      focusDistance: Math.max(camera.params.customFocus === true ? n("focusDistance", 100) : n("targetDistance", 100), 1e-4),
    }),
  };
}

/**
 * What a GPU tracer draws against the objects' render flags: MuTracer and three-gpu-pathtracer leave out what isn't
 * Renderable, but have no camera or reflection visibility per object, so an object hidden from the camera or from
 * reflections renders as an ordinary one (a studio light's black flag shows as a black panel). three-gpu-pathtracer
 * follows Cast Shadows (since 0.0.31); MuTracer doesn't. boa-ray follows them all.
 */
function flagsUnfollowed(renderer: "MuTracer" | "three-gpu-pathtracer"): string[] {
  const shadows = renderer === "MuTracer";
  const names: string[] = [];
  for (const node of Object.values(model.doc.nodes)) {
    const f = renderFlagsOf(node);
    if (f.renderable && (!f.visibleToCamera || !f.visibleToReflections || (shadows && !f.castShadows))) names.push(node.name);
  }
  if (!names.length) return [];
  const list = names.slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "");
  return [`${renderer} doesn't follow Visible to Camera or Visible to Reflections${shadows ? " or Cast Shadows" : ""} yet: ${list} render as ordinary objects. boa-ray follows them.`];
}

/**
 * A debug view of the last render's image from the GPU tracer that made it (three-gpu-pathtracer): the samples each
 * pixel took, or the albedo or normal the denoiser is given. A PNG data URL, or why there is none.
 */
export async function debugView(view: "samples" | "albedo" | "normal"): Promise<{ url: string } | { problem: string }> {
  if (!tracer) return { problem: "No GPU tracer's render is in the window: render with three-gpu-pathtracer first." };
  if (!tracer.debug) return { problem: `${usedRenderer.value} has no debug views: three-gpu-pathtracer does.` };
  const url = await tracer.debug(view);
  return url ? { url } : { problem: view === "samples" ? "The tracer isn't ready yet." : "The albedo and normal are the denoiser's: turn the denoiser on and render again." };
}

/** boa-ray's note on the scene's Fog Volumes, which it doesn't render yet (V-Ray's Environment Fog, not in boa-ray). */
function fogsUnfollowed(): string {
  const names = Object.values(model.doc.nodes)
    .filter((n) => {
      const o = n.object ? model.doc.objects[n.object] : undefined;
      return o?.base.kind === "helper" && o.base.type === "fogVolume";
    })
    .map((n) => n.name);
  return names.length ? `boa-ray doesn't render Fog Volumes yet (${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}): three-gpu-pathtracer does.` : "";
}

/** The tracers' camera told its lens: depth of field in `userData.lens` (f-number, focus in scene units, metres a unit), and the film. */
function lensOnto(camera: THREE.PerspectiveCamera, lens = renderLens()) {
  // three's filmGauge is the film's longer side (getFilmHeight divides it by an aspect of at least 1), and the tracers'
  // focal length and aperture come from it: on a portrait frame the width is the shorter side, so the gauge is larger.
  camera.filmGauge = (lens?.filmWidth ?? 36) / Math.min(camera.aspect, 1);
  camera.userData.lens = lens?.fNumber ? { fNumber: lens.fNumber, focusDistance: lens.focusDistance, metersPerUnit: metresPerUnit(model.doc) } : null;
  if (lens?.focusDistance) camera.focus = lens.focusDistance;
}

/**
 * ActiveShade's: a view's own camera told the lens of the camera it looks through (none for a plain view), as a
 * production render's is. Returns what changes with it, for the caller to restart the image on.
 */
export function lensOntoView(camera: THREE.PerspectiveCamera, viewIndex: number): string {
  lensOnto(camera, renderLens(cameraNode(cameraOfView(viewIndex))));
  return `${JSON.stringify(camera.userData.lens)}/${camera.filmGauge}`;
}

/** The camera as boa-ray's setCamera takes it: X, Y, Z axes then position in Max's axes, and the horizontal field of view. */
function cameraPlacement(camera: THREE.PerspectiveCamera, { width, height } = renderSize.value, lens = renderLens()) {
  camera.updateMatrixWorld(true);
  const e = THREE_TO_MAX.clone().multiply(camera.matrixWorld).elements;
  // A camera's lens sets the horizontal field of view; a plain perspective view gives its own (Max's FOV is horizontal, kept for renders).
  const fov = lens
    ? 2 * Math.atan(lens.filmWidth / (2 * lens.focalLength))
    : 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect);
  return {
    transform: [
      e[0]!,
      e[1]!,
      e[2]!,
      e[4]!,
      e[5]!,
      e[6]!,
      e[8]!,
      e[9]!,
      e[10]!,
      e[12]!,
      e[13]!,
      e[14]!,
    ],
    fov,
    // boa-ray's setCamera moves the frame (fractions of its width and height, + right and up); Max's
    // lens shift moves the image, both in widths: the other way, the vertical scaled to heights.
    shift: (lens ? [-lens.shiftX, (-lens.shiftY * width) / height] : [0, 0]) as [number, number],
  };
}

async function scene(camera = renderCamera(), size = renderSize.value, lens = renderLens(), withoutMaterialX = boaRayOnGpu.value) {
  if (!camera) throw new Error("There is no perspective view to render.");
  return writeVrscene(content, {
    withoutMaterialX,
    ...size,
    metresPerUnit: metresPerUnit(model.doc),
    camera,
    lights: sceneView.lights().filter((l) => renders(l.id)),
    lens,
    renders: (o) => renders(nodeIdOf(o) ?? undefined),
    properties: (o) => {
      const node = model.doc.nodes[nodeIdOf(o) ?? ""];
      return node ? { render: renderFlagsOf(node), vray: vrayPropertiesOf(node) } : null;
    },
  });
}

/** The production render as boa-ray's input: the vrscene and the files it names (images, skies, MaterialX documents). */
export const vrsceneForRender = () => scene(undefined, undefined, undefined, false);

/** One view as boa-ray's input, for ActiveShade in a viewport (activeShade.ts). */
export function boaRaySource(index: number): BoaRaySource {
  const view = viewports.value!.views[index]!;
  const lens = () => renderLens(cameraNode(cameraOfView(index)));
  const sent = new Set<string>();
  return {
    async write(size) {
      const written = await scene(view.camera as THREE.PerspectiveCamera, size, lens());
      const files = written.files.filter((f) => !sent.has(f.name));
      for (const f of files) sent.add(f.name);
      const plain = plainNote(written.plain);
      return { text: written.text, files, allFiles: written.files, notes: plain ? [plain] : [] };
    },
    gpu: () => (boaRayOnGpu.value ? true : "auto"),
    place: (size) => cameraPlacement(view.camera as THREE.PerspectiveCamera, size, lens()),
  };
}

/** Production with a tracer on its own canvas, at the output size: its image goes to the window as boa-ray's frames do. */
/**
 * A sequence's tracer, kept from frame to frame: one engine follows the scene through the frames, as an ActiveShade
 * does, rather than one made and thrown away for each (each held on to GPU-side memory, and a long range ran out).
 */
let held: { key: string; made: Tracer; mirror: TraceScene; camera: THREE.PerspectiveCamera } | null = null;
let keepTracer = false;
function dropHeld() {
  if (held && tracer === held.made) tracer = null;
  held?.made.dispose();
  held = null;
}

async function startTracer(mine: number, id: TracerId) {
  const view = renderCamera();
  const kind = tracerKind(id);
  if (!view || !kind) throw new Error("There is no perspective view to render.");
  const { width, height } = outputSize.value;
  /** The output's camera: through a camera, its lens gives the field of view across the output, as in Max (the view's own is for the view's shape). */
  const place = (camera: THREE.PerspectiveCamera) => {
    camera.position.copy(view.position);
    camera.quaternion.copy(view.quaternion);
    camera.near = view.near;
    camera.far = view.far;
    const aspect = width / height;
    camera.aspect = aspect;
    // Max's field of view is horizontal, and kept across an output of another shape: a camera's lens, or the view's own
    // (three's `fov` is vertical, for the view's shape), as boa-ray frames it.
    const lens = renderLens();
    const across = lens ? 2 * Math.atan(lens.filmWidth / (2 * lens.focalLength)) : 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) * view.aspect);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(across / 2) / aspect));
    // A camera's lens shift, in widths as Max's, as the views draw it (View.update).
    if (lens && (lens.shiftX || lens.shiftY)) camera.setViewOffset(aspect, 1, -lens.shiftX * aspect, lens.shiftY * aspect, aspect, 1);
    else camera.clearViewOffset();
    lensOnto(camera, lens);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  };
  await domesRead();
  if (mine !== session) return;
  const key = [id, width, height, productionPasses.value, denoiseQuality.value, renderSettings.value.maxDepth].join("/");
  let made: Tracer;
  let reused = false;
  if (keepTracer && held?.key === key) {
    ({ made } = held);
    place(held.camera);
    held.mirror.sync();
    // "scene" every frame, even for a camera move: measured 2026-12-10 on MuTracer (six frames at 640 × 360, 64 passes),
    // telling it only "camera" made each frame slower (0.7 s against 0.46 s), its own loop noticing the move later. With
    // whether geometry changed, so three-gpu-pathtracer rebuilds its BVH only then (a camera move or moved objects needn't).
    made.changed("scene", { geometry: held.mirror.geometryChanged });
    made.changed("camera");
    // Started again from nothing now, not when its loop next notices: a hidden tab doesn't tick, and the last frame's
    // finished image would be taken for this one.
    made.restart?.();
    reused = true;
  } else {
    if (held) dropHeld();
    const camera = view.clone();
    place(camera);
    const mirror = new TraceScene(camera);
    mirror.sync();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const make = await kind.load();
    if (mine !== session) return;
    made = make(canvas, { scene: mirror.scene, camera }, { width, height, maxSamples: productionPasses.value, denoise: denoiseQuality.value !== "off", bounces: renderSettings.value.maxDepth });
    if (keepTracer) held = { key, made, mirror, camera };
  }
  tracer = made;
  status.value = "rendering";
  startedAt.value = performance.now();
  let shown = 0;
  // Object Properties' flags the GPU tracers can't follow yet: said in the window, as boa-ray's warnings are.
  const unfollowed = flagsUnfollowed(id === "mutracer" ? "MuTracer" : "three-gpu-pathtracer");
  // A kept tracer still reports the last frame as finished until it has seen the change: that image isn't this one's.
  let restarted = !reused;
  const since = performance.now();
  // One capture at a time: a read slower than the timer let an earlier, raw image land after the finished one.
  let capturing = false;
  tracerTimer = window.setInterval(() => {
    void (async () => {
      if (capturing) return;
      const p = made.progress();
      tracerStats.value = p.settled === undefined && p.renderMs === undefined ? null : { settled: p.settled, renderMs: p.renderMs };
      if (!restarted) {
        if (p.fresh === true || p.phase !== "finished" || p.samples < productionPasses.value) restarted = true;
        // A tracer that can't be restarted, where nothing changed between the frames: the image stands.
        else if (made.restart || performance.now() - since < 1500) return;
      }
      if (p.phase === "error") {
        status.value = "error";
        problem.value = p.problem;
        window.clearInterval(tracerTimer);
        return;
      }
      // Until then the image isn't the scene's (empty, or its materials' constants); it starts again when it is.
      const pending = p.pending ? [`MuTracer is ${p.pending}: the image starts again when it's done.`] : [];
      warnings.value = [...pending, ...unfollowed, ...p.notes].join("\n");
      const finished = p.phase === "finished";
      if (p.samples === shown && !finished) return;
      shown = p.samples;
      capturing = true;
      const image = await made.capture().finally(() => (capturing = false));
      if (!image || mine !== session || status.value === "done") return;
      const pixels = image.width * image.height;
      const color = new Float32Array(3 * pixels);
      const alpha = new Float32Array(pixels);
      for (let k = 0; k < pixels; k++) {
        color[3 * k] = image.data[4 * k]!;
        color[3 * k + 1] = image.data[4 * k + 1]!;
        color[3 * k + 2] = image.data[4 * k + 2]!;
        alpha[k] = image.data[4 * k + 3]!;
      }
      frame.value = { width: image.width, height: image.height, passes: p.samples, coarse: false, final: finished, color, alpha, albedo: new Float32Array(0), normal: new Float32Array(0) };
      if (finished) {
        window.clearInterval(tracerTimer);
        status.value = "done";
        finishedAt.value = performance.now();
      }
    })();
  }, 400);
}

/** Starts a render; one already running is replaced. */
export async function startRender(next: RenderMode): Promise<void> {
  halt();
  tracerStats.value = null;
  const mine = ++session;
  mode.value = next;
  windowOpen.value = true;
  status.value = "preparing";
  problem.value = "";
  // In a sequence the last frame stays up until the next one's first image: the window doesn't blink empty between them.
  if (!keepTracer) frame.value = null;
  resetDenoise();
  try {
    usedRenderer.value = next === "production" ? productionRenderer.value : "boa-ray";
    if (next === "production" && productionRenderer.value !== "boa-ray") return await startTracer(mine, productionRenderer.value);
    const [{ BoaRayRenderer }, written] = await Promise.all([import("@boxofapps/ray-wasm"), scene()]);
    if (mine !== session) return;
    const key = [outputSize.value.width, outputSize.value.height, productionPasses.value, denoiseQuality.value, renderSettings.value.maxDepth].join("/");
    const listen = (made: BoaRayRenderer) =>
      made.onFrame((f) => {
        if (mine !== session) return;
        frame.value = f;
        onDenoiseFrame(f);
        if (f.final) {
          status.value = "done";
          finishedAt.value = performance.now();
        }
      });
    if (next === "production" && keepTracer && heldBoaRay?.key === key) {
      const held = heldBoaRay;
      held.listening();
      const fresh = written.files.filter((f) => !held.sent.has(f.name));
      restarted();
      // Refused (on the GPU, a frame using what its kernel lacks): the held renderer goes and this frame is made anew,
      // which chooses the workers, as a renderer a frame did. Listened to only once it has this frame, so the old scene
      // it goes back to isn't shown as this one.
      const took = await held.made.update(written.text, fresh).then(() => true, () => false);
      if (mine !== session) return;
      if (took) {
        for (const f of fresh) held.sent.add(f.name);
        held.listening = listen(held.made);
        renderer = held.made;
        warnings.value = [held.made.scene.warnings, held.reason, plainNote(written.plain), fogsUnfollowed()].filter(Boolean).join("\n");
        return;
      }
      held.listening = () => {};
    }
    if (heldBoaRay) dropHeldBoaRay();
    const options =
      next === "production"
        ? { passes: productionPasses.value, coarse: 1, guides: denoiseQuality.value !== "off", maxDepth: renderSettings.value.maxDepth }
        : { passes: Infinity, coarse: 4, guides: denoiseQuality.value !== "off", maxDepth: renderSettings.value.maxDepth };
    // boa-ray GPU: the GPU or, refused for what the graphs' leaving out doesn't cover, the CPU, saying why.
    let refused = "";
    const made = boaRayOnGpu.value
      ? await BoaRayRenderer.create(written.text, written.files, { ...options, gpu: true }).catch((error: unknown) => {
          refused = error instanceof Error ? error.message : String(error);
          return BoaRayRenderer.create(written.text, written.files, { ...options, gpu: false });
        })
      : await BoaRayRenderer.create(written.text, written.files, options);
    if (mine !== session) return made.dispose();
    renderer = made;
    sent = new Set(written.files.map((f) => f.name));
    // Since boa-ray's GPU kernel (2026-12-10) it takes the page's GPU when the scene allows, its workers otherwise, and says why.
    const chose = made as unknown as { backend?: string; gpuReason?: string };
    boaRayBackend.value = chose.backend ? { backend: chose.backend, reason: chose.gpuReason ?? "" } : null;
    warnings.value = [made.scene.warnings, refused ? `boa-ray GPU refused the scene, so it renders on the CPU: ${refused}` : chose.backend === "cpu" && chose.gpuReason ? `boa-ray on the CPU: ${chose.gpuReason}` : "", plainNote(written.plain), fogsUnfollowed()].filter(Boolean).join("\n");
    status.value = "rendering";
    startedAt.value = performance.now();
    const listening = listen(made);
    if (next === "production" && keepTracer) heldBoaRay = { key, made, sent: new Set(sent), listening, reason: chose.backend === "cpu" && chose.gpuReason ? `boa-ray on the CPU: ${chose.gpuReason}` : "" };
    if (next === "activeShade") follow(made, mine);
  } catch (error) {
    if (mine !== session) return;
    status.value = "error";
    problem.value = error instanceof Error ? error.message : String(error);
  }
}

/** ActiveShade: the camera and the document, followed while the render runs. */
function follow(r: BoaRayRenderer, mine: number) {
  const camera = renderCamera();
  let last = camera ? JSON.stringify(cameraPlacement(camera)) : "";
  // The views move without telling the document; their camera is compared a few times a second.
  const timer = window.setInterval(() => {
    const c = renderCamera();
    if (!c) return;
    const placement = cameraPlacement(c);
    const key = JSON.stringify(placement);
    if (key === last) return;
    last = key;
    restarted();
    void r.setCamera(placement.transform, placement.fov, placement.shift);
  }, 100);
  // Fit resolution to window: a resize (settled for 150 ms) renders at the new size, the camera's
  // field of view kept to the view's.
  let resized = 0;
  const stopSize = watch(renderSize, () => {
    window.clearTimeout(resized);
    resized = window.setTimeout(() => {
      if (mine !== session) return;
      const { width, height } = renderSize.value;
      restarted();
      void r.setResolution(width, height);
      const c = renderCamera();
      if (!c) return;
      const placement = cameraPlacement(c);
      last = JSON.stringify(placement);
      void r.setCamera(placement.transform, placement.fov, placement.shift);
    }, 150);
  });
  let pending = 0;
  const stopWatch = model.onChange((changes) => {
    // Notes are never rendered: no reason to send the scene again.
    if (changes.every((c) => c.path.startsWith("note:"))) return;
    // Moving the camera a view looks through is a camera move (the timer above sends it), not an
    // edit: the scene isn't written again for it.
    const camera = renderCameraNode();
    // Unless its depth of field focuses at the target: then the target distance is the focus, which only the scene carries.
    const focusFollows = camera?.params.dof === true && camera.params.customFocus !== true;
    if (camera && changes.every((c) => c.path.startsWith(`node:${camera.node.id}/transform`) || (!focusFollows && c.path === `object:${camera.node.object}/base/params/targetDistance`))) return;
    window.clearTimeout(pending);
    pending = window.setTimeout(async () => {
      if (mine !== session) return;
      const written = await scene().catch(() => null);
      if (!written || mine !== session) return;
      const fresh = written.files.filter((f) => !sent.has(f.name));
      for (const f of fresh) sent.add(f.name);
      restarted();
      await r
        .update(written.text, fresh)
        .catch((error: unknown) => (problem.value = String(error)));
      warnings.value = [r.scene.warnings, plainNote(written.plain), fogsUnfollowed()].filter(Boolean).join("\n");
    }, 250);
  });
  stopFollowing = () => {
    window.clearInterval(timer);
    window.clearTimeout(pending);
    window.clearTimeout(resized);
    stopWatch();
    stopSize();
  };
}

function restarted() {
  resetDenoise();
  status.value = "rendering";
  startedAt.value = performance.now();
}

/** What boa-ray GPU drew plain (`boaRayOnGpu`): the materials whose MaterialX graphs it left out. */
function plainNote(plain: string[] | undefined): string {
  if (!plain?.length) return "";
  const names = plain.slice(0, 6).join(", ") + (plain.length > 6 ? ` and ${plain.length - 6} more` : "");
  return `boa-ray GPU drew ${plain.length} material${plain.length > 1 ? "s" : ""} plain, without their MaterialX graphs: ${names}.`;
}

/** The renderer of the image in the window, for its title. */
export const usedRenderer = ref<TracerId>("boa-ray");
/** boa-ray's backend for the image in the window: "gpu" (WebGPU) or "cpu" (its workers), and why not the GPU. */
export const boaRayBackend = ref<{ backend: string; reason: string } | null>(null);
let tracer: Tracer | null = null;
let tracerTimer = 0;

function halt() {
  session++;
  stopFollowing?.();
  stopFollowing = null;
  // A sequence's kept boa-ray renderer goes when the sequence ends (renderSequence), as its kept tracer does.
  if (renderer !== heldBoaRay?.made) renderer?.dispose();
  renderer = null;
  window.clearInterval(tracerTimer);
  // A sequence's kept tracer goes when the sequence ends (renderSequence).
  if (tracer !== held?.made) tracer?.dispose();
  tracer = null;
  if (status.value === "rendering" || status.value === "preparing") {
    status.value = frame.value ? "done" : "idle";
    finishedAt.value = performance.now();
  }
  mode.value = null;
}

/** Stops rendering, a sequence with it; the last image stays in the window. */
export function stopRender(): void {
  sequenceRun++;
  sequence.value = null;
  // A render started now is its own, not the stopped sequence's: it doesn't take the kept tracer, which the sequence's
  // end disposes.
  keepTracer = false;
  halt();
}

/** The frames Time Output names. */
export function framesToRender(): number[] {
  const s = renderSettings.value;
  if (s.time === "single") return [];
  const [from, to] = s.time === "segment" ? [timeRange.value.start, timeRange.value.end] : [Math.min(s.rangeStart, s.rangeEnd), Math.max(s.rangeStart, s.rangeEnd)];
  const out: number[] = [];
  for (let t = from; t <= to; t += Math.max(1, s.every)) out.push(t);
  return out;
}

/** A sequence under way: which frame, of how many. */
export const sequence = ref<{ at: number; total: number; frame: number } | null>(null);
let sequenceRun = 0;

/** What the window's image is as a PNG, graded as it is shown but for its Preview Exposure. */
export async function frameToPng(): Promise<Uint8Array | null> {
  const f = frame.value;
  if (!f) return null;
  // Waits for the denoiser to catch up with the last pass.
  for (let k = 0; k < 600 && denoiseQuality.value !== "off" && usedRenderer.value === "boa-ray" && denoiseInfo.busy; k++) await new Promise((r) => setTimeout(r, 50));
  const d = denoised.value;
  const useDenoised = usedRenderer.value === "boa-ray" && denoiseQuality.value !== "off" && showDenoised.value && d && d.width === f.width && d.height === f.height;
  const canvas = new OffscreenCanvas(f.width, f.height);
  canvas.getContext("2d")!.putImageData(gradeImage(f.width, f.height, useDenoised ? d.color : f.color, f.alpha, { ...grade.value, display: { ...grade.value.display, exposure: 0 } }), 0, 0);
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}

type OutputFolder = FileSystemDirectoryHandle & { requestPermission(o: { mode: "readwrite" }): Promise<PermissionState> };
const folderPicker = (globalThis as { showDirectoryPicker?: (o: { id: string; mode: "readwrite" }) => Promise<OutputFolder> }).showDirectoryPicker;
/** Whether this browser can write frames into a folder (the File System Access API: Chromium). */
export const canSaveToFolder = !!folderPicker;
/** Render Output's folder, as Max's Save File: each frame written into it as it finishes. For this visit; null for a zip. */
export const outputFolder = shallowRef<OutputFolder | null>(null);

/** Asks for Render Output's folder (needs a click). Closing the picker keeps the one there was. */
export async function chooseOutputFolder(): Promise<void> {
  if (!folderPicker) return;
  try {
    outputFolder.value = await folderPicker({ id: "render-output", mode: "readwrite" });
  } catch {
    // Closed: nothing changes.
  }
}

/** Why a sequence's frames went to a zip rather than its folder: said again after each frame starts (a start clears the window's problem). */
let folderNote = "";

/** A frame into Render Output's folder; false when it couldn't be written (the frame goes to the zip instead). */
async function writeFrame(name: string, png: Uint8Array): Promise<boolean> {
  const folder = outputFolder.value;
  if (!folder) return false;
  try {
    const file = await folder.getFileHandle(name, { create: true });
    const out = await file.createWritable();
    await out.write(png as BlobPart);
    await out.close();
    return true;
  } catch (error) {
    folderNote = `Couldn't write ${name} into ${folder.name}: ${error instanceof Error ? error.message : String(error)}. The rest go into a zip.`;
    outputFolder.value = null;
    return false;
  }
}

/**
 * Renders Time Output's frames one by one. With Render Output's folder each is written there as it finishes, so a long
 * sequence holds no frames in memory and keeps what it made if the tab goes; without one they're saved as a zip of PNGs
 * at the end, as far as it got if stopped.
 */
export async function renderSequence(): Promise<void> {
  const frames = framesToRender();
  if (!frames.length) return;
  const mine = ++sequenceRun;
  const files: Record<string, Uint8Array> = {};
  // Asked again here when the browser forgot (a folder chosen earlier this visit, the permission since withdrawn).
  const folder = outputFolder.value;
  folderNote = "";
  if (folder?.requestPermission && (await folder.requestPermission({ mode: "readwrite" }).catch(() => "denied")) !== "granted") {
    outputFolder.value = null;
    folderNote = `The browser didn't allow writing into ${folder.name}: the frames go into a zip.`;
  }
  const digits = Math.max(4, String(frames.at(-1)!).length);
  const was = currentTime.value;
  keepTracer = true;
  try {
    for (let k = 0; k < frames.length; k++) {
      sequence.value = { at: k + 1, total: frames.length, frame: frames[k]! };
      showFrame(frames[k]!);
      await startRender("production");
      if (folderNote && !problem.value) problem.value = folderNote;
      while (mine === sequenceRun && status.value !== "done" && status.value !== "error") await new Promise((r) => setTimeout(r, 50));
      if (mine !== sequenceRun || status.value === "error") break;
      const png = await frameToPng();
      const name = `render_${String(frames[k]!).padStart(digits, "0")}.png`;
      if (png && !(await writeFrame(name, png))) files[name] = png;
    }
  } finally {
    keepTracer = false;
    dropHeld();
    dropHeldBoaRay();
  }
  if (mine === sequenceRun) sequence.value = null;
  // The time slider goes back where it was.
  showFrame(was);
  if (!Object.keys(files).length) return;
  const zip = zipSync(files as never, { level: 0 });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([zip as BlobPart], { type: "application/zip" }));
  a.download = "render-frames.zip";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Render Setup's Render button, and Render itself: what Time Output says. */
export function startFromSetup(): void {
  if (renderSettings.value.time === "single") void startRender("production");
  else void renderSequence();
}

/** What Render will make, for Render Setup's footer. */
export const renderOutput = computed(() => {
  const n = framesToRender().length;
  const { width, height } = renderSettings.value;
  return `${n ? `${n} ${n === 1 ? "frame" : "frames"} at ` : ""}${width} × ${height}`;
});

/** Registers the render actions; studio.ts calls it once it has loaded (the two import each other). */
export function registerRenderActions(): void {
  actions.register("render.production", startFromSetup);
  actions.register("render.window", () => (windowOpen.value = !windowOpen.value));
  actions.register("render.setup", () => (setupOpen.value = !setupOpen.value));
}

// Frames carry the denoiser's guides (albedo, normal) only while it is on: they cost boa-ray a third
// of each frame's building.
watch(denoiseQuality, (quality) => {
  if (renderer) renderer.guides = quality !== "off";
});
