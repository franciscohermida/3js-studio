<script setup lang="ts">
// The Scene Explorer, docked left as in Max's default workspace: the scene by layer (Max's Layer
// Explorer) or by hierarchy, with the selection kept in step both ways. From Blender's outliner:
// a filter box, the eye and freeze toggles on every row, a count of objects sharing one object
// (instances), and drag and drop: a row dropped on a layer moves to it, on a node links under it
// (into a group, when it is a group head), on the empty space below unlinks. Under a placed scene, folded
// until asked for (but where something is linked to it, which its row holds too), the objects inside it that it offers: picked and hidden from here as from the views, and not this scene's to rename or move.
import {
  DEFAULT_LAYER,
  type Id,
  INSIDE,
  isFrozen,
  isPickable,
  pickTarget,
  type SceneNode,
} from "@3js-studio/scene";
import {
  Box,
  Camera,
  ChevronRight,
  Lightbulb,
  Package,
  Eye,
  EyeOff,
  FolderPlus,
  Layers,
  ListTree,
  PanelLeftClose,
  Snowflake,
  SquareDashed,
  Star,
} from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";

import {
  linkTo,
  moveToLayer,
  newLayer,
  renameLayer,
  renameNode,
  setCurrentLayer,
  setLayerFlag,
  setNodeFlag,
  deleteLayer,
} from "../lib/organise.ts";
import { placedVersion } from "../lib/generatorTypes.ts";
import { changeInside, heldByInput, hiddenBy, type Inside, insideHidden, insideOf, insideVersion, isInside, objectsInside, openInside, pickInside, plainly, sayInside, unopenable } from "../lib/inside.ts";
import { explorerFocus, explorerOpen } from "../lib/panels.ts";
import { sceneAddress, sceneFileOf } from "../lib/placedPanel.ts";
import { openBeside } from "../lib/program/window.ts";
import { actions, model, selected, selection, treeVersion } from "../lib/studio.ts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu/index.ts";
import { ScrollArea } from "./ui/scroll-area/index.ts";

type Row =
  | {
      kind: "layer";
      id: Id;
      depth: number;
      name: string;
      hidden: boolean;
      frozen: boolean;
      current: boolean;
      count: number;
      open: boolean;
      hasChildren: boolean;
    }
  | {
      kind: "node";
      id: Id;
      depth: number;
      node: SceneNode;
      frozen: boolean;
      shared: number;
      open: boolean;
      hasChildren: boolean;
    }
  | {
      kind: "inside";
      id: string;
      depth: number;
      name: string;
      at: Inside;
      hidden: boolean;
      open: boolean;
      hasChildren: boolean;
    };

const mode = ref<"layers" | "hierarchy">("layers");
const filter = ref("");
const collapsed = ref(new Set<Id>());
const editing = ref<Id | null>(null);
const search = ref<HTMLInputElement | null>(null);

watch(explorerFocus, async () => {
  await nextTick();
  search.value?.focus();
  search.value?.select();
});

/** The placed scenes whose objects inside are shown: theirs start folded, where a node's children start open. */
const unfolded = ref(new Set<string>());
const toggleOpen = (row: Row) => {
  const [shut, shown] = [new Set(collapsed.value), new Set(unfolded.value)];
  if (row.open) shut.add(row.id), shown.delete(row.id);
  else shut.delete(row.id), shown.add(row.id);
  collapsed.value = shut;
  unfolded.value = shown;
};
// One picked in the views shows here too.
watch(selected, (ids) => {
  const around = ids.filter(isInside).flatMap((id) => id.split(INSIDE).slice(0, -1).map((_, k, all) => all.slice(0, k + 1).join(INSIDE)));
  if (around.every((id) => unfolded.value.has(id))) return;
  unfolded.value = new Set([...unfolded.value, ...around]);
  collapsed.value = new Set([...collapsed.value].filter((id) => !around.includes(id)));
});

