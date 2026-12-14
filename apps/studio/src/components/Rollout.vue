<script setup lang="ts">
// One of Max's rollouts in the command panel: a titled section that opens and closes, each
// remembered by its title between visits, so a panel shows what this person keeps open.
import { useLocalStorage } from "@vueuse/core";
import { ChevronDown } from "@lucide/vue";

const props = defineProps<{ title: string; closed?: boolean }>();
const open = useLocalStorage(`3js-studio:rollout-${props.title}`, !props.closed);
</script>

<template>
  <section class="border-t border-rule">
    <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open" @click="open = !open">
      <ChevronDown class="size-3.5 text-muted transition-transform" :class="open ? '' : '-rotate-90'" aria-hidden="true" />
      {{ title }}
      <slot name="aside" />
    </button>
    <div v-if="open" class="px-3 pb-3">
      <slot />
    </div>
  </section>
</template>
