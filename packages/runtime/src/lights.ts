// The scene's lights as three.js's, where three has one that costs a game what it expects: an Omni and a Sphere as a
// PointLight, a Spot, a Direct. The rest (area lights, a dome, a sun with its sky) are the game's to light with.
import { baseObjectOf, directCone, lightTypeOf, type SceneDocument, type Value } from "@3js-studio/scene";
import * as THREE from "three";

export interface MadeLight {
  light: THREE.Light;
  /** Sets one of its settings, undefined for as a light without it is; false for one that isn't followed. */
  set(name: string, value: Value | undefined): boolean;
  /** Its node hidden or shown. */
  show(on: boolean): void;
}

/** A light in its object's space (it shines down −Z, as the document's do), its strength for metres, `metres` in a unit of its lengths; null for a kind that isn't made. */
export function lightFor(type: string, given: Record<string, Value>, metres = 1): MadeLight | null {
  const params: Record<string, Value> = { ...given };
  const num = (name: string, otherwise: number) => (typeof params[name] === "number" ? (params[name] as number) : otherwise);
  const kind = lightTypeOf(type);
  let light: THREE.PointLight | THREE.SpotLight | THREE.DirectionalLight;
  let strength = () => num("intensity", 1);
  if (kind === "omniLight") light = new THREE.PointLight();
  else if (kind === "sphereLight") {
    light = new THREE.PointLight();
    strength = () => num("intensity", 1) * Math.PI * (num("radius", 0) * metres) ** 2;
  } else if (kind === "spotLight") {
    const falloff = THREE.MathUtils.degToRad(Math.max(num("falloff", 45), 0.5));
    const hotspot = THREE.MathUtils.degToRad(Math.min(num("hotspot", 43), num("falloff", 45)));
    light = new THREE.SpotLight(0xffffff, 1, 0, falloff / 2, 1 - hotspot / falloff);
  } else if (kind === "directLight" && !directCone(params)) light = new THREE.DirectionalLight();
  else return null;
  if (!(light instanceof THREE.PointLight)) {
    light.position.set(0, 0, 0);
    light.target.position.set(0, 0, -1);
    light.add(light.target);
  }
  let shown = true;
  // Off is no strength, not invisible: a light that leaves or joins the scene has every material's shader built again,
  // which stops the game as it is switched.
  const refresh = () => {
    light.color.set(typeof params.color === "string" ? params.color : "#ffffff");
    light.intensity = shown && params.enabled !== false ? strength() : 0;
  };
  refresh();
  return {
    light,
    set(name, value) {
      if (!LIGHT_SETTINGS.has(name)) return false;
      if (value === undefined) delete params[name];
      else params[name] = value;
      refresh();
      return true;
    },
    show(on) {
      shown = on;
      refresh();
    },
  };
}

/** What an input may change on a light as it runs. */
export const LIGHT_SETTINGS = new Set(["enabled", "color", "intensity", "radius"]);
/** The light an object is, itself or as a Reference of one. */
export const lightOf = (doc: SceneDocument, object: string | null | undefined) => {
  const base = object ? baseObjectOf(doc, object)?.base : undefined;
  return base?.kind === "light" ? base : null;
};
