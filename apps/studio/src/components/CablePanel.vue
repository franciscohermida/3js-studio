<script setup lang="ts">
// Under a Cable's settings, in Create and in Modify: what it passes by, what it lies on and what is wrong with it, and
// Settle Again.
import type { CableVia, Id, Value } from "@3js-studio/scene";
import { cableSays, viasOf } from "@3js-studio/scene";
import { X } from "@lucide/vue";
import { computed } from "vue";

import { cableBusy, cablesVersion, layAgain } from "../lib/cables.ts";
import { pointsVersion } from "../lib/follows.ts";
import { placedScenes } from "../lib/generatorTypes.ts";
import { baseOf, updateBase } from "../lib/stacks.ts";
import { docVersion, model } from "../lib/studio.ts";
import PointField from "./PointField.vue";

const props = defineProps<{ id: Id }>();
const vias = computed(() => (void docVersion.value, viasOf(baseOf(props.id)?.params ?? {})));
const state = computed(() => {
  void docVersion.value;
  void cablesVersion.value;
  void pointsVersion.value;
  return { ...cableSays(model.doc, (file) => placedScenes.docOf(file), props.id), busy: cableBusy(props.id) };
});
const upper = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const change = (next: CableVia[]) => updateBase(props.id, "via", next as unknown as Value);
const put = (k: number, point: string | null) => change(point ? vias.value.map((v, j) => (j === k ? { ...v, point } : v)) : vias.value.filter((_, j) => j !== k));
const hold = (k: number, held: boolean) => change(vias.value.map((v, j) => (j === k ? { point: v.point, ...(held && { held }) } : v)));
</script>

<template>
  <div class="mt-3 grid gap-1.5">
    <h3 class="text-faint">Passes By</h3>
    <div v-for="(v, k) in vias" :key="`${k}:${v.point}`" class="grid gap-1">
      <PointField :value="v.point" :label="`Passes by ${k + 1}`" :but="id" @change="put(k, $event)" />
      <label class="flex items-center gap-2 pl-1" title="Carried there, as by a clip or a hook. Off, it goes that way and falls where it falls">
        <input type="checkbox" class="size-3.5 accent-sodium" :checked="!!v.held" @change="hold(k, ($event.target as HTMLInputElement).checked)" />
        Held there
      </label>
    </div>
    <PointField :key="`add:${vias.length}`" value="" label="Add a point it passes by" empty="Add a point…" :but="id" @change="$event && change([...vias, { point: $event }])" />

    <div class="mt-2 grid gap-1" role="status">
      <p v-for="w in state.wrong" :key="w" class="text-danger">{{ upper(w) }}</p>
      <p v-for="s in state.says" :key="s" class="text-muted">{{ upper(s) }}</p>
    </div>
    <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40" :disabled="state.busy" title="Lays it again from the shortest way, whatever it looks like now. It does so by itself when an end, a setting or something it lies on changes" @click="layAgain([id])">
      {{ state.busy ? "Settling…" : "Settle Again" }}
    </button>
  </div>
</template>
