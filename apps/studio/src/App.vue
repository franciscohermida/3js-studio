<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";

import CloneDialog from "./components/CloneDialog.vue";
import CommandPanel from "./components/CommandPanel.vue";
import MainToolbar from "./components/MainToolbar.vue";
import ObjectPropertiesWindow from "./components/ObjectPropertiesWindow.vue";
import ObjectTools from "./components/ObjectTools.vue";
import PolyCaddy from "./components/PolyCaddy.vue";
import QuadMenu from "./components/QuadMenu.vue";
import SnapSettings from "./components/SnapSettings.vue";
import LightLister from "./components/LightLister.vue";
import SetPieces from "./components/SetPieces.vue";
import SpaceMouseSetup from "./components/SpaceMouseSetup.vue";
import UnitsSetup from "./components/UnitsSetup.vue";
import BakeWindow from "./components/BakeWindow.vue";
import SummaryInfo from "./components/SummaryInfo.vue";
import RecoverScene from "./components/RecoverScene.vue";
import FileDialog from "./components/FileDialog.vue";
import ProjectDialog from "./components/ProjectDialog.vue";
import RenderSetup from "./components/RenderSetup.vue";
import ScriptListener from "./components/ScriptListener.vue";
import UvEditor from "./components/UvEditor.vue";
import RenderWindow from "./components/RenderWindow.vue";
import SlateEditor from "./components/SlateEditor.vue";
import CurveEditor from "./components/CurveEditor.vue";
import GraphEditor from "./components/GraphEditor.vue";
import FootstepsWindow from "./components/FootstepsWindow.vue";
import SceneExplorer from "./components/SceneExplorer.vue";
import StatusBar from "./components/StatusBar.vue";
import TimeSlider from "./components/TimeSlider.vue";
import TopBar from "./components/TopBar.vue";
import ViewportArea from "./components/ViewportArea.vue";
import { explorerOpen } from "./lib/panels.ts";
import { pluginWindows } from "./lib/plugins/plugins.ts";
import { noRestore, openFile as openAny, restoreAutosave, startSessionForLink } from "./lib/files.ts";
import { restoreFolder } from "./lib/projectFolder.ts";
import { roomId } from "./lib/sync/client.ts";
import { linkedFile, openLinked } from "./lib/assets.ts";
import { actions, listenForKeys } from "./lib/studio.ts";

const picker = useTemplateRef("picker");
const dragging = ref(false);

actions.register("file.open", () => picker.value?.click());

async function openFile(f: File | undefined) {
  if (f) await openAny(f.name, new Uint8Array(await f.arrayBuffer()));
}

function onPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  openFile(input.files?.[0]);
  input.value = "";
}

/** Only a drag carrying files is a file to open: Slate's browser and the Scene Explorer drag inside the page. */
const carriesFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");

function onDragOver(event: DragEvent) {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  dragging.value = true;
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  if (!carriesFiles(event)) return;
  event.preventDefault();
  openFile([...(event.dataTransfer?.files ?? [])].find((f) => /\.(max|3js|glb|mtlx)$/i.test(f.name)));
}

let stopKeys = () => {};
onMounted(() => {
  stopKeys = listenForKeys();
  void restoreFolder();
  // The last scene comes back, unless the address is a shared scene (the room has its own).
  // A link to a host's file (`#open=…`, written by the host's pages) opens that file in place of the last scene.
  // The tab still takes a session of its own, so what the link opens autosaves like any scene.
  if (!roomId.value && linkedFile()) void startSessionForLink().then(openLinked).finally(noRestore);
  else if (!roomId.value) void restoreAutosave();
  else noRestore();
});
onBeforeUnmount(() => stopKeys());
</script>

<template>
  <div
    class="grid h-full grid-rows-[auto_auto_minmax(0,1fr)_auto_auto]"
    @dragover="onDragOver"
    @dragleave.self="dragging = false"
    @drop="onDrop"
  >
    <TopBar />
    <MainToolbar />
    <main
      class="grid min-h-0 grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,45%)] md:grid-rows-1"
      :class="
        explorerOpen
          ? 'md:grid-cols-[15rem_minmax(0,1fr)_18rem]'
          : 'md:grid-cols-[minmax(0,1fr)_18rem]'
      "
    >
      <SceneExplorer v-if="explorerOpen" class="hidden md:flex" />
      <ViewportArea :dragging="dragging" />
      <CommandPanel />
    </main>
    <TimeSlider />
    <CloneDialog />
    <QuadMenu />
    <SnapSettings />
    <PolyCaddy />
    <ObjectTools />
    <ObjectPropertiesWindow />
    <LightLister />
    <SetPieces />
    <UnitsSetup />
    <BakeWindow />
    <SummaryInfo />
    <SpaceMouseSetup />
    <RecoverScene />
    <ProjectDialog />
    <FileDialog />
    <RenderSetup />
    <ScriptListener />
    <UvEditor />
    <RenderWindow />
    <SlateEditor />
    <CurveEditor />
    <GraphEditor />
    <FootstepsWindow />
    <component :is="w" v-for="(w, k) in pluginWindows" :key="k" />
    <StatusBar />
    <input ref="picker" type="file" accept=".3js,.max,.glb,.mtlx" class="hidden" @change="onPicked" />
  </div>
</template>
