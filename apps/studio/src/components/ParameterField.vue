<script setup lang="ts">
// One setting, drawn from its spec (a modifier's from three-modifiers' modifierParameters, a
// primitive's or light's from the scene package): a spinner, a checkbox, a colour, a row of choices,
// a spline picked in the views (Path Deform's path, Array's spline: Max's Pick Path), or, for what
// Max stores but shows no control for, a note.
import type { Id, PrimitiveParameter } from "@3js-studio/scene";
import type { ParameterSpec } from "@open-formats/three-modifiers";
import { X } from "@lucide/vue";
import { computed, ref, watch } from "vue";

import { addAsset, assetOf } from "../lib/materials/assets.ts";
import { pickedNode } from "@3js-studio/cook";
import { cancelPicking, pickingTarget, pickPrompt } from "../lib/picking.ts";
import { editor } from "../lib/studio.ts";
import { displayUnit, toDisplay } from "../lib/units.ts";
import FileField from "./FileField.vue";
import MapSlot from "./MapSlot.vue";
import PointField from "./PointField.vue";
import Spinner from "./Spinner.vue";

const props = defineProps<{
  /** A modifier's setting, or a primitive's or light's (which adds colours). */
  spec: ParameterSpec | PrimitiveParameter;
  value: unknown;
  /** The scene's grid spacing, so dragging a length moves at a pace that suits the scene. */
  scale: number;
  /** The control alone, its label left to a row that holds it beside others (Count X, Y and Z). */
  bare?: boolean;
  /** The label shown, where it reads otherwise than the spec's. */
  label?: string;
  /** Greyed and out of reach: another setting switches it off (Max greys it the same way); its value is kept. */
  disabled?: boolean;
  /** The node it is a setting of. */
  node?: Id;
}>();
const emit = defineEmits<{ change: [value: unknown] }>();

// A spline setting: the node picked, kept by id so the result follows the spline as it is edited or moved.
const picked = computed(() => pickedNode(props.value));
const pickedName = computed(() => (picked.value ? (editor.model.doc.nodes[picked.value]?.name ?? "A deleted spline") : null));
const picking = ref(false);
/** Whether a node draws a spline or shape: what its stack ends in is lines. */
function splineNode(id: Id): boolean {
  const object = editor.model.doc.nodes[id]?.object;
  return !!object && editor.sceneView.endsInShape(object);
}
watch(pickingTarget, (target) => {
  if (!target) picking.value = false;
});
function pickSpline() {
  if (picking.value) return cancelPicking();
  picking.value = true;
  pickPrompt.value = `${props.spec.label}: click a spline or shape (right click or Esc to stop)`;
  const pick = (id: Id | undefined) => {
    if (id && splineNode(id)) {
      cancelPicking();
      emit("change", { node: id });
    } else pickingTarget.value = pick;
  };
  pickingTarget.value = pick;
}

/** A length is shown and typed in the Display Unit (lib/units.ts); the document keeps the scene's. */
const factor = computed(() => (props.spec.unit === "length" ? toDisplay.value : 1));
const step = computed(() => (props.spec.kind === "integer" ? 0.1 : props.spec.unit === "degrees" ? 0.5 : props.spec.unit === "length" ? props.scale * 0.02 * factor.value : 0.01));
const suffix = computed(() => (props.spec.unit === "degrees" ? "°" : props.spec.unit === "length" ? ` ${displayUnit.value}` : ""));
const scaled = (v: number | undefined) => (v === undefined ? undefined : v * factor.value);
const choiceLabel = (c: string) => (c.length <= 2 ? c.toUpperCase() : c[0]!.toUpperCase() + c.slice(1));
const vector = computed(() => (Array.isArray(props.value) ? (props.value as number[]) : null));
const AXES = ["X", "Y", "Z"];

async function chooseFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (file) emit("change", await addAsset(file.name, file.type || "application/octet-stream", new Uint8Array(await file.arrayBuffer())));
}
</script>

