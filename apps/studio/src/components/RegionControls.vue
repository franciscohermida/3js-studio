<script setup lang="ts">
// Max's Selection Region flyout (Rectangular, Circular, Lasso, Paint; Q with Select on, or Ctrl+F,
// cycles them) and the Window/Crossing toggle beside it.
import type { RegionShape } from "@3js-studio/viewport";
import { CircleDashed, Lasso, Paintbrush, SquareDashed } from "@lucide/vue";

import { actions, regionShape, regionWindow } from "../lib/studio.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./ui/dropdown-menu/index.ts";

const SHAPES: { id: RegionShape; label: string; icon: unknown }[] = [
  { id: "rectangle", label: "Rectangular Selection Region", icon: SquareDashed },
  { id: "circle", label: "Circular Selection Region", icon: CircleDashed },
  { id: "lasso", label: "Lasso Selection Region", icon: Lasso },
  { id: "paint", label: "Paint Selection Region", icon: Paintbrush },
];
const current = () => SHAPES.find((s) => s.id === regionShape.value)!;
</script>

<template>
  <div class="flex items-center gap-0.5">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <button type="button" class="relative grid size-7 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" :title="`${current().label} (Q with Select on, or Ctrl+F, to change)`">
          <component :is="current().icon" class="size-4" aria-hidden="true" />
          <svg viewBox="0 0 4 4" class="absolute right-0.5 bottom-0.5 size-1.5 text-faint" aria-hidden="true"><path d="M4 0V4H0Z" fill="currentColor" /></svg>
          <span class="sr-only">Selection Region</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent class="min-w-52 text-[12px]">
        <DropdownMenuRadioGroup :model-value="regionShape" @update:model-value="regionShape = $event as RegionShape">
          <DropdownMenuRadioItem v-for="s in SHAPES" :key="s.id" class="gap-2 text-[12px]" :value="s.id">
            <component :is="s.icon" class="size-3.5 text-muted" aria-hidden="true" />{{ s.label }}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    <button
      type="button"
      class="grid size-7 place-items-center rounded-[3px]"
      :class="regionWindow ? 'bg-sodium/90 text-sunken' : 'text-muted hover:bg-hover hover:text-ink'"
      :aria-pressed="regionWindow"
      :title="regionWindow ? 'Window: a region takes only what lies wholly inside it' : 'Crossing: a region takes whatever it touches'"
      @click="actions.run('selection.windowCrossing')"
    >
      <!-- Max's icon: a sphere crossing the region's edge, or wholly inside it. -->
      <svg viewBox="0 0 16 16" class="size-4" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
        <rect x="1.5" y="1.5" width="11" height="11" :stroke-dasharray="regionWindow ? undefined : '2 1.5'" />
        <circle v-if="regionWindow" cx="7" cy="7" r="3" fill="currentColor" stroke="none" />
        <circle v-else cx="11" cy="11" r="3.6" fill="currentColor" stroke="none" />
      </svg>
      <span class="sr-only">Window/Crossing</span>
    </button>
  </div>
</template>
