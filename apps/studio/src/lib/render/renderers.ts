// The renderers a person picks from, one list for every place that offers them (Render Setup's Production and
// ActiveShade, a view's ActiveShade menu): each tracer in @3js-studio/renderers' registry, and boa-ray twice, as Max lists
// V-Ray and V-Ray GPU: boa-ray (the GPU when the scene allows, the CPU otherwise) and boa-ray GPU (always the GPU, a MaterialX
// graph that reads an image drawn plain: render.ts `boaRayOnGpu`). A list written in each place missed boa-ray GPU in the views' menu.
import { canRun, FORMER_ID, TRACERS, type TracerId } from "@3js-studio/renderers";
import { computed, type Ref } from "vue";
import { boaRayOnGpu } from "./render.ts";

export type RendererChoice = { value: string; tracer: TracerId; gpu: boolean; label: string; note: string; disabled: boolean };

const hasWebGPU = typeof navigator !== "undefined" && !!(navigator as Navigator & { gpu?: unknown }).gpu;

export const RENDERER_CHOICES: RendererChoice[] = TRACERS.flatMap((t): RendererChoice[] =>
  t.id === "boa-ray"
    ? [
        { value: "boa-ray", tracer: t.id, gpu: false, label: "boa-ray", note: "The GPU when the scene allows, the CPU (its workers) otherwise; aims to match V-Ray", disabled: !canRun(t) },
        { value: "boa-ray-gpu", tracer: t.id, gpu: true, label: "boa-ray GPU", note: "Always the GPU: a MaterialX graph that reads an image is drawn plain, the warnings say which", disabled: !hasWebGPU },
      ]
    : [{ value: t.id, tracer: t.id, gpu: false, label: t.label, note: t.note, disabled: !canRun(t) }],
);

/** The choice a tracer setting shows: boa-ray GPU when it is boa-ray and boa-ray GPU is on. */
export const choiceOf = (tracer: TracerId): string => (tracer === "boa-ray" && boaRayOnGpu.value ? "boa-ray-gpu" : tracer);

/** Picks a choice: its tracer, with boa-ray GPU on or off when it is boa-ray's. */
export function pickChoice(value: string): TracerId {
  // An agent may still name boa-ray, or its GPU choice, by the renderer's former id.
  if (value.startsWith(FORMER_ID)) value = "boa-ray" + value.slice(FORMER_ID.length);
  const choice = RENDERER_CHOICES.find((c) => c.value === value);
  if (!choice) return value as TracerId;
  if (choice.tracer === "boa-ray") boaRayOnGpu.value = choice.gpu;
  return choice.tracer;
}

/** A select's model over a tracer setting (Render Setup). One boa-ray GPU setting serves every list. */
export const choiceModel = (setting: Ref<TracerId>) =>
  computed({
    get: () => choiceOf(setting.value),
    set: (value: string) => (setting.value = pickChoice(value)),
  });
