// Rendering with boa-ray, as Max renders with V-Ray: Render (Shift+Q, F9) renders the active
// perspective view into the Rendered Frame Window until it has enough passes; ActiveShade keeps
// rendering and follows the work: a view that moves sends boa-ray the camera (no rebuild), an edit
// sends the scene again (boa-ray rebuilds what changed). boa-ray loads on first use, in Web Workers.
import { beforeReload } from "../reloadOnChange.ts";
import { encodePng } from "../png.ts";
import type { BoaRayFrame, BoaRayRenderer } from "@boxofapps/ray-wasm";
import { cameraFov, directCone, metresPerUnit, type Params, RENDER_SETUP_DEFAULTS, renderFlagsOf, type RenderSetup, vrayPropertiesOf } from "@3js-studio/scene";
import { FORMER_ID, type Tracer, type TracerId, tracerIdOf, tracerKind } from "@3js-studio/renderers";
import * as THREE from "three";
import { useLocalStorage } from "@vueuse/core";
import { zipSync } from "three/addons/libs/fflate.module.js";
import { computed, ref, shallowRef, watch } from "vue";

import type { BoaRaySource } from "@3js-studio/renderers/boa-ray";

import { currentTime, showFrame, timeRange } from "../animation.ts";
import { actions, content, docVersion, model, nodeIdOf, sceneView, viewports } from "../studio.ts";
import { denoised, denoiseInfo, denoiseQuality, onFrame as onDenoiseFrame, resetDenoise, showDenoised } from "./denoise.ts";
import { display, gradeImage, look } from "./grade.ts";
import { materialsReady } from "@3js-studio/materials";
import { materialsSettled, pluginWorkDone, preparedForRender } from "../settled.ts";
import { domesRead, renders, TraceScene } from "./traceScene.ts";
import { SceneSender } from "./vrsceneEdit.ts";
import { edited, giveBack, startWarming, takeWarm } from "./warm.ts";
import { type Lens, VOLUME_FILE, type Vrscene, type VrsceneOptions, vrsceneText, writeVrscene } from "./vrscene.ts";
import { cameraNode, cameraOfView } from "../cameraViews.ts";
import { bytesOf } from "../project/resolver.ts";
import { onVolumeFrame, volumeOf, volumeProblem } from "../volumes/fileVolume.ts";
import { densityMapOf, densityOf } from "../lightView.ts";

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
/** What the renderer in the window has of the scene. */
let sender = new SceneSender();
/**
 * A sequence's boa-ray renderer, kept from frame to frame as the GPU tracers' is: each frame's scene goes to it with
 * `update`, only what changed (vrsceneEdit.ts): unchanged meshes, images and shaders stay where they are, where a new
 * renderer a frame loaded the whole scene again.
 */
let heldBoaRay: { key: string; made: BoaRayRenderer; sender: SceneSender; listening: () => void; reason: string } | null = null;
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

