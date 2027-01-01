<script setup lang="ts">
// Rendering > Bake… (0, Max's Render To Texture key): pick the objects, pick a recipe, Bake. The built-in recipes are read-only; Duplicate keeps a copy in the scene whose settings can be
// changed here. What a bake made is seen in a view's shading menu (Baked, Baked Light Only, Occlusion, Complete), one
// view baked beside one live as the comparison. lib/bake/recipes.ts runs it, as `studio.bake` and the `bake` tool do.
import { BUILT_IN_RECIPES, type BakeOutput, type BakeRecipe } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";
import WaitingLight from "./WaitingLight.vue";
import { baking } from "../lib/bake/light.ts";
import { allRecipes, bakeWindowOpen, deleteRecipe, duplicateRecipe, runRecipe, saveRecipe, selectedRecipe } from "../lib/bake/recipes.ts";
import { recipeHooks } from "../lib/script.ts";
import { lightSaid } from "../lib/program/bakes.ts";
import { programJobs, programRenders } from "../lib/program/program.ts";
import { farText, isOver, isUnderWay, leftText, openQueue, stopRenderThere } from "../lib/program/queue.ts";
import { place } from "../lib/program/installed.ts";
import { docVersion, model, problem, selected } from "../lib/studio.ts";
import ToolWindow from "./ToolWindow.vue";

const recipes = computed(() => {
  void docVersion.value;
  return allRecipes();
});
const recipe = computed(() => recipes.value.find((r) => r.id === selectedRecipe.value) ?? recipes.value[0]!);
const builtIn = computed(() => BUILT_IN_RECIPES.some((r) => r.id === recipe.value.id));
const objects = computed(() => {
  void docVersion.value;
  return selected.value.map((id) => model.doc.nodes[id]?.name).filter((n): n is string => !!n);
});
const result = ref("");
watch(selectedRecipe, () => (result.value = ""));
/** The one handed to the local program last, while it is there. */
const handed = ref("");
const there = computed(() => programJobs.value.find((j) => j.id === handed.value) ?? null);
const thereSays = computed(() => {
  const job = there.value;
  if (!job) return "";
  if (job.state === "waiting") return `Waits in line${job.before ? `, behind ${job.before === 1 ? "one other" : `${job.before} others`}` : ""}${job.passes ? `, its ${job.passes} passes kept` : ""}. You can close this ${place}.${job.why ? ` ${job.why}` : ""}`;
  if (isUnderWay(job)) return `${job.state === "preparing" ? "Reads the scene" : ["Baking", farText(job), leftText(job)].filter(Boolean).join(", ")}. You can close this ${place}.`;
  if (job.state === "failed") return `It couldn't be baked: ${job.why}`;
  if (job.state === "stopped") return "Stopped: nothing changed.";
  return [job.saved ? lightSaid.value : "", `${job.passes} passes in ${Math.round(job.seconds)} s.`, ...job.notes].filter(Boolean).join(" ");
});

const SIZES = [256, 512, 1024, 2048, 4096];
const KINDS: Record<BakeOutput["kind"], string> = { lightmap: "Lightmap", complete: "Complete", occlusion: "Ambient occlusion", material: "Material to textures" };
const ELEMENTS = [
  ["baseColor", "Base colour"],
  ["roughness", "Roughness"],
  ["metalness", "Metalness"],
  ["emission", "Emission"],
  ["normal", "Normal"],
  ["height", "Height"],
] as const;

/** One setting of one output of the scene's own recipe changed, kept at once. */
function change(index: number, patch: Partial<BakeOutput>) {
  const next: BakeRecipe = { ...recipe.value, outputs: recipe.value.outputs.map((o, k) => (k === index ? ({ ...o, ...patch } as BakeOutput) : o)) };
  keep(next);
}
function rename(name: string) {
  if (name.trim()) keep({ ...recipe.value, name: name.trim() });
}
function keep(next: BakeRecipe) {
  try {
    saveRecipe(next);
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  }
}
function toggleElement(index: number, element: string, on: boolean) {
  const o = recipe.value.outputs[index];
  if (o?.kind !== "material") return;
  const elements = on ? [...new Set([...o.elements, element])] : o.elements.filter((e) => e !== element);
  if (elements.length) change(index, { elements } as never);
}
function duplicate() {
  selectedRecipe.value = duplicateRecipe(recipe.value).id;
}
function remove() {
  const id = recipe.value.id;
  deleteRecipe(id);
  selectedRecipe.value = BUILT_IN_RECIPES[0]!.id;
}

