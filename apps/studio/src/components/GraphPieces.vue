<script setup lang="ts">
// Volume from Objects' list in the graph editor: the scene's objects in the order they are worked through, each with what
// it does to those before it and how softly. A row takes its object by name, as Guide and Object Merge take theirs.
import { graphVolumeRows, VOLUME_OPERATIONS } from "@3js-studio/cook";
import type { Value } from "@3js-studio/scene";
import { ArrowDown, ArrowUp, X } from "@lucide/vue";
import { computed } from "vue";

import { docVersion, model } from "../lib/studio.ts";
import LengthSpinner from "./LengthSpinner.vue";

const props = defineProps<{ modelValue: unknown; /** Whether a volume is wired in before the first of them. */ started: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: Value] }>();

const rows = computed(() => graphVolumeRows({ objects: props.modelValue as Value }));
/** By name or id: an id (a list a script wrote) reads as its object's name. */
const nameOf = (ref: string) => (void docVersion.value, model.doc.nodes[ref]?.name ?? ref);
const missing = (ref: string) => (void docVersion.value, !!ref && !model.doc.nodes[ref] && !Object.values(model.doc.nodes).some((n) => n.name === ref));
const write = (next: { object: string; op: string; soft: number }[]) => emit("update:modelValue", next as unknown as Value);
const change = (at: number, over: Partial<{ object: string; op: string; soft: number }>) => write(rows.value.map((r, k) => (k === at ? { ...r, ...over } : r)));
const swap = (at: number, by: number) => {
  const next = [...rows.value];
  [next[at], next[at + by]] = [next[at + by]!, next[at]!];
  write(next);
};
const field = "h-6 min-w-0 rounded-[3px] border bg-sunken px-1 text-[12px] outline-none focus:border-sodium";
const button = "flex h-6 w-5 items-center justify-center rounded-[3px] text-muted enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-30";
function add(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.value.trim()) write([...rows.value, { object: input.value.trim(), op: rows.value.length || props.started ? "Cut" : "Add", soft: 0 }]);
  input.value = "";
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <h4 class="text-[11px] font-semibold text-muted">Objects, in order</h4>
    <ol class="flex flex-col gap-1.5">
      <li v-for="(r, k) in rows" :key="k" class="grid grid-cols-[14px_1fr_20px_20px_20px] items-center gap-x-0.5 gap-y-1">
        <span class="text-[11px] text-faint">{{ k + 1 }}</span>
        <input :value="nameOf(r.object)" list="graph-object-names" :aria-label="`Object ${k + 1}`" :title="missing(r.object) ? `No object is called ${r.object}` : undefined" :class="[field, missing(r.object) ? 'border-danger' : 'border-rule']" @change="change(k, { object: ($event.target as HTMLInputElement).value.trim() })" />
        <button type="button" :class="button" :disabled="!k" :aria-label="`Move ${nameOf(r.object)} up`" title="Move up" @click="swap(k, -1)"><ArrowUp :size="12" /></button>
        <button type="button" :class="button" :disabled="k === rows.length - 1" :aria-label="`Move ${nameOf(r.object)} down`" title="Move down" @click="swap(k, 1)"><ArrowDown :size="12" /></button>
        <button type="button" :class="button" :aria-label="`Take ${nameOf(r.object)} off the list`" title="Take it off the list" @click="write(rows.filter((_, i) => i !== k))"><X :size="12" /></button>
        <div class="col-start-2 col-end-6 grid grid-cols-[64px_1fr] items-center gap-1">
          <select :value="r.op" :aria-label="`What ${nameOf(r.object)} does`" :class="[field, 'border-rule']" @change="change(k, { op: ($event.target as HTMLSelectElement).value })">
            <option v-for="o in VOLUME_OPERATIONS" :key="o" :value="o">{{ o }}</option>
          </select>
          <LengthSpinner v-if="k || started" :label="`Softness of ${nameOf(r.object)}`" :model-value="r.soft" :min="0" :step="0.005" title="Softness" @update:model-value="change(k, { soft: $event })" />
          <span v-else class="text-[11px] text-faint">starts the solid</span>
        </div>
      </li>
    </ol>
    <input list="graph-object-names" placeholder="Add an object by its name" aria-label="Add an object by its name" :class="[field, 'border-rule']" @change="add" />
  </div>
</template>
