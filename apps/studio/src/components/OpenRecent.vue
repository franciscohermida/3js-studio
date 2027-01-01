<script setup lang="ts">
// File > Open Recent, in the installed studio: the scenes last opened from the disk or saved to it, newest first, as the program
// keeps them (project/disk.ts). One whose file is gone stays listed, and says so.
import { ref, watch } from "vue";

import { openFromDisk } from "../lib/files.ts";
import { INSTALLED } from "../lib/program/installed.ts";
import { diskScene, recentScenes, type RecentScene } from "../lib/project/disk.ts";
import { actions } from "../lib/studio.ts";
import ToolWindow from "./ToolWindow.vue";

const open = ref(false);
if (INSTALLED) actions.register("file.recent", () => (open.value = !open.value));
const scenes = ref<RecentScene[] | null>(null);
const said = ref("");
watch(open, async (is) => {
  if (!is) return;
  said.value = "";
  try {
    scenes.value = await recentScenes();
  } catch (error) {
    said.value = error instanceof Error ? error.message : String(error);
  }
});
async function take(scene: RecentScene) {
  open.value = false;
  await openFromDisk(scene, { person: true });
}
</script>

<template>
  <ToolWindow v-if="open" name="open-recent" title="Open Recent" :width="460" @close="open = false">
    <div class="p-3">
      <p v-if="said" class="text-danger" role="alert">{{ said }}</p>
      <p v-else-if="!scenes" class="text-muted">Looking…</p>
      <p v-else-if="!scenes.length" class="text-muted">No scene was opened from this computer yet: File > Open.</p>
      <ul v-else class="max-h-96 divide-y divide-rule overflow-y-auto rounded-[3px] border border-rule">
        <li v-for="s in scenes" :key="s.id">
          <button type="button" class="block w-full px-2 py-1.5 text-left hover:bg-hover disabled:opacity-60" :disabled="s.gone" :title="s.path" @click="take(s)">
            <span class="block truncate">{{ s.name }}<span v-if="s.gone" class="text-danger">: its file isn't there now</span><span v-else-if="s.id === diskScene?.id" class="text-faint">: open here</span></span>
            <span class="block truncate text-faint">{{ s.folder }}</span>
          </button>
        </li>
      </ul>
    </div>
  </ToolWindow>
</template>
