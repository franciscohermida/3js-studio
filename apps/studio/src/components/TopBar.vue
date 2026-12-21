<script setup lang="ts">
// The source link in the top bar.
const SOURCE_URL = "https://github.com/franciscohermida/3js-studio";
import { chordFor } from "@3js-studio/behaviour";
import { FolderOpen } from "@lucide/vue";
import { onMounted, ref } from "vue";

import { unsavedChanges } from "../lib/files.ts";
import { whereProjectIs } from "../lib/project/browser.ts";
import { projectToReopen, reopenProject, tabProject } from "../lib/project/project.ts";
import { projectWork } from "../lib/project/projectFiles.ts";
import { sizeText } from "../lib/project/sequences.ts";
import { actions, fileName, keymap, open } from "../lib/studio.ts";
import MenuBar from "./MenuBar.vue";
import AgentPrompt from "./AgentPrompt.vue";
import SharePanel from "./SharePanel.vue";

// While developing, open-formats' fixtures are a click away (vite.config.ts serves them).
const samples = ref<string[]>([]);
const sample = ref("");
onMounted(async () => {
  if (!import.meta.env.DEV) return;
  const response = await fetch("/@samples").catch(() => null);
  if (response?.ok) samples.value = await response.json();
});

async function openSample() {
  const name = sample.value;
  sample.value = "";
  if (!name) return;
  const response = await fetch(`/@samples/${encodeURIComponent(name)}`);
  if (response.ok) await open(name, new Uint8Array(await response.arrayBuffer()));
}
</script>

<template>
  <header class="flex h-9 min-w-0 items-stretch border-b border-rule bg-sunken pl-3">
    <div class="flex items-center gap-2 pr-4">
      <svg viewBox="0 0 16 16" class="size-4" aria-hidden="true">
        <rect x="1" y="1" width="6" height="6" fill="#5d6976" />
        <rect x="9" y="1" width="6" height="6" fill="#5d6976" />
        <rect x="1" y="9" width="6" height="6" fill="#5d6976" />
        <rect
          x="9.5"
          y="9.5"
          width="5"
          height="5"
          fill="none"
          stroke="#f0b23e"
          stroke-width="1.4"
        />
      </svg>
      <span class="hidden text-[13px] font-semibold tracking-tight whitespace-nowrap sm:inline"
        >3js Studio</span
      >
    </div>
    <MenuBar class="mr-3 self-center" />
    <div class="flex min-w-0 items-end">
      <!-- The tab's project (File > New Project, Open Project), its folder in the tooltip. -->
      <button
        v-if="tabProject"
        type="button"
        class="mr-1 mb-1 flex h-6 max-w-56 items-center gap-1.5 self-center rounded-[3px] border border-rule px-2 text-muted hover:bg-hover"
        :title="`Project ${tabProject.name}: ${whereProjectIs(tabProject)}`"
        @click="actions.run('file.openProject')"
      >
        <FolderOpen class="size-3.5 shrink-0" aria-hidden="true" />
        <span class="truncate text-ink">{{ tabProject.name }}</span>
      </button>
      <!-- A picked folder's project the tab was in: the browser asks again for permission, on this click. -->
      <button
        v-else-if="projectToReopen"
        type="button"
        class="mr-1 mb-1 flex h-6 max-w-64 items-center gap-1.5 self-center rounded-[3px] border border-sodium/60 px-2 text-sodium hover:bg-hover"
        :title="`This tab's project, ${projectToReopen.name}: the browser asks to let the studio open its folder again`"
        @click="reopenProject()"
      >
        <FolderOpen class="size-3.5 shrink-0" aria-hidden="true" />
        <span class="truncate">Reopen {{ projectToReopen.name }}</span>
      </button>
      <span v-if="projectWork" class="mr-2 mb-1 self-center truncate text-muted tabular-nums" role="status">
        {{ projectWork.what }}: {{ sizeText(projectWork.done) }} of {{ sizeText(projectWork.of) }}
      </span>
      <div
        class="flex h-7 max-w-72 items-center rounded-t-[3px] border border-b-0 border-rule bg-panel px-3"
        :title="(fileName || 'Untitled') + (unsavedChanges ? ': changes not saved to a file' : '')"
      >
        <span class="truncate" :class="fileName ? 'text-ink' : 'text-muted'">{{
          fileName || "Untitled"
        }}</span>
        <span v-if="unsavedChanges" class="ml-1.5 size-1.5 shrink-0 rounded-full bg-muted" aria-label="Changes not saved to a file" />
      </div>
    </div>
    <div class="ml-auto flex shrink-0 items-center gap-2 pl-2 pr-2">
      <AgentPrompt />
      <SharePanel />
      <label v-if="samples.length" class="hidden items-center gap-1.5 text-muted sm:flex">
        <span class="sr-only md:not-sr-only">Samples</span>
        <select
          v-model="sample"
          class="h-6 max-w-44 rounded-[3px] border border-rule bg-raised px-1.5 text-ink hover:bg-hover"
          @change="openSample"
        >
          <option value="">Open a sample…</option>
          <option v-for="s in samples" :key="s" :value="s">
            {{ s.replace(/-2027\.max$/, "").replace(/\.max$/, "") }}
          </option>
        </select>
      </label>
      <button
        type="button"
        class="flex h-6 items-center gap-1.5 rounded-[3px] border border-rule bg-raised px-2.5 hover:bg-hover"
        @click="actions.run('file.open')"
      >
        <FolderOpen class="size-3.5 text-muted" aria-hidden="true" />
        Open
        <kbd class="hidden font-sans text-faint sm:inline">{{ chordFor(keymap, "file.open") }}</kbd>
      </button>
      <a
        v-if="SOURCE_URL"
        :href="SOURCE_URL"
        target="_blank"
        rel="noopener"
        class="grid size-7 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink"
        title="Source on GitHub"
      >
        <!-- GitHub's mark (Lucide has no brand icons). -->
        <svg viewBox="0 0 16 16" class="size-4" fill="currentColor" aria-hidden="true">
          <path
            d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
          />
        </svg>
        <span class="sr-only">Source on GitHub</span>
      </a>
    </div>
  </header>
</template>
