// The lights the Create panel makes, as Max lists them: area lights in the manner of V-Ray's
// (Plane, Disc, Sphere, Dome) and Max's Standard lights (Omni, Free Spot, Free Direct). A light is an
// object like a primitive, its settings in `params`, so instancing, the Modify panel and undo treat
// it the same way. In its object space (Max's, Z up) an area, spot or direct light shines down its
// −Z, as one created in the Top view points down in Max.
//
// Intensity is in boa-ray's units, which are V-Ray's defaults: an area light's (and the dome's)
// radiance multiplier ("image" units), an omni's or spot's radiant intensity (irradiance I / d² at
// d metres), a direct light's irradiance. Colours are #rrggbb.
import { cameraSpec } from "./cameras.ts";
import { type PrimitiveParameter, type PrimitiveSpec, primitiveSpec } from "./primitives.ts";
import { helperSpec } from "./helpers.ts";
import { shapeSpec } from "./shapes.ts";

const length = (name: string, label: string, def: number): PrimitiveParameter => ({ name, label, kind: "number", unit: "length", default: def, min: 0 });
const number = (name: string, label: string, def: number, min = 0, max?: number, hint?: string): PrimitiveParameter => ({ name, label, kind: "number", default: def, min, ...(max !== undefined && { max }), ...(hint && { hint }) });
const flag = (name: string, label: string, def: boolean, hint?: string): PrimitiveParameter => ({ name, label, kind: "boolean", default: def, ...(hint && { hint }) });
// A lamp's bulb lights the room the lamp stands in; one that is only the lamp's own scene's (to see it by while it is made) is left out of it.
const placedToo = flag("placed", "Light Where Placed", true, "Lights the scenes this one is placed in too. Off keeps it to its own scene: a light to work by, or one the place has its own light for");
const color = (def = "#ffffff"): PrimitiveParameter => ({ name: "color", label: "Color", kind: "color", default: def });
const common = (intensity: number, hint: string): PrimitiveParameter[] => [flag("enabled", "On", true), color(), number("intensity", "Multiplier", intensity, 0, undefined, hint)];
// Its part in a light bake (bake.ts, bakesDirect). Not on a Dome: an environment is always baked.
const bakedLight: PrimitiveParameter = { name: "bakedLight", label: "Baked Light", kind: "choice", choices: ["auto", "baked", "live"], default: "auto", hint: "In a lightmap: auto goes by the recipe; baked has this light's own light in it, for a light that stays as it is; live keeps it out, for one that moves or switches. Its bounced light is baked either way" };
// V-Ray's Directional: a plane or disc narrowed towards the way it faces, as a grid on a softbox, its light the same in all.
const directional = [number("directional", "Directional", 0, 0, 1, "Narrows the light towards the way it faces, as a grid on a softbox, its total unchanged: 0 spreads evenly. boa-ray renders it; the views and the GPU tracers don't"), number("directionalStrength", "Directional Strength", 0.9, 0, 1, "How much of the light Directional narrows")];
// V-Ray's Affect Diffuse, Specular and Reflections, the first two as amounts (its contributions): a light that fills a surface
// without a streak in its shine, or one that only glints.
const affects = [
  number("affectDiffuse", "Affect Diffuse", 1, 0, undefined, "How much of the light falls on surfaces' own colour: 0 leaves only its shine. boa-ray renders it; the views and the GPU tracers don't"),
  number("affectSpecular", "Affect Specular", 1, 0, undefined, "How much of the light shows as shine: 0 lights a surface without a highlight or a streak on it. boa-ray renders it; the views and the GPU tracers don't"),
];
const affectReflections = flag("affectReflections", "Affect Reflections", true, "Whether the light's own shape is seen in mirrors and water. Off hides it from mirror reflections in boa-ray (rectangle, sphere and mesh lights; glossy highlights stay, as in V-Ray) and in real time");
// Max's Light Cone on a Direct light: parallel rays in a round or rectangular shaft, full inside Hotspot and fading to nothing at Falloff.
const lightCone: PrimitiveParameter[] = [
  { ...length("hotspot", "Hotspot/Beam", 43), hint: "The radius (a rectangle's half-width) its full light reaches" },
  { ...length("falloff", "Falloff/Field", 45), hint: "The radius (a rectangle's half-width) its light ends at, fading out from the hotspot" },
  { name: "coneShape", label: "Shape", kind: "choice", choices: ["circle", "rectangle"], default: "circle", hint: "The shaft across: round, or a rectangle, as light through a window" },
  number("aspect", "Aspect", 1, 0.001, 100, "A rectangle's width over its height: Hotspot and Falloff are half its width"),
  flag("overshoot", "Overshoot", false, "Lights the whole world along its direction instead of only its cone"),
];
const area = [flag("doubleSided", "Double-sided", false, "Shines from both faces"), flag("invisible", "Invisible", false, "Lights the scene without being seen by the camera")];

