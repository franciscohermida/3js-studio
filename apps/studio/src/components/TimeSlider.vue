<script setup lang="ts">
// Max's time controls under the views: the time slider with the track bar's keys of what's selected, Auto Key and
// Set Key, the playback buttons, the current frame and Time Configuration. The timeline's named ranges (an app's states,
// cooked as its clips) are shaded spans on the bar, its named times (Max's Time Tags, an app's events) small flags;
// both are named and edited in Time Configuration.
import { chordFor } from "@3js-studio/behaviour";
import { ChevronFirst, ChevronLast, Key, Pause, Play, Settings2, SkipBack, SkipForward } from "@lucide/vue";
import { computed, ref, useTemplateRef, watch } from "vue";

import type { AnimClip, TimeTag } from "@3js-studio/scene";

import { autoKey, currentTime, deleteKeys, endKeyDrag, goToTime, moveKeys, playing, selectedKeys, setTimeNames, setTimeRange, startKeyDrag, timeClips, timeRange, timeTags } from "../lib/animation.ts";
import { Input } from "./ui/input/index.ts";
import { actions, keymap } from "../lib/studio.ts";
import Spinner from "./Spinner.vue";

const track = useTemplateRef<HTMLElement>("track");
const span = computed(() => Math.max(1, timeRange.value.end - timeRange.value.start));
const at = (frame: number) => `${((frame - timeRange.value.start) / span.value) * 100}%`;
const frameAt = (event: PointerEvent) => {
  const r = track.value!.getBoundingClientRect();
  return Math.round(timeRange.value.start + (Math.min(r.width, Math.max(0, event.clientX - r.left)) / Math.max(r.width, 1)) * span.value);
};
/** A label every so many frames, on a round number that leaves room. */
const labels = computed(() => {
  const { start, end } = timeRange.value;
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((s) => span.value / s <= 20) ?? 10000;
  const out: number[] = [];
  // None at the very end: it would stand outside the bar.
  for (let f = Math.ceil(start / step) * step; f < end; f += step) out.push(f);
  return out;
});

