<script setup lang="ts">
// Max's MAXScript Listener (F11), for the studio's API: output above, your script below, Macro Recorder
// printing what you do as it goes. Enter runs, Shift+Enter breaks the line, Up and Down step through what ran.
import { useLocalStorage } from "@vueuse/core";
import { nextTick, ref, useTemplateRef, watch } from "vue";

import { clearListener, listenerLog, listenerOpen, macroRecorder, runScript } from "../lib/script.ts";
import ToolWindow from "./ToolWindow.vue";

const code = ref("");
const ran = useLocalStorage<string[]>("3js-studio:script-history", []);
let back = -1;
const output = useTemplateRef<HTMLElement>("output");

watch(listenerLog, async () => {
  await nextTick();
  output.value?.scrollTo({ top: output.value.scrollHeight });
});

async function run() {
  const text = code.value.trim();
  if (!text) return;
  ran.value = [...ran.value.filter((r) => r !== text).slice(-49), text];
  back = -1;
  code.value = "";
  await runScript(text);
}

function onKey(event: KeyboardEvent) {
  // The studio's keys leave a field alone, so its own toggle is here; Escape reaches the window.
  if (event.key === "F11") {
    event.preventDefault();
    listenerOpen.value = false;
    return;
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void run();
    return;
  }
  const target = event.target as HTMLTextAreaElement;
  // Up at the first line and Down at the last step through what ran; elsewhere they move the caret.
  if (event.key === "ArrowUp" && target.selectionStart === 0 && ran.value.length) {
    event.preventDefault();
    back = back < 0 ? ran.value.length - 1 : Math.max(0, back - 1);
    code.value = ran.value[back]!;
  } else if (event.key === "ArrowDown" && back >= 0 && target.selectionEnd === code.value.length) {
    event.preventDefault();
    back = back + 1 < ran.value.length ? back + 1 : -1;
    code.value = back < 0 ? "" : ran.value[back]!;
  }
}

const COLORS = { in: "text-ink", out: "text-muted", error: "text-danger", macro: "text-sodium" };
</script>

<template>
  <ToolWindow v-if="listenerOpen" name="script-listener" title="Script Listener" :width="520" :at="{ x: 300, y: 340 }" @close="listenerOpen = false">
    <template #title>
      <label class="ml-3 flex items-center gap-1.5 text-[11px] font-normal text-muted" title="Print what you do, as a script would write it">
        <input v-model="macroRecorder" type="checkbox" class="size-3 accent-sodium" />Macro Recorder
      </label>
      <button type="button" class="ml-2 text-[11px] text-muted hover:text-ink" @click="clearListener">Clear</button>
    </template>
    <div ref="output" class="h-56 overflow-y-auto border-b border-rule bg-sunken p-2 font-mono text-[11px] leading-4" aria-live="polite" aria-label="Script output">
      <p v-if="!listenerLog.length" class="text-faint">
        studio.box({ width: 40, length: 40, height: 40 }).addModifier("bend", { angle: 45 })
      </p>
      <pre v-for="(l, k) in listenerLog" :key="k" class="whitespace-pre-wrap break-words" :class="COLORS[l.kind]">{{ l.text }}</pre>
    </div>
    <textarea
      v-model="code"
      class="block h-20 w-full resize-none bg-panel p-2 font-mono text-[11px] leading-4 outline-none"
      spellcheck="false"
      placeholder="Enter runs, Shift+Enter breaks the line"
      aria-label="Script"
      @keydown="onKey"
    />
  </ToolWindow>
</template>
