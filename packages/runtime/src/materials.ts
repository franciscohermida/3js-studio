// A material's settings as three.js's physical material holds them, in each family's own names (OpenPBR's, Max's
// Physical Material's, V-Ray's): what an input can change on a material every frame, whoever made it. The settings
// that need the material built again (a map, a coat's own index) aren't here, and an input that drives one is said.
import type { MaterialRecord, Value } from "@3js-studio/scene";
import * as THREE from "three";

/** Sets one of a material's settings; `params` are the settings it has now, kept up here, for those that show only together. */
type Wear = (material: THREE.MeshPhysicalMaterial, value: Value, params: Record<string, Value>) => void;
const colour = (name: "color" | "emissive" | "specularColor" | "sheenColor"): Wear => (m, v) => void m[name]?.set(String(v));
const number = (name: "roughness" | "metalness" | "emissiveIntensity" | "clearcoatRoughness"): Wear => (m, v) => void (m[name] = Number(v));
/** three takes an index from 1 to 2.333. */
const ior: Wear = (m, v) => void (m.ior = Math.min(Math.max(Number(v), 1), 2.333));
/** One whose being there at all is part of the shader: built again only as it comes or goes. */
const layer = (name: "transmission" | "clearcoat"): Wear => (m, v) => {
  if (m[name] > 0 !== Number(v) > 0) m.needsUpdate = true;
  m[name] = Number(v);
};
const opacity: Wear = (m, v) => {
  m.opacity = Number(v);
  if (m.transparent !== m.opacity < 1) {
    m.transparent = m.opacity < 1;
    m.needsUpdate = true;
  }
};
/** A base colour by its weight; a map wired into the colour stands in for it, so only the weight shows there. */
const weighted = (base: string, weight: string): Wear => (m, _, p) => void m.color.set(m.map ? "#ffffff" : String(p[base] ?? "#cccccc")).multiplyScalar(Number(p[weight] ?? 1));
/** OpenPBR's base and transmission, as packages/materials draws them: what passes through is tinted by its own colour, not the base's. */
const openPBRBase: Wear = (m, v, p) => {
  weighted("base_color", "base_weight")(m, v, p);
  const through = Number(p.transmission_weight ?? 0);
  layer("transmission")(m, through, p);
  const depth = Number(p.transmission_depth ?? 0);
  m.thickness = through > 0 && !p.geometry_thin_walled ? depth || 1 : 0;
  if (through > 0) m.color.lerp(new THREE.Color(depth > 0 ? "#ffffff" : String(p.transmission_color ?? "#ffffff")), Math.min(1, through));
};

const SETTINGS: Record<string, Record<string, Wear>> = {
  openPBR: {
    base_color: openPBRBase,
    base_weight: openPBRBase,
    base_metalness: number("metalness"),
    specular_roughness: number("roughness"),
    specular_color: colour("specularColor"),
    specular_ior: ior,
    coat_roughness: number("clearcoatRoughness"),
    transmission_weight: openPBRBase,
    transmission_color: openPBRBase,
    emission_color: colour("emissive"),
    emission_luminance: number("emissiveIntensity"),
    geometry_opacity: opacity,
  },
  physical: { baseColor: weighted("baseColor", "baseWeight"), baseWeight: weighted("baseColor", "baseWeight"), roughness: number("roughness"), metalness: number("metalness"), ior, transparency: layer("transmission"), emitColor: colour("emissive"), emission: number("emissiveIntensity") },
  vrayMtl: {
    diffuse: colour("color"),
    reflection_glossiness: (m, v) => void (m.roughness = 1 - Number(v)),
    reflection_metalness: number("metalness"),
    reflection_ior: ior,
    coat_amount: layer("clearcoat"),
    selfIllumination: colour("emissive"),
    selfIllumination_multiplier: number("emissiveIntensity"),
  },
};

/** What sets one setting of a material, or null where three has nothing that changes with it alone. */
export const wearer = (record: MaterialRecord, setting: string): Wear | null => {
  const wear = Object.hasOwn(SETTINGS, record.type) && Object.hasOwn(SETTINGS[record.type]!, setting) ? SETTINGS[record.type]![setting]! : null;
  return wear && ((material, value, params) => (((params[setting] = value), wear)(material, value, params)));
};

/** A material from its record's plain settings, for a game that gives none: no maps, no layers (`@3js-studio/materials` draws those). */
export function plainMaterial(record: MaterialRecord): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({ name: record.name, side: THREE.DoubleSide });
  const params = { ...record.params };
  for (const [name, value] of Object.entries(record.params)) wearer(record, name)?.(material, value, params);
  return material;
}
