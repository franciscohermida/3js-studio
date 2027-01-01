// The registry of what can be made, for people and agents alike: every
// material and map type with where it sits (a path of groups, as Max's Material/Map Browser has them, the MaterialX
// nodes under MaterialX's own node groups), what it is for and when to choose it, tags, and the default where a choice
// has one. Groups and tags are described too. Slate's browser and the script reference (`script_reference "materials"`)
// are both made from it, so they say the same thing. The settings of each type stay in specs.ts.
import { materialSpecs } from "./specs.ts";

export interface CatalogEntry {
  type: string;
  label: string;
  kind: "material" | "map";
  /** Where it sits, from the top: ["Maps", "MaterialX", "Procedural 3D"]. */
  path: string[];
  /** What it is for, and when to choose it over its neighbours. */
  description: string;
  tags: string[];
  /** The one used when none is named (`studio.material()` with no type). */
  default?: true;
}

/** What each group holds, by its path joined with " / ". */
export const GROUPS: Record<string, string> = {
  Materials: "What a surface is made of; an object takes one (Multi/Sub-Object for several by face).",
  "Materials / General": "Materials every renderer here draws.",
  "Materials / V-Ray": "V-Ray's material, for scenes from and to V-Ray.",
  Maps: "What feeds a material's settings: an image, a pattern, a value from the geometry, or arithmetic on others.",
  "Maps / General": "Max's own maps. The views draw Bitmap, Checker and Gradient as images on the object's UVs; Noise, Smoke and Cellular through space (Noise on the UVs too); Gradient and Gradient Ramp also planar from the object's or the world's X and Y.",
  "Maps / V-Ray": "V-Ray's maps, for scenes from and to V-Ray.",
  "Maps / MaterialX": "MaterialX's standard nodes: wired together into a graph on an OpenPBR material, drawn alike by the views and both path tracers.",
  "Maps / MaterialX / Procedural 2D": "Patterns over the UVs: noise, cells, checks, ramps.",
  "Maps / MaterialX / Procedural 3D": "Patterns through space, with no UVs needed: noise and cells by position.",
  "Maps / MaterialX / Geometry": "Values the surface itself carries: its position, normal, tangents, UVs, an attribute.",
  "Maps / MaterialX / Math": "Arithmetic on values and vectors.",
  "Maps / MaterialX / Adjustment": "Reshaping a value or a colour: remapping ranges, contrast, saturation, hue.",
  "Maps / MaterialX / Compositing": "Blending two inputs.",
  "Maps / MaterialX / Conditional": "Choosing between inputs by a test.",
  "Maps / MaterialX / Channel": "Splitting a vector or colour into channels, and joining them.",
  "Maps / MaterialX / Placement": "Moving, scaling and turning the UVs a pattern reads.",
  "Maps / MaterialX / Normal": "Bending the shading normal: normal maps.",
  "Maps / MaterialX / Organization": "Pass-through and constant nodes that tidy a graph.",
  "Maps / MaterialX / Application": "Values from the scene, such as time.",
};

/** What each tag means. */
export const TAGS: Record<string, string> = {
  pattern: "Makes a pattern by itself, from nothing but its settings.",
  noise: "Random variation: grain, wear, clouds, stone, leather.",
  cells: "Cell or Voronoi patterns: cracks, scales, pebbles, leather grain.",
  image: "Reads an image file.",
  bump: "Bends the shading normal (bump or normal map), for relief without geometry.",
  mask: "Gives a 0–1 value to mix or blend by.",
  color: "Works on colours.",
  geometry: "Reads the surface: position, normal, UVs, attributes.",
  math: "Arithmetic and vector math.",
  uv: "Works on texture coordinates.",
  vray: "V-Ray's, for scenes from and to V-Ray.",
  max: "Max's own, as Max has it.",
  "3d": "Draws through space by position, with no UVs (Max's 3D maps): what a 3D map slot takes, such as a Fog Volume's Density Map.",
  planar: "A 2D map that can read space instead of the UVs (Mapping: Planar from Object XYZ or World XYZ, as Max's Coordinates offer): a 3D map slot takes it so.",
};

const MATERIALS: Record<string, [string[], string, string[], true?]> = {
  openPBR: [["Materials", "General"], "The default: the open standard surface (OpenPBR 1.1), drawn whole by the views, MuTracer and boa-ray, read and written as .mtlx, and written back to Max as its own OpenPBR Material. Base, specular, transmission, subsurface, coat, fuzz, thin film, emission. MaterialX maps wire into it.", ["max"], true],
  physical: [["Materials", "General"], "Max's Physical Material, in Max's names: for scenes from .max files that use it, or work that must stay as it is in Max. OpenPBR does the same and more.", ["max"]],
  multi: [["Materials", "General"], "Multi/Sub-Object: several materials on one object, chosen by each face's material ID.", ["max"]],
  vrayMtl: [["Materials", "V-Ray"], "V-Ray's material, in V-Ray's names: for scenes from and to V-Ray.", ["vray"]],
};

