<script setup lang="ts">
// Hierarchy > Stands On: the point the selected object stands on and goes with, turned as the point is.
import { followSays } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";

import { pointsVersion, standOn } from "../lib/follows.ts";
import { placedScenes } from "../lib/generatorTypes.ts";
import { isInside } from "../lib/inside.ts";
import { docVersion, model, selectedItems } from "../lib/studio.ts";
import PointField from "./PointField.vue";
import Rollout from "./Rollout.vue";

/** The one object selected, of this scene: what a placed scene's parts stand on is that scene's. */
const id = computed(() => (selectedItems.value.length === 1 && !isInside(selectedItems.value[0]!.id) ? selectedItems.value[0]!.id : undefined));
const on = computed(() => {
  void docVersion.value;
  void pointsVersion.value;
  return id.value ? followSays(model.doc, (file) => placedScenes.docOf(file), id.value) : null;
});
const off = computed(() => (void docVersion.value, !!(id.value && model.doc.nodes[id.value]?.follows?.offset)));
const keep = ref(false);
const refused = ref<string | null>(null);
watch(id, () => (refused.value = null));
const choose = (point: string | null) => (refused.value = id.value ? standOn(id.value, point, keep.value) : null);
</script>

<template>
  <Rollout title="Stands On">
    <div v-if="id" class="grid gap-2">
      <PointField :key="id" :value="on?.point ?? ''" label="Stands on" :but="id" @change="choose" />
      <label class="flex items-center gap-2" title="It keeps its distance and turn from the point as they are now. Off, it goes to the point and turns as it does">
        <input v-model="keep" type="checkbox" class="size-3.5 accent-sodium" />
        Keep where it is
      </label>
      <button v-if="on && !on.gone && off" type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover" title="Right on the point, turned as it is" @click="refused = standOn(id, on.point)">Put on the Point</button>
      <p v-if="refused" class="text-danger">{{ refused[0]!.toUpperCase() + refused.slice(1) }}</p>
      <p v-else-if="on?.gone" class="text-danger">{{ on.says }}</p>
      <p v-else class="text-faint">It goes where the point goes, and turns with it. Moved by hand, it keeps its new distance.</p>
    </div>
    <p v-else class="text-muted">Select one object to stand it on a point.</p>
  </Rollout>
</template>
