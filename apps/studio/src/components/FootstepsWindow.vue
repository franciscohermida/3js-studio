<script setup lang="ts">
// Footsteps Along Path (Animation menu): footsteps spaced along the selected shape, left and right of it in turn, as Biped's Create
// Multiple Footsteps lays out a walk. A person draws a Line where someone walks, picks it, sets the step and the timing, and Create
// makes the steps in one undo step; each is then a Footstep to move, turn or retime.
import { metresPerUnit } from "@3js-studio/scene";
import { X } from "@lucide/vue";
import { computed, ref, useTemplateRef, watch } from "vue";

import { useFloatingWindow } from "../lib/floatingWindow.ts";
import { type Along, alongDefaults, footstepsWindowOpen, pathOf, placeSteps, registerFootstepActions, stepsAlong, stepsIn } from "../lib/footsteps.ts";
import { docVersion, model, selected } from "../lib/studio.ts";

registerFootstepActions();
const handle = useTemplateRef<HTMLElement>("handle");
/** It takes the focus as it opens, as a ToolWindow does, so Escape closes it. */
const root = useTemplateRef<HTMLElement>("root");
watch(root, (el) => el?.focus());
const { style, raise } = useFloatingWindow("footsteps-window", handle, { x: 420, y: 140, width: 320, height: 380 }, { width: 280, height: 260 }, () => footstepsWindowOpen.value);

const settings = ref<Along>(alongDefaults(model.doc));
watch(footstepsWindowOpen, (open) => open && (settings.value = { ...alongDefaults(model.doc), start: settings.value.start, strength: settings.value.strength }));
const unit = computed(() => (void docVersion.value, metresPerUnit(model.doc)));
/** The path: the one shape selected. */
const path = computed(() => {
  void docVersion.value;
  const id = selected.value.length === 1 ? selected.value[0]! : null;
  try {
    return id ? { id, name: model.doc.nodes[id]?.name ?? id, points: pathOf(id) } : null;
  } catch {
    return null;
  }
});
const planned = computed(() => (path.value ? stepsAlong(path.value.points, settings.value) : []));
const count = computed(() => (void docVersion.value, stepsIn(model.doc).length));
const problem = ref("");

function create() {
  problem.value = "";
  if (!planned.value.length) return;
  try {
    model.transact("Footsteps Along Path", () => placeSteps(planned.value));
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  }
}
const FIELDS: { key: "stepLength" | "width" | "first" | "every" | "strength"; label: string; title: string; length?: boolean }[] = [
  { key: "stepLength", label: "Step Length", title: "From one foot to the next, along the path", length: true },
  { key: "width", label: "Step Width", title: "Between the left foot's line and the right's", length: true },
  { key: "first", label: "First Frame", title: "The frame the first foot lands on" },
  { key: "every", label: "Frames a Step", title: "Frames from one landing to the next" },
  { key: "strength", label: "Strength", title: "How hard each lands: 1 an ordinary step" },
];
</script>

<template>
  <div
    v-if="footstepsWindowOpen"
    ref="root"
    tabindex="-1"
    class="fixed flex flex-col overflow-hidden rounded-[4px] border border-rule bg-panel text-[12px] text-ink shadow-xl"
    :style="style"
    role="dialog"
    aria-label="Footsteps Along Path"
    @keydown.esc.stop="footstepsWindowOpen = false"
    @pointerdown="raise"
    @focusin="raise"
  >
    <header ref="handle" class="flex h-8 shrink-0 cursor-move items-center gap-2 border-b border-rule bg-raised px-3 select-none">
      <span class="font-semibold">Footsteps Along Path</span>
      <button type="button" class="ml-auto grid size-6 place-items-center rounded-[3px] hover:bg-hover" aria-label="Close" @click="footstepsWindowOpen = false">
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </header>
    <div class="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto p-3">
      <p v-if="path" class="text-muted">Along <span class="text-ink">{{ path.name }}</span>: {{ planned.length }} steps, frames {{ planned[0]?.frame }} to {{ planned.at(-1)?.frame }}.</p>
      <p v-else class="text-muted">Select a shape (a Line drawn where they walk): the steps follow it from its first point.</p>
      <label v-for="f in FIELDS" :key="f.key" class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2" :title="f.title">
        <span class="text-muted">{{ f.label }}</span>
        <input
          type="number"
          :step="f.length ? 0.05 / unit : f.key === 'strength' ? 0.1 : 1"
          class="h-6 rounded-[3px] border border-rule bg-sunken px-1.5 text-right tabular-nums"
          :aria-label="f.label"
          :value="settings[f.key]"
          @change="settings = { ...settings, [f.key]: Number(($event.target as HTMLInputElement).value) }"
        />
      </label>
      <label class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
        <span class="text-muted">Start With</span>
        <select class="h-6 rounded-[3px] border border-rule bg-sunken px-1.5" aria-label="Start With" :value="settings.start" @change="settings = { ...settings, start: ($event.target as HTMLSelectElement).value === 'right' ? 'right' : 'left' }">
          <option value="left">Left foot</option>
          <option value="right">Right foot</option>
        </select>
      </label>
      <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-50" :disabled="!planned.length" @click="create">Create</button>
      <p v-if="problem" class="text-danger">{{ problem }}</p>
      <p class="text-faint">The scene has {{ count }} footstep{{ count === 1 ? "" : "s" }}. Each is a Footstep (Create > Helpers > Footsteps): its toes along its own X, its frame, foot and strength in Modify.</p>
    </div>
  </div>
</template>
