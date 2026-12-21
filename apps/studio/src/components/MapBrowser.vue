<script setup lang="ts">
// The modal Material/Map Browser an empty map slot opens, as Max's does: Search by Name, the registry's maps that fit the
// slot in Slate's tree (MaterialMapList.vue), and Scene Maps, the scene's maps that fit. A map the slot's renderers can't
// draw is greyed with the reason, not hidden. A double-click, or a mark and OK, chooses; Cancel or Escape leaves the slot
// as it was.
import { catalogOf, catalogTree, matchesSearch, specOf } from "@3js-studio/materials";
import type { Id } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";

import { fitsSlot, mapProblem, type SlotUse, slotOf, spaceFixOf, typeProblem } from "../lib/materials/mapSlots.ts";
import { docVersion, model } from "../lib/studio.ts";
import MaterialMapList from "./MaterialMapList.vue";
import { Button } from "./ui/button/index.ts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog/index.ts";

const props = defineProps<{ open: boolean; use?: SlotUse; label: string; current: Id | null }>();
const emit = defineEmits<{ "update:open": [open: boolean]; choose: [choice: { type: string } | { map: Id }] }>();

const query = ref("");
const marked = ref<{ type: string } | { map: Id } | null>(null);
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    query.value = "";
    marked.value = props.current ? { map: props.current } : null;
  },
);

const tree = computed(() => catalogTree("map", (e) => slotOf(props.use).fits(e)));
const typeLabel = (type: string) => specOf(type)?.label ?? type;
/** The scene's maps that fit the slot, by name. */
const sceneMaps = computed(() => {
  void docVersion.value;
  return Object.values(model.doc.maps ?? {})
    .filter((m) => fitsSlot(props.use, m.type) && (matchesSearch({ label: m.name, type: typeLabel(m.type) }, query.value)))
    .sort((a, b) => a.name.localeCompare(b.name));
});
const problemOfType = (type: string) => typeProblem(props.use, type);
/** A scene map turned away only for its coordinates: the slot puts it through space as it takes it (or takes a copy so). */
const fixOf = (id: Id) => {
  const map = model.doc.maps?.[id];
  return map ? spaceFixOf(props.use, map) : null;
};
const problemOfMap = (id: Id) => {
  const map = model.doc.maps?.[id];
  if (!map) return "It has been deleted.";
  return fixOf(id) ? null : mapProblem(props.use, map);
};

/** What the footer says of the marked one: what it is, or why it can't go here. */
const about = computed(() => {
  const m = marked.value;
  if (!m) return { text: "Double-click a map to put it in the slot.", problem: false };
  if ("type" in m) {
    const why = problemOfType(m.type);
    return { text: why ?? catalogOf(m.type)?.description ?? typeLabel(m.type), problem: !!why };
  }
  const why = problemOfMap(m.map);
  const map = model.doc.maps?.[m.map];
  const fix = fixOf(m.map);
  if (map && fix)
    return {
      text: fix.onSurface
        ? `${map.name} is on the UVs (${String(map.params.coords ?? "Explicit Map Channel")}), which a fog has none of, and a surface wears it: the slot takes a copy in ${fix.value}, and the surface's map stays as it is.`
        : `${map.name} is on the UVs (${String(map.params.coords ?? "Explicit Map Channel")}), which a fog has none of. No surface wears it: chosen, its ${fix.setting} becomes ${fix.value}.`,
      problem: false,
    };
  return { text: why ?? `${map?.name} (${typeLabel(map?.type ?? "")}), already in the scene: the slot takes it as an instance.`, problem: !!why };
});
const canChoose = computed(() => !!marked.value && !about.value.problem);
/** OK's words: what choosing the marked map does. */
const okLabel = computed(() => {
  const m = marked.value;
  const fix = m && "map" in m ? fixOf(m.map) : null;
  return fix?.onSurface ? `Assign a copy in ${fix.value}` : "OK";
});

