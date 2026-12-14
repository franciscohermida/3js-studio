<script setup lang="ts">
// The frame window's colour corrections, as V-Ray's VFB lists its layers: each with an on switch and
// its settings, in the order they apply (render/grade.ts), the Display Correction last. Reset puts a
// layer back to V-Ray's defaults.
import { RotateCcw } from "@lucide/vue";

import { defaultGrade, type Grade, grade, type Tonemap } from "../lib/render/grade.ts";
import Spinner from "./Spinner.vue";

type Layer = Exclude<keyof Grade, "display">;
interface Field {
  key: string;
  label: string;
  step: number;
  min?: number;
  max?: number;
  suffix?: string;
}

const LAYERS: { key: Layer; label: string; fields: Field[] }[] = [
  {
    key: "exposure",
    label: "Exposure",
    fields: [
      { key: "exposure", label: "Exposure", step: 0.02, min: -10, max: 10 },
      { key: "highlightBurn", label: "Highlight Burn", step: 0.005, min: 0, max: 1 },
      { key: "contrast", label: "Contrast", step: 0.005, min: -1, max: 1 },
    ],
  },
  {
    key: "whiteBalance",
    label: "White Balance",
    fields: [
      { key: "temperature", label: "Temperature", step: 20, min: 1000, max: 40000, suffix: "K" },
      { key: "tint", label: "Magenta – Green", step: 0.005, min: -1, max: 1 },
    ],
  },
  {
    key: "hueSat",
    label: "Hue / Saturation",
    fields: [
      { key: "hue", label: "Hue", step: 0.5, min: -180, max: 180, suffix: "°" },
      { key: "saturation", label: "Saturation", step: 0.005, min: -1, max: 1 },
      { key: "lightness", label: "Lightness", step: 0.005, min: -1, max: 1 },
    ],
  },
  {
    key: "colorBalance",
    label: "Color Balance",
    fields: [
      { key: "red", label: "Cyan – Red", step: 0.005, min: -1, max: 1 },
      { key: "green", label: "Magenta – Green", step: 0.005, min: -1, max: 1 },
      { key: "blue", label: "Yellow – Blue", step: 0.005, min: -1, max: 1 },
    ],
  },
  {
    key: "filmic",
    label: "Filmic Tonemap",
    fields: [
      { key: "highlightBurn", label: "Highlight Burn", step: 0.005, min: 0, max: 1 },
      { key: "shoulder", label: "Shoulder Strength", step: 0.002, min: 0, max: 1 },
      { key: "linear", label: "Linear Strength", step: 0.002, min: 0, max: 1 },
      { key: "angle", label: "Linear Angle", step: 0.002, min: 0, max: 1 },
      { key: "toe", label: "Toe Strength", step: 0.002, min: 0, max: 1 },
      { key: "whitePoint", label: "White Point", step: 0.05, min: 0.1, max: 100 },
      { key: "gamma", label: "Gamma", step: 0.005, min: 0.1, max: 5 },
    ],
  },
  {
    key: "vignette",
    label: "Vignette",
    fields: [
      { key: "size", label: "Size", step: 0.005, min: 0, max: 1 },
      { key: "feather", label: "Feather", step: 0.005, min: 0, max: 1 },
      { key: "strength", label: "Strength", step: 0.005, min: 0, max: 1 },
    ],
  },
];

const TONEMAPS: { value: Tonemap; label: string }[] = [
  { value: "hable", label: "Hable" },
  { value: "linear", label: "Linear" },
  { value: "ampas", label: "AMPAS" },
  { value: "hejlDawson", label: "Hejl-Dawson" },
  { value: "agx", label: "AgX" },
  { value: "neutral", label: "Khronos PBR Neutral" },
];

/** The fields a filmic type uses: Hable its curve, Linear its burn, the others none. */
function shown(layer: Layer, field: Field): boolean {
  if (layer !== "filmic") return true;
  const type = grade.value.filmic.type;
  if (field.key === "gamma") return true;
  if (field.key === "highlightBurn") return type === "linear";
  return type === "hable";
}

const values = (layer: Layer) =>
  grade.value[layer] as unknown as Record<string, number | boolean | string>;
function set(layer: Layer, key: string, value: number | boolean | string) {
  grade.value = { ...grade.value, [layer]: { ...grade.value[layer], [key]: value } };
}
function reset(layer: Layer) {
  grade.value = {
    ...grade.value,
    [layer]: { ...defaultGrade()[layer], on: grade.value[layer].on },
  };
}
</script>

<template>
  <aside
    class="flex w-64 shrink-0 flex-col overflow-y-auto border-l border-rule text-[11px]"
    aria-label="Color corrections"
  >
    <h3 class="border-b border-rule px-3 py-2 text-[12px] font-semibold">Corrections</h3>
    <section v-for="layer in LAYERS" :key="layer.key" class="border-b border-rule px-3 py-2">
      <div class="flex items-center gap-2">
        <input
          :id="`grade-${layer.key}`"
          type="checkbox"
          class="size-3.5 accent-sodium"
          :checked="grade[layer.key].on"
          @change="set(layer.key, 'on', ($event.target as HTMLInputElement).checked)"
        />
        <label
          :for="`grade-${layer.key}`"
          class="flex-1 font-semibold"
          :class="grade[layer.key].on ? 'text-ink' : 'text-muted'"
          >{{ layer.label }}</label
        >
        <button
          type="button"
          class="grid size-5 place-items-center rounded-[3px] text-faint hover:bg-hover hover:text-ink"
          :title="`Reset ${layer.label} to V-Ray's defaults`"
          @click="reset(layer.key)"
        >
          <RotateCcw class="size-3" aria-hidden="true" /><span class="sr-only">Reset</span>
        </button>
      </div>
      <div v-if="grade[layer.key].on" class="mt-1.5 grid gap-1">
        <label v-if="layer.key === 'filmic'" class="grid grid-cols-[96px_1fr] items-center gap-2">
          <span class="text-muted">Type</span>
          <select
            class="h-6 rounded-[3px] border border-rule bg-sunken px-1 text-ink"
            :value="grade.filmic.type"
            @change="set('filmic', 'type', ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="t in TONEMAPS" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
        </label>
        <template v-for="f in layer.fields" :key="f.key">
          <div v-if="shown(layer.key, f)" class="grid grid-cols-[96px_1fr] items-center gap-2">
            <span class="truncate text-muted">{{ f.label }}</span>
            <Spinner
              :model-value="Number(values(layer.key)[f.key])"
              :label="f.label"
              :step="f.step"
              :min="f.min"
              :max="f.max"
              :suffix="f.suffix"
              @update:model-value="set(layer.key, f.key, $event)"
            />
          </div>
        </template>
      </div>
    </section>
    <section class="px-3 py-2">
      <h4 class="mb-1.5 font-semibold">Display Correction</h4>
      <label class="grid grid-cols-[96px_1fr] items-center gap-2">
        <span class="text-muted">Profile</span>
        <select
          class="h-6 rounded-[3px] border border-rule bg-sunken px-1 text-ink"
          :value="grade.display.profile"
          @change="
            grade = {
              ...grade,
              display: {
                ...grade.display,
                profile: ($event.target as HTMLSelectElement).value as Grade['display']['profile'],
              },
            }
          "
        >
          <option value="srgb">sRGB</option>
          <option value="gamma22">Gamma 2.2</option>
          <option value="none">None</option>
        </select>
      </label>
    </section>
  </aside>
</template>
