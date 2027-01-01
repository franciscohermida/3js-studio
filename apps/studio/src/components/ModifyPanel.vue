<script setup lang="ts">
// The Modify tab: the selected object's name and colour, its modifier stack as Max lists it (top
// first, the base object at the bottom, a light bulb per modifier), and the settings of the row
// picked in the stack, laid out in Max's groups.
import { maxPanels, panelItemNames, panelShows } from "@3js-studio/behaviour";
import { ChevronDown, ChevronRight, Lightbulb, LightbulbOff, Trash } from "@lucide/vue";
import {
  type Modifier,
  modifierParameters,
  type ParameterSpec,
} from "@open-formats/three-modifiers";
import { computed, onUnmounted, ref, watch, watchEffect } from "vue";
import { CABLE, fogSettingShown } from "@3js-studio/scene";

import {
  addModifier,
  addSharedModifier,
  collapseTo,
  copyModifier,
  cutModifier,
  holdersOf,
  makeUnique,
  modifierClipboard,
  pasteModifier,
  renameModifier,
  baseOf,
  choicesFor,
  enabledOf,
  errorOf,
  noteOf,
  operandNotesOf,
  modifierChoices,
  moveModifier,
  removeModifier,
  removeSharedModifier,
  rowsOf,
  setSharedEnabled,
  setSharedSetting,
  sharedModifiers,
  selectedRow,
  selectionAt,
  selectRow,
  setEnabled,
  setShowEndResult,
  settingsOf,
  showEndResult,
  stackVersion,
  update,
  updateBase,
} from "../lib/stacks.ts";
import { model, selectedItems, viewportVersion, viewports } from "../lib/studio.ts";
import { setSubObject, sharedGizmo, SUB_LEVELS, subObject } from "../lib/subobjects.ts";
import { uvEditorOpen } from "../lib/uvEditor.ts";
import { volumeGrids, volumeProblem } from "../lib/volumes/fileVolume.ts";
import { objectNotes, objectPanels } from "../lib/plugins/plugins.ts";
import { cookStats } from "../lib/generators.ts";
import { graphEditorOpen } from "../lib/graphState.ts";
import { insideOf, isInside } from "../lib/inside.ts";
import { sceneFileOf, wayTo } from "../lib/placedPanel.ts";
import InsidePanel from "./InsidePanel.vue";
import OpenScene from "./OpenScene.vue";
import ParameterField from "./ParameterField.vue";
import PlacedScene from "./PlacedScene.vue";
import SceneTitle from "./SceneTitle.vue";
import { SWEEP_SECTIONS, sweepSectionAsDrawn, sweepSectionSize } from "@3js-studio/script";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "./ui/context-menu/index.ts";
import BooleanPanel from "./BooleanPanel.vue";
import CablePanel from "./CablePanel.vue";
import LoftShapes from "./LoftShapes.vue";
import LevelIcon from "./LevelIcon.vue";
import PolyPanel from "./PolyPanel.vue";
import SplinePanel from "./SplinePanel.vue";

const node = computed(() => (selectedItems.value.length === 1 ? selectedItems.value[0]! : null));
/** Whether the object is a procedural graph's: its base row opens the graph editor, as an MCG tool's does in Max. */
const graphBase = computed(() => {
  void viewportVersion.value;
  const objectId = node.value ? model.doc.nodes[node.value.id]?.object : null;
  let o = objectId ? model.doc.objects[objectId] : undefined;
  for (let k = 0; o?.base.kind === "reference" && k < 64; k++) o = model.doc.objects[o.base.object];
  return o?.base.kind === "graph";
});
// Rows change in place (a modifier added or removed), so they are read again on every stack edit.
const made = computed(() => {
  void stackVersion.value;
  return node.value ? rowsOf(node.value.id) : null;
});
const rows = computed(() => [...(made.value ?? [])]);
const rowIndex = computed(() => (node.value ? (selectedRow.value.get(node.value.id) ?? 0) : 0));
/** A primitive base's settings, shown when its row is selected. */
const base = computed(() => {
  void stackVersion.value;
  return node.value && row.value?.base ? baseOf(node.value.id) : null;
});
const row = computed(() => rows.value[rowIndex.value] ?? null);
/** The scene file the object places, where the row picked is its base. */
const placesScene = computed(() => (void stackVersion.value, node.value && row.value?.base ? sceneFileOf(node.value.id) : null));
/** For an object picked inside a placed scene: its own name, and what it is in, from the open scene down. */
const way = computed(() => (void stackVersion.value, node.value && isInside(node.value.id) ? wayTo(node.value.id) : []));
const title = computed(() => (node.value && isInside(node.value.id) ? insideOf(node.value.id)?.exposed.name : undefined) ?? node.value?.name ?? "");
/** A Fog Volume's: of its shape's sizes only those of its shape are shown. */
const fogBase = computed(() => (base.value?.spec.type === "fogVolume" ? base.value.params : null));
/** A Volume Grid's: why its file draws no box, and its file's grids. */
const gridBase = computed(() => (base.value?.spec.type === "volumeGrid" ? base.value.params : null));
const baseShown = computed(() => {
  void stackVersion.value;
  const b = base.value;
  if (!b) return [];
  const fog = fogBase.value;
  return fog ? b.spec.parameters.filter((p) => fogSettingShown(fog, p.name)) : b.spec.parameters;
});
/** Whether a base's setting is greyed: another one switches it off (an Ellipse's Thickness without Outline). */
const baseOff = (name: string) => {
  void stackVersion.value;
  const b = base.value;
  const when = b ? maxPanels.objects[b.spec.type]?.[name] : undefined;
  return !!b && !panelShows(when, (n) => b.params[n] ?? b.spec.parameters.find((p) => p.name === n)?.default);
};
// Each reads the stack's version: a setting's change can keep the same params object, which gridBase alone wouldn't see.
const volumeNote = computed(() => {
  void stackVersion.value;
  const p = gridBase.value;
  return p && typeof p.file === "string" && p.file.trim() ? volumeProblem(p.file, typeof p.grid === "string" ? p.grid : "density") : null;
});
/** The grids its file holds at the frame shown, for Grid's list (from the file's header, through the resolver). */
const fileGrids = computed(() => {
  void stackVersion.value;
  const p = gridBase.value;
  return p && typeof p.file === "string" && p.file.trim() ? volumeGrids(p.file) : null;
});
const gridValue = computed(() => (void stackVersion.value, typeof gridBase.value?.grid === "string" && gridBase.value.grid ? gridBase.value.grid : "density"));
const settings = computed(() => {
  void stackVersion.value;
  return node.value && row.value ? settingsOf(node.value.id, row.value) : null;
});
const rowNote = computed(() => {
  void stackVersion.value;
  return node.value && row.value ? noteOf(node.value.id, row.value) : null;
});
const rowError = computed(() => {
  void stackVersion.value;
  return node.value && row.value ? errorOf(node.value.id, row.value) : null;
});
/** A Boolean row's operands that were applied but did nothing useful, for its panel to note beside each. */
const rowOperandNotes = computed(() => {
  void stackVersion.value;
  return node.value && row.value ? operandNotesOf(node.value.id, row.value) : [];
});
const enabled = (r: (typeof rows.value)[number]) => {
  void stackVersion.value;
  return node.value ? enabledOf(node.value.id, r) : false;
};
const scale = computed(() => (void viewportVersion.value, viewports.value?.gridSpacing ?? 1));

