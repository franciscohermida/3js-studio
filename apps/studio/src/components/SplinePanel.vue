<script setup lang="ts">
// Editable Spline's and Edit Spline's rollouts in the Modify panel: Selection (the three levels and what is picked),
// Geometry for the level in use, and Interpolation for an Editable Spline, which holds its own steps.
import type { Id } from "@3js-studio/scene";
import { computed } from "vue";
import { splineAmounts } from "../lib/levelState.ts";

import { attaching, refining, runSplineOp, spinnerEnd, spinnerSet, spinnerStart, splineDragMode, splineNote, toggleAttach, toggleRefine, toggleSplineDrag } from "../lib/splines.ts";
import { docVersion, model, viewportVersion, viewports } from "../lib/studio.ts";
import { dragNote } from "../lib/levels/spline.ts";
import { pickedPoints, setSubObject, subObject } from "../lib/subobjects.ts";
import Rollout from "./Rollout.vue";
import LengthSpinner from "./LengthSpinner.vue";
import Spinner from "./Spinner.vue";

const props = defineProps<{ node: Id; modifier: Id | "base"; error?: string | null }>();

const LEVELS = [
  { id: "knot", label: "Vertex", many: "Vertices" },
  { id: "segment", label: "Segment", many: "Segments" },
  { id: "spline", label: "Spline", many: "Splines" },
] as const;
const KINDS = [
  { id: "corner", label: "Corner" },
  { id: "smooth", label: "Smooth" },
  { id: "bezier", label: "Bezier" },
  { id: "bezierCorner", label: "Bezier Corner" },
] as const;

const level = computed(() => {
  const s = subObject.value;
  return s?.modifier === props.modifier && LEVELS.some((l) => l.id === s.level) ? s.level : null;
});
const summary = computed(() => {
  const l = LEVELS.find((x) => x.id === level.value);
  if (!l) return "Pick a level, then click parts in the views.";
  const n = pickedPoints.value.size;
  return `${n} ${n === 1 ? l.label : l.many} Selected`;
});
const none = computed(() => !pickedPoints.value.size);
const amounts = splineAmounts;
const scale = computed(() => (void viewportVersion.value, viewports.value?.gridSpacing ?? 1));

const base = computed(() => {
  void docVersion.value;
  const object = model.doc.nodes[props.node]?.object;
  const b = props.modifier === "base" && object ? model.doc.objects[object]?.base : undefined;
  return b?.kind === "spline" ? { object: object!, shape: b.shape } : null;
});
function setInterpolation(name: "steps" | "optimize", value: number | boolean) {
  if (base.value) model.set(`object:${base.value.object}/base/shape/${name}`, value, { label: "Interpolation", merge: `interpolation:${base.value.object}` });
}

const button = "h-7 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:cursor-default disabled:opacity-40 disabled:hover:bg-raised";
const pressed = "h-7 rounded-[3px] border border-sodium bg-sodium/90 px-2 font-semibold text-sunken";
</script>