const rows = computed<Row[]>(() => {
  void treeVersion.value;
  void placedVersion.value;
  const doc = model.doc;
  const nodes = Object.values(doc.nodes);
  const children = new Map<Id | null, SceneNode[]>();
  for (const n of nodes) {
    const list = children.get(n.parent) ?? [];
    list.push(n);
    children.set(n.parent, list);
  }
  const users = new Map<Id, number>();
  for (const n of nodes) if (n.object) users.set(n.object, (users.get(n.object) ?? 0) + 1);
  const needle = filter.value.trim().toLowerCase();
  /** Whether a node places a scene with objects inside to pick. They are listed only where they show, or are looked through. */
  const holds = (n: SceneNode): boolean => !!n.object && doc.objects[n.object]?.base.kind === "scene" && !unopenable(n.id);
  const named = (o: Inside) => o.exposed.name.toLowerCase().includes(needle);
  const matches = (n: SceneNode): boolean =>
    !needle || n.name.toLowerCase().includes(needle) || (children.get(n.id) ?? []).some(matches) || (holds(n) && objectsInside(n.id).some(named));

  const out: Row[] = [];
  const addNode = (n: SceneNode, depth: number, sameLayer: boolean) => {
    if (!matches(n)) return;
    const kids = (children.get(n.id) ?? []).filter((c) => !sameLayer || c.layer === n.layer);
    const inside = holds(n);
    const open = (inside && !kids.length ? unfolded.value.has(n.id) : !collapsed.value.has(n.id)) || !!needle;
    out.push({
      kind: "node",
      id: n.id,
      depth,
      node: n,
      frozen: isFrozen(doc, n),
      shared: n.object ? (users.get(n.object) ?? 1) : 1,
      open,
      hasChildren: kids.length > 0 || inside,
    });
    if (open && inside) addInside(objectsInside(n.id), depth + 1);
    if (open) for (const c of kids.sort(byName)) addNode(c, depth + 1, sameLayer);
  };
  /** The objects inside a placed scene, each under what it is in, in the order its scene lists them. */
  const addInside = (list: Inside[], depth: number) => {
    void insideVersion.value;
    const around = (id: string) => id.slice(0, id.lastIndexOf(INSIDE));
    const holding = new Set(list.map((o) => around(o.id)));
    const found = needle ? list.filter(named).map((o) => o.id) : [];
    const first = list[0]?.id.split(INSIDE).length ?? 0;
    const shown = new Set<string>();
    for (const o of list) {
      const up = around(o.id);
      if (needle ? !found.some((id) => id === o.id || id.startsWith(o.id + INSIDE)) : isInside(up) && !(shown.has(up) && unfolded.value.has(up))) continue;
      shown.add(o.id);
      out.push({ kind: "inside", id: o.id, depth: depth + o.id.split(INSIDE).length - first, name: o.exposed.name, at: o, hidden: insideHidden(o), open: unfolded.value.has(o.id) || !!needle, hasChildren: holding.has(o.id) });
    }
  };
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, undefined, { numeric: true });

  if (mode.value === "hierarchy") {
    for (const n of (children.get(null) ?? []).sort(byName)) addNode(n, 0, false);
    return out;
  }
  const layers = Object.values(doc.layers);
  const addLayer = (id: Id, depth: number) => {
    const layer = doc.layers[id]!;
    const sub = layers.filter((l) => l.parent === id);
    // A layer's nodes: those on it whose parent is on another layer (or none) start its tree.
    const tops = nodes
      .filter((n) => n.layer === id && (!n.parent || doc.nodes[n.parent]?.layer !== id))
      .filter(matches)
      .sort(byName);
    if (needle && !tops.length && !sub.length) return;
    const open = !collapsed.value.has(id) || !!needle;
    out.push({
      kind: "layer",
      id,
      depth,
      name: layer.name,
      hidden: layer.hidden,
      frozen: layer.frozen,
      current: doc.currentLayer === id,
      count: nodes.filter((n) => n.layer === id).length,
      open,
      hasChildren: tops.length + sub.length > 0,
    });
    if (!open) return;
    for (const l of sub) addLayer(l.id, depth + 1);
    for (const n of tops) addNode(n, depth + 1, true);
  };
  for (const l of layers.filter((l) => !l.parent || !doc.layers[l.parent])) addLayer(l.id, 0);
  return out;
});

const selectedSet = computed(() => new Set(selected.value));

// A long list keeps only the rows in sight in the page, a row being 24 pixels: thousands of objects would otherwise
// redraw thousands of rows on every change.
const ROW = 24;
const scrollTop = ref(0);
const listHeight = ref(800);
function onListScroll(event: Event) {
  const target = event.target as HTMLElement;
  scrollTop.value = target.scrollTop;
  listHeight.value = target.clientHeight;
}
const shown = computed(() => {
  const all = rows.value;
  if (all.length <= 200) return { rows: all, above: 0, below: 0 };
  const first = Math.max(0, Math.floor(scrollTop.value / ROW) - 20);
  const last = Math.min(all.length, Math.ceil((scrollTop.value + listHeight.value) / ROW) + 20);
  return { rows: all.slice(first, last), above: first * ROW, below: (all.length - last) * ROW };
});
/** A member of a selected closed group: shown as part of the selection. */
const inSelectedGroup = (id: Id) => {
  const target = pickTarget(model.doc, id);
  return target !== id && selectedSet.value.has(target);
};
let anchor: Id | null = null;

