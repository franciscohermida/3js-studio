<script setup lang="ts">
// Max's command panel: its six tabs where hands expect them (Create, Modify, Hierarchy and Utilities built so far), and Notes, the
// studio's own: notes drawn on the scene for an agent.
import { Hammer, Monitor, Move3d, Network, SlidersHorizontal, SquarePlus, StickyNote } from "@lucide/vue";
import { ref } from "vue";

import CreatePanel from "./CreatePanel.vue";
import HierarchyPanel from "./HierarchyPanel.vue";
import ModifyPanel from "./ModifyPanel.vue";
import NotesPanel from "./NotesPanel.vue";
import UtilitiesPanel from "./UtilitiesPanel.vue";

const TABS = [
  { name: "Create", icon: SquarePlus, ready: true },
  { name: "Modify", icon: SlidersHorizontal, ready: true },
  { name: "Hierarchy", icon: Network, ready: true },
  { name: "Motion", icon: Move3d, ready: false },
  { name: "Display", icon: Monitor, ready: false },
  { name: "Utilities", icon: Hammer, ready: true },
  { name: "Notes", icon: StickyNote, ready: true },
];
const tab = ref("Create");
</script>

<template>
  <aside class="flex min-h-0 flex-col border-t border-rule bg-panel md:border-t-0 md:border-l" aria-label="Command panel">
    <nav class="grid grid-cols-7 border-b border-rule bg-sunken" aria-label="Command panel tabs">
      <button
        v-for="t in TABS"
        :key="t.name"
        type="button"
        class="relative flex h-8 items-center justify-center"
        :class="t.name === tab ? 'bg-panel text-sodium' : t.ready ? 'text-muted hover:text-ink' : 'text-faint'"
        :disabled="!t.ready"
        :aria-current="t.name === tab ? 'page' : undefined"
        :title="t.ready ? t.name : `${t.name}: not built yet`"
        @click="tab = t.name"
      >
        <component :is="t.icon" class="size-4" aria-hidden="true" />
        <span class="sr-only">{{ t.name }}</span>
        <span v-if="t.name === tab" class="absolute inset-x-2 top-0 h-0.5 bg-sodium" />
      </button>
    </nav>
    <CreatePanel v-if="tab === 'Create'" class="min-h-0 flex-1" />
    <HierarchyPanel v-else-if="tab === 'Hierarchy'" class="min-h-0 flex-1" />
    <UtilitiesPanel v-else-if="tab === 'Utilities'" class="min-h-0 flex-1" />
    <NotesPanel v-else-if="tab === 'Notes'" class="min-h-0 flex-1" />
    <ModifyPanel v-else class="min-h-0 flex-1" />
  </aside>
</template>
