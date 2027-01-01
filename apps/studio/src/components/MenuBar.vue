<script setup lang="ts">
// Max's menu bar, from the behaviour data (data/menus/max.json): each item an action, with its key
// from the keymap, so a menu item and its key always do the same thing.
import { actions as actionList, chordFor, maxMenus } from "@3js-studio/behaviour";
import { computed } from "vue";

import { gizmoStyle } from "../lib/lightLister.ts";
import { tabProject } from "../lib/project/state.ts";
import { INSTALLED, inWindow } from "../lib/program/installed.ts";
import { programOffered } from "../lib/program/program.ts";
import { pluginActionLabel, pluginMenus, pluginToggles } from "../lib/plugins/plugins.ts";
import { actions, historyVersion, keymap, model } from "../lib/studio.ts";
import { newsUnread } from "../lib/whatsNew.ts";
import { Menubar, MenubarContent, MenubarItem, MenubarMenu, MenubarSeparator, MenubarShortcut, MenubarTrigger } from "./ui/menubar/index.ts";

const labels = new Map(actionList.map((a) => [a.id, a.label]));
/** Items the installed studio alone has: they act on this computer's files. */
const INSTALLED_ONLY = new Set(["help.report", "file.recent", "file.locate"]);
/** Items that act on the tab's project: off without one. */
const PROJECT_ITEMS = new Set(["file.addFiles", "file.addFolder", "file.downloadProject"]);
/**
 * Max's menus, with what plugins add: a menu of each plugin's own (before Help, as tyFlow's sits), and Customize's items to turn
 * each plugin on or off. A page that can have no local program says nothing of its queue, and only the installed one of a report and of files on this computer.
 */
const menus = computed(() => {
  const toggles = pluginToggles.value;
  const out = maxMenus.menus.map((m) => {
    const items = m.items.filter((id) => (id !== "render.queue" || programOffered) && (!INSTALLED_ONLY.has(id) || !!INSTALLED) && (id !== "file.newWindow" || inWindow));
    return { ...m, items: m.label === "Customize" && toggles.length ? [...items, "-", ...toggles.map((t) => t.id)] : items };
  });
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
  return (id: string) => (id === "edit.undo" && !model.history.canUndo) || (id === "edit.redo" && !model.history.canRedo) || (PROJECT_ITEMS.has(id) && !tabProject.value) || (actions.has(id) && !actions.offers(id));
});
</script>

<template>
  <Menubar class="h-7 gap-0 rounded-none border-0 bg-transparent p-0 shadow-none">
    <MenubarMenu v-for="menu in menus" :key="menu.label">
      <MenubarTrigger class="h-6 px-2 py-0 text-[12px] font-normal">
        {{ menu.label }}<span v-if="menu.label === 'Help' && newsUnread" class="ml-1 size-1.5 rounded-full bg-sodium" title="Something is new"><span class="sr-only">, something is new</span></span>
      </MenubarTrigger>
      <MenubarContent class="min-w-52">
        <template v-for="(item, k) in menu.items" :key="`${item}${k}`">
          <MenubarSeparator v-if="item === '-'" />
          <MenubarItem v-else class="text-[12px]" :disabled="disabled(item)" @select="actions.run(item)">
            {{ label(item) }}<span v-if="item === 'help.whatsNew' && newsUnread" class="size-1.5 rounded-full bg-sodium" aria-hidden="true" />
            <MenubarShortcut v-if="chordFor(keymap, item)">{{ chordFor(keymap, item) }}</MenubarShortcut>
          </MenubarItem>
        </template>
      </MenubarContent>
    </MenubarMenu>
  </Menubar>
</template>
