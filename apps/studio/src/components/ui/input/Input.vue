<script setup lang="ts" generic="T extends string | number | null = string">
import type { HTMLAttributes } from "vue";
import { useVModel } from "@vueuse/core";
import { cn } from "../../../lib/utils.ts";

// Generic over the value it holds, so `v-model` types what it writes back: TypeScript 7.1 checks the
// `update:modelValue` payload against the bound ref.
const props = defineProps<{
  defaultValue?: T;
  modelValue?: T;
  class?: HTMLAttributes["class"];
}>();

const emits = defineEmits<{
  (e: "update:modelValue", payload: T): void;
}>();

// With T open, Vue's DefineProps<…> type hides `modelValue` from useVModel's overloads (TS2769): it gets the plain shape
// the props have at run time.
const modelValue = useVModel(props as { modelValue?: T; defaultValue?: T }, "modelValue", emits, {
  passive: true,
  defaultValue: props.defaultValue,
});
</script>

<template>
  <input
    v-model="modelValue"
    data-slot="input"
    :class="
      cn(
        'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input h-9 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
        'aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive',
        props.class,
      )
    "
  />
</template>
