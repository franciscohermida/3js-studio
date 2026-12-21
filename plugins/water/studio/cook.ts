// Each Water Surface drawn as its water at the frame shown, cooked on the page's own GPU device (the views' renderer's) whenever
// the frame, the views' camera, the footsteps or its settings change (water/surfaceGpu.ts). Two meshes, each hung in the object's
// own space:
// - the views': made for the surface's camera (the one picked, else Render Setup's, else the active view's) at View Spacing, a
//   lighter mesh of what a render through it will show, its vertices written on the GPU straight into the buffers the views draw
//   from, nothing read back (`userData.viewsOnly`: no render takes it);
// - a render's: made when a render starts (settled.ts `beforeRender`) for the camera it renders through (or the one picked), at the
//   film's density times Render Spacing, read back once, since boa-ray and the tracers take their meshes from the processor. It
//   is on the render-only layer, so the views never draw it, and it goes when the frame or anything it shows changes.
// A picture or a render waits for the frame's cook (settled.ts `waitBeforeDrawing`).
import { animationOf, type Id, metresPerUnit, type Params, type SceneDocument } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { shallowReactive, watch } from "vue";

import { currentTime } from "../../../apps/studio/src/lib/animation.ts";
import { stepsIn, worldAt } from "../../../apps/studio/src/lib/footsteps.ts";
import { materialFor } from "../../../apps/studio/src/lib/materials/build.ts";
import { setRenderMaterial } from "../../../apps/studio/src/lib/render/renderMaterial.ts";
import { beforeRender, type RenderView, waitBeforeDrawing } from "../../../apps/studio/src/lib/settled.ts";
import { docVersion, model, sceneView, viewports } from "../../../apps/studio/src/lib/studio.ts";
import type { Camera } from "../water/mesh.ts";
import type { Step, WaterParams } from "../water/params.ts";
import { SurfaceGpu, type SurfaceTimes } from "../water/surfaceGpu.ts";
import { type BreathTiles, type Tile, Water, ambientTile, breathTiles } from "../water/water.ts";
import { paramsOf, TYPE } from "./surface.ts";

/** Max's object space in three's (Y up). */
const TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** A mesh's cook, as the panel and the page tools say it. */
export interface MeshState {
  frame: number;
  camera: string;
  vertices: number;
  triangles: number;
  times?: SurfaceTimes;
}

/** What the panel and the page tools say of a surface's cook. */
export interface CookState {
  frame: number;
  /** The footsteps pressing it: every one in the scene, wherever it lands. */
  steps: number;
  /** The views' mesh, and the last render's. */
  views?: MeshState;
  render?: MeshState;
  /** The door the draught follows, when it is on. */
  door?: string;
  problem?: string;
  cooking: boolean;
}
export const cookStates = shallowReactive(new Map<Id, CookState>());

interface Held {
  key: string;
  surface: SurfaceGpu;
  stepsKey: string;
  doorKey: string;
  /** The views' mesh, its GPU vertex buffers, and what it shows now. */
  views: THREE.Mesh;
  buffers: { positions: GPUBuffer; normals: GPUBuffer } | null;
  shown: string;
  /** The last render's mesh and what it shows; renders made one after another, never two at once. */
  render: THREE.Mesh | null;
  renderShown: string;
  /** The frame and state the render's mesh shows (its camera aside). */
  renderContent: string;
  rendering: Promise<unknown>;
}
const held = new Map<Id, Held>();
const tiles = new Map<string, { ambient: Tile; breath: BreathTiles | null }>();

/** The scene's Water Surfaces. */
export function surfaces(doc: SceneDocument = model.doc): Id[] {
  return Object.values(doc.nodes)
    .filter((n) => {
      const base = n.object ? doc.objects[n.object]?.base : undefined;
      return base?.kind === "helper" && base.type === TYPE;
    })
    .map((n) => n.id);
}

const paramsAt = (id: Id): Params | null => {
  const node = model.doc.nodes[id];
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return base?.kind === "helper" && base.type === TYPE ? base.params : null;
};

/** The page's GPU device: the views' renderer's, so what the water makes there is drawn where it is made. */
async function pageDevice(): Promise<GPUDevice> {
  const v = viewports.value;
  if (!v) throw new Error("The views aren't up yet.");
  if (!v.renderer.initialized) await v.renderer.init();
  const device = (v.renderer as unknown as { backend: { device?: GPUDevice } }).backend.device;
  if (!device) throw new Error("The views' renderer has no GPU device.");
  return device;
}