type PanelEntry = { row: null; spec: ParameterSpec; off?: boolean } | { row: string; specs: ParameterSpec[]; off: Set<string> };

/**
 * The settings in Max's groups, only those that apply to the settings as they are now (Array shows its grid's settings
 * only for a grid); any the layout doesn't place go last.
 */
const groups = computed(() => {
  const s = settings.value;
  if (!s) return [];
  const specs = modifierParameters[s.type].parameters;
  const layout = maxPanels.modifiers[s.type] ?? [];
  const placed = new Set(layout.flatMap((g) => g.parameters.flatMap(panelItemNames)));
  const byName = (name: string) => specs.find((p) => p.name === name);
  const valueOf = (name: string) => (s as Record<string, unknown>)[name] ?? byName(name)?.default;
  const out: { group: string; collapsed: boolean; entries: PanelEntry[] }[] = layout
    .filter((g) => panelShows(g.when, valueOf))
    .map((g) => ({
      group: g.group,
      collapsed: !!g.collapsed,
      entries: g.parameters.flatMap((item): PanelEntry[] => {
        if (typeof item !== "string" && !panelShows(item.when, valueOf)) return [];
        // Greyed, as Max greys a setting another one switches off (Chamfer's Min Angle without Limit Effect).
        const off = (name: string) => !!g.enabled?.[name] && !panelShows(g.enabled[name], valueOf);
        if (typeof item !== "string" && "row" in item) {
          const row = item.parameters.map(byName).filter((p): p is ParameterSpec => !!p);
          return row.length ? [{ row: item.row, specs: row, off: new Set(row.filter((p) => off(p.name)).map((p) => p.name)) }] : [];
        }
        const spec = byName(typeof item === "string" ? item : item.parameter);
        const label = typeof item === "string" ? undefined : item.label;
        return spec ? [{ row: null, spec: label ? { ...spec, label } : spec, off: off(spec.name) }] : [];
      }),
    }));
  // An FFD's lattice size and points are moved in the viewport, not typed: not in the panel; nor is
  // the mod context, fixed when the modifier was added (whose box then stands for the extent).
  const context = !!(s as { context?: unknown }).context;
  const rest = specs.filter(
    (p) => !placed.has(p.name) && (p.kind as string) !== "context" && !(context && p.name === "extent") && !(s.type === "ffd" && (p.name === "size" || p.name === "points")),
  );
  if (rest.length) out.push({ group: "Stored with the modifier", collapsed: false, entries: rest.map((spec) => ({ row: null, spec })) });
  return out.filter((g) => g.entries.length);
});
const open = ref(true);
/** Groups that start closed and were opened, by modifier type and group: they stay open from one object to the next. */
const opened = ref(new Set<string>());
const groupOpen = (g: { group: string; collapsed: boolean }) => !g.collapsed || opened.value.has(`${settings.value?.type}/${g.group}`);
function toggleGroup(g: { group: string }) {
  const key = `${settings.value?.type}/${g.group}`;
  const next = new Set(opened.value);
  if (!next.delete(key)) next.add(key);
  opened.value = next;
}
/** Lights and cameras have no modifier stack here. */
const isLight = computed(() => {
  void stackVersion.value;
  const object = node.value && model.doc.nodes[node.value.id]?.object;
  const kind = object ? model.doc.objects[object]?.base.kind : undefined;
  return kind === "light" || kind === "camera" || kind === "helper";
});

