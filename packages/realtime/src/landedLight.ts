// A lamp as one of three's lights where it lands on something: its light on it a picture worked out from the lamp itself and from what the scene
// puts before it (lightPicture.ts), its shadows a shadow map's of the thing lit alone; and the same light on its way there, through its
// openings, as the volume the haze and the dust read (litAir.ts lightVolume).
//
// Everything is in the lamps' own space (Max's axes, metres), which `space` stands wherever it is.
import * as THREE from "three";
import { max, positionWorld, select, texture, uniform, vec4 } from "three/tsl";
import type { WebGPURenderer } from "three/webgpu";

import { isParallel, type Lamp, type LampAt, type Occluder } from "./lamps.ts";
import { lightPicture } from "./lightPicture.ts";
import { type LightVolume, lightVolume } from "./litAir.ts";
import { across, toThree } from "./place.ts";

export type Opening = { o: Occluder; at: THREE.Vector3[] };

/** Where a light lands: the middle of a plane facing it, the plane's axes, and the lit half-sizes along them (metres). */
export interface LitPlace {
  centre: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  half: [number, number];
}

export interface LandedLightOptions {
  lamp: Lamp;
  at: LampAt;
  /** Where its axis meets what it lights. */
  hit: THREE.Vector3;
  /** The openings between the lamp and there, where they stand. */
  openings: Opening[];
  /** The group what it lights is in, standing where the lamps' space stands: the light is added to it. */
  space: THREE.Object3D;
  /** How far from `hit` across the light there is anything for it to land on (m), and how far before and behind there what shadows it reaches. */
  within: number;
  deep: number;
}

export interface LandedLight {
  light: THREE.SpotLight | THREE.DirectionalLight;
  lit: LitPlace;
}

/**
 * A lamp as a light of three's: from its place for a rectangle or a Spot, parallel for a Direct light. Its picture is worked out coarsely over the
 * lamp's whole reach first, then finely where it lands, the light turned to look there. Its intensity starts at 0. Null where nothing of it lands.
 */
export async function landedLight(renderer: WebGPURenderer, o: LandedLightOptions): Promise<LandedLight | null> {
  const { lamp, at, openings, space } = o;
  const parallel = isParallel(lamp);
  const eye = at.centre;
  // How far off its axis a rectangle still sends 0.3 % of its light; a Spot's edge.
  const reach = lamp.kind === "spot" ? Math.acos(lamp.cone![1]) : Math.min(1.1, Math.acos(0.003 ** (1 / Math.max(lamp.n, 1))));
  let aim = at.facing.clone().normalize();
  let centre = o.hit.clone();
  const first = Math.min(o.within, parallel ? Math.max(lamp.cone![2], lamp.cone![3]) * 1.05 : Math.tan(reach) * eye.distanceTo(centre));
  const picture = (size: number, half: number) => {
    const { right, up } = across(aim);
    return lightPicture(renderer, { lamp, at, openings, centre, right: right.multiplyScalar(half), up: up.multiplyScalar(half), size });
  };
  /** The lit part's middle and half-sizes, of a picture `half` metres either way. */
  const placeOf = ([x0, y0, x1, y1]: [number, number, number, number], half: number): LitPlace => {
    const { right, up } = across(aim);
    return { centre: centre.clone().addScaledVector(right, ((x0 + x1) / 2) * half).addScaledVector(up, ((y0 + y1) / 2) * half), right, up, half: [((x1 - x0) / 2) * half, ((y1 - y0) / 2) * half] };
  };

  const coarse = await picture(256, first);
  coarse.texture.dispose();
  if (!coarse.lit) return null;
  const about = placeOf(coarse.lit, first);
  centre = about.centre;
  if (!parallel) aim = centre.clone().sub(eye).normalize();
  const half = Math.max(...about.half) * 1.1 + 0.01;
  const fine = await picture(1024, half);
  if (!fine.lit) return null;

  let light: THREE.SpotLight | THREE.DirectionalLight;
  if (parallel) {
    light = new THREE.DirectionalLight(lamp.color, 0);
    light.position.copy(toThree(centre.clone().addScaledVector(aim, -o.deep)));
    const c = light.shadow.camera as THREE.OrthographicCamera;
    [c.left, c.right, c.bottom, c.top, c.near, c.far] = [-half, half, -half, half, 0.1, 2 * o.deep];
    // Where a point of the world falls on the picture: across the plane, from its middle.
    const { right, up } = across(aim);
    const plane = new THREE.Matrix4().makeBasis(right.multiplyScalar(half), up.multiplyScalar(half), aim.clone()).setPosition(centre).premultiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
    const toPlane = uniform(new THREE.Matrix4()).onRenderUpdate((_, self) => void self.value.multiplyMatrices(space.matrixWorld, plane).invert());
    const color = uniform(new THREE.Color()).onRenderUpdate((_, self) => void self.value.copy(light.color).multiplyScalar(light.intensity));
    const q = toPlane.mul(vec4(positionWorld, 1)).xy;
    const inside = max(q.x.abs(), q.y.abs()).lessThan(1);
    (light as THREE.DirectionalLight & { colorNode?: unknown }).colorNode = color.mul(texture(fine.texture, q.mul(0.5).add(0.5)).r).mul(select(inside, 1, 0));
  } else {
    const D = eye.distanceTo(centre);
    light = new THREE.SpotLight(lamp.color, 0, 0, Math.atan(half / D), 0, 2);
    light.position.copy(toThree(eye));
    light.map = fine.texture;
    light.shadow.camera.near = Math.max(0.1, D - o.deep);
    light.shadow.camera.far = D + o.deep;
  }
  light.target.position.copy(toThree(centre));
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  light.shadow.bias = -0.0004;
  // What it lights shadows itself as softly as the lamp's size makes it 5 cm off, in the map's texels.
  const soft = parallel || lamp.kind === "spot" ? 0 : (Math.max(lamp.width, lamp.length) / eye.distanceTo(centre)) * 0.05;
  light.shadow.radius = Math.max(2, soft / ((2 * half) / 2048));
  space.add(light, light.target);
  return { light, lit: placeOf(fine.lit, half) };
}