/** The surface's world (three's), and Max's object space in it. */
function spaceMatrix(id: Id): THREE.Matrix4 | null {
  const group = sceneView.groupOf(id);
  if (!group) return null;
  group.updateWorldMatrix(true, false);
  return group.matrixWorld.clone().multiply(TO_THREE);
}

/** A camera at `at` looking along `dir` (three's world) as the mesh reads it, in the surface's space (metres). */
function inSurface(id: Id, at: THREE.Vector3, dir: THREE.Vector3): Camera | null {
  const space = spaceMatrix(id);
  if (!space) return null;
  const toLocal = space.clone().invert();
  const local = at.clone().applyMatrix4(toLocal).multiplyScalar(metresPerUnit(model.doc));
  const d = dir.clone().transformDirection(toLocal);
  const flat = Math.hypot(d.x, d.y) > 1e-6 ? new THREE.Vector2(d.x, d.y).normalize() : new THREE.Vector2(0, 1);
  return [local.x, local.y, Math.max(local.z, 0.02), local.x + flat.x, local.y + flat.y];
}
const ofThree = (id: Id, camera: THREE.Camera): Camera | null => {
  camera.updateMatrixWorld();
  return inSurface(id, new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), camera.getWorldDirection(new THREE.Vector3()));
};
/** A camera object of the scene: it looks down its own −Z (Max's axes). */
const ofNode = (id: Id, camera: Id): Camera | null => {
  const own = spaceMatrix(camera);
  return own ? inSurface(id, new THREE.Vector3().setFromMatrixPosition(own), new THREE.Vector3(0, 0, -1).transformDirection(own)) : null;
};
const picked = (v: unknown): Id | null => (v && typeof v === "object" && !Array.isArray(v) && typeof (v as { node?: unknown }).node === "string" && model.doc.nodes[(v as { node: string }).node] ? ((v as { node: string }).node as Id) : null);

/** The active view's camera when it is a perspective one, else the first perspective view's. */
function viewCamera(id: Id): { cam: Camera; name: string } | null {
  const v = viewports.value;
  if (!v) return null;
  const view = v.activeView.camera instanceof THREE.PerspectiveCamera ? v.activeView : v.views.find((w) => w.camera instanceof THREE.PerspectiveCamera);
  const cam = view ? ofThree(id, view.camera) : null;
  return cam ? { cam, name: view === v.activeView ? "the active view" : "the perspective view" } : null;
}

/** A camera object by its node, as the mesh reads it. */
function nodeCamera(id: Id, camera: Id | null | undefined): { cam: Camera; name: string } | null {
  const cam = camera && model.doc.nodes[camera] ? ofNode(id, camera) : null;
  return cam ? { cam, name: model.doc.nodes[camera!]!.name } : null;
}

/** The views' camera: the one picked, else Render Setup's, else the active view's: the views show what a render through it will. */
function viewsCamera(id: Id, p: Params): { cam: Camera; name: string } | null {
  return nodeCamera(id, picked(p.camera)) ?? nodeCamera(id, model.doc.renderSettings?.camera) ?? viewCamera(id);
}

/** A render's camera: the one picked, else the camera it renders through, else the views'. */
function renderCamera(id: Id, p: Params, view: RenderView): { cam: Camera; name: string } | null {
  const chosen = nodeCamera(id, picked(p.camera));
  if (chosen) return chosen;
  const cam = view.camera ? ofThree(id, view.camera) : null;
  return cam ? { cam, name: "the render's camera" } : viewsCamera(id, p);
}

/** Every footstep in the scene, in the surface's space. */
function stepsOf(id: Id): Step[] {
  return stepsIn(model.doc, id).map((s) => ({ t: s.time, x: s.x, y: s.y, foot: s.foot, strength: s.strength, heading: s.heading }));
}

/**
 * The draught's door: its turn about the surface's Z at every frame 0 to 300 (degrees, unwound); null when the draught is off or has no door.
 */
function doorOf(id: Id, p: Params, w: WaterParams): { table: Float64Array; name: string } | null {
  const door = picked(p.draught_door);
  if (!door || !w.breath?.draught?.gain) return null;
  const table = new Float64Array(301);
  let last = 0;
  for (let f = 0; f <= 300; f++) {
    const rel = worldAt(model.doc, id, f).multiply(TO_THREE).invert().multiply(worldAt(model.doc, door, f).multiply(TO_THREE));
    const x = new THREE.Vector3(1, 0, 0).transformDirection(rel);
    let a = THREE.MathUtils.radToDeg(Math.atan2(x.y, x.x));
    if (f) a = last + ((((a - last + 180) % 360) + 360) % 360) - 180;
    table[f] = last = a;
  }
  return { table, name: model.doc.nodes[door]!.name };
}