function click(row: Row, event: MouseEvent) {
  if (row.kind === "layer") {
    // Max: clicking a layer selects what is on it.
    if (event.detail > 1) return;
    selection.set([
      ...new Set(
        Object.values(model.doc.nodes)
          .filter((n) => n.layer === row.id && isPickable(model.doc, n))
          .map((n) => pickTarget(model.doc, n.id)),
      ),
    ]);
    return;
  }
  if (row.kind === "inside") {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) pickInside(row.id);
    else if (selection.has(row.id)) selection.remove([row.id]);
    else {
      openInside(row.id.slice(0, row.id.lastIndexOf(INSIDE)));
      selection.add([row.id]);
    }
    return;
  }
  // A member of a closed group picks the group, as a click in the views does.
  const target = pickTarget(model.doc, row.id);
  if (event.ctrlKey || event.metaKey) {
    if (selection.has(target)) selection.remove([target]);
    else selection.add([target]);
  } else if (event.shiftKey && anchor) {
    const ids = rows.value.filter((r) => r.kind === "node").map((r) => r.id);
    const [a, b] = [ids.indexOf(anchor), ids.indexOf(row.id)].sort((x, y) => x - y) as [
      number,
      number,
    ];
    if (a >= 0)
      selection.set([...new Set(ids.slice(a, b + 1).map((id) => pickTarget(model.doc, id)))]);
  } else selection.set([target]);
  anchor = row.id;
}

function finishRename(row: Row, event: Event) {
  const name = (event.target as HTMLInputElement).value.trim();
  editing.value = null;
  if (!name) return;
  if (row.kind === "layer" && name !== row.name) renameLayer(row.id, name);
  if (row.kind === "node" && name !== row.node.name) renameNode(row.id, name);
}

function startRename(row: Row) {
  // One inside a placed scene is named by that scene.
  if (row.kind === "inside") return;
  const { id } = row;
  editing.value = id;
  void nextTick(() => document.querySelector<HTMLInputElement>(`[data-rename="${id}"]`)?.select());
}

const isHidden = (row: Row) => (row.kind === "node" ? !!row.node.hidden : row.hidden);
/** Why one inside can't be shown or hidden from here, or null. */
const eyeHeld = (row: Row) => {
  const at = row.kind === "inside" ? insideOf(row.id) : null;
  const by = at && row.kind === "inside" && row.hidden ? hiddenBy(at) : null;
  return at && (plainly(heldByInput(at, "hidden")) ?? (by ? `Hidden by ${by}` : null));
};
function toggleHidden(row: Row) {
  if (row.kind === "layer") return setLayerFlag(row.id, "hidden", !row.hidden);
  if (row.kind === "node") return setNodeFlag(row.id, "hidden", !row.node.hidden);
  try {
    changeInside(row.id, { hidden: !row.hidden });
  } catch (error) {
    sayInside(error instanceof Error ? error.message : String(error));
  }
}
/** Where a placed scene's own file opens, for one whose file is here. */
const opens = (row: Row) => {
  const file = row.kind === "layer" ? null : sceneFileOf(row.id);
  return file ? sceneAddress(file) : undefined;
};
const openScene = (row: Row) => void openBeside(opens(row)!);
/** A right click on a row that isn't selected selects it. */
function menuFor(row: Row) {
  if (row.kind === "layer") return;
  const id = row.kind === "inside" ? row.id : pickTarget(model.doc, row.id);
  if (selectedSet.value.has(id)) return;
  if (row.kind === "inside") pickInside(id);
  else selection.set([id]);
}

// Drag and drop.
const dragging = ref<Id[] | null>(null);
const over = ref<Id | "root" | null>(null);

