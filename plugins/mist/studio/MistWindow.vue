<script setup lang="ts">
// The Mist window: a floating window for running a simulator, as tyFlow's Zenith runs its simulation from a window beside the
// scene. Start goes on from where the last run stopped while its scene still holds, else runs from the air's first frame; Start
// Over begins again; Stop. While it goes: the stage (the air's warm-up, the droplets' lead, the frames), the frames written, the
// GPU memory. Then the frames made, where, and their size, with a way back to each range made (the time slider moves to it).
import type { Id } from "@3js-studio/scene";
import { X } from "@lucide/vue";
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";

import { goToTime, setTimeRange } from "../../../apps/studio/src/lib/animation.ts";
import { useFloatingWindow } from "../../../apps/studio/src/lib/floatingWindow.ts";
import { tabProject } from "../../../apps/studio/src/lib/project/project.ts";
import { docVersion, model, selected } from "../../../apps/studio/src/lib/studio.ts";
import { askGpu, cantRun, follow, frameRanges, gb, gpuThere, refresh, simulators, startRun, statuses, stopRun } from "./runs.ts";
import { framesOf, framesPath, gridOf } from "./simulator.ts";
import { windowOpen } from "./state.ts";

const handle = useTemplateRef<HTMLElement>("handle");
/** It takes the focus as it opens, as a ToolWindow does, so Escape closes it. */
const root = useTemplateRef<HTMLElement>("root");
watch(root, (el) => el?.focus());
const { style, startResize, raise } = useFloatingWindow("mist-window", handle, { x: 380, y: 110, width: 420, height: 560 }, { width: 320, height: 300 }, () => windowOpen.value);

/** The simulator shown: the one selected, else the one chosen here, else the scene's first. */
const chosen = ref<Id | null>(null);
const all = computed(() => (void docVersion.value, simulators()));
const current = computed<Id | null>(() => {
  const picked = selected.value.find((id) => all.value.includes(id));
  return picked ?? (chosen.value && all.value.includes(chosen.value) ? chosen.value : (all.value[0] ?? null));
});
const name = computed(() => (current.value ? (model.doc.nodes[current.value]?.name ?? "") : ""));
const status = computed(() => (current.value ? statuses.get(current.value) : undefined));
const run = computed(() => (status.value && "run" in status.value ? status.value.run : undefined));
const params = computed(() => {
  void docVersion.value;
  const node = current.value ? model.doc.nodes[current.value] : undefined;
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return base?.kind === "helper" ? base.params : null;
});
const planned = computed(() => (params.value ? framesOf(params.value) : null));
const grid = computed(() => (params.value ? gridOf(params.value) : null));
const resume = computed(() => (status.value && "resume" in status.value ? status.value.resume : null));
const canResume = computed(() => !!resume.value && !!planned.value && resume.value.drops < planned.value.to);
const why = computed(() => (current.value ? cantRun(current.value) : "Make a Mist Simulator (Create > Geometry > Mist), or open a demo (Mist > Open Demo Scene)."));
const busy = ref(false);
const problem = ref("");

