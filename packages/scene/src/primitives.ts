// Max's Standard Primitives as data: each one's parameters with Max's labels and defaults
// (as its documentation lists them, under Geometric Primitives), and how
// it is made with the mouse. The specs have the shape of @open-formats/three-modifiers'
// ParameterSpec, so one panel draws modifier and primitive settings alike. Lengths are scene units.

export interface PrimitiveParameter {
  name: string;
  label: string;
  /**
   * `file`: a file on this computer, named as a project path (`assets/volumes/steam.####.vdb`) or a full one, chosen with
   * Browse in the studio's file dialog; `files` says which kinds it takes. `map`: a slot a map is wired into, the map's id in
   * the scene's maps (empty for none), picked and edited as a material's map slot is (a Fog Volume's Density Map). `point`: a
   * place another object gives, picked in the scene: its node's id, or the ids on the way to one inside a placed scene (follows.ts).
   */
  kind: "number" | "integer" | "boolean" | "choice" | "color" | "asset" | "text" | "file" | "map" | "point";
  /**
   * What a `map` slot feeds, which says the maps that fit it and the renderers that read it: `density`, a volume's density
   * at each point of space, which takes 3D maps (it has no UVs).
   */
  feeds?: "density";
  /** A `file` setting's kinds of file, as the file dialog filters them. */
  files?: "volumes" | "images" | "scenes";
  unit?: "degrees" | "length";
  min?: number;
  max?: number;
  default: number | boolean | string;
  choices?: readonly string[];
  hint?: string;
}

/**
 * The mouse steps that make a primitive, in order, each setting some of its parameters:
 * - `aim`: press where it stands and drag to what it looks at (a camera);
 * - `point`: a click places it (lights without a size: Omni, Spot, Direct, Dome);
 * - `base`: drag a rectangle on the construction plane, corner to corner (Box, Plane, Pyramid);
 * - `radius`: drag out from the centre (the first radius);
 * - `height`: move up or down from the plane, then click;
 * - `radius2`: move to set a second radius, then click;
 * - `line`: click vertex after vertex (a Line).
 */
export type CreationStep = "base" | "radius" | "height" | "radius2" | "point" | "aim" | "line";

export interface PrimitiveSpec {
  type: string;
  /** Max's name for it. */
  label: string;
  parameters: readonly PrimitiveParameter[];
  steps: readonly CreationStep[];
}

const length = (name: string, label: string, def = 0, hint?: string): PrimitiveParameter => ({ name, label, kind: "number", unit: "length", default: def, min: 0, ...(hint && { hint }) });
const signedLength = (name: string, label: string): PrimitiveParameter => ({ name, label, kind: "number", unit: "length", default: 0 });
const count = (name: string, label: string, def: number, min = 1, max = 200): PrimitiveParameter => ({ name, label, kind: "integer", default: def, min, max });
const flag = (name: string, label: string, def: boolean): PrimitiveParameter => ({ name, label, kind: "boolean", default: def });

