<script setup lang="ts">
// Max's Coordinate Display in the status bar: X, Y and Z for the tool in use (Move and Select:
// position; Rotate: degrees; Scale: percent), in Max's axes (Z up). Absolute shows the one
// selected object's values and sets them; Offset starts at zero and moves, turns or scales every
// selected object by what is typed. With nothing selected it reads out where the cursor is on the
// view's grid, as Max does; blank with several objects in Absolute.
import { computed, ref, watch } from "vue";

import { docVersion, selected, tool } from "../lib/studio.ts";
import { applyOffset, cursorPoint, maxTransformOf, setAbsolute, type TransformKind, transformTick } from "../lib/transform.ts";
import { displayUnit, toDisplay } from "../lib/units.ts";
import Spinner from "./Spinner.vue";

const offset = ref(false);
const AXES = ["X", "Y", "Z"] as const;

const kind = computed<TransformKind>(() => (tool.value === "rotate" ? "rotation" : tool.value === "scale" ? "scale" : "position"));
const values = computed(() => {
  void docVersion.value;
  void transformTick.value;
  if (selected.value.length !== 1) return null;
  return maxTransformOf(selected.value[0]!)?.[kind.value] ?? null;
});
const shown = computed(() => selected.value.length > 0 && (offset.value || !!values.value));
/** Nothing selected: the cursor on the grid, read only. */
const cursor = computed(() => (selected.value.length ? null : cursorPoint.value));
/** A position is shown and typed in the Display Unit (lib/units.ts). */
const factor = computed(() => (kind.value === "position" ? toDisplay.value : 1));
const format = (n: number) => String(Number((n * toDisplay.value).toFixed(3)));
const suffix = computed(() => (kind.value === "rotation" ? "°" : kind.value === "scale" ? "%" : ` ${displayUnit.value}`));
const step = computed(() => (kind.value === "rotation" ? 0.5 : kind.value === "scale" ? 0.5 : 0.1));

// Offset fields keep what was typed or dragged so far; each change applies only what was added.
const applied = ref<[number, number, number]>([0, 0, 0]);
const round = ref(0);
watch([selected, tool, offset], () => {
  applied.value = [0, 0, 0];
  round.value++;
});

function set(axis: 0 | 1 | 2, shown: number) {
  const value = shown / factor.value;
  if (offset.value) {
    applyOffset(kind.value, axis, value - applied.value[axis]);
    applied.value[axis] = value;
  } else if (selected.value.length === 1) setAbsolute(selected.value[0]!, kind.value, axis, value);
}
</script>

<template>
  <div class="flex items-center gap-1.5" aria-label="Coordinate display">
    <button
      type="button"
      class="h-5 rounded-[3px] border border-rule px-1.5 text-[11px]"
      :class="offset ? 'bg-sodium/90 text-sunken' : 'text-muted hover:bg-hover hover:text-ink'"
      :aria-pressed="offset"
      :title="offset ? 'Offset Mode Transform Type-In: typed values move, turn or scale by that much' : 'Absolute Mode Transform Type-In: typed values set the object\'s own'"
      @click="offset = !offset"
    >
      {{ offset ? "Offset" : "Absolute" }}
    </button>
    <label v-for="(axis, k) in AXES" :key="axis" class="flex items-center gap-1">
      <span class="text-faint">{{ axis }}:</span>
      <Spinner
        v-if="shown"
        :key="round"
        class="w-20"
        :model-value="(offset ? applied[k]! : (values?.[k] ?? 0)) * factor"
        :label="`${axis} ${kind}`"
        :step="step"
        :suffix="suffix"
        @update:model-value="set(k as 0 | 1 | 2, $event)"
      />
      <span v-else class="flex h-5 w-20 items-center justify-end rounded-[3px] border border-rule/60 px-1.5 text-muted tabular-nums">{{ cursor ? format(cursor[k]!) : "" }}</span>
    </label>
  </div>
</template>
