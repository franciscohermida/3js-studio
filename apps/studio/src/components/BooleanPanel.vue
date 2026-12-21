<script setup lang="ts">
// The Boolean modifier's rollouts, as Max 2024 on lays them out: Add Operands (an operation's
// button, then clicks on objects), the Operands list ([Base Object] first, each operand with its
// operation, Use Material, order and Extract; a click on its name picks it for the transform tools),
// Display (which operands the views show), and the engine's word when it can't run one, or when one it ran did nothing
// useful (a cut that misses the part), said quietly under that operand.
import type { Id } from "@3js-studio/scene";
import { ArrowDown, ArrowUp, X } from "@lucide/vue";
import { computed, ref } from "vue";

import { addingOperation, addOperands, BOOLEAN_OPERATIONS, type BooleanOperation, extractOperand, hideReference, moveOperand, operandList, operandName, setBooleanSwitch, setOperandEnabled, setOperation, setUseMaterial } from "../lib/booleans.ts";
import { operandDisplay, selectedOperand, selectOperand } from "../lib/booleanOperands.ts";
import { createShapeFromEdges } from "../lib/createShape.ts";
import { docVersion, model } from "../lib/studio.ts";
import Rollout from "./Rollout.vue";

const props = defineProps<{ modifier: Id; error?: string | null; operandNotes?: { id: string; note: string }[] }>();
/** The engine's note on an operand it applied that did nothing useful, sentence-cased. */
const noteFor = (id: Id) => {
  const note = props.operandNotes?.find((n) => n.id === id)?.note;
  return note ? note[0]!.toUpperCase() + note.slice(1) : null;
};
const operands = computed(() => {
  void docVersion.value;
  return operandList(props.modifier);
});
/** The Boolean's own switches as the document has them. */
const params = computed(() => {
  void docVersion.value;
  return (model.doc.modifiers[props.modifier]?.params ?? {}) as { clean?: boolean; selectSeam?: boolean };
});
/** Create Shape from the seam: a spline object along where the operands meet. */
const shapeNote = ref("");
function seamShape() {
  const owner = Object.values(model.doc.objects).find((o) => o.modifiers.includes(props.modifier));
  const node = owner && Object.values(model.doc.nodes).find((n) => n.object === owner.id);
  if (!node) return;
  const made = createShapeFromEdges(node.id, { modifier: props.modifier });
  shapeNote.value = "problem" in made ? made.problem : "";
}
const isPicked = (id: Id) => selectedOperand.value?.modifier === props.modifier && selectedOperand.value.id === id;
const DISPLAYS = [
  { id: "results", label: "Results", hint: "Only the result; no operand is drawn" },
  { id: "operands", label: "Operands", hint: "Every operand, as a wire in its operation's colour" },
  { id: "selected", label: "Selected Operands", hint: "The operand picked in the list" },
] as const;
const colorOf = (op: BooleanOperation) => BOOLEAN_OPERATIONS.find((o) => o.id === op)?.color ?? "currentColor";
</script>