/** Settings the GPU tracers leave out: a light's Directional and what it affects, a Direct light's cone, and a fog's unevenness. */
export function directionalUnfollowed(label: string): string[] {
  const names = sceneView.lights().filter((l) => l.params.enabled !== false && (l.type === "planeLight" || l.type === "discLight") && Number(l.params.directional) > 0);
  const affecting = sceneView.lights().filter((l) => l.params.enabled !== false && ((l.params.affectDiffuse ?? 1) !== 1 || (l.params.affectSpecular ?? 1) !== 1 || l.params.affectReflections === false));
  const coned = sceneView.lights().filter((l) => l.params.enabled !== false && l.type === "directLight" && directCone(l.params) !== null);
  const uneven = Object.values(model.doc.nodes).filter((n) => {
    const base = n.object ? model.doc.objects[n.object]?.base : undefined;
    return base?.kind === "helper" && base.type === "fogVolume" && !!densityMapOf(base.params, model.doc.maps);
  }).length;
  const count = (n: number) => `${n} ${n === 1 ? "light" : "lights"}`;
  return [
    ...(names.length ? [`${label} doesn't narrow a light by its Directional (${count(names.length)}): boa-ray does.`] : []),
    ...(affecting.length ? [`${label} doesn't follow a light's Affect Diffuse, Specular or Reflections (${count(affecting.length)}): boa-ray does.`] : []),
    ...(coned.length ? [`${label} lights the whole scene by a Direct light with a cone (${count(coned.length)}), as with Overshoot on.`] : []),
    ...(uneven ? [`${label} shows ${uneven === 1 ? "a Fog Volume's Density Map" : `${uneven} Fog Volumes' Density Maps`} as even fog: boa-ray draws ${uneven === 1 ? "it" : "them"}.`] : []),
    ...fileVolumeNotes(label),
  ];
}

/**
 * Fog Volumes whose Density Map no renderer here draws (`densityOf`'s problem: a map it doesn't read, or one on the UVs,
 * there or wired below it): shown as even fog, said by name, for boa-ray and the export as for the GPU tracers.
 */
export function densityMapNotes(): string[] {
  return Object.values(model.doc.nodes).flatMap((n) => {
    const base = n.object ? model.doc.objects[n.object]?.base : undefined;
    const map = base?.kind === "helper" && base.type === "fogVolume" && renders(n.id) ? densityMapOf(base.params, model.doc.maps) : null;
    const read = map ? densityOf(map, model.doc.maps) : null;
    return map && read && "problem" in read ? [`${n.name}'s Density Map ${map.name} renders as even fog. ${read.problem}`] : [];
  });
}

/**
 * Volumes from OpenVDB files (Volume Grids, a simulator's cache): the page's GPU tracers show them as nothing, having no way to the file (the
 * tab's boa-ray reads it, as does an exported scene); `reads` for boa-ray, which says only what it couldn't read, and why.
 */
export function fileVolumeNotes(label: string, reads = false): string[] {
  const at = { metresPerUnit: metresPerUnit(model.doc) };
  const volumes = Object.values(model.doc.nodes).flatMap((n) => {
    const base = n.object ? model.doc.objects[n.object]?.base : undefined;
    const volume = base?.kind === "helper" ? volumeOf(base.type, base.params, { ...at, name: n.name }) : null;
    return volume && renders(n.id) ? [{ node: n, volume }] : [];
  });
  if (!volumes.length) return [];
  const names = volumes.map((v) => v.node.name);
  const list = names.slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "");
  const problems = volumes.flatMap(({ node, volume }) => {
    const problem = volumeProblem(volume.path, volume.grid);
    return problem ? [`${node.name}: ${problem}`] : [];
  });
  if (reads) return [...problems, ...unreadVolumes];
  return [`${label} shows a volume from a file as nothing (${list}): render it with boa-ray, in the page or from an exported scene (export_vrscene).`, ...problems];
}

/** The volume files the tab's boa-ray couldn't be given at the last scene sent, each with why. */
let unreadVolumes: string[] = [];
/** The last volume file read for the tab's boa-ray: its path, size and how long the read took (and the renderer's update, once it took it). */
export const volumeLoad = shallowRef<{ path: string; bytes: number; readMs: number; updateMs?: number } | null>(null);
/** Reads under way, so two renderers asking for one frame read it once. */
const reading = new Map<string, Promise<Uint8Array>>();

/**
 * The scene for the tab's boa-ray with its volume files (written with `volumeFiles` "page"): each file the renderer hasn't
 * had yet (`sender`; none for a new renderer) read through the resolver, once a frame, and sent under the name the scene
 * gives it. A frame's file is 80 to 90 MB for a steam, so it is read only when the frame shown names a file the renderer
 * lacks, never for a pass or an unrelated edit, and the page keeps no copy once it is sent. A file that can't be read is
 * left out of the scene with its volume, and said in the notes.
 */
export async function withVolumeFiles(written: Vrscene, sender: SceneSender | null): Promise<Vrscene> {
  const volumes = written.volumes ?? [];
  unreadVolumes = [];
  if (!volumes.length) return written;
  const files = [...written.files];
  const failed = new Set<string>();
  await Promise.all(
    volumes.map(async ({ name, path }) => {
      if (sender?.has(name)) return;
      const started = performance.now();
      let read = reading.get(name);
      if (!read) {
        read = bytesOf(path);
        reading.set(name, read);
        void read.finally(() => reading.delete(name)).catch(() => {});
      }
      try {
        const bytes = await read;
        files.push({ name, bytes });
        const readMs = Math.round(performance.now() - started);
        volumeLoad.value = { path, bytes: bytes.length, readMs };
        console.info(`[3js-studio] volume ${path}: ${(bytes.length / 1e6).toFixed(1)} MB read in ${readMs} ms for boa-ray`);
      } catch (error) {
        failed.add(name);
        unreadVolumes.push(`${path} isn't rendered in the page: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
  if (!failed.size) return { ...written, files };
  // Its cache and the grid that reads it go; the global volume too when no grid is left.
  const caches = new Set(written.plugins.filter((p) => p.type === "PhxShaderCache" && failed.has(String(p.params.cache_path).replaceAll('"', ""))).map((p) => p.name));
  let plugins = written.plugins.filter((p) => !caches.has(p.name) && !(p.type === "PhxShaderSim" && caches.has(String(p.params.cache))));
  if (!plugins.some((p) => p.type === "PhxShaderSim")) plugins = plugins.filter((p) => p.type !== "PhxShaderSimVol");
  return { ...written, plugins, files };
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

async function scenePlugins(camera = renderCamera(), size = renderSize.value, lens = renderLens(), withoutMaterialX = boaRayOnGpu.value, bakeChannel?: number, standIn?: (o: THREE.Object3D) => THREE.Material | undefined, volumeFiles?: VrsceneOptions["volumeFiles"]): Promise<Vrscene> {
  if (!camera) throw new Error("There is no perspective view to render.");
  // What plugins make for this render's camera (a bake's is no camera in particular).
  await preparedForRender({ camera: bakeChannel === undefined ? camera : null, ...size });
  // Where things stand now: the views work that out as they draw, and a scene written before they have would lag a frame.
  content.updateMatrixWorld(true);
  return writeVrscene(content, {
    nameOf: (o) => nodeIdOf(o) ?? undefined,
    withoutMaterialX,
    bakeChannel,
    volumeFiles,
    maxDepth: renderSettings.value.maxDepth,
    caustics: { reflect: renderSettings.value.reflectCaustics, refract: renderSettings.value.refractCaustics },
    standIn,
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

async function scene(...of: Parameters<typeof scenePlugins>) {
  const written = await scenePlugins(...of);
  return { ...written, text: vrsceneText(written.plugins) };
}

/** The studio's object a mesh of the scene is, by name. */
export const objectNameOf = (mesh: THREE.Object3D): string => model.doc.nodes[nodeIdOf(mesh) ?? ""]?.name ?? "";
/** The production render's plugins now, for a range of frames (vrsceneRange.ts). */
export const pluginsForRender = (bakeChannel?: number) => scenePlugins(undefined, undefined, undefined, false, bakeChannel, undefined, "sequence");

/**
 * The scene for a light bake: its UVs on `channel`, from no camera in particular, each Node with the studio's node it is.
 * MaterialX graphs are left out, which boa-ray's GPU doesn't take: `standIn` gives a mesh its graph as images, and one
 * without goes by its plain colour (`plain` names them).
 */
export async function vrsceneForBake(channel: number, standIn?: (o: THREE.Object3D) => THREE.Material | undefined) {
  const written = await scene(new THREE.PerspectiveCamera(50, 1, 0.1, 100), { width: 16, height: 16 }, null, true, channel, standIn);
  return { ...written, nodes: written.nodes.map(({ node, mesh }) => ({ node, id: nodeIdOf(mesh) ?? "" })) };
}

/** The production render as boa-ray's input: the vrscene and the files it names (images, skies, MaterialX documents), with the object each Node is; `bakeChannel` adds that map channel's UVs. */
export async function vrsceneForRender(bakeChannel?: number) {
  // Volumes from files go as their path for the frame shown, which a renderer outside the page reads from disk.
  const { nodes, ...written } = await scene(undefined, undefined, undefined, false, bakeChannel, undefined, "frame");
  return { ...written, nodes: nodes.map(({ node, mesh }) => ({ node, object: objectNameOf(mesh) })) };
}

/** One view as boa-ray's input, for ActiveShade in a viewport (activeShade.ts). */
export function boaRaySource(index: number): BoaRaySource {
  const view = viewports.value!.views[index]!;
  const lens = () => renderLens(cameraNode(cameraOfView(index)));
  const sender = new SceneSender();
  return {
    async write(size, edit) {
      // Volume files as the frame shown names them, read only when boa-ray lacks that frame's file.
      const written = await withVolumeFiles(await scenePlugins(view.camera as THREE.PerspectiveCamera, size, lens(), undefined, undefined, undefined, "page"), edit ? sender : null);
      const plain = plainNote(written.plain);
      const notes = [...(plain ? [plain] : []), ...fileVolumeNotes("boa-ray", true), ...densityMapNotes()];
      if (edit) return { text: "", files: [], allFiles: [], notes, ...sender.edit(written) };
      const whole = sender.whole(written);
      return { text: whole.text, files: whole.files, allFiles: whole.files, notes };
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
  await preparedForRender({ camera: view, width, height });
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
    const mirror = new TraceScene(camera, id === "mutracer");
    mirror.sync();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const make = await kind.load();
    if (mine !== session) return;
    // High is OIDN's large network, the one boa-ray's High runs; Fast the tracer's own.
    const denoiseWeights = denoiseQuality.value === "high" ? (await import("@boxofapps/ray-wasm/models/oidn-rt-hdr-calb-cnrm-large.tza?url")).default : undefined;
    if (mine !== session) return;
    made = make(canvas, { scene: mirror.scene, camera }, { width, height, maxSamples: productionPasses.value, denoise: denoiseQuality.value !== "off", denoiseWeights, bounces: renderSettings.value.maxDepth });
    if (keepTracer) held = { key, made, mirror, camera };
  }
  tracer = made;
  status.value = "rendering";
  startedAt.value = performance.now();
  let shown = 0;
  // Object Properties' flags the GPU tracers can't follow yet: said in the window, as boa-ray's warnings are.
  const label = id === "mutracer" ? "MuTracer" : "three-gpu-pathtracer";
  const unfollowed = [...flagsUnfollowed(label), ...directionalUnfollowed(label)];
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
      warnings.value = [unloaded, ...pending, ...unfollowed, ...p.notes].filter(Boolean).join("\n");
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

/**
 * The scene as Render writes it for boa-ray, at a size of its own, and the switches it renders with: for the renderer kept ready
 * between renders (warm.ts), so what it holds is what a render would give it.
 */
export async function boaRayInput(size: { width: number; height: number }): Promise<{ written: Vrscene; guides: boolean; maxDepth: number }> {
  return { written: await scenePlugins(undefined, size, undefined, undefined, undefined, undefined, "page"), guides: denoiseQuality.value !== "off", maxDepth: renderSettings.value.maxDepth };
}

/** The images the render under way began without, said with its notes. */
let unloaded = "";

/** Starts a render; one already running is replaced. */
export async function startRender(next: RenderMode): Promise<void> {
  halt();
  stoppedEarly.value = false;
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
    // The materials' images first: a render of one still loading shows it black, and boa-ray's scene would go without it.
    // A sequence's later frames wait only when something is on its way: its materials are the first frame's.
    // What plugins make for the frame (a water cooked for it), a sequence's every frame too.
    if (keepTracer) await pluginWorkDone();
    const now = keepTracer ? await materialsReady(0) : null;
    const { images } = now && !now.images && !now.compiling ? now : await materialsSettled(15_000);
    unloaded = images ? `${images} ${images === 1 ? "image hadn't" : "images hadn't"} loaded when the render began: those surfaces render without.` : "";
    if (mine !== session) return;
    if (next === "production" && productionRenderer.value !== "boa-ray") return await startTracer(mine, productionRenderer.value);
    // A sequence's frame moved while the renderer is made (its first can take seconds): ActiveShade sends it once it follows.
    let framesMoved = false;
    stopEarlyFrames?.();
    stopEarlyFrames = onVolumeFrame(() => (framesMoved = true));
    const [{ BoaRayRenderer }, raw] = await Promise.all([import("@boxofapps/ray-wasm"), scenePlugins(undefined, undefined, undefined, undefined, undefined, undefined, "page")]);
    if (mine !== session) return;
    const key = [outputSize.value.width, outputSize.value.height, productionPasses.value, denoiseQuality.value, renderSettings.value.maxDepth].join("/");
    // Volume files: those a kept renderer lacks, or every one for a new renderer.
    const reuse = next === "production" && keepTracer && heldBoaRay?.key === key;
    let written = await withVolumeFiles(raw, reuse ? heldBoaRay!.sender : null);
    if (mine !== session) return;
    const listen = (made: BoaRayRenderer) => {
      const offFrames = made.onFrame((f) => {
        if (mine !== session) return;
        frame.value = f;
        onDenoiseFrame(f);
        if (f.final) {
          status.value = "done";
          finishedAt.value = performance.now();
        }
      });
      // boa-ray's GPU stopping on an error (its device lost, out of memory) ends the image: the render's problem, said in the window.
      const offErrors = made.onError((message) => {
        if (mine !== session) return;
        status.value = "error";
        problem.value = `boa-ray stopped: ${message}`;
        finishedAt.value = performance.now();
      });
      return () => {
        offFrames();
        offErrors();
      };
    };
    if (next === "production" && keepTracer && heldBoaRay?.key === key) {
      const held = heldBoaRay;
      held.listening();
      const { edit, accepted } = held.sender.edit(written);
      restarted();
      // Refused (on the GPU, a frame using what its kernel lacks): the held renderer goes and this frame is made anew,
      // which chooses the workers, as a renderer a frame did. Listened to only once it has this frame, so the old scene
      // it goes back to isn't shown as this one.
      const took = await edited(held.made.update(edit)).then(() => true, () => false);
      if (mine !== session) return;
      if (took) {
        accepted();
        held.listening = listen(held.made);
        renderer = held.made;
        warnings.value = [unloaded, held.made.scene.warnings, held.reason, plainNote(written.plain), ...fileVolumeNotes("boa-ray", true), ...densityMapNotes()].filter(Boolean).join("\n");
        return;
      }
      held.listening = () => {};
      // A new renderer is made below: it wants every volume file, the kept one's too.
      written = await withVolumeFiles(raw, null);
      if (mine !== session) return;
    }
    if (heldBoaRay) dropHeldBoaRay();
    const options =
      next === "production"
        ? { passes: productionPasses.value, coarse: 1, guides: denoiseQuality.value !== "off", maxDepth: renderSettings.value.maxDepth }
        : { passes: Infinity, coarse: 4, guides: denoiseQuality.value !== "off", maxDepth: renderSettings.value.maxDepth };
    // boa-ray GPU: the GPU or, refused for what the graphs' leaving out doesn't cover, the CPU, saying why.
    let refused = "";
    // The renderer kept ready for this scene (warm.ts), when there is one: nothing read, uploaded or compiled again.
    const warmed = next === "production" && !keepTracer ? await takeWarm(raw, outputSize.value, productionPasses.value, renderSettings.value.maxDepth, denoiseQuality.value !== "off") : null;
    if (mine !== session) return void (warmed && giveBack(warmed.made, true));
    sender = warmed?.sender ?? new SceneSender();
    const whole = warmed ? null : sender.whole(written);
    const made = warmed
      ? warmed.made
      : boaRayOnGpu.value
        ? await BoaRayRenderer.create(whole!.text, whole!.files, { ...options, gpu: true }).catch((error: unknown) => {
            refused = error instanceof Error ? error.message : String(error);
            return BoaRayRenderer.create(whole!.text, whole!.files, { ...options, gpu: false });
          })
        : await BoaRayRenderer.create(whole!.text, whole!.files, options);
    if (mine !== session) return made.dispose();
    renderer = made;
    // Since boa-ray's GPU kernel (2026-12-10) it takes the page's GPU when the scene allows, its workers otherwise, and says why.
    const chose = made as unknown as { backend?: string; gpuReason?: string };
    boaRayBackend.value = chose.backend ? { backend: chose.backend, reason: chose.gpuReason ?? "" } : null;
    warnings.value = [unloaded, made.scene.warnings, refused ? `boa-ray GPU refused the scene, so it renders on the CPU: ${refused}` : chose.backend === "cpu" && chose.gpuReason ? `boa-ray on the CPU: ${chose.gpuReason}` : "", plainNote(written.plain), ...fileVolumeNotes("boa-ray", true), ...densityMapNotes()].filter(Boolean).join("\n");
    status.value = "rendering";
    startedAt.value = performance.now();
    const listening = listen(made);
    if (next === "production" && keepTracer) heldBoaRay = { key, made, sender, listening, reason: chose.backend === "cpu" && chose.gpuReason ? `boa-ray on the CPU: ${chose.gpuReason}` : "" };
    stopEarlyFrames?.();
    stopEarlyFrames = null;
    if (next === "activeShade") follow(made, mine, framesMoved);
  } catch (error) {
    if (mine !== session) return;
    status.value = "error";
    problem.value = error instanceof Error ? error.message : String(error);
  }
}

let stopEarlyFrames: (() => void) | null = null;

/** ActiveShade: the camera and the document, followed while the render runs; `framesMoved`, a volume's frame moved before it began. */
function follow(r: BoaRayRenderer, mine: number, framesMoved = false) {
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
    resend();
  });
  // A sequence's volume shows another frame's file: the scene goes again with it (the time alone changes no document).
  const stopFrames = onVolumeFrame(() => resend(0));
  if (framesMoved) resend(0);
  function resend(settle = 250) {
    window.clearTimeout(pending);
    pending = window.setTimeout(async () => {
      if (mine !== session) return;
      const written = await scenePlugins(undefined, undefined, undefined, undefined, undefined, undefined, "page")
        .then((w) => withVolumeFiles(w, sender))
        .catch(() => null);
      if (!written || mine !== session) return;
      const { edit, accepted } = sender.edit(written);
      restarted();
      const sending = performance.now();
      await edited(r.update(edit)).then(accepted, (error: unknown) => (problem.value = String(error)));
      if (edit.files?.some((f) => f.name.startsWith(VOLUME_FILE)) && volumeLoad.value) volumeLoad.value = { ...volumeLoad.value, updateMs: Math.round(performance.now() - sending) };
      warnings.value = [r.scene.warnings, plainNote(written.plain), ...fileVolumeNotes("boa-ray", true), ...densityMapNotes()].filter(Boolean).join("\n");
    }, settle);
  }
  stopFollowing = () => {
    window.clearInterval(timer);
    window.clearTimeout(pending);
    window.clearTimeout(resized);
    stopWatch();
    stopSize();
    stopFrames();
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
  stopEarlyFrames?.();
  stopEarlyFrames = null;
  // A sequence's kept boa-ray renderer goes when the sequence ends (renderSequence), as its kept tracer does.
  // The renderer kept between renders goes back to warm.ts (unless it failed); any other goes.
  if (renderer && renderer !== heldBoaRay?.made && !giveBack(renderer, status.value !== "error")) renderer.dispose();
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

/** Whether the image in the window was stopped before its passes were done: it stays, unfinished. */
export const stoppedEarly = ref(false);

/** Stops rendering, a sequence with it; the last image stays in the window. The renderer goes, its workers ended at once. */
export function stopRender(): void {
  if (status.value === "preparing" || status.value === "rendering") stoppedEarly.value = true;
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

/** The frame the grain is drawn for (the scene's time, which a sequence sets to each frame it renders). */
export const grainFrame = () => Math.round(currentTime.value);

/** What the window's image is as a PNG, graded as it is shown but for its Preview Exposure. */
export async function frameToPng(): Promise<Uint8Array | null> {
  const f = frame.value;
  if (!f) return null;
  // Waits for the denoiser to catch up with the last pass.
  for (let k = 0; k < 600 && denoiseQuality.value !== "off" && usedRenderer.value === "boa-ray" && denoiseInfo.busy; k++) await new Promise((r) => setTimeout(r, 50));
  const d = denoised.value;
  const useDenoised = usedRenderer.value === "boa-ray" && denoiseQuality.value !== "off" && showDenoised.value && d && d.width === f.width && d.height === f.height;
  // Encoded from the bytes themselves: a canvas premultiplies by alpha, and thin fog's colour (alpha near 0.04) came back
  // rounded, darker in Chrome and brighter in Firefox than the render. The bytes are the command line's (gradeImage exact).
  const image = await gradeImage(f.width, f.height, useDenoised ? d.color : f.color, f.alpha, look.value, { ...display.value, exposure: 0 }, false, true, grainFrame());
  return encodePng(f.width, f.height, image.data);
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
  // Another scene (File > New, Open, a room's scene) ends the render: its renderer goes, so nothing traces a scene that is gone.
  model.onChange((_changes, cause) => {
    if (cause === "load" && (status.value === "preparing" || status.value === "rendering")) stopRender();
  });
  startWarming();
  actions.register("render.production", startFromSetup);
  actions.register("render.window", () => (windowOpen.value = !windowOpen.value));
  actions.register("render.setup", () => (setupOpen.value = !setupOpen.value));
}

// Frames carry the denoiser's guides (albedo, normal) only while it is on: they cost boa-ray a third
// of each frame's building.
watch(denoiseQuality, (quality) => {
  if (renderer) renderer.guides = quality !== "off";
});