function choose(choice: { type: string } | { map: Id }) {
  if ("type" in choice ? problemOfType(choice.type) : problemOfMap(choice.map)) return;
  emit("update:open", false);
  emit("choose", choice);
}
function ok() {
  if (marked.value && canChoose.value) choose(marked.value);
}
const vFocus = { mounted: (el: HTMLInputElement) => el.focus() };
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="flex h-[min(600px,85vh)] max-w-[400px] flex-col gap-2 border-rule bg-panel p-0 text-[12px]" aria-label="Material/Map Browser">
      <DialogHeader class="px-4 pt-3">
        <DialogTitle class="text-[13px]">Material/Map Browser</DialogTitle>
        <DialogDescription class="text-[11px] text-muted">
          {{ label }}{{ use === "density" ? ": the 3D maps, which draw through space" : "" }}. Greyed: the renderers can't draw it here yet.
        </DialogDescription>
      </DialogHeader>
      <input
        v-model="query"
        v-focus
        class="mx-3 h-7 rounded-[3px] border border-rule bg-sunken px-2 text-[12px] outline-none focus:border-sodium/70"
        placeholder="Search by Name…"
        aria-label="Search by Name"
        @keydown.enter.prevent="ok"
      />
      <nav class="min-h-0 flex-1 overflow-y-auto border-y border-rule py-1" aria-label="Maps">
        <MaterialMapList
          :tree="tree"
          :query="query"
          mode="pick"
          :marked="marked && 'type' in marked ? marked.type : null"
          :problem-of="problemOfType"
          @mark="marked = { type: $event }"
          @add="choose({ type: $event })"
        />
        <h3 class="px-3 pt-3 pb-1 text-[11px] font-semibold text-muted" title="The scene's maps that fit the slot: chosen, the slot takes the same map (an instance)">Scene Maps</h3>
        <p v-if="!sceneMaps.length" class="px-3 text-[11px] text-faint">{{ query.trim() ? "None matches." : "None that fit." }}</p>
        <button
          v-for="m in sceneMaps"
          :key="m.id"
          type="button"
          class="flex w-full items-center gap-2 px-3 py-1 text-left"
          :class="[marked && 'map' in marked && marked.map === m.id ? 'bg-sodium/25' : 'hover:bg-hover', problemOfMap(m.id) ? 'text-faint' : '']"
          :title="problemOfMap(m.id) ? `Not here: ${problemOfMap(m.id)}` : fixOf(m.id) ? 'On the UVs: double-click to put it in the slot through space' : 'Double-click to put it in the slot, as an instance'"
          :aria-disabled="!!problemOfMap(m.id) || undefined"
          :data-map="m.id"
          @click="marked = { map: m.id }"
          @dblclick="choose({ map: m.id })"
        >
          <span class="size-2.5 shrink-0 rounded-full bg-[#6fbf8a]" :class="problemOfMap(m.id) ? 'opacity-40' : ''" aria-hidden="true" />
          <span class="truncate">{{ m.name }} ({{ typeLabel(m.type) }})</span>
          <span v-if="m.id === current" class="ml-auto text-[10px] text-faint">in the slot</span>
          <span v-else-if="problemOfMap(m.id)" class="ml-auto text-[10px]">not rendered</span>
          <span v-else-if="fixOf(m.id)" class="ml-auto shrink-0 text-[10px] text-muted">{{ fixOf(m.id)!.onSurface ? `a copy in ${fixOf(m.id)!.value}` : `becomes ${fixOf(m.id)!.value}` }}</span>
        </button>
      </nav>
      <p class="min-h-10 px-4 text-[11px]" :class="about.problem ? 'text-sodium' : 'text-muted'" aria-live="polite">{{ about.text }}</p>
      <DialogFooter class="px-4 pb-3">
        <Button variant="outline" size="sm" @click="emit('update:open', false)">Cancel</Button>
        <Button size="sm" :disabled="!canChoose" @click="ok">{{ okLabel }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