const dragging = ref<number | null>(null);
function onDown(event: PointerEvent) {
  if (event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  goToTime(frameAt(event));
}
function onMove(event: PointerEvent) {
  if (dragging.value === null) {
    if (event.buttons & 1) goToTime(frameAt(event));
    return;
  }
  if (!(event.buttons & 1)) return keyUp();
  const to = frameAt(event);
  if (to === dragging.value) return;
  moveKeys(dragging.value, to);
  dragging.value = to;
}
// The track holds the pointer through a key's drag: the key's button is drawn anew at each frame it moves to.
function keyDown(event: PointerEvent, frame: number) {
  if (event.button !== 0) return;
  event.stopPropagation();
  track.value!.setPointerCapture(event.pointerId);
  dragging.value = frame;
  startKeyDrag(frame);
}
const keyUp = () => {
  if (dragging.value === null) return;
  dragging.value = null;
  endKeyDrag();
};

const configuring = ref(false);
/** Time Configuration takes the focus as it opens, as a ToolWindow does, so Escape closes it. */
const configuration = useTemplateRef<HTMLElement>("configuration");
watch(configuration, (el) => el?.focus());
/** Escape in a name leaves it as it was: the window closing would set what was typed so far. */
const putBack = (event: Event, name: string) => ((event.target as HTMLInputElement).value = name);

// Named ranges and times: each edit replaces the list, one undo step. A name another already has is refused by the
// document's check (setTimeNames), and the field goes back to the name it keeps.
const freeName = (base: string, taken: string[]) => {
  let k = 1;
  while (taken.includes(`${base} ${k}`)) k++;
  return `${base} ${k}`;
};
const editClip = (k: number, change: Partial<AnimClip>) => setTimeNames("clips", timeClips.value.map((c, i) => (i === k ? { ...c, ...change } : c)), "Edit Range");
const addClip = () => setTimeNames("clips", [...timeClips.value, { name: freeName("Range", timeClips.value.map((c) => c.name)), start: timeRange.value.start, end: timeRange.value.end }], "Add Range");
const removeClip = (k: number) => setTimeNames("clips", timeClips.value.filter((_, i) => i !== k), "Delete Range");
const editTag = (k: number, change: Partial<TimeTag>) => setTimeNames("tags", timeTags.value.map((g, i) => (i === k ? { ...g, ...change } : g)), "Edit Time Tag");
const addTag = () => setTimeNames("tags", [...timeTags.value, { name: freeName("Tag", timeTags.value.map((g) => g.name)), t: currentTime.value }], "Add Time Tag");
/** A name typed into a range's or a tag's field: written if the document takes it, else the field shows the old one. */
const rename = (event: Event, was: string, write: (name: string) => string | null) => {
  const field = event.target as HTMLInputElement;
  const name = field.value.trim().slice(0, 100);
  if (!name || name === was || write(name)) field.value = was;
};
const removeTag = (k: number) => setTimeNames("tags", timeTags.value.filter((_, i) => i !== k), "Delete Time Tag");
/** Where a range shows on the bar, clipped to the segment; null when it lies outside it. */
const spanOf = (c: AnimClip) => {
  const [a, b] = [Math.max(c.start, timeRange.value.start), Math.min(c.end, timeRange.value.end)];
  return b <= a ? null : { left: at(a), width: `${((b - a) / span.value) * 100}%` };
};
const button = "grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink";
const title = (label: string, action: string) => {
  const chord = chordFor(keymap, action);
  return chord ? `${label} (${chord})` : label;
};
</script>

<template>
  <section class="relative flex h-9 items-center gap-2 border-t border-rule bg-panel px-2" aria-label="Time controls">
    <button
      type="button"
      class="h-6 rounded-[3px] border px-2 font-semibold"
      :class="autoKey ? 'border-danger bg-danger/25 text-ink' : 'border-rule text-muted hover:bg-hover hover:text-ink'"
      :aria-pressed="autoKey"
      :title="title('Auto Key: edits make keys at this frame', 'anim.autoKey')"
      @click="actions.run('anim.autoKey')"
    >
      Auto Key
    </button>
    <button type="button" :class="button" :title="title('Set Key on what is selected', 'anim.setKey')" aria-label="Set Key" @click="actions.run('anim.setKey')">
      <Key class="size-4" aria-hidden="true" />
    </button>

    <div
      ref="track"
      class="relative mx-1 h-7 min-w-0 flex-1 cursor-ew-resize touch-none select-none rounded-[3px] border border-rule bg-sunken"
      role="slider"
      aria-label="Time"
      :aria-valuemin="timeRange.start"
      :aria-valuemax="timeRange.end"
      :aria-valuenow="currentTime"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="keyUp"
      @pointercancel="keyUp"
      @lostpointercapture="keyUp"
    >
      <template v-for="c in timeClips" :key="c.name">
        <div
          v-if="spanOf(c)"
          class="pointer-events-none absolute inset-y-0 border-x border-sodium/50 bg-sodium/10"
          :style="spanOf(c)!"
          :title="`${c.name}: frames ${c.start} to ${c.end}${c.loop ? `, looping` : ``}`"
        >
          <span class="absolute bottom-0 left-1 truncate text-[9px] leading-[11px] text-sodium/90">{{ c.name }}{{ c.loop ? " ⟳" : "" }}</span>
        </div>
      </template>
      <span
        v-for="g in timeTags.filter((g) => g.t >= timeRange.start && g.t <= timeRange.end)"
        :key="`tag-${g.name}`"
        class="pointer-events-auto absolute inset-y-0 w-px -translate-x-1/2 bg-ink/45 before:absolute before:top-0 before:left-1/2 before:size-0 before:-translate-x-1/2 before:border-x-[5px] before:border-t-[7px] before:border-x-transparent before:border-t-ink before:content-['']"
        :style="{ left: at(g.t) }"
        :title="`${g.name}: frame ${g.t}`"
        role="img"
        :aria-label="`Time tag ${g.name} at frame ${g.t}`"
      />
      <span v-for="f in labels" :key="f" class="pointer-events-none absolute top-0 h-full border-l border-rule/70 pl-0.5 text-[10px] leading-[14px] text-faint" :style="{ left: at(f) }">{{ f }}</span>
      <button
        v-for="k in selectedKeys"
        :key="k"
        type="button"
        class="absolute bottom-0.5 h-2.5 w-1.5 -translate-x-1/2 cursor-ew-resize rounded-[1px] bg-danger hover:bg-sodium"
        :style="{ left: at(k) }"
        :title="`Key at frame ${k}: drag to move, right-click to delete`"
        :aria-label="`Key at frame ${k}`"
        @pointerdown="keyDown($event, k)"
        @contextmenu.prevent="deleteKeys(k)"
      />
      <div class="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-sodium" :style="{ left: at(currentTime) }" />
    </div>

    <div class="flex items-center">
      <button type="button" :class="button" :title="title('Go to Start', 'anim.start')" aria-label="Go to Start" @click="actions.run('anim.start')"><ChevronFirst class="size-4" aria-hidden="true" /></button>
      <button type="button" :class="button" :title="title('Previous Key', 'anim.previousKey')" aria-label="Previous Key" @click="actions.run('anim.previousKey')"><SkipBack class="size-3.5" aria-hidden="true" /></button>
      <button type="button" :class="button" :title="title(playing ? 'Stop' : 'Play', 'anim.play')" :aria-label="playing ? 'Stop' : 'Play'" @click="actions.run('anim.play')">
        <Pause v-if="playing" class="size-4 text-sodium" aria-hidden="true" />
        <Play v-else class="size-4" aria-hidden="true" />
      </button>
      <button type="button" :class="button" :title="title('Next Key', 'anim.nextKey')" aria-label="Next Key" @click="actions.run('anim.nextKey')"><SkipForward class="size-3.5" aria-hidden="true" /></button>
      <button type="button" :class="button" :title="title('Go to End', 'anim.end')" aria-label="Go to End" @click="actions.run('anim.end')"><ChevronLast class="size-4" aria-hidden="true" /></button>
    </div>
    <Spinner class="w-20" :model-value="currentTime" label="Current frame" integer :step="1" :min="timeRange.start" :max="timeRange.end" @update:model-value="goToTime($event)" />
    <button type="button" :class="button" title="Time Configuration" aria-label="Time Configuration" :aria-expanded="configuring" @click="configuring = !configuring">
      <Settings2 class="size-4" aria-hidden="true" />
    </button>

    <div v-if="configuring" ref="configuration" tabindex="-1" class="absolute right-2 bottom-10 z-20 w-80 space-y-2 rounded-[4px] border border-rule bg-panel p-3 shadow-[0_8px_24px_rgb(0_0_0/0.45)]" role="dialog" aria-label="Time Configuration" @keydown.esc.stop="configuring = false">
      <p class="font-semibold">Time Configuration</p>
      <label class="flex items-center justify-between gap-2"><span class="text-muted">Start</span><Spinner class="w-24" :model-value="timeRange.start" label="Start frame" integer :step="1" :max="timeRange.end - 1" @update:model-value="setTimeRange({ start: $event })" /></label>
      <label class="flex items-center justify-between gap-2"><span class="text-muted">End</span><Spinner class="w-24" :model-value="timeRange.end" label="End frame" integer :step="1" :min="timeRange.start + 1" @update:model-value="setTimeRange({ end: $event })" /></label>
      <label class="flex items-center justify-between gap-2"><span class="text-muted">Frames a second</span><Spinner class="w-24" :model-value="timeRange.fps" label="Frames a second" integer :step="1" :min="1" :max="240" @update:model-value="setTimeRange({ fps: $event })" /></label>

      <div class="space-y-1 border-t border-rule pt-2">
        <div class="flex items-center justify-between">
          <p class="font-semibold">Ranges</p>
          <button type="button" class="rounded-[3px] px-1.5 text-muted hover:bg-hover hover:text-ink" @click="addClip">Add</button>
        </div>
        <p v-if="!timeClips.length" class="text-faint">Named spans of the timeline an app plays as states.</p>
        <div v-for="(c, k) in timeClips" :key="k" class="grid grid-cols-[1fr_3.5rem_3.5rem_auto_auto] items-center gap-1">
          <Input class="h-6 px-1.5 text-[12px]" :model-value="c.name" aria-label="Range name" @keydown.esc="putBack($event, c.name)" @change="rename($event, c.name, (name) => editClip(k, { name }))" />
          <Spinner :model-value="c.start" label="Range start" integer :step="1" :max="c.end - 1" @update:model-value="editClip(k, { start: $event })" />
          <Spinner :model-value="c.end" label="Range end" integer :step="1" :min="c.start + 1" @update:model-value="editClip(k, { end: $event })" />
          <label class="flex items-center gap-1 text-muted" title="The app plays it round"><input type="checkbox" class="size-3 accent-sodium" :checked="!!c.loop" @change="editClip(k, { loop: ($event.target as HTMLInputElement).checked || undefined })" />Loop</label>
          <button type="button" class="rounded-[3px] px-1 text-muted hover:bg-hover hover:text-ink" :aria-label="`Delete range ${c.name}`" @click="removeClip(k)">✕</button>
        </div>
      </div>

      <div class="space-y-1 border-t border-rule pt-2">
        <div class="flex items-center justify-between">
          <p class="font-semibold">Time Tags</p>
          <button type="button" class="rounded-[3px] px-1.5 text-muted hover:bg-hover hover:text-ink" @click="addTag">Add at {{ currentTime }}</button>
        </div>
        <p v-if="!timeTags.length" class="text-faint">Named frames an app takes as events.</p>
        <div v-for="(g, k) in timeTags" :key="k" class="grid grid-cols-[1fr_3.5rem_auto] items-center gap-1">
          <Input class="h-6 px-1.5 text-[12px]" :model-value="g.name" aria-label="Tag name" @keydown.esc="putBack($event, g.name)" @change="rename($event, g.name, (name) => editTag(k, { name }))" />
          <Spinner :model-value="g.t" label="Tag frame" integer :step="1" :min="-10_000_000" :max="10_000_000" @update:model-value="editTag(k, { t: $event })" />
          <button type="button" class="rounded-[3px] px-1 text-muted hover:bg-hover hover:text-ink" :aria-label="`Delete tag ${g.name}`" @click="removeTag(k)">✕</button>
        </div>
      </div>
    </div>
  </section>
</template>
