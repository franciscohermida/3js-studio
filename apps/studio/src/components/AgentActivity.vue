<script setup lang="ts">
// What an agent in the shared scene just did, over the views: its name in its colour, the step, and Undo. Each line
// stays a few seconds after the agent's last step, so a run of calls reads as it happens and then gets out of the way.
import { Bot } from "@lucide/vue";
import { computed, ref, watch } from "vue";

import { peers, undoAgent } from "../lib/sync/client.ts";

const SHOWN_MS = 8000;
/** When each agent's step last changed, by its id. */
const since = ref(new Map<string, number>());
const now = ref(Date.now());
let timer = 0;

watch(peers, (list, before) => {
  const was = new Map((before ?? []).map((p) => [p.id, JSON.stringify(p.step ?? null)]));
  const next = new Map(since.value);
  // A step taken while you watch: on joining, the agents' last steps are history, not news.
  for (const p of list) if (p.agent && p.step && was.has(p.id) && was.get(p.id) !== JSON.stringify(p.step)) next.set(p.id, Date.now());
  since.value = next;
  now.value = Date.now();
  window.clearInterval(timer);
  timer = window.setInterval(() => {
    now.value = Date.now();
    if ([...since.value.values()].every((t) => now.value - t > SHOWN_MS)) window.clearInterval(timer);
  }, 500);
});

const lines = computed(() => peers.value.filter((p) => p.agent && p.step && now.value - (since.value.get(p.id) ?? 0) < SHOWN_MS));
</script>

<template>
  <div v-if="lines.length" class="pointer-events-none absolute bottom-4 left-1/2 z-10 grid -translate-x-1/2 gap-1" aria-live="polite" aria-label="Agents at work">
    <div v-for="p in lines" :key="p.id" class="pointer-events-auto flex items-center gap-2 rounded-full border border-rule bg-panel/95 py-1 pr-1.5 pl-2.5 shadow-[0_4px_16px_rgb(0_0_0/0.35)]">
      <Bot class="size-3.5" :style="{ color: p.color }" aria-hidden="true" />
      <span class="font-semibold" :style="{ color: p.color }">{{ p.name }}</span>
      <span :class="p.step!.undone ? 'text-faint line-through' : 'text-ink'">{{ p.step!.label }}</span>
      <span v-if="p.step!.undone" class="text-faint">taken back</span>
      <span v-else-if="p.step!.inTab" class="pr-1.5 text-faint" title="It ran in the tab lending itself to agents: its owner undoes it there (Ctrl+Z)">in a tab</span>
      <button v-else type="button" class="rounded-full px-2 text-muted hover:bg-hover hover:text-ink" title="Take back this agent's last step" @click="undoAgent(p.id, p.step!.seq)">Undo</button>
    </div>
  </div>
</template>
