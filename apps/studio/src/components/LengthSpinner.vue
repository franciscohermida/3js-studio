<script setup lang="ts">
// A Spinner for a length: the value is the scene's (its System Unit, what the document and the tools keep), shown and
// typed in the Display Unit with the unit after it, as Max's spinners follow Units Setup (lib/units.ts).
import { computed } from "vue";

import { displayUnit, toDisplay } from "../lib/units.ts";
import Spinner from "./Spinner.vue";

const props = withDefaults(
  defineProps<{
    modelValue: number;
    /** Change per pixel dragged, in the scene's unit. */
    step?: number;
    min?: number;
    max?: number;
    label: string;
    disabled?: boolean;
  }>(),
  { step: 0.1, min: -Infinity, max: Infinity },
);
const emit = defineEmits<{ "update:modelValue": [value: number]; start: []; end: [] }>();
const k = computed(() => toDisplay.value);
</script>

<template>
  <Spinner
    :model-value="modelValue * k"
    :step="step * k"
    :min="min * k"
    :max="max * k"
    :suffix="displayUnit"
    :label="label"
    :disabled="disabled"
    @update:model-value="emit('update:modelValue', $event / k)"
    @start="emit('start')"
    @end="emit('end')"
  />
</template>
