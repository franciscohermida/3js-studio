<script setup lang="ts">
// The Render Queue in the studio: the list (RenderQueue.vue) in a window of its own, with what only a page with the studio in it can do
// for a render, its picture in the Rendered Frame Window and its frames finished and saved.
import { useTemplateRef, watch } from "vue";

import { followed, queueAsked, queueOpen } from "../lib/program/queue.ts";
import { putOn, waitingLight } from "../lib/program/bakes.ts";
import { saveProgramFrames, showProgramRender } from "../lib/program/renders.ts";
import { place } from "../lib/program/installed.ts";
import { problem } from "../lib/studio.ts";
import { elsewhere, mode, outputFolder, windowOpen } from "../lib/render/render.ts";
import RenderQueue from "./RenderQueue.vue";
import ToolWindow from "./ToolWindow.vue";

const window = useTemplateRef<InstanceType<typeof ToolWindow>>("window");
watch(queueAsked, () => window.value?.show(), { flush: "post" });

function show(id: string) {
  windowOpen.value = true;
  showProgramRender(id);
}
const put = (id: string) => putOn(id).catch((error: unknown) => (problem.value = `The light couldn't be put on: ${error instanceof Error ? error.message : String(error)}`));
</script>

<template>
  <ToolWindow v-if="queueOpen" ref="window" name="render-queue" title="Render Queue" :width="680" :at="{ x: 320, y: 420 }" folds @close="queueOpen = false">
    <RenderQueue shows :shown="windowOpen ? followed : null" :busy="mode && !elsewhere ? `This ${place} renders in the Rendered Frame Window: stop that first` : ''" :folder="outputFolder?.name" :lights="waitingLight.filter((w) => w.changes.fits.length).map((w) => w.job.id)" @light="put" @show="show" @save="saveProgramFrames" />
  </ToolWindow>
</template>
