// Max's Helpers, as data: objects that renders never see. A target is what a target camera or light aims at.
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
      { name: "anisotropy", label: "Scatter Direction", kind: "number", default: 0, min: -0.99, max: 0.99, hint: "Above 0 scatters forward (a light behind the fog glows through it); 0 evenly" },
    ],
  },
];

export const helperSpec = (type: string): PrimitiveSpec | undefined => helperSpecs.find((h) => h.type === type);
export const isHelperType = (type: string): boolean => !!helperSpec(type);
export function helperDefaults(type: string): Record<string, number | boolean | string> {
  return Object.fromEntries((helperSpec(type)?.parameters ?? []).map((p) => [p.name, p.default]));
}