const MAX_MAPS: Record<string, [string, string[]]> = {
  bitmap: ["An image file on the UVs, tiled, offset and turned as Max's Bitmap. Break Up Tiling lays it in random overlapping patches, so a photograph repeated over a wide floor or wall doesn't show as a grid; Patch Turn is how far each patch may turn (0 for planks and brushed metal, 180 for gravel, soil, concrete).", ["image", "max"]],
  code: ["Your own map as one WGSL function of the surface (UVs, object and world position on Z up axes, normal, a pixel's width), the scene's time and inputs of its own that its function names (paint: vec3f, wear: f32), each of which takes a map: what no other map or node does, animated by the timeline, at any resolution, with a library of noises, cells and patterns to call. In a bump slot its number is a height. The views and games draw it live; the path tracers get it baked. script_reference \"map:code\" lists the library; the guide's note code-maps has the method.", ["code", "shader", "pattern", "animated", "procedural"]],
  checker: ["Two colours in checks over the UVs (Tiling sets how many): test patterns, tiles.", ["pattern", "max"]],
  noise: ["Two colours (each may be a map) mixed by Max's Noise (Regular, Fractal or Turbulence; Size, High and Low, Levels, Phase): on the UVs (Source Explicit Map Channel, drawn as an image) or through space (Object XYZ, World XYZ, with offsets to key for drift), as a Fog Volume's Density Map takes it. Surfaces render it through space in the views only so far.", ["pattern", "noise", "max", "3d"]],
  smoke: ["Max's Smoke: wisps of turbulence (Size, Phase, # Iterations, Exponent) between two colours or maps, through space: smoke, steam, thin cloud in a Fog Volume's Density Map.", ["pattern", "noise", "max", "3d"]],
  gradient: ["Three colours (each may be a map) from one end to the other, linear or radial: on the UVs, or planar from the object's or the world's X and Y (Mapping), as a Fog Volume's Density Map takes it, repeating each Tiling.", ["pattern", "mask", "max", "planar"]],
  gradientRamp: ["Max's Gradient Ramp: up to 7 flags of colour (each may be a map) along a shape (4 Corner, Box, Diagonal, Linear, Pong, Radial, Spiral, Sweep, Tartan), on the UVs or planar from the object's or the world's X and Y: bands, rings, layered fog.", ["pattern", "mask", "max", "planar"]],
  cellular: ["Cells (Voronoi) with their borders, Circular or Chips, plain or Fractal, through space: scales, cracks, pebbles, leather grain, clumped fog.", ["pattern", "cells", "max", "3d"]],
  falloff: ["A value by the angle to the view or a direction: rims, sheen, fake Fresnel.", ["mask", "geometry", "max"]],
  mix: ["Two colours or maps mixed by an amount or a mask.", ["color", "mask", "max"]],
  colorCorrection: ["Adjusts a map's colour: hue, saturation, brightness, contrast.", ["color", "max"]],
  output: ["Adjusts a map's output: amount, RGB level and offset, invert.", ["color", "max"]],
  rgbTint: ["Tints a map's red, green and blue channels by three colours.", ["color", "max"]],
  normalBump: ["A normal map (and an extra bump) on the normal slot: relief without geometry.", ["bump", "image", "max"]],
  vertexColor: ["The colours painted on the mesh's vertices.", ["geometry", "max"]],
  cameraMap: ["Camera Map Per Pixel: an image projected from a camera (by its name), for matte painting. It goes through everything in the frame unless ZBuffer Mask (useZBuffer: true) is on: then what the camera can't see takes the Outside colour, so white over a black Outside, baked, is a mask of what was seen.", ["image", "max"]],
};

const VRAY_MAPS: Record<string, string> = {
  vrayBitmap: "V-Ray's image file map.",
  vrayColor: "V-Ray's constant colour.",
  vrayDirt: "Darkens creases and corners (ambient occlusion as a map): dirt, wear in recesses.",
  vrayNormalMap: "V-Ray's normal map, with an extra bump.",
  vrayUserColor: "A colour read from an object's user properties.",
  vrayUserScalar: "A number read from an object's user properties.",
};

