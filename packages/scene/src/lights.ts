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
const color = (def = "#ffffff"): PrimitiveParameter => ({ name: "color", label: "Color", kind: "color", default: def });
const common = (intensity: number, hint: string): PrimitiveParameter[] => [flag("enabled", "On", true), color(), number("intensity", "Multiplier", intensity, 0, undefined, hint)];
const area = [flag("doubleSided", "Double-sided", false, "Shines from both faces"), flag("invisible", "Invisible", false, "Lights the scene without being seen by the camera")];

export const lightSpecs: readonly PrimitiveSpec[] = [
  { type: "planeLight", label: "Plane", steps: ["base"], parameters: [...common(10, "Radiance multiplier (image units)"), length("width", "Width", 0), length("length", "Length", 0), ...area] },
  { type: "discLight", label: "Disc", steps: ["radius"], parameters: [...common(10, "Radiance multiplier (image units)"), length("radius", "Radius", 0), ...area] },
  { type: "sphereLight", label: "Sphere", steps: ["radius"], parameters: [...common(10, "Radiance multiplier (image units)"), length("radius", "Radius", 0), flag("invisible", "Invisible", false)] },
  { type: "domeLight", label: "Dome", steps: ["point"], parameters: [...common(1, "Environment brightness"), { name: "image", label: "Image", kind: "asset", default: "", hint: "An HDR, EXR or other image wrapped around the scene" }, { ...number("horizontalRotation", "Horiz. Rotation", 0, -360, 360, "Turns the image about the vertical, as V-Ray's bitmap does: where its lights fall and what reflections show"), unit: "degrees" }] },
  { type: "omniLight", label: "Omni", steps: ["point"], parameters: [...common(20, "Radiant intensity: I / d² at d metres")] },
  { type: "spotLight", label: "Free Spot", steps: ["point"], parameters: [...common(20, "Radiant intensity: I / d² at d metres"), { ...number("hotspot", "Hotspot/Beam", 43, 0.5, 179), unit: "degrees" }, { ...number("falloff", "Falloff/Field", 45, 0.5, 179), unit: "degrees" }] },
  { type: "directLight", label: "Free Direct", steps: ["point"], parameters: [...common(3, "Irradiance along its direction")] },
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
    ],
  },
  { type: "targetSpot", label: "Target Spot", steps: ["aim"], parameters: [...common(20, "Radiant intensity: I / d² at d metres"), { ...number("hotspot", "Hotspot/Beam", 43, 0.5, 179), unit: "degrees" }, { ...number("falloff", "Falloff/Field", 45, 0.5, 179), unit: "degrees" }] },
  { type: "targetDirect", label: "Target Direct", steps: ["aim"], parameters: [...common(3, "Irradiance along its direction")] },
  { type: "iesLight", label: "Free Light", steps: ["point"], parameters: [...common(1, "Multiplies the photometric web's candela"), { name: "ies", label: "Web File", kind: "asset", default: "", hint: "An .ies file: how the fixture spreads its light" }] },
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
