<script setup lang="ts">
// Sharing, at the right of the top bar: Share makes a room for the scene and copies its link;
// in a room, everyone here as a coloured initial (their selections show in the views in that
// colour), your name, the link again, and Leave. Others' selections are drawn here too.
import type { ViewSnapshot } from "@3js-studio/viewport";
import { Bot, Link2, LogOut, Share2, Users } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";

import { agentAddress, canLend, leave, me, myName, notice, offering, peers, roomId, share, sharedForAgent, status, undoAgent, uploading } from "../lib/sync/client.ts";
import { docVersion, model, partsOf, viewports } from "../lib/studio.ts";
import { Button } from "./ui/button/index.ts";
import { Checkbox } from "./ui/checkbox/index.ts";
import { Input } from "./ui/input/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover/index.ts";

const copied = ref(false);
const copiedAgent = ref(false);
async function copyAgent() {
  await navigator.clipboard.writeText(agentAddress());
  copiedAgent.value = true;
  setTimeout(() => (copiedAgent.value = false), 1500);
}
const open = ref(false);
const nameInput = ref<{ $el?: HTMLInputElement } | null>(null);

// In a room without a name yet: open and ask for one, so others don't see a list of Guests.
watch(status, async (s) => {
  // Not when the scene was shared just for the person's own agent (the Agent dialog): nobody else is there to see a name.
  if (s !== "connected" || myName.value.trim() || sharedForAgent.value) return;
  open.value = true;
  await nextTick();
  const el = (nameInput.value?.$el ?? document.querySelector<HTMLInputElement>("[data-name-input]")) as HTMLInputElement | null;
  el?.focus();
});

async function copyLink() {
  await navigator.clipboard?.writeText(location.href).catch(() => {});
  copied.value = true;
  setTimeout(() => (copied.value = false), 1500);
}

async function start() {
  if (await share()) await copyLink();
}

const initial = (name: string) => (name.trim()[0] ?? "?").toUpperCase();

/** Your active viewport takes on their view. */
function goTo(p: { view?: unknown }) {
  if (p.view) viewports.value?.adoptView(p.view as ViewSnapshot);
}

// Others' selections, in their colours, in every view.
watch(
  [peers, docVersion],
  () => {
    viewports.value?.setPeerSelections(
      peers.value.map((p) => ({ color: p.color, items: p.selection.filter((id) => model.doc.nodes[id]).map((id) => partsOf(id)) })),
    );
    viewports.value?.setPeerViews(peers.value.filter((p) => p.view).map((p) => ({ id: p.id, name: p.name, color: p.color, view: p.view as ViewSnapshot })));
  },
  { deep: false },
);
</script>

<template>
  <div class="flex items-center gap-1.5">
    <template v-if="roomId">
      <div class="flex -space-x-1" :title="status === 'connected' ? 'In this scene' : status === 'offline' ? 'Offline: reconnecting' : 'Connecting'">
        <component
          :is="p!.id === me?.id ? 'span' : 'button'"
          v-for="p in [me, ...peers].filter(Boolean)"
          :key="p!.id"
          :type="p!.id === me?.id ? undefined : 'button'"
          class="grid size-6 place-items-center rounded-full border-2 border-sunken text-[11px] font-semibold text-sunken"
          :class="p!.id === me?.id ? '' : 'cursor-pointer hover:border-ink'"
          :style="{ background: p!.color }"
          :title="p!.id === me?.id ? `${p!.name} (you)` : `${p!.name}: click to go to their view`"
          @click="p!.id !== me?.id && goTo(p!)"
        >
          {{ initial(p!.name) }}
        </component>
      </div>
      <span v-if="status !== 'connected'" class="text-faint" :title="notice">{{ status === "offline" ? "Offline" : status === "refused" ? "Not joined" : "Connecting…" }}</span>
    </template>
    <Popover v-model:open="open">
      <PopoverTrigger as-child>
        <button type="button" class="flex h-6 items-center gap-1.5 rounded-[3px] border border-rule bg-raised px-2.5 hover:bg-hover" :title="roomId ? 'This shared scene' : 'Edit this scene with others'">
          <component :is="roomId ? Users : Share2" class="size-3.5 text-muted" aria-hidden="true" />
          {{ roomId ? peers.length + 1 : "Share" }}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" class="w-72 border-rule bg-panel p-3 text-[12px]">
        <template v-if="!roomId">
          <p class="mb-2">Share this scene: everyone with the link edits it with you, live.</p>
          <p v-if="notice" class="mb-2 text-danger">{{ notice }}</p>
          <Button size="sm" class="w-full" :disabled="uploading" @click="start">
            <Share2 class="size-3.5" aria-hidden="true" /> Share and copy the link
          </Button>
        </template>
        <template v-else>
          <p v-if="notice" class="mb-2 text-danger">{{ notice }}</p>
          <label class="mb-2 grid gap-1">
            <span class="text-muted">Your name, as others see it</span>
            <Input ref="nameInput" v-model="myName" data-name-input placeholder="Type your name" class="h-7 text-[12px]" maxlength="40" @keydown.enter="open = false" />
          </label>
          <ul class="mb-3 grid gap-1">
            <li v-for="p in [me, ...peers].filter(Boolean)" :key="p!.id" class="flex items-center gap-2">
              <span class="size-2.5 rounded-full" :style="{ background: p!.color }" />
              {{ p!.name }}<span v-if="p!.id === me?.id" class="text-faint">(you)</span>
              <span v-if="p!.agent" class="text-faint">(agent)</span>
              <span v-if="p!.offering" class="text-faint" title="Agents with this scene's address run scripts and take pictures in this tab">(lends tab)</span>
              <span v-if="p!.selection.length" class="ml-auto text-faint">{{ p!.selection.length }} selected</span>
              <button v-if="p!.agent && p!.step && !p!.step.undone && !p!.step.inTab" type="button" class="text-muted hover:text-ink" :class="p!.selection.length ? '' : 'ml-auto'" title="Take back this agent's last step" @click="undoAgent(p!.id, p!.step.seq)">Undo</button>
            </li>
          </ul>
          <label v-if="canLend" class="mb-2 flex items-start gap-2" title="The room's agents run scripts, measure and take pictures of the views in this tab (scripts in a sandbox, cut off from your files and accounts). One tab at a time">
            <Checkbox v-model="offering" class="mt-px" />
            <span>Let agents use this tab<span class="block text-faint">Needed for scripts and pictures; their steps show in your views and Stop takes over.</span></span>
          </label>
          <div class="mb-2">
            <Button size="sm" variant="outline" class="w-full" title="The address an agent's MCP client connects to: it joins this scene as one more person here, and anyone can undo what it does" @click="copyAgent">
              <Bot class="size-3.5" aria-hidden="true" /> {{ copiedAgent ? "Copied" : "Copy agent address (MCP)" }}
            </Button>
          </div>
          <div class="flex gap-1.5">
            <Button size="sm" variant="outline" class="flex-1" @click="copyLink">
              <Link2 class="size-3.5" aria-hidden="true" /> {{ copied ? "Copied" : "Copy link" }}
            </Button>
            <Button size="sm" variant="outline" title="Leave the shared scene and keep working on your own" @click="leave">
              <LogOut class="size-3.5" aria-hidden="true" /> Leave
            </Button>
          </div>
        </template>
      </PopoverContent>
    </Popover>
  </div>
</template>
