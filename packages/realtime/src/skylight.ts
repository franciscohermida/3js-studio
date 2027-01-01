// Light from high above into the dark: through one uneven opening in the rock (rockOpening.ts), down a haze it shows itself in, onto one place. The
// opening is the brightest thing there is, half lost in its own light; below it a few uneven streaks run together into one soft shaft that thins
// away with no end to see; and one strand of it may go on down, to where a lamp's light lands (landedLight.ts), so the shaft and that light are one.
// None of the rest reaches the ground: there is no pool under it.
//
// It is a lamp of the table (`lamps`) that lights nothing but the haze, whose shape and haze the air holds (litAir.ts makeBeam): the fog of the
// picture (postProcess.ts), the water that mirrors it (waterSurface.ts) and the motes in it (dustSprites.ts) all read that. It is given in a place's own
// space (place.ts), so moving the place moves it, and nothing is worked out again.
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";

import type { Lamp, LampAt } from "./lamps.ts";
import type { LitAir } from "./litAir.ts";
import { type Place, placePoint } from "./place.ts";

/** Metres unless said. */
export interface SkylightSettings {
  /** How high the opening is, how far its rim is from its middle, about, and which opening (any whole number: each has its own outline). */
  top: number;
  radius: number;
  opening: number;
  /** How far behind the opening its light comes from, so it fans out below; and how wide what it comes from is: the opening's shape is clear just under it and softens as fast as that. */
  source: number;
  size: number;
  /** How bright it is (W/sr on its axis, of its colour). */
  peak: number;
  /** The haze it shows in: how deep under the opening it goes, thinning away, and how many times thicker it is than the fog there. */
  haze: { depth: number; gain: number };
  /**
   * The opening itself: how much more haze there is just under it, over how many metres down that goes; and the halo round it of light scattered many
   * times, how strong and how wide across its heart, thinning smoothly with no edge.
   */
  glow: { near: number; over: number; halo: number; wide: number };
  /** The strand's share of the light. */
  strand: number;
  /** It drifts between 0.85 and 1 of its brightness, over about this long (s). */
  drift: number;
}

export const SKYLIGHT: SkylightSettings = { top: 23.5, radius: 1.8, opening: 14, source: 18, size: 0.4, peak: 15000, haze: { depth: 19.5, gain: 20 }, glow: { near: 2.6, over: 1.9, halo: 0.55, wide: 2.1 }, strand: 0.6, drift: 9 };

export interface SkylightFrame {
  /** How bright, 0 (nothing drawn) to 1. */
  level: number;
  /** Seconds, and a number of its own (0 to 1), for its drift. */
  time: number;
  seed: number;
  /**
   * The strand that falls through the main lamp's opening (its light volume, litAir.ts): how far to look for it round where it lands (m), and how much
   * of it goes on below the haze to there (0 to 1). Left out where there is no such lamp.
   */
  strand?: { wide: number; reach: number };
}

export class Skylight {
  readonly settings: SkylightSettings;
  /** Where its light comes down to and the way it falls (unit), in the place's own space. */
  readonly foot: THREE.Vector3;
  readonly way: THREE.Vector3;
  readonly #lamp: Lamp;

  constructor(settings: SkylightSettings, { foot, way, color }: { foot: THREE.Vector3; way: THREE.Vector3; color: THREE.Color }) {
    this.settings = settings;
    this.foot = foot.clone();
    this.way = way.clone();
    this.#lamp = {
      pass: "w",
      name: "Skylight",
      color: color.clone(),
      intensity: 1,
      width: 1,
      length: 1,
      // Even every way it goes: what it passes through gives it its shape.
      n: 1,
      s: 0,
      invisible: true,
      // Seen only in the haze it lights, and that mirrored by the water.
      reflections: false,
      doubleSided: false,
      diffuse: 0,
      specular: 0,
      scatters: true,
    };
  }

  /** The point of its axis at a height. */
  #axisAt(z: number): THREE.Vector3 {
    return this.foot.clone().addScaledVector(this.way, (z - this.foot.z) / this.way.z);
  }

  /** Its opening, its light and its haze, worked out into the air: once, and again after a setting of its shape has changed. */
  async make(renderer: WebGPURenderer, air: LitAir): Promise<void> {
    const S = this.settings;
    await air.makeBeam(renderer, { at: this.#axisAt(S.top), way: this.way, source: S.source, size: S.size, radius: S.radius, opening: S.opening, depth: S.haze.depth, long: S.top / -this.way.z, glow: S.glow });
  }

  /** It this frame, for the lamp table (lamps.ts packLamps): all of it, and its strand. */
  lamps({ level, time, seed, strand }: SkylightFrame): { lamp: Lamp; at: LampAt }[] {
    const S = this.settings;
    if (level <= 0.001) return [];
    const lamp = this.#lamp;
    const facing = this.way.clone().normalize();
    const side = new THREE.Vector3(0, 0, 1).cross(facing).normalize();
    const up = facing.clone().cross(side).normalize();
    const top = this.#axisAt(S.top);
    const centre = top.clone().addScaledVector(facing, -S.source);
    const t = time / S.drift;
    const drift = 0.85 + 0.15 * (0.6 * Math.sin(t * 2.1 + seed * 40) + 0.4 * Math.sin(t * 3.7 + seed * 68));
    // A source a metre square: its radiance is its light on the axis.
    const at = (share: number): LampAt => ({ centre, u: side.clone().multiplyScalar(0.5), v: up.clone().multiplyScalar(0.5), facing, radiance: lamp.color.clone().multiplyScalar(S.peak * level * drift * share) });
    /** The narrow part of it the fog looks for it in: `wide` metres either way, `far` from its source. */
    const through = (wide: number, far: number) => ({ way: [facing.x, facing.y, facing.z] as [number, number, number], cos: Math.cos(Math.atan(wide / far)) });
    const haze = { ...S.haze, above: centre.z - top.z, reach: 0 };
    const all = { lamp: { ...lamp, haze, through: through(S.radius * 1.75, S.source) }, at: at(1) };
    if (!strand) return [all];
    return [all, { lamp: { ...lamp, name: "Strand", volume: true, haze: { ...haze, reach: strand.reach }, through: through(strand.wide, this.foot.distanceTo(centre)) }, at: at(S.strand) }];
  }

  /** Whether any of it is in a camera's frame, straight or mirrored in the ground, the place standing at `place`. */
  inView(camera: THREE.PerspectiveCamera, place: Place): boolean {
    const S = this.settings;
    for (let z = 0; z <= S.top; z += 1.5) {
      const p = this.#axisAt(z);
      const [x, , y] = placePoint(place, p.x, p.y, 0);
      for (const h of [z, -z]) {
        const eye = new THREE.Vector3(x, h, y).applyMatrix4(camera.matrixWorldInverse);
        if (eye.z > -0.05) continue;
        // As wide as it has fanned out there, softness and all, and the halo round the opening.
        const fan = 1 + Math.max(0, (S.top - z) / -this.way.z) / S.source;
        const wide = (S.radius * 1.4 * fan + 3 * S.glow.wide * Math.exp((z - S.top) / 3)) / (-eye.z * Math.tan(((camera.fov * Math.PI) / 180) / 2));
        const at = eye.applyMatrix4(camera.projectionMatrix);
        if (Math.abs(at.x) < 1 + wide / camera.aspect && Math.abs(at.y) < 1 + wide) return true;
      }
    }
    return false;
  }
}
