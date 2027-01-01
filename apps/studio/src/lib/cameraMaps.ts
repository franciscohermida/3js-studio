// Camera Map Per Pixel in the views (packages/materials nodes.ts): each map's camera, read from the scene, into the
// uniforms its node projects through, after every edit and when an image arrives (the frame is the image's shape). A
// camera named by the map is found by id or by name, as Max's map picks a camera node. A map with ZBuffer Mask on also needs
// what its camera sees first, drawn here before the views, a bake or an off-screen look draws the map.
import { cameraFov, type Id, type MapRecord } from "@3js-studio/scene";
import { cameraProjectors, drawProjectorDepth, updateCameraMaps } from "@3js-studio/materials";
import { LAYER } from "@3js-studio/viewport";
import type { WebGPURenderer } from "three/webgpu";

import * as THREE from "three";

import { model, sceneView, viewports } from "./studio.ts";

/**
 * A camera node (by id or name) as a three.js camera where it stands now, its FOV across a frame `aspect` wide (Max's
 * horizontal FOV); null for no such camera. For a host's projectors (generators.ts) and the agent's look.
 */
export function cameraNamed(ref: string, aspect: number): THREE.PerspectiveCamera | null {
  const node = model.doc.nodes[ref] ?? Object.values(model.doc.nodes).find((n) => n.name === ref);
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  const space = node ? sceneView.groupOf(node.id)?.children[0] : undefined;
  if (!node || object?.base.kind !== "camera" || !space) return null;
  space.updateWorldMatrix(true, false);
  const camera = new THREE.PerspectiveCamera(30, aspect, 0.01, 1e6);
  space.matrixWorld.decompose(camera.position, camera.quaternion, new THREE.Vector3());
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(cameraFov(object.base.params)) / 2) / aspect));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

/** The maps that have been the open document's: one no longer in it was deleted, or went with its scene. */
const opened = new WeakSet<MapRecord>();
/** Whether a map's ZBuffer Mask is on, by the open document or, for a placed scene's map, by the one it was built from; not for a deleted map. */
const masked = (id: Id, built: MapRecord): boolean => {
  const own = model.doc.maps?.[id];
  if (own) opened.add(own);
  const map = own ?? (opened.has(built) ? undefined : built);
  return !!map && !!Number(map.params.useZBuffer);
};

const followCameras = (): boolean =>
  updateCameraMaps((ref) => {
    const node = model.doc.nodes[ref] ?? Object.values(model.doc.nodes).find((n) => n.name === ref);
    const object = node?.object ? model.doc.objects[node.object] : undefined;
    // The camera's object space, which looks down its −Z (cameraViews.ts reads it the same way).
    const space = node ? sceneView.groupOf(node.id)?.children[0] : undefined;
    if (!node || object?.base.kind !== "camera" || !space) return null;
    space.updateWorldMatrix(true, false);
    return { matrixWorld: space.matrixWorld, fov: cameraFov(object.base.params) };
  }, masked);

export function syncCameraMaps(): void {
  if (followCameras()) viewports.value?.requestRender();
}

/** The scene's surfaces: what is hidden (its node, its layer, by isolating others) is left out, and so are icons and guides. */
function surfaces(): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  sceneView.root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    // One shown as its box still stands there whole.
    if (mesh.isMesh && !mesh.userData.helper && (mesh.layers.isEnabled(LAYER.content) || mesh.layers.isEnabled(LAYER.renderOnly)) && mesh.geometry.getAttribute("position")?.count) found.push(mesh);
  });
  return found;
}

/** Every surface's shape and place as last looked at, how many numbers that is, and how often it has changed. */
let placed = new Float64Array(0);
let placedLength = 0;
let placedVersion = 0;
/** Notes where the surfaces stand; a new version when any moved, changed shape, came or went. Written over in place: it runs at every draw. */
function notePlaces(meshes: THREE.Mesh[]): void {
  const length = meshes.length * 21;
  let changed = length !== placedLength;
  if (length > placed.length) placed = new Float64Array(length * 2);
  placedLength = length;
  let at = 0;
  const put = (value: number) => {
    if (placed[at] !== value) {
      placed[at] = value;
      changed = true;
    }
    at++;
  };
  for (const mesh of meshes) {
    const { instanceMatrix, count } = mesh as THREE.InstancedMesh;
    put(mesh.id);
    put(mesh.geometry.id);
    put((mesh.geometry.getAttribute("position") as THREE.BufferAttribute).version ?? 0);
    put(instanceMatrix?.version ?? 0);
    put(count ?? 0);
    const { elements } = mesh.matrixWorld;
    for (let k = 0; k < 16; k++) put(elements[k]!);
  }
  if (changed) placedVersion++;
}

/**
 * Draws what each Camera Map's camera sees first, for the maps with ZBuffer Mask on, when the camera or a surface changed since:
 * called before anything draws the maps, so a drag, an animation, a generator's new mesh or a node hidden all count. Not while the
 * views draw their batches, which hide what they stand for (SceneView.hideBatched).
 */
export function drawCameraDepths(renderer: WebGPURenderer): void {
  if (![...cameraProjectors.values()].some((p) => p.depth)) return;
  sceneView.root.updateMatrixWorld();
  followCameras();
  if (![...cameraProjectors.values()].some((p) => p.depth?.aimed)) return;
  const meshes = surfaces();
  notePlaces(meshes);
  for (const { depth } of cameraProjectors.values()) {
    if (!depth?.aimed) continue;
    // Another renderer (the GPU was lost and the views made again) holds none of it.
    const from = [renderer, placedVersion, ...depth.view.value.elements, ...depth.half.value.toArray(), ...depth.size.value.toArray()];
    if (depth.drawnFrom?.every((v, k) => v === from[k])) continue;
    drawProjectorDepth(renderer, depth, meshes);
    depth.drawnFrom = from;
  }
}
