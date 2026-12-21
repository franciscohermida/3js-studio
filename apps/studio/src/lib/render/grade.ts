// The frame window's finish: the scene's look record (`@3js-studio/scene` look.ts) applied to the linear render (denoised or
// raw), then the Display Correction (sRGB, Gamma 2.2 or none, with its own Preview Exposure). The record's first layers are
// V-Ray's VFB layers, by the same names and defaults: Exposure,
// White Balance, Hue / Saturation, Color Balance, Filmic tonemap and Vignette; the others (Bloom, Cool Shadows, Toe, the amber
// Shoulder, Grain) are what a film's compositing adds, so a film can be finished here. The record lives in the scene, as
// V-Ray keeps its layers with the scene, so the real-time post reads the very same one; the display is each viewer's.
// The finish runs on the GPU through the real-time post's own steps (gradeImage.ts). What the window shows is what Save Image
// writes.
import { defaultLook, type LookLayer, lookOf, type LookRecord, type StoredLook } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import { computed } from "vue";

import { docVersion, model } from "../studio.ts";
import type { Display } from "./gradeImage.ts";

export type { Tonemap } from "@3js-studio/scene";
export { type Display, gradeImage } from "./gradeImage.ts";

/** How the window shows the picture, kept in this browser. */
export const display = useLocalStorage<Display>("3js-studio:render-display", { profile: "srgb", exposure: 0 }, { mergeDefaults: true });

/** The scene's look, every layer whole. */
export const look = computed<LookRecord>(() => {
  void docVersion.value;
  return lookOf(model.doc.look);
});

/** Changes one layer of the scene's look (an undoable edit, shared with everyone in the scene). */
export function setLook(layer: LookLayer, patch: Record<string, unknown>): void {
  const stored: StoredLook = { ...(model.doc.look ?? {}) };
  stored[layer] = { ...look.value[layer], ...patch } as never;
  model.set("scene/look", stored, { label: "Look", merge: `look-${layer}` });
}
/** A layer back to its defaults, keeping it on or off. */
export function resetLook(layer: LookLayer): void {
  setLook(layer, { ...defaultLook()[layer], on: look.value[layer].on });
}

