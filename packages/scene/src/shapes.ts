// Max's shapes as data, the Create panel's Splines and Extended Splines: each one's parameters with Max's
// labels and defaults (the engine's `shapeParameters` in @open-formats/three-modifiers, read from 3ds Max 2027),
// and how it is made with the mouse. Line has no parameters: its points are the object.
import { cableSpec } from "./cables.ts";
import type { PrimitiveParameter, PrimitiveSpec } from "./primitives.ts";

const length = (name: string, label: string, def: number): PrimitiveParameter => ({ name, label, kind: "number", unit: "length", default: def, min: 0 });
const angle = (name: string, label: string, def: number): PrimitiveParameter => ({ name, label, kind: "number", unit: "degrees", default: def });
const count = (name: string, label: string, def: number, min: number, max: number): PrimitiveParameter => ({ name, label, kind: "integer", default: def, min, max });
const flag = (name: string, label: string, def: boolean): PrimitiveParameter => ({ name, label, kind: "boolean", default: def });

/** Max's Interpolation rollout, on every shape. */
const interpolation: PrimitiveParameter[] = [count("steps", "Steps", 6, 0, 100), flag("optimize", "Optimize", true)];
const section = (extra: PrimitiveParameter[] = []): PrimitiveParameter[] => [length("length", "Length", 30), length("width", "Width", 40), length("thickness", "Thickness", 2), ...extra];
// Max's Sync Corner Fillets, on by default: the inner corner follows the outer one (its radius less the thickness) and
// Corner Radius 2 is unused. Off, Corner Radius 2 is the inner corner's own (without the switch here it never applied:
// a rounded hole came out square).
const fillets = [length("radius", "Corner Radius 1", 0), length("radius2", "Corner Radius 2", 0), flag("syncCornerFillets", "Sync Corner Fillets", true)];

export const shapeSpecs: readonly PrimitiveSpec[] = [
  { type: "line", label: "Line", parameters: [], steps: ["line"] },
  { type: "rectangle", label: "Rectangle", parameters: [length("length", "Length", 10), length("width", "Width", 25), length("cornerRadius", "Corner Radius", 0)], steps: ["base"] },
  { type: "circle", label: "Circle", parameters: [length("radius", "Radius", 25)], steps: ["radius"] },
  { type: "ellipse", label: "Ellipse", parameters: [length("length", "Length", 25), length("width", "Width", 35), flag("outline", "Outline", false), length("thickness", "Thickness", 0)], steps: ["base"] },
  { type: "arc", label: "Arc", parameters: [length("radius", "Radius", 25), angle("from", "From", 45), angle("to", "To", 135), flag("pie", "Pie Slice", false), flag("reverse", "Reverse", false)], steps: ["radius"] },
  { type: "donut", label: "Donut", parameters: [length("radius1", "Radius 1", 35), length("radius2", "Radius 2", 25)], steps: ["radius", "radius2"] },
  { type: "ngon", label: "NGon", parameters: [length("radius", "Radius", 25), count("nsides", "Sides", 6, 3, 100), count("scribe", "Radius To (0 Flats, 1 Corners)", 0, 0, 1), length("cornerRadius", "Corner Radius", 0), flag("circular", "Circular", false)], steps: ["radius"] },
  { type: "star", label: "Star", parameters: [length("radius1", "Radius 1", 25), length("radius2", "Radius 2", 12), count("numPoints", "Points", 6, 3, 100), angle("distort", "Distortion", 0), length("fillet1", "Fillet Radius 1", 0), length("fillet2", "Fillet Radius 2", 0)], steps: ["radius", "radius2"] },
  { type: "helix", label: "Helix", parameters: [length("radius1", "Radius 1", 35), length("radius2", "Radius 2", 15), length("height", "Height", 25), { name: "turns", label: "Turns", kind: "number", default: 2 }, { name: "bias", label: "Bias", kind: "number", min: -1, max: 1, default: 0 }, count("direction", "CW / CCW", 0, 0, 1)], steps: ["radius", "height", "radius2"] },
  { type: "egg", label: "Egg", parameters: [length("length", "Length", 60), length("width", "Width", 40), flag("outline", "Outline", true), length("thickness", "Thickness", 5), angle("angle", "Angle", 0)], steps: ["base"] },
  { type: "wrectangle", label: "WRectangle", parameters: section(fillets), steps: ["base"] },
  { type: "channel", label: "Channel", parameters: section(fillets), steps: ["base"] },
  { type: "angle", label: "Angle", parameters: section([...fillets, length("edgeFillet", "Edge Radius", 0)]), steps: ["base"] },
  { type: "tee", label: "Tee", parameters: section([length("radius", "Corner Radius", 0)]), steps: ["base"] },
  { type: "wideflange", label: "Wide Flange", parameters: section([length("radius", "Corner Radius", 0)]), steps: ["base"] },
  // Max's Text: laid out by the cooker from a typeface (packages/cook, text.ts); Bold and Italic as Max's buttons.
  {
    type: "text",
    label: "Text",
    parameters: [
      { name: "text", label: "Text", kind: "text", default: "MAX Text" },
      length("size", "Size", 100),
      flag("bold", "Bold", false),
      flag("italic", "Italic", false),
      { name: "alignment", label: "Alignment", kind: "choice", choices: ["left", "center", "right"], default: "left" },
      { name: "kerning", label: "Kerning", kind: "number", unit: "length", default: 0 },
      { name: "leading", label: "Leading", kind: "number", unit: "length", default: 0 },
    ],
    steps: ["point"],
  },
  // Not Max's: a lead between two points, laid on what is there (cables.ts).
  cableSpec,
];
for (const spec of shapeSpecs) if (spec.type !== "line" && spec !== cableSpec) (spec.parameters as PrimitiveParameter[]).push(...interpolation);

export const shapeSpec = (type: string): PrimitiveSpec | undefined => shapeSpecs.find((s) => s.type === type);
export const isShapeType = (type: string): boolean => !!shapeSpec(type);

/** Every parameter at its default. */
export function shapeDefaults(type: string): Record<string, number | boolean | string> {
  return Object.fromEntries((shapeSpec(type)?.parameters ?? []).map((p) => [p.name, p.default]));
}
