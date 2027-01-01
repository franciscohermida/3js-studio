<script setup lang="ts">
// Asked before Apply to Source: what goes into which file, and which other placements go with it.
import { computed, ref, watch } from "vue";

import { applying, applyToSource } from "../lib/applyToSource.ts";
import { sayInside } from "../lib/inside.ts";
import { Button } from "./ui/button/index.ts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog/index.ts";

const follow = ref(true);
const said = ref("");
const busy = ref(false);
watch(applying, () => ((follow.value = true), (said.value = "")));
const names = computed(() => applying.value?.others.flatMap((o) => o.names) ?? []);
async function apply() {
  const plan = applying.value;
  if (!plan || busy.value) return;
  busy.value = true;
  try {
    sayInside(await applyToSource(plan, follow.value));
    applying.value = null;
  } catch (error) {
    said.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Dialog :open="!!applying" @update:open="(open) => !open && !busy && (applying = null)">
    <DialogContent v-if="applying" class="max-w-96 gap-3 border-rule bg-panel p-4 text-[12px]">
      <DialogHeader>
        <DialogTitle class="text-[13px]">Apply to Source</DialogTitle>
        <DialogDescription class="text-[12px] text-muted">Writes {{ applying.to }}, a new version of {{ applying.from }}, which stays as it is.</DialogDescription>
      </DialogHeader>
      <ul class="grid gap-0.5">
        <li v-for="d in applying.written" :key="d.key">{{ d.path }}: <span class="text-muted">{{ d.what.join(", ") }}</span></li>
      </ul>
      <p v-if="applying.left" class="text-muted">What does nothing now stays on this placement: {{ Object.values(applying.left).map((c) => c.name).join(", ") }}.</p>
      <label v-if="names.length" class="flex items-start gap-2">
        <input v-model="follow" type="checkbox" class="mt-0.5 size-3.5 accent-sodium" />
        <span>{{ names.join(", ") }} {{ names.length > 1 ? "place" : "places" }} the same version here, and will follow. <span class="text-muted">What was changed on {{ names.length > 1 ? "them" : "it" }} stays.</span></span>
      </label>
      <p v-else class="text-muted">Nothing else in this scene places that version.</p>
      <p class="text-muted">Other scenes that place {{ applying.from }} keep it until they are pointed at the new one. Undo takes this scene back, and leaves the new file.</p>
      <p v-if="said" class="text-danger" role="alert">{{ said }}</p>
      <DialogFooter>
        <Button variant="outline" size="sm" :disabled="busy" @click="applying = null">Cancel</Button>
        <Button size="sm" :disabled="busy" @click="apply">Write {{ applying.to.split("/").at(-1)!.replace(".scene.json", "") }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
