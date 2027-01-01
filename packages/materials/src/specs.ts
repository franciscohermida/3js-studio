// What the Material Editor offers, as Max's Material/Map Browser lists it, in parallel families that live together in
// one scene: Max's own (Physical Material, Multi/Sub-Object; Bitmap, Checker, Noise, Gradient, Falloff, Mix, Color
// Correction, Output, RGB Tint, Cellular, Normal Bump, Vertex Color), V-Ray's (VRayMtl; VRayColor, VRayDirt,
// VRayNormalMap, VRayUserColor, VRayUserScalar, VRayBitmap) and MaterialX's (geompropvalue, the Attribute map). Each
// keeps its own class and settings, in Max's names, units and defaults, and is translated where it is needed: the views
// (nodes.ts, three's TSL), MuTracer (through three's material), V-Ray scenes (vrscene.ts) and Back to Max
// (backToMax.ts, from `maxClass` and each setting's `maxProp`). A setting marked `map` has a slot a map can be
// wired into (Max's map buttons beside a swatch or a number); a Multi/Sub-Object's slots take materials, one for each
// material ID. A map setting whose slot has no value of its own (Mix's mask) is `kind: "slot"`.
import { inputsOf, MATERIALX_MAPS } from "./materialx.ts";
import { CODE_MAP_DEFAULT, codeInputs, type Params, wiresKept } from "@3js-studio/scene";

export interface SettingSpec {
  name: string;
  label: string;
  kind: "color" | "number" | "asset" | "choice" | "text" | "boolean" | "slot";
  choices?: readonly string[];
  default: string | number;
  min?: number;
  max?: number;
  step?: number;
  /** A slot a map can feed. */
  map?: boolean;
  group: string;
  /** Its MAXScript property, when not its name (an Output's `rgbLevel` is `.output.RGB_Level`). */
  maxProp?: string;
  /** The MAXScript property of the map in its slot, when it isn't `${maxProp ?? name}_map` or one the class names. */
  maxMap?: string;
  /** Not a plain property of Max's map (a Noise's Source and offsets are its XYZ generator's, a Camera Map's camera is a node): Back to Max doesn't write it with the others. */
  notInMax?: boolean;
  /** A text of many lines (a Code Map's function): a box rather than a line. */
  multiline?: boolean;
  /** A number whose range is only what it starts with: a drag keeps to it, a value typed or set may be past it (a Code Map's input nobody gave a range). */
  loose?: boolean;
  /** A wire kept for an input the function doesn't take now (`keptSlots`). */
  kept?: boolean;
}

export interface MaterialSpec {
  type: string;
  label: string;
  /** "material" or "map": where the browser lists it and what it can be wired into. */
  category: "material" | "map";
  settings: SettingSpec[];
  /** Whose it is, as the browser groups them. */
  family?: "Max" | "V-Ray" | "MaterialX";
  /** Its MAXScript class, for Back to Max. */
  maxClass?: string;
}

const c = (name: string, label: string, def: string, group: string, extra: Partial<SettingSpec> = {}): SettingSpec => ({ name, label, kind: "color", default: def, group, ...extra });
const n = (name: string, label: string, def: number, group: string, extra: Partial<SettingSpec> = {}): SettingSpec => ({ name, label, kind: "number", default: def, step: 0.05, group, ...extra });
const slot = (name: string, label: string, group: string, extra: Partial<SettingSpec> = {}): SettingSpec => ({ name, label, kind: "slot", default: 0, map: true, group, ...extra });

/**
 * A 3D map's Coordinates (Max's XYZ generator): Source, and the offsets added before its Size divides. Max keeps them on the
 * map's generator, not the map, so Back to Max leaves them out. `from` is a new one's Source.
 */
const XYZ = (from: "Explicit Map Channel" | "Object XYZ"): SettingSpec[] => [
  { name: "coords", label: "Source", kind: "choice", choices: ["Explicit Map Channel", "Object XYZ", "World XYZ"], default: from, group: "Coordinates", notInMax: true },
  { name: "offsetX", label: "Offset X", kind: "number", default: 0, step: 1, group: "Coordinates", notInMax: true },
  { name: "offsetY", label: "Offset Y", kind: "number", default: 0, step: 1, group: "Coordinates", notInMax: true },
  { name: "offsetZ", label: "Offset Z", kind: "number", default: 0, step: 1, group: "Coordinates", notInMax: true },
];

/**
 * A 2D map's Coordinates (Max's UV generator): Mapping on the UVs or planar from the object's or the world's X and Y (Max's
 * axes, one repeat a scene unit at Tiling 1), then Offset and Tiling about the middle as Max places a map:
 * u' = (u − U Offset − 0.5) × U Tiling + 0.5. Planar, it repeats outside 0..1, as V-Ray's planar world mapping wraps.
 */
const PLANAR: SettingSpec[] = [
  { name: "coords", label: "Mapping", kind: "choice", choices: ["Explicit Map Channel", "Planar from Object XYZ", "Planar from World XYZ"], default: "Explicit Map Channel", group: "Coordinates", notInMax: true },
  { name: "uOffset", label: "U Offset", kind: "number", default: 0, step: 0.1, group: "Coordinates", notInMax: true },
  { name: "vOffset", label: "V Offset", kind: "number", default: 0, step: 0.1, group: "Coordinates", notInMax: true },
  { name: "uTiling", label: "U Tiling", kind: "number", default: 1, step: 0.1, group: "Coordinates" },
  { name: "vTiling", label: "V Tiling", kind: "number", default: 1, step: 0.1, group: "Coordinates" },
];

