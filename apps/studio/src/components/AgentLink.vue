<script setup lang="ts">
// An agent driving this tab from the browser (lib/agentLink.ts): a thin accent border round the views while it works,
// and a chip saying what it is doing, then that it is done and the scene is the person's again. Stop takes over at
// once (its calls fail until Resume); each of its steps is an undo step like any other. The point is the hybrid: watch
// the agent work, then carry on by hand.
import { agent, forgetAgent, resumeAgent, stopAgent } from "../lib/agentLink.ts";
</script>

<template>
  <template v-if="agent.connected">
    <div
      class="pointer-events-none absolute inset-0 z-20 rounded-[2px] transition-[box-shadow] duration-500"
      :class="agent.busy ? 'agent-working' : agent.thinking ? 'agent-thinking' : ''"
      aria-hidden="true"
    />
    <div class="absolute top-2 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-rule bg-panel/95 py-1 pr-1 pl-3 text-[12px] shadow" role="status" aria-live="polite">
      <span class="size-2 shrink-0 rounded-full" :class="agent.stopped ? 'bg-[#ff6b5e]' : agent.busy ? 'animate-pulse bg-sodium' : agent.thinking ? 'bg-sodium' : 'bg-[#6fbf8a]'" aria-hidden="true" />
      <span v-if="agent.stopped">Agent stopped: the scene is yours</span>
      <span v-else-if="agent.busy" class="max-w-80 truncate">Agent working: {{ agent.step }}</span>
      <span v-else-if="agent.thinking" class="max-w-80 truncate" title="Between its calls: it is reading what it made and writing its next step">Agent thinking · last: {{ agent.step }}</span>
      <span v-else title="No call from it for three minutes">Agent quiet: your turn</span>
      <button v-if="!agent.stopped" type="button" class="h-6 rounded-full border border-rule bg-raised px-2.5 hover:bg-hover" title="Stop the agent: its calls fail until you resume" @click="stopAgent">Stop</button>
      <button v-else type="button" class="h-6 rounded-full border border-rule bg-raised px-2.5 hover:bg-hover" title="Let the agent carry on" @click="resumeAgent">Resume</button>
      <button v-if="!agent.stopped" type="button" class="h-6 rounded-full px-2 text-faint hover:bg-hover" title="Hide this until an agent says hello again" @click="forgetAgent">✕</button>
    </div>
  </template>
</template>

<style scoped>
.agent-working {
  box-shadow: inset 0 0 0 2px rgb(240 178 62 / 0.75), inset 0 0 18px rgb(240 178 62 / 0.18);
  animation: agent-breathe 2.4s ease-in-out infinite;
}
.agent-thinking {
  box-shadow: inset 0 0 0 1px rgb(240 178 62 / 0.4);
}
@keyframes agent-breathe {
  50% {
    box-shadow: inset 0 0 0 2px rgb(240 178 62 / 0.45), inset 0 0 10px rgb(240 178 62 / 0.08);
  }
}
@media (prefers-reduced-motion: reduce) {
  .agent-working {
    animation: none;
  }
}
</style>
