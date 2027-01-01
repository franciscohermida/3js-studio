<script setup lang="ts">
// An Editable Poly operation's settings while it previews in the views (Max's caddy): each change
// runs the operation again from the mesh as it was; OK keeps it, Apply keeps it and goes again on
// the result (Max's +), Cancel takes it back.
import { clickMode, toggleClickMode } from "../lib/poly/modes.ts";
import { caddy, closeCaddy, type OpSetting, preview, settingsAt } from "../lib/poly/ops.ts";
import { isPolyLevel, subObject } from "../lib/subobjects.ts";
import { computed } from "vue";

import type { PolyLevel } from "../lib/poly/editPoly.ts";
import { viewports } from "../lib/studio.ts";
import LengthSpinner from "./LengthSpinner.vue";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

function set(s: OpSetting, value: unknown) {
  if (!caddy.value) return;
  caddy.value.settings[s.name] = value;
  preview();
}
const level = computed(() => (isPolyLevel(subObject.value?.level) ? (subObject.value!.level as PolyLevel) : null));
const step = (s: OpSetting) => s.step ?? (s.unit === "length" ? (viewports.value?.gridSpacing ?? 1) / 20 : s.kind === "integer" ? 0.1 : 0.1);
const suffix = (s: OpSetting) => (s.unit === "degrees" ? "°" : s.unit === "percent" ? "%" : "");
</script>

<template>
  <ToolWindow v-if="caddy" name="poly-caddy" :title="caddy.op.label" :width="260" :at="{ x: 640, y: 160 }" @close="closeCaddy('cancel')">
    <div class="grid gap-1.5 p-3">
      <div v-for="s in settingsAt(caddy.op, level, caddy.settings)" :key="s.name" class="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-x-2">
        <span class="truncate text-muted">{{ s.label }}</span>
        <LengthSpinner v-if="s.unit === 'length'" :model-value="Number(caddy.settings[s.name])" :label="s.label" :step="step(s)" :min="s.min" :max="s.max" @update:model-value="set(s, $event)" />
        <Spinner v-else-if="s.kind === 'number' || s.kind === 'integer'" :model-value="Number(caddy.settings[s.name])" :label="s.label" :step="step(s)" :min="s.min" :max="s.max" :integer="s.kind === 'integer'" :suffix="suffix(s)" @update:model-value="set(s, $event)" />
        <select v-else-if="s.kind === 'choice'" class="h-6 rounded-[3px] border border-rule bg-sunken px-1" :value="caddy.settings[s.name]" :aria-label="s.label" @change="set(s, ($event.target as HTMLSelectElement).value)">
          <option v-for="c in s.choices" :key="c.id" :value="c.id">{{ c.label }}</option>
        </select>
        <button v-else-if="s.kind === 'edge'" type="button" class="h-6 rounded-[3px] border px-2" :class="clickMode?.kind === 'hingePick' ? 'border-sodium bg-sodium/90 text-sunken' : 'border-rule bg-raised hover:bg-hover'" :title="'Click, then click the edge to hinge on in a view'" @click="toggleClickMode('hingePick')">{{ Number(caddy.settings[s.name]) >= 0 ? `Edge ${caddy.settings[s.name]}` : 'Pick Hinge' }}</button>
        <input v-else type="checkbox" class="size-3.5 justify-self-start accent-sodium" :checked="!!caddy.settings[s.name]" :aria-label="s.label" @change="set(s, ($event.target as HTMLInputElement).checked)" />
      </div>
    </div>
    <template #footer>
      <button type="button" class="h-6 rounded-[3px] border border-rule px-3 hover:bg-hover" @click="closeCaddy('cancel')">Cancel</button>
      <button type="button" class="h-6 rounded-[3px] border border-rule px-3 hover:bg-hover" title="Keep it and run again on the result" @click="closeCaddy('apply')">Apply</button>
      <button type="button" class="h-6 rounded-[3px] bg-sodium/90 px-3 font-semibold text-sunken hover:bg-sodium" @click="closeCaddy('ok')">OK</button>
    </template>
  </ToolWindow>
</template>
