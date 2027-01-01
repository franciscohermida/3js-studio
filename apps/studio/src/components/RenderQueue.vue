<script setup lang="ts">
// The local program's renders, from any tab, in the order they go: under way, in line, then finished, newest first. Each says whose it
// is and how far, to put before the others, start beside what renders, stop or remove. It needs no scene: what does (its picture shown,
// an animation's frames finished and saved) is asked of whoever holds the list, and left out where nobody takes it.
import { computed } from "vue";

import { INSTALLED, place } from "../lib/program/installed.ts";
import { type ProgramJob, programState } from "../lib/program/program.ts";
import { canGoNext, canGoNow, farText, hasFrames, inOrder, isOver, isUnsaved, leftText, removeRender, renderNext, renderNow, saving, stopRenderThere, thisTab, underWay } from "../lib/program/queue.ts";

defineProps<{
  /** Whether pictures can be shown and frames saved here. */
  shows?: boolean;
  /** The one whose picture is shown now. */
  shown?: string | null;
  /** Why a picture can't be shown just now. */
  busy?: string;
  /** The folder frames are saved into, by its name. */
  folder?: string;
  /** The bakes whose light can go on objects of the scene that is open. */
  lights?: string[];
}>();
const emit = defineEmits<{ show: [id: string]; save: [job: ProgramJob]; light: [id: string] }>();

const whose = (job: ProgramJob) => (job.by === "person" ? "" : job.tab === thisTab.value ? `agent, this ${place}` : `agent, another ${place}`);
/** Whether this page saves its frames now. */
const saves = (job: ProgramJob) => saving.get(job.id)?.over === false;
function at(job: ProgramJob): string {
  if (saves(job) && isOver(job)) return `saving: ${saving.get(job.id)!.saved} of ${job.done} frames`;
  const said = {
    waiting: `${job.before === underWay.value.length ? "next" : `in line, ${job.before} before it`}${job.done || job.bake?.kept ? `, ${farText(job)}` : ""}`,
    preparing: "preparing",
    rendering: [farText(job), leftText(job)].filter(Boolean).join(", "),
    done: job.bake ? (job.saved ? "light on its objects" : "light not put on") : hasFrames(job) ? `${job.frames.count} frames` : "done",
    stopped: job.bake ? "stopped" : `stopped at ${farText(job)}`,
    failed: hasFrames(job) && job.done ? `failed at ${farText(job)}` : "failed",
  }[job.state];
  return `${said}${isOver(job) && hasFrames(job) && job.done ? (isUnsaved(job) ? ", not saved" : ", saved") : ""}`;
}
/** What went wrong with it, said under it. */
const trouble = (job: ProgramJob) => saving.get(job.id)?.trouble || (job.why && job.refused ? `${job.why}. A ${place} may still render it` : job.why);
/** The program is gone: only a Stop is kept for when it is back. */
const away = computed(() => programState.value.at !== "in");
const button = "h-5 shrink-0 rounded-[3px] border border-rule px-1.5 hover:bg-hover hover:text-ink disabled:opacity-40";
</script>

<template>
  <div class="text-[11px] text-muted">
    <p v-if="programState.at === 'lost'" class="border-b border-rule px-3 py-2">The local program has stopped. This is how the line stood: start it again, and it goes on.</p>
    <p v-else-if="programState.at !== 'in'" class="px-3 py-3">Renders line up here while the local program {{ INSTALLED ? "runs: start 3js Studio again" : "is connected (Render Setup > Renderer > Local Program)" }}. Without it each {{ place }} renders its own, in the Rendered Frame Window.</p>
    <p v-else-if="!inOrder.length" class="px-3 py-3">Nothing in line. Press Render, and it goes here: yours first, then your agents'.</p>
    <ul v-if="inOrder.length" class="px-3 py-1.5" aria-label="Renders in the local program">
      <li v-for="job in inOrder" :key="job.id" class="py-0.5">
        <div class="flex h-5 items-center gap-2">
          <span class="min-w-0 truncate" :class="job.id === shown ? 'text-ink' : ''" :title="job.name">{{ job.name }}</span>
          <span v-if="whose(job)" class="shrink-0 rounded-[3px] bg-raised px-1">{{ whose(job) }}</span>
          <span v-if="job.bake" class="shrink-0 rounded-[3px] bg-raised px-1">{{ job.bake.command ? "bake, a command's" : `light on ${job.bake.objects === 1 ? "one object" : `${job.bake.objects} objects`}` }}</span>
          <span class="shrink-0 text-faint tabular-nums">{{ job.width }} × {{ job.height }}</span>
          <span class="ml-auto min-w-0 truncate tabular-nums" :class="job.state === 'failed' ? 'text-red-300' : ''">{{ at(job) }}</span>
          <button v-if="shows && hasFrames(job) && job.done && !saves(job)" type="button" :class="button" :disabled="away" :title="folder ? `Finished here and written into ${folder}` : 'Finished here and saved as a zip of PNGs. For a folder, choose one in Render Setup first'" @click="emit('save', job)">{{ isUnsaved(job) ? "Save Frames" : "Save Again" }}</button>
          <button v-if="lights?.includes(job.id)" type="button" :class="button" :disabled="away" title="On the objects of this scene it was baked for" @click="emit('light', job.id)">Put Light On</button>
          <button v-if="shows && job.id !== shown" type="button" :class="button" :disabled="!!busy" :title="busy || 'In the Rendered Frame Window'" @click="emit('show', job.id)">Show</button>
          <button v-if="canGoNext(job)" type="button" :class="button" :disabled="away" title="Goes before all others in line, and into an animation at its next frame" @click="renderNext(job.id)">Render Next</button>
          <button v-if="canGoNow(job)" type="button" :class="button" :disabled="away" title="Starts now, beside what is being rendered: each takes longer, and the graphics card must hold both" @click="renderNow(job.id)">Render Now</button>
          <button v-if="!isOver(job)" type="button" :class="button" @click="stopRenderThere(job.id)">Stop</button>
          <button v-else type="button" :class="button" :disabled="away" :title="isUnsaved(job) ? 'Nothing has it but the program: it goes with it' : 'The program lets go of its picture'" @click="removeRender(job.id)">Remove</button>
        </div>
        <p v-if="trouble(job)" class="line-clamp-2 pb-1" :class="job.state === 'waiting' ? 'text-faint' : 'text-red-300'" :title="trouble(job)">{{ trouble(job) }}</p>
      </li>
    </ul>
  </div>
</template>
