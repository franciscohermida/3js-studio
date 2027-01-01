<script setup lang="ts">
// Said wherever agents are let in (the Agent window, the Share panel) while this person's own can edit a scene its link doesn't let them edit:
// until when, and the one press that ends it.
import { computed } from "vue";

import { endAgents, ownAgents, sharedAs, status } from "../lib/sync/client.ts";
import { Button } from "./ui/button/index.ts";

const until = computed(() => {
  const at = ownAgents.value?.until;
  if (!at) return "";
  const time = new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return new Date(at).toDateString() === new Date().toDateString() ? time : `${time} tomorrow`;
});
// What the scene's link gives, it gives them too: an agent has the address.
const left = computed(() => (sharedAs.value?.access === "edit" ? "Their key ends now. The scene's link still lets anyone who has it edit, them too: change that in Share" : sharedAs.value?.access === "view" ? "They can't edit any more, from now, though the link still lets them look. What they made stays" : "They can't open the scene any more, from now. What they made stays"));
</script>

<template>
  <div v-if="until" class="flex items-center gap-2" data-agents-let-in>
    <p class="flex-1">Agents you gave the prompt or the address to can edit this scene until {{ until }}.{{ sharedAs?.access === "edit" ? " So can anyone with its link." : "" }}</p>
    <Button size="sm" variant="outline" :title="left" :disabled="status !== 'connected'" data-agents-end @click="endAgents">Take back</Button>
  </div>
</template>