/** The water's random tiles for its settings: made once (most of a second), shared by surfaces alike. */
function tilesFor(w: WaterParams) {
  const key = JSON.stringify([w.ambient, w.breath && { ...w.breath, draught: undefined }, w.depth, w.shutter]);
  let t = tiles.get(key);
  if (!t) tiles.set(key, (t = { ambient: ambientTile(w), breath: w.breath?.slope ? breathTiles(w.breath, w) : null }));
  return t;
}

function material(id: Id, w: WaterParams): THREE.Material | THREE.Material[] {
  const node = model.doc.nodes[id];
  const made = node?.material ? materialFor(model.doc, node.material) : null;
  if (made) return made;
  // No material assigned: the film's water (film/params.json `material`).
  return new THREE.MeshPhysicalMaterial({ color: new THREE.Color(w.material.base_color).multiplyScalar(w.material.base_weight), roughness: w.material.specular_roughness, metalness: 0, ior: w.material.specular_ior, side: THREE.DoubleSide });
}

/** The surface's cook for its settings, made again when they change, its steps and door brought up to date. */
async function heldFor(id: Id, p: Params): Promise<{ h: Held; w: WaterParams; steps: number; door: string | undefined }> {
  const w = paramsOf(p);
  const key = JSON.stringify(w);
  const device = await pageDevice();
  let h = held.get(id);
  if (!h || h.key !== key || h.surface.device !== device) {
    if (h) dropMeshes(h, false);
    h?.surface.destroy();
    const surface = new SurfaceGpu(device, new Water([], w, tilesFor(w)));
    const views = h?.views ?? new THREE.Mesh(new THREE.BufferGeometry());
    views.userData.viewsOnly = true;
    h = { key, surface, stepsKey: "", doorKey: "", views, buffers: null, shown: "", render: null, renderShown: "", renderContent: "", rendering: Promise.resolve() };
    held.set(id, h);
  }
  const steps = stepsOf(id);
  const stepsKey = JSON.stringify(steps);
  if (h.stepsKey !== stepsKey) {
    h.surface.setSteps(steps);
    h.stepsKey = stepsKey;
  }
  const door = doorOf(id, p, w);
  const doorKey = door ? `${door.name} ${Array.from(door.table, (a) => Math.round(a * 1e4)).join(",")}` : "";
  if (h.doorKey !== doorKey) {
    h.surface.setDoor(door?.table ?? null);
    h.doorKey = doorKey;
  }
  return { h, w, steps: steps.length, door: door?.name };
}

/** Takes a surface's meshes out of the scene (the views' kept as an object when `keepViews`, its geometry dropped). */
function dropMeshes(h: Held, keepViews: boolean) {
  h.render?.removeFromParent();
  h.render?.geometry.dispose();
  h.render = null;
  h.renderShown = "";
  h.renderContent = "";
  if (!keepViews) h.views.removeFromParent();
  h.views.geometry.dispose();
  h.views.geometry = new THREE.BufferGeometry();
  h.buffers = null;
  h.shown = "";
}

/** A geometry whose vertices live on the GPU: room for `vertices`, three's own buffers made now so the cook writes into them. */
function gpuGeometry(vertices: number, faces: Uint32Array, centre: [number, number], scale: number): { geometry: THREE.BufferGeometry; buffers: { positions: GPUBuffer; normals: GPUBuffer } } {
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3);
  const normals = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3);
  geometry.setAttribute("position", positions);
  geometry.setAttribute("normal", normals);
  geometry.setIndex(new THREE.BufferAttribute(faces, 1));
  // Its processor-side arrays stay empty: its bounds are the mesh's reach, as the cook will fill it.
  const c = new THREE.Vector3(centre[0] * scale, centre[1] * scale, 0);
  const far = 60 * scale;
  geometry.boundingSphere = new THREE.Sphere(c, far);
  geometry.boundingBox = new THREE.Box3(c.clone().add(new THREE.Vector3(-far, -far, -0.05 * scale)), c.clone().add(new THREE.Vector3(far, far, 0.05 * scale)));
  // three makes a vertex buffer once and keeps it while the attribute's version holds: made here as storage too, the cook writes it.
  const backend = (viewports.value!.renderer as unknown as { backend: { createStorageAttribute(a: THREE.BufferAttribute): void; get(a: object): { buffer?: GPUBuffer } } }).backend;
  backend.createStorageAttribute(positions);
  backend.createStorageAttribute(normals);
  const p = backend.get(positions).buffer;
  const n = backend.get(normals).buffer;
  if (!p || !n) throw new Error("The views' renderer made no buffers for the water's mesh.");
  return { geometry, buffers: { positions: p, normals: n } };
}

