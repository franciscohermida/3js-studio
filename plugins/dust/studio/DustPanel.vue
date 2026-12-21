<script setup lang="ts">
// The Dust object's Modify panel, in rollouts: what it fills (its box or the camera's view) and what its motes came to; the motes
// themselves; the air that moves them. Each change is one undo step.
import type { Id, Params, Value } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";

import ParameterField from "../../../apps/studio/src/components/ParameterField.vue";
import Rollout from "../../../apps/studio/src/components/Rollout.vue";
import { cancelPicking, pickingTarget, pickPrompt } from "../../../apps/studio/src/lib/picking.ts";
import { stackVersion, updateBase } from "../../../apps/studio/src/lib/stacks.ts";
import { model, viewports, viewportVersion } from "../../../apps/studio/src/lib/studio.ts";
import { cookStates } from "./cook.ts";
import { ROLLOUTS, SETTINGS, SPEC } from "./object.ts";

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
const fill = computed(() => (params.value.fill === "view" ? "view" : "box"));
/** The rollout's settings, the box's or the view's as Fill says. */
const byRollout = (r: string) =>
  SETTINGS.filter((s) => s.rollout === r && s.name !== "camera" && !(fill.value === "view" && s.name.startsWith("box_")) && !(fill.value === "box" && ["view_from", "view_to", "margin"].includes(s.name)));

const picking = ref(false);
watch(pickingTarget, (t) => {
  if (!t) picking.value = false;
});
function pickCamera() {
  if (picking.value) return cancelPicking();
  picking.value = true;
  pickPrompt.value = "Camera: click the camera whose view the dust fills (right click or Esc to stop)";
  pickingTarget.value = (id) => {
    if (!id || id === props.nodeId) return;
    cancelPicking();
    set("camera", { node: id });
  };
}
const cameraName = computed(() => {
  const v = params.value.camera as { node?: string } | undefined;
  return v && typeof v === "object" && v.node ? (model.doc.nodes[v.node]?.name ?? "(deleted)") : null;
});
</script>

<template>
  <div class="-mx-3">
    <Rollout title="Dust">
      <div class="grid gap-1.5">
        <p class="text-faint">Experimental. Motes in the air as real geometry, lit by the scene's lamps and blurred by the camera's lens, exact at any frame.</p>
        <div class="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">Camera</span>
          <div class="flex min-w-0 gap-1">
            <button
              type="button"
              class="h-6 min-w-0 flex-1 truncate rounded-[3px] border border-rule px-2 text-left"
              :class="picking ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'"
              :aria-pressed="picking"
              @click="pickCamera"
            >
              {{ picking ? "Click it in the views…" : (cameraName ?? "Render Setup's") }}
            </button>
            <button v-if="cameraName" type="button" class="h-6 rounded-[3px] px-1.5 hover:bg-hover" title="Back to Render Setup's camera" @click="set('camera', '')">×</button>
          </div>
        </div>
        <p v-if="state && state.motes !== undefined" class="text-muted">
          Frame {{ Math.round(state.frame * 100) / 100 }}: {{ state.motes.toLocaleString() }} motes ({{ state.flakes }} flakes, {{ state.fibres }} fibres), {{ state.triangles?.toLocaleString() }} triangles, made in
          {{ Math.round((state.ms?.motes ?? 0) + (state.ms?.walk ?? 0) + (state.ms?.mesh ?? 0)) }} ms.
        </p>
        <p v-if="state?.problem" class="text-danger">{{ state.problem }}</p>
        <ParameterField v-for="s in byRollout('Dust')" :key="s.name" :spec="spec(s.name)" :value="params[s.name] ?? s.default" :scale="scale" @change="set(s.name, $event)" />
      </div>
    </Rollout>
    <Rollout v-for="r in ROLLOUTS.slice(1)" :key="r" :title="r" :closed="true">
      <div class="grid gap-1.5">
        <ParameterField v-for="s in byRollout(r)" :key="s.name" :spec="spec(s.name)" :value="params[s.name] ?? s.default" :scale="scale" @change="set(s.name, $event)" />
      </div>
    </Rollout>
  </div>
</template>
