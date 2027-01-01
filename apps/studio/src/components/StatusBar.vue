<script setup lang="ts">
// Max's status bar: what is selected, the prompt line saying what the mouse does (or what to do
// next while creating), and the grid.
import { computed } from "vue";

import { createPrompt } from "../lib/create.ts";
import { snappedTo, SNAP_TARGETS } from "../lib/snaps.ts";
import { subObject } from "../lib/subobjects.ts";
import { dragPrompt } from "../lib/poly/drags.ts";
import { modePrompt } from "../lib/poly/modes.ts";
import { paintMode, softEditStage } from "../lib/poly/softEdit.ts";
import { pickPrompt } from "../lib/picking.ts";
import { handleLine, handleUnder, pullSays } from "../lib/ikHandles.ts";
import { autosaveTrouble, fileNotice, pickProjectFolder, unkept } from "../lib/files.ts";
import { opening } from "../lib/opening.ts";
import { notSharedYet, offlineLine } from "../lib/sync/client.ts";
import { canPickFolder, folderName, folderToReconnect, mapsMissing, mapsUnreadable, readingFolder } from "../lib/projectFolder.ts";
import { diskScene } from "../lib/project/disk.ts";
import { missingFiles, missingVersion } from "../lib/materials/missing.ts";
import { actions, docVersion, model, nodes, problem, selected, viewports, viewportVersion } from "../lib/studio.ts";
import { showLength } from "../lib/units.ts";
import CoordinateDisplay from "./CoordinateDisplay.vue";
import NavigationControls from "./NavigationControls.vue";
import { Button } from "./ui/button/index.ts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog/index.ts";

