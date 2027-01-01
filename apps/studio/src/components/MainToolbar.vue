<script setup lang="ts">
// Max's main toolbar, its own row under the menu bar as in Max's default layout: Undo and Redo;
// linking; selection (Select, Select by Name, the region's shape, Window/Crossing, Selection Lock);
// the transform tools with the coordinate system and centre; snaps; named selection sets; Mirror,
// Align and Array; the
// Scene Explorer; then, at the right end, the Material Editor and the render buttons. Groups are
// split by a rule, and the row scrolls sideways when the window is too narrow for it.
import { chordFor } from "@3js-studio/behaviour";
import { AlignCenterVertical, Columns2, LayoutGrid, Lock, LockOpen, PanelLeft, Redo2, Undo2 } from "@lucide/vue";
import { computed } from "vue";

import { explorerOpen } from "../lib/panels.ts";
import { actions, canLockSelection, historyVersion, keymap, model, selectionLocked } from "../lib/studio.ts";
import NamedSets from "./NamedSets.vue";
import RenderButtons from "./RenderButtons.vue";
import SnapControls from "./SnapControls.vue";
import ToolButtons from "./ToolButtons.vue";
import TransformOptions from "./TransformOptions.vue";

const key = (action: string) => {
  const chord = chordFor(keymap, action);
  return chord ? ` (${chord})` : "";
};
const button = (on: boolean) => (on ? "bg-sodium/90 text-sunken" : "text-muted hover:bg-hover hover:text-ink");
const history = computed(() => {
  void historyVersion.value;
  return { undo: model.history.next.undo, redo: model.history.next.redo };
});
</script>

<template>
  <div
    class="flex h-9 min-w-0 items-center gap-1 overflow-x-auto border-b border-rule bg-panel px-2 [scrollbar-width:none]"
    role="toolbar"
    aria-label="Main toolbar"
  >
    <button type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent" :disabled="!history.undo" :title="`Undo ${history.undo ?? ''}${key('edit.undo')}`" @click="actions.run('edit.undo')">
      <Undo2 class="size-4" aria-hidden="true" /><span class="sr-only">Undo</span>
    </button>
    <button type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent" :disabled="!history.redo" :title="`Redo ${history.redo ?? ''}${key('edit.redo')}`" @click="actions.run('edit.redo')">
      <Redo2 class="size-4" aria-hidden="true" /><span class="sr-only">Redo</span>
    </button>
    <span class="mx-1 h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

    <ToolButtons class="shrink-0" />
    <button type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px] disabled:opacity-35 disabled:hover:bg-transparent" :class="button(selectionLocked)" :disabled="!canLockSelection" :aria-pressed="selectionLocked" :title="`Selection Lock Toggle${key('selection.lock')}: clicks in the views leave the selection as it is, and a drag anywhere moves it`" @click="actions.run('selection.lock')">
      <Lock v-if="selectionLocked" class="size-4" aria-hidden="true" />
      <LockOpen v-else class="size-4" aria-hidden="true" />
      <span class="sr-only">Selection Lock Toggle</span>
    </button>
    <span class="mx-1 h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

    <TransformOptions class="shrink-0" />
    <span class="mx-1 h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

    <SnapControls class="shrink-0" />
    <span class="mx-1 h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

    <NamedSets />
    <span class="mx-1 h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

    <button type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" :title="`Mirror${key('tool.mirror')}`" @click="actions.run('tool.mirror')">
      <Columns2 class="size-4" aria-hidden="true" /><span class="sr-only">Mirror</span>
    </button>
    <button type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" :title="`Align${key('tool.align')}: then click the object to align to`" @click="actions.run('tool.align')">
      <AlignCenterVertical class="size-4" aria-hidden="true" /><span class="sr-only">Align</span>
    </button>
    <button type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" :title="`Array${key('tool.array')}`" @click="actions.run('tool.array')">
      <LayoutGrid class="size-4" aria-hidden="true" /><span class="sr-only">Array</span>
    </button>
    <span class="mx-1 h-5 w-px shrink-0 bg-rule" aria-hidden="true" />

    <button type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px]" :class="button(explorerOpen)" :aria-pressed="explorerOpen" title="Scene Explorer" @click="explorerOpen = !explorerOpen">
      <PanelLeft class="size-4" aria-hidden="true" /><span class="sr-only">Scene Explorer</span>
    </button>

    <RenderButtons class="ml-auto shrink-0 pl-2" />
  </div>
</template>
