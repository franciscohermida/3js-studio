<script setup lang="ts" generic="T extends AcceptableValue | AcceptableValue[] = AcceptableValue | AcceptableValue[]">
import type { VariantProps } from "class-variance-authority";
import type { AcceptableValue, ToggleGroupRootProps } from "reka-ui";
import type { HTMLAttributes } from "vue";
import type { toggleVariants } from "../toggle/index.ts";
import { reactiveOmit } from "@vueuse/core";
import { ToggleGroupRoot, useForwardProps } from "reka-ui";
import { provide } from "vue";
import { cn } from "../../../lib/utils.ts";

type ToggleGroupVariants = VariantProps<typeof toggleVariants>;

const props = withDefaults(
  defineProps<
    ToggleGroupRootProps<T> & {
      class?: HTMLAttributes["class"];
      variant?: ToggleGroupVariants["variant"];
      size?: ToggleGroupVariants["size"];
      spacing?: number;
    }
  >(),
  {
    spacing: 0,
  },
);

// Generic over the value it holds, so `v-model` types what it writes back: TypeScript 7.1 checks the
// `update:modelValue` payload against the bound ref. reka types the payload as any value; it is one of the items'
// values, a list of them with `type="multiple"`, or `undefined` when a single group's pressed item is pressed again.
const emits = defineEmits<{ "update:modelValue": [payload: T | undefined] }>();

provide("toggleGroup", {
  variant: props.variant,
  size: props.size,
  spacing: props.spacing,
});

const delegatedProps = reactiveOmit(props, "class", "size", "variant");
const forwarded = useForwardProps(delegatedProps);
</script>

<template>
  <ToggleGroupRoot
    v-slot="slotProps"
    data-slot="toggle-group"
    :data-size="size"
    :data-variant="variant"
    :data-spacing="spacing"
    :style="{
      '--gap': spacing,
    }"
    v-bind="forwarded"
    @update:model-value="(value) => emits('update:modelValue', value as T | undefined)"
    :class="
      cn(
        'group/toggle-group flex w-fit items-center gap-[--spacing(var(--gap))] rounded-md data-[spacing=default]:data-[variant=outline]:shadow-xs',
        props.class,
      )
    "
  >
    <slot v-bind="slotProps" />
  </ToggleGroupRoot>
</template>
