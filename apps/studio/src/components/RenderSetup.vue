<script setup lang="ts">
// Max's Render Setup (F10): Common, with what to render and at what size, and Renderer, with the Assign Renderer
// slots and their settings. The sizes and passes are the scene's and save with it; which renderer is each machine's,
// as what a browser can run differs.
import { useLocalStorage } from "@vueuse/core";
import { computed } from "vue";

import { hasAnimation, timeRange } from "../lib/animation.ts";
import { activeShadeDenoise, activeShadeTracer } from "../lib/render/activeShade.ts";
import { denoiseQuality } from "../lib/render/denoise.ts";
import { canSaveToFolder, chooseOutputFolder, framesToRender, outputFolder, productionRenderer, renderOutput, renderSettings, sceneCameras, setRenderSettings, setupOpen, startFromSetup } from "../lib/render/render.ts";
import { choiceModel, RENDERER_CHOICES } from "../lib/render/renderers.ts";
import { activeShadeTextures, TEXTURE_SIZES } from "../lib/render/textureSize.ts";
import { programOffered } from "../lib/program/program.ts";
import ProgramSettings from "./ProgramSettings.vue";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

const productionChoice = choiceModel(productionRenderer);
const activeShadeChoice = choiceModel(activeShadeTracer);

const tab = useLocalStorage<"common" | "renderer">("3js-studio:render-setup-tab", "common");
const lockAspect = useLocalStorage("3js-studio:render-setup-lock-aspect", false);

const PRESETS = [
  [640, 480],
  [800, 600],
  [1280, 720],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
  [1080, 1080],
  [1080, 1920],
] as const;
const preset = computed(() => {
  const { width, height } = renderSettings.value;
  return PRESETS.findIndex(([w, h]) => w === width && h === height);
});
const aspect = computed(() => renderSettings.value.width / Math.max(renderSettings.value.height, 1));
function choosePreset(event: Event) {
  const p = PRESETS[Number((event.target as HTMLSelectElement).value)];
  if (p) setRenderSettings({ width: p[0], height: p[1] });
}
function setWidth(width: number) {
  setRenderSettings(lockAspect.value ? { width, height: Math.max(16, Math.round(width / aspect.value)) } : { width });
}
function setHeight(height: number) {
  setRenderSettings(lockAspect.value ? { height, width: Math.max(16, Math.round(height * aspect.value)) } : { height });
}
const frames = computed(() => framesToRender().length);
const tabClass = (on: boolean) => `h-7 flex-1 border-b-2 ${on ? "border-sodium font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`;
const select = "h-7 w-full rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover";
const row = "flex items-center justify-between gap-2";
</script>

