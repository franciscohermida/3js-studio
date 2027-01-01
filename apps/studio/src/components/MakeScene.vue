<script setup lang="ts">
// Asked by Make a Scene: what the selected objects are to be called as a scene of their own.
import { computed, ref, watch } from "vue";

import { sayInside } from "../lib/inside.ts";
import { folderFor, makeScene, making } from "../lib/makeScene.ts";
import { model } from "../lib/studio.ts";
import { Button } from "./ui/button/index.ts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog/index.ts";
import { Input } from "./ui/input/index.ts";

const name = ref("");
const said = ref("");
const busy = ref(false);
// Kept as it closes: a heavy scene holds the page while it is drawn anew, with the dialog still fading.
watch(making, (m) => m && ((name.value = m.name ?? ""), (said.value = "")));
const names = computed(() => making.value?.ids.map((id) => model.doc.nodes[id]?.name).filter(Boolean) ?? []);
async function ok() {
  const m = making.value;
  if (!m || busy.value || !folderFor(name.value)) return;
  busy.value = true;
  try {
    await makeScene(m.ids, name.value);
    sayInside(`${name.value.trim()} is a scene of its own now, open here: what was in it is still picked and moved one by one.`);
    making.value = null;
  } catch (error) {
    said.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Dialog :open="!!making" @update:open="(open) => !open && !busy && (making = null)">
    <DialogContent class="max-w-96 gap-3 border-rule bg-panel p-4 text-[12px]" @keydown.enter.prevent="ok">
      <DialogHeader>
        <DialogTitle class="text-[13px]">Make a Scene</DialogTitle>
        <DialogDescription class="text-[12px] text-muted">
          {{ names.length > 4 ? `${names.length} objects` : names.join(", ") }} {{ names.length > 1 ? "go" : "goes" }} into a scene of {{ names.length > 1 ? "their" : "its" }} own, placed here where {{ names.length > 1 ? "they stand" : "it stands" }}. It can be placed again, here and in other scenes.
        </DialogDescription>
      </DialogHeader>
      <label class="grid grid-cols-[4rem_1fr] items-center gap-2">
        <span class="text-muted">Name</span>
        <Input v-model="name" class="h-7 text-[12px]" autofocus />
      </label>
      <p class="text-muted">Written as {{ folderFor(name) || "…" }}/v1.scene.json. Undo brings the objects back here, and leaves the file.</p>
      <p v-if="said" class="text-danger" role="alert">{{ said }}</p>
      <DialogFooter>
        <Button variant="outline" size="sm" :disabled="busy" @click="making = null">Cancel</Button>
        <Button size="sm" :disabled="busy || !folderFor(name)" @click="ok">Make Scene</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