<template>
  <div
    :class="[bare ? 'min-w-0' : (spec.kind as string) === 'file' ? 'grid gap-1' : 'grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2', disabled && 'opacity-40']"
    :title="spec.hint"
    :inert="disabled || undefined"
    :aria-disabled="disabled || undefined"
  >
    <span v-if="!bare" class="truncate text-muted">{{ label ?? spec.label }}</span>

    <div v-if="(spec.kind as string) === 'shape'" class="flex h-6 min-w-0 items-center gap-1">
      <button
        type="button"
        class="h-6 min-w-0 flex-1 truncate rounded-[3px] border border-rule px-2 text-left"
        :class="picking ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'"
        :aria-pressed="picking"
        :title="picking ? 'Click a spline or shape in the views; right click or Esc stops' : `Pick the spline for ${spec.label}`"
        @click="pickSpline"
      >
        {{ picking ? "Click a spline…" : (pickedName ?? `Pick ${spec.label}`) }}
      </button>
      <button v-if="picked" type="button" class="grid size-6 shrink-0 place-items-center rounded-[3px] hover:bg-hover" :aria-label="`Clear ${spec.label}`" :title="`Clear ${spec.label}`" @click="emit('change', null)">
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </div>

    <!-- A point of the scene, or one a placed scene hands out (a Cable's ends). -->
    <PointField v-else-if="(spec.kind as string) === 'point'" :value="String(value ?? '')" :label="spec.label" :but="node" @change="emit('change', $event ?? '')" />

    <Spinner
      v-else-if="spec.kind === 'number' || spec.kind === 'integer'"
      :model-value="Number(value ?? spec.default ?? 0) * factor"
      :label="spec.label"
      :step="step"
      :min="scaled(spec.min)"
      :max="scaled(spec.max)"
      :integer="spec.kind === 'integer'"
      :suffix="suffix"
      @update:model-value="emit('change', $event / factor)"
    />

    <input
      v-else-if="spec.kind === 'color'"
      type="color"
      class="h-6 w-12 cursor-pointer rounded-[3px] border border-rule bg-sunken"
      :value="String(value ?? spec.default ?? '#ffffff')"
      :aria-label="spec.label"
      @input="emit('change', ($event.target as HTMLInputElement).value)"
    />

    <!-- A file on this computer: Browse opens the studio's file dialog on the tab's project. -->
    <FileField
      v-else-if="(spec.kind as string) === 'file'"
      :value="String(value ?? '')"
      :label="spec.label"
      :kind="'files' in spec ? (spec.files ?? null) : null"
      @change="emit('change', $event)"
    />

    <!-- A map slot (a Fog Volume's Density Map), as Max's map buttons: None or the map in it; the browser, Slate, Copy and Paste. -->
    <MapSlot
      v-else-if="(spec.kind as string) === 'map'"
      :value="String(value ?? '')"
      :label="spec.label"
      :use="'feeds' in spec ? spec.feeds : undefined"
      @change="emit('change', $event)"
    />

    <!-- Words, as Max's Text box: each change redraws them; Enter starts a new line. -->
    <textarea
      v-else-if="(spec.kind as string) === 'text'"
      :value="String(value ?? '')"
      rows="2"
      class="min-h-12 w-full min-w-0 resize-y rounded-[3px] border border-rule bg-sunken px-1.5 py-1 outline-none focus:border-sodium/70"
      :aria-label="spec.label"
      @input="emit('change', ($event.target as HTMLTextAreaElement).value)"
    />

    <label v-else-if="(spec.kind as string) === 'asset'" class="flex h-6 min-w-0 cursor-pointer items-center truncate rounded-[3px] border border-rule bg-sunken px-2 hover:bg-hover" :title="spec.hint">
      <span class="truncate">{{ assetOf(String(value ?? ""))?.name ?? "Choose a file…" }}</span>
      <input type="file" class="hidden" :aria-label="spec.label" @change="chooseFile" />
    </label>

    <label v-else-if="spec.kind === 'boolean'" class="flex h-6 items-center gap-2">
      <input type="checkbox" class="size-3.5 accent-sodium" :checked="!!value" @change="emit('change', ($event.target as HTMLInputElement).checked)" />
      <span class="text-faint">{{ value ? "On" : "Off" }}</span>
    </label>

    <!-- More choices than fit side by side (Array's spline distributions): a list, as Max's dropdowns. -->
    <select
      v-else-if="spec.kind === 'choice' && (spec.choices?.length ?? 0) > 3"
      class="h-6 w-full min-w-0 rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover"
      :aria-label="spec.label"
      :value="String(value ?? spec.default)"
      @change="emit('change', ($event.target as HTMLSelectElement).value)"
    >
      <option v-for="c in spec.choices" :key="c" :value="c">{{ choiceLabel(c) }}</option>
    </select>

    <div v-else-if="spec.kind === 'choice'" class="flex h-6 overflow-hidden rounded-[3px] border border-rule" role="radiogroup" :aria-label="spec.label">
      <button
        v-for="c in spec.choices"
        :key="c"
        type="button"
        role="radio"
        :aria-checked="value === c"
        class="min-w-0 flex-1 truncate border-r border-rule px-1 last:border-r-0"
        :class="value === c ? 'bg-sodium/90 font-semibold text-sunken' : 'bg-sunken hover:bg-hover'"
        @click="emit('change', c)"
      >
        {{ choiceLabel(c) }}
      </button>
    </div>

    <template v-else-if="spec.kind === 'vector3'">
      <div v-if="vector" class="grid grid-cols-3 gap-1">
        <Spinner
          v-for="(axis, k) in AXES"
          :key="axis"
          :model-value="(vector[k] ?? 0) * factor"
          :label="`${spec.label} ${axis}`"
          :step="step"
          :suffix="suffix"
          @update:model-value="emit('change', vector.map((n, j) => (j === k ? $event / factor : n)))"
        />
      </div>
      <span v-else class="text-faint">Fitted to the geometry</span>
    </template>

    <span v-else class="text-faint">{{ value == null ? "From the geometry" : "As stored in the file" }}</span>
  </div>
</template>