/** Gradient Ramp's flags: as many as V-Ray's ramp takes on boa-ray's GPU. */
export const RAMP_FLAGS = 7;
const RAMP_DEFAULTS: [number, string][] = [[0, "#000000"], [50, "#808080"], [100, "#ffffff"]];
/** Gradient Ramp's shapes, in MAXScript's order (Gradient_Type), which is V-Ray's `gradient_type`. */
export const RAMP_TYPES = ["4 Corner", "Box", "Diagonal", "Lighting", "Linear", "Mapped", "Normal", "Pong", "Radial", "Spiral", "Sweep", "Tartan"] as const;

/** Max's own maps beyond the first four, and V-Ray's: settings and slots under their MAXScript names. */
const MORE_MAPS: MaterialSpec[] = [
  {
    // Max's Camera Map Per Pixel: its Texture (a Bitmap wired in) projected from a camera onto what wears it, the frame
    // shaped as the image; outside the frame, behind the camera or turned further from it than Angle Threshold, the
    // Outside colour. For a painting or a photo of a place, laid on its ground and walls from the camera it was made for.
    // ZBuffer Mask keeps it off what the camera can't see (projectorDepth.ts), off by default as in Max. Max reads the depth from
    // a file rendered beforehand (its `zbuffer`); here it is drawn from the scene, so Back to Max says one is to be rendered.
    // Max's map has no Outside colour. Its properties: MAXScript Help, "Camera_Map_Per_Pixel : textureMap".
    // The views and their bakes only: the renderers don't draw this map.
    type: "cameraMap",
    label: "Camera Map Per Pixel",
    family: "Max",
    maxClass: "Camera_Map_Per_Pixel",
    category: "map",
    settings: [
      { name: "camera", label: "Camera", kind: "text", default: "", group: "Camera Map Per Pixel", notInMax: true },
      slot("texture", "Texture", "Camera Map Per Pixel", { maxMap: "texture" }),
      n("angleThreshold", "Angle Threshold", 90, "Camera Map Per Pixel", { min: 0, max: 90, step: 1 }),
      { name: "useZBuffer", label: "ZBuffer Mask", kind: "boolean", default: 0, group: "Camera Map Per Pixel" },
      n("zFudge", "ZFudge", 1, "Camera Map Per Pixel", { min: 0.001, max: 10, step: 0.001, maxProp: "ZFudge" }),
      c("outside", "Outside", "#808080", "Camera Map Per Pixel", { map: true, notInMax: true }),
    ],
  },
  {
    type: "falloff",
    label: "Falloff",
    family: "Max",
    maxClass: "Falloff",
    category: "map",
    settings: [
      c("color1", "Front", "#000000", "Falloff Parameters", { map: true, maxMap: "map1" }),
      c("color2", "Side", "#ffffff", "Falloff Parameters", { map: true, maxMap: "map2" }),
      { name: "type", label: "Falloff Type", kind: "choice", choices: ["Towards / Away", "Perpendicular / Parallel", "Fresnel"], default: "Perpendicular / Parallel", group: "Falloff Parameters" },
      n("ior", "Index of Refraction", 1.6, "Falloff Parameters", { min: 1, max: 10, step: 0.01 }),
    ],
  },
  {
    type: "mix",
    label: "Mix",
    family: "Max",
    maxClass: "Mix",
    category: "map",
    settings: [
      c("color1", "Color #1", "#000000", "Mix Parameters", { map: true, maxMap: "map1" }),
      c("color2", "Color #2", "#ffffff", "Mix Parameters", { map: true, maxMap: "map2" }),
      n("mixAmount", "Mix Amount", 0, "Mix Parameters", { min: 0, max: 100, step: 1, map: true, maxMap: "mask" }),
    ],
  },
  {
    type: "colorCorrection",
    label: "Color Correction",
    family: "Max",
    maxClass: "Color_Correction",
    category: "map",
    settings: [
      c("color", "Color", "#808080", "Basic Parameters", { map: true, maxMap: "map" }),
      n("hueShift", "Hue Shift", 0, "Color", { min: -180, max: 180, step: 1 }),
      n("saturation", "Saturation", 0, "Color", { min: -100, max: 100, step: 1 }),
      n("brightness", "Brightness", 0, "Lightness", { min: -100, max: 100, step: 1 }),
      n("contrast", "Contrast", 0, "Lightness", { min: -100, max: 100, step: 1 }),
    ],
  },
  {
    type: "output",
    label: "Output",
    family: "Max",
    maxClass: "Output",
    category: "map",
    settings: [
      slot("map1", "Map", "Output Parameters"),
      n("rgbLevel", "RGB Level", 1, "Output", { maxProp: "output.RGB_Level", min: 0, step: 0.05 }),
      n("rgbOffset", "RGB Offset", 0, "Output", { maxProp: "output.RGB_Offset", step: 0.05 }),
      n("outputAmount", "Output Amount", 1, "Output", { maxProp: "output.Output_Amount", min: 0, step: 0.05 }),
      { name: "invert", label: "Invert", kind: "boolean", default: 0, group: "Output", maxProp: "output.invert" },
    ],
  },
  {
    type: "rgbTint",
    label: "RGB Tint",
    family: "Max",
    maxClass: "RGB_Tint",
    category: "map",
    settings: [
      slot("map1", "Map", "Tint Parameters"),
      c("red", "R", "#ff0000", "Tint Parameters"),
      c("green", "G", "#00ff00", "Tint Parameters"),
      c("blue", "B", "#0000ff", "Tint Parameters"),
    ],
  },
  {
    type: "cellular",
    label: "Cellular",
    family: "Max",
    maxClass: "Cellular",
    category: "map",
    settings: [
      c("cellColor", "Cell Color", "#ffffff", "Cell Color", { map: true, maxMap: "cellmap" }),
      c("divColor1", "Division Colors #1", "#808080", "Division Colors", { map: true, maxMap: "divmap1" }),
      c("divColor2", "Division Colors #2", "#000000", "Division Colors", { map: true, maxMap: "divmap2" }),
      { name: "type", label: "Cell Type", kind: "choice", choices: ["Circular", "Chips"], default: "Circular", group: "Cell Characteristics" },
      { name: "fractal", label: "Fractal", kind: "boolean", default: 0, group: "Cell Characteristics" },
      n("iterations", "Iterations", 3, "Cell Characteristics", { min: 1, max: 8, step: 1 }),
      n("roughness", "Roughness", 0, "Cell Characteristics", { min: 0, max: 1, step: 0.05 }),
      n("size", "Size", 5, "Cell Characteristics", { min: 0.001, step: 0.5 }),
      n("spread", "Spread", 0.5, "Cell Characteristics", { min: 0, max: 1, step: 0.05 }),
      n("low", "Low", 0, "Thresholds", { min: 0, max: 1, maxProp: "lowThresh" }),
      n("mid", "Mid", 0.5, "Thresholds", { min: 0, max: 1, maxProp: "midThresh" }),
      n("high", "High", 1, "Thresholds", { min: 0, max: 1, maxProp: "highThresh" }),
      // Through space in the object's own (Max's default for its 3D maps), as the views drew Cellular before it had a Source.
      ...XYZ("Object XYZ"),
    ],
  },
  {
    // Max's Smoke: turbulence over its Iterations, raised to Exponent, between its two colours, as V-Ray's TexSmoke
    // (boa-ray's version: the same character, not the same pattern). A 3D map: Object XYZ as Max's.
    type: "smoke",
    label: "Smoke",
    family: "Max",
    maxClass: "Smoke",
    category: "map",
    settings: [
      n("size", "Size", 40, "Smoke Parameters", { min: 0.001, step: 1 }),
      n("phase", "Phase", 0, "Smoke Parameters", { step: 0.1 }),
      n("iterations", "# Iterations", 5, "Smoke Parameters", { min: 1, max: 20, step: 1 }),
      n("exponent", "Exponent", 1.5, "Smoke Parameters", { min: 0.001, step: 0.1 }),
      c("color1", "Color #1", "#000000", "Smoke Parameters", { map: true, maxMap: "map1" }),
      c("color2", "Color #2", "#ffffff", "Smoke Parameters", { map: true, maxMap: "map2" }),
      ...XYZ("Object XYZ"),
    ],
  },
  {
    // Max's Gradient Ramp: colours at flags along a shape, as V-Ray's TexGradRamp. Flags 1 to Flags in use, each a place (0
    // to 100, as Max's ramp shows it) and a colour that takes a map; Max keeps them on the ramp's own flag list, so Back
    // to Max leaves them out. Interpolation is the whole ramp's, as Max's is.
    type: "gradientRamp",
    label: "Gradient Ramp",
    family: "Max",
    maxClass: "Gradient_Ramp",
    category: "map",
    settings: [
      { name: "gradientType", label: "Gradient Type", kind: "choice", choices: RAMP_TYPES, default: "Linear", group: "Gradient Ramp Parameters", maxProp: "Gradient_Type" },
      { name: "interpolation", label: "Interpolation", kind: "choice", choices: ["Custom", "Ease In", "Ease In Out", "Ease Out", "Linear", "Solid"], default: "Linear", group: "Gradient Ramp Parameters", maxProp: "Interpolation" },
      n("flags", "Flags", RAMP_DEFAULTS.length, "Gradient Ramp Parameters", { min: 2, max: RAMP_FLAGS, step: 1, notInMax: true }),
      ...Array.from({ length: RAMP_FLAGS }, (_, k) => {
        const [at, colour] = RAMP_DEFAULTS[k] ?? [100, "#ffffff"];
        return [
          n(`flag${k + 1}Pos`, `Flag ${k + 1} Position`, at, "Flags", { min: 0, max: 100, step: 1, notInMax: true }),
          c(`flag${k + 1}Color`, `Flag ${k + 1} Color`, colour, "Flags", { map: true, notInMax: true }),
        ];
      }).flat(),
      ...PLANAR,
    ],
  },
  {
    type: "normalBump",
    label: "Normal Bump",
    family: "Max",
    maxClass: "Normal_Bump",
    category: "map",
    settings: [
      slot("normal_map", "Normal", "Parameters", { maxMap: "normal_map" }),
      n("mult_spin", "Normal Amount", 1, "Parameters", { min: 0, max: 10, step: 0.05 }),
    ],
  },
  {
    type: "vertexColor",
    label: "Vertex Color",
    family: "Max",
    maxClass: "Vertex_Color",
    category: "map",
    settings: [],
  },
  {
    type: "vrayColor",
    label: "VRayColor",
    family: "V-Ray",
    maxClass: "VRayColor",
    category: "map",
    settings: [c("color", "Color", "#808080", "Parameters"), n("rgb_multiplier", "RGB Multiplier", 1, "Parameters", { min: 0, step: 0.05 })],
  },
  {
    type: "vrayDirt",
    label: "VRayDirt",
    family: "V-Ray",
    maxClass: "VRayDirt",
    category: "map",
    settings: [
      n("radius", "Radius", 0.1, "Parameters", { min: 0, step: 0.01 }),
      c("occluded_color", "Occluded Color", "#000000", "Parameters", { map: true, maxMap: "texmap_occluded_color" }),
      c("unoccluded_color", "Unoccluded Color", "#ffffff", "Parameters", { map: true, maxMap: "texmap_unoccluded_color" }),
      n("falloff", "Falloff", 0, "Parameters", { min: 0, max: 1, step: 0.05 }),
    ],
  },
  {
    type: "vrayNormalMap",
    label: "VRayNormalMap",
    family: "V-Ray",
    maxClass: "VRayNormalMap",
    category: "map",
    settings: [
      slot("normal_map", "Normal Map", "Parameters", { maxMap: "normal_map" }),
      n("normal_map_multiplier", "Normal Multiplier", 1, "Parameters", { min: 0, step: 0.05 }),
    ],
  },
  {
    type: "vrayUserColor",
    label: "VRayUserColor",
    family: "V-Ray",
    maxClass: "VRayUserColor",
    category: "map",
    settings: [{ name: "attribute_name", label: "Attribute", kind: "text", default: "", group: "Parameters" }, c("default_color", "Default Color", "#808080", "Parameters")],
  },
  {
    type: "vrayUserScalar",
    label: "VRayUserScalar",
    family: "V-Ray",
    maxClass: "VRayUserScalar",
    category: "map",
    settings: [{ name: "attribute_name", label: "Attribute", kind: "text", default: "", group: "Parameters" }, n("default_value", "Default Value", 0, "Parameters")],
  },
  {
    type: "vrayBitmap",
    label: "VRayBitmap",
    family: "V-Ray",
    maxClass: "VRayBitmap",
    category: "map",
    settings: [
      { name: "asset", label: "Bitmap", kind: "asset", default: "", group: "Bitmap Parameters", maxProp: "HDRIMapName" },
      n("uTiling", "U Tiling", 1, "Coordinates", { maxProp: "coords.U_Tiling", step: 0.1 }),
      n("vTiling", "V Tiling", 1, "Coordinates", { maxProp: "coords.V_Tiling", step: 0.1 }),
      n("uOffset", "U Offset", 0, "Coordinates", { maxProp: "coords.U_Offset", step: 0.01 }),
      n("vOffset", "V Offset", 0, "Coordinates", { maxProp: "coords.V_Offset", step: 0.01 }),
      n("angle", "W Angle", 0, "Coordinates", { maxProp: "coords.W_Angle" }),
    ],
  },
  {
    // The Code Map (codeMap.ts): one WGSL function. Its other settings are its function's own inputs (`settingsFor`).
    type: "code",
    label: "Code Map",
    category: "map",
    settings: [
      { name: "code", label: "Code (WGSL)", kind: "text", multiline: true, default: CODE_MAP_DEFAULT, group: "Code" },
    ],
  },
];