async function bake() {
  result.value = lightSaid.value = "";
  try {
    const r = await runRecipe([...selected.value], recipe.value.id, recipeHooks(), "person");
    handed.value = r.made.find((m) => m.job)?.job ?? "";
    if (r.made.every((m) => m.job)) return;
    const what = r.made.filter((m) => !m.job).map((m) => (m.material ? `the material ${m.material}${m.height ? `, its height black at ${m.height.black} m and white at ${m.height.white} m` : ""}` : m.kind === "occlusion" && m.target === "vertices" ? "occlusion per vertex" : KINDS[m.kind].toLowerCase())).join(", ");
    result.value = `Baked ${what} for ${r.objects.length === 1 ? r.objects[0] : `${r.objects.length} objects`} in ${(r.ms / 1000).toFixed(1)} s${r.unwrapped ? ", unwrapped together on channel " + recipe.value.channel + " first" : ""}.${r.warnings?.length ? ` ${r.warnings.join(" ")}` : ""}`;
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  }
}
const progress = computed(() => (baking.value ? Math.round((100 * baking.value.samples) / Math.max(1, baking.value.total)) : 0));
</script>

<template>
  <ToolWindow v-if="bakeWindowOpen" name="bake" title="Bake" :width="340" @close="bakeWindowOpen = false">
    <WaitingLight />
    <div class="space-y-3 p-3">
      <section class="space-y-1">
        <div class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-baseline gap-x-2">
          <span class="text-muted">Objects</span>
          <span v-if="objects.length" class="truncate" :title="objects.join(', ')">{{ objects.length === 1 ? objects[0] : `${objects.length} selected: ${objects.slice(0, 3).join(", ")}${objects.length > 3 ? "…" : ""}` }}</span>
          <span v-else class="text-faint">Select the objects to bake</span>
        </div>
      </section>

      <section class="space-y-1.5">
        <label class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">Recipe</span>
          <select v-model="selectedRecipe" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover">
            <optgroup label="Built in">
              <option v-for="r in recipes.filter((x) => BUILT_IN_RECIPES.some((b) => b.id === x.id))" :key="r.id" :value="r.id">{{ r.name }}</option>
            </optgroup>
            <optgroup v-if="recipes.length > BUILT_IN_RECIPES.length" label="This scene's">
              <option v-for="r in recipes.filter((x) => !BUILT_IN_RECIPES.some((b) => b.id === x.id))" :key="r.id" :value="r.id">{{ r.name }}</option>
            </optgroup>
          </select>
        </label>
        <p v-if="recipe.note" class="text-faint">{{ recipe.note }}</p>
        <div class="flex gap-1.5">
          <button type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover" @click="duplicate">Duplicate</button>
          <button v-if="!builtIn" type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover" @click="remove">Delete</button>
        </div>
      </section>

      <section class="space-y-2 rounded-[3px] border border-rule p-2">
        <label v-if="!builtIn" class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">Name</span>
          <input class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="recipe.name" @change="rename(($event.target as HTMLInputElement).value)" />
        </label>
        <div v-for="(o, k) in recipe.outputs" :key="k" class="space-y-1">
          <div class="font-medium">{{ KINDS[o.kind] }}<span v-if="o.kind === 'occlusion'" class="text-muted">, {{ o.target === "texture" ? "in a texture" : "per vertex" }}</span><span v-if="o.kind === 'lightmap'" class="text-muted">, {{ o.light === "all" ? "all light" : "bounced light" }}{{ o.engine === "traced" ? ", path traced" : "" }}</span></div>
          <template v-if="builtIn">
            <p class="text-faint">
              <template v-if="'size' in o && o.size">{{ o.size }} × {{ o.size }}</template>
              <template v-if="o.kind === 'lightmap' && o.engine === 'traced'">, until within {{ Math.round((o.noise ?? 0.1) * 100) }}% noise, then denoised</template>
              <template v-else-if="'samples' in o">, {{ o.samples }} samples</template>
              <template v-if="o.kind === 'occlusion'">{{ o.target === "texture" ? ", " : "" }}{{ o.rays }} rays, {{ o.distance }} m</template>
              <template v-if="o.kind === 'material'">: {{ o.elements.join(", ") }}{{ o.apply ? ", given to the objects" : "" }}</template>
            </p>
          </template>
          <template v-else>
            <label v-if="'size' in o && (o.kind !== 'occlusion' || o.target === 'texture')" class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
              <span class="text-muted">Size</span>
              <select class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="o.size" @change="change(k, { size: Number(($event.target as HTMLSelectElement).value) })">
                <option v-for="s in SIZES" :key="s" :value="s">{{ s }} × {{ s }}</option>
              </select>
            </label>
            <label v-if="o.kind === 'lightmap'" class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
              <span class="text-muted">Light</span>
              <select class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="o.light" @change="change(k, { light: ($event.target as HTMLSelectElement).value } as never)">
                <option value="bounce">Bounced light (direct stays live)</option>
                <option value="all">All light</option>
              </select>
            </label>
            <label v-if="o.kind === 'lightmap'" class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
              <span class="text-muted">Baker</span>
              <select class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="o.engine ?? 'preview'" @change="change(k, { engine: ($event.target as HTMLSelectElement).value } as never)">
                <option value="preview">Preview (seconds, approximate)</option>
                <option value="traced">Path traced (boa-ray)</option>
              </select>
            </label>
            <label v-if="o.kind === 'lightmap' && o.engine === 'traced'" class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2" title="How clean each part is before denoising, as a share of its own light. Lower takes longer.">
              <span class="text-muted">Noise (%)</span>
              <input type="number" min="1" max="100" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="Math.round((o.noise ?? 0.1) * 100)" @change="change(k, { noise: Math.min(100, Math.max(1, Number(($event.target as HTMLInputElement).value) || 10)) / 100 } as never)" />
            </label>
            <label v-if="'samples' in o && !(o.kind === 'lightmap' && o.engine === 'traced')" class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
              <span class="text-muted">Samples</span>
              <input type="number" min="1" max="1024" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="o.samples" @change="change(k, { samples: Math.round(Number(($event.target as HTMLInputElement).value)) } as never)" />
            </label>
            <template v-if="o.kind === 'occlusion'">
              <label class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
                <span class="text-muted">Where</span>
                <select class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="o.target" @change="change(k, { target: ($event.target as HTMLSelectElement).value, size: o.size ?? 512 } as never)">
                  <option value="texture">In a texture</option>
                  <option value="vertices">Per vertex</option>
                </select>
              </label>
              <label class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
                <span class="text-muted">Rays</span>
                <input type="number" min="1" max="512" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="o.rays" @change="change(k, { rays: Math.round(Number(($event.target as HTMLInputElement).value)) } as never)" />
              </label>
              <label class="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-2">
                <span class="text-muted">Distance (m)</span>
                <input type="number" min="0.001" step="0.05" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5" :value="o.distance" @change="change(k, { distance: Number(($event.target as HTMLInputElement).value) } as never)" />
              </label>
            </template>
            <template v-if="o.kind === 'material'">
              <div class="flex flex-wrap gap-x-3 gap-y-1">
                <label v-for="[id, label] in ELEMENTS" :key="id" class="flex items-center gap-1">
                  <input type="checkbox" :checked="o.elements.includes(id)" @change="toggleElement(k, id, ($event.target as HTMLInputElement).checked)" />
                  {{ label }}
                </label>
              </div>
              <label class="flex items-center gap-1">
                <input type="checkbox" :checked="o.apply" @change="change(k, { apply: ($event.target as HTMLInputElement).checked } as never)" />
                Give the objects the new material
              </label>
            </template>
          </template>
        </div>
      </section>

      <section class="space-y-1.5">
        <button
          type="button"
          class="h-7 w-full rounded-[3px] border border-rule bg-sunken font-medium hover:bg-hover disabled:opacity-50"
          :disabled="!objects.length || !!baking"
          @click="bake"
        >
          {{ baking ? `${baking.stage ?? "Baking"}… ${progress}%` : "Bake" }}
        </button>
        <div v-if="baking" class="h-1 overflow-hidden rounded-full bg-sunken"><div class="h-full bg-accent" :style="{ width: `${progress}%` }" /></div>
        <button v-if="baking?.cancel" type="button" class="h-6 w-full rounded-[3px] border border-rule hover:bg-hover" @click="baking.cancel()">Stop</button>
        <p v-if="result" class="text-muted">{{ result }}</p>
        <div v-if="thereSays" class="space-y-1.5" role="status">
          <p :class="there?.state === 'failed' ? 'text-red-300' : 'text-muted'">{{ thereSays }}</p>
          <div v-if="there && !isOver(there)" class="flex gap-1.5">
            <button type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover" @click="stopRenderThere(there.id)">Stop</button>
            <button type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover" @click="openQueue">Render Queue</button>
          </div>
        </div>
        <p v-else-if="programRenders && recipe.outputs.some((o) => o.kind === 'lightmap' && o.engine === 'traced')" class="text-faint">Path traced light is baked in the Render Queue, and goes on with this {{ place }} closed.</p>
        <p class="text-faint">See it in a view's shading menu: Baked, Baked Light Only, Occlusion or Complete. One view baked beside one live is the comparison.</p>
      </section>
    </div>
  </ToolWindow>
</template>
