<script setup lang="ts">
// Max's quad menu: a right click in a view opens four quadrants around the cursor (tools 1 and
// display above, tools 2 and transform below), each a list from the centre outward, from the
// behaviour data (data/menus/quad.json). An item runs its action and closes the menu; Esc, a click
// elsewhere or another right click closes it too.
import { actions as actionList, chordFor, maxQuad } from "@3js-studio/behaviour";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

import { quadAt } from "../lib/panels.ts";
import { actions, keymap } from "../lib/studio.ts";

const labels = new Map(actionList.map((a) => [a.id, a.label]));
const menu = ref<HTMLElement | null>(null);

/** Each quadrant's items as built (actions not built yet are left out), separators trimmed. */
const quadrants = computed(() =>
  maxQuad.quadrants.map((q) => {
    const items = q.items.filter((i) => i === "-" || actions.has(i));
    while (items[0] === "-") items.shift();
    while (items.at(-1) === "-") items.pop();
    return { ...q, items: items.filter((it, k) => !(it === "-" && items[k - 1] === "-")) };
  }),
);

function run(id: string) {
  quadAt.value = null;
  actions.run(id);
}

const close = (event: Event) => {
  if (quadAt.value && !menu.value?.contains(event.target as Node)) quadAt.value = null;
};
const onKey = (event: KeyboardEvent) => event.key === "Escape" && (quadAt.value = null);
window.addEventListener("pointerdown", close, true);
window.addEventListener("keydown", onKey);
onBeforeUnmount(() => {
  window.removeEventListener("pointerdown", close, true);
  window.removeEventListener("keydown", onKey);
});

/** How far the whole menu moves to stay inside the window, as Max shifts a quad menu opened near an edge. */
const shift = ref({ x: 0, y: 0 });
watch(quadAt, async (at) => {
  shift.value = { x: 0, y: 0 };
  if (!at) return;
  await nextTick();
  const boxes = [...(menu.value?.children ?? [])].map((c) => c.getBoundingClientRect()).filter((b) => b.width);
  if (!boxes.length) return;
  const [left, right] = [Math.min(...boxes.map((b) => b.left)), Math.max(...boxes.map((b) => b.right))];
  const [top, bottom] = [Math.min(...boxes.map((b) => b.top)), Math.max(...boxes.map((b) => b.bottom))];
  const fit = (lo: number, hi: number, size: number) => (hi > size - 4 ? size - 4 - hi : 0) + (lo + (hi > size - 4 ? size - 4 - hi : 0) < 4 ? 4 - (lo + (hi > size - 4 ? size - 4 - hi : 0)) : 0);
  shift.value = { x: fit(left, right, window.innerWidth), y: fit(top, bottom, window.innerHeight) };
});

/** Where each quadrant sits: its corner of the cursor, its items growing away from it. */
const place = (corner: string) => ({
  left: corner.endsWith("left") ? undefined : "4px",
  right: corner.endsWith("left") ? "4px" : undefined,
  top: corner.startsWith("bottom") ? "4px" : undefined,
  bottom: corner.startsWith("top") ? "4px" : undefined,
});
</script>

<template>
  <div v-if="quadAt" ref="menu" class="fixed z-50" :style="{ left: `${quadAt.x + shift.x}px`, top: `${quadAt.y + shift.y}px` }" role="menu" aria-label="Quad menu" @contextmenu.prevent>
    <div class="absolute -top-1 -left-1 size-2 rounded-full bg-sodium" aria-hidden="true" />
    <div
      v-for="q in quadrants"
      :key="q.corner"
      class="absolute flex w-max min-w-44 rounded-[3px] border border-rule bg-panel py-1 shadow-[0_8px_24px_rgb(0_0_0/0.45)]"
      :class="q.corner.startsWith('top') ? 'flex-col-reverse' : 'flex-col'"
      :style="place(q.corner)"
      :aria-label="q.label"
    >
      <template v-for="(item, k) in q.items" :key="`${item}${k}`">
        <div v-if="item === '-'" class="my-1 border-t border-rule" />
        <button
          v-else
          type="button"
          role="menuitem"
          class="flex items-center justify-between gap-6 px-3 py-1 text-left text-[12px] hover:bg-hover"
          :class="q.corner.endsWith('left') ? 'flex-row-reverse text-right' : ''"
          @click="run(item)"
        >
          {{ labels.get(item) ?? item }}
          <kbd v-if="chordFor(keymap, item)" class="font-sans text-[11px] text-faint">{{ chordFor(keymap, item) }}</kbd>
        </button>
      </template>
    </div>
  </div>
</template>
