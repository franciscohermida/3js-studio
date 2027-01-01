<script setup lang="ts">
// A placed scene's parts and events, first among its controls in the Modify panel: the state each part is in, and what can be
// sent to it. An event here is an edit that goes straight to where it ends; Play Controls plays the way there, as a game does.
import type { ScenePart, SceneState } from "@3js-studio/scene";
import { computed } from "vue";

import { canSend, controlsOf, sendEvent, setState } from "../lib/controls.ts";
import { placedVersion } from "../lib/generatorTypes.ts";
import { heldByInput, insideOf, isInside, plainly } from "../lib/inside.ts";
import { docVersion } from "../lib/studio.ts";

const props = defineProps<{ node: string }>();
/** Runs an edit, and says why where it can't be done. */
const emit = defineEmits<{ run: [edit: () => void] }>();
const controls = computed(() => {
  void docVersion.value;
  void placedVersion.value;
  return controlsOf(props.node);
});
const events = computed(() => controls.value?.of.inputs.filter((i) => i.type === "trigger") ?? []);
/** Why a part's states can't be set here, inside another scene whose own controls set them. */
const held = computed(() => {
  void docVersion.value;
  const at = isInside(props.node) ? insideOf(props.node) : null;
  return new Map((at ? (controls.value?.of.parts ?? []) : []).map((p) => [p.key, plainly([...new Set(p.states.flatMap((s) => Object.keys(s.values)))].map((k) => heldByInput(at!, "values", k)).find(Boolean) ?? null)]));
});
const title = (p: ScenePart, s: SceneState) => held.value.get(p.key) ?? s.doc;
</script>

<template>
  <template v-if="controls">
    <!-- The last column is the fields' below: what puts one of them back. -->
    <div v-for="p in controls.of.parts" :key="p.key" class="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2 pr-7" :title="p.doc">
      <span class="truncate text-muted">{{ p.label ?? p.key }}</span>
      <div class="flex min-h-6 flex-wrap overflow-hidden rounded-[3px] border border-rule" role="radiogroup" :aria-label="p.label ?? p.key">
        <button
          v-for="s in p.states"
          :key="s.name"
          type="button"
          role="radio"
          class="min-w-0 flex-1 truncate px-1 disabled:opacity-40"
          :class="controls.states[p.key] === s.name ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'"
          :aria-checked="controls.states[p.key] === s.name"
          :disabled="!!held.get(p.key)"
          :title="title(p, s)"
          @click="emit('run', () => setState(node, p, s.name))"
        >
          {{ s.name }}
        </button>
      </div>
    </div>
    <div v-if="events.length" class="flex flex-wrap gap-1 pr-7">
      <button
        v-for="e in events"
        :key="e.key"
        type="button"
        class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised"
        :disabled="!canSend(controls, e.key)"
        :title="e.doc"
        @click="emit('run', () => void sendEvent(node, e.key))"
      >
        {{ e.label ?? e.key }}
      </button>
    </div>
  </template>
</template>
