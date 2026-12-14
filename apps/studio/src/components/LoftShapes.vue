<script setup lang="ts">
// Loft's Path Parameters and Get Shape (Max's Loft, here a modifier on its path): the shapes carried along the path,
// each at a level in percent of its length. Get Shape picks a spline or shape in the views and puts it at the Path
// level; a shape already at that level is replaced, as in Max. Kept by node, so the Loft follows the shape as it is
// edited (cook/picks.ts fills each shape in when the stack runs).
import type { Id } from "@3js-studio/scene";
import { X } from "@lucide/vue";
import { computed, ref, watch } from "vue";

import { cancelPicking, pickingTarget, pickPrompt } from "../lib/picking.ts";
import { editor } from "../lib/studio.ts";
import Spinner from "./Spinner.vue";

type Entry = { at: number; node?: Id; shape?: unknown };
const props = defineProps<{ value: unknown }>();
const emit = defineEmits<{ change: [value: Entry[]] }>();

const entries = computed<Entry[]>(() => (Array.isArray(props.value) ? (props.value as Entry[]) : []));
const sorted = computed(() => entries.value.map((e, k) => ({ e, k })).sort((a, b) => a.e.at - b.e.at));
const nameOf = (e: Entry) => (e.node ? (editor.model.doc.nodes[e.node]?.name ?? "A deleted shape") : "A kept shape");

/** The level the next Get Shape puts its shape at: Max's Path spinner. */
const path = ref(0);
const picking = ref(false);
watch(pickingTarget, (target) => {
  if (!target) picking.value = false;
});

function splineNode(id: Id): boolean {
  const object = editor.model.doc.nodes[id]?.object;
  return !!object && !!editor.sceneView.stackOf(object)?.shape();
}

function getShape() {
  if (picking.value) return cancelPicking();
  picking.value = true;
  pickPrompt.value = `Get Shape at ${path.value} %: click a spline or shape (right click or Esc to stop)`;
  const pick = (id: Id | undefined) => {
    if (id && splineNode(id)) {
      cancelPicking();
      const at = path.value;
      emit("change", [...entries.value.filter((e) => e.at !== at), { at, node: id }].sort((a, b) => a.at - b.at));
    } else pickingTarget.value = pick;
  };
  pickingTarget.value = pick;
}

// The list keeps its order as it is edited (the engine sorts by level), so a row dragged past another stays the same
// entry: sorted, the dragged spinner went on writing the other shape's level (a review, 2026-12-07). Shown by level.
const setAt = (k: number, at: number) => emit("change", entries.value.map((e, j) => (j === k ? { ...e, at } : e)));
const remove = (k: number) => emit("change", entries.value.filter((_, j) => j !== k));
</script>

<template>
  <div class="grid gap-1.5">
    <h3 class="text-faint">Shapes on the path</h3>
    <p v-if="!entries.length" class="text-muted">None yet: set Path to a level and Get Shape, then click a spline or shape.</p>
    <div v-for="{ e, k } in sorted" :key="k" class="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-1">
      <Spinner :model-value="e.at" label="Level along the path" :step="0.5" :min="0" :max="100" suffix=" %" @update:model-value="setAt(k, $event)" />
      <span class="truncate" :title="nameOf(e)">{{ nameOf(e) }}</span>
      <button type="button" class="grid size-6 place-items-center rounded-[3px] hover:bg-hover" :aria-label="`Remove ${nameOf(e)} at ${e.at} %`" :title="`Remove ${nameOf(e)}`" @click="remove(k)">
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </div>
    <div class="mt-1 grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-1">
      <Spinner v-model="path" label="Path" :step="0.5" :min="0" :max="100" suffix=" %" />
      <button
        type="button"
        class="h-6 rounded-[3px] border border-rule px-2"
        :class="picking ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-raised hover:bg-hover'"
        :aria-pressed="picking"
        @click="getShape"
      >
        {{ picking ? "Click a shape…" : "Get Shape" }}
      </button>
    </div>
  </div>
</template>
