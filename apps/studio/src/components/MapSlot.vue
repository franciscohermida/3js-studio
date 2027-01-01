<script setup lang="ts">
// A map slot outside Slate (a Fog Volume's Density Map), as Max's map buttons: a button that reads None or the map in it,
// "Noise 001 (Noise)". Empty, a click opens the modal Material/Map Browser with the maps that fit the slot; filled, it opens
// the map's settings: the Slate Material Editor with the map picked. Right-click gives Max's map menu (Cut, Copy, Paste as a
// copy or an instance, Clear) and Open in Slate. A map dragged onto it takes the slot as an instance: from another slot, a
// node's output wire out of Slate, or a type from Slate's browser (a new one). Every map slot outside Slate is this one,
// through ParameterField's `map` kind. The slot holds the map's id; each change is one undo step.
import { specOf } from "@3js-studio/materials";
import type { Id } from "@3js-studio/scene";
import { TriangleAlert } from "@lucide/vue";
import { useEventListener } from "@vueuse/core";
import { computed, ref, useTemplateRef, watch } from "vue";

import { bringIntoView, editorOpen } from "../lib/materials/editor.ts";
import { copiedMap, copyMap, fitsSlot, makeForSlot, MAP_DROP, mapProblem, pastable, pasteCopy, placeInSpace, type SlotUse, spaceFixOf, typeProblem } from "../lib/materials/mapSlots.ts";
import { missingText, missingUnder } from "../lib/materials/missing.ts";
import { docVersion, model } from "../lib/studio.ts";
import MapBrowser from "./MapBrowser.vue";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "./ui/context-menu/index.ts";

const props = defineProps<{ value: string; label: string; use?: SlotUse }>();
const emit = defineEmits<{ change: [value: string] }>();

const map = computed(() => {
  void docVersion.value;
  return props.value ? (model.doc.maps?.[props.value] ?? null) : null;
});
const typeLabel = (type: string) => specOf(type)?.label ?? type;
const text = computed(() => (map.value ? `${map.value.name} (${typeLabel(map.value.type)})` : "None"));
const tip = computed(() => {
  if (!map.value) return `${props.label}: none. Click to choose a map; right-click to paste one.`;
  const why = mapProblem(props.use, map.value);
  return `${props.label}: ${text.value}. Click to edit it in the Slate Material Editor; right-click for Copy, Paste, Clear.${why ? `\n\nRenders as even fog: ${why}` : ""}${missing.value ? `\n\n${missing.value}` : ""}`;
});
/** The images not found, of the map or of a map wired into it. */
const missing = computed(() => (map.value ? [missingText(map.value.id), missingUnder(model.doc, map.value.maps)].filter(Boolean).join("\n") : ""));
const unread = computed(() => !!map.value && !!mapProblem(props.use, map.value));

/** The slot set to a map (or none) as one undo step named for what happened, with whatever made the map in it. */
function put(label: string, make: () => Id | "") {
  model.transact(`${props.label}: ${label}`, () => {
    const id = make();
    if (id !== props.value) emit("change", id);
  });
}

// ── Click: the browser when empty, the map's settings in Slate when filled. ──
const browsing = ref(false);
function click() {
  if (map.value) edit();
  else browsing.value = true;
}
function chosen(choice: { type: string } | { map: Id }) {
  if ("map" in choice) takeMap(choice.map);
  else put(`New ${typeLabel(choice.type)}`, () => makeForSlot(props.use, choice.type));
}
/**
 * A scene map into the slot, as an instance. One on the UVs, which a fog has none of, goes through space as it comes in:
 * its Source set to World XYZ when no surface wears it, else a copy so, the surface's map left as it is; one undo step.
 */
function takeMap(id: Id) {
  const map = model.doc.maps?.[id];
  if (!map) return;
  const fix = spaceFixOf(props.use, map);
  if (!fix) return put(map.name, () => id);
  if (fix.onSurface) put(`copy of ${map.name} in ${fix.value}`, () => placeInSpace(map, fix));
  else put(`${map.name}, ${fix.label}`, () => placeInSpace(map, fix));
}
/** The map in the Slate Material Editor, picked, its settings in the Parameter Editor. */
function edit() {
  if (!map.value) return;
  editorOpen.value = true;
  bringIntoView(map.value.id);
}

// ── Max's map right-click menu. ──
const paste = computed(() => {
  void docVersion.value;
  void copiedMap.value;
  const { instance, copy } = pastable();
  return {
    instance: instance ? { problem: mapProblem(props.use, instance), name: instance.name } : null,
    copy: copy ? { problem: mapProblem(props.use, copy), name: copy.name } : null,
  };
});
function cut() {
  if (!map.value) return;
  copyMap(map.value.id);
  put("Cut", () => "");
}