/** In the Object Type rollout's order (two columns, left to right). */
export const standardPrimitives: readonly PrimitiveSpec[] = [
  {
    type: "box",
    label: "Box",
    steps: ["base", "height"],
    parameters: [
      length("length", "Length"),
      length("width", "Width"),
      signedLength("height", "Height"),
      count("lengthSegs", "Length Segs", 1),
      count("widthSegs", "Width Segs", 1),
      count("heightSegs", "Height Segs", 1),
    ],
  },
  {
    type: "cone",
    label: "Cone",
    steps: ["radius", "height", "radius2"],
    parameters: [
      length("radius1", "Radius 1"),
      length("radius2", "Radius 2"),
      signedLength("height", "Height"),
      count("heightSegs", "Height Segments", 5),
      count("capSegs", "Cap Segments", 1),
      count("sides", "Sides", 24, 3),
      flag("smooth", "Smooth", true),
    ],
  },
  {
    type: "sphere",
    label: "Sphere",
    steps: ["radius"],
    parameters: [
      length("radius", "Radius"),
      count("segments", "Segments", 32, 4),
      flag("smooth", "Smooth", true),
      { name: "hemisphere", label: "Hemisphere", kind: "number", default: 0, min: 0, max: 1, hint: "As Max: an angle, not a height. The sphere is cut at π(1 − h) from its top, so 0.5 is a half and 0.25 keeps 85% of the height. For a kept fraction f of the height, h = acos(2f − 1) / π" },
      { name: "chop", label: "Hemisphere Cut", kind: "choice", choices: ["chop", "squash"], default: "chop" },
      flag("baseToPivot", "Base To Pivot", false),
    ],
  },
  {
    type: "geosphere",
    label: "GeoSphere",
    steps: ["radius"],
    parameters: [length("radius", "Radius"), count("segments", "Segments", 4, 1, 6), flag("smooth", "Smooth", true), flag("baseToPivot", "Base To Pivot", false)],
  },
  {
    type: "cylinder",
    label: "Cylinder",
    steps: ["radius", "height"],
    parameters: [
      length("radius", "Radius"),
      signedLength("height", "Height"),
      count("heightSegs", "Height Segments", 5),
      count("capSegs", "Cap Segments", 1),
      count("sides", "Sides", 18, 3),
      flag("smooth", "Smooth", true),
    ],
  },
  {
    type: "tube",
    label: "Tube",
    steps: ["radius", "radius2", "height"],
    parameters: [
      length("radius1", "Radius 1"),
      length("radius2", "Radius 2"),
      signedLength("height", "Height"),
      count("heightSegs", "Height Segments", 5),
      count("capSegs", "Cap Segments", 1),
      count("sides", "Sides", 18, 3),
      flag("smooth", "Smooth", true),
    ],
  },
  {
    type: "torus",
    label: "Torus",
    steps: ["radius", "radius2"],
    parameters: [
      length("radius1", "Radius 1"),
      length("radius2", "Radius 2", 10),
      { name: "rotation", label: "Rotation", kind: "number", unit: "degrees", default: 0 },
      { name: "twist", label: "Twist", kind: "number", unit: "degrees", default: 0 },
      count("segments", "Segments", 24, 3),
      count("sides", "Sides", 12, 3),
    ],
  },
  {
    type: "pyramid",
    label: "Pyramid",
    steps: ["base", "height"],
    parameters: [length("width", "Width"), length("depth", "Depth"), signedLength("height", "Height"), count("widthSegs", "Width Segs", 1), count("depthSegs", "Depth Segs", 1), count("heightSegs", "Height Segs", 1)],
  },
  {
    type: "teapot",
    label: "Teapot",
    steps: ["radius"],
    parameters: [
      length("radius", "Radius"),
      count("segments", "Segments", 4, 1, 64),
      flag("smooth", "Smooth", true),
      flag("body", "Body", true),
      { ...flag("handle", "Handle", true), hint: "Shown or hidden with the body until open-formats builds Max's teapot" },
      { ...flag("spout", "Spout", true), hint: "Shown or hidden with the body until open-formats builds Max's teapot" },
      flag("lid", "Lid", true),
    ],
  },
  {
    type: "plane",
    label: "Plane",
    steps: ["base"],
    parameters: [length("length", "Length"), length("width", "Width"), count("lengthSegs", "Length Segs", 4), count("widthSegs", "Width Segs", 4)],
  },
];

// Every primitive's Generate Mapping Coords., on as Max's Create panel starts it (MAXScript's
// constructors start it off): a material's maps need UVs.
for (const spec of standardPrimitives) (spec.parameters as PrimitiveParameter[]).push(flag("mapCoords", "Generate Mapping Coords.", true));

export const primitiveSpec = (type: string): PrimitiveSpec | undefined => standardPrimitives.find((p) => p.type === type);

/** Every parameter at its default. */
export function primitiveDefaults(type: string): Record<string, number | boolean | string> {
  return Object.fromEntries((primitiveSpec(type)?.parameters ?? []).map((p) => [p.name, p.default]));
}