/** V-Ray's material, under its MAXScript names; each map slot its `texmap_` property. */
const VRAY_MTL: MaterialSpec = {
  type: "vrayMtl",
  label: "VRayMtl",
  family: "V-Ray",
  maxClass: "VRayMtl",
  category: "material",
  settings: [
    c("diffuse", "Diffuse", "#808080", "Diffuse", { map: true, maxMap: "texmap_diffuse" }),
    n("diffuse_roughness", "Roughness", 0, "Diffuse", { min: 0, max: 1 }),
    c("reflection", "Reflect", "#000000", "Reflection", { map: true, maxMap: "texmap_reflection" }),
    n("reflection_glossiness", "Glossiness", 1, "Reflection", { min: 0, max: 1, map: true, maxMap: "texmap_reflectionGlossiness" }),
    n("reflection_ior", "Fresnel IOR", 1.6, "Reflection", { min: 1, max: 100, step: 0.01 }),
    n("reflection_metalness", "Metalness", 0, "Reflection", { min: 0, max: 1, map: true, maxMap: "texmap_metalness" }),
    c("refraction", "Refract", "#000000", "Refraction", { map: true, maxMap: "texmap_refraction" }),
    n("refraction_glossiness", "Glossiness", 1, "Refraction", { min: 0, max: 1, map: true, maxMap: "texmap_refractionGlossiness" }),
    n("refraction_ior", "IOR", 1.6, "Refraction", { min: 1, max: 100, step: 0.01 }),
    c("refraction_fogColor", "Fog Color", "#ffffff", "Refraction"),
    n("refraction_fogMult", "Fog Multiplier", 1, "Refraction", { min: 0, step: 0.05 }),
    n("coat_amount", "Coat Amount", 0, "Coat", { min: 0, max: 1, map: true, maxMap: "texmap_coat_amount" }),
    c("coat_color", "Coat Color", "#ffffff", "Coat"),
    n("coat_glossiness", "Coat Glossiness", 1, "Coat", { min: 0, max: 1 }),
    n("coat_ior", "Coat IOR", 1.6, "Coat", { min: 1, max: 100, step: 0.01 }),
    c("sheen_color", "Sheen Color", "#000000", "Sheen", { map: true, maxMap: "texmap_sheen" }),
    n("sheen_glossiness", "Sheen Glossiness", 0.8, "Sheen", { min: 0, max: 1 }),
    c("selfIllumination", "Self-Illumination", "#000000", "Self-Illumination", { map: true, maxMap: "texmap_self_illumination" }),
    n("selfIllumination_multiplier", "Multiplier", 1, "Self-Illumination", { min: 0, step: 0.1 }),
    n("texmap_bump_multiplier", "Bump", 30, "Maps", { min: -1000, max: 1000, step: 1, map: true, maxMap: "texmap_bump" }),
    n("texmap_opacity_multiplier", "Opacity", 100, "Maps", { min: 0, max: 100, step: 1, map: true, maxMap: "texmap_opacity" }),
  ],
};

