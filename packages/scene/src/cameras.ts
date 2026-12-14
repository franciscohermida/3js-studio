// The camera the Create panel makes: Max's Physical Camera, as V-Ray's CameraPhysical renders it
// (and as product-render views commonly describe a lens: focal length and film width in millimetres, and a shift,
// given the other way: the frame's move in fractions of its width and height). It looks down its object space's −Z with +Y up, as Max's cameras do, so
// one made in the Top view looks along the ground the way it was dragged. Targeted, it keeps a target
// distance: where the view orbits round and focus will be.
import type { PrimitiveParameter, PrimitiveSpec } from "./primitives.ts";

const mm = (name: string, label: string, def: number, min: number, hint: string): PrimitiveParameter => ({ name, label, kind: "number", default: def, min, hint });

export const cameraSpecs: readonly PrimitiveSpec[] = [
  {
    type: "physicalCamera",
    label: "Physical",
    steps: ["aim"],
    parameters: [
      mm("focalLength", "Focal Length (mm)", 40, 1, "Max's default: 40 mm on a 36 mm film, a horizontal field of view of 48.5°"),
      mm("filmWidth", "Film Width (mm)", 36, 1, "The film or sensor's width: 36 mm is full frame"),
      { name: "shiftX", label: "Lens Shift X (%)", kind: "number", default: 0, hint: "Moves the image right, in percent of the frame's width, keeping verticals straight (Max's Lens Shift)" },
      { name: "shiftY", label: "Lens Shift Y (%)", kind: "number", default: 0, hint: "Moves the image up, in percent of the frame's width (Max's Lens Shift)" },
      { name: "targeted", label: "Targeted", kind: "boolean", default: true },
      { name: "targetDistance", label: "Target Distance", kind: "number", unit: "length", default: 100, min: 0.1 },
      // Max's Physical Camera: Aperture and Focus. Depth of field renders in MuTracer, three-gpu-pathtracer and boa-ray (the
      // views stay sharp, as Max's do).
      { name: "dof", label: "Enable Depth of Field", kind: "boolean", default: false, hint: "Renders blur what is off the focus distance, as much as the F-Number says" },
      { name: "fNumber", label: "F-Number", kind: "number", default: 8, min: 0.5, hint: "The aperture: a lower number, a shallower focus (2.8 for a close product shot, 8 for most)" },
      { name: "customFocus", label: "Custom Focus", kind: "boolean", default: false, hint: "Off: focus at the Target Distance, as Max's Use Target Distance; on: at the Focus Distance" },
      { name: "focusDistance", label: "Focus Distance", kind: "number", unit: "length", default: 100, min: 0.001 },
    ],
  },
];

export const cameraSpec = (type: string): PrimitiveSpec | undefined => cameraSpecs.find((c) => c.type === type);

export function cameraDefaults(type: string): Record<string, number | boolean | string> {
  return Object.fromEntries((cameraSpec(type)?.parameters ?? []).map((p) => [p.name, p.default]));
}

/** A camera's horizontal field of view in degrees, from its lens. */
export function cameraFov(params: Record<string, unknown>): number {
  const focal = typeof params.focalLength === "number" && params.focalLength > 0 ? params.focalLength : 40;
  const film = typeof params.filmWidth === "number" && params.filmWidth > 0 ? params.filmWidth : 36;
  return (2 * Math.atan(film / (2 * focal)) * 180) / Math.PI;
}

/** The focal length that gives a horizontal field of view (degrees) on a film. */
export function focalFor(fovDegrees: number, filmWidth = 36): number {
  return filmWidth / (2 * Math.tan((Math.min(Math.max(fovDegrees, 0.5), 175) * Math.PI) / 360));
}