/** MaterialX's categories: their group (MaterialX's node groups, by plain name) and what each is for. */
const MATERIALX: Record<string, [string, string, string[]?]> = {
  noise2d: ["Procedural 2D", "Perlin noise over the UVs.", ["pattern", "noise"]],
  fractal2d: ["Procedural 2D", "Layered (fractal) noise over the UVs: grain, clouds.", ["pattern", "noise"]],
  cellnoise2d: ["Procedural 2D", "One random value per UV cell: tiles of varied tone.", ["pattern", "cells"]],
  worleynoise2d: ["Procedural 2D", "Worley (Voronoi) distance over the UVs: leather grain, scales, cracks.", ["pattern", "cells"]],
  checkerboard: ["Procedural 2D", "Two colours in checks over the UVs.", ["pattern"]],
  ramplr: ["Procedural 2D", "A ramp from left to right across the UVs.", ["pattern", "mask"]],
  ramptb: ["Procedural 2D", "A ramp from top to bottom across the UVs.", ["pattern", "mask"]],
  noise3d: ["Procedural 3D", "Perlin noise through space, by position: no UVs needed.", ["pattern", "noise"]],
  fractal3d: ["Procedural 3D", "Layered noise through space: stone, wear, clouds, without UVs.", ["pattern", "noise"]],
  cellnoise3d: ["Procedural 3D", "One random value per cell of space.", ["pattern", "cells"]],
  worleynoise3d: ["Procedural 3D", "Worley (Voronoi) distance through space: grain and cells without UVs.", ["pattern", "cells"]],
  position: ["Geometry", "The surface's position (object or world space): the input of 3D patterns.", ["geometry"]],
  normal: ["Geometry", "The surface's normal.", ["geometry"]],
  tangent: ["Geometry", "The surface's tangent.", ["geometry"]],
  bitangent: ["Geometry", "The surface's bitangent.", ["geometry"]],
  texcoord: ["Geometry", "The UVs.", ["geometry", "uv"]],
  geompropvalue: ["Geometry", "A value the geometry carries by name (an attribute): a mask or colour baked onto the mesh.", ["geometry"]],
  add: ["Math", "Adds two inputs.", ["math"]],
  subtract: ["Math", "Subtracts the second input from the first.", ["math"]],
  multiply: ["Math", "Multiplies two inputs: scaling a pattern's strength or coordinates.", ["math"]],
  divide: ["Math", "Divides the first input by the second.", ["math"]],
  modulo: ["Math", "The remainder: repeating a value.", ["math"]],
  power: ["Math", "Raises to a power: sharpening a mask.", ["math"]],
  sqrt: ["Math", "Square root.", ["math"]],
  absval: ["Math", "Absolute value.", ["math"]],
  sign: ["Math", "The sign: −1, 0 or 1.", ["math"]],
  floor: ["Math", "Rounds down: steps and bands.", ["math"]],
  ceil: ["Math", "Rounds up.", ["math"]],
  round: ["Math", "Rounds to the nearest.", ["math"]],
  exp: ["Math", "e to the power.", ["math"]],
  ln: ["Math", "Natural logarithm.", ["math"]],
  min: ["Math", "The smaller of two inputs.", ["math"]],
  max: ["Math", "The larger of two inputs.", ["math"]],
  clamp: ["Math", "Keeps a value between a low and a high.", ["math", "mask"]],
  invert: ["Math", "One minus the input (or an amount minus it): flipping a mask.", ["math", "mask"]],
  sin: ["Math", "Sine: waves and stripes.", ["math"]],
  cos: ["Math", "Cosine: waves and stripes.", ["math"]],
  atan2: ["Math", "The angle of a vector: radial patterns.", ["math"]],
  dotproduct: ["Math", "Dot product of two vectors.", ["math"]],
  crossproduct: ["Math", "Cross product of two vectors.", ["math"]],
  normalize: ["Math", "A vector made length 1.", ["math"]],
  magnitude: ["Math", "A vector's length.", ["math"]],
  transformnormal: ["Math", "A normal moved between spaces (object, world).", ["math", "geometry"]],
  transformvector: ["Math", "A vector moved between spaces (object, world).", ["math", "geometry"]],
  remap: ["Adjustment", "Maps a value from one range to another.", ["mask"]],
  range: ["Adjustment", "Remaps with gamma and clamping: shaping a mask.", ["mask"]],
  smoothstep: ["Adjustment", "A soft step between two edges: soft masks.", ["mask"]],
  contrast: ["Adjustment", "Contrast about a pivot.", ["color"]],
  saturate: ["Adjustment", "Saturation of a colour.", ["color"]],
  luminance: ["Adjustment", "A colour's brightness as a grey.", ["color"]],
  hsvadjust: ["Adjustment", "Shifts hue, saturation and value.", ["color"]],
  hsvtorgb: ["Adjustment", "Hue, saturation and value to a colour.", ["color"]],
  rgbtohsv: ["Adjustment", "A colour to hue, saturation and value.", ["color"]],
  mix: ["Compositing", "Blends two inputs by a mix amount or mask.", ["mask", "color"]],
  ifgreater: ["Conditional", "One input or another, by whether a value is greater than another.", ["mask"]],
  combine2: ["Channel", "Two numbers into a vector2.", []],
  combine3: ["Channel", "Three numbers into a vector3 or colour.", []],
  separate2: ["Channel", "A vector2 into its two numbers.", []],
  separate3: ["Channel", "A vector3 or colour into its three numbers.", []],
  place2d: ["Placement", "Offsets, scales and turns the UVs a pattern reads.", ["uv"]],
  rotate2d: ["Placement", "Turns a 2D vector (the UVs) about the origin.", ["uv"]],
  normalmap: ["Normal", "A tangent-space normal map (from an image) into a normal for the surface.", ["bump"]],
  dot: ["Organization", "Passes its input through: a knot to tidy wires.", []],
  constant: ["Organization", "A constant value.", []],
  time: ["Application", "The scene's time, in seconds: animating a pattern.", []],
};

