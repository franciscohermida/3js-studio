// Bakes run from a recipe: the recipe's outputs made in order for a set of
// objects, the objects unwrapped together first when the recipe needs bake UVs and they have none, and what each output
// made written to the objects (`node.bake`) in one undo step, so the views' looks can show it. A person's Bake window,
// the script API's `studio.bake` and the agents' `bake` tool all come here.
import { BUILT_IN_RECIPES, needsUVs, recipeById, recipeProblem, type BakeOutput, type BakeRecipe, type Id, type NodeBake } from "@3js-studio/scene";
import { diffuseColor, materialEmissive, texture, uv } from "three/tsl";
import { useLocalStorage } from "@vueuse/core";
import { ref } from "vue";
import { programRenders } from "../program/program.ts";
import { addAsset } from "../materials/assets.ts";
import { actions, model } from "../studio.ts";
import { bakeLight, baking, bakeMeshes, lightMapTexture } from "./light.ts";
import { bakeMaterial, encodeAtlas, type MaterialBake, renderAtlas } from "./material.ts";
import type { BakedHeight } from "./relief.ts";
import { bakeOcclusionTexture, bakeOcclusionVertices } from "./occlusion.ts";

/** Whether the Bake window is open (Rendering > Bake…, 0), and the recipe it has chosen, each person's own. */
export const bakeWindowOpen = ref(false);
export const selectedRecipe = useLocalStorage("3js-studio:bake-recipe", "lightmap");
/** The menu's action; studio.ts calls it once everything has loaded (this module is in its import cycle, through script.ts). */
export function registerRecipes(): void {
  actions.register("render.bake", () => (bakeWindowOpen.value = !bakeWindowOpen.value));
}

/** Every recipe a scene can use: the built-in ones, then the scene's own. */
export function allRecipes(): BakeRecipe[] {
  return [...BUILT_IN_RECIPES, ...(model.doc.bakeRecipes ?? [])];
}

/** A recipe by id, or one written out whole (checked); throws saying what is wrong. */
export function resolveRecipe(which: string | BakeRecipe): BakeRecipe {
  if (typeof which === "string") {
    const found = recipeById(model.doc.bakeRecipes, which);
    if (!found) throw new Error(`No recipe "${which}". The recipes: ${allRecipes().map((r) => r.id).join(", ")}.`);
    return found;
  }
  const problem = recipeProblem(which);
  if (problem) throw new Error(problem);
  return which;
}

/** What a recipe needs from the page that only the script API has: laying UVs out, and making a material of images. */
export interface RecipeHooks {
  unwrap(ids: Id[], channel: number): void;
  /** The new material's name; null when nobody was given one, which `bake.notes` then says. */
  applyMaterial(ids: Id[], bake: MaterialBake, channel: number): string | null;
}

export interface BakeResult {
  recipe: string;
  objects: string[];
  /** What each output made: an image's asset key, a material's name, or for vertices how many objects. */
  made: { kind: BakeOutput["kind"]; target?: string; asset?: string; /** A bake handed to the local program: its light comes later. */ job?: string; material?: string; objects?: number; /** A height's black and white, in metres. */ height?: BakedHeight }[];
  unwrapped: boolean;
  /** What a baker left out or approximated. */
  warnings?: string[];
  ms: number;
}

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

