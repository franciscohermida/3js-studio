<script setup lang="ts">
// One operator in the Geometry Graph Editor, laid out as Houdini's network draws one: inputs on its top edge, its
// result on the bottom, wires running down. Its flags sit at its ends: Bypass on the left (Houdini's yellow), the
// views' Display flag (blue, each person's own) and the object's Output (purple) on the right. Under its name, what it
// made: points, primitives, the time it took, or why it made nothing.
import type { GraphNodeStats } from "@3js-studio/cook";
import { Handle, Position } from "@vue-flow/core";

const props = defineProps<{
  id: string;
  data: {
    label: string;
    operator: string;
    inputs: string[];
    many: boolean;
    /** Each socket: whether a wire comes in (a Merge has one more, empty, to wire into). */
    wired: boolean[];
    bypass: boolean;
    output: boolean;
    display: boolean;
    picked: boolean;
    stats?: GraphNodeStats;
    unknown: boolean;
  };
  selected: boolean;
}>();
const emit = defineEmits<{ flag: [which: "bypass" | "display" | "output"] }>();

const count = (n: number) => n.toLocaleString("en");
const sockets = () => (props.data.many ? props.data.wired.length + 1 : props.data.inputs.length);
const socketLeft = (k: number) => `${((k + 1) / (sockets() + 1)) * 100}%`;
const socketTitle = (k: number) => (props.data.many ? `Input ${k + 1}: drag a node's result here` : `${props.data.inputs[k]}: drag a node's result here`);
</script>

<template>
  <div
    class="graph-node relative flex h-[46px] w-[208px] rounded-[3px] border text-ink shadow-[0_4px_12px_rgb(0_0_0/0.35)]"
    :class="[
      selected || data.picked ? 'border-sodium' : data.stats?.problem || data.unknown ? 'border-danger' : 'border-rule',
      data.bypass ? 'bg-[#3a3520]' : 'bg-raised',
    ]"
  >
    <Handle
      v-for="k in sockets()"
      :id="`in-${k - 1}`"
      :key="k"
      type="target"
      :position="Position.Top"
      class="slate-handle"
      :class="data.wired[k - 1] ? 'slate-wired' : ''"
      :style="{ left: socketLeft(k - 1) }"
      :title="socketTitle(k - 1)"
    />
    <button
      type="button"
      class="nodrag w-3 shrink-0 rounded-l-[2px] border-r border-rule"
      :class="data.bypass ? 'bg-[#e0c040]' : 'bg-sunken hover:bg-[#5a5230]'"
      :title="data.bypass ? 'Bypassed: passes its first input through. Click to run it again.' : 'Bypass: pass the first input through'"
      :aria-pressed="data.bypass"
      @click.stop="emit('flag', 'bypass')"
    ><span class="sr-only">Bypass</span></button>
    <div class="min-w-0 flex-1 px-2 py-1">
      <div class="truncate text-[11px] font-semibold" :class="data.bypass ? 'text-muted' : ''">{{ data.label }}</div>
      <div class="truncate text-[10px] text-muted">
        <template v-if="data.unknown">An operator this studio doesn't know</template>
        <template v-else-if="data.stats?.problem"><span class="text-danger">{{ data.stats.problem }}</span></template>
        <template v-else-if="data.stats">
          {{ count(data.stats.points) }} pts<template v-if="data.stats.primitives"> · {{ count(data.stats.primitives) }} prims</template>
          <template v-if="data.stats.ms >= 0.5"> · {{ data.stats.ms < 10 ? data.stats.ms.toFixed(1) : Math.round(data.stats.ms) }} ms</template>
        </template>
        <template v-else>{{ data.operator }}</template>
      </div>
    </div>
    <button
      type="button"
      class="nodrag w-3 shrink-0 border-l border-rule"
      :class="data.display ? 'bg-[#4aa3e8]' : 'bg-sunken hover:bg-[#2c4f6b]'"
      :title="data.display ? 'Shown in the views. Click to show the output again.' : 'Display: show this node’s result in the views (only for you)'"
      :aria-pressed="data.display"
      @click.stop="emit('flag', 'display')"
    ><span class="sr-only">Display</span></button>
    <button
      type="button"
      class="nodrag w-3 shrink-0 rounded-r-[2px] border-l border-rule"
      :class="data.output ? 'bg-[#a77de0]' : 'bg-sunken hover:bg-[#45345e]'"
      :title="data.output ? 'The object’s output: what it is in the scene, renders and cooks' : 'Output: make this what the object is'"
      :aria-pressed="data.output"
      @click.stop="emit('flag', 'output')"
    ><span class="sr-only">Output</span></button>
    <Handle id="out" type="source" :position="Position.Bottom" class="slate-handle slate-out" title="Result: drag onto another node’s input" />
  </div>
</template>
