<script setup lang="ts">
// File > New Project and Open Project (lib/project/project.ts).
// - With the local server (development): a folder chosen with Browse (the studio's file dialog over this computer's
//   folders) or its full path typed, and for Open the projects this computer has made or opened, a click away.
// - In the published studio: in Chrome and Edge the browser's folder picker (Choose Folder), the folders picked before
//   listed for Open; in Firefox and Safari, which have no folder access, a project in the browser's private storage, made
//   by name, those there listed for Open, with how much the browser lets it keep.
// Agents do the same by path with the page tools project_new and project_open.
import { computed, nextTick, ref, watch } from "vue";

import { canPickFolder, storageRoom } from "../lib/project/browser.ts";
import { browseFolder } from "../lib/project/fileDialog.ts";
import { knownProjects, makeProject, openProject, projectDialog, projectInFolder, serverProjects, tabProject } from "../lib/project/project.ts";
import { sizeText } from "../lib/project/sequences.ts";
import { programIn } from "../lib/program/program.ts";
import ProgramFolders from "./ProgramFolders.vue";
import ToolWindow from "./ToolWindow.vue";

const path = ref("");
const name = ref("");
const problem = ref("");
const busy = ref(false);
const known = ref<{ root: string; name: string; there: boolean; backend?: "folder" | "private" }[]>([]);
const field = ref<HTMLInputElement | null>(null);
const making = computed(() => projectDialog.value === "new");
/** The published studio in Chrome or Edge: a folder the person picks. */
const picks = !serverProjects && canPickFolder();
/** The published studio elsewhere: the browser's private storage. */
const keeps = !serverProjects && !picks;
const room = ref<{ usage: number; quota: number; persisted: boolean } | null>(null);

watch(projectDialog, async (open) => {
  if (!open) return;
  problem.value = "";
  name.value = "";
  path.value = open === "open" && serverProjects ? (tabProject.value?.root ?? "") : "";
  known.value = open === "open" ? (await knownProjects()).filter((p) => p.there) : [];
  room.value = keeps ? await storageRoom() : null;
  await nextTick();
  field.value?.focus();
});

/** Chrome and Edge: the folder picker; New makes the project in the folder picked, Open opens the one there. */
async function chooseFolder() {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    if (await projectInFolder(making.value, name.value.trim() || undefined)) projectDialog.value = null;
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}

/** A project this browser knows, opened from a click (so the browser may ask for a picked folder's permission). */
async function openKnown(root: string) {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    await openProject(root, true);
    projectDialog.value = null;
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}

/** Browse: New takes the folder chosen (made if it isn't there), Open opens the project chosen at once. */
async function browse() {
  const chosen = await browseFolder({ title: making.value ? "New Project: choose its folder" : "Open Project", current: path.value.trim() || tabProject.value?.root, makes: making.value });
  if (chosen === null) return;
  path.value = chosen;
  if (!making.value) return go(chosen);
  // Its end, the folder's own name, in view.
  await nextTick();
  if (field.value) field.value.scrollLeft = field.value.scrollWidth;
}