/** The way a lamp's light falls to a point: along its axis for parallel rays, from its middle for the rest (one through an opening off its axis falls another way). */
export const wayTo = (lamp: Lamp, at: LampAt, there: THREE.Vector3): THREE.Vector3 => (isParallel(lamp) ? at.facing.clone() : there.clone().sub(at.centre)).normalize();

/**
 * The main lamp's light on its way to where it lands as a volume, a little wider than what is lit, from `from` metres down its way, past the last
 * opening. The openings are in it from here on, and the lamp is marked to be read by it: the haze, the water and the dust read this volume and
 * no longer test them.
 */
export async function lightOnItsWay(renderer: WebGPURenderer, o: { lamp: Lamp; at: LampAt; lit: LitPlace; openings: Opening[]; from: number }): Promise<LightVolume> {
  const { lamp, at, lit, openings, from } = o;
  const way = wayTo(lamp, at, lit.centre);
  const { right, up } = across(way);
  const volume = await lightVolume(renderer, { lamp, at, openings, centre: lit.centre, right: right.multiplyScalar(lit.half[0] * 1.12), up: up.multiplyScalar(lit.half[1] * 1.12), from });
  lamp.volume = true;
  for (const { o: opening } of openings) opening.inVolume = true;
  if ((lamp.kind ?? "rect") === "rect") {
    // The fog looks for it wide enough for the lit part and the lamp's own size either side of it.
    const wide = Math.hypot(...lit.half) + Math.max(lamp.width, lamp.length);
    lamp.through = { way: [way.x, way.y, way.z], cos: Math.cos(Math.atan(wide / lit.centre.distanceTo(at.centre))) };
  }
  return volume;
}

/** A lamp's light (W/m², its brightest channel) on a surface facing it, on the way to a point, `distance` metres from it. */
export function lightToward(lamp: Lamp, at: LampAt, there: THREE.Vector3, distance: number): number {
  const c = Math.max(at.radiance.r, at.radiance.g, at.radiance.b);
  if (isParallel(lamp)) return c;
  if (lamp.kind === "spot") return c / (distance * distance);
  const ct = there.clone().sub(at.centre).normalize().dot(at.facing.clone().normalize());
  return (c * lamp.width * lamp.length * ct * (1 - lamp.s + lamp.s * (lamp.n + 1) * ct ** lamp.n)) / (distance * distance);
}