export const lightSpecs: readonly PrimitiveSpec[] = [
  { type: "planeLight", label: "Plane", steps: ["base"], parameters: [...common(10, "Radiance multiplier (image units)"), length("width", "Width", 0), length("length", "Length", 0), ...directional, ...area, ...affects, affectReflections, bakedLight, placedToo] },
  { type: "discLight", label: "Disc", steps: ["radius"], parameters: [...common(10, "Radiance multiplier (image units)"), length("radius", "Radius", 0), ...directional, ...area, ...affects, affectReflections, bakedLight, placedToo] },
  { type: "sphereLight", label: "Sphere", steps: ["radius"], parameters: [...common(10, "Radiance multiplier (image units)"), length("radius", "Radius", 0), flag("invisible", "Invisible", false), ...affects, affectReflections, bakedLight, placedToo] },
  { type: "domeLight", label: "Dome", steps: ["point"], parameters: [...common(1, "Environment brightness"), { name: "image", label: "Image", kind: "asset", default: "", hint: "An HDR, EXR or other image wrapped around the scene" }, { ...number("horizontalRotation", "Horiz. Rotation", 0, -360, 360, "Turns the image about the vertical, as V-Ray's bitmap does: where its lights fall and what reflections show"), unit: "degrees" }] },
  { type: "omniLight", label: "Omni", steps: ["point"], parameters: [...common(20, "Radiant intensity: I / d² at d metres"), ...affects, bakedLight, placedToo] },
  { type: "spotLight", label: "Free Spot", steps: ["point"], parameters: [...common(20, "Radiant intensity: I / d² at d metres"), { ...number("hotspot", "Hotspot/Beam", 43, 0.5, 179), unit: "degrees" }, { ...number("falloff", "Falloff/Field", 45, 0.5, 179), unit: "degrees" }, ...affects, bakedLight, placedToo] },
  { type: "directLight", label: "Free Direct", steps: ["point"], parameters: [...common(3, "Irradiance along its direction"), ...lightCone, ...affects, bakedLight, placedToo] },
  // V-Ray's VRaySun with its VRaySky (Max's Sun Positioner with Physical Sun & Sky), as one light: where it points
  // sets the sun's height, colour and the sky's light, which the views and every tracer get alike (@3js-studio/renderers/sky).
  {
    type: "sunLight",
    label: "Sun & Sky",
    steps: ["point"],
    parameters: [
      flag("enabled", "On", true),
      color(),
      number("intensity", "Multiplier", 3, 0, undefined, "The sun's irradiance overhead, as a Free Direct's; lower suns are dimmer and warmer"),
      number("turbidity", "Turbidity", 2.5, 1.7, 10, "Haze: 2 a clear day, 5 a hazy one, 10 a smoggy one"),
      flag("sky", "Sky", true, "The sky's light and the ground below the horizon, as the environment"),
      number("skyIntensity", "Sky Multiplier", 1, 0, undefined, "The sky's light against the sun's: 1 as a clear day has it"),
      { ...bakedLight, hint: `${bakedLight.hint}. The sky is always baked` },
    ],
  },
  { type: "targetSpot", label: "Target Spot", steps: ["aim"], parameters: [...common(20, "Radiant intensity: I / d² at d metres"), { ...number("hotspot", "Hotspot/Beam", 43, 0.5, 179), unit: "degrees" }, { ...number("falloff", "Falloff/Field", 45, 0.5, 179), unit: "degrees" }, ...affects, bakedLight, placedToo] },
  { type: "targetDirect", label: "Target Direct", steps: ["aim"], parameters: [...common(3, "Irradiance along its direction"), ...lightCone, ...affects, bakedLight, placedToo] },
  { type: "iesLight", label: "Free Light", steps: ["point"], parameters: [...common(1, "Multiplies the photometric web's candela"), { name: "ies", label: "Web File", kind: "asset", default: "", hint: "An .ies file: how the fixture spreads its light" }, bakedLight, placedToo] },
];

