<script setup lang="ts">
// Max's Create Selection Set field on the main toolbar: an editable list. Choosing a name selects
// its set; typing a new one and Enter names what is selected (at a sub-object level, the picked
// parts). A native input with a datalist: shadcn-vue has no editable combo box, and this one needs
// nothing more than typing or picking a name.
import { ref } from "vue";

import { namedSets, useNamedSet } from "../lib/namedSets.ts";
import { subObject } from "../lib/subobjects.ts";

const text = ref("");
function commit() {
  if (useNamedSet(text.value)) (document.activeElement as HTMLElement | null)?.blur();
}
// Picking from the list fills the input with an existing name: select it at once, as Max does.
function onInput() {
  if (namedSets.value.includes(text.value.trim())) useNamedSet(text.value);
}
</script>

<template>
  <div class="flex shrink-0 items-center">
    <input
      v-model="text"
      list="named-selection-sets"
      class="h-7 w-36 rounded-[3px] border border-rule bg-sunken px-2 text-ink placeholder:text-faint focus:border-sodium focus:outline-none"
      :placeholder="subObject ? 'Create Sub-object Set' : 'Create Selection Set'"
      :title="subObject ? 'Named sub-object selection sets of this level: pick one to select it, or type a name and Enter to name what is picked' : 'Named selection sets: pick one to select it, or type a name and Enter to name the selection'"
      aria-label="Named selection sets"
      @input="onInput"
      @keydown.enter="commit"
      @keydown.escape="($event.target as HTMLInputElement).blur()"
    />
    <datalist id="named-selection-sets">
      <option v-for="name in namedSets" :key="name" :value="name" />
    </datalist>
  </div>
</template>
