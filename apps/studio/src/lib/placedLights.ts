// The lights a placed scene brings (`lightsWherePlaced`), as the views draw them: under the node that places it, so they go where it goes, and with no
// icons, since they are picked and set in their own scene. One that is off or hidden in there stays, at no strength: three makes every material anew
// for another set of lights.
import type { Id } from "@3js-studio/scene";
import * as THREE from "three";

import type { PlacedLight } from "./cookPool.ts";
import { lightAlone } from "./lightView.ts";

export interface LightNow extends PlacedLight {
  /** Whether it is shown in its own scene. */
  shown: boolean;
}

/** What a light is made with: the rest of its settings change on the light that is there. */
const madeWith = ({ type, params: { color: _c, intensity: _i, radius: _r, enabled: _e, ...rest } }: LightNow) => JSON.stringify([type, rest]);

export class PlacedLights {
  readonly group = new THREE.Group();
  readonly #lights = new Map<string, { light: THREE.Light; madeWith: string; now: LightNow }>();

  /** `node`: the one that places the scene. */
  constructor(readonly node: Id) {
    this.group.name = "placed lights";
    this.group.userData = { helper: true, studioId: node };
  }

  /** Those that shine, as sceneView's `lights` has the scene's own. */
  get shining(): LightNow[] {
    return [...this.#lights.values()].flatMap(({ now }) => (now.shown && now.params.enabled !== false ? [now] : []));
  }

  /** The lights as they are now; whether any came or went. `exposure`: what the views scale the scene's light by. */
  set(lights: readonly LightNow[], metresPerUnit: number, exposure: number): boolean {
    let changed = false;
    const gone = new Set(this.#lights.keys());
    for (const now of lights) {
      gone.delete(now.id);
      const fresh = lightAlone(now.type, now.params, metresPerUnit);
      if (!fresh) continue;
      const kind = madeWith(now);
      let held = this.#lights.get(now.id);
      if (held?.madeWith !== kind) {
        if (held) this.#drop(now.id);
        this.#lights.set(now.id, (held = { light: fresh, madeWith: kind, now }));
        fresh.matrixAutoUpdate = false;
        fresh.traverse((o) => Object.assign(o.userData, { helper: true, studioId: this.node, lightId: now.id }));
        this.group.add(fresh);
        changed = true;
      }
      held.now = now;
      const { light } = held;
      const strength = now.shown && now.params.enabled !== false ? fresh.intensity : 0;
      if (light !== fresh) {
        light.color.copy(fresh.color);
        light.userData.area = fresh.userData.area;
        if (light instanceof THREE.RectAreaLight && fresh instanceof THREE.RectAreaLight) [light.width, light.height] = [fresh.width, fresh.height];
        fresh.dispose();
      }
      // Its own strength, which the renders read, and as the views' exposure has it.
      light.userData.unexposed = strength;
      light.intensity = strength * exposure;
      light.matrix.fromArray(now.matrix);
      light.matrixWorldNeedsUpdate = true;
    }
    for (const id of gone) this.#drop(id);
    if (this.group.parent) this.group.updateWorldMatrix(true, true);
    return changed || gone.size > 0;
  }

  /** The lights at other settings for one draw; what puts them back. */
  pose(lights: readonly LightNow[], metresPerUnit: number, exposure: number): () => void {
    const rest = [...this.#lights.values()].map((h) => h.now);
    this.set(lights, metresPerUnit, exposure);
    return () => void this.set(rest, metresPerUnit, exposure);
  }

  #drop(id: string) {
    const held = this.#lights.get(id);
    held?.light.removeFromParent();
    held?.light.dispose();
    this.#lights.delete(id);
  }
  dispose(): void {
    for (const id of [...this.#lights.keys()]) this.#drop(id);
    this.group.removeFromParent();
  }
}

const listeners = new Set<() => void>();
/** Runs when lights of placed scenes have come or gone. */
export const onPlacedLights = (listener: () => void): void => void listeners.add(listener);
export const saidPlacedLights = (): void => listeners.forEach((listener) => listener());

/** The light an object is, or is part of: a placed scene's by its own id, one of the open scene by its node's. */
export const placedLightId = (o: THREE.Object3D): string | undefined => o.userData.lightId as string | undefined;