let timer: ReturnType<typeof setInterval> | null = null;
watch(
  [windowOpen, current, () => tabProject.value?.root],
  ([open, id]) => {
    if (timer) clearInterval(timer);
    timer = null;
    if (!open) return;
    void askGpu();
    if (id) {
      void refresh(id);
      timer = setInterval(() => void refresh(id), 2000);
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => timer && clearInterval(timer));

async function act(what: "start" | "over" | "stop") {
  if (!current.value) return;
  busy.value = true;
  problem.value = "";
  try {
    if (what === "stop") await stopRun(current.value);
    else {
      await startRun(current.value, { over: what === "over" });
      follow(current.value);
    }
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}

const ranges = computed(() => (status.value && "frames" in status.value ? frameRanges(status.value.frames) : []));
const total = computed(() => ranges.value.reduce((s, r) => s + r.bytes, 0));
/** The time slider to a range made, at its first frame. */
function show(first: number, last: number) {
  setTimeRange({ start: first, end: Math.max(last, first + 1) });
  goToTime(first);
}
const STAGES: Record<string, string> = { starting: "Starting", air: "The air", droplets: "The droplets", frames: "The frames", saving: "Keeping its place", done: "Done", stopped: "Stopped", failed: "Failed" };
const going = computed(() => !!run.value?.running);
</script>

<template>
  <div
    v-if="windowOpen"
    ref="root"
    tabindex="-1"
    class="fixed flex flex-col overflow-hidden rounded-[4px] border border-rule bg-panel text-[12px] text-ink shadow-xl"
    :style="style"
    role="dialog"
    aria-label="Mist"
    @keydown.esc.stop="windowOpen = false"
    @pointerdown="raise"
    @focusin="raise"
  >
    <header ref="handle" class="flex h-8 shrink-0 cursor-move items-center gap-2 border-b border-rule bg-raised px-3 select-none">
      <span class="font-semibold">Mist</span>
      <span class="rounded-[3px] border border-rule px-1 text-[10px] text-muted">experimental</span>
      <span class="truncate text-muted">{{ name }}</span>
      <button type="button" class="ml-auto grid size-6 place-items-center rounded-[3px] hover:bg-hover" aria-label="Close" @click="windowOpen = false">
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      <div class="grid gap-3">
        <label v-if="all.length > 1" class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-muted">Simulator</span>
          <select class="h-6 rounded-[3px] border border-rule bg-sunken px-1.5" :value="current ?? ''" @change="chosen = ($event.target as HTMLSelectElement).value">
            <option v-for="id in all" :key="id" :value="id">{{ model.doc.nodes[id]?.name }}</option>
          </select>
        </label>

        <p v-if="why" :class="gpuThere === false ? 'text-danger' : 'text-muted'">{{ why }}</p>

        <section v-if="current && planned && grid" class="grid gap-1">
          <p>
            Frames <b>{{ planned.from }}</b> to <b>{{ planned.to }}</b>: the air from frame {{ planned.airFrom }}, the droplets from {{ planned.dropFrom }}, on a grid of
            {{ grid.nx }} × {{ grid.ny }} × {{ grid.nz }} cells. Simulated here, on this page's GPU.
          </p>
          <p class="text-muted">
            Into <span class="text-ink">{{ framesPath(name) }}</span>{{ tabProject ? ` in ${tabProject.name}` : "" }}.
          </p>
          <p v-if="resume" class="text-muted">
            Kept to go on from: frame {{ resume.drops }} ({{ gb(resume.bytes) }}).{{ canResume ? " Start goes on from there while the scene it was made from holds." : "" }}
          </p>
          <div class="mt-1 flex gap-1">
            <button type="button" class="h-7 flex-1 rounded-[3px] border border-rule bg-raised font-semibold hover:bg-hover disabled:opacity-40" :disabled="!!why || busy || going" :title="canResume ? 'Goes on from the last frame kept, else from the start' : 'From the air\'s first frame'" @click="act('start')">
              {{ canResume ? "Go On" : "Start" }}
            </button>
            <button type="button" class="h-7 flex-1 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40" :disabled="!!why || busy || going" title="Clears every frame made before and begins again" @click="act('over')">Start Over</button>
            <button type="button" class="h-7 flex-1 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40" :disabled="!going || busy" @click="act('stop')">Stop</button>
          </div>
          <p v-if="problem" class="text-danger">{{ problem }}</p>
        </section>

        <section v-if="run" class="grid gap-1.5 border-t border-rule pt-2">
          <div class="flex items-baseline gap-2">
            <b>{{ STAGES[run.stage] }}</b>
            <span class="text-muted">{{ Math.round(run.seconds) }} s</span>
            <span v-if="run.gpuBytes" class="ml-auto text-faint">GPU {{ gb(run.gpuBytes) }}</span>
          </div>
          <p :class="run.stage === 'failed' ? 'text-danger' : 'text-muted'">{{ run.message }}</p>
          <div class="grid gap-0.5">
            <span class="text-muted">Air: frame {{ run.air }} of {{ run.to + 2 }}</span>
            <progress class="h-1.5 w-full accent-sodium" :value="Math.max(0, run.air - run.airFrom)" :max="run.to + 2 - run.airFrom" />
          </div>
          <div class="grid gap-0.5">
            <span class="text-muted">Frames written: {{ run.written.length }} of {{ run.to - run.from + 1 }}</span>
            <progress class="h-1.5 w-full accent-sodium" :value="run.written.length" :max="run.to - run.from + 1" />
          </div>
        </section>

        <section v-if="current" class="grid gap-1 border-t border-rule pt-2">
          <b>Frames made</b>
          <p v-if="status && 'error' in status" class="text-danger">{{ status.error }}</p>
          <p v-else-if="!ranges.length" class="text-muted">None yet.</p>
          <div v-for="r in ranges" :key="r.first" class="flex items-center gap-2">
            <span class="tabular-nums">{{ r.first === r.last ? `${r.first}` : `${r.first} to ${r.last}` }}</span>
            <span class="text-muted">{{ r.last - r.first + 1 }} {{ r.last === r.first ? "frame" : "frames" }}, {{ gb(r.bytes) }}</span>
            <button type="button" class="ml-auto h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" title="Sets the time slider to these frames" @click="show(r.first, r.last)">Show</button>
          </div>
          <p v-if="ranges.length > 1" class="text-muted">In all {{ gb(total) }}.</p>
        </section>
      </div>
    </div>
    <div class="absolute right-0 bottom-0 size-3 cursor-nwse-resize" @pointerdown="startResize($event, 'xy')" />
  </div>
</template>