/** An Editable Poly base row or an Edit Poly modifier's: Max's poly rollouts (PolyPanel), for "base" or the modifier's id. */
const polyRow = computed(() => {
  void stackVersion.value;
  const r = row.value;
  if (!r || !node.value) return null;
  if (!r.base) return r.live !== null && ["editpoly", "polyselect"].includes(model.doc.modifiers[r.key]?.type ?? "") ? r.key : null;
  const object = model.doc.nodes[node.value.id]?.object;
  return object && model.doc.objects[object]?.base.kind === "poly" ? "base" : null;
});

/** An Editable Spline base row or an Edit Spline modifier's: Max's spline rollouts (SplinePanel), for "base" or the modifier's id. */
const splineRow = computed(() => {
  void stackVersion.value;
  const r = row.value;
  if (!r || !node.value) return null;
  if (!r.base) return r.live !== null && model.doc.modifiers[r.key]?.type === "editspline" ? r.key : null;
  const object = model.doc.nodes[node.value.id]?.object;
  return object && model.doc.objects[object]?.base.kind === "spline" ? "base" : null;
});
const choices = computed(() => {
  void stackVersion.value;
  return node.value ? choicesFor(node.value.id) : [];
});

// ── The stack's right-click menu ──
type Row = (typeof rows.value)[number];
/** A modifier the document holds (not the base, not a file's row the engine can't run). */
const isModifierRow = computed(() => !!row.value && !row.value.base && row.value.live !== null);
const topModifier = computed(() => rows.value.find((r) => !r.base && r.live !== null) ?? null);
/** Held by more than one object: Max shows it in italics. */
const instanced = (r: Row) => !r.base && r.live !== null && holdersOf(r.key) > 1;
const renaming = ref<string | null>(null);
function startRename() {
  if (row.value && isModifierRow.value) renaming.value = row.value.key;
}
function finishRename(r: Row, name: string) {
  if (renaming.value !== r.key || !node.value) return;
  renaming.value = null;
  renameModifier(node.value.id, r, name);
}
const vFocus = { mounted: (el: HTMLInputElement) => (el.focus(), el.select()) };

// ── Several objects selected: the Modifier List adds one shared modifier to all; the stack is what they all hold. ──
const many = computed(() => selectedItems.value.length > 1);
const manyIds = computed(() => selectedItems.value.map((n) => n.id));
const shared = computed(() => (many.value ? sharedModifiers(manyIds.value) : []));
const sharedPicked = ref<string | null>(null);
/**
 * What the list offers them all: what each one's own list offers (the shape modifiers only while every one is a shape),
 * less Unwrap UVW, whose layout belongs to one mesh.
 */
const sharedChoices = computed(() => {
  void stackVersion.value;
  if (!many.value) return [];
  const each = manyIds.value.map((id) => new Set(choicesFor(id).map((c) => c.key)));
  return modifierChoices.filter((c) => (c.key as string) !== "unwrap" && each.every((keys) => keys.has(c.key)));
});
const sharedRow = computed(() => shared.value.find((m) => m.id === sharedPicked.value) ?? shared.value[0] ?? null);
// Its gizmo shows in the views while it is picked, as Max's does with the objects selected.
watchEffect(() => (sharedGizmo.value = many.value ? (sharedRow.value?.id ?? null) : null));
onUnmounted(() => (sharedGizmo.value = null));
/** The picked shared modifier's settings the panel draws as fields (not its gizmo, box or steps). */
const sharedFields = computed(() => {
  void stackVersion.value;
  const r = sharedRow.value;
  const record = r ? model.doc.modifiers[r.id] : undefined;
  if (!r || !record) return [];
  const params = record.params as Record<string, unknown>;
  return modifierParameters[r.type as Modifier["type"]].parameters
    .filter((p) => ["number", "integer", "boolean", "choice", "vector3", "shape"].includes(p.kind as string))
    .map((p) => ({ spec: p, value: params[p.name] ?? p.default }));
});
function onSharedList(event: Event) {
  const select = event.target as HTMLSelectElement;
  const choice = modifierChoices.find((c) => c.key === select.value);
  select.value = "";
  if (choice) sharedPicked.value = addSharedModifier(manyIds.value, choice);
}

/** A Boolean modifier's row: its own rollouts (BooleanPanel). */
const booleanRow = computed(() => {
  void stackVersion.value;
  const r = row.value;
  return r && !r.base && r.live !== null && model.doc.modifiers[r.key]?.type === "boolean" ? r.key : null;
});

/** The sub-object levels Max lists under a modifier, for the selected document modifier's row. */
const levelsOf = (r: (typeof rows.value)[number]) => {
  if (r.base) {
    const object = node.value && model.doc.nodes[node.value.id]?.object;
    const kind = object ? model.doc.objects[object]?.base.kind : undefined;
    return kind === "poly" ? SUB_LEVELS.poly! : kind === "spline" ? SUB_LEVELS.spline! : [];
  }
  if (r.live === null) return [];
  const type = model.doc.modifiers[r.key]?.type;
  return (type && SUB_LEVELS[type]) || [];
};
/** A row's key as the levels name it: a modifier's id, or "base". */
const rowKey = (r: (typeof rows.value)[number]) => (r.base ? "base" : r.key);

