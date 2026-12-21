<script setup lang="ts" generic="T = boolean">
import type { CheckboxRootProps } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { reactiveOmit } from "@vueuse/core";
import { Check } from "@lucide/vue";
import { CheckboxIndicator, CheckboxRoot, useForwardProps } from "reka-ui";
import { cn } from "../../../lib/utils.ts";

// Generic over the value it holds, so `v-model` types what it writes back: TypeScript 7.1 checks the
// `update:modelValue` payload against the bound ref. reka types the payload `T | "indeterminate"`, but a click writes
// only `trueValue` or `falseValue` (an indeterminate box becomes `trueValue`), so the payload is `T`.
const props = defineProps<CheckboxRootProps<T> & { class?: HTMLAttributes["class"] }>();
const emits = defineEmits<{ "update:modelValue": [value: T] }>();

const delegatedProps = reactiveOmit(props, "class");

const forwarded = useForwardProps(delegatedProps);
</script>

<template>
  <CheckboxRoot
    v-slot="slotProps"
    data-slot="checkbox"
    v-bind="forwarded"
    @update:model-value="(value) => emits('update:modelValue', value as T)"
    :class="
      cn(
        'peer border-input data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=checked]:border-primary focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive size-4 shrink-0 rounded-[4px] border shadow-xs transition-shadow outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50',
        props.class,
      )
    "
  >
    <CheckboxIndicator data-slot="checkbox-indicator" class="grid place-content-center text-current transition-none">
      <slot v-bind="slotProps">
        <Check class="size-3.5" />
      </slot>
    </CheckboxIndicator>
  </CheckboxRoot>
</template>
