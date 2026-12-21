<script setup lang="ts">
// Max's menu bar, from the behaviour data (data/menus/max.json): each item an action, with its key
// from the keymap, so a menu item and its key always do the same thing.
import { actions as actionList, chordFor, maxMenus } from "@3js-studio/behaviour";
import { computed } from "vue";

import { gizmoStyle } from "../lib/lightLister.ts";
import { tabProject } from "../lib/project/state.ts";
import { pluginActionLabel, pluginMenus, pluginToggles } from "../lib/plugins/plugins.ts";
import { actions, historyVersion, keymap, model } from "../lib/studio.ts";
import { Menubar, MenubarContent, MenubarItem, MenubarMenu, MenubarSeparator, MenubarShortcut, MenubarTrigger } from "./ui/menubar/index.ts";

const labels = new Map(actionList.map((a) => [a.id, a.label]));
/** Items that act on the tab's project: off without one. */
const PROJECT_ITEMS = new Set(["file.addFiles", "file.addFolder", "file.downloadProject"]);
/**
 * Max's menus, with what plugins add: a menu of each plugin's own (before Help, as tyFlow's sits), and Customize's items to turn
 * each plugin on or off.
 */
const menus = computed(() => {
  const toggles = pluginToggles.value;
  const out = maxMenus.menus.map((m) => (m.label === "Customize" && toggles.length ? { ...m, items: [...m.items, "-", ...toggles.map((t) => t.id)] } : m));
  const help = out.findIndex((m) => m.label === "Help");
  out.splice(help < 0 ? out.length : help, 0, ...pluginMenus.value);
  return out;
});
/** Undo and Redo say what they would undo or redo, as Max's Edit menu does; the gizmo swap names the one it swaps to. */
const label = computed(() => {
  void historyVersion.value;
  const next = model.history.next;
  return (id: string) =>
    id === "edit.undo" && next.undo ? `Undo ${next.undo}` : id === "edit.redo" && next.redo ? `Redo ${next.redo}` : id === "gizmo.style" && gizmoStyle.value === "three" ? "Use 3ds Max Gizmo" : (labels.get(id) ?? pluginActionLabel(id) ?? pluginToggles.value.find((t) => t.id === id)?.label ?? id);
});
const disabled = computed(() => {
  void historyVersion.value;
  return (id: string) => (id === "edit.undo" && !model.history.canUndo) || (id === "edit.redo" && !model.history.canRedo) || (PROJECT_ITEMS.has(id) && !tabProject.value);
});
</script>

<template>
  <Menubar class="h-7 gap-0 rounded-none border-0 bg-transparent p-0 shadow-none">
    <MenubarMenu v-for="menu in menus" :key="menu.label">
      <MenubarTrigger class="h-6 px-2 py-0 text-[12px] font-normal">{{ menu.label }}</MenubarTrigger>
      <MenubarContent class="min-w-52">
        <template v-for="(item, k) in menu.items" :key="`${item}${k}`">
          <MenubarSeparator v-if="item === '-'" />
          <MenubarItem v-else class="text-[12px]" :disabled="disabled(item)" @select="actions.run(item)">
            {{ label(item) }}
            <MenubarShortcut v-if="chordFor(keymap, item)">{{ chordFor(keymap, item) }}</MenubarShortcut>
          </MenubarItem>
        </template>
      </MenubarContent>
    </MenubarMenu>
  </Menubar>
</template>
