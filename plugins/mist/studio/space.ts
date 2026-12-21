// Where things are, for Mist: a node's matrix at any frame from its keys (and its parents'), and the scene's three.js world (Y up,
// the scene's units) said in Max's axes and metres, the solver's world. Only @3js-studio/scene and three: the checks use it too.
import { animationOf, type Id, sampleTrack, type SceneDocument, type SceneNode, trackId } from "@3js-studio/scene";
import * as THREE from "three";

/** Max's object space in three's (Y up): (x, y, z) → (x, z, −y). */
export const TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** A node's world matrix at a frame (three's Y-up world, the scene's units), from its keys and its parents'. */
export function worldAt(doc: SceneDocument, id: Id, t: number): THREE.Matrix4 {
  const tracks = animationOf(doc).tracks;
  const out = new THREE.Matrix4();
  for (let at: Id | null = id, k = 0; at && k < 64; k++) {
    const node: SceneNode | undefined = doc.nodes[at];
    if (!node) break;
    const keyed = (part: string) => {
      const track = tracks[trackId(`node:${at}/transform/${part}`)];
      return track ? sampleTrack(track, t) : undefined;
    };
    const p = (keyed("position") as number[] | undefined) ?? node.transform.position;
    const q = (keyed("rotation") as number[] | undefined) ?? node.transform.rotation;
    const s = (keyed("scale") as number[] | undefined) ?? node.transform.scale;
    out.premultiply(new THREE.Matrix4().compose(new THREE.Vector3(...(p as [number, number, number])), new THREE.Quaternion(...(q as [number, number, number, number])), new THREE.Vector3(...(s as [number, number, number]))));
    at = node.parent;
  }
  return out;
}

/** From three's world (the scene's units) to Max's axes in metres. */
export const toSolverWorld = (metresPerUnit: number) => new THREE.Matrix4().makeScale(metresPerUnit, metresPerUnit, metresPerUnit).multiply(new THREE.Matrix4().copy(TO_THREE).invert());

/** A node's object space (Max's axes, the scene's units) to the solver's world (Max's axes, metres), at a frame. */
export function objectToWorld(doc: SceneDocument, id: Id, t: number, metresPerUnit: number): THREE.Matrix4 {
  return toSolverWorld(metresPerUnit).multiply(worldAt(doc, id, t)).multiply(TO_THREE);
}

/** Whether any of a node's transforms, or its parents', is keyed. */
export function isAnimated(doc: SceneDocument, id: Id): boolean {
  const tracks = animationOf(doc).tracks;
  for (let at: Id | null = id, k = 0; at && k < 64; k++) {
    for (const part of ["position", "rotation", "scale"]) if (tracks[trackId(`node:${at}/transform/${part}`)]) return true;
    at = doc.nodes[at]?.parent ?? null;
  }
  return false;
}
