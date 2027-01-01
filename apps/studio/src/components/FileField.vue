<script setup lang="ts">
// A file setting (a Volume Grid's Input): the path as the scene names it, Browse for the studio's file dialog,
// and where the file is: in the project, outside it (a full path), or missing; a sequence's frames found. The path can
// be typed too, a project path or a full one, as Max's file fields take a pasted path.
import { computed, ref, watch } from "vue";

import { currentTime } from "../lib/animation.ts";
import { diskKey } from "../lib/project/disk.ts";
import { browseFile } from "../lib/project/fileDialog.ts";
import { type FileStatus, fileStatus } from "../lib/project/resolver.ts";
import { FILE_KINDS, type FileKind } from "../lib/project/sequences.ts";
import { tabProject } from "../lib/project/state.ts";

const props = defineProps<{ value: string; label: string; kind: FileKind | null }>();
const emit = defineEmits<{ change: [value: string] }>();

const status = ref<FileStatus | null>(null);
const checking = ref(false);
let asked = 0;
const frame = computed(() => Math.floor(currentTime.value));

// Looked up as the path, the project or (for a file outside, a sequence's frame read by its header) the frame changes.
watch(
  [() => props.value, () => `${tabProject.value?.root}|${diskKey()}`, () => (props.value.includes("#") && !/^[A-Za-z]:|^\//.test(props.value) ? 0 : frame.value)],
  async ([value]) => {
    const mine = ++asked;
    if (!value.trim()) {
      status.value = null;
      return;
    }
    checking.value = true;
    const found = await fileStatus(value, frame.value).catch(() => null);
    if (mine !== asked) return;
    status.value = found;
    checking.value = false;
  },
  { immediate: true },
);

const line = computed(() => {
  const s = status.value;
  if (!props.value.trim()) return { text: `No file: Browse for ${props.kind ? FILE_KINDS[props.kind].one : "a file"}.`, tone: "faint" };
  if (!s) return checking.value ? { text: "Looking for it…", tone: "faint" } : null;
  if (s.problem) return { text: s.problem[0]!.toUpperCase() + s.problem.slice(1), tone: "danger" };
  const frames = s.frames ? `, frames ${s.frames.first}–${s.frames.last} (${s.frames.count}${s.frames.missing ? `, ${s.frames.missing} missing` : ""})` : "";
  if (s.where === "disk") return { text: `${s.path}${frames}`, tone: "muted" };
  if (s.where === "embedded") return s.found ? { text: "Held in the scene.", tone: "muted" } : { text: "Missing: the scene no longer holds it.", tone: "danger" };
  if (s.where === "project") return s.found ? { text: `In the project${frames}.`, tone: "muted" } : { text: "Missing: there is no such file in the project.", tone: "danger" };
  if (s.found === false) return { text: "Missing: there is no such file at that full path.", tone: "danger" };
  return { text: "Outside the project: a full path, which doesn't move with the project.", tone: "sodium" };
});

async function browse() {
  const path = await browseFile({ title: `${props.label}: choose ${props.kind ? FILE_KINDS[props.kind].one : "a file"}`, kind: props.kind, current: props.value });
  if (path !== null && path !== props.value) emit("change", path);
}
function typed(event: Event) {
  const text = (event.target as HTMLInputElement).value.trim();
  if (text !== props.value) emit("change", text);
}
</script>

<template>
  <div class="grid min-w-0 gap-1">
    <div class="flex h-6 min-w-0 items-center gap-1">
      <input
        :value="value"
        class="h-6 min-w-0 flex-1 truncate rounded-[3px] border border-rule bg-sunken px-1.5 outline-none focus:border-sodium/70"
        spellcheck="false"
        :aria-label="label"
        :title="value || undefined"
        placeholder="No file"
        @change="typed"
        @keydown.enter="($event.target as HTMLInputElement).blur()"
      />
      <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" :aria-label="`Browse for ${label}`" @click="browse">Browse…</button>
    </div>
    <p v-if="line" class="break-words" :class="{ faint: 'text-faint', muted: 'text-muted', danger: 'text-danger', sodium: 'text-sodium' }[line.tone]">{{ line.text }}</p>
  </div>
</template>
