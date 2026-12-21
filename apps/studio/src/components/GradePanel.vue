<script setup lang="ts">
// The frame window's corrections: the scene's look record, as V-Ray's VFB lists its layers, each with an on switch and its
// settings, in the order they apply (look.ts), the Display Correction last. V-Ray's layers, with the studio's own among them (Highlight
// Clamp, Bloom, Cool Shadows, Toe, Shoulder, Grain). Each edit is the scene's (undoable, and what the real-time post shows too); the display is
// this viewer's. Reset puts a layer back to its defaults.
import { RotateCcw } from "@lucide/vue";
import type { LookLayer, Tonemap } from "@3js-studio/scene";

import { display, type Display, look, resetLook, setLook } from "../lib/render/grade.ts";
import Spinner from "./Spinner.vue";

interface Field {
  key: string;
  label: string;
  step: number;
  min?: number;
  max?: number;
  suffix?: string;
  /** Three numbers (a colour): one spinner each. */
  rgb?: boolean;
}

const unit = { step: 0.005, min: 0, max: 1 };
const LAYERS: { key: LookLayer; label: string; fields: Field[] }[] = [
  { key: "clamp", label: "Highlight Clamp", fields: [{ key: "max", label: "Max", step: 0.1, min: 0, max: 1000 }] },
  {
    key: "exposure",
    label: "Exposure",
    fields: [
      { key: "exposure", label: "Exposure", step: 0.02, min: -10, max: 10 },
      { key: "highlightBurn", label: "Highlight Burn", ...unit },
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
    key: "bloom",
    label: "Bloom",
    fields: [
      { key: "threshold", label: "Threshold", step: 0.01, min: 0, max: 10 },
      { key: "strength", label: "Strength", step: 0.01, min: 0, max: 10 },
      { key: "tint", label: "Tint", step: 0.01, min: 0, max: 4, rgb: true },
    ],
  },
  {
    key: "coolShadows",
    label: "Cool Shadows",
    fields: [
      { key: "strength", label: "Strength", ...unit },
      { key: "below", label: "Below", step: 0.001, min: 0, max: 1 },
      { key: "color", label: "Colour", step: 0.01, min: 0, max: 4, rgb: true },
    ],
  },
  {
    key: "toe",
    label: "Toe",
    fields: [
      { key: "toe", label: "Toe", step: 0.0001, min: 0, max: 1 },
      { key: "lift", label: "Lift", step: 0.0001, min: 0, max: 1, rgb: true },
    ],
  },
  {
    key: "filmic",
    label: "Filmic Tonemap",
    fields: [
      { key: "highlightBurn", label: "Highlight Burn", ...unit },
      { key: "shoulder", label: "Shoulder Strength", step: 0.002, min: 0, max: 1 },
      { key: "linear", label: "Linear Strength", step: 0.002, min: 0, max: 1 },
      { key: "angle", label: "Linear Angle", step: 0.002, min: 0, max: 1 },
      { key: "toe", label: "Toe Strength", step: 0.002, min: 0, max: 1 },
      { key: "whitePoint", label: "White Point", step: 0.05, min: 0.1, max: 100 },
      { key: "gamma", label: "Gamma", step: 0.005, min: 0.1, max: 5 },
    ],
  },
  {
    key: "shoulder",
    label: "Shoulder",
    fields: [
      { key: "start", label: "Start", step: 0.01, min: 0.01, max: 10 },
      { key: "range", label: "Range", step: 0.01, min: 0, max: 10 },
      { key: "paleFrom", label: "Pale From", step: 0.05, min: 0, max: 100 },
      { key: "paleOver", label: "Pale Over", step: 0.05, min: 0.01, max: 100 },
      { key: "paleMost", label: "Pale Most", ...unit },
      { key: "paleTint", label: "Pale Tint", step: 0.01, min: 0, max: 2, rgb: true },
    ],
  },
  {
    key: "vignette",
    label: "Vignette",
    fields: [
      { key: "size", label: "Size", ...unit },
      { key: "feather", label: "Feather", ...unit },
      { key: "strength", label: "Strength", ...unit },
      { key: "power", label: "Power", step: 0.05, min: 0.1, max: 10 },
    ],
  },
  {
    key: "grain",
    label: "Grain",
    fields: [
      { key: "amount", label: "Amount", step: 0.001, min: 0, max: 1 },
      { key: "size", label: "Size", step: 0.05, min: 0, max: 10, suffix: "px" },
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

/** The fields a choice uses: Hable its curve, Linear its burn; the smooth vignette its size and feather, the power one its power. */
function shown(layer: LookLayer, field: Field): boolean {
  if (layer === "vignette") {
    const power = look.value.vignette.shape === "power";
    return field.key === "strength" || (field.key === "power" ? power : !power);
  }
  if (layer !== "filmic") return true;
  const type = look.value.filmic.type;
  if (field.key === "gamma") return true;
  if (field.key === "highlightBurn") return type === "linear";
  return type === "hable";
}

const values = (layer: LookLayer) => look.value[layer] as unknown as Record<string, number | boolean | string | number[]>;
const set = (layer: LookLayer, key: string, value: unknown) => setLook(layer, { [key]: value });
function setChannel(layer: LookLayer, key: string, k: number, value: number) {
  const rgb = [...(values(layer)[key] as number[])];
  rgb[k] = value;
  set(layer, key, rgb);
}
function setSize(k: number, key: "sigma" | "weight", value: number) {
  set("bloom", "sizes", look.value.bloom.sizes.map((s, i) => (i === k ? { ...s, [key]: value } : s)));
}
const select = "h-6 rounded-[3px] border border-rule bg-sunken px-1 text-ink";
</script>

<template>
  <aside class="flex w-64 shrink-0 flex-col overflow-y-auto border-l border-rule text-[11px]" aria-label="Color corrections">
    <h3 class="border-b border-rule px-3 py-2 text-[12px] font-semibold">Corrections</h3>
    <section v-for="layer in LAYERS" :key="layer.key" class="border-b border-rule px-3 py-2">
      <div class="flex items-center gap-2">
        <input
          :id="`grade-${layer.key}`"
          type="checkbox"
          class="size-3.5 accent-sodium"
          :checked="look[layer.key].on"
          @change="set(layer.key, 'on', ($event.target as HTMLInputElement).checked)"
        />
        <label :for="`grade-${layer.key}`" class="flex-1 font-semibold" :class="look[layer.key].on ? 'text-ink' : 'text-muted'">{{ layer.label }}</label>
        <button
          type="button"
          class="grid size-5 place-items-center rounded-[3px] text-faint hover:bg-hover hover:text-ink"
          :title="`Reset ${layer.label} to its defaults`"
          @click="resetLook(layer.key)"
        >
          <RotateCcw class="size-3" aria-hidden="true" /><span class="sr-only">Reset</span>
        </button>
      </div>
      <div v-if="look[layer.key].on" class="mt-1.5 grid gap-1">
        <label v-if="layer.key === 'filmic'" class="grid grid-cols-[96px_1fr] items-center gap-2">
          <span class="text-muted">Type</span>
          <select :class="select" :value="look.filmic.type" @change="set('filmic', 'type', ($event.target as HTMLSelectElement).value)">
            <option v-for="t in TONEMAPS" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
        </label>
        <label v-if="layer.key === 'vignette'" class="grid grid-cols-[96px_1fr] items-center gap-2">
          <span class="text-muted">Falloff</span>
          <select :class="select" :value="look.vignette.shape" @change="set('vignette', 'shape', ($event.target as HTMLSelectElement).value)">
            <option value="smooth">Smooth</option>
            <option value="power">Power</option>
          </select>
        </label>
        <template v-for="f in layer.fields" :key="f.key">
          <div v-if="shown(layer.key, f) && f.rgb" class="grid grid-cols-[96px_1fr] items-center gap-2">
            <span class="truncate text-muted">{{ f.label }}</span>
            <div class="grid grid-cols-3 gap-1">
              <Spinner
                v-for="(c, k) in values(layer.key)[f.key] as number[]"
                :key="k"
                :model-value="c"
                :label="`${f.label} ${'RGB'[k]}`"
                :step="f.step"
                :min="f.min"
                :max="f.max"
                @update:model-value="setChannel(layer.key, f.key, k, $event)"
              />
            </div>
          </div>
          <div v-else-if="shown(layer.key, f)" class="grid grid-cols-[96px_1fr] items-center gap-2">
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
        <div v-for="(s, k) in layer.key === 'bloom' ? look.bloom.sizes : []" :key="k" class="grid grid-cols-[96px_1fr] items-center gap-2">
          <span class="truncate text-muted" title="A Gaussian's sigma in pixels of a frame 1080 wide, and its share">Size {{ k + 1 }}</span>
          <div class="grid grid-cols-2 gap-1">
            <Spinner :model-value="s.sigma" :label="`Size ${k + 1} sigma`" :step="0.5" :min="0.5" :max="1000" suffix="px" @update:model-value="setSize(k, 'sigma', $event)" />
            <Spinner :model-value="s.weight" :label="`Size ${k + 1} share`" :step="0.01" :min="0" :max="4" @update:model-value="setSize(k, 'weight', $event)" />
          </div>
        </div>
      </div>
    </section>
    <section class="px-3 py-2">
      <h4 class="mb-1.5 font-semibold">Display Correction</h4>
      <label class="grid grid-cols-[96px_1fr] items-center gap-2">
        <span class="text-muted">Profile</span>
        <select
          :class="select"
          :value="display.profile"
          @change="display = { ...display, profile: ($event.target as HTMLSelectElement).value as Display['profile'] }"
        >
          <option value="srgb">sRGB</option>
          <option value="gamma22">Gamma 2.2</option>
          <option value="none">None</option>
        </select>
      </label>
    </section>
  </aside>
</template>