<template>
  <div>
    <p v-if="error || splineNote" class="mx-3 mb-2 text-danger">{{ error || splineNote }}</p>
    <p v-else-if="dragNote" class="mx-3 mb-2 text-muted">{{ dragNote[0]!.toUpperCase() + dragNote.slice(1) }}.</p>
    <Rollout title="Selection">
      <div class="grid grid-cols-3 gap-1" role="group" aria-label="Sub-object level">
        <button
          v-for="l in LEVELS"
          :key="l.id"
          type="button"
          :class="level === l.id ? pressed : button"
          :aria-pressed="level === l.id"
          @click="setSubObject(node, modifier, l.id)"
        >
          {{ l.label }}
        </button>
      </div>
      <p class="mt-2 text-muted">{{ summary }}</p>
    </Rollout>

    <Rollout title="Geometry">
      <div class="grid gap-1.5">
        <button type="button" :class="attaching ? pressed : button" :aria-pressed="attaching" title="Click shapes to join them to this one" @click="toggleAttach">Attach</button>

        <template v-if="level === 'knot'">
          <div class="grid grid-cols-2 gap-1" role="group" aria-label="Vertex type">
            <button v-for="k in KINDS" :key="k.id" type="button" :class="button" :disabled="none" @click="runSplineOp('setType', `Set ${k.label}`, { kind: k.id }, true)">{{ k.label }}</button>
          </div>
          <button type="button" :class="refining ? pressed : button" :aria-pressed="refining" title="Click segments to add vertices" @click="toggleRefine">Refine</button>
          <div class="grid grid-cols-[1fr_5rem] gap-1">
            <button type="button" :class="button" :disabled="none" title="Join picked vertices closer than this" @click="runSplineOp('weld', 'Weld', { threshold: amounts.weld })">Weld</button>
            <LengthSpinner v-model="amounts.weld" label="Weld threshold" :step="0.1 * scale" :min="0" />
            <button type="button" :class="splineDragMode === 'fillet' ? pressed : button" :aria-pressed="splineDragMode === 'fillet'" title="Then drag up on a vertex to round it (a picked one rounds every picked vertex); right click or Esc to stop" @click="toggleSplineDrag('fillet')">Fillet</button>
            <LengthSpinner :model-value="amounts.fillet" label="Fillet amount" :step="0.01 * scale" :min="0" @start="spinnerStart('fillet')" @update:model-value="spinnerSet('fillet', $event)" @end="spinnerEnd('fillet')" />
            <button type="button" :class="splineDragMode === 'chamfer' ? pressed : button" :aria-pressed="splineDragMode === 'chamfer'" title="Then drag up on a vertex to cut its corner (a picked one cuts every picked vertex); right click or Esc to stop" @click="toggleSplineDrag('chamfer')">Chamfer</button>
            <LengthSpinner :model-value="amounts.chamfer" label="Chamfer amount" :step="0.01 * scale" :min="0" @start="spinnerStart('chamfer')" @update:model-value="spinnerSet('chamfer', $event)" @end="spinnerEnd('chamfer')" />
          </div>
          <div class="grid grid-cols-2 gap-1">
            <button type="button" :class="button" :disabled="pickedPoints.size < 2" title="Make the picked vertices one at their middle, wherever they can join: neighbours, a spline's two ends (closing it), the ends of two open splines (joining them)" @click="runSplineOp('collapse', 'Collapse')">Collapse</button>
            <button type="button" :class="button" :disabled="none" title="Move picked vertices to their middle" @click="runSplineOp('fuse', 'Fuse')">Fuse</button>
            <button type="button" :class="button" :disabled="none" title="Split the spline at this vertex" @click="runSplineOp('break', 'Break')">Break</button>
            <button type="button" :class="button" :disabled="none" title="Make this the spline's first vertex" @click="runSplineOp('makeFirst', 'Make First')">First</button>
          </div>
        </template>

        <template v-else-if="level === 'segment'">
          <button type="button" :class="refining ? pressed : button" :aria-pressed="refining" title="Click segments to add vertices" @click="toggleRefine">Refine</button>
          <div class="grid grid-cols-[1fr_5rem] gap-1">
            <button type="button" :class="button" :disabled="none" title="Add this many vertices along the segment" @click="runSplineOp('divide', 'Divide', { count: amounts.divide })">Divide</button>
            <Spinner v-model="amounts.divide" label="Divide count" integer :step="1" :min="1" />
          </div>
        </template>

        <template v-else-if="level === 'spline'">
          <div class="grid grid-cols-[1fr_5rem] gap-1">
            <button type="button" :class="splineDragMode === 'outline' ? pressed : button" :aria-pressed="splineDragMode === 'outline'" title="Then drag on a spline for a copy offset along it, joined to it when open (up offsets it inside, down outside); right click or Esc to stop" @click="toggleSplineDrag('outline')">Outline</button>
            <LengthSpinner :model-value="amounts.outline" label="Outline amount" :step="0.01 * scale" @start="spinnerStart('outline')" @update:model-value="spinnerSet('outline', $event)" @end="spinnerEnd('outline')" />
          </div>
          <div class="grid grid-cols-3 gap-1" role="group" aria-label="Boolean of the first two picked splines">
            <button type="button" :class="button" :disabled="pickedPoints.size < 2" title="The first two picked splines joined" @click="runSplineOp('boolean', 'Boolean', { operation: 'union' })">Union</button>
            <button type="button" :class="button" :disabled="pickedPoints.size < 2" title="The second picked spline cut from the first" @click="runSplineOp('boolean', 'Boolean', { operation: 'subtract' })">Subtract</button>
            <button type="button" :class="button" :disabled="pickedPoints.size < 2" title="What the first two picked splines share" @click="runSplineOp('boolean', 'Boolean', { operation: 'intersect' })">Intersect</button>
          </div>
          <div class="grid grid-cols-3 gap-1">
            <button type="button" :class="button" :disabled="none" @click="runSplineOp('reverse', 'Reverse', {}, true)">Reverse</button>
            <button type="button" :class="button" :disabled="none" @click="runSplineOp('close', 'Close', {}, true)">Close</button>
            <button type="button" :class="button" :disabled="none" @click="runSplineOp('open', 'Open', {}, true)">Open</button>
          </div>
          <button type="button" :class="button" :disabled="none" title="Make the picked splines an object of their own" @click="runSplineOp('detach', 'Detach')">Detach</button>
        </template>

        <button v-if="level" type="button" :class="button" :disabled="none" @click="runSplineOp('delete', 'Delete')">Delete</button>
        <p v-if="level" class="text-muted">
          {{ level === "spline" ? "Shift+drag with Move copies what is picked." : level === "segment" ? "Shift+drag with Move extrudes what is picked; Ctrl+Shift+drag copies it alone." : "Shift+drag with Move extrudes what is picked into new segments." }}
          <template v-if="level === 'segment'">On a closed spline it joins what it sweeps, or cuts it where it goes into the filled area, holes and other closed splines of this shape included.</template>
        </p>
      </div>
    </Rollout>

    <Rollout v-if="base" title="Interpolation" closed>
      <div class="grid gap-1.5">
        <label class="flex items-center justify-between gap-2"><span class="text-muted">Steps</span><Spinner class="w-20" :model-value="base.shape.steps ?? 6" label="Steps" integer :step="1" :min="0" :max="100" @update:model-value="setInterpolation('steps', $event)" /></label>
        <label class="flex items-center gap-2"><input type="checkbox" class="size-3.5 accent-sodium" :checked="base.shape.optimize ?? true" @change="setInterpolation('optimize', ($event.target as HTMLInputElement).checked)" />Optimize</label>
      </div>
    </Rollout>
  </div>
</template>