export const lightSpec = (type: string): PrimitiveSpec | undefined => lightSpecs.find((l) => l.type === type);

export function lightDefaults(type: string): Record<string, number | boolean | string> {
  return Object.fromEntries((lightSpec(type)?.parameters ?? []).map((p) => [p.name, p.default]));
}

/** What the Create panel makes for a type: a primitive, a light or a camera. */
export const objectSpec = (type: string): PrimitiveSpec | undefined => primitiveSpec(type) ?? lightSpec(type) ?? cameraSpec(type) ?? shapeSpec(type) ?? helperSpec(type);
export const isLightType = (type: string): boolean => !!lightSpec(type);
/** A Target Spot or Direct is a Spot or Direct aiming at a target: what its document record says it is. */
export const lightTypeOf = (type: string): string => ({ targetSpot: "spotLight", targetDirect: "directLight" })[type] ?? type;

/**
 * Whether a light lights the scenes its own is placed in, at any depth, as well as its own. A Dome and a Sun & Sky never do: they are a scene's
 * surroundings, and the scene it is placed in has its own.
 */
export const lightsWherePlaced = (type: string, params: Record<string, unknown>): boolean => type !== "domeLight" && type !== "sunLight" && params.placed !== false;

/** A light's settings with its lengths (a rectangle's sides, a radius, a cone's beam) `times` as long: taken into another unit. */
export function lightScaled<T>(type: string, params: Record<string, T>, times: number): Record<string, T> {
  if (times === 1) return params;
  const out = { ...params };
  for (const p of lightSpec(type)?.parameters ?? []) if (p.unit === "length" && typeof out[p.name] === "number") out[p.name] = ((out[p.name] as number) * times) as T;
  return out;
}

/** A Direct light's shaft across, in its own space (it shines down −Z): half-sizes along X and Y, full inside `hot`, nothing past `fall`. */
export interface DirectCone {
  shape: "circle" | "rectangle";
  hot: [number, number];
  fall: [number, number];
}

/**
 * A Direct light's Light Cone, or null where it lights the whole world (Overshoot). A record without the setting is one saved before the
 * cone, which lit the whole world: it still does. Hotspot is never wider than Falloff. Sizes and edge as Max's Direct light goes into a
 * .vrscene (LightDirectMax): Hotspot and Falloff are radii, a rectangle's half-width and over Aspect its half-height; between
 * them the light goes from 1 to 0 in a straight line, a rectangle's two sides multiplied, through a smoothstep.
 */
export function directCone(p: Record<string, unknown>): DirectCone | null {
  if (p.overshoot !== false) return null;
  const n = (k: string, d: number) => (typeof p[k] === "number" && Number.isFinite(p[k]) ? Math.max(p[k] as number, 0) : d);
  const fall = n("falloff", 45);
  const hot = Math.min(n("hotspot", 43), fall);
  if (p.coneShape !== "rectangle") return { shape: "circle", hot: [hot, hot], fall: [fall, fall] };
  const aspect = Math.max(n("aspect", 1), 1e-3);
  return { shape: "rectangle", hot: [hot, hot / aspect], fall: [fall, fall / aspect] };
}
