<script setup lang="ts">
// Beside the transform tools, as on Max's main toolbar: the Reference Coordinate System list and
// the Use Center flyout, one button showing the centre in use; pressing it opens the other two
// below it, as Max's flyout does (a click opens it too, since clicking the choice in use does
// nothing else).
import { onBeforeUnmount, ref } from "vue";

import { closeOnEscape } from "../lib/popups.ts";
import { CENTERS, centerMode, type CenterMode, COORD_SYSTEMS, coordSystem, type CoordSystem } from "../lib/transform.ts";
import CenterIcon from "./CenterIcon.vue";

const open = ref(false);
const root = ref<HTMLElement | null>(null);
const label = (id: CenterMode) => CENTERS.find((c) => c.id === id)!.label;

function choose(event: Event) {
  coordSystem.value = (event.target as HTMLSelectElement).value as CoordSystem;
}

function pick(id: CenterMode) {
  centerMode.value = id;
  open.value = false;
}

const close = (event: PointerEvent) => {
  if (open.value && !root.value?.contains(event.target as Node)) open.value = false;
};
window.addEventListener("pointerdown", close);
onBeforeUnmount(() => window.removeEventListener("pointerdown", close));
closeOnEscape(() => open.value, () => (open.value = false));
</script>

<template>
  <div class="flex items-center gap-1">
    <select class="h-7 rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover" :value="coordSystem" aria-label="Reference Coordinate System" title="Reference Coordinate System" @change="choose">
      <option v-for="c in COORD_SYSTEMS" :key="c.id" :value="c.id" :disabled="!c.ready">{{ c.label }}{{ c.ready ? "" : " (later)" }}</option>
    </select>
    <!-- Local turns and scales each object about its own pivot, so Max greys the centre out. -->
    <div ref="root" class="relative">
      <button
        type="button"
        class="relative grid size-7 place-items-center rounded-[3px] text-ink hover:bg-hover disabled:opacity-40 disabled:hover:bg-transparent"
        :disabled="coordSystem === 'local'"
        aria-haspopup="menu"
        :aria-expanded="open"
        :title="coordSystem === 'local' ? `${label(centerMode)} (Local uses each object's own pivot)` : label(centerMode)"
        @click="open = !open"
      >
        <CenterIcon :mode="centerMode" />
        <!-- Max marks a flyout with a corner triangle. -->
        <svg viewBox="0 0 4 4" class="absolute right-0.5 bottom-0.5 size-1.5 text-muted" aria-hidden="true"><path d="M4 0V4H0Z" fill="currentColor" /></svg>
        <span class="sr-only">Use Center: {{ label(centerMode) }}</span>
      </button>
      <div v-if="open" class="absolute top-8 left-0 z-20 w-max rounded-[4px] border border-rule bg-panel py-1 shadow-[0_8px_24px_rgb(0_0_0/0.45)]" role="menu" aria-label="Use Center">
        <button
          v-for="c in CENTERS"
          :key="c.id"
          type="button"
          role="menuitemradio"
          :aria-checked="centerMode === c.id"
          class="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-hover"
          :class="centerMode === c.id ? 'text-sodium' : ''"
          @click="pick(c.id)"
        >
          <CenterIcon :mode="c.id" />
          {{ c.label }}
        </button>
      </div>
    </div>
  </div>
</template>
