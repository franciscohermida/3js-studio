// ActiveShade in a viewport, as Max docks it: a path tracer takes over one perspective view and keeps
// following the work. Only one runs at a time, here or in the Rendered Frame Window, as in Max. Ours
// differs in one way: the view's selection and gizmo stay on top, so you keep working inside the
// render. The tracer draws into its own canvas under the views' canvas, which leaves that view clear.
import { type Tracer, type TracerId, tracerIdOf, tracerKind, type TraceProgress } from "@3js-studio/renderers";
import { changesOnlyNotes } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import * as THREE from "three";
import { computed, ref, shallowRef, watch } from "vue";

import { currentTime } from "../animation.ts";
import { openBeside } from "../program/window.ts";
import { actions, codeMapChecks, docVersion, model, viewports } from "../studio.ts";
import { codeMapsMove } from "./codeMapsInRay.ts";
import { boaRaySource, directionalUnfollowed, lensOntoView, mode, startRender, stopRender } from "./render.ts";
import { choiceOf, RENDERER_CHOICES } from "./renderers.ts";
import { activeShadeTextures } from "./textureSize.ts";
import { TraceScene } from "./traceScene.ts";
import { shadeBegins, shadeEnds } from "./warm.ts";
import { onVolumeFrame } from "../volumes/fileVolume.ts";

/** Which tracer ActiveShade uses (Max's Assign Renderer slot). */
export const activeShadeTracer = useLocalStorage<TracerId>("3js-studio:active-shade-tracer", "mutracer");
activeShadeTracer.value = tracerIdOf(activeShadeTracer.value);
/** Open Image Denoise over ActiveShade. */
export const activeShadeDenoise = useLocalStorage("3js-studio:active-shade-denoise", false);
/** The view being traced, or null. */
export const tracedView = ref<number | null>(null);
export const traceProgress = shallowRef<TraceProgress | null>(null);
/** Whether the traced image is up: until its first, the view stays shaded rather than black while the tracer prepares. */
export const traceShowing = ref(false);
/** Filled in by the viewports' component: where a tracer's canvas goes. */
export const traceHost = shallowRef<HTMLElement | null>(null);

// Its name as the lists give it (boa-ray GPU is boa-ray on the GPU: renderers.ts).
const label = computed(() => RENDERER_CHOICES.find((c) => c.value === choiceOf(activeShadeTracer.value))?.label ?? tracerKind(activeShadeTracer.value)?.label ?? "");
export const traceLabel = label;

let tracer: Tracer | null = null;
/** The scene's view exposure, in stops: a traced view shows its light as the views do (viewTransform.ts in the renderers). */
const viewExposure = () => (typeof model.doc.viewExposure === "number" ? model.doc.viewExposure : 0);
let run = 0;
let timer = 0;
let frame = 0;

/** The canvas's size in device pixels, at most twice the view's. */
const pixels = (rect: { width: number; height: number }) => {
  const ratio = Math.min(devicePixelRatio, 2);
  return { width: Math.max(1, Math.round(rect.width * ratio)), height: Math.max(1, Math.round(rect.height * ratio)) };
};

function rectOf(index: number) {
  return viewports.value?.layout().find((l) => l.index === index)?.rect;
}

