<script setup lang="ts">
// File > Locate Files, in the installed studio: the files the open scene names that weren't found, with what names each, and the
// folders searched for them after the scene's own (Max's External Files). Locating one finds the rest that lie the same way beside it.
import { ref, watch } from "vue";

import { problem } from "../lib/studio.ts";
import { addSearchFolder, diskScene, type SearchFolder, searchFolders, setSearchFolders } from "../lib/project/disk.ts";
import { locate, locateOpen, lookAgain, notFound } from "../lib/project/notFound.ts";
import ToolWindow from "./ToolWindow.vue";

const folders = ref<SearchFolder[]>([]);
const said = ref("");
const busy = ref(false);
async function attempt(run: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true;
  said.value = "";
  try {
    await run();
  } catch (error) {
    said.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
watch(locateOpen, (open) => open && void attempt(async () => (folders.value = await searchFolders())), { immediate: true });

const find = (m: (typeof notFound.value)[number], choice?: number) =>
  attempt(async () => {
    const found = await locate(m, choice);
    if (found && found > 1) said.value = `${found - 1} more ${found === 2 ? "was" : "were"} found beside it.`;
    if (found) problem.value = "";
  });
const change = (next: SearchFolder[]) =>
  attempt(async () => {
    folders.value = await setSearchFolders(next);
    await lookAgain();
  });
const add = () =>
  attempt(async () => {
    const next = await addSearchFolder();
    if (!next) return;
    folders.value = next;
    await lookAgain();
  });
function up(k: number) {
  const next = [...folders.value];
  next.splice(k - 1, 0, ...next.splice(k, 1));
  void change(next);
}
const nameOf = (path: string) => path.split(/[\\/]/).at(-1);
const button = "h-6 shrink-0 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-50";
</script>

<template>
  <ToolWindow v-if="locateOpen" name="locate-files" title="Locate Files" :width="520" folds @close="locateOpen = false">
    <div class="min-h-0 overflow-y-auto p-3">
      <p v-if="!diskScene" class="text-muted">The files of a scene opened from this computer are listed here: File > Open.</p>
      <template v-else>
        <p v-if="!notFound.length" class="text-muted">Every file {{ diskScene.name }} names was found.</p>
        <template v-else>
          <p class="mb-2 text-faint">{{ notFound.length === 1 ? "A file" : `${notFound.length} files` }} this scene names {{ notFound.length === 1 ? "wasn't" : "weren't" }} found. Show where one is, and the others that lie the same way are found beside it.</p>
          <ul class="max-h-80 divide-y divide-rule overflow-y-auto rounded-[3px] border border-rule">
            <li v-for="m in notFound" :key="`${m.file.from?.path}|${m.file.name}`" class="px-2 py-1.5">
              <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                <div class="min-w-0">
                  <div class="truncate" :title="m.file.name">{{ nameOf(m.file.name) }}</div>
                  <div class="truncate text-faint" :title="[...m.by].join(', ')">{{ [...m.by].slice(0, 3).join(", ") }}{{ m.by.size > 3 ? ` and ${m.by.size - 3} more` : "" }}<template v-if="m.file.from">, in {{ m.file.from.path }}</template></div>
                </div>
                <button type="button" :class="button" :disabled="busy" :aria-label="`Locate ${nameOf(m.file.name)}`" @click="find(m)">Locate…</button>
              </div>
              <p class="text-muted">{{ m.file.missing }}<template v-if="m.file.stopped"> ({{ m.file.stopped }})</template></p>
              <ul v-if="m.file.choices?.length" class="mt-1 grid gap-1">
                <li v-for="(choice, k) in m.file.choices" :key="choice" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <span class="truncate text-faint" :title="choice">{{ choice }}</span>
                  <button type="button" :class="button" :disabled="busy" :aria-label="`Use ${choice}`" @click="find(m, k)">Use</button>
                </li>
              </ul>
            </li>
          </ul>
        </template>
        <button type="button" class="mt-2" :class="button" :disabled="busy" @click="attempt(lookAgain)">{{ busy ? "Looking…" : "Look Again" }}</button>
      </template>

      <h3 class="mt-4 mb-1 text-muted">Search folders</h3>
      <p class="mb-2 text-faint">Looked in for every scene's files, in this order, after the scene's own folder and those above it.</p>
      <ul v-if="folders.length" class="mb-2 divide-y divide-rule rounded-[3px] border border-rule">
        <li v-for="(f, k) in folders" :key="f.path" class="flex items-center gap-2 px-2 py-1">
          <span class="min-w-0 flex-1 truncate" :title="f.path">{{ f.path }}</span>
          <label class="flex shrink-0 items-center gap-1 text-muted"><input type="checkbox" :checked="f.deep" :disabled="busy" @change="change(folders.map((x) => (x === f ? { ...x, deep: !x.deep } : x)))" />Subfolders</label>
          <button type="button" :class="button" :disabled="busy || !k" :aria-label="`Search ${f.path} earlier`" @click="up(k)">Up</button>
          <button type="button" :class="button" :disabled="busy" :aria-label="`Stop searching ${f.path}`" @click="change(folders.filter((x) => x !== f))">Remove</button>
        </li>
      </ul>
      <button type="button" :class="button" :disabled="busy" @click="add">Add Folder…</button>
      <p v-if="said" class="mt-2 break-words" role="status">{{ said }}</p>
    </div>
  </ToolWindow>
</template>
