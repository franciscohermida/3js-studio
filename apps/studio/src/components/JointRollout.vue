<script setup lang="ts">
// Hierarchy > IK > Sliding Joints and Rotational Joints, as Max has them: Active, Limited, From and To, whose labels move the
// part to that limit while they are pressed. Where Max sets each of three axes, a joint here has one, picked, and a part has
// one joint: turning one kind on turns the other off. Then what Max has elsewhere or not at all: where the part stands, and
// publishing the joint as a control of the scene.
import { jointInput, type NodeJoint, type Vec3 } from "@3js-studio/scene";
import { computed, onUnmounted } from "vue";

import { publishJointOf } from "../lib/controls.ts";
import { isInside } from "../lib/inside.ts";
import { activateJoint, axisOf, jointOf, limitJoint, setJointAxis, setLimit, standAt, standOf } from "../lib/joints.ts";
import { docVersion, model, selectedItems, viewports, viewportVersion } from "../lib/studio.ts";
import LengthSpinner from "./LengthSpinner.vue";
import Rollout from "./Rollout.vue";
import Spinner from "./Spinner.vue";

const props = defineProps<{ kind: NodeJoint["kind"] }>();
const slides = props.kind === "slide";
/** Degrees, or lengths in the Display Unit. */
const Value = slides ? LengthSpinner : Spinner;
/** A length by the views' grid, as the tools' spinners go: a drawer in metres and one in inches both take a drag of a few pixels. */
const unit = computed(() => (slides ? { step: (void viewportVersion.value, (viewports.value?.gridSpacing ?? 1) / 20) } : { step: 0.5, suffix: "°" }));
const most = slides ? Infinity : 360;

const AXES: { label: string; axis: Vec3 }[] = [
  { label: "X", axis: [1, 0, 0] },
  { label: "Y", axis: [0, 1, 0] },
  { label: "Z", axis: [0, 0, 1] },
];
/** The one object selected, of this scene: a joint is set where its part is. */
const id = computed(() => (selectedItems.value.length === 1 && !isInside(selectedItems.value[0]!.id) ? selectedItems.value[0]!.id : undefined));
const state = computed(() => {
  void docVersion.value;
  const joint = jointOf(id.value);
  if (joint?.kind !== props.kind) return null;
  const own = axisOf(id.value!);
  const along = AXES.find((a) => a.axis.every((v, k) => Math.abs(Math.abs(v) - Math.abs(own[k]!)) < 1e-6))?.label;
  return { along, from: joint.from, to: joint.to, stands: standOf(id.value!), input: jointInput(model.doc, id.value!)?.key };
});
const still = computed(() => state.value?.from !== undefined && state.value.from === state.value.to);
const endless = computed(() => slides && state.value?.from === undefined);

let trying = false;
/** From and To pressed: the part at that limit until they are let go. */
function tryLimit(value: number) {
  if (model.inProgress) return;
  model.begin("Try Limit");
  trying = true;
  standAt(id.value!, value);
  window.addEventListener("pointerup", letGo, { once: true });
  window.addEventListener("blur", letGo, { once: true });
}
function letGo() {
  window.removeEventListener("pointerup", letGo);
  window.removeEventListener("blur", letGo);
  if (trying) model.cancel();
  trying = false;
}
onUnmounted(letGo);
const BUTTON = "h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";
</script>

<template>
  <Rollout :title="slides ? 'Sliding Joint' : 'Rotational Joint'">
    <div v-if="id" class="grid gap-2">
      <div class="flex items-center gap-4">
        <label class="flex items-center gap-1.5"><input type="checkbox" class="size-3.5 accent-sodium" :checked="!!state" @change="activateJoint(id, kind, ($event.target as HTMLInputElement).checked)" />Active</label>
        <label class="flex items-center gap-1.5" :class="state ? '' : 'opacity-40'"><input type="checkbox" class="size-3.5 accent-sodium" :disabled="!state" :checked="state?.from !== undefined" @change="limitJoint(id, ($event.target as HTMLInputElement).checked)" />Limited</label>
      </div>
      <template v-if="state">
        <div class="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
          <span class="text-muted">Axis</span>
          <div class="flex h-6 overflow-hidden rounded-[3px] border border-rule" role="radiogroup" aria-label="Joint axis">
            <button
              v-for="a in AXES"
              :key="a.label"
              type="button"
              role="radio"
              class="flex-1"
              :class="state.along === a.label ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'"
              :aria-checked="state.along === a.label"
              :title="slides ? `Slides along its own ${a.label}` : `Turns about its own ${a.label}, at its pivot`"
              @click="state.along === a.label || setJointAxis(id, a.axis)"
            >
              {{ a.label }}
            </button>
          </div>
          <template v-if="state.from !== undefined && state.to !== undefined">
            <button type="button" class="text-left text-muted hover:text-ink" title="Press to see it at this limit" @pointerdown="tryLimit(state.from)">From</button>
            <Value :model-value="state.from" v-bind="unit" :min="-most" :max="most" label="From" @update:model-value="setLimit(id, 'from', $event)" />
            <button type="button" class="text-left text-muted hover:text-ink" title="Press to see it at this limit" @pointerdown="tryLimit(state.to)">To</button>
            <Value :model-value="state.to" v-bind="unit" :min="-most" :max="most" label="To" @update:model-value="setLimit(id, 'to', $event)" />
          </template>
          <span class="text-muted">{{ slides ? "Distance" : "Angle" }}</span>
          <Value :model-value="state.stands" v-bind="unit" :min="state.from ?? (slides ? -Infinity : -180)" :max="state.to ?? (slides ? Infinity : 180)" :label="slides ? 'Distance' : 'Angle'" :disabled="still" @update:model-value="standAt(id, $event)" />
        </div>
        <p v-if="state.input" class="text-muted">Published as <span class="text-ink">{{ state.input }}</span> (Utilities &gt; Published Controls).</p>
        <template v-else>
          <p v-if="endless" class="text-muted">Limit it to publish it: a control needs its two ends.</p>
          <button type="button" :class="BUTTON" :disabled="still || endless" :title="`A control of this scene, ${slides ? 'a length' : 'in degrees'} between the limits, that a game sets and a placed scene shows`" @click="publishJointOf(id)">Publish as Input</button>
        </template>
      </template>
    </div>
    <p v-else class="text-muted">Select one object to set its joint.</p>
  </Rollout>
</template>
