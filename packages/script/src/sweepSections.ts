// Sweep's built-in sections, each with its own settings as Max's Sweep shows them under the section list (Bar's Length,
// Width and Corner Radius; Pipe's Radius and Thickness …), and Max's defaults for them. The engine draws a section from
// these (open-formats' `sectionSize`: the parametric shape it is, by the names the shapes take); left out, it draws Max's
// defaults as numbers in the scene's unit, which in a metre scene is a section 6 m across
// (the profiles came out gigantic). So a Sweep added from the panel or a script starts with them in the scene's
// unit, Max's being inches (sweepSectionSize), as every other default length here is.
import type { PrimitiveParameter, SceneDocument } from "@3js-studio/scene";
import { metresPerUnit } from "@3js-studio/scene";

const length = (name: string, label: string, def: number): PrimitiveParameter => ({ name, label, kind: "number", unit: "length", default: def, min: 0 });
const flag = (name: string, label: string, def: boolean): PrimitiveParameter => ({ name, label, kind: "boolean", default: def });
const angle = (name: string, label: string, def: number): PrimitiveParameter => ({ name, label, kind: "number", unit: "degrees", default: def });

/** Each section's settings, with Max's defaults (inches), as the engine's built-in sections draw them. */
export const SWEEP_SECTIONS: Record<string, { label: string; parameters: PrimitiveParameter[] }> = {
  angle: {
    label: "Angle",
    parameters: [length("length", "Length", 6), length("width", "Width", 4), length("thickness", "Thickness", 0.5), flag("syncCornerFillets", "Sync Corner Fillets", false), length("radius", "Corner Radius 1", 0), length("radius2", "Corner Radius 2", 0.5), length("edgeFillet", "Edge Radii", 0)],
  },
  bar: { label: "Bar", parameters: [length("length", "Length", 6), length("width", "Width", 6), length("cornerRadius", "Corner Radius", 0)] },
  channel: {
    label: "Channel",
    parameters: [length("length", "Length", 12), length("width", "Width", 4), length("thickness", "Thickness", 0.5), flag("syncCornerFillets", "Sync Corner Fillets", false), length("radius", "Corner Radius 1", 0), length("radius2", "Corner Radius 2", 0.5)],
  },
  cylinder: { label: "Cylinder", parameters: [length("radius", "Radius", 3)] },
  halfRound: { label: "Half Round", parameters: [length("radius", "Radius", 3)] },
  pipe: { label: "Pipe", parameters: [length("radius", "Radius", 3), length("thickness", "Thickness", 0.5)] },
  quarterRound: { label: "Quarter Round", parameters: [length("radius", "Radius", 3)] },
  tee: { label: "Tee", parameters: [length("length", "Length", 12), length("width", "Width", 6), length("thickness", "Thickness", 0.5), length("radius", "Corner Radius", 0.5)] },
  tube: {
    label: "Tube",
    parameters: [length("length", "Length", 6), length("width", "Width", 6), length("thickness", "Thickness", 0.5), flag("syncCornerFillets", "Sync Corner Fillets", true), length("radius", "Corner Radius 1", 0.8), length("radius2", "Corner Radius 2", 0)],
  },
  wideFlange: { label: "Wide Flange", parameters: [length("length", "Length", 14), length("width", "Width", 8), length("thickness", "Thickness", 0.5), length("radius", "Corner Radius", 0.5)] },
  egg: { label: "Egg", parameters: [length("length", "Length", 15), length("width", "Width", 10), flag("outline", "Outline", true), length("thickness", "Thickness", 0.5), angle("angle", "Angle", 0)] },
  ellipse: { label: "Ellipse", parameters: [length("length", "Length", 35), length("width", "Width", 25)] },
};

/** A section's settings at Max's defaults, its lengths in the scene's unit (Max's are inches); empty for a section it doesn't know. */
export function sweepSectionSize(section: string, doc: SceneDocument): Record<string, number | boolean> {
  const k = 0.0254 / metresPerUnit(doc);
  const parameters = SWEEP_SECTIONS[section]?.parameters ?? [];
  return Object.fromEntries(parameters.map((p) => [p.name, p.unit === "length" ? Number(((p.default as number) * k).toPrecision(6)) : (p.default as number | boolean)]));
}

/** What the engine draws for a Sweep with no `sectionSize`: Max's defaults as numbers in the scene's unit, unscaled. */
export function sweepSectionAsDrawn(section: string): Record<string, number | boolean> {
  return Object.fromEntries((SWEEP_SECTIONS[section]?.parameters ?? []).map((p) => [p.name, p.default as number | boolean]));
}
