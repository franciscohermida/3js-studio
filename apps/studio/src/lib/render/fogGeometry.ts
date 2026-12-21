// A Fog Volume's shape as a closed mesh in its object space, for the renderers that fill one with fog.
import * as THREE from "three";
import type { FogVolume } from "../lightView.ts";

/**
 * A box of fog stands on its base, the base sunk a hair below the pivot: a box set on a floor shares the floor's plane, and a ray
 * meeting the surface and the fog's edge at once came out bright on one side and noisy on the other.
 */
export function fogGeometry(fog: FogVolume): THREE.BufferGeometry {
  if (fog.shape === "sphere") return new THREE.SphereGeometry(Math.max(fog.radius, 1e-4), 32, 16);
  const sink = Math.max(fog.height * 1e-3, 1e-4);
  const height = Math.max(fog.height, 1e-4) + sink;
  return new THREE.BoxGeometry(Math.max(fog.width, 1e-4), Math.max(fog.length, 1e-4), height).translate(0, 0, height / 2 - sink);
}
