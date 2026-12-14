<script setup lang="ts">
// Max's status bar: what is selected, the prompt line saying what the mouse does (or what to do
// next while creating), and the grid.
import { computed } from "vue";

import { createPrompt } from "../lib/create.ts";
import { snappedTo, SNAP_TARGETS } from "../lib/snaps.ts";
import { subObject } from "../lib/subobjects.ts";
import { modePrompt } from "../lib/poly/modes.ts";
import { paintMode, softEditStage } from "../lib/poly/softEdit.ts";
import { pickPrompt } from "../lib/picking.ts";
import { fileNotice, pickProjectFolder } from "../lib/files.ts";
import { canPickFolder, folderName, folderToReconnect, mapsMissing, mapsUnreadable, readingFolder } from "../lib/projectFolder.ts";
import { docVersion, model, nodes, problem, selected, viewports, viewportVersion } from "../lib/studio.ts";
import { showLength } from "../lib/units.ts";
import CoordinateDisplay from "./CoordinateDisplay.vue";
import NavigationControls from "./NavigationControls.vue";

const count = computed(() => (selected.value.length === 0 ? "None Selected" : selected.value.length === 1 ? "1 Object Selected" : `${selected.value.length} Objects Selected`));
const empty = computed(() => {
  void docVersion.value;
  return !nodes.value.length && !Object.keys(model.doc.nodes).length;
});
/** At a sub-object level, what a click and a region do there. */
const levelPrompt = computed(() => {
  const s = subObject.value;
  if (!s) return "";
  if (modePrompt.value) return modePrompt.value;
  if (softEditStage.value) return `Edit Soft Selection: drag up or down to change ${softEditStage.value === "falloff" ? "Falloff" : softEditStage.value === "pinch" ? "Pinch" : "Bubble"}; click for the next setting; right-click to stop.`;
  if (paintMode.value) return `${paintMode.value === "paint" ? "Paint" : paintMode.value === "blur" ? "Blur" : "Revert"} Soft Selection: drag over the object; right-click to stop.`;
  if (s.level === "points" || ["vertex", "edge", "border", "polygon", "element"].includes(s.level))
    return `Click or drag a region to pick at this level; Ctrl adds, Alt takes away${s.level === "edge" ? ", a double click takes the loop" : ""}. Ctrl+B leaves the level.`;
  return "Move, rotate or scale the level's gizmo in the views. Ctrl+B leaves the level.";
});
/** A scene's maps that aren't showing, and what would help. */
const mapsPrompt = computed(() => {
  if (readingFolder.value) return `Looking through ${folderToReconnect.value || "the folder"}…`;
  const n = mapsMissing.value.length;
  const maps = `${n} ${n === 1 ? "map" : "maps"}`;
  if (n && folderToReconnect.value) return `${maps} not found: reconnect ${folderToReconnect.value}`;
  if (n && folderName.value) return `${maps} not in ${folderName.value}`;
  if (n) return canPickFolder ? `${maps} not found: choose the project folder` : `${maps} not found: a project folder needs Chrome or Edge`;
  const unreadable = mapsUnreadable.value.length;
  return unreadable ? `${unreadable} ${unreadable === 1 ? "map" : "maps"} can't be shown` : "";
});
const mapsDetail = computed(() =>
  [
    mapsMissing.value.length ? `Not found: ${mapsMissing.value.join(", ")}` : "",
    mapsUnreadable.value.length ? `The browser can't read: ${mapsUnreadable.value.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n"),
);
const snapLabel = computed(() => (snappedTo.value ? SNAP_TARGETS.find((t) => t.id === snappedTo.value)?.label : ""));
const grid = computed(() => {
  void viewportVersion.value;
  const spacing = viewports.value?.gridSpacing;
  return spacing === undefined ? "" : `Grid = ${showLength(spacing)}`;
});
</script>

<template>
  <footer class="flex h-7 items-center gap-4 border-t border-rule bg-sunken px-3 text-muted">
    <span class="w-32 shrink-0 text-ink">{{ count }}</span>
    <span v-if="problem" class="min-w-0 truncate text-danger" role="alert">{{ problem }}</span>
    <span v-else-if="fileNotice" class="hidden min-w-0 truncate text-ink md:inline">{{ fileNotice }}</span>
    <span v-else-if="pickPrompt" class="hidden min-w-0 truncate text-ink md:inline">{{ pickPrompt }}</span>
    <span v-else-if="createPrompt" class="hidden min-w-0 truncate text-ink md:inline">{{ createPrompt }} Right-click to stop.</span>
    <span v-else-if="levelPrompt" class="hidden min-w-0 truncate md:inline">{{ levelPrompt }}</span>
    <span v-else-if="empty" class="hidden min-w-0 truncate md:inline">
      An empty scene. Make an object from the Create panel, or open a .max file with Ctrl+O.
    </span>
    <span v-else class="hidden min-w-0 truncate md:inline">
      Click or drag a rectangle to select; Ctrl adds, Alt removes. Middle-drag pans, Alt+middle-drag orbits, the wheel zooms.
    </span>
    <button
      v-if="mapsPrompt && canPickFolder"
      type="button"
      class="hidden shrink-0 text-[#f0b23e] hover:underline md:inline"
      :title="mapsDetail"
      @click="pickProjectFolder(true)"
    >
      {{ mapsPrompt }}
    </button>
    <span v-else-if="mapsPrompt" class="hidden shrink-0 text-[#f0b23e] md:inline" :title="mapsDetail">{{ mapsPrompt }}</span>
    <span v-if="snapLabel" class="ml-auto hidden shrink-0 text-[#5ec8f0] lg:inline">Snap: {{ snapLabel }}</span>
    <CoordinateDisplay class="ml-auto hidden shrink-0 lg:flex" />
    <span class="ml-auto shrink-0 lg:ml-0">{{ grid }}</span>
    <NavigationControls class="shrink-0" />
  </footer>
</template>
