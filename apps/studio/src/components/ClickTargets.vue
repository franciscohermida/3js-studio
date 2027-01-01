<script setup lang="ts">
// Published Controls: the objects a click on which sets off an event or a switch, and the one selected to add to them.
import type { SceneInput } from "@3js-studio/scene";
import { X } from "@lucide/vue";
import { computed } from "vue";

import { setClick } from "../lib/controls.ts";
import { docVersion, model, selectedItems, selection } from "../lib/studio.ts";

const { input } = defineProps<{ input: SceneInput }>();
const emit = defineEmits<{ edit: [run: () => void] }>();

const targets = computed(() => (void docVersion.value, (input.click ?? []).map((id) => ({ id, name: model.doc.nodes[id]?.name }))));
/** The object selected, of this scene: one inside a placed scene is that scene's to publish. */
const picked = computed(() => {
  void docVersion.value;
  const one = selectedItems.value.length === 1 ? model.doc.nodes[selectedItems.value[0]!.id] : undefined;
  return one && !input.click?.includes(one.id) ? one : undefined;
});
const says = computed(() => (picked.value ? `On a click on ${picked.value.name}` : targets.value.length ? "Select another object to click" : "Select the object to click"));
</script>

<template>
  <div class="flex flex-wrap items-center gap-1">
    <span v-for="t in targets" :key="t.id" class="flex h-6 min-w-0 max-w-full items-center rounded-[3px] border border-rule bg-sunken">
      <button type="button" class="min-w-0 truncate px-1.5 disabled:text-danger" :disabled="!t.name" :title="t.name ? `Clicked, it sets this off. Select ${t.name}` : 'That object is gone from the scene'" @click="selection.set([t.id])">{{ t.name ?? "gone" }}</button>
      <button type="button" class="grid size-6 shrink-0 place-items-center text-muted hover:text-ink" :title="`No longer on a click on ${t.name ?? 'it'}`" @click="emit('edit', () => setClick(input.key, t.id, false))"><X class="size-3" aria-hidden="true" /><span class="sr-only">No longer on a click on {{ t.name ?? "it" }}</span></button>
    </span>
    <button type="button" class="h-6 min-w-0 flex-1 truncate rounded-[3px] border border-rule bg-raised px-2 text-left hover:bg-hover disabled:opacity-40" :disabled="!picked" title="In a game, and with Play Controls open, a click on it or on what is linked under it sets this off" @click="emit('edit', () => setClick(input.key, picked!.id, true))">{{ says }}</button>
  </div>
</template>
