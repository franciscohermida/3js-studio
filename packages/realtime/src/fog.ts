// The fog a frame is seen through, as everything that shows it is told: each pixel's own ray (postProcess.ts) and the rays the water mirrors
// (waterSurface.ts). It is worked out in the lamps' own space, wherever that stands (place.ts).
import * as THREE from "three";
import type { Place } from "./place.ts";

export interface FogFrame {
  /** A light in the fog: its place in the lamps' space and its intensity (W/sr, linear RGB; none for black). */
  light: THREE.Vector3;
  intensity: THREE.Color;
  /** The fog's extinction (a metre) and anisotropy, even through all space. */
  sigma: number;
  g: number;
  /** The table's occluders that stop the light: the first row and how many. */
  occ: [number, number];
  /** Whether lamps of the table scatter in it (lamps.ts `scatters`): the rays are marched while they do, or while the light is on. */
  lamps: boolean;
  /** How far a ray is marched at most (m). */
  reach: number;
  eye: FogEye;
}

/** The camera in the lamps' space: its place there, what takes its view directions there, and its lens. */
export interface FogEye {
  at: THREE.Vector3;
  turn: THREE.Matrix4;
  projectionInverse: THREE.Matrix4;
}

/** The eye as the camera stands now: its matrix is worked out here, since one just moved keeps the last frame's until something draws with it. */
export function fogEye(place: Place, camera: THREE.Camera): FogEye {
  camera.updateMatrixWorld();
  const { x, y, z } = camera.position;
  const turn = new THREE.Matrix4().makeRotationZ(-place.yaw).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  return {
    at: new THREE.Vector3(x - place.x, -z - place.y, y).applyMatrix4(new THREE.Matrix4().makeRotationZ(-place.yaw)),
    turn: turn.multiply(new THREE.Matrix4().extractRotation(camera.matrixWorld)),
    projectionInverse: camera.projectionMatrixInverse,
  };
}

/** Whether a frame's fog shows any light at all, so its rays need marching. */
export const fogIsLit = (f: FogFrame): boolean => f.lamps || Math.max(f.intensity.r, f.intensity.g, f.intensity.b) > 1e-6;
