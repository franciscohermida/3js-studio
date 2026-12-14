<script setup lang="ts">
// Max's Grid and Snap Settings: the Snaps tab (what to snap to, and 2D, 2.5D or 3D) and the Options
// tab (the snap radius, Angle and Percent steps, Snap to Frozen Objects, Use Axis Constraints).
import { ref } from "vue";

import { SNAP_TARGETS, snapMode, type SnapMode, snapOptions, snapSettingsOpen, snapTargets, type SnapTarget } from "../lib/snaps.ts";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

const tab = ref<"snaps" | "options">("snaps");
const MODES: { id: SnapMode; label: string; hint: string }[] = [
  { id: "2d", label: "2D", hint: "Only the grid" },
  { id: "2.5d", label: "2.5D", hint: "Snaps laid onto the grid's plane" },
  { id: "3d", label: "3D", hint: "Snaps where they are" },
];

function toggle(id: SnapTarget, on: boolean) {
  const next = new Set(snapTargets.value);
  if (on) next.add(id);
  else next.delete(id);
  snapTargets.value = next;
}
const set = (patch: Partial<typeof snapOptions.value>) => (snapOptions.value = { ...snapOptions.value, ...patch });
// The marker each snap draws, as a small glyph beside its name.
const GLYPHS: Record<SnapTarget, string> = {
  grid: "M8 2v12M2 8h12",
  gridLines: "M2 5h12M2 11h12M5 2v12M11 2v12",
  pivot: "M3 3h10v10H3zM8 1v14M1 8h14",
  bbox: "M3 3h10v10H3zM6.5 6.5h3v3h-3z",
  vertex: "M3 3h10v10H3z",
  edge: "M2 14L14 2M4 3h9v9",
  midpoint: "M8 2l6 11H2z",
  face: "M8 3l6 10H2zM8 7v4",
  centerFace: "M8 1l7 7-7 7-7-7z",
};
</script>

<template>
  <ToolWindow v-if="snapSettingsOpen" name="snap-settings" title="Grid and Snap Settings" :width="300" :at="{ x: 520, y: 110 }" @close="snapSettingsOpen = false">
    <nav class="flex border-b border-rule" role="tablist">
      <button v-for="t in ['snaps', 'options'] as const" :key="t" type="button" role="tab" :aria-selected="tab === t" class="h-8 flex-1 capitalize" :class="tab === t ? 'border-b-2 border-sodium text-ink' : 'text-muted hover:text-ink'" @click="tab = t">
        {{ t }}
      </button>
    </nav>
    <div v-if="tab === 'snaps'" class="grid gap-3 p-3">
      <div class="grid grid-cols-2 gap-x-3 gap-y-1.5">
        <label v-for="t in SNAP_TARGETS" :key="t.id" class="flex h-6 cursor-pointer items-center gap-2">
          <input type="checkbox" class="size-3.5 accent-sodium" :checked="snapTargets.has(t.id)" @change="toggle(t.id, ($event.target as HTMLInputElement).checked)" />
          <svg viewBox="0 0 16 16" class="size-3.5 shrink-0" :class="t.id.startsWith('grid') ? 'text-sodium' : t.id === 'pivot' ? 'text-[#8be07a]' : 'text-[#5ec8f0]'" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path :d="GLYPHS[t.id]" /></svg>
          <span class="truncate">{{ t.label }}</span>
        </label>
      </div>
      <div>
        <p class="mb-1.5 text-faint">Snap mode</p>
        <div class="flex h-7 overflow-hidden rounded-[3px] border border-rule" role="radiogroup" aria-label="Snap mode">
          <button v-for="m in MODES" :key="m.id" type="button" role="radio" :aria-checked="snapMode === m.id" :title="m.hint" class="flex-1 border-r border-rule last:border-r-0" :class="snapMode === m.id ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'" @click="snapMode = m.id">
            {{ m.label }}
          </button>
        </div>
        <p class="mt-1.5 text-faint">{{ MODES.find((m) => m.id === snapMode)!.hint }}.</p>
      </div>
    </div>
    <div v-else class="grid gap-2 p-3">
      <div class="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-2">
        <span class="text-muted">Snap radius</span>
        <Spinner :model-value="snapOptions.radius" label="Snap radius" :step="0.5" :min="2" :max="100" integer suffix="px" @update:model-value="set({ radius: $event })" />
        <span class="text-muted">Angle</span>
        <Spinner :model-value="snapOptions.angle" label="Angle" :step="0.1" :min="0.1" :max="360" suffix="°" @update:model-value="set({ angle: $event })" />
        <span class="text-muted">Percent</span>
        <Spinner :model-value="snapOptions.percent" label="Percent" :step="0.1" :min="0.1" :max="1000" suffix="%" @update:model-value="set({ percent: $event })" />
      </div>
      <label class="flex h-6 items-center gap-2">
        <input type="checkbox" class="size-3.5 accent-sodium" :checked="snapOptions.frozen" @change="set({ frozen: ($event.target as HTMLInputElement).checked })" />
        Snap to frozen objects
      </label>
      <label class="flex h-6 items-center gap-2">
        <input type="checkbox" class="size-3.5 accent-sodium" :checked="snapOptions.useAxisConstraints" @change="set({ useAxisConstraints: ($event.target as HTMLInputElement).checked })" />
        Use axis constraints
      </label>
      <p class="text-faint">Alt+S takes the next snap when several are under the cursor.</p>
    </div>
  </ToolWindow>
</template>