/** Every material and map type, in the order the browser lists them. */
export const catalog: CatalogEntry[] = materialSpecs.map((spec) => {
  const base = { type: spec.type, label: spec.label, kind: spec.category === "material" ? ("material" as const) : ("map" as const) };
  const material = MATERIALS[spec.type];
  if (material) return { ...base, path: material[0], description: material[1], tags: material[2], ...(material[3] && { default: true as const }) };
  const max = MAX_MAPS[spec.type];
  if (max) return { ...base, path: ["Maps", "General"], description: max[0], tags: max[1] };
  const vray = VRAY_MAPS[spec.type];
  if (vray) return { ...base, path: ["Maps", "V-Ray"], description: vray, tags: ["vray"] };
  const category = spec.type.startsWith("mx_") ? spec.type.slice(3) : spec.type;
  const mx = MATERIALX[category];
  if (mx) return { ...base, path: ["Maps", "MaterialX", mx[0]], description: mx[1], tags: [...(mx[2] ?? []), ...(mx[0] === "Procedural 3D" ? ["3d"] : [])] };
  return { ...base, path: [spec.category === "material" ? "Materials" : "Maps", "Other"], description: spec.label, tags: [] };
});

export const catalogOf = (type: string) => catalog.find((e) => e.type === type);
/** The material made when none is named. */
export const DEFAULT_MATERIAL = catalog.find((e) => e.kind === "material" && e.default)?.type ?? "physical";

/** Whether a type answers a search, as Slate's searches take it: its name or its type holding the words, case ignored. */
export function matchesSearch(entry: { label: string; type: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || entry.label.toLowerCase().includes(q) || entry.type.toLowerCase().includes(q);
}

/** A group in the tree: what it holds, its entries, and the groups under it. */
export interface CatalogGroup {
  name: string;
  path: string[];
  description?: string;
  entries: CatalogEntry[];
  groups: CatalogGroup[];
}

/** The order groups are listed in, at every level: Max's own first, then V-Ray's, then MaterialX's by what they make. */
const ORDER = ["Materials", "Maps", "General", "V-Ray", "MaterialX", "Procedural 2D", "Procedural 3D", "Geometry", "Math", "Adjustment", "Compositing", "Conditional", "Channel", "Placement", "Normal", "Organization", "Application"];
const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);
const sorted = (groups: CatalogGroup[]): CatalogGroup[] => groups.sort((a, b) => rank(a.name) - rank(b.name)).map((g) => ({ ...g, groups: sorted(g.groups) }));

/** The registry as a tree of groups, for a browser or the reference; `keep` leaves out the types a browser doesn't offer (a slot's misfits). */
export function catalogTree(kind?: "material" | "map", keep?: (entry: CatalogEntry) => boolean): CatalogGroup[] {
  return sorted(unsortedTree(kind, keep));
}

function unsortedTree(kind?: "material" | "map", keep?: (entry: CatalogEntry) => boolean): CatalogGroup[] {
  const roots: CatalogGroup[] = [];
  for (const entry of catalog) {
    if ((kind && entry.kind !== kind) || (keep && !keep(entry))) continue;
    let level = roots;
    let group: CatalogGroup | undefined;
    entry.path.forEach((name, k) => {
      const path = entry.path.slice(0, k + 1);
      group = level.find((g) => g.name === name);
      if (!group) {
        group = { name, path, description: GROUPS[path.join(" / ")], entries: [], groups: [] };
        level.push(group);
      }
      level = group.groups;
    });
    group!.entries.push(entry);
  }
  return roots;
}
