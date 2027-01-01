<script setup lang="ts">
// The folders the person gave the local program, in New and Open Project: a click opens one, with nothing to pick or allow, or makes
// it a project. A folder is added by the person: in a dialog of the computer's own, which the program opens, or in a development build's terminal.
import { computed, onMounted, ref } from "vue";

import { INSTALLED } from "../lib/program/installed.ts";
import { askProgram, saidBy } from "../lib/program/program.ts";
import { openInProgram, programFolders } from "../lib/project/project.ts";

const props = defineProps<{ making: boolean }>();
const emit = defineEmits<{ opened: [] }>();
const folders = ref<Awaited<ReturnType<typeof programFolders>>>([]);
const shown = computed(() => folders.value.filter((f) => f.there !== props.making));
const problem = ref("");
const look = async () => (folders.value = await programFolders());
onMounted(look);

let busy = false;
async function take(root: string) {
  if (busy) return;
  busy = true;
  problem.value = "";
  try {
    await openInProgram(root, props.making);
    emit("opened");
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy = false;
  }
}
/** The program asks the person for the folder: this page learns which only once it is given. */
async function add() {
  if (busy) return;
  busy = true;
  problem.value = "";
  try {
    const answer = await askProgram("/folder", { method: "POST", body: "{}" });
    if (!answer.ok) throw new Error(await saidBy(answer));
    const { root } = (await answer.json()) as { root: string | null };
    await look();
    // One that is a project already isn't among those to make, nor one that isn't among those to open
    if (root && !shown.value.some((f) => f.root === root)) problem.value = props.making ? `${root} is a project already: File > Open Project lists it.` : `${root} isn't a project yet: File > New Project makes it one.`;
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy = false;
  }
}
const button = "h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover";
</script>

<template>
  <section class="grid gap-2 border-t border-rule p-3" aria-label="Folders given to the local program">
    <div class="flex items-center justify-between gap-2">
      <p class="text-muted">{{ making ? "Folders given to the local program, not projects yet" : "Projects given to the local program" }}</p>
      <button v-if="INSTALLED" type="button" :class="button" @click="add">Add a Folder…</button>
      <button v-else type="button" :class="button" @click="look">Look again</button>
    </div>
    <p v-if="!shown.length" class="text-faint">{{ INSTALLED ? "None yet. 3js Studio reads and writes only in the folders you add." : "None. In the program's terminal, type add and the folder's path, or drop the folder there and press Enter." }}</p>
    <ul v-else class="max-h-60 divide-y divide-rule overflow-y-auto rounded-[3px] border border-rule">
      <li v-for="f in shown" :key="f.root" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-1.5">
        <div class="min-w-0">
          <div class="truncate">{{ f.name }}</div>
          <div class="truncate text-faint" :title="f.root">{{ f.root }}</div>
        </div>
        <button type="button" :class="button" @click="take(f.root)">{{ making ? "Make" : "Open" }}</button>
      </li>
    </ul>
    <p v-if="problem" class="text-danger">{{ problem }}</p>
  </section>
</template>