function dragStart(row: Row, event: DragEvent) {
  if (row.kind !== "node") return event.preventDefault();
  const ids = selectedSet.value.has(row.id) ? [...selected.value] : [row.id];
  dragging.value = ids;
  event.dataTransfer?.setData("text/plain", ids.join(","));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function drop(target: Row | "root") {
  const ids = dragging.value;
  dragging.value = null;
  over.value = null;
  if (!ids?.length) return;
  if (target !== "root" && target.kind === "inside") return;
  if (target === "root") return linkTo(null, ids);
  if (target.kind === "layer") return moveToLayer(target.id, ids);
  linkTo(target.id, ids);
}

const rowLabel = (row: Row) =>
  row.kind !== "node" ? row.name : row.node.group ? `[${row.node.name}]` : row.node.name;

/** Lights, cameras and placed scenes get their own icons in the list, as Max's Scene Explorer shows each kind's. */
const nodeOf = (row: Exclude<Row, { kind: "layer" }>) => (row.kind === "node" ? row.node : row.at.node);
const kindOf = (row: Exclude<Row, { kind: "layer" }>) => {
  const { object } = nodeOf(row);
  return object ? (row.kind === "node" ? model.doc : row.at.doc).objects[object]?.base.kind : undefined;
};
</script>

<template>
  <aside class="flex min-h-0 flex-col border-r border-rule bg-panel" aria-label="Scene Explorer">
    <div class="flex items-center gap-1 border-b border-rule px-2 py-1.5">
      <h2 class="mr-auto font-semibold">Scene Explorer</h2>
      <button
        type="button"
        class="grid size-6 place-items-center rounded-[3px]"
        :class="
          mode === 'layers' ? 'bg-hover text-sodium' : 'text-muted hover:bg-hover hover:text-ink'
        "
        title="Sort by Layer"
        :aria-pressed="mode === 'layers'"
        @click="mode = 'layers'"
      >
        <Layers class="size-3.5" aria-hidden="true" /><span class="sr-only">Sort by Layer</span>
      </button>
      <button
        type="button"
        class="grid size-6 place-items-center rounded-[3px]"
        :class="
          mode === 'hierarchy' ? 'bg-hover text-sodium' : 'text-muted hover:bg-hover hover:text-ink'
        "
        title="Sort by Hierarchy"
        :aria-pressed="mode === 'hierarchy'"
        @click="mode = 'hierarchy'"
      >
        <ListTree class="size-3.5" aria-hidden="true" /><span class="sr-only"
          >Sort by Hierarchy</span
        >
      </button>
      <button
        type="button"
        class="grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink"
        title="Create New Layer (with the selection on it)"
        @click="newLayer(true)"
      >
        <FolderPlus class="size-3.5" aria-hidden="true" /><span class="sr-only"
          >Create New Layer</span
        >
      </button>
      <button
        type="button"
        class="grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink"
        title="Hide the Scene Explorer (Tools > Scene Explorer shows it again)"
        @click="explorerOpen = false"
      >
        <PanelLeftClose class="size-3.5" aria-hidden="true" /><span class="sr-only"
          >Hide the Scene Explorer</span
        >
      </button>
    </div>
    <div class="border-b border-rule p-1.5">
      <input
        ref="search"
        v-model="filter"
        type="search"
        placeholder="Find by name"
        aria-label="Find by name"
        class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-2 placeholder:text-faint"
        @keydown.esc="filter = ''"
      />
    </div>

    <ScrollArea class="min-h-0 flex-1" @scroll.capture="onListScroll">
      <ul
        class="py-1"
        role="tree"
        aria-label="Scene"
        @dragover.prevent="over = 'root'"
        @drop.prevent="drop('root')"
      >
        <li v-if="shown.above" :style="{ height: `${shown.above}px` }" role="presentation" />
        <ContextMenu v-for="row in shown.rows" :key="`${row.kind}:${row.id}`">
          <ContextMenuTrigger as-child>
            <li
              role="treeitem"
              :aria-selected="
                row.kind !== 'layer' && (selectedSet.has(row.id) || (row.kind === 'node' && inSelectedGroup(row.id)))
              "
              :aria-expanded="row.hasChildren ? row.open : undefined"
              :draggable="row.kind !== 'inside'"
              class="group flex h-6 cursor-default items-center gap-1 pr-1"
              :class="[
                row.kind !== 'layer' && selectedSet.has(row.id)
                  ? 'bg-sodium/20 text-ink'
                  : row.kind === 'node' && inSelectedGroup(row.id)
                    ? 'bg-sodium/8'
                    : 'hover:bg-raised',
                over === row.id ? 'outline outline-1 -outline-offset-1 outline-sodium' : '',
                row.kind === 'layer' ? 'font-semibold' : '',
              ]"
              :style="{ paddingLeft: `${row.depth * 12 + 4}px` }"
              @click="click(row, $event)"
              :title="row.kind === 'inside' ? row.at.exposed.doc : undefined"
              @contextmenu="menuFor(row)"
              @dblclick="startRename(row)"
              @dragstart="dragStart(row, $event)"
              @dragover.prevent.stop="over = row.kind === 'inside' ? null : row.id"
              @dragleave="over === row.id && (over = null)"
              @drop.prevent.stop="drop(row)"
            >
              <button
                type="button"
                class="grid size-4 shrink-0 place-items-center text-faint"
                :class="row.hasChildren ? 'hover:text-ink' : 'invisible'"
                :aria-label="row.open ? 'Collapse' : 'Expand'"
                @click.stop="toggleOpen(row)"
              >
                <ChevronRight
                  class="size-3 transition-transform"
                  :class="row.open ? 'rotate-90' : ''"
                  aria-hidden="true"
                />
              </button>
              <template v-if="row.kind === 'layer'">
                <button
                  type="button"
                  class="grid size-4 shrink-0 place-items-center"
                  :title="row.current ? 'The current layer: new objects go here' : 'Make current'"
                  @click.stop="setCurrentLayer(row.id)"
                >
                  <Star
                    class="size-3"
                    :class="row.current ? 'fill-sodium text-sodium' : 'text-faint hover:text-ink'"
                    aria-hidden="true"
                  />
                </button>
              </template>
              <template v-else>
                <SquareDashed
                  v-if="nodeOf(row).group"
                  class="size-3.5 shrink-0"
                  :class="row.kind === 'node' && row.node.group?.open ? 'text-sodium' : 'text-muted'"
                  aria-hidden="true"
                />
                <Camera
                  v-else-if="kindOf(row) === 'camera'"
                  class="size-3.5 shrink-0"
                  :style="{ color: nodeOf(row).wireColor }"
                  aria-hidden="true"
                />
                <Lightbulb
                  v-else-if="kindOf(row) === 'light'"
                  class="size-3.5 shrink-0"
                  :style="{ color: nodeOf(row).wireColor }"
                  aria-hidden="true"
                />
                <Package
                  v-else-if="kindOf(row) === 'scene'"
                  class="size-3.5 shrink-0"
                  :style="{ color: nodeOf(row).wireColor }"
                  aria-hidden="true"
                />
                <Box
                  v-else
                  class="size-3.5 shrink-0"
                  :style="{ color: nodeOf(row).wireColor }"
                  aria-hidden="true"
                />
              </template>
              <input
                v-if="editing === row.id"
                :data-rename="row.id"
                class="h-5 min-w-0 flex-1 rounded-[2px] border border-sodium bg-sunken px-1 font-normal"
                :value="row.kind === 'node' ? row.node.name : row.name"
                aria-label="Name"
                @click.stop
                @keydown.enter="($event.target as HTMLInputElement).blur()"
                @keydown.esc="editing = null"
                @blur="finishRename(row, $event)"
              />
              <span
                v-else
                class="min-w-0 flex-1 truncate"
                :class="
                  isHidden(row) || (row.kind === 'node' && row.frozen) ? 'text-faint' : ''
                "
              >
                {{ rowLabel(row) }}
              </span>
              <span
                v-if="row.kind === 'layer'"
                class="shrink-0 text-[11px] font-normal text-faint"
                >{{ row.count }}</span
              >
              <span
                v-else-if="row.kind === 'node' && row.node.group"
                class="shrink-0 rounded-[2px] px-1 text-[10px]"
                :class="row.node.group.open ? 'bg-[#f06bd0]/20 text-[#f3a3e1]' : 'text-faint'"
                >{{ row.node.group.open ? "open" : "closed" }}</span
              >
              <span
                v-else-if="row.kind === 'node' && row.shared > 1"
                class="shrink-0 text-[11px] text-faint"
                :title="`${row.shared} nodes share this object (instances)`"
                >{{ row.shared }}</span
              >
              <button
                type="button"
                class="grid size-5 shrink-0 place-items-center rounded-[2px] hover:bg-hover disabled:opacity-40"
                :title="eyeHeld(row) ?? (isHidden(row) ? 'Unhide' : 'Hide')"
                :disabled="!!eyeHeld(row)"
                @click.stop="toggleHidden(row)"
              >
                <EyeOff
                  v-if="isHidden(row)"
                  class="size-3.5 text-faint"
                  aria-hidden="true"
                />
                <Eye
                  v-else
                  class="size-3.5 text-muted opacity-60 group-hover:opacity-100"
                  aria-hidden="true"
                />
              </button>
              <!-- A placed scene is frozen as one, not by what is inside it. -->
              <span v-if="row.kind === 'inside'" class="size-5 shrink-0" />
              <button
                v-else
                type="button"
                class="grid size-5 shrink-0 place-items-center rounded-[2px] hover:bg-hover"
                :title="
                  (row.kind === 'layer' ? row.frozen : row.node.frozen) ? 'Unfreeze' : 'Freeze'
                "
                @click.stop="
                  row.kind === 'layer'
                    ? setLayerFlag(row.id, 'frozen', !row.frozen)
                    : setNodeFlag(row.id, 'frozen', !row.node.frozen)
                "
              >
                <Snowflake
                  class="size-3.5"
                  :class="
                    (row.kind === 'layer' ? row.frozen : row.node.frozen)
                      ? 'text-sky-300'
                      : 'text-muted opacity-30 group-hover:opacity-100'
                  "
                  aria-hidden="true"
                />
              </button>
            </li>
          </ContextMenuTrigger>
          <ContextMenuContent class="min-w-48 text-[12px]">
            <template v-if="row.kind === 'layer'">
              <ContextMenuItem class="text-[12px]" @select="setCurrentLayer(row.id)"
                >Set Current Layer</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" @select="moveToLayer(row.id)"
                >Add Selected to This Layer</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" @select="startRename(row)"
                >Rename</ContextMenuItem
              >
              <ContextMenuSeparator />
              <ContextMenuItem class="text-[12px]" @select="newLayer(true)"
                >Create New Layer (with selection)</ContextMenuItem
              >
              <ContextMenuItem
                class="text-[12px]"
                :disabled="row.id === DEFAULT_LAYER || row.count > 0"
                @select="deleteLayer(row.id)"
                >Delete (empty layers only)</ContextMenuItem
              >
            </template>
            <template v-else-if="row.kind === 'inside'">
              <ContextMenuItem class="text-[12px]" :disabled="!opens(row)" @select="openScene(row)"
                >Open Scene</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" :disabled="!!eyeHeld(row)" @select="toggleHidden(row)">{{
                row.hidden ? "Unhide" : "Hide"
              }}</ContextMenuItem>
            </template>
            <template v-else>
              <template v-if="kindOf(row) === 'scene'">
                <ContextMenuItem class="text-[12px]" :disabled="!opens(row)" @select="openScene(row)"
                  >Open Scene</ContextMenuItem
                >
                <ContextMenuSeparator />
              </template>
              <ContextMenuItem class="text-[12px]" @select="startRename(row)"
                >Rename</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" @select="actions.run('display.isolate')"
                >Isolate Selection</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" @select="actions.run('display.hideSelection')"
                >Hide Selection</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" @select="actions.run('display.freezeSelection')"
                >Freeze Selection</ContextMenuItem
              >
              <ContextMenuSeparator />
              <ContextMenuItem class="text-[12px]" @select="actions.run('group.group')"
                >Group</ContextMenuItem
              >
              <ContextMenuItem
                v-if="row.node.group"
                class="text-[12px]"
                @select="actions.run('group.ungroup')"
                >Ungroup</ContextMenuItem
              >
              <ContextMenuItem
                v-if="row.node.group && !row.node.group.open"
                class="text-[12px]"
                @select="actions.run('group.open')"
                >Open Group</ContextMenuItem
              >
              <ContextMenuItem
                v-if="row.node.group?.open"
                class="text-[12px]"
                @select="actions.run('group.close')"
                >Close Group</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" @select="linkTo(null)">Unlink</ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem class="text-[12px]" @select="actions.run('edit.clone')"
                >Clone…</ContextMenuItem
              >
              <ContextMenuItem class="text-[12px]" @select="actions.run('edit.delete')"
                >Delete</ContextMenuItem
              >
            </template>
          </ContextMenuContent>
        </ContextMenu>
        <li v-if="shown.below" :style="{ height: `${shown.below}px` }" role="presentation" />
      </ul>
      <p v-if="!rows.length" class="px-3 py-4 text-muted">
        {{ filter ? "Nothing by that name." : "The scene is empty." }}
      </p>
      <div class="h-8" @dragover.prevent="over = 'root'" @drop.prevent="drop('root')" />
    </ScrollArea>
  </aside>
</template>
