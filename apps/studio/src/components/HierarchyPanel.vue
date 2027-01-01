<script setup lang="ts">
// The Hierarchy tab, as Max lays it out. Pivot: Adjust Pivot (what Move, Rotate and Scale act on), Alignment (Center to
// Object, Align to World), and Reset Pivot. IK: Sliding and Rotational Joints (JointPanel.vue). Stands On (StandsOn.vue).
// Then the links: what the selected
// object is linked to, and its children.
import { ChevronDown } from "@lucide/vue";
import { computed, ref } from "vue";

import { pivotMode, type PivotMode } from "../lib/hierarchy.ts";
import { actions, docVersion, model, selectedItems } from "../lib/studio.ts";
import JointPanel from "./JointPanel.vue";
import StandsOn from "./StandsOn.vue";

const open = ref({ adjust: true, links: true });
const MODES: { id: Exclude<PivotMode, "none">; label: string; hint: string }[] = [
  { id: "pivot", label: "Affect Pivot Only", hint: "Move and turn the pivot; the object and its children stay." },
  { id: "object", label: "Affect Object Only", hint: "Move and turn the object; its pivot stays." },
];

function toggle(id: Exclude<PivotMode, "none">) {
  pivotMode.value = pivotMode.value === id ? "none" : id;
  // Max turns on Move with it, so the gizmo shows.
  if (pivotMode.value !== "none") actions.run("tool.move");
}

const node = computed(() => {
  void docVersion.value;
  const one = selectedItems.value.length === 1 ? selectedItems.value[0]! : null;
  return one ? model.doc.nodes[one.id] : undefined;
});
const parent = computed(() => {
  void docVersion.value;
  return node.value?.parent ? model.doc.nodes[node.value.parent] : undefined;
});
const children = computed(() => {
  void docVersion.value;
  return node.value ? Object.values(model.doc.nodes).filter((n) => n.parent === node.value!.id) : [];
});
</script>

<template>
  <div class="overflow-y-auto">
    <section class="border-b border-rule">
      <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open.adjust" @click="open.adjust = !open.adjust">
        <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.adjust ? '' : '-rotate-90'" aria-hidden="true" />
        Adjust Pivot
      </button>
      <div v-if="open.adjust" class="grid gap-1 px-3 pb-3">
        <h3 class="text-faint">Move/Rotate/Scale:</h3>
        <button
          v-for="m in MODES"
          :key="m.id"
          type="button"
          class="h-7 rounded-[3px] border"
          :class="pivotMode === m.id ? 'border-sodium bg-sodium/90 font-semibold text-sunken' : 'border-rule bg-raised hover:bg-hover'"
          :aria-pressed="pivotMode === m.id"
          :title="m.hint"
          @click="toggle(m.id)"
        >
          {{ m.label }}
        </button>
        <h3 class="mt-2 text-faint">Alignment:</h3>
        <div class="grid grid-cols-2 gap-1">
          <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover" title="The pivot to the centre of the object's box" @click="actions.run('pivot.centerToObject')">Center to Object</button>
          <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover" title="The pivot turned to the world's axes" @click="actions.run('pivot.alignToWorld')">Align to World</button>
        </div>
        <h3 class="mt-2 text-faint">Pivot:</h3>
        <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover" title="The pivot back to where the object's own space is" @click="actions.run('pivot.reset')">Reset Pivot</button>
        <p v-if="!selectedItems.length" class="mt-1 text-muted">Select an object to adjust its pivot.</p>
      </div>
    </section>

    <JointPanel />
    <StandsOn />

    <section>
      <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open.links" @click="open.links = !open.links">
        <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.links ? '' : '-rotate-90'" aria-hidden="true" />
        Link Info
      </button>
      <div v-if="open.links" class="grid gap-1.5 px-3 pb-4">
        <template v-if="node">
          <p><span class="text-muted">Linked to:</span> {{ parent ? parent.name : "the world" }}</p>
          <p><span class="text-muted">Children:</span> {{ children.length ? children.map((c) => c.name).join(", ") : "none" }}</p>
          <p class="text-faint">Link with Select and Link in the toolbar (drag from the child onto the parent), or by dragging in the Scene Explorer.</p>
        </template>
        <p v-else class="text-muted">Select one object to see its links.</p>
      </div>
    </section>
  </div>
</template>
