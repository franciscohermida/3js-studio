<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";

import ApplyToSource from "./components/ApplyToSource.vue";
import MakeScene from "./components/MakeScene.vue";
import CloneDialog from "./components/CloneDialog.vue";
import NewerFileDialog from "./components/NewerFileDialog.vue";
import CommandPanel from "./components/CommandPanel.vue";
import MainToolbar from "./components/MainToolbar.vue";
import ObjectPropertiesWindow from "./components/ObjectPropertiesWindow.vue";
import ObjectTools from "./components/ObjectTools.vue";
import PolyCaddy from "./components/PolyCaddy.vue";
import QuadMenu from "./components/QuadMenu.vue";
import SnapSettings from "./components/SnapSettings.vue";
import LightLister from "./components/LightLister.vue";
import PlayControls from "./components/PlayControls.vue";
import SetPieces from "./components/SetPieces.vue";
import SpaceMouseSetup from "./components/SpaceMouseSetup.vue";
import UnitsSetup from "./components/UnitsSetup.vue";
import BakeWindow from "./components/BakeWindow.vue";
import ExportWindow from "./components/ExportWindow.vue";
import SummaryInfo from "./components/SummaryInfo.vue";
import WhatsNew from "./components/WhatsNew.vue";
import OpenRecent from "./components/OpenRecent.vue";
import LocateFiles from "./components/LocateFiles.vue";
import RecoverScene from "./components/RecoverScene.vue";
import FileDialog from "./components/FileDialog.vue";
import ProjectDialog from "./components/ProjectDialog.vue";
import RenderSetup from "./components/RenderSetup.vue";
import ScriptListener from "./components/ScriptListener.vue";
import UvEditor from "./components/UvEditor.vue";
import RenderQueueWindow from "./components/RenderQueueWindow.vue";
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
import { noRestore, openChosen, openFromDisk, openNew, restoreAutosave, startSessionForLink, takeNewLink } from "./lib/files.ts";
import { restoreFolder } from "./lib/projectFolder.ts";
import { joinFromAddress, openCopy, roomId } from "./lib/sync/client.ts";
import { takeCopy } from "./lib/sync/copyAsked.ts";
import { linkedFile, openLinked } from "./lib/assets.ts";
import { INSTALLED, inWindow } from "./lib/program/installed.ts";
import { openBeside } from "./lib/program/window.ts";
import { programIn, programSettled } from "./lib/program/program.ts";
import { chooseScene, sceneNamed } from "./lib/project/disk.ts";
import { actions, listenForKeys, problem } from "./lib/studio.ts";

const picker = useTemplateRef("picker");
const dragging = ref(false);

// In the installed studio Windows' own dialog, which the program shows: a page's own never says where a file is, and Save writes there.
actions.register("file.open", () => (INSTALLED && programIn.value ? void openByDialog() : picker.value?.click()));
async function openByDialog() {
  try {
    const scene = await chooseScene();
    if (scene) await openFromDisk(scene, { person: true });
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  }
}
if (INSTALLED) {
  actions.register("help.report", () => void import("./lib/program/report.ts").then((r) => r.writeReport()));
  if (inWindow) actions.register("file.newWindow", () => void openBeside("/#new"));
  void import("./lib/program/keepAll.ts").then((k) => k.keepAll());
}

async function openFile(f: File | undefined) {
  if (f) await openChosen(f.name, new Uint8Array(await f.arrayBuffer()));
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

/** A scene the person opened by its file (a command, Explorer): the program opened this window at `#disk=` and its name for it. */
const linkedScene = () => /^#disk=([0-9a-f]+)$/.exec(location.hash)?.[1];
async function openLinkedScene() {
  const id = linkedScene();
  // Off the address: a reload brings back the scene as edited.
  history.replaceState(null, "", location.pathname + location.search);
  await programSettled();
  const scene = await sceneNamed(id!).catch(() => null);
  if (scene) await openFromDisk(scene, { person: true });
  else problem.value = "The scene this window was opened for isn't known to 3js Studio any more: File > Open.";
}

let stopKeys = () => {};
onMounted(() => {
  stopKeys = listenForKeys();
  void restoreFolder();
  // The last scene comes back, unless the address is a shared scene (the room has its own).
  // A link to a host's file (`#open=…`, written by the host's pages) opens that file in place of the last scene.
  // The tab still takes a session of its own, so what the link opens autosaves like any scene.
  const copy = takeCopy();
  if (copy) void startSessionForLink().then(() => openCopy(copy)).finally(noRestore);
  else if (!roomId.value && INSTALLED && linkedScene()) void startSessionForLink().then(openLinkedScene).finally(noRestore);
  else if (!roomId.value && linkedFile()) void startSessionForLink().then(openLinked).finally(noRestore);
  else if (!roomId.value && takeNewLink()) void openNew();
  else if (!roomId.value) void restoreAutosave();
  else void joinFromAddress();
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
    <NewerFileDialog />
    <ApplyToSource />
    <MakeScene />
    <QuadMenu />
    <SnapSettings />
    <PolyCaddy />
    <ObjectTools />
    <ObjectPropertiesWindow />
    <LightLister />
    <PlayControls />
    <SetPieces />
    <UnitsSetup />
    <BakeWindow />
    <ExportWindow />
    <SummaryInfo />
    <WhatsNew />
    <SpaceMouseSetup />
    <RecoverScene />
    <template v-if="INSTALLED">
      <OpenRecent />
      <LocateFiles />
    </template>
    <ProjectDialog />
    <FileDialog />
    <RenderSetup />
    <ScriptListener />
    <UvEditor />
    <RenderWindow />
    <RenderQueueWindow />
    <SlateEditor />
    <CurveEditor />
    <GraphEditor />
    <FootstepsWindow />
    <component :is="w" v-for="(w, k) in pluginWindows" :key="k" />
    <StatusBar />
    <input ref="picker" type="file" accept=".3js,.max,.glb,.mtlx" class="hidden" @change="onPicked" />
  </div>
</template>