// ── Drag and drop: from slot to slot, a wire out of Slate, a type from Slate's browser. ──
const MAP_TYPE = "application/x-3js-map";
const hover = ref(false);
function onDragStart(e: DragEvent) {
  if (!map.value || !e.dataTransfer) return e.preventDefault();
  e.dataTransfer.setData(MAP_TYPE, map.value.id);
  e.dataTransfer.effectAllowed = "link";
}
/** Whether what is dragged is something the slot could take: a map, or a map type from Slate's browser. */
const carries = (e: DragEvent) => !!e.dataTransfer?.types.some((t) => t === MAP_TYPE || t === "application/x-3js-material");
function onDragOver(e: DragEvent) {
  if (!carries(e)) return;
  e.preventDefault();
  hover.value = true;
}
/** Why the slot turned the last drop away, shown under it for a moment. */
const refused = ref("");
let refusedTimer = 0;
function refuse(why: string) {
  refused.value = why;
  clearTimeout(refusedTimer);
  refusedTimer = window.setTimeout(() => (refused.value = ""), 5000);
}
/** A copy offered for a dropped map a surface wears that is on the UVs: the slot takes it only once asked to. */
const offer = ref<{ map: Id; text: string; button: string } | null>(null);
/** The offer takes the focus as it comes, so Escape turns it down. */
const offered = useTemplateRef<HTMLElement>("offered");
watch(offered, (el) => el?.focus());
function take(id: Id) {
  const record = model.doc.maps?.[id];
  if (!record || id === props.value) return;
  const fix = spaceFixOf(props.use, record);
  if (fix?.onSurface) {
    refused.value = "";
    offer.value = { map: id, text: `${record.name} is on the UVs, which a fog has none of, and a surface wears it.`, button: `Assign a copy in ${fix.value}` };
    return;
  }
  const why = fix ? null : mapProblem(props.use, record);
  if (why) return refuse(`${record.name} can't go here: ${why}`);
  takeMap(id);
}
function acceptOffer() {
  const id = offer.value?.map;
  offer.value = null;
  if (id) takeMap(id);
}
function onDrop(e: DragEvent) {
  hover.value = false;
  const id = e.dataTransfer?.getData(MAP_TYPE);
  const type = e.dataTransfer?.getData("application/x-3js-material");
  if (id) take(id);
  else if (type) {
    const why = fitsSlot(props.use, type) ? typeProblem(props.use, type) : `${typeLabel(type)} isn't a map that fits ${props.label}.`;
    if (why) refuse(why);
    else put(`New ${typeLabel(type)}`, () => makeForSlot(props.use, type));
  }
}
const root = useTemplateRef<HTMLElement>("root");
useEventListener(root, MAP_DROP, (e: Event) => take((e as CustomEvent<{ map: Id }>).detail.map));

const item = "text-[12px]";
</script>

<template>
  <div class="relative flex h-6 min-w-0 items-center">
    <ContextMenu>
      <ContextMenuTrigger as-child>
        <button
          ref="root"
          type="button"
          class="h-6 min-w-0 flex-1 truncate rounded-[3px] border px-2 text-center hover:bg-hover data-[drop-hover]:bg-hover data-[drop-hover]:ring-1 data-[drop-hover]:ring-sodium"
          :class="[hover ? 'bg-hover ring-1 ring-sodium' : 'bg-sunken', map ? '' : 'text-muted', unread ? 'italic' : '', missing ? 'border-[#c05746]' : '']"
          :aria-label="label"
          :title="tip"
          data-map-slot
          :draggable="!!map"
          @click="click"
          @dragstart="onDragStart"
          @dragover="onDragOver"
          @dragleave="hover = false"
          @drop.prevent="onDrop"
        >
          <TriangleAlert v-if="missing" class="mr-1 inline size-3 text-[#e08a78]" role="img" aria-label="An image isn't found" />{{ text }}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent class="min-w-44 text-[12px]">
        <ContextMenuItem :class="item" :disabled="!map" @select="cut">Cut</ContextMenuItem>
        <ContextMenuItem :class="item" :disabled="!map" @select="map && copyMap(map.id)">Copy</ContextMenuItem>
        <ContextMenuItem
          :class="item"
          :disabled="!paste.copy || !!paste.copy.problem"
          :title="paste.copy?.problem ?? undefined"
          @select="put('Paste (Copy)', () => pasteCopy() ?? props.value)"
        >
          Paste (Copy){{ paste.copy ? `: ${paste.copy.name}` : "" }}
        </ContextMenuItem>
        <ContextMenuItem
          :class="item"
          :disabled="!paste.instance || !!paste.instance.problem"
          :title="paste.instance?.problem ?? undefined"
          @select="copiedMap && put('Paste (Instance)', () => copiedMap!.id)"
        >
          Paste (Instance){{ paste.instance ? `: ${paste.instance.name}` : "" }}
        </ContextMenuItem>
        <ContextMenuItem :class="item" :disabled="!value" @select="put('Clear', () => '')">Clear</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem :class="item" :disabled="!map" @select="edit">Open in Slate</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
    <div
      v-if="offer"
      ref="offered"
      tabindex="-1"
      class="absolute top-full right-0 z-20 mt-1 grid w-64 gap-1.5 rounded-[3px] border border-sodium/60 bg-raised px-2 py-1.5 text-[11px] shadow-[0_6px_16px_rgb(0_0_0/0.4)]"
      role="dialog"
      :aria-label="`${label}: a map on the UVs`"
      @keydown.esc.stop="offer = null"
    >
      <p>{{ offer.text }} The surface's map stays as it is.</p>
      <div class="flex justify-end gap-1.5">
        <button type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover" @click="offer = null">Cancel</button>
        <button type="button" class="h-6 rounded-[3px] border border-sodium bg-sodium/90 px-2 font-semibold whitespace-nowrap text-sunken hover:bg-sodium" @click="acceptOffer">{{ offer.button }}</button>
      </div>
    </div>
    <p v-if="refused" class="absolute top-full right-0 left-0 z-20 mt-1 rounded-[3px] bg-raised ring-1 ring-sodium/60 px-2 py-1 text-[11px] shadow-[0_6px_16px_rgb(0_0_0/0.4)]" role="status">{{ refused }}</p>
    <MapBrowser v-model:open="browsing" :use="use" :label="label" :current="map?.id ?? null" @choose="chosen" />
  </div>
</template>