/** Rows whose levels are shown (`<node>/<row key>`): folded by default, as Max's stack starts. */
const expanded = ref(new Set<string>());
const expandKey = (r: (typeof rows.value)[number]) => `${node.value?.id}/${rowKey(r)}`;
const isExpanded = (r: (typeof rows.value)[number]) => expanded.value.has(expandKey(r));
function toggleExpanded(r: (typeof rows.value)[number]) {
  const next = new Set(expanded.value);
  const key = expandKey(r);
  if (!next.delete(key)) next.add(key);
  expanded.value = next;
}
// Entering a level (a key, Ctrl+B, an operation) opens its row, as Max does.
watch(subObject, (s) => {
  if (!s) return;
  const key = `${s.node}/${s.modifier}`;
  if (!expanded.value.has(key)) expanded.value = new Set([...expanded.value, key]);
});

/** Dragging a modifier to another place in the stack, as in Max: the row being dragged and where it would land. */
const dragFrom = ref<number | null>(null);
const dropAt = ref<number | null>(null);
/** Only a scene object's modifier rows move (an opened file's stack and the base stay put). */
const movable = (r: (typeof rows.value)[number]) => !r.base && r.live !== null && !!node.value && !!model.doc.nodes[node.value.id];
const modifierCount = computed(() => rows.value.filter((r) => !r.base).length);
function onDragStart(event: DragEvent, k: number) {
  dragFrom.value = k;
  event.dataTransfer?.setData("text/plain", String(k));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}
