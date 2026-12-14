<script setup lang="ts">
// Max's snap buttons on the main toolbar: Snaps Toggle (2D, 2.5D or 3D; a right click or its corner
// opens Grid and Snap Settings), Angle Snap, Percent Snap, Snaps Use Axis Constraints; and the axis
// constraint in force (F5 to F8), shown while one is.
import { chordFor } from "@3js-studio/behaviour";
import { Magnet, Percent, RotateCw } from "@lucide/vue";
import { computed } from "vue";

import { angleSnap, axisConstraint, percentSnap, snapMode, snapOptions, snapsOn, snapSettingsOpen } from "../lib/snaps.ts";
import { actions, keymap } from "../lib/studio.ts";

const key = (action: string) => {
  const chord = chordFor(keymap, action);
  return chord ? ` (${chord})` : "";
};
const constraintLabel = computed(() => axisConstraint.value?.toUpperCase() ?? "");
const button = (on: boolean) => (on ? "bg-sodium/90 text-sunken" : "text-muted hover:bg-hover hover:text-ink");
</script>

<template>
  <div class="flex items-center gap-0.5">
    <div class="relative">
      <button type="button" class="relative grid size-7 place-items-center rounded-[3px]" :class="button(snapsOn)" :aria-pressed="snapsOn" :title="`Snaps Toggle${key('snaps.toggle')}, ${snapMode.toUpperCase()}; right click for Grid and Snap Settings`" @click="actions.run('snaps.toggle')" @contextmenu.prevent="snapSettingsOpen = true">
        <Magnet class="size-4" aria-hidden="true" />
        <span class="absolute -bottom-0.5 left-0.5 text-[8px] font-bold">{{ snapMode === "2.5d" ? "2.5" : snapMode.slice(0, 1) }}</span>
        <span class="sr-only">Snaps Toggle</span>
      </button>
      <button type="button" class="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-end p-0.5" aria-label="Grid and Snap Settings" title="Grid and Snap Settings (or right-click the snap buttons)" @click="snapSettingsOpen = !snapSettingsOpen">
        <svg viewBox="0 0 4 4" class="size-1.5 text-muted" aria-hidden="true"><path d="M4 0V4H0Z" fill="currentColor" /></svg>
      </button>
    </div>
    <button type="button" class="grid size-7 place-items-center rounded-[3px]" :class="button(angleSnap)" :aria-pressed="angleSnap" :title="`Angle Snap Toggle${key('snaps.angle')}: ${snapOptions.angle}° steps`" @click="actions.run('snaps.angle')" @contextmenu.prevent="snapSettingsOpen = true">
      <RotateCw class="size-4" aria-hidden="true" /><span class="sr-only">Angle Snap Toggle</span>
    </button>
    <button type="button" class="grid size-7 place-items-center rounded-[3px]" :class="button(percentSnap)" :aria-pressed="percentSnap" :title="`Percent Snap Toggle${key('snaps.percent')}: ${snapOptions.percent}% steps`" @click="actions.run('snaps.percent')" @contextmenu.prevent="snapSettingsOpen = true">
      <Percent class="size-4" aria-hidden="true" /><span class="sr-only">Percent Snap Toggle</span>
    </button>
    <button type="button" class="grid size-7 place-items-center rounded-[3px]" :class="button(snapOptions.useAxisConstraints)" :aria-pressed="snapOptions.useAxisConstraints" :title="`Snaps Use Axis Constraints Toggle${key('snaps.useAxisConstraints')}: a snap moves only along the axis or plane being dragged`" @click="actions.run('snaps.useAxisConstraints')">
      <!-- Max's icon: an axis with a snap on it. -->
      <svg viewBox="0 0 16 16" class="size-4" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
        <path d="M2 14 L14 2" /><path d="M9 4h3v3" /><rect x="5" y="8" width="3" height="3" fill="currentColor" stroke="none" />
      </svg>
      <span class="sr-only">Snaps Use Axis Constraints Toggle</span>
    </button>
    <span v-if="axisConstraint" class="ml-1 rounded-[3px] bg-sodium/20 px-1.5 py-0.5 text-[11px] font-semibold text-sodium" title="Axis constraint (F5 X, F6 Y, F7 Z, F8 planes; the same key again releases it)">
      {{ constraintLabel }}
    </span>
  </div>
</template>
