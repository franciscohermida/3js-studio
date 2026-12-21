// Max's Helpers, as data: objects that renders never see. A target is what a target camera or light aims at.
import { FOOTSTEP_SPEC } from "./footsteps.ts";
import type { PrimitiveSpec } from "./primitives.ts";

export const helperSpecs: readonly PrimitiveSpec[] = [
  { type: "dummy", label: "Dummy", steps: ["point"], parameters: [{ name: "size", label: "Size", kind: "number", unit: "length", default: 10, min: 0 }] },
  { type: "point", label: "Point", steps: ["point"], parameters: [{ name: "size", label: "Size", kind: "number", unit: "length", default: 10, min: 0 }] },
  { type: "target", label: "Target", steps: ["point"], parameters: [{ name: "size", label: "Size", kind: "number", unit: "length", default: 4, min: 0 }] },
  // Max's Grid: a construction plane of its own, drawn by its base. Activated (the scene's `activeGrid`), every view
  // builds on it in place of the home grid: creating, drawing lines, notes. Its plane is its local XY, its normal +Z.
  {
    type: "grid",
    label: "Grid",
    steps: ["base"],
    parameters: [
      { name: "length", label: "Length", kind: "number", unit: "length", default: 100, min: 0 },
      { name: "width", label: "Width", kind: "number", unit: "length", default: 100, min: 0 },
      { name: "spacing", label: "Grid Spacing", kind: "number", unit: "length", default: 10, min: 0 },
    ],
  },
  // A box or sphere of fog: Max's BoxGizmo / SphereGizmo with V-Ray's Environment Fog on it (the fog's settings carried
  // by the gizmo, one object). Its pivot at the base's centre, as a Box's; a sphere's at its centre. Extinction is
  // Density over Fog Distance per unit (V-Ray: a shorter distance, denser fog). Renders see the fog, never the gizmo.
  {
    type: "fogVolume",
    label: "Fog Volume",
    steps: ["point"],
    parameters: [
      { name: "shape", label: "Shape", kind: "choice", choices: ["box", "sphere"], default: "box" },
      { name: "length", label: "Length", kind: "number", unit: "length", default: 100, min: 0 },
      { name: "width", label: "Width", kind: "number", unit: "length", default: 100, min: 0 },
      { name: "height", label: "Height", kind: "number", unit: "length", default: 60, min: 0 },
      { name: "radius", label: "Radius", kind: "number", unit: "length", default: 50, min: 0 },
      { name: "color", label: "Fog Color", kind: "color", default: "#ffffff", hint: "The light it scatters (V-Ray's Fog color)" },
      { name: "distance", label: "Fog Distance", kind: "number", unit: "length", default: 400, min: 0.001, hint: "Shorter is denser: light through this much fog keeps about a third" },
      { name: "density", label: "Density", kind: "number", default: 1, min: 0 },
      // V-Ray's Density texture: a map's id in the scene's maps, the density multiplied by it at each point (its colour's
      // mono value). A Noise in World XYZ stays in place as the volume moves and drifts as its offset is keyed. None: even fog.
      { name: "densityMap", label: "Density Map", kind: "map", feeds: "density", default: "", hint: "A 3D map the density is multiplied by at each point (V-Ray's Density texture): a Noise in World XYZ breaks the fog up and drifts as its offset is keyed. No map: even fog" },
      { name: "anisotropy", label: "Scatter Direction", kind: "number", default: 0, min: -0.99, max: 0.99, hint: "Above 0 scatters forward (a light behind the fog glows through it); 0 evenly" },
      { name: "scatterGI", label: "Scatter GI", kind: "boolean", default: false, hint: "Light scatters on in the fog, up to Render Setup's bounces: brighter and truer, and slower. Off, it scatters once, as V-Ray's default. boa-ray goes by each fog; three-gpu-pathtracer by whether any has it on" },
    ],
  },
  // V-Ray's VRayVolumeGrid: a volume read from an OpenVDB file or a sequence of them (# for the frame's digits), drawn as the
  // file's own box, placed by the file's index-to-world transform in this object's space (Max's axes, Z up), as V-Ray places a
  // grid by its node. The frame shown is the time slider's. Its density × Density × is the extinction a scene unit.
  {
    type: "volumeGrid",
    label: "Volume Grid",
    steps: ["point"],
    parameters: [
      { name: "file", label: "Input", kind: "file", files: "volumes", default: "", hint: "An OpenVDB file (.vdb), chosen with Browse: its path in the tab's project (assets/volumes/smoke.####.vdb), or a full path for one outside it; #### stands for the frame's number. The file's units are the scene's. boa-ray renders it, in the page and from an exported scene; the views draw its box" },
      { name: "grid", label: "Grid", kind: "text", default: "density", hint: "The file's grid that holds the density, one of those the file holds" },
      { name: "density", label: "Density ×", kind: "number", default: 1, min: 0, hint: "The extinction a scene unit where the file's density is 1" },
      { name: "color", label: "Smoke Color", kind: "color", default: "#ffffff", hint: "The light it scatters" },
      { name: "anisotropy", label: "Scatter Direction", kind: "number", default: 0, min: -0.99, max: 0.99, hint: "Above 0 scatters forward (a light behind the smoke glows through it); 0 evenly" },
      { name: "scatterGI", label: "Scatter GI", kind: "boolean", default: false, hint: "Light scatters on in the smoke, up to Render Setup's bounces: brighter and truer, and slower. Off, it scatters once, as V-Ray's default" },
    ],
  },
  FOOTSTEP_SPEC,
];

/** Whether the panel shows a Fog Volume's setting: of the shape's sizes only those of its shape (a box's three, a sphere's radius). */
export function fogSettingShown(params: Record<string, unknown>, name: string): boolean {
  const sphere = params.shape === "sphere";
  if (name === "radius") return sphere;
  if (name === "length" || name === "width" || name === "height") return !sphere;
  return true;
}

/**
 * Helpers a plugin adds (a simulator, as a helper-like object in Max): registered when the plugin loads, found by
 * `helperSpec` and `objectSpec` as the studio's own are. A document naming one that isn't registered keeps it, drawing nothing
 * (Max's missing-plugin behaviour). A type already registered is replaced, so a plugin loaded again brings its new spec.
 */
const addedHelpers = new Map<string, PrimitiveSpec>();
export function registerHelperSpec(spec: PrimitiveSpec): void {
  if (helperSpecs.some((h) => h.type === spec.type)) throw new Error(`${spec.type} is one of the studio's own helpers`);
  addedHelpers.set(spec.type, spec);
}
export const helperSpec = (type: string): PrimitiveSpec | undefined => helperSpecs.find((h) => h.type === type) ?? addedHelpers.get(type);
export const isHelperType = (type: string): boolean => !!helperSpec(type);
export function helperDefaults(type: string): Record<string, number | boolean | string> {
  return Object.fromEntries((helperSpec(type)?.parameters ?? []).map((p) => [p.name, p.default]));
}
