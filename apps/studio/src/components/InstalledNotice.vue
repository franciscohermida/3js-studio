<script setup lang="ts">
// The installed studio's one line under the top bar, there only when the program and this page don't go together: it was closed, a newer
// version runs or waits, or this browser isn't let in. The page goes on whichever it is, with its scene.
import { computed, ref, watch } from "vue";

import { leavePage } from "../lib/files.ts";
import { INSTALLED, inWindow, place } from "../lib/program/installed.ts";
import { programNext, programState } from "../lib/program/program.ts";

/** Another version runs than this page is of. */
const other = computed(() => {
  const s = programState.value;
  return "version" in s && s.at !== "lost" && s.version !== INSTALLED ? s.version : "";
});
const says = computed(() => {
  if (other.value) return `3js Studio is now version ${other.value}, and this ${place} is still ${INSTALLED}. Reload when it suits you: your scene comes back as it is.`;
  const { at } = programState.value;
  if (at === "lost") return `3js Studio's program was closed. This ${place} goes on with your scene, and renders by itself. Start 3js Studio again for your agents and longer renders.`;
  if (at === "outside") return `This ${place} isn't connected to 3js Studio's program. Open 3js Studio from the Start menu: it opens connected, and this ${place} joins it.`;
  if (programNext.value) return `Version ${programNext.value} is ready. ${inWindow ? "It takes over once you close 3js Studio, and is there when you open it again, with your scene." : "It takes over once you quit 3js Studio, by its icon by the clock, and start it again; your scene stays in this tab."}`;
  return "";
});
const hidden = ref("");
watch(says, () => (hidden.value = ""));
const reload = () => leavePage("Loading the new version", "The new version didn't load", () => location.reload());
</script>

<template>
  <div v-if="says && hidden !== says" class="col-span-full flex items-center gap-2 border-b border-rule bg-raised px-3 py-1.5" role="status" data-installed-notice>
    <span class="size-1.5 shrink-0 rounded-full bg-sodium" aria-hidden="true" />
    <span class="min-w-0 flex-1 text-ink">{{ says }}</span>
    <button v-if="other" type="button" class="h-6 shrink-0 rounded-[3px] bg-sodium px-2.5 font-semibold text-sunken hover:brightness-110" @click="reload">Reload</button>
    <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule px-2 text-muted hover:bg-hover hover:text-ink" @click="hidden = says">Hide</button>
  </div>
</template>