<template>
  <ToolWindow v-if="setupOpen" name="render-setup" title="Render Setup" :width="360" @close="setupOpen = false">
    <div class="flex border-b border-rule px-2" role="tablist" aria-label="Render Setup">
      <button type="button" role="tab" :aria-selected="tab === 'common'" :class="tabClass(tab === 'common')" @click="tab = 'common'">Common</button>
      <button type="button" role="tab" :aria-selected="tab === 'renderer'" :class="tabClass(tab === 'renderer')" @click="tab = 'renderer'">Renderer</button>
    </div>

    <div v-if="tab === 'common'" class="space-y-4 p-3">
      <section class="space-y-1.5">
        <h3 class="font-semibold">Time Output</h3>
        <label class="flex items-center gap-2"><input type="radio" class="accent-sodium" :checked="renderSettings.time === 'single'" @change="setRenderSettings({ time: 'single' })" />Single</label>
        <label class="flex items-center gap-2"><input type="radio" class="accent-sodium" :checked="renderSettings.time === 'segment'" @change="setRenderSettings({ time: 'segment' })" />Active Time Segment: {{ timeRange.start }} to {{ timeRange.end }}</label>
        <div class="flex items-center gap-2">
          <label class="flex items-center gap-2"><input type="radio" class="accent-sodium" :checked="renderSettings.time === 'range'" @change="setRenderSettings({ time: 'range' })" />Range</label>
          <Spinner class="w-16" :model-value="renderSettings.rangeStart" label="Range start" integer :step="1" :disabled="renderSettings.time !== 'range'" @update:model-value="setRenderSettings({ rangeStart: $event })" />
          <span class="text-muted">to</span>
          <Spinner class="w-16" :model-value="renderSettings.rangeEnd" label="Range end" integer :step="1" :disabled="renderSettings.time !== 'range'" @update:model-value="setRenderSettings({ rangeEnd: $event })" />
        </div>
        <label :class="row"><span class="text-muted">Every Nth Frame</span><Spinner class="w-16" :model-value="renderSettings.every" label="Every Nth Frame" integer :step="1" :min="1" @update:model-value="setRenderSettings({ every: $event })" /></label>
        <template v-if="renderSettings.time !== 'single'">
          <div v-if="canSaveToFolder" :class="row">
            <span class="text-muted">Save File</span>
            <span class="flex min-w-0 items-center gap-1.5">
              <span class="truncate" :class="outputFolder ? '' : 'text-muted'">{{ outputFolder ? outputFolder.name : "A zip at the end" }}</span>
              <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule px-2 hover:bg-hover" @click="chooseOutputFolder">Folder...</button>
              <button v-if="outputFolder" type="button" class="h-6 shrink-0 rounded-[3px] border border-rule px-2 hover:bg-hover" @click="outputFolder = null">Clear</button>
            </span>
          </div>
          <p class="text-muted">
            {{ frames }} {{ frames === 1 ? "frame" : "frames" }},
            {{ outputFolder ? `each written into ${outputFolder.name} as it finishes.` : "saved as a zip of PNGs when they finish." }}
            <template v-if="!hasAnimation">Nothing in this scene is animated yet.</template>
          </p>
        </template>
      </section>

      <section class="space-y-1.5">
        <h3 class="font-semibold">Output Size</h3>
        <select :class="select" aria-label="Output size preset" :value="preset" @change="choosePreset">
          <option :value="-1" disabled>Custom</option>
          <option v-for="(p, k) in PRESETS" :key="k" :value="k">{{ p[0] }} × {{ p[1] }}</option>
        </select>
        <label :class="row"><span class="text-muted">Width</span><Spinner class="w-24" :model-value="renderSettings.width" label="Width" integer :step="1" :min="16" :max="8192" @update:model-value="setWidth" /></label>
        <label :class="row"><span class="text-muted">Height</span><Spinner class="w-24" :model-value="renderSettings.height" label="Height" integer :step="1" :min="16" :max="8192" @update:model-value="setHeight" /></label>
        <div :class="row">
          <label class="flex items-center gap-2"><input v-model="lockAspect" type="checkbox" class="size-3.5 accent-sodium" />Lock aspect</label>
          <span class="text-muted">Image Aspect {{ aspect.toFixed(3) }}</span>
        </div>
      </section>

      <section class="space-y-1.5">
        <h3 class="font-semibold">Render Output</h3>
        <p class="text-muted">Save a single image from the Rendered Frame Window. A sequence saves itself.</p>
      </section>
    </div>

    <div v-else class="space-y-4 p-3">
      <section class="space-y-1.5">
        <h3 class="font-semibold">Assign Renderer</h3>
        <label class="grid grid-cols-[6rem_1fr] items-center gap-2">
          <span class="text-muted">Production</span>
          <select v-model="productionChoice" :class="select" aria-label="Production renderer">
            <option v-for="c in RENDERER_CHOICES" :key="c.value" :value="c.value" :disabled="c.disabled">{{ c.label }}</option>
          </select>
        </label>
        <label class="grid grid-cols-[6rem_1fr] items-center gap-2">
          <span class="text-muted">ActiveShade</span>
          <select v-model="activeShadeChoice" :class="select" aria-label="ActiveShade renderer">
            <option v-for="c in RENDERER_CHOICES" :key="c.value" :value="c.value" :disabled="c.disabled">{{ c.label }}</option>
          </select>
        </label>
        <p class="text-muted">boa-ray's ActiveShade opens in the Rendered Frame Window; the others run in the perspective view.</p>
        <label :class="row" title="boa-ray: how large ActiveShade reads the scene's pictures. Smaller takes less of the GPU's memory. A scene that doesn't fit goes down a size by itself; a Render always uses them whole.">
          <span class="text-muted">ActiveShade textures</span>
          <select v-model.number="activeShadeTextures" class="h-7 w-28 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" aria-label="ActiveShade texture size">
            <option v-for="s in TEXTURE_SIZES" :key="s.value" :value="s.value">{{ s.label }}</option>
          </select>
        </label>
      </section>

      <section class="space-y-1.5">
        <h3 class="font-semibold">Sampling</h3>
        <label :class="row"><span class="text-muted">Production passes</span><Spinner class="w-24" :model-value="renderSettings.passes" label="Production passes" integer :step="16" :min="1" :max="65536" @update:model-value="setRenderSettings({ passes: $event })" /></label>
        <label :class="row" title="boa-ray and MuTracer; three-gpu-pathtracer keeps its own"><span class="text-muted">Bounces</span><Spinner class="w-24" :model-value="renderSettings.maxDepth" label="Bounces" integer :step="1" :min="1" :max="64" @update:model-value="setRenderSettings({ maxDepth: $event })" /></label>
      </section>

      <!-- V-Ray's Global Illumination rollout (its GI tab in Max): the GI caustics, the scene's and saved with it. -->
      <section class="space-y-1.5" title="boa-ray and exported .vrscene files; MuTracer and three-gpu-pathtracer keep every way light takes">
        <h3 class="font-semibold">Global Illumination</h3>
        <label class="flex items-center gap-2"><input type="checkbox" class="size-3.5 accent-sodium" :checked="renderSettings.refractCaustics" @change="setRenderSettings({ refractCaustics: ($event.target as HTMLInputElement).checked })" />Refractive GI caustics</label>
        <label class="flex items-center gap-2"><input type="checkbox" class="size-3.5 accent-sodium" :checked="renderSettings.reflectCaustics" @change="setRenderSettings({ reflectCaustics: ($event.target as HTMLInputElement).checked })" />Reflective GI caustics</label>
      </section>

      <section class="space-y-1.5">
        <h3 class="font-semibold">Denoiser</h3>
        <label :class="row">
          <span class="text-muted">Production</span>
          <select v-model="denoiseQuality" class="h-7 w-28 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" aria-label="Production denoiser">
            <option value="off">Off</option>
            <option value="fast">Fast</option>
            <option value="high">High</option>
          </select>
        </label>
        <label class="flex items-center gap-2"><input v-model="activeShadeDenoise" type="checkbox" class="size-3.5 accent-sodium" />Denoise ActiveShade</label>
      </section>

      <ProgramSettings v-if="programOffered" />
    </div>

    <!-- As in Max, under every tab: which view renders. A camera chosen here renders whichever view is active. -->
    <label class="grid grid-cols-[6rem_1fr] items-center gap-2 border-t border-rule px-3 pt-3">
      <span class="text-muted">View to Render</span>
      <select :class="select" aria-label="View to Render" :value="renderSettings.camera && sceneCameras.some((c) => c.id === renderSettings.camera) ? renderSettings.camera : ''" @change="setRenderSettings({ camera: ($event.target as HTMLSelectElement).value || undefined })">
        <option value="">Active view</option>
        <option v-for="c in sceneCameras" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
    </label>
    <footer class="flex items-center justify-between gap-2 p-3">
      <span class="text-muted">{{ renderOutput }}</span>
      <button type="button" class="h-7 rounded-[3px] bg-sodium/90 px-4 font-semibold text-sunken hover:bg-sodium" @click="startFromSetup">Render</button>
    </footer>
  </ToolWindow>
</template>
