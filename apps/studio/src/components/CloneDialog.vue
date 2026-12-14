<script setup lang="ts">
// Max's Clone Options: Copy, Instance or Reference; the number of copies when Shift+drag cloned;
// the name of the first clone.
import { ref, watch } from "vue";

import { clone, type CloneMode, cloneRequest } from "../lib/clone.ts";
import { Button } from "./ui/button/index.ts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog/index.ts";
import { Input } from "./ui/input/index.ts";

const mode = ref<CloneMode>("copy");
const copies = ref(1);
const name = ref("");
watch(cloneRequest, (r) => {
  if (r) name.value = r.name;
});

const MODES: { id: CloneMode; label: string; hint: string }[] = [
  { id: "copy", label: "Copy", hint: "A new object of its own." },
  { id: "instance", label: "Instance", hint: "The same object: a change to either changes both." },
  { id: "reference", label: "Reference", hint: "Made from the original, with modifiers of its own above it." },
];

function ok() {
  const r = cloneRequest.value;
  if (!r) return;
  cloneRequest.value = null;
  clone(r, mode.value, copies.value, name.value.trim() || r.name);
}
</script>

<template>
  <Dialog :open="!!cloneRequest" @update:open="(open) => !open && (cloneRequest = null)">
    <DialogContent class="max-w-80 gap-3 border-rule bg-panel p-4 text-[12px]" @keydown.enter.prevent="ok">
      <DialogHeader>
        <DialogTitle class="text-[13px]">Clone Options</DialogTitle>
        <DialogDescription class="text-[12px] text-muted">
          {{ cloneRequest?.drag ? "Copies spaced by the drag, the first where it ended." : "Clones where the selection is." }}
        </DialogDescription>
      </DialogHeader>
      <fieldset class="grid gap-1.5">
        <legend class="mb-1 text-faint">Object</legend>
        <label v-for="m in MODES" :key="m.id" class="flex items-start gap-2" :title="m.hint">
          <input v-model="mode" type="radio" name="clone-mode" :value="m.id" class="mt-0.5 accent-sodium" />
          <span>{{ m.label }} <span class="text-faint">{{ m.hint }}</span></span>
        </label>
      </fieldset>
      <label v-if="cloneRequest?.drag" class="grid grid-cols-[7rem_1fr] items-center gap-2">
        <span class="text-muted">Number of Copies</span>
        <Input v-model.number="copies" type="number" min="1" max="999" class="h-7 text-[12px]" />
      </label>
      <label class="grid grid-cols-[7rem_1fr] items-center gap-2">
        <span class="text-muted">Name</span>
        <Input v-model="name" class="h-7 text-[12px]" />
      </label>
      <DialogFooter>
        <Button variant="outline" size="sm" @click="cloneRequest = null">Cancel</Button>
        <Button size="sm" @click="ok">OK</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