/** Over a row: the gap above or below it, by which half the pointer is in; the base row only takes the gap above it. */
function onDragOver(event: DragEvent, k: number) {
  if (dragFrom.value === null) return;
  event.preventDefault();
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const below = event.clientY > box.top + box.height / 2;
  dropAt.value = Math.min(below ? k + 1 : k, modifierCount.value);
}
function onDrop(event: DragEvent) {
  event.preventDefault();
  const from = dragFrom.value;
  const gap = dropAt.value;
  dragFrom.value = dropAt.value = null;
  if (from === null || gap === null || !node.value) return;
  // A gap below the row's own place counts one less once the row is lifted out.
  moveModifier(node.value.id, from, gap > from ? gap - 1 : gap);
}
/** Alt+Up and Alt+Down move the selected modifier, for the keyboard. */
function onRowKey(event: KeyboardEvent, k: number) {
  if (!event.altKey || !node.value || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
  event.preventDefault();
  const to = k + (event.key === "ArrowUp" ? -1 : 1);
  if (to >= 0 && to < modifierCount.value) moveModifier(node.value.id, k, to);
}

/**
 * A row's sub-object mark, as Max draws it: the level's icon at the right of every row the selection
 * leaves (the row that makes it and each modifier above that carries it). Max's has no tooltip; this
 * one says how much is selected.
 */
const NOUNS: Record<string, [string, string]> = { vertex: ["vertex", "vertices"], edge: ["edge", "edges"], border: ["border edge", "border edges"], polygon: ["polygon", "polygons"], element: ["polygon", "polygons"] };
function markOf(r: (typeof rows.value)[number]) {
  const s = node.value ? selectionAt(node.value.id, r) : null;
  if (!s) return null;
  const [one, many] = NOUNS[s.level] ?? [s.level, s.level];
  const soft = s.soft ? `, and ${s.soft} more soft-selected ${s.soft === 1 ? "vertex" : "vertices"}` : "";
  return { level: s.level, title: s.count || s.soft ? `${s.count} ${s.count === 1 ? one : many} selected${soft}` : `${s.level[0]!.toUpperCase()}${s.level.slice(1)} level, nothing selected` };
}
/** Each row's mark, read once per stack edit (the selection is copied out of the engine). */
const marks = computed(() => {
  void stackVersion.value;
  return new Map(rows.value.map((r) => [r.key, markOf(r)]));
});

const levelOn = (r: (typeof rows.value)[number], level: string) =>
  subObject.value?.modifier === rowKey(r) && subObject.value?.level === level;

function onModifierList(event: Event) {
  const select = event.target as HTMLSelectElement;
  const choice = modifierChoices.find((c) => c.key === select.value);
  select.value = "";
  if (choice && node.value) addModifier(node.value.id, choice);
}

function change(spec: ParameterSpec, value: unknown) {
  // Another built-in section starts at its own size in the scene's unit, as a new Sweep does (sweepSections.ts).
  if (settings.value?.type === "sweep" && spec.name === "section" && !(settings.value as Record<string, unknown>).customSection) {
    const s = settings.value;
    if (node.value && row.value) update(node.value.id, row.value, { ...s, section: value, sectionSize: sweepSectionSize(String(value), model.doc) } as Modifier);
    return;
  }
  setSetting(spec.name, value);
}

/** A Sweep's built-in section: its own settings, as Max's Sweep lists them under the section (Bar's Length, Width …). */
const sweepSection = computed(() => {
  const s = settings.value as Record<string, unknown> | null;
  if (s?.type !== "sweep" || s.customSection) return null;
  const name = String(s.section ?? "angle");
  const section = SWEEP_SECTIONS[name];
  if (!section) return null;
  // Without its own settings it is drawn at Max's numbers in the scene's unit (an older Sweep): shown as drawn.
  const values = (s.sectionSize as Record<string, unknown> | null | undefined) ?? sweepSectionAsDrawn(name);
  return { label: section.label, parameters: section.parameters, values };
});
function setSectionSize(name: string, value: unknown) {
  const section = sweepSection.value;
  if (section) setSetting("sectionSize", { ...section.values, [name]: value });
}
/** A setting by name, those outside the panel's spinners included (Loft's shapes). */
function setSetting(name: string, value: unknown) {
  const s = settings.value;
  if (!node.value || !row.value || !s) return;
  update(node.value.id, row.value, { ...s, [name]: value } as Modifier);
}
</script>

<template>
  <div class="overflow-y-auto">
    <p v-if="!selectedItems.length" class="px-4 py-6 text-muted">
      Select an object to see its modifier stack.
    </p>
    <template v-else-if="many">
      <h2 class="border-b border-rule px-3 py-2.5 text-[13px] font-semibold">{{ selectedItems.length }} Objects Selected</h2>
      <select
        class="mx-3 mt-3 h-7 w-[calc(100%-1.5rem)] rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover"
        aria-label="Modifier List"
        title="Adds one modifier to every selected object, an instance they share: a change to its settings changes them all"
        @change="onSharedList"
      >
        <option value="">Modifier List</option>
        <option v-for="c in sharedChoices" :key="c.key" :value="c.key">{{ c.label }}</option>
      </select>
      <ul class="mx-3 mt-2 grid gap-px rounded-[3px] border border-rule bg-sunken p-1" aria-label="Modifiers they share">
        <li
          v-for="m in shared"
          :key="m.id"
          class="flex h-6 cursor-default items-center gap-1.5 rounded-[2px] px-1.5 italic"
          :class="sharedRow?.id === m.id ? 'bg-sodium/90 text-sunken' : 'hover:bg-hover'"
          @click="sharedPicked = m.id"
        >
          <button type="button" class="shrink-0" :title="m.enabled ? 'Turn off' : 'Turn on'" @click.stop="setSharedEnabled(m.id, !m.enabled)">
            <Lightbulb v-if="m.enabled" class="size-3.5" /><LightbulbOff v-else class="size-3.5" />
          </button>
          <span class="min-w-0 flex-1 truncate">{{ m.label }}</span>
        </li>
        <li v-if="!shared.length" class="px-1.5 py-1 text-muted">No modifier is on all of them. One from the list goes on each, shared.</li>
      </ul>
      <div v-if="sharedRow" class="mx-3 mt-1 flex justify-end">
        <button type="button" class="flex h-6 items-center gap-1 rounded-[3px] px-1.5 text-muted hover:bg-hover hover:text-ink" :title="`Delete ${sharedRow.label} from every selected object`" @click="removeSharedModifier(manyIds, sharedRow.id)">
          <Trash class="size-3.5" /> Delete
        </button>
      </div>
      <div v-if="sharedRow" class="grid gap-1.5 px-3 py-3">
        <ParameterField v-for="f in sharedFields" :key="f.spec.name" :spec="f.spec" :value="f.value" :scale="scale" @change="setSharedSetting(sharedRow.id, f.spec.name, $event)" />
      </div>
    </template>
    <p v-else-if="!node" class="px-4 py-6">{{ selectedItems.length }} Objects Selected</p>

    <template v-else>
      <div class="border-b border-rule px-3 py-2.5">
        <nav v-if="way.length" class="-mx-1 mb-1 flex flex-wrap items-center text-muted" aria-label="What it is in">
          <template v-for="(w, k) in way" :key="k">
            <button type="button" class="max-w-32 truncate rounded-[3px] px-1 hover:bg-hover hover:text-ink" :title="k ? `Back to ${w.name}, as one${k === way.length - 1 ? ' (Escape)' : ''}` : `Back to ${w.name}, the scene open here`" @click="w.back">{{ w.name }}</button>
            <ChevronRight class="size-3 shrink-0 text-faint" aria-hidden="true" />
          </template>
        </nav>
        <div class="flex items-center gap-2">
          <span
            class="size-3.5 shrink-0 rounded-[2px]"
            :style="{ background: node.color }"
            aria-hidden="true"
          />
          <h2 class="min-w-0 truncate text-[13px] font-semibold" :title="title">
            {{ title }}
          </h2>
        </div>
      </div>

      <InsidePanel v-if="isInside(node.id)" :id="node.id" />
      <div v-else-if="!made" class="px-3 py-3 text-muted">
        {{ node.max?.object?.class ?? "This object" }} has no geometry to modify.
      </div>

      <template v-else>
        <select
          v-if="!isLight"
          class="mx-3 mt-3 h-7 w-[calc(100%-1.5rem)] rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover"
          aria-label="Modifier List"
          @change="onModifierList"
        >
          <option value="">Modifier List</option>
          <option v-for="c in choices" :key="c.key" :value="c.key">{{ c.label }}</option>
        </select>
        <ContextMenu>
        <ContextMenuTrigger as-child>
        <ul
          class="mx-3 mt-2 overflow-hidden rounded-[3px] border border-rule bg-sunken"
          role="listbox"
          aria-label="Modifier stack"
        >
          <template v-for="(r, k) in rows" :key="r.key">
            <li
              role="option"
              :aria-selected="k === rowIndex"
              :tabindex="k === rowIndex ? 0 : -1"
              class="relative flex h-7 cursor-default items-center gap-1 border-l-2 pr-2 focus-visible:outline-1 focus-visible:outline-sodium"
              :class="[
                k === rowIndex ? 'border-sodium bg-hover' : 'border-transparent hover:bg-raised',
                r.base ? 'border-t border-t-rule' : '',
                dragFrom === k ? 'opacity-50' : '',
              ]"
              :draggable="movable(r)"
              :title="movable(r) ? 'Drag to move it in the stack (Alt+Up, Alt+Down)' : undefined"
              @click="selectRow(node.id, k)"
              @contextmenu="selectRow(node.id, k)"
              @keydown="onRowKey($event, k)"
              @dragstart="onDragStart($event, k)"
              @dragover="onDragOver($event, k)"
              @drop="onDrop"
              @dragend="dragFrom = dropAt = null"
            >
              <span v-if="dropAt === k && dragFrom !== null" class="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-sodium" aria-hidden="true" />
              <button
                v-if="levelsOf(r).length"
                type="button"
                class="grid size-5 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-panel hover:text-ink"
                :aria-expanded="isExpanded(r)"
                :title="isExpanded(r) ? 'Hide its sub-object levels' : 'Show its sub-object levels'"
                @click.stop="toggleExpanded(r)"
              >
                <ChevronDown v-if="isExpanded(r)" class="size-3.5" aria-hidden="true" />
                <ChevronRight v-else class="size-3.5" aria-hidden="true" />
                <span class="sr-only">{{ isExpanded(r) ? 'Collapse' : 'Expand' }} {{ r.label }}</span>
              </button>
              <span v-else class="w-5 shrink-0" />
              <button
                v-if="!r.base"
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-[3px] hover:bg-panel disabled:cursor-default"
                :disabled="r.live === null"
                :title="r.live === null ? (r.note ?? '') : enabled(r) ? 'Turn off' : 'Turn on'"
                @click.stop="setEnabled(node.id, r, !enabled(r))"
              >
                <Lightbulb v-if="enabled(r)" class="size-3.5 text-sodium" aria-hidden="true" />
                <LightbulbOff v-else class="size-3.5 text-faint" aria-hidden="true" />
                <span class="sr-only">{{ enabled(r) ? "On" : "Off" }}</span>
              </button>
              <span v-else class="w-1.5" />
              <input
                v-if="renaming === r.key"
                v-focus
                class="h-5 min-w-0 flex-1 rounded-[2px] border border-sodium/70 bg-sunken px-1 outline-none"
                :value="r.label"
                aria-label="Modifier name"
                @click.stop
                @keydown.enter="finishRename(r, ($event.target as HTMLInputElement).value)"
                @keydown.esc="renaming = null"
                @blur="finishRename(r, ($event.target as HTMLInputElement).value)"
              />
              <span
                v-else
                class="min-w-0 truncate"
                :class="[r.inBase || (r.live === null && !r.base) ? 'text-muted' : '', instanced(r) ? 'italic' : '']"
                :title="instanced(r) ? `Instanced: ${holdersOf(r.key)} objects hold this ${r.label}; a change changes them all (Make Unique gives this one its own)` : undefined"
                >{{ r.label }}</span
              >
              <span v-if="r.inBase" class="ml-auto shrink-0 text-faint">in base</span>
              <span v-else-if="marks.get(r.key)" class="ml-auto shrink-0 text-ink" :title="marks.get(r.key)!.title">
                <LevelIcon :level="marks.get(r.key)!.level" class="size-3.5" />
                <span class="sr-only">{{ marks.get(r.key)!.title }}</span>
              </span>
            </li>
            <li
              v-for="l in isExpanded(r) ? levelsOf(r) : []"
              :key="`${r.key}-${l.id}`"
              role="option"
              :aria-selected="levelOn(r, l.id)"
              class="flex h-6 cursor-default items-center gap-1.5 border-l-2 pr-2 pl-9"
              :class="
                levelOn(r, l.id)
                  ? 'border-sodium bg-sodium/90 text-sunken'
                  : 'border-transparent hover:bg-raised'
              "
              :title="
                l.editable ? '' : (l.note ?? 'Shown in the views; editing it waits on the modifier engine')
              "
              @click="setSubObject(node.id, rowKey(r), l.id, $event.ctrlKey || $event.metaKey ? ($event.shiftKey ? 'enclosed' : 'touching') : null)"
            >
              {{ l.label }}
            </li>
          </template>
        </ul>
        </ContextMenuTrigger>
        <!-- Max's stack menu, for the row right-clicked (it is selected first). -->
        <ContextMenuContent class="min-w-48 text-[12px]">
          <ContextMenuItem class="text-[12px]" :disabled="!isModifierRow" @select="startRename">Rename</ContextMenuItem>
          <ContextMenuItem class="text-[12px]" :disabled="!isModifierRow" @select="removeModifier(node.id)">Delete</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem class="text-[12px]" :disabled="!isModifierRow" @select="cutModifier(node.id, row!)">Cut</ContextMenuItem>
          <ContextMenuItem class="text-[12px]" :disabled="!isModifierRow" @select="copyModifier(node.id, row!)">Copy</ContextMenuItem>
          <ContextMenuItem class="text-[12px]" :disabled="!modifierClipboard || isLight" @select="pasteModifier(node.id, false)">Paste</ContextMenuItem>
          <ContextMenuItem class="text-[12px]" :disabled="!modifierClipboard || isLight" @select="pasteModifier(node.id, true)">Paste Instanced</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem class="text-[12px]" :disabled="!row || !instanced(row)" @select="makeUnique(node.id, row!)">Make Unique</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem class="text-[12px]" :disabled="!isModifierRow" @select="collapseTo(node.id, row!)">Collapse To</ContextMenuItem>
          <ContextMenuItem class="text-[12px]" :disabled="!topModifier" @select="collapseTo(node.id, topModifier!)">Collapse All</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem class="text-[12px]" :disabled="!isModifierRow" @select="setEnabled(node.id, row!, true)">On</ContextMenuItem>
          <ContextMenuItem class="text-[12px]" :disabled="!isModifierRow" @select="setEnabled(node.id, row!, false)">Off</ContextMenuItem>
        </ContextMenuContent>
        </ContextMenu>
        <div class="mx-3 mt-2 flex items-center justify-between">
          <label class="flex items-center gap-2 text-muted">
            <input
              type="checkbox"
              class="size-3.5 accent-sodium"
              :checked="showEndResult"
              @change="setShowEndResult(($event.target as HTMLInputElement).checked)"
            />
            Show end result
          </label>
          <button
            v-if="row && instanced(row)"
            type="button"
            class="ml-auto h-6 rounded-[3px] px-1.5 text-muted hover:bg-hover hover:text-ink"
            :title="`This ${row.label} is shared by ${holdersOf(row.key)} objects: give this one its own copy`"
            @click="makeUnique(node.id, row)"
          >
            Make Unique
          </button>
          <button
            type="button"
            class="grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
            :disabled="row?.live == null"
            title="Remove modifier from the stack"
            @click="removeModifier(node.id)"
          >
            <Trash class="size-3.5" aria-hidden="true" />
            <span class="sr-only">Remove modifier from the stack</span>
          </button>
        </div>

        <div v-if="row && !row.base && row.live !== null && model.doc.modifiers[row.key]?.type === 'unwrap'" class="mx-3 mt-3">
          <button type="button" class="h-7 w-full rounded-[3px] border border-rule bg-raised hover:bg-hover" @click="uvEditorOpen = true">Open UV Editor...</button>
        </div>
        <PolyPanel v-if="polyRow" :node="node.id" :modifier="polyRow" :error="rowError" class="mt-3" />
        <SplinePanel v-else-if="splineRow" :node="node.id" :modifier="splineRow" :error="rowError" class="mt-3" />
        <BooleanPanel v-else-if="booleanRow" :modifier="booleanRow" :error="rowError" :operand-notes="rowOperandNotes" class="mt-3" />
        <section v-else-if="row" class="mt-3 border-t border-rule">
          <div class="flex items-center" :class="placesScene && 'pr-3'">
            <button
              type="button"
              class="flex h-8 min-w-0 flex-1 items-center gap-1.5 px-3 font-semibold hover:bg-raised"
              :aria-expanded="open"
              @click="open = !open"
            >
              <ChevronDown
                class="size-3.5 shrink-0 text-muted transition-transform"
                :class="open ? '' : '-rotate-90'"
                aria-hidden="true"
              />
              <SceneTitle v-if="placesScene" :file="placesScene" />
              <template v-else>{{ row.base ? row.label : "Parameters" }}</template>
            </button>
            <OpenScene v-if="placesScene" :file="placesScene" />
          </div>
          <div v-if="open" class="px-3 pb-4">
            <!-- A modifier's error and note are said below its settings: above them, one that came or went as a setting
                 changed moved every control under the pointer (Smart Bevel's Safe Width Limit). -->
            <p v-if="rowError && !settings" class="mb-2 text-danger">{{ rowError }}</p>
            <template v-if="settings">
              <LoftShapes v-if="(settings.type as string) === 'loft'" class="mb-3" :value="(settings as Record<string, unknown>).shapes" @change="setSetting('shapes', $event)" />
              <div v-for="g in groups" :key="g.group" class="mt-2 first:mt-0">
                <button
                  v-if="g.collapsed"
                  type="button"
                  class="mb-1.5 flex w-full items-center gap-1 text-left text-faint hover:text-muted"
                  :aria-expanded="groupOpen(g)"
                  @click="toggleGroup(g)"
                >
                  <ChevronDown class="size-3 transition-transform" :class="groupOpen(g) ? '' : '-rotate-90'" aria-hidden="true" />
                  {{ g.group }}
                </button>
                <h3
                  v-else-if="g.entries.length > 1 || g.entries[0]!.row !== null || g.entries[0]!.spec.label !== g.group"
                  class="mb-1.5 text-faint"
                >
                  {{ g.group }}
                </h3>
                <div v-if="groupOpen(g)" class="grid gap-1.5">
                  <template v-for="e in g.entries" :key="e.row ?? e.spec.name">
                    <ParameterField
                      v-if="e.row === null"
                      :spec="e.spec"
                      :disabled="e.off"
                      :value="(settings as Record<string, unknown>)[e.spec.name] ?? e.spec.default"
                      :scale="scale"
                      @change="change(e.spec, $event)"
                    />
                    <div v-else class="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2">
                      <span class="truncate text-muted" :class="e.off.size === e.specs.length && 'opacity-40'">{{ e.row }}</span>
                      <div class="grid gap-1" :style="{ gridTemplateColumns: `repeat(${e.specs.length}, minmax(0, 1fr))` }">
                        <ParameterField
                          v-for="p in e.specs"
                          :key="p.name"
                          bare
                          :spec="p"
                          :disabled="e.off.has(p.name)"
                          :value="(settings as Record<string, unknown>)[p.name] ?? p.default"
                          :scale="scale"
                          @change="change(p, $event)"
                        />
                      </div>
                    </div>
                  </template>
                </div>
              </div>
              <div v-if="sweepSection" class="grid gap-1.5">
                <h3 class="mb-0.5 text-faint">{{ sweepSection.label }} Parameters</h3>
                <ParameterField v-for="p in sweepSection.parameters" :key="p.name" :spec="p" :value="sweepSection.values[p.name] ?? p.default" :scale="scale" @change="setSectionSize(p.name, $event)" />
              </div>
              <p v-if="!groups.length" class="text-muted">
                {{ modifierParameters[settings.type].label }} has no settings to change here.
              </p>
              <p v-if="rowError" class="mt-3 text-danger">{{ rowError }}</p>
              <p v-else-if="rowNote" class="mt-3 text-muted">{{ rowNote[0]!.toUpperCase() + rowNote.slice(1) }}</p>
            </template>
            <PlacedScene v-else-if="placesScene" :id="node.id" class="mt-1" />
            <!-- A plugin's object type lays out its own settings (a simulator's sources, air and droplets). -->
            <component :is="objectPanels.get(base.spec.type)" v-else-if="base && objectPanels.has(base.spec.type)" :node-id="node.id" />
            <div v-else-if="base" class="grid gap-1.5">
              <template v-for="p in baseShown" :key="p.name">
                <!-- A Volume Grid's Grid: the grids its file holds, from the file's header (V-Ray's Volume Grid lists its channels so). -->
                <label v-if="gridBase && p.name === 'grid' && fileGrids && 'grids' in fileGrids" class="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2" :title="p.hint">
                  <span class="truncate text-muted">{{ p.label }}</span>
                  <select
                    class="h-6 w-full min-w-0 rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover"
                    :aria-label="p.label"
                    :value="gridValue"
                    @change="updateBase(node.id, 'grid', ($event.target as HTMLSelectElement).value as never)"
                  >
                    <option v-for="g in fileGrids.grids" :key="g.name" :value="g.name" :disabled="!g.density">
                      {{ g.name }} ({{ g.valueType }}{{ g.activeVoxels !== null ? `, ${g.activeVoxels.toLocaleString()} voxels` : "" }}){{ g.density ? "" : ": not a density" }}
                    </option>
                    <option v-if="!fileGrids.grids.some((g) => g.name === gridValue)" :value="gridValue">{{ gridValue }} (not in this file)</option>
                  </select>
                </label>
                <ParameterField
                  v-else
                  :spec="p"
                  :disabled="baseOff(p.name)"
                  :value="base.params[p.name] ?? p.default"
                  :scale="scale"
                  :node="node.id"
                  @change="updateBase(node.id, p.name, $event as never)"
                />
              </template>
              <CablePanel v-if="base.spec.type === CABLE" :id="node.id" :key="node.id" />
              <p v-if="volumeNote" class="mt-1 text-danger">{{ volumeNote }}</p>
              <!-- The file the time slider's frame shows (a sequence's), as V-Ray's Volume Grid names the frame it loaded. -->
              <p v-else-if="gridBase && fileGrids && 'framePath' in fileGrids" class="mt-1 break-all text-faint">Shows {{ fileGrids.framePath }}</p>
              <pre v-if="cookStats.get(node.id)" class="mt-1 whitespace-pre-wrap font-[inherit] text-faint">{{ cookStats.get(node.id) }}</pre>
              <p v-if="objectNotes.get(node.id)" class="mt-1 text-faint" role="status">{{ objectNotes.get(node.id) }}</p>
            </div>
            <div v-else-if="row.base && graphBase" class="grid gap-2">
              <p class="text-muted">Made by operators wired together, as in Houdini or Blender's geometry nodes. The modifiers above work on what it makes.</p>
              <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised text-[12px] hover:bg-hover" @click="graphEditorOpen = true">Open the Geometry Graph Editor</button>
            </div>
            <p v-else-if="row.base" class="text-muted">
              {{ row.note ?? (levelsOf(row).length ? "Pick a level above (1 to 5), then click parts in the views (Ctrl adds) and move, rotate or scale them. Editing operations come next." : "Editing this base object comes in a later slice.") }}
            </p>
            <p v-else class="text-muted">{{ row.note }}</p>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>
