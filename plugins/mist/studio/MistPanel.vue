<script setup lang="ts">
// The Mist Simulator's Modify panel, in rollouts as tyFlow's Zenith operators lay their settings out: the box (its size and cells);
// what it takes from the scene (its solids, its emitters, the footsteps the walker follows) and its frames; the air; its open sides;
// the droplets; the walker; how it renders. Each change is one undo step on the object.
import type { Id, Params, Value } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";

import ParameterField from "../../../apps/studio/src/components/ParameterField.vue";
import Rollout from "../../../apps/studio/src/components/Rollout.vue";
import { cancelPicking, pickingTarget, pickPrompt } from "../../../apps/studio/src/lib/picking.ts";
import { stackVersion, updateBase } from "../../../apps/studio/src/lib/stacks.ts";
import { actions, model, viewports, viewportVersion } from "../../../apps/studio/src/lib/studio.ts";
import { emittersOf, framesOf, framesPath, gridOf, PANEL, PARAMETERS, pickedList } from "./simulator.ts";

const props = defineProps<{ nodeId: Id }>();

const params = computed<Params>(() => {
  void stackVersion.value;
  const node = model.doc.nodes[props.nodeId];
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return base?.kind === "helper" ? base.params : {};
});
const name = computed(() => (void stackVersion.value, model.doc.nodes[props.nodeId]?.name ?? ""));
const spec = (n: string) => PARAMETERS.find((p) => p.name === n)!;
const scale = computed(() => (void viewportVersion.value, viewports.value?.gridSpacing ?? 1));
const set = (n: string, value: unknown) => updateBase(props.nodeId, n, value as Value);

const grid = computed(() => {
  try {
    return gridOf(params.value);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
});
const frames = computed(() => framesOf(params.value));
const memory = computed(() => {
  const g = grid.value;
  if ("error" in g) return null;
  const cells = g.nx * g.ny * g.nz;
  const droplets = (typeof params.value.droplets === "number" ? params.value.droplets : 40) * 1e6;
  return (cells * (4 * 9 + 16 + 64 + 32) + droplets * 24) / 1e9;
});
const solids = computed(() => (void stackVersion.value, pickedList(params.value.solids)));
const emitters = computed(() => (void stackVersion.value, pickedList(params.value.emitters)));
const used = computed(() => (void stackVersion.value, emittersOf(model.doc, params.value)));
const nameOf = (id: Id) => model.doc.nodes[id]?.name ?? "(deleted)";

// Picking solids or emitters in the views, as Max's Add buttons do: each click adds one, until right click or Esc.
const picking = ref<"solids" | "emitters" | null>(null);
watch(pickingTarget, (t) => {
  if (!t) picking.value = null;
});
function pick(which: "solids" | "emitters") {
  if (picking.value === which) return cancelPicking();
  picking.value = which;
  pickPrompt.value = which === "solids" ? "Solids: click the objects the air goes round (right click or Esc to stop)" : "Emitters: click Mist Emitters (right click or Esc to stop)";
  pickingTarget.value = (id) => {
    if (!id || id === props.nodeId) return;
    const list = pickedList(params.value[which]);
    if (list.includes(id)) return;
    set(which, [...list, id].map((node) => ({ node })));
  };
}
function remove(which: "solids" | "emitters", id: Id) {
  set(
    which,
    pickedList(params.value[which])
      .filter((x) => x !== id)
      .map((node) => ({ node })),
  );
}
</script>

<template>
  <div class="-mx-3">
    <Rollout title="Simulator">
      <div class="grid gap-1.5">
        <p class="text-faint">Experimental. Steam and smoke from the scene's objects, simulated on this page's GPU, frames written as OpenVDB into the project and rendered here.</p>
        <ParameterField v-for="n in ['length', 'width', 'height', 'cell', 'voxel']" :key="n" :spec="spec(n)" :value="params[n] ?? spec(n).default" :scale="scale" @change="set(n, $event)" />
        <p v-if="'error' in grid" class="text-danger">{{ grid.error }}</p>
        <p v-else class="text-muted">
          {{ grid.nx }} × {{ grid.ny }} × {{ grid.nz }} cells: the box {{ grid.length.toFixed(2) }} × {{ grid.width.toFixed(2) }} m, the steam up to {{ grid.height.toFixed(2) }} m. About
          {{ memory?.toFixed(1) }} GB of the GPU while it runs.
        </p>
      </div>
    </Rollout>

    <Rollout title="Scene">
      <div class="grid gap-1.5">
        <div v-for="which in ['solids', 'emitters'] as const" :key="which" class="grid gap-1">
          <div class="flex items-center gap-2">
            <span class="text-muted">{{ which === "solids" ? "Solids" : "Emitters" }}</span>
            <button
              type="button"
              class="ml-auto h-6 rounded-[3px] border border-rule px-2"
              :class="picking === which ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-raised hover:bg-hover'"
              :aria-pressed="picking === which"
              @click="pick(which)"
            >
              {{ picking === which ? "Click them in the views…" : "Add" }}
            </button>
          </div>
          <div v-for="id in which === 'solids' ? solids : emitters" :key="id" class="flex items-center gap-1 pl-2">
            <span class="min-w-0 flex-1 truncate">{{ nameOf(id) }}</span>
            <button type="button" class="h-5 rounded-[3px] px-1.5 hover:bg-hover" :title="`Take ${nameOf(id)} out`" @click="remove(which, id)">×</button>
          </div>
          <p v-if="which === 'solids' && !solids.length" class="pl-2 text-faint">None: the air goes round nothing. Any object works: a Box as the box it is, others by their mesh; animated ones push the air.</p>
          <p v-if="which === 'emitters' && !emitters.length" class="pl-2 text-faint">
            None picked: every Mist Emitter in the scene ({{ used.length }}).{{ used.length ? "" : " Create > Geometry > Mist > Mist Emitter makes one." }}
          </p>
        </div>
        <ParameterField v-for="n in ['startFrame', 'endFrame', 'warmUp', 'fill']" :key="n" :spec="spec(n)" :value="params[n] ?? spec(n).default" :scale="scale" @change="set(n, $event)" />
        <p class="text-muted">
          Frames {{ frames.from }} to {{ frames.to }}; the air from frame {{ frames.airFrom }}, the droplets from {{ frames.dropFrom }}. Written to
          <span class="text-ink">{{ framesPath(name) }}</span> in the tab's project.
        </p>
        <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover" @click="actions.run('mist.window')">Mist Window…</button>
      </div>
    </Rollout>

    <Rollout v-for="r in PANEL" :key="r.title" :title="`Mist ${r.title}`" :closed="r.closed">
      <div class="grid gap-1.5">
        <ParameterField v-for="n in r.names" :key="n" :spec="spec(n)" :value="params[n] ?? spec(n).default" :scale="scale" @change="set(n, $event)" />
      </div>
    </Rollout>
  </div>
</template>
