// Camera Map Per Pixel in the views (packages/materials nodes.ts): each map's camera, read from the scene, into the
// uniforms its node projects through, after every edit and when an image arrives (the frame is the image's shape). A
// camera named by the map is found by id or by name, as Max's map picks a camera node.
import { cameraFov } from "@3js-studio/scene";
import { updateCameraMaps } from "@3js-studio/materials";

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

export function syncCameraMaps(): void {
  const changed = updateCameraMaps((ref) => {
    const node = model.doc.nodes[ref] ?? Object.values(model.doc.nodes).find((n) => n.name === ref);
    const object = node?.object ? model.doc.objects[node.object] : undefined;
    // The camera's object space, which looks down its −Z (cameraViews.ts reads it the same way).
    const space = node ? sceneView.groupOf(node.id)?.children[0] : undefined;
    if (!node || object?.base.kind !== "camera" || !space) return null;
    space.updateWorldMatrix(true, false);
    return { matrixWorld: space.matrixWorld, fov: cameraFov(object.base.params) };
  });
  if (changed) viewports.value?.requestRender();
}