/** Cooks one surface's views' mesh for the frame shown, when anything it reads changed. */
async function cook(id: Id): Promise<void> {
  const p = paramsAt(id);
  const space = sceneView.spaceOf(id);
  if (!p || !space) return;
  const fps = animationOf(model.doc).fps || 30;
  const frame = currentTime.value;
  const was = cookStates.get(id);
  const state: CookState = { frame, steps: 0, cooking: true, ...(was?.views && { views: was.views }), ...(was?.render && { render: was.render }) };
  try {
    const { h, w, steps, door } = await heldFor(id, p);
    Object.assign(state, { steps, ...(door && { door }) });
    const camera = viewsCamera(id, p);
    if (!camera) throw new Error("There is no camera to make the views' mesh for: pick one, set Render Setup's, or open a perspective view.");
    const spacing = typeof p.view_spacing === "number" && p.view_spacing >= 1 ? p.view_spacing : 4;
    const content = JSON.stringify([h.key, h.stepsKey, h.doorKey, frame]);
    // A render's mesh shows one frame and state: gone once the scene moves on, made again by the next render.
    if (h.render && h.renderContent !== content) {
      h.render.removeFromParent();
      h.render.geometry.dispose();
      h.render = null;
      h.renderShown = "";
      h.renderContent = "";
    }
    const shown = JSON.stringify([content, camera.cam.map((v) => Math.round(v * 1e5)), spacing]);
    const looks = material(id, w);
    h.views.material = looks;
    setRenderMaterial(h.views, looks);
    if (h.shown !== shown) {
      const m = metresPerUnit(model.doc);
      const { layout, fresh } = h.surface.layoutFor(camera.cam, spacing);
      if (fresh || !h.buffers) {
        const made = gpuGeometry(layout.vertices + 1, layout.faces, [layout.cx, layout.cy], 1 / m);
        h.views.geometry.dispose();
        h.views.geometry = made.geometry;
        h.buffers = made.buffers;
      }
      const times = await h.surface.draw(frame / fps, camera.cam, spacing, { ...h.buffers!, scale: 1 / m });
      h.views.layers.set(LAYER.content);
      h.views.userData.studioId = id;
      h.views.frustumCulled = false;
      h.views.name = `${model.doc.nodes[id]?.name ?? "Water"} surface (views)`;
      if (h.views.parent !== space) space.add(h.views);
      h.shown = shown;
      state.views = { frame, camera: camera.name, vertices: layout.vertices + 1, triangles: layout.faces.length / 3, times };
      viewports.value?.requestRender();
    }
  } catch (error) {
    state.problem = error instanceof Error ? error.message : String(error);
  }
  state.cooking = false;
  cookStates.set(id, state);
}

