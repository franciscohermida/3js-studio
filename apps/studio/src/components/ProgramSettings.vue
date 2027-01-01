<script setup lang="ts">
// Render Setup's Local Program: where this tab's renders are made, and on a development server's page the switch for the program, off
// until a person turns it on, and where the page stands with it (program.ts). The installed studio has its program always.
import { computed, ref, watch } from "vue";

import { INSTALLED, place } from "../lib/program/installed.ts";
import { askForCode, enterCode, leaveProgram, lookForProgram, programOn, programPort, programRenderOn, programState } from "../lib/program/program.ts";
import Spinner from "./Spinner.vue";

/** The addresses the program knows without being told: from any other, it is started with that one as its --origin. */
const { location } = window;
const usual = ["http://localhost:8440", "http://localhost:8550"].includes(location.origin);
const code = ref("");
watch(
  () => programState.value.at,
  () => (code.value = ""),
);
const says = computed(() => {
  const s = programState.value;
  if (s.at === "off") return "A program you start on this computer. It renders outside this tab, so a render goes on when the tab is closed, and opens project folders by their path.";
  if (s.at === "looking") return "Looking for it…";
  if (s.at === "absent") return `Nothing answers this page on port ${programPort.value}. Start the program${usual ? "" : ` with --origin ${location.origin}`}, then look again. Until then everything happens in this tab.`;
  if (s.at === "other") return `The program there is ${s.version}, which doesn't go with this studio. Everything happens in this tab until the two are of one version.`;
  if (s.at === "outside") return s.why ?? "It is there, and doesn't know this browser yet. Connect, and its terminal shows a code to type here.";
  if (s.at === "asking") return s.why ?? "Type the code the program's terminal shows.";
  if (s.at === "in") return `Connected to ${s.version}.`;
  return "It has stopped, or was closed. It is looked for every few seconds.";
});
const row = "flex items-center justify-between gap-2";
const button = "h-6 shrink-0 rounded-[3px] border border-rule px-2 hover:bg-hover";
</script>

<template>
  <section v-if="INSTALLED" class="space-y-1.5" data-local-program>
    <h3 class="font-semibold">Where boa-ray Renders</h3>
    <label class="flex items-start gap-2"><input v-model="programRenderOn" type="radio" :value="true" class="mt-0.5 size-3.5 accent-sodium" /><span>In the Render Queue<br /><span class="text-muted">One after another with your other {{ place }}s' and your agents', and it goes on when this {{ place }} is closed.</span></span></label>
    <label class="flex items-start gap-2"><input v-model="programRenderOn" type="radio" :value="false" class="mt-0.5 size-3.5 accent-sodium" /><span>In this {{ place }}<br /><span class="text-muted">Now, beside what the queue renders: both take longer. Keep the {{ place }} open.</span></span></label>
    <p class="text-muted">For this {{ place }}, and the agents working in it. ActiveShade and the other renderers are always in the {{ place }}.</p>
  </section>
  <section v-else class="space-y-1.5" data-local-program>
    <h3 class="font-semibold">Local Program</h3>
    <label class="flex items-center gap-2"><input v-model="programOn" type="checkbox" class="size-3.5 accent-sodium" />Use the local program</label>
    <p class="text-muted" role="status">{{ says }}</p>
    <template v-if="programState.at !== 'off'">
      <form v-if="programState.at === 'asking'" class="flex items-center gap-1.5" @submit.prevent="enterCode(code)">
        <input v-model="code" class="h-7 min-w-0 flex-1 rounded-[3px] border border-rule bg-sunken px-2 tracking-widest uppercase" aria-label="Code" autocomplete="off" spellcheck="false" maxlength="12" />
        <button type="submit" :class="button" :disabled="!code.trim()">Enter</button>
        <button type="button" :class="button" @click="askForCode">New code</button>
      </form>
      <button v-if="programState.at === 'outside'" type="button" :class="button" @click="askForCode">Connect</button>
      <button v-if="programState.at === 'absent' || programState.at === 'other'" type="button" :class="button" @click="lookForProgram">Look again</button>
      <template v-if="programState.at === 'in'">
        <label class="flex items-center gap-2" title="A picture or an animation with boa-ray, yours and your agents', one after another. ActiveShade and the other renderers stay in this tab."><input v-model="programRenderOn" type="checkbox" class="size-3.5 accent-sodium" />Render sends to it</label>
        <button type="button" :class="button" title="This browser needs a code to connect again" @click="leaveProgram">Disconnect</button>
      </template>
      <label :class="row"><span class="text-muted">Port</span><Spinner class="w-24" :model-value="programPort" label="Port" integer :step="1" :min="1024" :max="65535" @update:model-value="programPort = $event" /></label>
    </template>
  </section>
</template>
