<script setup lang="ts">
// A small floating dialog over the views, as Max's modeless tool windows are (Grid and Snap
// Settings, Mirror, Align, Array, Transform Type-In, an operation's settings): moved by its title
// bar, its place remembered under `name`, as tall as what it holds. Escape closes it. One that stays open beside the work
// (`folds`) folds to its title bar, by its chevron or a double click there, and scrolls rather than run off the screen's lower edge.
import { useDraggable, useLocalStorage } from "@vueuse/core";
import { ChevronDown, X } from "@lucide/vue";
import { onMounted, ref, useTemplateRef } from "vue";

import { useWindowOrder } from "../lib/windowStack.ts";

const props = defineProps<{ name: string; title: string; width?: number; at?: { x: number; y: number }; folds?: boolean; /** Opens without taking the keyboard: nobody at the page asked for it. */ quiet?: boolean }>();
const folded = props.folds ? useLocalStorage(`3js-studio:window-${props.name}-folded`, false) : ref(false);
const emit = defineEmits<{ close: [] }>();

const header = useTemplateRef<HTMLElement>("header");
const root = useTemplateRef<HTMLElement>("root");
// Focus goes to the window as it opens (not into a field, so keys such as Ctrl+Z still reach the studio), and Escape and Tab work at once.
onMounted(() => props.quiet || root.value?.focus());
const saved = useLocalStorage(`3js-studio:window-${props.name}`, props.at ?? { x: 360, y: 120 });
saved.value = { x: Math.min(Math.max(saved.value.x, 0), Math.max(window.innerWidth - 160, 0)), y: Math.min(Math.max(saved.value.y, 0), Math.max(window.innerHeight - 40, 0)) };
const { style, y } = useDraggable(header, { initialValue: saved.value, onEnd: (p) => (saved.value = { x: p.x, y: p.y }), preventDefault: true });
// Mounted as it opens, so it opens in front of the other windows; a click or focus in it brings it back there.
const { z, raise } = useWindowOrder(() => true);
/** Asked for again while it is open: unfolded, and in front. */
function show() {
  folded.value = false;
  raise();
  root.value?.focus();
}
defineExpose({ show });
</script>

<template>
  <section
    ref="root"
    tabindex="-1"
    class="fixed flex flex-col overflow-hidden rounded-[4px] border border-rule bg-panel shadow-[0_12px_32px_rgb(0_0_0/0.5)]"
    :style="`${style};width:${width ?? 300}px;z-index:${z};max-height:${folds ? `max(9rem, calc(100vh - ${Math.max(y, 0) + 8}px))` : 'calc(100vh - 2rem)'}`"
    :aria-label="title"
    role="dialog"
    @keydown.esc.stop="emit('close')"
    @pointerdown.capture="raise"
    @focusin="raise"
  >
    <header ref="header" class="flex h-8 shrink-0 cursor-move items-center gap-2 border-b border-rule bg-raised px-3 select-none" @dblclick="folds && (folded = !folded)">
      <button v-if="folds" type="button" class="-ml-1.5 grid size-5 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" :aria-expanded="!folded" :title="folded ? 'Unfold' : 'Fold to its title'" @click="folded = !folded" @dblclick.stop>
        <ChevronDown class="size-3.5 transition-transform" :class="folded ? '-rotate-90' : ''" aria-hidden="true" /><span class="sr-only">{{ folded ? "Unfold" : "Fold" }}</span>
      </button>
      <h2 class="text-[12px] font-semibold">{{ title }}</h2>
      <slot name="title" />
      <button type="button" class="ml-auto grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" title="Close" @click="emit('close')">
        <X class="size-3.5" aria-hidden="true" /><span class="sr-only">Close</span>
      </button>
    </header>
    <div v-if="!folded" class="min-h-0 overflow-y-auto">
      <slot />
    </div>
    <footer v-if="$slots.footer && !folded" class="flex shrink-0 items-center justify-end gap-2 border-t border-rule px-3 py-2">
      <slot name="footer" />
    </footer>
  </section>
</template>