/** A render's mesh for one surface: made for the render's camera at the film's density, read back, on the render-only layer. */
async function cookRender(id: Id, view: RenderView): Promise<void> {
  const p = paramsAt(id);
  const space = sceneView.spaceOf(id);
  if (!p || !space) return;
  const { h, w } = await heldFor(id, p);
  const run = h.rendering.then(async () => {
    const fps = animationOf(model.doc).fps || 30;
    const frame = currentTime.value;
    const camera = renderCamera(id, p, view);
    if (!camera) throw new Error("There is no camera to make the render's mesh for.");
    const spacing = typeof p.spacing === "number" && p.spacing >= 1 ? p.spacing : 1;
    const content = JSON.stringify([h.key, h.stepsKey, h.doorKey, frame]);
    const shown = JSON.stringify([content, camera.cam.map((v) => Math.round(v * 1e5)), spacing]);
    if (h.render && h.renderShown === shown) return;
    const made = await h.surface.mesh(frame / fps, camera.cam, spacing);
    if (held.get(id) !== h) return;
    const m = metresPerUnit(model.doc);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(m === 1 ? made.positions : made.positions.map((v) => v / m), 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(made.normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(made.faces, 1));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    const mesh = h.render ?? new THREE.Mesh();
    h.render?.geometry.dispose();
    mesh.geometry = geometry;
    const looks = material(id, w);
    mesh.material = looks;
    setRenderMaterial(mesh, looks);
    mesh.layers.set(LAYER.renderOnly);
    mesh.userData.studioId = id;
    mesh.name = `${model.doc.nodes[id]?.name ?? "Water"} surface`;
    if (mesh.parent !== space) space.add(mesh);
    h.render = mesh;
    h.renderShown = shown;
    h.renderContent = content;
    const state = cookStates.get(id);
    if (state) cookStates.set(id, { ...state, render: { frame, camera: camera.name, vertices: made.positions.length / 3, triangles: made.faces.length / 3, times: made.times } });
  });
  h.rendering = run.catch(() => undefined);
  try {
    await run;
  } catch (error) {
    const state = cookStates.get(id);
    if (state) cookStates.set(id, { ...state, problem: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

/** The surfaces being cooked, those wanting another cook after it, and who waits for the next cook of each. */
const running = new Set<Id>();
const again = new Set<Id>();
const waiting = new Map<Id, (() => void)[]>();
/**
 * Cooks it, one cook at a time a surface. A change during a cook asks for another after it; whoever asks is answered when the
 * first cook that started after the asking ends, so a stream of changes never keeps a waiter waiting.
 */
function schedule(id: Id): Promise<void> {
  return new Promise<void>((resolve) => {
    waiting.set(id, [...(waiting.get(id) ?? []), resolve]);
    if (running.has(id)) return void again.add(id);
    running.add(id);
    void (async () => {
      try {
        do {
          again.delete(id);
          const served = waiting.get(id) ?? [];
          waiting.set(id, []);
          await cook(id);
          for (const done of served) done();
        } while (again.has(id));
      } finally {
        running.delete(id);
        // Asked between the last cook's end and now: served by a cook of its own.
        const left = waiting.get(id) ?? [];
        waiting.delete(id);
        for (const done of left) void schedule(id).then(done);
      }
    })();
  });
}

/** All surfaces cooked for what is shown now. */
export function cookAll(): Promise<void> {
  return Promise.all(surfaces().map(schedule)).then(() => undefined);
}

/** Every surface's mesh for a render through `view` (the camera rendered, its size), made before the render reads the scene. */
export async function cookForRender(view: RenderView): Promise<void> {
  await cookAll();
  await Promise.all(surfaces().map((id) => cookRender(id, view)));
}

/**
 * Height and both slopes of a surface at given points (x, y pairs, metres in its space) at the frame shown, with its grids placed
 * for `camera` (left out, as a render through Render Setup's camera has them): for checks.
 */
export async function sampleSurface(id: Id, xy: Float64Array, camera?: Camera): Promise<Float32Array> {
  const p = paramsAt(id);
  if (!p) throw new Error("That isn't a Water Surface.");
  const { h } = await heldFor(id, p);
  const cam = camera ?? renderCamera(id, p, { camera: null, width: 0, height: 0 })?.cam;
  if (!cam) throw new Error("There is no camera to place the grids for.");
  const fps = animationOf(model.doc).fps || 30;
  return h.surface.sample(currentTime.value / fps, cam, xy);
}

/** Drops what a surface no longer in the scene held. */
function forgetGone() {
  const live = new Set(surfaces());
  for (const [id, h] of held)
    if (!live.has(id)) {
      dropMeshes(h, false);
      h.surface.destroy();
      held.delete(id);
      cookStates.delete(id);
    }
}

/** Starts following the scene: the frame, the document (footsteps, cameras, settings) and the views' camera. */
export function startCooking(): void {
  let frameAsked = 0;
  const ask = () => {
    if (frameAsked) return;
    frameAsked = requestAnimationFrame(() => {
      frameAsked = 0;
      forgetGone();
      void cookAll();
    });
  };
  watch([docVersion, currentTime], ask);
  // The active view's camera moves without the document: followed a few times a second where the views' mesh is made for it.
  let last = "";
  setInterval(() => {
    const ids = surfaces().filter((id) => {
      const p = paramsAt(id);
      return p && !picked(p.camera) && !nodeCamera(id, model.doc.renderSettings?.camera);
    });
    if (!ids.length) return;
    const now = JSON.stringify(ids.map((id) => viewCamera(id)?.cam.map((v) => Math.round(v * 1e4))));
    if (now !== last) (last = now), ask();
  }, 250);
  waitBeforeDrawing(() => cookAll());
  beforeRender(cookForRender);
  ask();
}
