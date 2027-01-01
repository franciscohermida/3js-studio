// Bake recipes ("Recipes and the preview" in the baking plan): a recipe is data, a named
// list of outputs, each a kind of bake with its settings. The studio ships the built-in ones below; a person duplicates
// one into the scene (`doc.bakeRecipes`) to make their own, and an agent passes either by id or a recipe written out
// whole. The same record runs the bake, so a person's Bake button and an agent's call do the same thing.
//
// What each kind makes, in plain words:
// - lightmap: the light arriving at each point, without the surface's colour; the material multiplies it at run time,
//   so textures stay sharp and tiling. "bounce" bakes only light off other surfaces (direct light stays live), "all"
//   bakes direct light too.
//   Each light can say otherwise for itself (its Baked Light setting): live or baked whatever the recipe.
// - complete: the final lit colour, surface times light (plus what glows), in one image: drawn unlit, the cheapest at
//   run time, with no live light and no tiling detail (Max's CompleteMap).
// - occlusion: how enclosed each point is, no light at all; works under live lights. In a texture or per vertex.
// - material: procedural materials as plain images (base colour, roughness, metalness, emission, the normal, the height
//   before it is one), no light.

/** One output of a recipe. Sizes are an atlas's side in texels; distances are metres. */
export type BakeOutput =
  | {
      kind: "lightmap";
      light: "bounce" | "all";
      size: number;
      /** The preview's. */
      samples: number;
      bounces?: number;
      probesPerMetre?: number;
      /** "preview" (when left out): seconds, approximate. "traced": path traced by boa-ray, with the light's direction. */
      engine?: "preview" | "traced";
      /** The traced bake's: how clean each part is before denoising, as a share of its own light (0.1), and the most passes (4096). */
      noise?: number;
      passes?: number;
    }
  | { kind: "complete"; size: number; samples: number; bounces?: number; probesPerMetre?: number }
  | { kind: "occlusion"; target: "texture" | "vertices"; size?: number; rays: number; distance: number }
  | { kind: "material"; size: number; elements: MaterialElement[]; apply: boolean };

/** What of a material a bake writes, an image each. */
export const MATERIAL_ELEMENTS = ["baseColor", "roughness", "metalness", "emission", "normal", "height"] as const;
export type MaterialElement = (typeof MATERIAL_ELEMENTS)[number];
/** The most a normal or a height takes, in texels a side: their numbers are kept whole while they are worked on. */
export const LARGEST_RELIEF = 4096;

export interface BakeRecipe {
  id: string;
  name: string;
  /** What it is for, a sentence, shown beside it and read by agents. */
  note?: string;
  /** Max's map channel the bake's UVs are on (2: the texturing UVs stay on 1). Per-vertex outputs need none. */
  channel: number;
  /**
   * Whether the objects are unwrapped together for baking first: "missing" (the default) when any lacks UVs on the
   * channel, "always" every time, "never" (they must have them already).
   */
  unwrap?: "missing" | "always" | "never";
  outputs: BakeOutput[];
}

export const BUILT_IN_RECIPES: readonly BakeRecipe[] = [
  {
    id: "lightmap",
    name: "Lightmap",
    note: "The bounced light in a lightmap; the lights' direct light stays live. For a scene whose lights still move or switch.",
    channel: 2,
    outputs: [{ kind: "lightmap", light: "bounce", size: 1024, samples: 64 }],
  },
  {
    id: "lightmap-all",
    name: "Lightmap, all light",
    note: "Direct and bounced light in a lightmap; the lights are off on what is baked. For a scene whose lights stay as they are.",
    channel: 2,
    outputs: [{ kind: "lightmap", light: "all", size: 1024, samples: 64 }],
  },
  {
    id: "lightmap-traced",
    name: "Lightmap, path traced",
    note: "All light in a lightmap, path traced by boa-ray, for the quality of a render: light through narrow gaps, contact shadows, sun and sky, and normal maps that still read. Seconds to minutes. A light set to Live keeps its direct light out of it.",
    channel: 2,
    outputs: [{ kind: "lightmap", light: "all", engine: "traced", size: 1024, samples: 64 }],
  },
  {
    id: "complete",
    name: "Complete",
    note: "The final lit colour in one image, drawn unlit: the cheapest to show (a web viewer, a phone), with no live light.",
    channel: 2,
    outputs: [{ kind: "complete", size: 1024, samples: 64 }],
  },
  {
    id: "occlusion",
    name: "Ambient occlusion",
    note: "How enclosed each point is, in a texture, with no light in it: it darkens crevices under any lighting.",
    channel: 2,
    outputs: [{ kind: "occlusion", target: "texture", size: 512, rays: 24, distance: 0.5 }],
  },
  {
    id: "occlusion-vertices",
    name: "Ambient occlusion per vertex",
    note: "Occlusion stored with the object, a value at each of its vertices as they are, drawn by the Baked looks. Not what a material's `occlusion` attribute reads: the views and the cooker bake that themselves, finer (big faces split where it changes, a reach of a tenth of the asset), so a material that reads it needs no recipe.",
    channel: 2,
    unwrap: "never",
    outputs: [{ kind: "occlusion", target: "vertices", rays: 32, distance: 0.5 }],
  },
  {
    id: "material",
    name: "Material to textures",
    note: "Procedural materials as plain images (base colour, roughness, metalness) and a new material of them, given to the objects.",
    channel: 2,
    outputs: [{ kind: "material", size: 1024, elements: ["baseColor", "roughness", "metalness"], apply: true }],
  },
];

