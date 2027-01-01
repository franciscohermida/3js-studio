<script setup lang="ts">
// A point to stand on or to leave from: chosen from a list of the scene's Point helpers, the sockets its placed scenes hand
// out and any object, or picked in the views.
import type { Id } from "@3js-studio/scene";
import { Crosshair, X } from "@lucide/vue";
import { computed, onUnmounted, ref, watch } from "vue";

import { pointUnder } from "../lib/createCable.ts";
import { type PointChoice, pointChoices, pointSays, pointsVersion } from "../lib/follows.ts";
import { cancelPicking, pickingTarget, pickPrompt } from "../lib/picking.ts";
import { docVersion } from "../lib/studio.ts";

const props = defineProps<{
  value: string;
  label: string;
  /** The node it is for: it can't be chosen, nor what goes where it goes. */
  but?: Id;
  /** What the field says with nothing chosen. */
  empty?: string;
}>();
const emit = defineEmits<{ change: [point: string | null] }>();

const now = computed(() => (void docVersion.value, void pointsVersion.value, props.value ? pointSays(props.value) : null));
/** Read when the list opens: a big scene has thousands, and they change with every edit. */
const choices = ref<PointChoice[]>([]);
const read = () => (choices.value = pointChoices(props.but));
const KINDS = [
  { of: "socket", label: "Points of placed scenes" },
  { of: "point", label: "Point helpers" },
  { of: "object", label: "Objects, at their pivots" },
] as const;
const listed = computed(() => KINDS.map((k) => ({ ...k, choices: choices.value.filter((c) => c.of === k.of) })).filter((k) => k.choices.length));

const picking = ref(false);
watch(pickingTarget, (target) => {
  if (!target) picking.value = false;
});
function pick() {
  if (picking.value) return cancelPicking();
  picking.value = true;
  pickPrompt.value = `${props.label}: click a Point helper, a socket or an object (right click or Esc to stop)`;
  pickingTarget.value = (_, hit) => {
    const point = hit ? pointUnder(hit, props.but) : null;
    if (!point) return;
    cancelPicking();
    emit("change", point);
  };
}
onUnmounted(() => {
  if (picking.value) cancelPicking();
});
</script>

<template>
  <div class="flex h-6 min-w-0 items-center gap-1">
    <select
      class="h-6 min-w-0 flex-1 rounded-[3px] border bg-sunken px-1.5 hover:bg-hover"
      :class="now?.gone ? 'border-danger text-danger' : 'border-rule'"
      :aria-label="label"
      :title="now?.name"
      :value="value"
      @pointerdown="read"
      @focus="read"
      @change="emit('change', ($event.target as HTMLSelectElement).value || null)"
    >
      <option value="">{{ empty ?? "None" }}</option>
      <option v-if="now && !choices.some((c) => c.point === value)" :value="value">{{ now.name }}</option>
      <optgroup v-for="k in listed" :key="k.of" :label="k.label">
        <option v-for="c in k.choices" :key="c.point" :value="c.point">{{ c.name }}</option>
      </optgroup>
    </select>
    <button
      type="button"
      class="grid size-6 shrink-0 place-items-center rounded-[3px] border border-rule"
      :class="picking ? 'bg-sodium/90 text-sunken' : 'bg-raised hover:bg-hover'"
      :aria-pressed="picking"
      :aria-label="`Pick ${label} in the views`"
      :title="picking ? 'Click a point, a socket or an object in the views; right click or Esc stops' : `Pick ${label} in the views`"
      @click="pick"
    >
      <Crosshair class="size-3.5" aria-hidden="true" />
    </button>
    <button v-if="value" type="button" class="grid size-6 shrink-0 place-items-center rounded-[3px] hover:bg-hover" :aria-label="`Clear ${label}`" :title="`Clear ${label}`" @click="emit('change', null)">
      <X class="size-3.5" aria-hidden="true" />
    </button>
  </div>
</template>
