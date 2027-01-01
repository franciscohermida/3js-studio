// Camera views, as Max's: C makes the active view look through a camera (the selected one, else the
// scene's first), its label the camera's name; navigating it (orbit, pan, zoom, fly) moves the camera,
// one undo step a gesture, as Max's camera viewport controls do. Ctrl+C makes a Physical Camera from
// the active perspective view and looks through it (Create Camera From View). Choosing another view
// kind (P, T, F...) lets the camera go. A camera's lens shift moves the view's image as Max's and
// V-Ray's do (View.lensShift: frame widths, + right and up). A camera view's FOV spans its frame (the render's shape, or
// its background image's), fitted into the view as the Safe Frame draws it, so what the frame shows is what renders. A
// camera's background (Alt+B, Max's Viewport Background kept with the camera) is drawn beneath the views looking through
// it, filling that frame: a concept painting matched by its camera.
import {
  RENDER_SETUP_DEFAULTS,
  cameraDefaults,
  cameraFov,
  DEFAULT_LAYER,
  focalFor,
  type Id,
  newId,
  type SceneNode,
  type SceneObject,
} from "@3js-studio/scene";
import { DECLINE } from "@3js-studio/editor";
import * as THREE from "three";
import { shallowRef } from "vue";

import { hosts } from "virtual:studio-hosts";
import { addAsset, assetOf, assetVersion } from "./materials/assets.ts";
import { diskBlob, diskKey, diskScene } from "./project/disk.ts";
import { fetchForScene } from "./sceneAddresses.ts";
import { actions, model, sceneView, selected, selection, viewCameras, viewports } from "./studio.ts";

/**
 * A background image ready to draw: its object URL and shape, by where it comes from (an asset key, or the address a
 * host path resolves to, so two hosts' same relative path are two images); loaded once. One that failed is asked again
 * when the views next draw it, five seconds on: a host's painting may be written after the camera names it.
 */
const backdrops = new Map<string, { url: string; aspect: number } | "loading" | { failed: number }>();
/** Bumped when a background image has loaded or a view's background changes, for the views' overlay. */
export const backdropVersion = shallowRef(0);

/** A host's files changed: images that failed are asked again (a painting written after the camera named it). */
export function retryBackdrops(): void {
  for (const [key, known] of backdrops) if (typeof known === "object" && "failed" in known) backdrops.delete(key);
  backdropVersion.value++;
}

/**
 * Where a background's image comes from: an asset key (the studio's own store, as Alt+B keeps it), a URL, or a path
 * relative to the open asset's host folder (`public/assets/scenes/rock-01/concept.png`): what a host's scene file
 * names, since its file carries no images of its own and the app reads the same path.
 */
// The open asset's host, read late: assets.ts imports studio.ts, which imports this module, so a static import would
// run in the middle of studio.ts's own loading.
let openHost: () => string | undefined = () => undefined;
void import("./assets.ts").then((m) => (openHost = () => m.openAsset.value?.host));