const FIRST: MaterialSpec[] = [
  {
    type: "multi",
    label: "Multi/Sub-Object",
    category: "material",
    settings: [{ name: "count", label: "Number of Materials", kind: "number", default: 4, min: 1, max: 100, step: 5, group: "Multi/Sub-Object Basic Parameters" }],
  },
  {
    type: "noise",
    label: "Noise",
    category: "map",
    settings: [
      // Max's Noise: a 3D map. Through space (Object XYZ, World XYZ) the views draw it as boa-ray does V-Ray's TexNoiseMax
      // (packages/materials nodes.ts), and a Fog Volume's Density Map exports it so; on the UVs (Explicit Map Channel) the
      // views draw a tile of it, which renders take as an image. A new one is on the UVs, unlike Max's (Object XYZ): a
      // surface's renders in the page take a map only as an image so far, and through space they would show it flat. Noise
      // Type is Fractal by default, unlike Max's Regular: a Noise made before it drew its Levels, and one that leaves it out
      // (a script's) reads as that.
      { name: "noiseType", label: "Noise Type", kind: "choice", choices: ["Regular", "Fractal", "Turbulence"], default: "Fractal", group: "Noise Parameters", maxProp: "type" },
      { name: "color1", label: "Color #1", kind: "color", default: "#000000", group: "Noise Parameters", map: true },
      { name: "color2", label: "Color #2", kind: "color", default: "#ffffff", group: "Noise Parameters", map: true },
      { name: "size", label: "Size", kind: "number", default: 25, min: 0.001, step: 5, group: "Noise Parameters" },
      { name: "high", label: "High", kind: "number", default: 1, min: 0, max: 1, step: 0.05, group: "Noise Parameters", maxProp: "thresholdHigh" },
      { name: "low", label: "Low", kind: "number", default: 0, min: 0, max: 1, step: 0.05, group: "Noise Parameters", maxProp: "thresholdLow" },
      { name: "levels", label: "Levels", kind: "number", default: 3, min: 1, max: 10, step: 5, group: "Noise Parameters" },
      { name: "phase", label: "Phase", kind: "number", default: 0, step: 5, group: "Noise Parameters" },
      { name: "coords", label: "Source", kind: "choice", choices: ["Explicit Map Channel", "Object XYZ", "World XYZ"], default: "Explicit Map Channel", group: "Coordinates", notInMax: true },
      { name: "offsetX", label: "Offset X", kind: "number", default: 0, step: 1, group: "Coordinates", notInMax: true },
      { name: "offsetY", label: "Offset Y", kind: "number", default: 0, step: 1, group: "Coordinates", notInMax: true },
      { name: "offsetZ", label: "Offset Z", kind: "number", default: 0, step: 1, group: "Coordinates", notInMax: true },
      { name: "uTiling", label: "U Tiling", kind: "number", default: 1, step: 0.1, group: "Coordinates" },
      { name: "vTiling", label: "V Tiling", kind: "number", default: 1, step: 0.1, group: "Coordinates" },
    ],
  },
  {
    // MaterialX's geompropvalue (Blender's Attribute node, Houdini's bound attribute): a value the geometry carries.
    type: "geompropvalue",
    label: "Attribute",
    category: "map",
    settings: [
      { name: "geomprop", label: "Attribute", kind: "text", default: "", group: "Attribute Parameters" },
      { name: "low", label: "From", kind: "number", default: 0, step: 0.05, group: "Attribute Parameters" },
      { name: "high", label: "To", kind: "number", default: 1, step: 0.05, group: "Attribute Parameters" },
      { name: "color1", label: "Color at From", kind: "color", default: "#000000", group: "Attribute Parameters" },
      { name: "color2", label: "Color at To", kind: "color", default: "#ffffff", group: "Attribute Parameters" },
    ],
  },
  {
    type: "gradient",
    label: "Gradient",
    category: "map",
    settings: [
      { name: "color1", label: "Color #1", kind: "color", default: "#000000", group: "Gradient Parameters", map: true },
      { name: "color2", label: "Color #2", kind: "color", default: "#808080", group: "Gradient Parameters", map: true },
      { name: "color3", label: "Color #3", kind: "color", default: "#ffffff", group: "Gradient Parameters", map: true },
      { name: "center", label: "Color 2 Position", kind: "number", default: 0.5, min: 0, max: 1, step: 0.05, group: "Gradient Parameters" },
      { name: "gradientType", label: "Gradient Type", kind: "choice", choices: ["Linear", "Radial"], default: "Linear", group: "Gradient Parameters" },
      ...PLANAR,
    ],
  },
  {
    type: "physical",
    label: "Physical Material",
    category: "material",
    settings: [
      {
        name: "baseColor",
        label: "Base Color",
        kind: "color",
        default: "#808080",
        map: true,
        group: "Basic Parameters",
      },
      {
        name: "baseWeight",
        label: "Base Weight",
        kind: "number",
        default: 1,
        min: 0,
        max: 1,
        step: 0.05,
        group: "Basic Parameters",
      },
      {
        name: "roughness",
        label: "Roughness",
        kind: "number",
        default: 0,
        min: 0,
        max: 1,
        step: 0.05,
        map: true,
        group: "Basic Parameters",
      },
      {
        name: "metalness",
        label: "Metalness",
        kind: "number",
        default: 0,
        min: 0,
        max: 1,
        step: 0.05,
        map: true,
        group: "Basic Parameters",
      },
      {
        name: "ior",
        label: "IOR",
        kind: "number",
        default: 1.52,
        min: 0.1,
        max: 50,
        step: 0.01,
        group: "Basic Parameters",
      },
      {
        name: "transparency",
        label: "Transparency",
        kind: "number",
        default: 0,
        min: 0,
        max: 1,
        step: 0.05,
        group: "Basic Parameters",
      },
      {
        name: "emission",
        label: "Emission",
        kind: "number",
        default: 0,
        min: 0,
        max: 100,
        step: 0.1,
        group: "Basic Parameters",
      },
      {
        name: "emitColor",
        label: "Emission Color",
        kind: "color",
        default: "#ffffff",
        map: true,
        group: "Basic Parameters",
      },
      {
        name: "bump",
        label: "Bump Map",
        kind: "number",
        default: 0.3,
        min: -10,
        max: 10,
        step: 0.05,
        map: true,
        group: "Special Maps",
      },
      {
        name: "cutout",
        label: "Cutout",
        kind: "number",
        default: 1,
        min: 0,
        max: 1,
        step: 0.05,
        map: true,
        group: "Special Maps",
      },
    ],
  },
  {
    type: "bitmap",
    label: "Bitmap",
    category: "map",
    settings: [
      { name: "asset", label: "Bitmap", kind: "asset", default: "", group: "Bitmap Parameters" },
      // A file by its path, read when no asset is given: under the open asset's host folder (a game's own image, which
      // every tab, boa-ray and the game itself read; an asset key lives in one browser), else the project folder (a .max file's).
      { name: "path", label: "File", kind: "text", default: "", group: "Bitmap Parameters" },
      {
        name: "uOffset",
        label: "U Offset",
        kind: "number",
        default: 0,
        step: 0.01,
        group: "Coordinates",
      },
      {
        name: "vOffset",
        label: "V Offset",
        kind: "number",
        default: 0,
        step: 0.01,
        group: "Coordinates",
      },
      {
        name: "uTiling",
        label: "U Tiling",
        kind: "number",
        default: 1,
        step: 0.1,
        group: "Coordinates",
      },
      {
        name: "vTiling",
        label: "V Tiling",
        kind: "number",
        default: 1,
        step: 0.1,
        group: "Coordinates",
      },
      {
        name: "angle",
        label: "W Angle",
        kind: "number",
        default: 0,
        step: 1,
        group: "Coordinates",
      },
      // Max's Tile checkboxes: off, the image shows once and black beyond it (a screen's picture on glass larger than it).
      { name: "uTile", label: "U Tile", kind: "boolean", default: 1, group: "Coordinates" },
      { name: "vTile", label: "V Tile", kind: "boolean", default: 1, group: "Coordinates" },
      // Ours, not Max's: the picture in overlapping patches, each moved at random, so it doesn't repeat as a grid (breakUp.ts), and how
      // far each may turn, in degrees (0 keeps a direction: planks, brushed metal).
      { name: "breakUpTiling", label: "Break Up Tiling", kind: "boolean", default: 0, group: "Coordinates", notInMax: true },
      { name: "patchTurn", label: "Patch Turn", kind: "number", default: 0, min: 0, max: 180, step: 5, group: "Coordinates", notInMax: true },
      // Max's Bitmap Coordinates' Map Channel: which UVs it reads (a baked texture its bake's, on 2).
      { name: "mapChannel", label: "Map Channel", kind: "number", default: 1, step: 1, group: "Coordinates" },
    ],
  },
  {
    type: "checker",
    label: "Checker",
    category: "map",
    settings: [
      {
        name: "color1",
        label: "Color #1",
        kind: "color",
        default: "#000000",
        group: "Checker Parameters",
      },
      {
        name: "color2",
        label: "Color #2",
        kind: "color",
        default: "#ffffff",
        group: "Checker Parameters",
      },
      {
        name: "uTiling",
        label: "U Tiling",
        kind: "number",
        default: 1,
        step: 0.1,
        group: "Coordinates",
      },
      {
        name: "vTiling",
        label: "V Tiling",
        kind: "number",
        default: 1,
        step: 0.1,
        group: "Coordinates",
      },
    ],
  },
];

