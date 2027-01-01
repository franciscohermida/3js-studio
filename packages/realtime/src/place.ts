// Where a thing stands on the ground, and the space of its own its lamps, its dust and its light are worked out in: Max's axes (metres, Z up),
// the thing at the origin, its own X along `yaw`. Moving it moves a number or two in the shaders and nothing that was worked out there. And the
// small sums everything that moves is made of.
import * as THREE from "three";

/** A place on the ground: Max's x and y (metres), and the turn of its own X from the world's (radians). */
export interface Place {
  x: number;
  y: number;
  yaw: number;
}

/** A point of a place's own ground, in the world's. */
export const toWorld = (p: Place, x: number, y: number): [number, number] => [p.x + x * Math.cos(p.yaw) - y * Math.sin(p.yaw), p.y + x * Math.sin(p.yaw) + y * Math.cos(p.yaw)];

/** A point of the world's ground, in a place's own. */
export function toPlace(p: Place, x: number, y: number): [number, number] {
  const [dx, dy] = [x - p.x, y - p.y];
  const [c, s] = [Math.cos(p.yaw), Math.sin(p.yaw)];
  return [dx * c + dy * s, -dx * s + dy * c];
}

/** A point of a place's own space in three's world (Y up). */
export function placePoint(p: Place, x: number, y: number, z: number): [number, number, number] {
  const [wx, wy] = toWorld(p, x, y);
  return [wx, z, -wy];
}

/** 0 at `a`, 1 at `b` (either way round), eased between. */
export const smooth = (a: number, b: number, x: number): number => {
  const q = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return q * q * (3 - 2 * q);
};

/** An angle as the shortest turn, −π to π. */
export const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Max's point in a space to three's, and back. */
export const toThree = (v: THREE.Vector3): THREE.Vector3 => new THREE.Vector3(v.x, v.z, -v.y);
export const toMax = (v: THREE.Vector3): THREE.Vector3 => new THREE.Vector3(v.x, -v.z, v.y);

/** An axis across a way and the one at right angles to both, as three's cameras have them, Max's Z up. */
export function across(way: THREE.Vector3): { right: THREE.Vector3; up: THREE.Vector3 } {
  const right = way.clone().cross(new THREE.Vector3(0, 0, 1)).normalize();
  return { right, up: right.clone().cross(way).normalize() };
}