export async function startTraced(index: number, id: TracerId = activeShadeTracer.value): Promise<void> {
  stopTraced();
  // One ActiveShade at a time: the Rendered Frame Window's stops.
  if (mode.value === "activeShade") stopRender();
  const v = viewports.value;
  const host = traceHost.value;
  const view = v?.views[index];
  const kind = tracerKind(id);
  const rect = rectOf(index);
  if (!v || !host || !view || !kind || !rect || !(view.camera instanceof THREE.PerspectiveCamera)) return;
  const mine = ++run;
  activeShadeTracer.value = id;
  tracedView.value = index;
  if (id === "boa-ray") shadeBegins();
  traceShowing.value = false;
  traceProgress.value = { phase: "preparing", samples: 0, firstImageMs: null, backend: "", problem: "", notes: [] };
  const fail = (error: unknown) => (traceProgress.value = { phase: "error", samples: 0, firstImageMs: null, backend: "", problem: error instanceof Error ? error.message : String(error), notes: [] });
  try {
    const camera = view.camera;
    view.update(rect.width / Math.max(rect.height, 1));
    // Depth of field from the camera the view looks through, for the GPU tracers (boa-ray's comes in its scene).
    let lensKey = id === "boa-ray" ? "" : lensOntoView(camera as THREE.PerspectiveCamera, index);
    const mirror = new TraceScene(camera, id === "mutracer");
    mirror.sync();
    const canvas = document.createElement("canvas");
    canvas.className = "block size-full";
    host.replaceChildren(canvas);
    const size = pixels(rect);
    lastSize = size;
    canvas.width = size.width;
    canvas.height = size.height;
    const made =
      id === "boa-ray"
        ? (await import("@3js-studio/renderers/boa-ray")).makeBoaRayTracer(canvas, boaRaySource(index), { ...size, denoise: activeShadeDenoise.value, view: { exposure: viewExposure() } })
        : (await kind.load())(canvas, { scene: mirror.scene, camera }, { ...size, denoise: activeShadeDenoise.value, scale: 0.5, editing: true, view: { exposure: viewExposure() } });
    if (mine !== run) return made.dispose();
    tracer = made;

    // Moved objects and edits, a few times a second: drags write the document only at their end.
    let edited = false;
    let readyAt: number | null = null;
    let exposure = viewExposure();
    const stopDoc = model.onChange((changes) => {
      // Notes are drawn over the views, never traced: drawing one doesn't start the image again.
      if (!changes.length || changesOnlyNotes(model.doc, changes)) return;
      // The view's exposure: the image shown again at it, not traced again (the tracers read the lights' own strengths).
      if (viewExposure() !== exposure) made.setViewExposure?.((exposure = viewExposure()));
      else edited = true;
    });
    // A sequence's volume shows another frame's file: sent again (the time alone changes no document).
    const stopFrames = onVolumeFrame(() => (edited = true));
    // So do boa-ray's code maps that move, and one whose function the views' compiler has let through since the edit that wrote it.
    const stopMaps = id === "boa-ray" ? watch([currentTime, codeMapChecks], ([, checks], [, before]) => (edited ||= checks !== before || codeMapsMove())) : () => {};
    const stopTextures = id === "boa-ray" ? watch(activeShadeTextures, () => (edited = true)) : () => {};
    timer = window.setInterval(() => {
      const changed = mirror.sync();
      // Whether geometry changed, so three-gpu-pathtracer rebuilds its BVH only then (an edit in place is seen by version).
      if (changed || edited) made.changed("scene", { geometry: mirror.geometryChanged });
      if (id !== "boa-ray") {
        const key = lensOntoView(camera as THREE.PerspectiveCamera, index);
        if (key !== lensKey) {
          lensKey = key;
          made.changed("camera");
        }
      }
      edited = false;
      const progress = made.progress();
      traceProgress.value = id === "boa-ray" ? progress : { ...progress, notes: [...directionalUnfollowed(tracerKind(id)?.label ?? id), ...progress.notes] };
      // Shown a moment after its first samples: the tracer's canvas paints its first image a little after it counts
      // them (later with the denoiser), and until then the view would show black.
      if (!traceShowing.value && progress.phase === "error") readyAt = 0;
      else if (!traceShowing.value && readyAt === null && progress.samples > 0) readyAt = performance.now() + 800;
      if (!traceShowing.value && readyAt !== null && performance.now() >= readyAt) {
        traceShowing.value = true;
        v.setTraced(index);
      }
    }, 100);
    // The view's camera, each frame: a view that moves restarts the image at once.
    const last = new THREE.Matrix4();
    let lastFov = camera.fov;
    let lastAspect = camera.aspect;
    camera.updateMatrixWorld();
    last.copy(camera.matrixWorld);
    const watchCamera = () => {
      frame = requestAnimationFrame(watchCamera);
      camera.updateMatrixWorld();
      if (!last.equals(camera.matrixWorld) || lastFov !== camera.fov || lastAspect !== camera.aspect) {
        last.copy(camera.matrixWorld);
        lastFov = camera.fov;
        lastAspect = camera.aspect;
        made.changed("camera");
      }
    };
    frame = requestAnimationFrame(watchCamera);
    stopping = () => {
      stopDoc();
      stopFrames();
      stopMaps();
      stopTextures();
    };
  } catch (error) {
    if (mine === run) fail(error);
  }
}

let stopping: (() => void) | null = null;

export function stopTraced(): void {
  run++;
  window.clearInterval(timer);
  cancelAnimationFrame(frame);
  stopping?.();
  stopping = null;
  tracer?.dispose();
  tracer = null;
  traceHost.value?.replaceChildren();
  traceProgress.value = null;
  traceShowing.value = false;
  if (tracedView.value !== null) viewports.value?.setTraced(null);
  tracedView.value = null;
  shadeEnds();
}

/** The view was resized or moved. Stops when it is no longer shown as a perspective view. */
export function followTracedView(): void {
  const index = tracedView.value;
  if (index === null) return;
  const rect = rectOf(index);
  const view = viewports.value?.views[index];
  if (!rect || !view || !(view.camera instanceof THREE.PerspectiveCamera)) return stopTraced();
  const size = pixels(rect);
  const canvas = traceHost.value?.firstElementChild as HTMLCanvasElement | null;
  if (tracer && canvas && (lastSize.width !== size.width || lastSize.height !== size.height)) {
    lastSize = size;
    tracer.resize(size.width, size.height);
  }
}
let lastSize = { width: 0, height: 0 };

watch(activeShadeDenoise, (on) => tracer?.setDenoise(on));

/** ActiveShade in the view (the view menu's items run startTraced directly). */
export function registerActiveShadeActions(): void {
  // The Rendered Frame Window's ActiveShade takes over from this one.
  watch(mode, (m) => {
    if (m === "activeShade") stopTraced();
  });
  // Another scene (File > New, Open, a room's scene) ends the trace: the tracer goes, its workers ended at once.
  model.onChange((_changes, cause) => {
    if (cause === "load" && tracedView.value !== null) stopTraced();
  });
  // The ActiveShade slot: boa-ray in the Rendered Frame Window, the others in the perspective view.
  actions.register("render.activeShade", () => {
    if (activeShadeTracer.value !== "boa-ray") return actions.run("render.activeShadeInView");
    if (mode.value === "activeShade") stopRender();
    else void startRender("activeShade");
  });
  actions.register("render.compare", () => void openBeside("/compare.html"));
  actions.register("render.activeShadeInView", () => {
    if (tracedView.value !== null) return stopTraced();
    const v = viewports.value;
    if (!v) return;
    const index = [v.active, ...v.views.keys()].find((k) => v.views[k]!.kind === "perspective");
    if (index !== undefined) void startTraced(index);
  });
}