/** MAXScript names of the first types' settings where ours differ: [property, map property]. */
const FIRST_MAX: Record<string, Record<string, [string, string?]>> = {
  physical: {
    baseColor: ["base_color", "base_color_map"],
    baseWeight: ["base_weight"],
    roughness: ["roughness", "roughness_map"],
    metalness: ["metalness", "metalness_map"],
    ior: ["trans_ior"],
    transparency: ["transparency"],
    emission: ["emission"],
    emitColor: ["emit_color", "emit_color_map"],
    bump: ["bump_map_amt", "bump_map"],
    cutout: ["cutout_map_amt", "cutout_map"],
  },
  gradient: { center: ["color2Pos"], color1: ["color1", "map1"], color2: ["color2", "map2"], color3: ["color3", "map3"] },
  noise: { color1: ["color1", "map1"], color2: ["color2", "map2"] },
  checker: { color1: ["color1", "map1"], color2: ["color2", "map2"] },
};

const CLASSES: Record<string, [MaterialSpec["family"], string]> = {
  multi: ["Max", "Multimaterial"],
  physical: ["Max", "PhysicalMaterial"],
  bitmap: ["Max", "Bitmaptexture"],
  checker: ["Max", "Checker"],
  noise: ["Max", "Noise"],
  gradient: ["Max", "Gradient"],
  geompropvalue: ["MaterialX", ""],
};
/**
 * OpenPBR Surface (OpenPBR 1.1, MaterialX's `open_pbr_surface`): its inputs under MaterialX's own names, so a record
 * is the node's inputs as they are, a `.mtlx` reads into it and writes out of it unchanged, and open-formats' `.max`
 * reader hands Physical, VRayMtl and Max's own OpenPBR Material over in the same names (`MaterialInfo.openpbr`). Every
 * renderer takes it whole: the views as three's physical material (as three's MaterialX loader maps it), MuTracer as
 * its own OpenPBR material, boa-ray as VRayMtl in V-Ray 7's OpenPBR mode. Its defaults are the specification's.
 * Back to Max writes it as Max's own OpenPBR Material (2025 and later), whose properties are these names and a map's
 * slot `<name>_map` (read from Max 2027, 2026-12-08); its two differences are written in backToMax.ts (`OPENPBR_MAX`).
 */
