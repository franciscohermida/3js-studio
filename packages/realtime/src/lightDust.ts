// The dust in a lamp's light on its way to where it lands: a shaft of air along that light, wider than it, so that every mote of it is lit by the
// lamp through whatever the scene puts in its way and the shaft's own bounds lie in the dark. The motes near the eye are drawn (dustSprites.ts); past
// where one could be seen by itself they are haze, as bright as they would have been together (litAir.ts `specks`), so walking up to the light
// turns its haze into motes.
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";

import { DustSprites } from "./dustSprites.ts";
import { isParallel, type Lamp, type LampAt, type LampTable } from "./lamps.ts";
import { lightToward, type LitPlace, wayTo } from "./landedLight.ts";
import type { LightVolume, LitAir } from "./litAir.ts";
import type { Place } from "./place.ts";

export interface LightDustSettings {
  /** How many times wider than the lit place the shaft of air is, and how far up the light from there it goes (m). */
  wide: number;
  up: number;
  /** The share of the shaft's half over which it thins to none: across, toward its top, and toward where the light lands (what stands there closes it: hardly any). */
  soft: [number, number, number];
  /** Motes a litre, before they gather into drifts. */
  litre: number;
  /** A lit mote's radiance over what it catches, how much brighter a flake's flash is, how much a mote sends on ahead, how unlike each other they are (DustSprites). */
  level: number;
  glint: number;
  forward: number;
  uneven: number;
  /** Every mote is drawn within the first (m); fewer with distance, so they get no denser on the screen; none from the second: past there the shaft is haze. */
  specks: [number, number];
}

export class LightDust {
  readonly dust: DustSprites;
  readonly #air: LitAir;
  /** From a mote toward the lamp. */
  readonly #toward: THREE.Vector3;
  /** The lamp's light where its volume begins (W/m²): what the motes too far to be drawn scatter, thinning from there by itself. */
  readonly #caught: number;

  /** `lampTable`: the scene's lamps as a texture (lampTexture.ts, or the water's); `volume`: this lamp's light through its openings, or none. */
  constructor(renderer: WebGPURenderer, lampTable: THREE.Texture, air: LitAir, light: { lamp: Lamp; at: LampAt; lit: LitPlace; volume: LightVolume | null }, settings: LightDustSettings) {
    const { lamp, at, lit, volume } = light;
    const S = settings;
    const way = wayTo(lamp, at, lit.centre);
    // Never up to the lamp itself.
    const long = Math.min(S.up, Math.max(1, isParallel(lamp) ? S.up : at.centre.distanceTo(lit.centre) - 0.3));
    // A little past where the light lands, so the air there isn't the shaft's thin end.
    const centre = lit.centre.clone().addScaledVector(way, -(long / 2 - 0.3));
    const size = new THREE.Vector3(long, 2 * lit.half[0] * S.wide, 2 * lit.half[1] * S.wide);
    this.dust = new DustSprites(renderer, lampTable, air, { centre, axes: [way.clone(), lit.right, lit.up], size, soft: S.soft, settings: { per_litre: S.litre }, level: S.level, glint: S.glint, forward: S.forward, uneven: S.uneven, specks: S.specks });
    this.#air = air;
    air.specks.value.w = lit.centre.z + long * -way.z;
    this.#toward = way.negate();
    this.#caught = volume ? lightToward(lamp, at, lit.centre, volume.near) : 0;
  }

  /**
   * The dust at `time` (s), the lamps' space at `place`, lit by the table's first `rows` lamps, seen by `eye` (the lamps' space). `level`: how much of
   * it there is to see, 0 for none (nothing is worked out); `lit`: how far up its lamp's light is (0 to 1), for its haze.
   */
  update(time: number, place: Place, table: Pick<LampTable, "occluders">, rows: number, eye: THREE.Vector3, level: number, lit: number): void {
    const { dust } = this;
    this.#air.specks.value.z = level * lit * dust.scatter * dust.gain * this.#caught;
    dust.update(time, place, { rows, occStart: table.occluders[0], occCount: table.occluders[1] }, eye, this.#toward, level);
  }
}