/** The recipe of this id: the scene's own first, then the built-in ones. */
export function recipeById(own: readonly BakeRecipe[] | undefined, id: string): BakeRecipe | undefined {
  return own?.find((r) => r.id === id) ?? BUILT_IN_RECIPES.find((r) => r.id === id);
}

/** Whether a recipe's outputs need bake UVs (any image on the channel). */
export const needsUVs = (recipe: BakeRecipe) => recipe.outputs.some((o) => !(o.kind === "occlusion" && o.target === "vertices"));

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const whole = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
const ELEMENTS = new Set<string>(MATERIAL_ELEMENTS);

/** What is wrong with an output, or null. */
function outputProblem(o: unknown): string | null {
  if (!isRecord(o)) return "an output isn't an object";
  const size = (v: unknown) => whole(v, 16, 8192);
  const optional = (v: unknown, lo: number, hi: number) => v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi);
  switch (o.kind) {
    case "lightmap":
      if (o.light !== "bounce" && o.light !== "all") return 'a lightmap\'s light is "bounce" or "all"';
      if (!size(o.size) || !whole(o.samples, 1, 1024)) return "a lightmap takes a size of 16 to 8192 and 1 to 1024 samples";
      if (o.engine !== undefined && o.engine !== "preview" && o.engine !== "traced") return 'a lightmap\'s engine is "preview" or "traced"';
      if (!optional(o.noise, 0, 1) || (o.passes !== undefined && !whole(o.passes, 1, 65536))) return "a traced lightmap's noise is 0 to 1 and its passes 1 to 65536";
      if (!optional(o.bounces, 0, 8) || !optional(o.probesPerMetre, 0.05, 24)) return "a lightmap's bounces are 0 to 8 and its probes a metre 0.05 to 24";
      return null;
    case "complete":
      if (!size(o.size) || !whole(o.samples, 1, 1024)) return "a complete bake takes a size of 16 to 8192 and 1 to 1024 samples";
      if (!optional(o.bounces, 0, 8) || !optional(o.probesPerMetre, 0.05, 24)) return "a complete bake's bounces are 0 to 8 and its probes a metre 0.05 to 24";
      return null;
    case "occlusion":
      if (o.target !== "texture" && o.target !== "vertices") return 'occlusion\'s target is "texture" or "vertices"';
      if (o.target === "texture" && !size(o.size)) return "occlusion in a texture takes a size of 16 to 8192";
      if (!whole(o.rays, 1, 512) || !positive(o.distance)) return "occlusion takes 1 to 512 rays and a distance in metres above 0";
      return null;
    case "material":
      if (!size(o.size)) return "a material bake takes a size of 16 to 8192";
      if (!Array.isArray(o.elements) || !o.elements.length || !o.elements.every((e) => ELEMENTS.has(e as string))) return `a material bake's elements are some of ${MATERIAL_ELEMENTS.join(", ")}`;
      if ((o.size as number) > LARGEST_RELIEF && o.elements.some((e) => e === "normal" || e === "height")) return `a normal and a height go up to ${LARGEST_RELIEF} texels a side`;
      if (typeof o.apply !== "boolean") return "a material bake says whether it gives the objects the new material (apply)";
      return null;
    default:
      return `"${String(o.kind)}" isn't a kind of bake: lightmap, complete, occlusion or material`;
  }
}

/** What is wrong with a recipe, said as a person would fix it, or null. */
export function recipeProblem(r: unknown): string | null {
  if (!isRecord(r)) return "a recipe is an object";
  if (typeof r.id !== "string" || !r.id) return "a recipe needs an id";
  if (typeof r.name !== "string" || !r.name.trim()) return `recipe ${r.id} needs a name`;
  if (r.note !== undefined && typeof r.note !== "string") return `recipe ${r.id}'s note is text`;
  if (!whole(r.channel, 1, 99)) return `recipe ${r.id}'s channel is 1 to 99`;
  if (r.unwrap !== undefined && r.unwrap !== "missing" && r.unwrap !== "always" && r.unwrap !== "never") return `recipe ${r.id}'s unwrap is "missing", "always" or "never"`;
  if (!Array.isArray(r.outputs) || !r.outputs.length) return `recipe ${r.id} has no outputs`;
  for (const o of r.outputs) {
    const p = outputProblem(o);
    if (p) return `recipe ${r.id}: ${p}`;
  }
  if (r.outputs.filter((o) => isRecord(o) && (o.kind === "lightmap" || o.kind === "complete")).length > 1) return `recipe ${r.id} has more than one lightmap or complete bake: an object holds one lightmap`;
  return null;
}

/**
 * Whether a light's direct light goes into a lightmap: its own Baked Light setting, or the recipe's when that is "auto".
 * Its bounces are baked either way. A dome, and a sun's sky, are always baked: the views take their diffuse light off
 * what wears a lightmap.
 */
export const bakesDirect = (params: Record<string, unknown>, recipe: "bounce" | "all"): boolean => (params.bakedLight === "baked" ? true : params.bakedLight === "live" ? false : recipe === "all");
