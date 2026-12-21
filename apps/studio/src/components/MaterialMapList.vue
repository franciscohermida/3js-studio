<script setup lang="ts">
// The Material/Map Browser's list, as Max groups it: Materials and Maps, then General, V-Ray and MaterialX, MaterialX's
// nodes under its own groups, folded until opened (or while a search is typed, when only what it finds shows). Slate's
// browser panel drags a type into the view or adds it on a double-click; the modal browser a map slot opens picks one
// (a click marks it, a double-click takes it). A type the slot's renderers can't draw is greyed, its reason in its tooltip.
import { type CatalogEntry, type CatalogGroup, matchesSearch } from "@3js-studio/materials";
import { computed } from "vue";

const props = defineProps<{
  tree: CatalogGroup[];
  /** Search by Name: only the types whose name or type holds it. */
  query?: string;
  /** Slate's panel (drag into the view) or the modal browser (pick one). */
  mode: "slate" | "pick";
  /** The type marked in the modal browser. */
  marked?: string | null;
  /** Why a type can't be taken here, or null. */
  problemOf?: (type: string) => string | null;
}>();
const emit = defineEmits<{ add: [type: string]; mark: [type: string]; drag: [event: DragEvent, type: string] }>();

/** The tree with what the search leaves out taken away, and groups left empty gone. */
const shown = computed(() => {
  const q = props.query?.trim() ?? "";
  if (!q) return props.tree;
  const prune = (groups: CatalogGroup[]): CatalogGroup[] =>
    groups
      .map((g) => ({ ...g, entries: g.entries.filter((e) => matchesSearch(e, q)), groups: prune(g.groups) }))
      .filter((g) => g.entries.length || g.groups.length);
  return prune(props.tree);
});
const searching = computed(() => !!props.query?.trim());
const problem = (e: CatalogEntry) => props.problemOf?.(e.type) ?? null;
const tip = (e: CatalogEntry) => {
  const why = problem(e);
  if (why) return `${e.description}\n\nNot here: ${why}`;
  return `${e.description}\n\n${props.mode === "slate" ? "Drag into the view, or double-click to add." : "Double-click to choose it, or mark it and press OK."}`;
};
function onDouble(e: CatalogEntry) {
  if (!problem(e)) emit("add", e.type);
}
const row = (e: CatalogEntry) => [
  props.mode === "slate" ? "cursor-grab" : "cursor-default",
  props.marked === e.type ? "bg-sodium/25" : "hover:bg-hover",
  problem(e) ? "text-faint" : "",
];
</script>

<template>
  <div>
    <template v-for="top in shown" :key="top.name">
      <h3 class="px-3 pt-2 pb-1 text-[11px] font-semibold text-muted" :title="top.description">{{ top.name }}</h3>
      <template v-for="family in top.groups" :key="family.name">
        <h4 class="px-3 pt-1 text-[10px] text-faint" :title="family.description">{{ family.name }}</h4>
        <button
          v-for="e in family.entries"
          :key="e.type"
          type="button"
          :draggable="mode === 'slate'"
          class="flex w-full items-center gap-2 px-3 py-1 text-left"
          :class="row(e)"
          :title="tip(e)"
          :aria-disabled="!!problem(e) || undefined"
          :data-type="e.type"
          @dragstart="emit('drag', $event, e.type)"
          @click="emit('mark', e.type)"
          @dblclick="onDouble(e)"
        >
          <span class="size-2.5 shrink-0 rounded-full" :class="[e.kind === 'material' ? 'bg-sodium' : 'bg-[#6fbf8a]', problem(e) ? 'opacity-40' : '']" aria-hidden="true" />
          {{ e.label }}<span v-if="problem(e)" class="ml-auto text-[10px]">not rendered</span><span v-else-if="e.default" class="ml-auto text-[10px] text-faint">default</span>
        </button>
        <details v-for="sub in family.groups" :key="sub.name" class="group/sub" :open="searching || undefined">
          <summary class="cursor-pointer list-none px-3 py-1 text-[11px] text-muted hover:bg-hover" :title="sub.description">
            <span class="inline-block w-3 text-faint group-open/sub:rotate-90" aria-hidden="true">›</span>{{ sub.name }}
          </summary>
          <button
            v-for="e in sub.entries"
            :key="e.type"
            type="button"
            :draggable="mode === 'slate'"
            class="flex w-full items-center gap-2 py-1 pr-3 pl-6 text-left"
            :class="row(e)"
            :title="tip(e)"
            :aria-disabled="!!problem(e) || undefined"
            :data-type="e.type"
            @dragstart="emit('drag', $event, e.type)"
            @click="emit('mark', e.type)"
            @dblclick="onDouble(e)"
          >
            <span class="size-2.5 shrink-0 rounded-full bg-[#6fbf8a]" :class="problem(e) ? 'opacity-40' : ''" aria-hidden="true" />
            {{ e.label }}<span v-if="problem(e)" class="ml-auto text-[10px]">not rendered</span>
          </button>
        </details>
      </template>
    </template>
    <p v-if="!shown.length" class="px-3 py-2 text-[11px] text-faint">Nothing matches.</p>
  </div>
</template>