<template>
  <div>
    <Rollout title="Add Operands">
      <div class="grid grid-cols-2 gap-1">
        <button
          v-for="op in BOOLEAN_OPERATIONS"
          :key="op.id"
          type="button"
          class="flex h-6 items-center gap-1.5 rounded-[3px] border px-1.5"
          :class="addingOperation === op.id ? 'border-sodium bg-sodium/90 text-sunken' : 'border-rule bg-raised hover:bg-hover'"
          :aria-pressed="addingOperation === op.id"
          :title="`${op.label}: ${op.hint}. Click it, then click objects in the views`"
          @click="addOperands(modifier, op.id)"
        >
          <span class="size-2.5 shrink-0 rounded-full" :style="{ background: op.color }" aria-hidden="true" />{{ op.label }}
        </button>
      </div>
      <label class="mt-2 flex h-6 items-center gap-2" title="Hide each operand in the views as it is added">
        <input v-model="hideReference" type="checkbox" class="size-3.5 accent-sodium" />Hide Reference
      </label>
    </Rollout>

    <Rollout title="Result">
      <label class="flex h-6 items-center gap-2" title="Join each face's pieces back after the cut and drop points on straight runs: cleaner faces for what comes above. Off by default since three-modifiers 0.6.22 (it broke a pre-cut cutter)">
        <input type="checkbox" class="size-3.5 accent-sodium" :checked="params.clean === true" @change="setBooleanSwitch(modifier, 'clean', ($event.target as HTMLInputElement).checked)" />Clean Result
      </label>
      <label class="flex h-6 items-center gap-2" title="Pass the seam (the edges where the operands meet) up as an edge selection, as Max's Boolean does: a Chamfer above then chamfers the cut's edges alone">
        <input type="checkbox" class="size-3.5 accent-sodium" :checked="params.selectSeam === true" @change="setBooleanSwitch(modifier, 'selectSeam', ($event.target as HTMLInputElement).checked)" />Select Seam
      </label>
      <button type="button" class="mt-1 h-6 w-full rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:text-faint disabled:hover:bg-raised" :disabled="params.selectSeam !== true" :title="params.selectSeam === true ? 'A spline object along the seam (Linear knots), to sweep a weld bead or a trim along: add Normalize Spline at about the bead radius, then the Sweep' : 'Turn on Select Seam first: the seam is what the spline follows'" @click="seamShape">Create Shape from Seam</button>
      <p v-if="shapeNote" class="mt-1 text-danger">{{ shapeNote }}</p>
    </Rollout>

    <Rollout title="Operands">
      <p v-if="error" class="mb-2 text-danger">{{ error }}</p>
      <ol class="grid gap-1" aria-label="Boolean operands">
        <li class="flex h-6 items-center px-1 text-muted">[Base Object]</li>
        <li v-for="(o, k) in operands" :key="o.id" class="grid grid-cols-[0.625rem_minmax(0,1fr)_5.5rem_auto] items-center gap-1.5 rounded-[3px] border-l-2 px-1" :class="isPicked(o.id) ? 'border-sodium bg-hover' : 'border-transparent'">
          <span class="size-2.5 rounded-full" :style="{ background: colorOf(o.operation) }" aria-hidden="true" />
          <button type="button" class="h-6 truncate rounded-[3px] text-left hover:text-ink" :class="[operandName(o.id) === '(deleted)' ? 'text-danger' : '', o.enabled === false ? 'text-faint line-through' : '']" :aria-pressed="isPicked(o.id)" :title="`Pick ${operandName(o.id)} to move, rotate or scale it with the transform tools`" @click="selectOperand(modifier, o.id)">{{ operandName(o.id) }}</button>
          <select class="h-6 min-w-0 rounded-[3px] border border-rule bg-sunken px-1" :value="o.operation" :aria-label="`${operandName(o.id)}'s operation`" @change="setOperation(modifier, k, ($event.target as HTMLSelectElement).value as BooleanOperation)">
            <option v-for="op in BOOLEAN_OPERATIONS" :key="op.id" :value="op.id">{{ op.label }}</option>
          </select>
          <span class="flex items-center">
            <button type="button" class="grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink disabled:opacity-35" :disabled="k === 0" :title="`Move ${operandName(o.id)} up`" @click="moveOperand(modifier, k, -1)"><ArrowUp class="size-3.5" aria-hidden="true" /><span class="sr-only">Move up</span></button>
            <button type="button" class="grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink disabled:opacity-35" :disabled="k === operands.length - 1" :title="`Move ${operandName(o.id)} down`" @click="moveOperand(modifier, k, 1)"><ArrowDown class="size-3.5" aria-hidden="true" /><span class="sr-only">Move down</span></button>
            <button type="button" class="grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" :title="`Extract Operand: take ${operandName(o.id)} out and show it again`" @click="extractOperand(modifier, k)"><X class="size-3.5" aria-hidden="true" /><span class="sr-only">Extract Operand</span></button>
          </span>
          <span class="col-start-2 col-end-5 flex h-5 items-center gap-4 text-muted">
          <label class="flex items-center gap-2" :title="o.enabled === false ? `Off: the result is worked out without ${operandName(o.id)}; it stays in the list` : `Switch ${operandName(o.id)} off to see the result without it, without taking it out`">
            <input type="checkbox" class="size-3 accent-sodium" :checked="o.enabled !== false" @change="setOperandEnabled(modifier, k, ($event.target as HTMLInputElement).checked)" />On
          </label>
          <label class="flex items-center gap-2" :title="o.applyMaterial === 'operand' ? 'Use Material: the result takes this operand\'s material where it shows' : 'Use Material off keeps the base\'s material, which the Boolean engine can\'t do yet: the result takes the operand\'s for now'">
            <input type="checkbox" class="size-3 accent-sodium" :checked="o.applyMaterial === 'operand'" @change="setUseMaterial(modifier, k, ($event.target as HTMLInputElement).checked)" />Use Material
          </label>
          </span>
          <p v-if="noteFor(o.id)" class="col-start-2 col-end-5 pb-1 text-muted">{{ noteFor(o.id) }}</p>
        </li>
      </ol>
      <p v-if="!operands.length" class="mt-1 text-faint">Click an operation above, then the objects to combine with this one.</p>
    </Rollout>

    <Rollout title="Display">
      <div class="grid gap-0.5" role="radiogroup" aria-label="Display Selection">
        <label v-for="d in DISPLAYS" :key="d.id" class="flex h-6 items-center gap-2" :title="d.hint">
          <input v-model="operandDisplay" type="radio" name="boolean-display" :value="d.id" class="size-3.5 accent-sodium" />{{ d.label }}
        </label>
      </div>
    </Rollout>
  </div>
</template>
