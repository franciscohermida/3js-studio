<script setup lang="ts">
// One node in Slate's view: a material or a map, its swatch and name on the title bar, a row per
// slot a map can feed (a handle on its left edge), and a map's output (a handle on the right).
import type { MapRecord, MaterialRecord } from "@3js-studio/scene";
import { Handle, Position } from "@vue-flow/core";

import { TriangleAlert } from "@lucide/vue";
import type { SettingSpec } from "@3js-studio/materials";
import { swatch } from "../lib/materials/swatch.ts";

const props = defineProps<{
  id: string;
  data: {
    picked: boolean;
    kind: "material" | "map";
    record: MaterialRecord | MapRecord;
    slots: SettingSpec[];
    label: string;
    /** Its outputs: `out` alone, or a MaterialX node's several (separate3's outx, outy, outz). */
    outputs?: string[];
    /** Why it isn't drawn as made: a Code Map's function with a mistake, an image not found (its own, or that of a map wired below). */
    problem?: string;
  };
  selected: boolean;
}>();

/**
 * A press on a wired slot takes that wire's end (Vue Flow's edge updater, which sits beside the
 * slot), so dragging it moves the wire to another slot or, dropped elsewhere, unwires it; a wired
 * slot never starts a new wire of its own.
 */
function takeWire(event: MouseEvent, slot: string) {
  if (!props.data.record.maps[slot]) return;
  const wire = document.querySelector(
    `.slate-view [data-id="${CSS.escape(`${props.id}/${slot}`)}"] .vue-flow__edgeupdater-target`,
  );
  if (!wire) return;
  event.stopPropagation();
  event.preventDefault();
  wire.dispatchEvent(
    new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      clientX: event.clientX,
      clientY: event.clientY,
      button: 0,
      buttons: 1,
    }),
  );
}
</script>

<template>
  <div
    class="w-[184px] rounded-[3px] border bg-raised text-ink shadow-[0_4px_12px_rgb(0_0_0/0.35)]"
    :class="selected || data.picked ? 'border-sodium' : 'border-rule'"
  >
    <div
      class="relative flex h-[30px] items-center gap-2 rounded-t-[3px] px-2"
      :class="data.kind === 'material' ? 'bg-[#4a3b22]' : 'bg-[#26402f]'"
    >
      <span
        class="size-[18px] shrink-0 rounded-[2px] border border-black/30"
        :style="swatch(data.record)"
        aria-hidden="true"
      />
      <span class="min-w-0 flex-1 truncate text-[11px] font-semibold">{{ data.record.name }}</span>
      <TriangleAlert v-if="data.problem" class="size-3.5 shrink-0 text-[#e08a78]" role="img" aria-label="Not drawn as made" :title="data.problem"><title>{{ data.problem }}</title></TriangleAlert>
      <Handle
        v-if="(data.outputs ?? ['out']).length === 1"
        id="out"
        type="source"
        :position="Position.Right"
        class="slate-handle slate-out"
        :title="data.kind === 'map' ? 'Output: drag onto a slot' : 'Output: drag onto a Multi/Sub-Object’s slot'"
      />
    </div>
    <div v-if="(data.outputs ?? ['out']).length > 1" class="border-b border-black/30 py-0.5">
      <div v-for="o in data.outputs" :key="o" class="relative flex h-[22px] items-center justify-end pr-3 pl-2 text-[11px] text-muted">
        {{ o }}
        <Handle :id="o" type="source" :position="Position.Right" class="slate-handle slate-out" :title="`Output ${o}: drag onto a slot`" />
      </div>
    </div>
    <div class="py-0.5">
      <div
        v-for="s in data.slots"
        :key="s.name"
        class="relative flex h-[22px] items-center pr-2 pl-3 text-[11px]"
      >
        <Handle
          :id="s.name"
          type="target"
          :position="Position.Left"
          class="slate-handle"
          :class="data.record.maps[s.name] ? 'slate-wired' : ''"
          :connectable-start="!data.record.maps[s.name]"
          @mousedown="takeWire($event, s.name)"
          :title="
            data.record.maps[s.name]
              ? 'Drag the wire’s end away to unwire, or onto another slot to move it'
              : data.record.type === 'multi' ? 'Drop a material’s output here' : 'Drop a map’s output here'
          "
        />
        <span class="truncate" :class="data.record.maps[s.name] ? 'text-ink' : 'text-muted'">{{
          s.label
        }}<span v-if="s.kept" class="text-faint" title="Its function doesn't take this now: the wire is kept, unread, until it does or is taken out"> (not in the code)</span></span>
      </div>
      <p v-if="!data.slots.length" class="px-3 py-1 text-[11px] text-faint">{{ data.label }}</p>
    </div>
  </div>
</template>
