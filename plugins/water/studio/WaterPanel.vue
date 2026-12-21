<script setup lang="ts">
// The Water Surface's Modify panel, in rollouts: the surface (a render's camera, how fine its meshes are, the steps' fine grid) and
// what the cook says; the steps; the idle water; the breath of air; the draught of an opening door; the mesh.
// Each change is one undo step on the object.
import type { Id, Params, Value } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";

import ParameterField from "../../../apps/studio/src/components/ParameterField.vue";
import Rollout from "../../../apps/studio/src/components/Rollout.vue";
import { cancelPicking, pickingTarget, pickPrompt } from "../../../apps/studio/src/lib/picking.ts";
import { stackVersion, updateBase } from "../../../apps/studio/src/lib/stacks.ts";
import { model, viewports, viewportVersion } from "../../../apps/studio/src/lib/studio.ts";
import { cookStates } from "./cook.ts";
import { ROLLOUTS, SETTINGS, SPEC } from "./surface.ts";

const props = defineProps<{ nodeId: Id }>();

const params = computed<Params>(() => {
  void stackVersion.value;
  const node = model.doc.nodes[props.nodeId];
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return base?.kind === "helper" ? base.params : {};
});
const spec = (n: string) => SPEC.parameters.find((p) => p.name === n)!;
const scale = computed(() => (void viewportVersion.value, viewports.value?.gridSpacing ?? 1));
const set = (n: string, value: unknown) => updateBase(props.nodeId, n, value as Value);
const state = computed(() => cookStates.get(props.nodeId));
const byRollout = (r: string) => SETTINGS.filter((s) => s.rollout === r && s.kind !== "text");
const PICKED = new Set(["camera", "draught_door"]);
const textRows = (r: string) => SETTINGS.filter((s) => s.rollout === r && s.kind === "text" && !PICKED.has(s.name));

// A render's camera and the draught's door, picked in the views as Max's pick buttons do.
const picking = ref<string | null>(null);
watch(pickingTarget, (t) => {
  if (!t) picking.value = null;
});
const PROMPTS: Record<string, string> = {
  camera: "Camera: click the camera the water's meshes are made for (right click or Esc to stop)",
  draught_door: "Door: click the door whose opening pushes the air (right click or Esc to stop)",
};
function pick(name: string) {
  if (picking.value) return cancelPicking();
  picking.value = name;
  pickPrompt.value = PROMPTS[name]!;
  pickingTarget.value = (id) => {
    if (!id || id === props.nodeId) return;
    cancelPicking();
    set(name, { node: id });
  };
}
const pickedName = (name: string) => {
  const v = params.value[name] as { node?: string } | undefined;
  return v && typeof v === "object" && v.node ? (model.doc.nodes[v.node]?.name ?? "(deleted)") : null;
};
/** A rows setting as typed: JSON, or empty for the film's. */
function setRows(name: string, text: string) {
  const t = text.trim();
  if (!t) return set(name, "");
  try {
    set(name, JSON.parse(t) as Value);
  } catch {
    // Left as it was: not JSON.
  }
}
const ms = (v: number | undefined) => (v === undefined ? "" : `${Math.round(v)} ms`);
</script>

<template>
  <div class="-mx-3">
    <Rollout title="Water Surface">
      <div class="grid gap-1.5">
        <p class="text-faint">Experimental. Still water: plain waves each at its own speed, a ring from every footstep in the scene, exact at any frame, cooked on the GPU for the frame shown.</p>
        <div class="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">Camera</span>
          <div class="flex min-w-0 gap-1">
            <button
              type="button"
              class="h-6 min-w-0 flex-1 truncate rounded-[3px] border border-rule px-2 text-left"
              :class="picking === 'camera' ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'"
              :aria-pressed="picking === 'camera'"
              @click="pick('camera')"
            >
              {{ picking === "camera" ? "Click it in the views…" : (pickedName("camera") ?? "Render Setup's") }}
            </button>
            <button v-if="pickedName('camera')" type="button" class="h-6 rounded-[3px] px-1.5 hover:bg-hover" title="Back to Render Setup's camera" @click="set('camera', '')">×</button>
          </div>
        </div>
        <p v-if="state" class="text-muted">
          Frame {{ Math.round(state.frame * 100) / 100 }}: {{ state.steps }} footstep{{ state.steps === 1 ? "" : "s" }}<template v-if="state.views">; the views' mesh for {{ state.views.camera }}, {{ state.views.vertices.toLocaleString() }} vertices, cooked in {{ ms(state.views.times?.total) }}</template><template v-if="state.render">; the last render's for {{ state.render.camera }} at frame {{ Math.round(state.render.frame * 100) / 100 }}, {{ state.render.vertices.toLocaleString() }} vertices in {{ ms(state.render.times?.total) }}</template>.
        </p>
        <p v-if="state?.problem" class="text-danger">{{ state.problem }}</p>
        <ParameterField v-for="s in byRollout('Water Surface')" :key="s.name" :spec="spec(s.name)" :value="params[s.name] ?? s.default" :scale="scale" @change="set(s.name, $event)" />
      </div>
    </Rollout>
    <Rollout v-for="r in ROLLOUTS.slice(1)" :key="r" :title="r === 'Mesh' ? 'Water Mesh' : r" :closed="true">
      <div class="grid gap-1.5">
        <div v-if="r === 'Draught'" class="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">Door</span>
          <div class="flex min-w-0 gap-1">
            <button
              type="button"
              class="h-6 min-w-0 flex-1 truncate rounded-[3px] border border-rule px-2 text-left"
              :class="picking === 'draught_door' ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'"
              :aria-pressed="picking === 'draught_door'"
              @click="pick('draught_door')"
            >
              {{ picking === "draught_door" ? "Click it in the views…" : (pickedName("draught_door") ?? "None") }}
            </button>
            <button v-if="pickedName('draught_door')" type="button" class="h-6 rounded-[3px] px-1.5 hover:bg-hover" title="No door" @click="set('draught_door', '')">×</button>
          </div>
        </div>
        <ParameterField v-for="s in byRollout(r)" :key="s.name" :spec="spec(s.name)" :value="params[s.name] ?? s.default" :scale="scale" @change="set(s.name, $event)" />
        <label v-for="s in textRows(r)" :key="s.name" class="grid gap-0.5" :title="s.hint">
          <span class="text-muted">{{ s.label }}</span>
          <input
            type="text"
            class="h-6 rounded-[3px] border border-rule bg-sunken px-1.5 font-mono text-[11px]"
            :aria-label="s.label"
            :placeholder="'the film\'s'"
            :value="Array.isArray(params[s.name]) ? JSON.stringify(params[s.name]) : ''"
            @change="setRows(s.name, ($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
    </Rollout>
  </div>
</template>