const count = computed(() => (selected.value.length === 0 ? "None Selected" : selected.value.length === 1 ? "1 Object Selected" : `${selected.value.length} Objects Selected`));
const empty = computed(() => {
  void docVersion.value;
  return !nodes.value.length && !Object.keys(model.doc.nodes).length;
});
/** At a sub-object level, what a click and a region do there. */
const levelPrompt = computed(() => {
  const s = subObject.value;
  if (!s) return "";
  if (modePrompt.value || dragPrompt.value) return modePrompt.value || dragPrompt.value;
  if (softEditStage.value) return `Edit Soft Selection: drag up or down to change ${softEditStage.value === "falloff" ? "Falloff" : softEditStage.value === "pinch" ? "Pinch" : "Bubble"}; click for the next setting; right-click to stop.`;
  if (paintMode.value) return `${paintMode.value === "paint" ? "Paint" : paintMode.value === "blur" ? "Blur" : "Revert"} Soft Selection: drag over the object; right-click to stop.`;
  if (s.level === "points" || ["vertex", "edge", "border", "polygon", "element"].includes(s.level))
    return `Click or drag a region to pick at this level; Ctrl adds, Alt takes away${s.level === "edge" ? ", a double click takes the loop" : ""}. Ctrl+B leaves the level.`;
  return "Move, rotate or scale the level's gizmo in the views. Ctrl+B leaves the level.";
});
/** The files not found: an imported material's, and the scene's own Bitmaps'. */
const notFound = computed(() => {
  void docVersion.value;
  void missingVersion.value;
  return [...new Set([...mapsMissing.value, ...missingFiles(model.doc)])];
});
/** A scene's maps that aren't showing, and what would help. */
const mapsPrompt = computed(() => {
  if (readingFolder.value) return `Looking through ${folderToReconnect.value || "the folder"}…`;
  const n = notFound.value.length;
  const maps = `${n} ${n === 1 ? "map" : "maps"}`;
  if (n && diskScene.value) return `${maps} not found: locate ${n === 1 ? "it" : "them"}`;
  if (n && folderToReconnect.value) return `${maps} not found: reconnect ${folderToReconnect.value}`;
  if (n && folderName.value) return `${maps} not in ${folderName.value}`;
  if (n) return canPickFolder ? `${maps} not found: choose the project folder` : `${maps} not found: a project folder needs Chrome or Edge`;
  const unreadable = mapsUnreadable.value.length;
  return unreadable ? `${unreadable} ${unreadable === 1 ? "map" : "maps"} can't be shown` : "";
});
const mapsDetail = computed(() =>
  [
    notFound.value.length ? `Not found: ${notFound.value.join(", ")}` : "",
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
  <footer class="flex h-7 min-w-0 items-center gap-4 border-t border-rule bg-sunken px-3 text-muted">
    <span class="w-32 shrink-0 text-ink">{{ count }}</span>
    <div class="flex min-w-0 gap-4 overflow-hidden">
      <!-- Beside what else is said, not in turn with it: it stays until the scene is kept again. Whole, but for a problem beside it. -->
      <span v-if="autosaveTrouble" class="truncate text-danger" :class="problem ? 'min-w-0' : 'max-w-full shrink-0'" role="alert" :title="autosaveTrouble">{{ autosaveTrouble }}</span>
      <span v-if="notSharedYet" class="max-w-full shrink-0 truncate text-[#f0b23e]" role="status">This scene isn't shared yet: the server hasn't answered. Its link works once this line goes away.</span>
      <span v-if="offlineLine" class="truncate text-[#f0b23e]" :class="problem ? 'min-w-0' : 'max-w-full shrink-0'" role="status" :title="offlineLine">{{ offlineLine }}</span>
      <span v-if="opening" class="min-w-0 truncate text-ink">{{ opening }}</span>
      <span v-else-if="problem" class="min-w-0 truncate text-danger" role="alert" :title="problem">{{ problem }}</span>
      <span v-else-if="handleLine && (handleUnder || pullSays)" class="hidden min-w-0 truncate text-ink md:inline" :title="handleLine">{{ handleLine }}</span>
      <span v-else-if="fileNotice" class="hidden min-w-0 truncate text-ink md:inline" :title="fileNotice">{{ fileNotice }}</span>
      <span v-else-if="pickPrompt" class="hidden min-w-0 truncate text-ink md:inline">{{ pickPrompt }}</span>
      <span v-else-if="createPrompt" class="hidden min-w-0 truncate text-ink md:inline">{{ createPrompt }} Right-click to stop.</span>
      <span v-else-if="levelPrompt" class="hidden min-w-0 truncate md:inline">{{ levelPrompt }}</span>
      <span v-else-if="handleLine" class="hidden min-w-0 truncate md:inline" :title="handleLine">{{ handleLine }}</span>
      <span v-else-if="empty" class="hidden min-w-0 truncate md:inline">
        An empty scene. Make an object from the Create panel, or open a .max file with Ctrl+O.
      </span>
      <span v-else class="hidden min-w-0 truncate md:inline">
        Click or drag a rectangle to select; Ctrl adds, Alt removes. Middle-drag pans, Alt+middle-drag orbits, the wheel zooms.
      </span>
    </div>
    <button
      v-if="mapsPrompt && (canPickFolder || diskScene)"
      type="button"
      class="hidden shrink-0 text-[#f0b23e] hover:underline md:inline"
      :title="mapsDetail"
      @click="diskScene && notFound.length ? actions.run('file.locate') : pickProjectFolder(true)"
    >
      {{ mapsPrompt }}
    </button>
    <span v-else-if="mapsPrompt" class="hidden shrink-0 text-[#f0b23e] md:inline" :title="mapsDetail">{{ mapsPrompt }}</span>
    <span v-if="snapLabel" class="ml-auto hidden shrink-0 text-[#5ec8f0] lg:inline">Snap: {{ snapLabel }}</span>
    <CoordinateDisplay class="ml-auto hidden shrink-0 lg:flex" />
    <span class="ml-auto shrink-0 lg:ml-0">{{ grid }}</span>
    <NavigationControls class="shrink-0" />
    <!-- Cancel comes first, so it has the focus: Enter keeps the scene. -->
    <Dialog :open="!!unkept" @update:open="(open) => !open && unkept?.answer(null)">
      <DialogContent class="max-w-md gap-3 border-rule bg-panel p-4 text-[12px]" :show-close-button="false">
        <DialogHeader>
          <DialogTitle class="text-[13px]">This scene can't be kept</DialogTitle>
          <DialogDescription class="text-[12px] text-muted">
            {{ unkept?.doing }} takes its place, and it can't be kept to come back to: {{ unkept?.why }}.
          </DialogDescription>
        </DialogHeader>
        <p>Going on without keeping it loses {{ unkept?.lost }}.</p>
        <DialogFooter>
          <Button variant="outline" size="sm" @click="unkept?.answer(null)">Cancel</Button>
          <Button variant="outline" size="sm" class="text-danger" @click="unkept?.answer('discard')">Go On Without Keeping It</Button>
          <Button v-if="unkept?.canSave" size="sm" @click="unkept?.answer('save')">Save to a File</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </footer>
</template>