const OPENPBR: MaterialSpec = {
  type: "openPBR",
  label: "OpenPBR Surface",
  category: "material",
  family: "MaterialX",
  maxClass: "OpenPBR_Material",
  settings: [
    n("base_weight", "Base Weight", 1, "Base", { min: 0, max: 1, map: true }),
    c("base_color", "Base Color", "#cccccc", "Base", { map: true }),
    n("base_metalness", "Metalness", 0, "Base", { min: 0, max: 1, map: true }),
    n("base_diffuse_roughness", "Diffuse Roughness", 0, "Base", { min: 0, max: 1 }),
    n("specular_weight", "Specular Weight", 1, "Specular", { min: 0, max: 1 }),
    c("specular_color", "Specular Color", "#ffffff", "Specular", { map: true }),
    n("specular_roughness", "Roughness", 0.3, "Specular", { min: 0, max: 1, map: true }),
    n("specular_ior", "IOR", 1.5, "Specular", { min: 1, max: 3, step: 0.01 }),
    n("specular_roughness_anisotropy", "Anisotropy", 0, "Specular", { min: 0, max: 1 }),
    n("transmission_weight", "Transmission", 0, "Transmission", { min: 0, max: 1, map: true }),
    c("transmission_color", "Transmission Color", "#ffffff", "Transmission", { map: true }),
    n("transmission_depth", "Depth", 0, "Transmission", { min: 0, step: 0.01 }),
    c("transmission_scatter", "Scatter", "#000000", "Transmission"),
    n("transmission_scatter_anisotropy", "Scatter Anisotropy", 0, "Transmission", { min: -1, max: 1 }),
    n("transmission_dispersion_scale", "Dispersion", 0, "Transmission", { min: 0, max: 1 }),
    n("transmission_dispersion_abbe_number", "Abbe Number", 20, "Transmission", { min: 1, step: 1 }),
    n("subsurface_weight", "Subsurface", 0, "Subsurface", { min: 0, max: 1 }),
    c("subsurface_color", "Subsurface Color", "#cccccc", "Subsurface"),
    n("subsurface_radius", "Radius", 1, "Subsurface", { min: 0, step: 0.01 }),
    c("subsurface_radius_scale", "Radius Scale", "#ff8040", "Subsurface"),
    n("subsurface_scatter_anisotropy", "Scatter Anisotropy", 0, "Subsurface", { min: -1, max: 1 }),
    n("coat_weight", "Coat", 0, "Coat", { min: 0, max: 1, map: true }),
    c("coat_color", "Coat Color", "#ffffff", "Coat"),
    n("coat_roughness", "Coat Roughness", 0, "Coat", { min: 0, max: 1, map: true }),
    n("coat_roughness_anisotropy", "Coat Anisotropy", 0, "Coat", { min: 0, max: 1 }),
    n("coat_ior", "Coat IOR", 1.6, "Coat", { min: 1, max: 3, step: 0.01 }),
    n("coat_darkening", "Coat Darkening", 1, "Coat", { min: 0, max: 1 }),
    n("fuzz_weight", "Fuzz", 0, "Fuzz", { min: 0, max: 1 }),
    c("fuzz_color", "Fuzz Color", "#ffffff", "Fuzz", { map: true }),
    n("fuzz_roughness", "Fuzz Roughness", 0.5, "Fuzz", { min: 0, max: 1 }),
    n("thin_film_weight", "Thin Film", 0, "Thin Film", { min: 0, max: 1 }),
    n("thin_film_thickness", "Thickness (µm)", 0.5, "Thin Film", { min: 0, max: 2, step: 0.01 }),
    n("thin_film_ior", "Thin Film IOR", 1.4, "Thin Film", { min: 1, max: 3, step: 0.01 }),
    n("emission_luminance", "Luminance", 0, "Emission", { min: 0, step: 0.1 }),
    c("emission_color", "Emission Color", "#ffffff", "Emission", { map: true }),
    n("geometry_opacity", "Opacity", 1, "Geometry", { min: 0, max: 1, map: true }),
    { name: "geometry_thin_walled", label: "Thin Walled", kind: "boolean", default: 0, group: "Geometry" },
    slot("geometry_normal", "Normal", "Geometry"),
  ],
};