/** Whether every object is drawn with UVs on the channel. */
function hasUVs(ids: Id[], channel: number): boolean {
  try {
    bakeMeshes(ids, channel);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs a recipe on these objects. `by`: whose bake it is in the local program's line, where path traced light goes while renders do; "tab"
 * bakes it here.
 */
export async function runRecipe(ids: Id[], which: string | BakeRecipe, hooks: RecipeHooks, by: "person" | "agent" | "tab" = "tab"): Promise<BakeResult> {
  const started = performance.now();
  const recipe = resolveRecipe(which);
  const nodes = ids.filter((id) => model.doc.nodes[id]);
  if (!nodes.length) throw new Error("Select the objects to bake.");
  const channel = recipe.channel;
  let unwrapped = false;
  if (needsUVs(recipe)) {
    const mode = recipe.unwrap ?? "missing";
    if (mode === "always" || (mode === "missing" && !hasUVs(nodes, channel))) {
      hooks.unwrap(nodes, channel);
      unwrapped = true;
      // The new UVs are drawn on the views' next update: wait for them.
      for (let k = 0; k < 120 && !hasUVs(nodes, channel); k++) await frame();
    }
    bakeMeshes(nodes, channel);
  }
  // What the outputs write to each object, put on in one step at the end (a light bake writes its own part as it ends).
  const extra: Partial<NodeBake> = { recipe: recipe.id, channel };
  const perNode = new Map<Id, Partial<NodeBake>>();
  const made: BakeResult["made"] = [];
  const warnings: string[] = [];
  const goes = (o: BakeRecipe["outputs"][number]) => by !== "tab" && programRenders.value && o.kind === "lightmap" && o.engine === "traced";
  // What the local program bakes is handed over last: its light is for the scene as the recipe leaves it, a new material on the objects too.
  for (const output of recipe.outputs.toSorted((a, b) => Number(goes(a)) - Number(goes(b)))) {
    if (output.kind === "lightmap" && output.engine === "traced") {
      const { bakeTraced, tracedInput } = await import("./traced.ts");
      const options = { size: output.size, light: output.light, noise: output.noise, passes: output.passes, channel };
      if (goes(output) && by !== "tab") {
        if (baking.value) throw new Error("A bake is already running.");
        const { handBake } = await import("../program/bakes.ts");
        const stop = new AbortController();
        baking.value = { samples: 0, total: 1, stage: "Writing the scene", cancel: () => stop.abort(new Error("The bake was stopped.")) };
        try {
          made.push({ kind: "lightmap", job: await handBake(by, () => tracedInput(nodes, options, recipe.id), stop.signal) });
        } finally {
          baking.value = null;
        }
        continue;
      }
      const traced = await bakeTraced(nodes, options, recipe.id);
      warnings.push(...traced.warnings);
      made.push({ kind: "lightmap", asset: traced.key });
    } else if (output.kind === "lightmap") {
      const key = await bakeLight(nodes, { size: output.size, samples: output.samples, light: output.light, bounces: output.bounces, probesPerMetre: output.probesPerMetre, channel });
      made.push({ kind: "lightmap", asset: key });
    } else if (output.kind === "complete") {
      const key = await bakeLight(nodes, { size: output.size, samples: output.samples, light: "all", bounces: output.bounces, probesPerMetre: output.probesPerMetre, channel });
      const light = await lightMapTexture(key, channel);
      // The surface's colour times the light it received, plus what it gives off: the "Baked" look, written down.
      const pixels = await renderAtlas(bakeMeshes(nodes, channel), output.size, channel, () => diffuseColor.rgb.mul(texture(light, uv(channel - 1)).rgb).div(Math.PI).add(materialEmissive));
      const asset = await addAsset("complete.png", "image/png", await encodeAtlas(pixels, output.size, { srgb: true, dilate: 8 }));
      extra.completeMap = asset;
      made.push({ kind: "complete", asset });
    } else if (output.kind === "occlusion" && output.target === "texture") {
      const asset = await bakeOcclusionTexture(nodes, { size: output.size, rays: output.rays, distance: output.distance, channel });
      extra.occlusionMap = asset;
      made.push({ kind: "occlusion", target: "texture", asset });
    } else if (output.kind === "occlusion") {
      const values = await bakeOcclusionVertices(nodes, { rays: output.rays, distance: output.distance });
      for (const [id, v] of values) perNode.set(id, { ...perNode.get(id), vertexOcclusion: v });
      made.push({ kind: "occlusion", target: "vertices", objects: values.size });
    } else if (output.kind === "material") {
      const bake = await bakeMaterial(nodes, { size: output.size, elements: output.elements, channel });
      const { height } = bake;
      const material = output.apply ? hooks.applyMaterial(nodes, bake, channel) : null;
      if (material) made.push({ kind: "material", material, ...(height && { height }) });
      else for (const [element, asset] of Object.entries(bake.images)) made.push({ kind: "material", target: element, asset, ...(element === "height" && height && { height }) });
      warnings.push(...bake.notes);
    }
  }
  // All of it is on its way in the local program: nothing to write yet.
  if (made.length && made.every((m) => m.job)) return { recipe: recipe.id, objects: nodes.map((id) => model.doc.nodes[id]?.name ?? id), made, unwrapped, ms: Math.round(performance.now() - started) };
  model.transact("Bake", () => {
    for (const id of nodes) {
      const node = model.doc.nodes[id];
      if (!node) continue;
      const bake = { ...(node.bake ?? {}), ...extra, ...perNode.get(id) } as NodeBake;
      model.set(`node:${id}/bake`, bake as never);
    }
  });
  return { recipe: recipe.id, objects: nodes.map((id) => model.doc.nodes[id]?.name ?? id), made, unwrapped, ...(warnings.length && { warnings }), ms: Math.round(performance.now() - started) };
}

/** A copy of a recipe kept in the scene under a new id and name, to be changed: Duplicate in the Bake window. */
export function duplicateRecipe(which: string | BakeRecipe, name?: string): BakeRecipe {
  const source = resolveRecipe(which);
  const taken = new Set(allRecipes().map((r) => r.id));
  let id = `${source.id}-copy`;
  for (let k = 2; taken.has(id); k++) id = `${source.id}-copy-${k}`;
  const copy: BakeRecipe = { ...structuredClone(source), id, name: name ?? `${source.name} copy` };
  saveRecipe(copy);
  return copy;
}

/** Adds or replaces one of the scene's own recipes (a built-in one can't be changed: duplicate it). */
export function saveRecipe(recipe: BakeRecipe): void {
  const problem = recipeProblem(recipe);
  if (problem) throw new Error(problem);
  if (BUILT_IN_RECIPES.some((r) => r.id === recipe.id)) throw new Error(`"${recipe.id}" is a built-in recipe: duplicate it to change it.`);
  const own = model.doc.bakeRecipes ?? [];
  const next = own.some((r) => r.id === recipe.id) ? own.map((r) => (r.id === recipe.id ? recipe : r)) : [...own, recipe];
  model.transact("Save Bake Recipe", () => model.set("scene/bakeRecipes", next as never));
}

/** Removes one of the scene's own recipes. */
export function deleteRecipe(id: string): void {
  const own = model.doc.bakeRecipes ?? [];
  if (!own.some((r) => r.id === id)) throw new Error(`The scene has no recipe "${id}" of its own.`);
  model.transact("Delete Bake Recipe", () => model.set("scene/bakeRecipes", own.filter((r) => r.id !== id).length ? (own.filter((r) => r.id !== id) as never) : undefined));
}