/** A path the scene open from the disk names: read through what found it, not from an address. */
const ON_DISK = "disk:";
function imageSource(image: string): string | Uint8Array | null {
  if (/^[0-9a-f]{64}$/.test(image)) return assetOf(image)?.bytes ?? null;
  // In a shared scene anyone (or their agent) writes this, and every tab looking through the camera would fetch it: only
  // images the scene keeps, or data: URLs.
  if (/^\/s\//.test(location.pathname)) return /^data:image\//.test(image) ? image : null;
  if (/^(https?:|data:|blob:|\/)/.test(image)) return image;
  if (diskScene.value) return `${ON_DISK}${diskKey()}|${image}`;
  const host = hosts.find((h) => h.name === openHost());
  return host ? `/@fs/${host.root.replace(/\/$/, "")}/${image}` : null;
}

function backdropImage(image: string): { url: string; aspect: number } | null {
  const source = imageSource(image);
  if (!source) return null;
  const key = typeof source === "string" ? source : image;
  const known = backdrops.get(key);
  if (known === "loading") return null;
  if (known && "failed" in known) {
    if (performance.now() - known.failed < 5000) return null;
  } else if (known) return known;
  backdrops.set(key, "loading");
  const fetched = key.startsWith(ON_DISK) ? diskBlob(image).then((file) => file ?? Promise.reject(new Error("not found"))) : typeof source === "string" ? fetchForScene(source).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${r.status}`)))) : Promise.resolve(new Blob([source as Uint8Array<ArrayBuffer>], { type: assetOf(image)?.type ?? "image/png" }));
  void fetched.then(async (blob) => {
    const bitmap = await createImageBitmap(blob);
    return { blob, bitmap };
  }).then(({ blob, bitmap }) => {
    backdrops.set(key, { url: URL.createObjectURL(blob), aspect: bitmap.width / Math.max(bitmap.height, 1) });
    bitmap.close();
    syncCameraViews();
    backdropVersion.value++;
  }, () => backdrops.set(key, { failed: performance.now() }));
  return null;
}

/** What a view draws beneath it: its camera's background, when it has one that shows. */
export function backdropOf(index: number): { url: string; opacity: number; aspect: number } | null {
  void backdropVersion.value;
  void assetVersion.value;
  const camera = cameraNode(cameraBindings.value.get(index));
  const background = camera?.node.background;
  if (!background || background.hidden) return null;
  const image = backdropImage(background.image);
  return image && { url: image.url, opacity: background.opacity ?? 1, aspect: image.aspect };
}

/** The render's shape, width over height. */
const renderAspect = () => {
  const r = { ...RENDER_SETUP_DEFAULTS, ...model.doc.renderSettings };
  return r.width / Math.max(r.height, 1);
};

/** A node's frame (as three's, Y up) turned into a camera's: Max's cameras look down their −Z. */
const TO_CAMERA = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const FROM_CAMERA = TO_CAMERA.clone().invert();

/** Which view looks through which camera node. */
export const cameraBindings = shallowRef(new Map<number, Id>());

const num = (p: Record<string, unknown>, name: string, d: number) =>
  typeof p[name] === "number" ? (p[name] as number) : d;

/** A node that is a camera: it and its lens settings. */
export function cameraNode(
  id: Id | undefined,
): { node: SceneNode; params: Record<string, unknown> } | null {
  const node = id ? model.doc.nodes[id] : undefined;
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return node && base?.kind === "camera" ? { node, params: base.params } : null;
}

/** The camera a view looks through (its node id), for the renderer. */
export const cameraOfView = (index: number): Id | undefined => cameraBindings.value.get(index);

let syncing = false;
// One undo step a gesture: each press of a mouse button starts one, and so does navigation (the
// wheel, fly keys) after a pause longer than this.
const GESTURE_GAP = 400;
let gesture = 0;
let lastNavigated = 0;

/** Puts the camera into the view: where it stands, where it looks, its field of view and shift. */
function syncView(index: number) {
  const v = viewports.value;
  const id = cameraBindings.value.get(index);
  const view = v?.views[index];
  if (!v || !view || !id) return;
  const camera = cameraNode(id);
  // The camera's object space (Max's, inside the node: the object offset and the turn to Y up),
  // where it looks down −Z: the view takes its place and turn as they are.
  const space = sceneView.groupOf(id)?.children[0];
  if (!camera || !space || view.kind !== "perspective") return unbind(index);
  space.updateWorldMatrix(true, false);
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  space.matrixWorld.decompose(position, rotation, new THREE.Vector3());
  syncing = true;
  view.orientation.copy(rotation);
  const distance =
    camera.params.targeted === false
      ? view.distance
      : Math.max(num(camera.params, "targetDistance", 100), 0.1);
  view.distance = distance;
  view.target
    .copy(position)
    .addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(view.orientation), distance);
  view.fov = cameraFov(camera.params);
  view.cameraLabel = camera.node.name;
  // Its own object (not what is linked to it) is left out of this view, as in Max: its icon is at the eye, and a click picked it before anything.
  view.through = space;
  // Lens shift in percent of the frame's width, as Max's (+ moves the image right and up).
  view.lensShift = [num(camera.params, "shiftX", 0) / 100, num(camera.params, "shiftY", 0) / 100];
  // The frame: the background image's shape where the camera has one (the painting is what was framed), else the render's.
  const backdrop = backdropOf(index);
  const was = [view.frameAspect, view.backdrop];
  view.frameAspect = backdrop?.aspect ?? renderAspect();
  view.backdrop = !!backdrop;
  if (was[0] !== view.frameAspect || was[1] !== view.backdrop) backdropVersion.value++;
  syncing = false;
  v.requestRender();
}

function unbind(index: number) {
  const view = viewports.value?.views[index];
  const next = new Map(cameraBindings.value);
  next.delete(index);
  cameraBindings.value = next;
  if (view) {
    view.cameraLabel = null;
    view.through = null;
    view.lensShift = null;
    view.frameAspect = null;
    view.backdrop = false;
    backdropVersion.value++;
  }
  viewports.value?.onChange?.();
}

function bind(index: number, id: Id) {
  const v = viewports.value;
  const view = v?.views[index];
  if (!v || !view) return;
  if (view.kind !== "perspective") v.setKind("perspective");
  cameraBindings.value = new Map(cameraBindings.value).set(index, id);
  syncView(index);
  v.onChange?.();
}

/** The view was navigated: a camera it looks through moves to match, merged into one undo step a gesture. */
export function viewNavigated(index: number): void {
  const id = cameraBindings.value.get(index);
  const view = viewports.value?.views[index];
  const camera = cameraNode(id);
  if (syncing || !id || !view || !camera) return;
  const now = performance.now();
  if (now - lastNavigated > GESTURE_GAP) gesture++;
  lastNavigated = now;
  const space = sceneView.groupOf(id)?.children[0];
  if (!space) return;
  // The object space goes where the view is; the node is that, less the space's own place in it.
  space.updateMatrix();
  const world = new THREE.Matrix4()
    .compose(view.eye, view.orientation, new THREE.Vector3(...camera.node.transform.scale))
    .multiply(space.matrix.clone().invert());
  // Read before writing: a write re-syncs the view at once (from the old target distance).
  const distance = view.distance;
  const parent = camera.node.parent ? sceneView.groupOf(camera.node.parent) : undefined;
  if (parent) {
    parent.updateWorldMatrix(true, false);
    world.premultiply(parent.matrixWorld.clone().invert());
  }
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  world.decompose(position, rotation, scale);
  const targeted = camera.params.targeted !== false && Math.abs(num(camera.params, "targetDistance", 100) - distance) > 1e-6;
  model.transact(
    "Move Camera",
    () => {
      model.set(`node:${id}/transform`, { position: position.toArray(), rotation: rotation.toArray(), scale: [1, 1, 1].map((_, k) => camera.node.transform.scale[k]!) });
      // Dolly: the target stays, so the distance to it changes.
      if (targeted) model.set(`object:${camera.node.object}/base/params/targetDistance`, distance);
    },
    { merge: `camera-view:${id}:${gesture}` },
  );
}

/** A perspective view's FOV was set: a camera it looks through takes the focal length that gives it. */
export function setViewFov(index: number, fov: number): void {
  const v = viewports.value;
  const view = v?.views[index];
  if (!v || !view) return;
  const camera = cameraNode(cameraBindings.value.get(index));
  if (camera) {
    model.set(
      `object:${camera.node.object}/base/params/focalLength`,
      focalFor(fov, num(camera.params, "filmWidth", 36)),
      { label: "Camera FOV", merge: `camera-fov:${camera.node.id}` },
    );
    return;
  }
  view.fov = Math.min(Math.max(fov, 1), 175);
  v.requestRender();
  v.onChange?.();
}

/**
 * A scene opened from a link (a showcase model, a post's "open it in 3js Studio") shown as its maker framed it: the
 * perspective view looking through the render camera (Render Setup's View to Render), full size. True when shown, false
 * while the views aren't up yet (try again), null when the scene names no camera.
 */
export function showRenderCamera(): boolean | null {
  const v = viewports.value;
  const id = model.doc.renderSettings?.camera;
  if (typeof id !== "string" || !cameraNode(id)) return null;
  if (!v) return false;
  const index = v.views.findIndex((w) => w.kind === "perspective");
  const at = index >= 0 ? index : v.active;
  v.activate(at);
  bind(at, id);
  if (!v.maximized) v.toggleMaximize(); // set, not toggled: a view already maximized stays so
  // The lights', cameras' and helpers' icon wires put out of sight (their light still shines), so the model is what is seen;
  // they come back as they are redrawn on an edit.
  for (const n of Object.values(model.doc.nodes)) {
    const kind = n.object ? model.doc.objects[n.object]?.base.kind : undefined;
    if (kind !== "light" && kind !== "camera" && kind !== "helper") continue;
    sceneView.iconOf(n.id)?.traverse((o) => {
      if ((o as THREE.LineSegments).isLineSegments) o.visible = false;
    });
  }
  v.requestRender();
  return true;
}

/** C: the selected camera, else the scene's first. */
function lookThroughCamera() {
  const v = viewports.value;
  if (!v) return;
  const id =
    selected.value.find((s) => cameraNode(s)) ??
    Object.keys(model.doc.nodes).find((s) => cameraNode(s));
  if (id) bind(v.active, id);
}

/** Ctrl+C: a Physical Camera where the active perspective view looks from, looking through it. */
function cameraFromView(index?: number): typeof DECLINE | void {
  // With text selected on the page, Ctrl+C copies it.
  if (index === undefined && window.getSelection()?.toString()) return DECLINE;
  const v = viewports.value;
  const at = index ?? v?.active ?? 0;
  const view = v?.views[at];
  if (!v || !view || view.kind !== "perspective") return;
  const params = {
    ...cameraDefaults("physicalCamera"),
    focalLength: focalFor(view.fov, 36),
    targetDistance: view.distance,
  };
  const object: SceneObject = {
    id: newId(),
    base: { kind: "camera", type: "physicalCamera", params },
    modifiers: [],
  };
  const taken = new Set(Object.values(model.doc.nodes).map((n) => n.name));
  let k = 1;
  while (taken.has(`PhysCamera${String(k).padStart(3, "0")}`)) k++;
  const node: SceneNode = {
    id: newId(),
    name: `PhysCamera${String(k).padStart(3, "0")}`,
    parent: null,
    transform: {
      position: view.eye.toArray(),
      rotation: view.orientation
        .clone()
        .multiply(FROM_CAMERA)
        .toArray() as SceneNode["transform"]["rotation"],
      scale: [1, 1, 1],
    },
    object: object.id,
    layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER,
    wireColor: "#8fc0f0",
  };
  model.transact("Create Camera From View", () => {
    model.set(`object:${object.id}`, object);
    model.set(`node:${node.id}`, node);
  });
  selection.set([node.id]);
  bind(at, node.id);
}

/**
 * Alt+B, Max's Viewport Background: an image chosen for the active view's camera (one made where the view looks from,
 * when it looks through none), kept with the camera and drawn beneath every view looking through it.
 */
function chooseBackground() {
  const v = viewports.value;
  if (!v) return;
  const index = v.active;
  // An orthographic view looking through no camera has nothing to hold a background (Max's keeps one per view).
  if (!cameraBindings.value.has(index) && v.views[index]?.kind !== "perspective") return;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    // The camera only once an image is chosen: a cancelled dialog leaves the scene and the view as they were.
    if (!cameraBindings.value.has(index)) cameraFromView(index);
    const id = cameraBindings.value.get(index);
    if (!id) return;
    const key = await addAsset(file.name, file.type || "image/png", new Uint8Array(await file.arrayBuffer()));
    model.set(`node:${id}/background`, { image: key }, { label: "Viewport Background" });
  };
  input.click();
}

/** A view's camera background changed: shown or not, its opacity, or gone. */
export function setBackground(index: number, change: { hidden?: boolean; opacity?: number } | null): void {
  const camera = cameraNode(cameraBindings.value.get(index));
  const background = camera?.node.background;
  if (!camera || !background) return;
  model.set(`node:${camera.node.id}/background`, change ? { ...background, ...change } : undefined, { label: "Viewport Background", merge: `background:${camera.node.id}` });
}

/** Registers C, Ctrl+C and Alt+B; studio.ts calls it once it has loaded (the two import each other). */
export function initCameraViews(): void {
  // Kept with the views (files.ts viewsState): which camera each looks through, put back after a reload or an open.
  viewCameras.get = () => (viewports.value?.views ?? []).map((_, k) => cameraBindings.value.get(k) ?? null);
  viewCameras.set = (ids) =>
    ids.forEach((id, k) => {
      if (id && model.doc.nodes[id] && cameraBindings.value.get(k) !== id) bind(k, id);
    });
  actions.register("view.camera", lookThroughCamera);
  actions.register("camera.fromView", () => cameraFromView());
  actions.register("view.background", chooseBackground);
  window.addEventListener("pointerdown", () => gesture++, { capture: true });
}

/** After every document change (studio.ts), the views looking through cameras follow them. */
export function syncCameraViews(): void {
  for (const index of cameraBindings.value.keys()) syncView(index);
}

/** A view kind was chosen for the active view (P, T, F...): its camera, if any, lets go. */
export function releaseCamera(index: number): void {
  if (cameraBindings.value.has(index)) unbind(index);
}
