<script setup lang="ts">
// Max's main-toolbar tools in its order: Select and Link and Unlink Selection; the Selection Filter,
// Select Object, Select by Name, the selection region and Window/Crossing; then Select and Move,
// Rotate, Scale (Q W E R).
import { chordFor } from "@3js-studio/behaviour";
import { Link, Move, MousePointer2, Rotate3d, Scaling, TextSearch, Unlink } from "@lucide/vue";

import { linkingTool } from "../lib/hierarchy.ts";
import { actions, keymap, selectionFilter, type SelectionFilter, tool } from "../lib/studio.ts";
import RegionControls from "./RegionControls.vue";

const TRANSFORMS = [
  { id: "translate", action: "tool.move", label: "Select and Move", icon: Move },
  { id: "rotate", action: "tool.rotate", label: "Select and Rotate", icon: Rotate3d },
  { id: "scale", action: "tool.scale", label: "Select and Uniform Scale", icon: Scaling },
] as const;
const FILTERS: { id: SelectionFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "geometry", label: "Geometry" },
  { id: "lights", label: "Lights" },
  { id: "cameras", label: "Cameras" },
  { id: "notes", label: "Notes" },
];
const on = (id: string) => tool.value === id && !linkingTool.value;
const button = (lit: boolean) => (lit ? "bg-sodium/90 text-sunken" : "text-muted hover:bg-hover hover:text-ink");
</script>

<template>
  <div class="flex items-center gap-0.5" role="group" aria-label="Tools">
    <button type="button" class="grid size-7 place-items-center rounded-[3px]" :class="button(linkingTool)" :aria-pressed="linkingTool" title="Select and Link: drag from a child onto its parent" @click="actions.run('tool.link')">
      <Link class="size-4" aria-hidden="true" /><span class="sr-only">Select and Link</span>
    </button>
    <button type="button" class="grid size-7 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" title="Unlink Selection" @click="actions.run('hierarchy.unlink')">
      <Unlink class="size-4" aria-hidden="true" /><span class="sr-only">Unlink Selection</span>
    </button>
    <span class="mx-1 h-5 w-px bg-rule" aria-hidden="true" />
    <select v-model="selectionFilter" class="mr-1 h-7 rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover" aria-label="Selection Filter" title="Selection Filter: what a click or a region may pick">
      <option v-for="f in FILTERS" :key="f.id" :value="f.id">{{ f.label }}</option>
    </select>
    <button type="button" class="grid size-7 place-items-center rounded-[3px]" :class="button(on('select'))" :aria-pressed="on('select')" :title="`Select Object (${chordFor(keymap, 'tool.select')}; again changes the region's shape)`" @click="actions.run('tool.select')">
      <MousePointer2 class="size-4" aria-hidden="true" /><span class="sr-only">Select Object</span>
    </button>
    <button type="button" class="grid size-7 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" :title="`Select by Name (${chordFor(keymap, 'selection.byName')})`" @click="actions.run('selection.byName')">
      <TextSearch class="size-4" aria-hidden="true" /><span class="sr-only">Select by Name</span>
    </button>
    <RegionControls />
    <span class="mx-1 h-5 w-px bg-rule" aria-hidden="true" />
    <button
      v-for="t in TRANSFORMS"
      :key="t.id"
      type="button"
      class="grid size-7 place-items-center rounded-[3px]"
      :class="button(on(t.id))"
      :aria-pressed="on(t.id)"
      :title="`${t.label} (${chordFor(keymap, t.action)})`"
      @click="actions.run(t.action)"
    >
      <component :is="t.icon" class="size-4" aria-hidden="true" />
      <span class="sr-only">{{ t.label }}</span>
    </button>
  </div>
</template>