export const materialSpecs: MaterialSpec[] = [
  ...FIRST.map((spec) => ({
    ...spec,
    family: CLASSES[spec.type]?.[0],
    ...(CLASSES[spec.type]?.[1] ? { maxClass: CLASSES[spec.type]![1] } : {}),
    settings: spec.settings.map((s) => {
      const names = FIRST_MAX[spec.type]?.[s.name];
      return names ? { ...s, maxProp: names[0], ...(names[1] ? { maxMap: names[1] } : {}) } : s;
    }),
  })),
  VRAY_MTL,
  OPENPBR,
  ...MORE_MAPS,
  ...MATERIALX_MAPS,
];

export const specOf = (type: string) => materialSpecs.find((s) => s.type === type);

/** A record's settings: its type's, and for a Code Map the inputs its function names. */
export function settingsFor(record: { type: string; params: Params }): SettingSpec[] {
  const settings = specOf(record.type)?.settings ?? [];
  if (record.type !== "code") return settings;
  return [
    ...settings,
    ...codeInputs(record.params).map(({ name, kind, label, default: start, min, max, loose }): SettingSpec => ({
      name, label, kind, default: start, group: "Inputs", map: true,
      // As fast along its range as a material's 0 to 1.
      ...(kind === "number" && { step: min === undefined || max === undefined || max <= min ? 0.1 : Number(((max - min) / 20).toPrecision(2)) }),
      ...(min !== undefined && { min }), ...(max !== undefined && { max }), ...(loose && { loose }),
    })),
  ];
}

