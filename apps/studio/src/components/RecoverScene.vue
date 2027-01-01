<script setup lang="ts">
// File > Recover Scene: work that would otherwise be lost (lib/files.ts, sessions): scenes with changes no file holds,
// from tabs no longer open or from this tab before a New, newest first. Opening one puts it in this tab; this tab's own
// scene stays recoverable if no file holds it, so nothing is lost by choosing. Max's Autoback, as a list.
import { ref, watch } from "vue";

import { FOLDER_SILENT, openKept, recoverable, recoverOpen, type SessionInfo } from "../lib/files.ts";
import { contents } from "../lib/keeping.ts";
import { INSTALLED, place } from "../lib/program/installed.ts";
import ToolWindow from "./ToolWindow.vue";

const sessions = ref<SessionInfo[]>([]);
/** The project's folder didn't answer: what only it has isn't in the list. */
const folderSilent = ref(false);
const loading = ref(false);
async function refresh() {
  loading.value = true;
  try {
    ({ sessions: sessions.value, folderSilent: folderSilent.value } = await recoverable());
  } finally {
    loading.value = false;
  }
}
watch(recoverOpen, (open) => open && void refresh(), { immediate: true });

const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

async function open(s: SessionInfo) {
  await openKept(s.id);
  recoverOpen.value = false;
}
</script>

<template>
  <ToolWindow v-if="recoverOpen" name="recover-scene" title="Recover Scene" :width="400" @close="recoverOpen = false">
    <div class="p-3">
      <p class="mb-2 text-faint">Unsaved scenes from {{ place }}s you closed, and from this {{ place }} before File > New. Opening one brings it into this {{ place }}.</p>
      <p v-if="INSTALLED" class="mb-2 text-faint">Scenes you made at 3js.studio are kept by that page: open it there, save the scene to a file, and open the file here.</p>
      <p v-if="loading && !sessions.length" class="text-muted">Looking…</p>
      <p v-else-if="!sessions.length && !folderSilent" class="text-muted">Nothing to recover: every closed scene was saved to a file or was empty.</p>
      <ul v-else-if="sessions.length" class="max-h-80 divide-y divide-rule overflow-y-auto rounded-[3px] border border-rule">
        <li v-for="s in sessions" :key="s.id" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-1.5">
          <div class="min-w-0">
            <div class="truncate">{{ s.name }}<span v-if="s.sample.length" class="text-faint">: {{ s.sample.join(", ") }}{{ s.objects > s.sample.length ? "…" : "" }}</span></div>
            <div class="text-faint">
              {{ contents(s) }} · {{ ago(s.savedAt) }}
            </div>
          </div>
          <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" @click="open(s)">
            Open here
          </button>
        </li>
      </ul>
      <div v-if="folderSilent && !(loading && !sessions.length)" class="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <p class="text-muted" role="status">{{ FOLDER_SILENT }}</p>
        <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-50" :disabled="loading" @click="refresh">
          {{ loading ? "Looking…" : "Look again" }}
        </button>
      </div>
    </div>
  </ToolWindow>
</template>
