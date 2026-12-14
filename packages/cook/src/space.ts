// Where things stand: a node's place from the document, Max's object space (Z up) in three's world (Y up), and the
// space a generator's recipe runs in. The studio's views and the cooker both take them from here.
import type { Id, SceneDocument, SceneNode, Transform } from "@3js-studio/scene";
import * as THREE from "three";

export type V3 = [number, number, number];

/** Max's axes (Z up) in three's (Y up): [x, y, z] → [x, z, -y]. */
export const MAX_TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** three's world (Y up) to Max's object space (Z up), where a spline's knots are kept, and back. */
export const toMax = ([x, y, z]: V3): V3 => [x, -z, y];

const matrixOf = (t: Transform) => new THREE.Matrix4().compose(new THREE.Vector3(...t.position), new THREE.Quaternion(...t.rotation), new THREE.Vector3(...t.scale));

/** A node's place in the world (three's axes), from the document: its transforms up the hierarchy. */
export function nodeWorld(doc: SceneDocument, id: Id): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  for (let n: SceneNode | undefined = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) m.premultiply(matrixOf(n.transform));
  return m;
}

/** A node's object space (Max's, Z up) in the world: its place, Max's axes, then its object offset (Affect Pivot Only). */
export function objectSpace(doc: SceneDocument, id: Id): THREE.Matrix4 {
  const m = nodeWorld(doc, id).multiply(MAX_TO_THREE);
  const offset = doc.nodes[id]?.objectOffset;
  return offset ? m.multiply(matrixOf(offset)) : m;
}

/** A place and a turn in three's world (metres, y up; the turn a quaternion x, y, z, w). */
export interface Pivot {
  at: V3;
  rotation?: [number, number, number, number];
}

/**
 * The space a generator's recipe works in, as a matrix from it to three's world: Max's object space (Z up) about the
 * pivot, as every other object's stack in the studio, so a Bend along Z bends up the piece, about the piece.
 * compose(pivot.at, pivot.rotation, 1) · MAX_TO_THREE; three-modifiers takes it as `frame`.
 */
export function recipeFrame(pivot: Pivot): THREE.Matrix4 {
  const q = pivot.rotation ? new THREE.Quaternion(...pivot.rotation) : new THREE.Quaternion();
  return new THREE.Matrix4().compose(new THREE.Vector3(...pivot.at), q, new THREE.Vector3(1, 1, 1)).multiply(MAX_TO_THREE);
}