/** The wires a Code Map keeps for names its function doesn't take now, as slots to see them by and take them out of. */
export const keptSlots = (record: { type: string; params: Params; maps: Record<string, string> }): SettingSpec[] =>
  record.type === "code" ? wiresKept(record).map((name) => slot(name, name, "Inputs", { kept: true })) : [];

/** The slots a record's node shows: the settings a map can feed, or a Multi/Sub-Object's material IDs. */
export function slotsOf(record: { type: string; params: Params }): SettingSpec[] {
  if (record.type !== "multi") {
    const own = inputsOf(record);
    return settingsFor(record).filter((s) => s.map && (!own || own.has(s.name)) && inUse(record, s.name));
  }
  const count = Math.max(1, Math.round(Number(record.params.count ?? 4)));
  return Array.from({ length: count }, (_, k): SettingSpec => ({ name: `slot${k + 1}`, label: `ID ${k + 1}`, kind: "number", default: 0, group: "" }));
}

/** Whether a setting is in use: a Gradient Ramp's flags past its Flags count aren't (shown nowhere, read by no renderer). */
export function inUse(record: { type: string; params: Params }, name: string): boolean {
  if (record.type !== "gradientRamp") return true;
  const flag = /^flag(\d+)(Pos|Color)$/.exec(name);
  return !flag || Number(flag[1]) <= rampFlags(record.params);
}

/** How many flags a Gradient Ramp uses: 2 to RAMP_FLAGS. */
export const rampFlags = (params: Params): number => Math.min(RAMP_FLAGS, Math.max(2, Math.round(Number(params.flags ?? 3)) || 3));

export function defaultsOf(type: string): Params {
  const params: Params = {};
  for (const s of specOf(type)?.settings ?? []) params[s.name] = s.default;
  return params;
}

/** A setting's value, its default when the record lacks it. */
export function setting(
  params: Params,
  spec: MaterialSpec | undefined,
  name: string,
): string | number {
  const value = params[name];
  if (typeof value === "string" || typeof value === "number") return value;
  // A boolean setting is 0 or 1 in the spec; a script that writes true or false meant it (Thin Walled true was read as
  // its default, 0, and thin glass exported as a solid a unit thick).
  if (typeof value === "boolean") return value ? 1 : 0;
  return spec?.settings.find((s) => s.name === name)?.default ?? 0;
}