async function go(root = path.value) {
  if (keeps && making.value) root = name.value;
  if (!root.trim() || busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    if (keeps && making.value) await makeProject(root.trim(), root.trim());
    else if (making.value) await makeProject(root.trim(), name.value.trim() || undefined);
    else await openProject(root.trim());
    projectDialog.value = null;
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ToolWindow v-if="projectDialog" name="project" :title="making ? 'New Project' : 'Open Project'" :width="460" @close="projectDialog = null">
    <!-- The local server: a folder's full path, typed or Browsed. -->
    <form v-if="serverProjects" class="grid gap-2 p-3" @submit.prevent="go()">
      <p class="text-faint">
        {{
          making
            ? "A folder on this computer for this production: it gets project.json, scenes, assets, renders and exports folders, and an AGENTS.md. Files are then named by their path in it."
            : "A project's folder on this computer: the one holding its project.json."
        }}
      </p>
      <label class="grid gap-1">
        <span class="text-muted">Folder</span>
        <span class="flex min-w-0 gap-1">
          <input
            ref="field"
            v-model="path"
            class="h-7 min-w-0 flex-1 rounded-[3px] border border-rule bg-raised px-2 text-ink"
            placeholder="Browse, or type the folder's full path"
            spellcheck="false"
          />
          <button type="button" class="h-7 shrink-0 rounded-[3px] border border-rule bg-raised px-3 hover:bg-hover" @click="browse">Browse…</button>
        </span>
      </label>
      <label v-if="making" class="grid gap-1">
        <span class="text-muted">Name</span>
        <input v-model="name" class="h-7 rounded-[3px] border border-rule bg-raised px-2 text-ink" placeholder="The folder's name" />
      </label>
      <p v-if="problem" class="text-danger">{{ problem }}</p>
      <div class="flex justify-end gap-2">
        <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised px-3 hover:bg-hover" @click="projectDialog = null">Cancel</button>
        <button type="submit" class="h-7 rounded-[3px] border border-rule bg-raised px-3 hover:bg-hover" :disabled="busy || !path.trim()">
          {{ making ? "Make" : "Open" }}
        </button>
      </div>
      <template v-if="!making && known.length">
        <p class="mt-1 text-muted">Projects on this computer</p>
        <ul class="max-h-60 divide-y divide-rule overflow-y-auto rounded-[3px] border border-rule">
          <li v-for="p in known" :key="p.root" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-1.5">
            <div class="min-w-0">
              <div class="truncate">{{ p.name }}</div>
              <div class="truncate text-faint" :title="p.root">{{ p.root }}</div>
            </div>
            <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" @click="go(p.root)">Open</button>
          </li>
        </ul>
      </template>
    </form>

    <!-- The published studio: a folder picked (Chrome, Edge), or the browser's private storage (Firefox, Safari). -->
    <form v-else class="grid gap-2 p-3" @submit.prevent="picks ? chooseFolder() : go()">
      <p class="text-faint">
        <template v-if="picks">
          {{
            making
              ? "Choose a folder on this computer for this production: it gets project.json, scenes, assets, renders and exports folders, and an AGENTS.md; nothing there is written over. The browser asks to let the studio edit it."
              : "Choose a project's folder on this computer: the one holding its project.json."
          }}
        </template>
        <template v-else>
          {{
            making
              ? "This browser can't open a folder on this computer, so the project lives in its private storage: files come in with File > Add Files or Add Folder, and the project goes out with File > Download Project (a zip)."
              : "The projects in this browser's private storage."
          }}
        </template>
      </p>
      <label v-if="making" class="grid gap-1">
        <span class="text-muted">Name</span>
        <input ref="field" v-model="name" class="h-7 rounded-[3px] border border-rule bg-raised px-2 text-ink" :placeholder="picks ? 'The folder\'s name' : 'The project\'s name'" spellcheck="false" />
      </label>
      <p v-if="keeps && room" class="text-faint">
        This browser lets the studio keep {{ sizeText(room.quota) }} ({{ sizeText(room.usage) }} used){{ room.persisted ? "." : "; it may ask to keep it for good." }}
      </p>
      <p v-if="problem" class="text-danger">{{ problem }}</p>
      <div class="flex justify-end gap-2">
        <button type="button" class="h-7 rounded-[3px] border border-rule bg-raised px-3 hover:bg-hover" @click="projectDialog = null">Cancel</button>
        <button v-if="picks" type="submit" class="h-7 rounded-[3px] border border-rule bg-raised px-3 hover:bg-hover" :disabled="busy">Choose Folder…</button>
        <button v-else-if="making" type="submit" class="h-7 rounded-[3px] border border-rule bg-raised px-3 hover:bg-hover" :disabled="busy || !name.trim()">Make</button>
      </div>
      <template v-if="!making">
        <p v-if="known.length" class="mt-1 text-muted">{{ picks ? "Projects opened in this browser" : "Projects in this browser" }}</p>
        <p v-else-if="keeps" class="text-faint">None yet: File > New Project makes one.</p>
        <ul v-if="known.length" class="max-h-60 divide-y divide-rule overflow-y-auto rounded-[3px] border border-rule">
          <li v-for="p in known" :key="p.root" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-1.5">
            <div class="min-w-0">
              <div class="truncate">{{ p.name }}</div>
              <div class="truncate text-faint">{{ p.backend === "folder" ? "A folder on this computer" : "This browser's private storage" }}</div>
            </div>
            <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" :disabled="busy" @click="openKnown(p.root)">Open</button>
          </li>
        </ul>
      </template>
    </form>
    <ProgramFolders v-if="programIn" :making="making" @opened="projectDialog = null" />
  </ToolWindow>
</template>
