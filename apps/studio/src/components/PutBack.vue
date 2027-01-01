<script setup lang="ts">
// The one mark of what was changed on a placed scene, and the press that puts it back as its scene has it. Its column is
// kept where nothing is changed, so a value set doesn't move the field under the pointer.
import { Undo2 } from "@lucide/vue";
import { nextTick } from "vue";

defineProps<{ shown: boolean; title: string }>();
const emit = defineEmits<{ press: [] }>();
/** Pressed by a key, it goes and takes the focus with it: the field beside it has it next, or what else is in the section. */
async function press(event: MouseEvent) {
  const button = event.currentTarget as HTMLElement;
  const [row, section] = [button.parentElement, button.closest("section") ?? button.parentElement?.parentElement];
  const byKey = event.detail === 0;
  emit("press");
  if (!byKey) return;
  await nextTick();
  if (button.isConnected) return;
  const next = [row, section].flatMap((at) => (at?.isConnected ? (at.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)") ?? []) : []))[0];
  next?.focus();
}
</script>

<template>
  <button v-if="shown" type="button" class="grid size-6 shrink-0 place-items-center rounded-[3px] text-sodium hover:bg-hover" :title="title" :aria-label="title" @click="press">
    <Undo2 class="size-3.5" aria-hidden="true" />
  </button>
  <span v-else class="size-6 shrink-0" aria-hidden="true" />
</template>
