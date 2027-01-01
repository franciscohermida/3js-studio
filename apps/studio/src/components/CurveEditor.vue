<script setup lang="ts">
// Track View - Curve Editor (Graph Editors), as Max lays it out: a toolbar (the tangent buttons, the out-of-range
// types, Frame All, the picked key's frame and value), the controller window on the left listing the selected objects'
// curves (click one to show it alone, Ctrl to add), and the key window: the curves over frames, keys as squares. A key
// is picked by a click (Ctrl adds, Alt takes away) or a box dragged round it, and dragged in time and value; the wheel
// zooms about the pointer (Shift: time only, Ctrl: value only), the middle button pans, a click on the time ruler goes
// to that frame. Delete takes the picked keys out. The window is moved by its title and resized from its edges.
import { Maximize2, X } from "@lucide/vue";
import { useEventListener } from "@vueuse/core";
import { computed, ref, useTemplateRef, watch } from "vue";

import { currentTime, goToTime, timeRange } from "../lib/animation.ts";
import {
  type Channel,
  channels,
  curveEditorOpen,
  curvePoints,
  deletePickedKeys,
  dopeRows,
  endKeyDrag,
  keyId,
  keyPoints,
  moveKeys,
  pickedKeys,
  rangeType,
  setKeyField,
  setKeyKind,
  setOutOfRange,
  setTangent,
  shownChannels,
  tangentsOf,
  startKeyDrag,
  trackViewMode,
  visibleChannels,
} from "../lib/curveEditor.ts";
import { useFloatingWindow } from "../lib/floatingWindow.ts";
import { keyTaken } from "../lib/popups.ts";
import { docVersion } from "../lib/studio.ts";
import Spinner from "./Spinner.vue";
import WindowResize from "./WindowResize.vue";

const header = useTemplateRef<HTMLElement>("header");
const { style, startResize, raise } = useFloatingWindow("curve-editor-window", header, { x: 160, y: 380, width: 980, height: 420 }, { width: 560, height: 260 }, () => curveEditorOpen.value);

// ── The key window's frame of view: frames across, values up. ──
const graph = useTemplateRef<HTMLElement>("graph");
const size = ref({ w: 600, h: 300 });
const RULER = { left: 52, bottom: 22 };
/** The Dope Sheet's rows: their height, and where the first starts. */
const ROW = 22;
const ROWS_TOP = 6;
const rowY = (i: number) => ROWS_TOP + i * ROW + ROW / 2;
const dope = computed(() => trackViewMode.value === "dope");
const view = ref({ t0: 0, t1: 100, v0: -10, v1: 110 });
const plotW = computed(() => Math.max(10, size.value.w - RULER.left));
const plotH = computed(() => Math.max(10, size.value.h - RULER.bottom));
const xOf = (t: number) => RULER.left + ((t - view.value.t0) / (view.value.t1 - view.value.t0)) * plotW.value;
const yOf = (v: number) => (1 - (v - view.value.v0) / (view.value.v1 - view.value.v0)) * plotH.value;
const tOf = (x: number) => view.value.t0 + ((x - RULER.left) / plotW.value) * (view.value.t1 - view.value.t0);
const vOf = (y: number) => view.value.v0 + (1 - y / plotH.value) * (view.value.v1 - view.value.v0);

let observer: ResizeObserver | null = null;
watch(graph, (el) => {
  observer?.disconnect();
  if (!el) return;
  observer = new ResizeObserver(() => (size.value = { w: el.clientWidth, h: el.clientHeight }));
  observer.observe(el);
});

/** A ruler's step: 1, 2 or 5 times a power of ten, about every `px` pixels. */
function step(span: number, pixels: number, px: number): number {
  const raw = (span / pixels) * px;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? 10 * p;
}
const timeTicks = computed(() => {
  const s = Math.max(1, step(view.value.t1 - view.value.t0, plotW.value, 60));
  const out: number[] = [];
  for (let t = Math.ceil(view.value.t0 / s) * s; t <= view.value.t1; t += s) out.push(Math.round(t));
  return out;
});
const valueTicks = computed(() => {
  const s = step(view.value.v1 - view.value.v0, plotH.value, 36);
  const out: number[] = [];
  for (let v = Math.ceil(view.value.v0 / s) * s; v <= view.value.v1; v += s) out.push(Number(v.toPrecision(6)));
  return out;
});

// ── What is drawn. ──
const curves = computed(() => {
  void docVersion.value;
  const from = view.value.t0;
  const to = view.value.t1;
  const count = Math.min(600, Math.max(60, Math.round(plotW.value / 3)));
  return visibleChannels.value.map((c) => ({
    channel: c,
    path: curvePoints(c, from, to, count)
      .map(([t, v], k) => `${k ? "L" : "M"}${xOf(t).toFixed(1)},${yOf(v).toFixed(1)}`)
      .join(""),
    keys: keyPoints(c),
  }));
});
const groups = computed(() => {
  const out = new Map<string, Channel[]>();
  for (const c of channels.value) out.set(c.group, [...(out.get(c.group) ?? []), c]);
  return [...out];
});

/** Frames every curve shown, its keys and what passes between them, with a margin. */
function frameAll() {
  let t0 = Infinity;
  let t1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const c of visibleChannels.value) {
    const keys = keyPoints(c);
    if (!keys.length) continue;
    t0 = Math.min(t0, keys[0]!.t);
    t1 = Math.max(t1, keys.at(-1)!.t);
  }
  if (!Number.isFinite(t0)) {
    t0 = timeRange.value.start;
    t1 = timeRange.value.end;
  }
  if (t1 - t0 < 1) [t0, t1] = [t0 - 5, t1 + 5];
  for (const c of visibleChannels.value)
    for (const [, v] of curvePoints(c, t0, t1, 200)) {
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
  if (!Number.isFinite(v0)) [v0, v1] = [0, 100];
  if (v1 - v0 < 1e-6) [v0, v1] = [v0 - 1, v1 + 1];
  const dt = (t1 - t0) * 0.06;
  const dv = (v1 - v0) * 0.12;
  view.value = { t0: t0 - dt, t1: t1 + dt, v0: v0 - dv, v1: v1 + dv };
}
watch(
  () => [curveEditorOpen.value, visibleChannels.value.map((c) => c.id).join()],
  ([open]) => open && requestAnimationFrame(frameAll),
);

// ── A single picked key's Bezier handles (not a turn's): a line each side, its slope as the curve leaves and arrives. ──
const HANDLE = 46;
const handle = computed(() => {
  void docVersion.value;
  if (dope.value || pickedKeys.value.size !== 1) return null;
  const [id] = pickedKeys.value;
  for (const c of curves.value)
    for (const k of c.keys) {
      if (keyId(c.channel, k.index) !== id) continue;
      const slopes = tangentsOf(c.channel, k.index);
      if (!slopes) return null;
      const perFrame = plotW.value / (view.value.t1 - view.value.t0);
      const perValue = plotH.value / (view.value.v1 - view.value.v0);
      const end = (slope: number, sign: 1 | -1) => {
        const dx = perFrame;
        const dy = -slope * perValue;
        const length = Math.hypot(dx, dy) || 1;
        return { x: xOf(k.t) + (sign * HANDLE * dx) / length, y: yOf(k.v) + (sign * HANDLE * dy) / length };
      };
      return { channel: c.channel, index: k.index, t: k.t, v: k.v, x: xOf(k.t), y: yOf(k.v), in: end(slopes.in, -1), out: end(slopes.out, 1) };
    }
  return null;
});

// ── The pointer in the key window. ──
let gesture: { kind: "pan" | "keys" | "box" | "handle"; x: number; y: number; moved: boolean; side?: "in" | "out" } | null = null;
const box = ref<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
const local = (e: PointerEvent | WheelEvent) => {
  const r = graph.value!.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
/** The key under a point, within a few pixels: its picks (a Dope Sheet row's key, on each of its curves). */
function keyAt(x: number, y: number): string[] {
  let best: string[] = [];
  let bestD = 7;
  if (dope.value) {
    dopeRows.value.forEach((row, i) => {
      for (const k of row.keys) {
        const d = Math.max(Math.abs(xOf(k.t) - x), Math.abs(rowY(i) - y));
        if (d < bestD) [best, bestD] = [row.channels.map((c) => keyId(c, k.index)), d];
      }
    });
    return best;
  }
  for (const c of curves.value)
    for (const k of c.keys) {
      const d = Math.max(Math.abs(xOf(k.t) - x), Math.abs(yOf(k.v) - y));
      if (d < bestD) [best, bestD] = [[keyId(c.channel, k.index)], d];
    }
  return best;
}
function onDown(e: PointerEvent) {
  const at = local(e);
  graph.value!.setPointerCapture(e.pointerId);
  if (e.button === 1) {
    gesture = { kind: "pan", ...at, moved: false };
    return;
  }
  if (e.button !== 0) return;
  // The time ruler: go to that frame.
  if (at.y > plotH.value) {
    goToTime(Math.round(tOf(at.x)));
    return;
  }
  // A handle's end, before the keys: Shift drags one side alone (Max breaks the tangent).
  const h = handle.value;
  if (h) for (const side of ["in", "out"] as const)
    if (Math.hypot(h[side].x - at.x, h[side].y - at.y) < 7) {
      gesture = { kind: "handle", ...at, moved: false, side };
      return;
    }
  const hits = keyAt(at.x, at.y);
  const next = new Set(pickedKeys.value);
  if (hits.length) {
    const all = hits.every((h) => next.has(h));
    if (e.altKey) for (const h of hits) next.delete(h);
    else if (e.ctrlKey || e.metaKey) for (const h of hits) all ? next.delete(h) : next.add(h);
    else if (!all) {
      next.clear();
      for (const h of hits) next.add(h);
    }
    pickedKeys.value = next;
    if (!e.altKey && hits.every((h) => next.has(h))) {
      gesture = { kind: "keys", ...at, moved: false };
      startKeyDrag();
    }
  } else {
    gesture = { kind: "box", ...at, moved: false };
    box.value = { x0: at.x, y0: at.y, x1: at.x, y1: at.y };
  }
}
function onMove(e: PointerEvent) {
  if (!gesture) return;
  const at = local(e);
  if (Math.abs(at.x - gesture.x) + Math.abs(at.y - gesture.y) > 3) gesture.moved = true;
  if (gesture.kind === "pan") {
    const dt = ((at.x - gesture.x) / plotW.value) * (view.value.t1 - view.value.t0);
    const dv = ((at.y - gesture.y) / plotH.value) * (view.value.v1 - view.value.v0);
    view.value = { t0: view.value.t0 - dt, t1: view.value.t1 - dt, v0: view.value.v0 + dv, v1: view.value.v1 + dv };
    gesture.x = at.x;
    gesture.y = at.y;
  } else if (gesture.kind === "keys" && gesture.moved) {
    moveKeys(Math.round(tOf(at.x) - tOf(gesture.x)), e.shiftKey || dope.value ? 0 : vOf(at.y) - vOf(gesture.y));
  } else if (gesture.kind === "handle" && handle.value) {
    const h = handle.value;
    // The slope from the key to the pointer; an in-handle stays before its key, an out-handle after.
    let dt = tOf(at.x) - h.t;
    if (gesture.side === "in") dt = Math.min(dt, -1e-3);
    else dt = Math.max(dt, 1e-3);
    setTangent(h.channel, h.index, gesture.side!, (vOf(at.y) - h.v) / dt, e.shiftKey);
  } else if (gesture.kind === "box" && box.value) box.value = { ...box.value, x1: at.x, y1: at.y };
}
function onUp(e: PointerEvent) {
  if (gesture?.kind === "keys") endKeyDrag();
  if (gesture?.kind === "box" && box.value) {
    const [x0, x1] = [Math.min(box.value.x0, box.value.x1), Math.max(box.value.x0, box.value.x1)];
    const [y0, y1] = [Math.min(box.value.y0, box.value.y1), Math.max(box.value.y0, box.value.y1)];
    const next = new Set(e.ctrlKey || e.metaKey || e.altKey ? pickedKeys.value : []);
    const take = (id: string) => (e.altKey ? next.delete(id) : next.add(id));
    if (gesture.moved && dope.value)
      dopeRows.value.forEach((row, i) => {
        if (rowY(i) < y0 || rowY(i) > y1) return;
        for (const k of row.keys) if (xOf(k.t) >= x0 && xOf(k.t) <= x1) for (const c of row.channels) take(keyId(c, k.index));
      });
    else if (gesture.moved)
      for (const c of curves.value)
        for (const k of c.keys) {
          const x = xOf(k.t);
          const y = yOf(k.v);
          if (x >= x0 && x <= x1 && y >= y0 && y <= y1) take(keyId(c.channel, k.index));
        }
    pickedKeys.value = next;
    box.value = null;
  }
  gesture = null;
}
function onWheel(e: WheelEvent) {
  const at = local(e);
  const k = Math.exp(e.deltaY * 0.0015);
  const t = tOf(at.x);
  const v = vOf(at.y);
  const { t0, t1, v0, v1 } = view.value;
  view.value = {
    t0: e.ctrlKey ? t0 : t - (t - t0) * k,
    t1: e.ctrlKey ? t1 : t + (t1 - t) * k,
    v0: e.shiftKey ? v0 : v - (v - v0) * k,
    v1: e.shiftKey ? v1 : v + (v1 - v) * k,
  };
}

// ── The controller window: click a curve to show it alone, Ctrl to add; click the group for all of it. ──
function showOnly(ids: string[], add: boolean) {
  const next = new Set(add ? shownChannels.value : []);
  for (const id of ids) next.add(id);
  shownChannels.value = next;
}
const isShown = (c: Channel) => !shownChannels.value.size || shownChannels.value.has(c.id);

// ── The picked key's fields. ──
const single = computed(() => {
  void docVersion.value;
  if (pickedKeys.value.size !== 1) return null;
  const [id] = pickedKeys.value;
  for (const c of curves.value) for (const k of c.keys) if (keyId(c.channel, k.index) === id) return { t: k.t, v: k.v };
  return null;
});

// The keyboard while the editor has been clicked into: Delete takes the picked keys out.
const editor = useTemplateRef<HTMLElement>("editor");
const active = ref(false);
useEventListener(window, "pointerdown", (e: PointerEvent) => (active.value = curveEditorOpen.value && !!editor.value?.contains(e.target as Node)), { capture: true });
useEventListener(
  window,
  "keydown",
  (event: KeyboardEvent) => {
    if (!curveEditorOpen.value || !active.value || keyTaken(event, editor.value) || (event.target as HTMLElement).closest?.("input, textarea, select")) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.stopPropagation();
      event.preventDefault();
      deletePickedKeys();
    }
  },
  { capture: true },
);

const tool = "h-6 rounded-[3px] px-2 text-[11px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";
const on = "bg-sodium/90 font-semibold text-sunken hover:bg-sodium hover:text-sunken";
</script>

<template>
  <section
    v-if="curveEditorOpen"
    @pointerdown.capture="raise"
    @focusin="raise"
    ref="editor"
    class="fixed flex flex-col overflow-hidden rounded-[4px] border bg-panel shadow-[0_12px_32px_rgb(0_0_0/0.5)]"
    :class="active ? 'border-sodium/60' : 'border-rule'"
    :style="style"
    aria-label="Track View - Curve Editor"
  >
    <header ref="header" class="flex h-8 shrink-0 cursor-move items-center gap-2 border-b border-rule bg-raised px-3 select-none">
      <h2 class="text-[12px] font-semibold">{{ dope ? "Track View - Dope Sheet" : "Track View - Curve Editor" }}</h2>
      <button type="button" class="ml-auto grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" title="Close" @click="curveEditorOpen = false">
        <X class="size-3.5" aria-hidden="true" /><span class="sr-only">Close</span>
      </button>
    </header>

    <div class="flex shrink-0 flex-wrap items-center gap-1 border-b border-rule px-2 py-1 text-[11px]">
      <div class="flex overflow-hidden rounded-[3px] border border-rule" role="radiogroup" aria-label="Track View mode">
        <button type="button" role="radio" :aria-checked="!dope" :class="[tool, 'rounded-none', !dope ? on : '']" title="Curve Editor: values over time" @click="trackViewMode = 'curves'">Curve Editor</button>
        <button type="button" role="radio" :aria-checked="dope" :class="[tool, 'rounded-none', dope ? on : '']" title="Dope Sheet: keys on rows, moved in time" @click="trackViewMode = 'dope'">Dope Sheet</button>
      </div>
      <span class="mx-1 h-4 w-px bg-rule" aria-hidden="true" />
      <span class="px-1 text-faint">Tangents</span>
      <button type="button" :class="tool" :disabled="!pickedKeys.size" title="Set Tangents to Auto: smooth, flat at the ends and where the curve turns back" @click="setKeyKind('smooth')">Auto</button>
      <button type="button" :class="tool" :disabled="!pickedKeys.size" title="Set Tangents to Linear: straight to the next key" @click="setKeyKind('linear')">Linear</button>
      <button type="button" :class="tool" :disabled="!pickedKeys.size" title="Set Tangents to Step: hold until the next key" @click="setKeyKind('step')">Step</button>
      <span class="mx-1 h-4 w-px bg-rule" aria-hidden="true" />
      <span class="px-1 text-faint" title="Parameter Curve Out-of-Range Types: for the picked keys' tracks, else the curves shown">Out of range</span>
      <button type="button" :class="[tool, rangeType === 'constant' ? on : '']" title="Constant: the first and last values hold" @click="setOutOfRange('constant')">Constant</button>
      <button type="button" :class="[tool, rangeType === 'cycle' ? on : '']" title="Cycle: the keys repeat" @click="setOutOfRange('cycle')">Cycle</button>
      <button type="button" :class="[tool, rangeType === 'pingPong' ? on : '']" title="Ping Pong: the keys play forward, then back" @click="setOutOfRange('pingPong')">Ping Pong</button>
      <span class="mx-1 h-4 w-px bg-rule" aria-hidden="true" />
      <button type="button" class="grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" title="Frame All: every curve shown in the view" @click="frameAll">
        <Maximize2 class="size-3.5" aria-hidden="true" /><span class="sr-only">Frame All</span>
      </button>
      <div class="ml-auto flex items-center gap-1.5" :class="single ? '' : 'opacity-40'">
        <span class="text-faint">Frame</span>
        <Spinner class="w-20" :model-value="single?.t ?? 0" label="Key frame" integer :step="1" @update:model-value="setKeyField('t', $event)" />
        <span v-if="!dope" class="text-faint">Value</span>
        <Spinner v-if="!dope" class="w-24" :model-value="single?.v ?? 0" label="Key value" :step="0.1" @update:model-value="setKeyField('v', $event)" />
      </div>
    </div>

    <div class="grid min-h-0 flex-1 grid-cols-[200px_1fr]">
      <!-- The controller window -->
      <!-- The Dope Sheet's row names, each beside its row -->
      <nav v-if="dope" class="overflow-y-auto border-r border-rule text-[12px]" aria-label="Tracks" :style="{ paddingTop: `${ROWS_TOP}px` }">
        <p v-if="!dopeRows.length" class="px-3 py-3 text-muted">Select an animated object: its tracks list here.</p>
        <div v-for="(row, i) in dopeRows" :key="row.track" class="flex items-center gap-2 truncate px-2" :class="i % 2 ? '' : 'bg-black/10'" :style="{ height: `${ROW}px` }">
          <span class="h-0.5 w-3 shrink-0 rounded" :style="{ background: row.color }" aria-hidden="true" />
          <span class="truncate">{{ row.label }}</span>
        </div>
      </nav>
      <nav v-else class="overflow-y-auto border-r border-rule py-1 text-[12px]" aria-label="Curves">
        <p v-if="!channels.length" class="px-3 py-3 text-muted">Select an animated object: its curves list here.</p>
        <div v-for="[group, list] in groups" :key="group" class="mb-1">
          <button type="button" class="w-full truncate px-2 py-1 text-left font-semibold hover:bg-hover" :title="`Show ${group} alone (Ctrl adds)`" @click="showOnly(list.map((c) => c.id), $event.ctrlKey || $event.metaKey)">
            {{ group }}
          </button>
          <button
            v-for="c in list"
            :key="c.id"
            type="button"
            class="flex w-full items-center gap-2 py-0.5 pr-2 pl-4 text-left hover:bg-hover"
            :class="isShown(c) ? '' : 'text-faint'"
            :title="`Show ${c.label} alone (Ctrl adds)`"
            @click="showOnly([c.id], $event.ctrlKey || $event.metaKey)"
          >
            <span class="h-0.5 w-3 shrink-0 rounded" :style="{ background: c.color }" aria-hidden="true" />
            <span class="truncate">{{ c.label }}</span>
          </button>
        </div>
        <button v-if="shownChannels.size" type="button" class="mx-2 mt-1 text-[11px] text-muted underline hover:text-ink" @click="shownChannels = new Set()">Show all</button>
      </nav>

      <!-- The key window -->
      <div
        ref="graph"
        class="relative min-h-0 cursor-default overflow-hidden bg-sunken select-none"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @wheel.prevent="onWheel"
        @auxclick.prevent
      >
        <svg class="absolute inset-0" :width="size.w" :height="size.h" aria-hidden="true">
          <!-- Grid and rulers -->
          <g class="text-[10px]">
            <line v-for="v in dope ? [] : valueTicks" :key="`v${v}`" :x1="RULER.left" :x2="size.w" :y1="yOf(v)" :y2="yOf(v)" stroke="#2a2e33" />
            <line v-for="t in timeTicks" :key="`t${t}`" :x1="xOf(t)" :x2="xOf(t)" :y1="0" :y2="plotH" stroke="#2a2e33" />
            <line v-if="!dope" :x1="RULER.left" :x2="size.w" :y1="yOf(0)" :y2="yOf(0)" stroke="#3a3f45" />
            <rect :x="0" :y="0" :width="RULER.left" :height="size.h" fill="#1d2024" />
            <rect :x="0" :y="plotH" :width="size.w" :height="RULER.bottom" fill="#1d2024" />
            <text v-for="v in dope ? [] : valueTicks" :key="`vl${v}`" :x="RULER.left - 6" :y="yOf(v) + 3" text-anchor="end" fill="#8a9099">{{ v }}</text>
            <text v-for="t in timeTicks" :key="`tl${t}`" :x="xOf(t)" :y="plotH + 14" text-anchor="middle" fill="#8a9099">{{ t }}</text>
          </g>
          <!-- The active time segment, and the current frame -->
          <rect :x="xOf(timeRange.start)" :y="0" :width="Math.max(0, xOf(timeRange.end) - xOf(timeRange.start))" :height="plotH" fill="#ffffff" fill-opacity="0.025" />
          <line :x1="xOf(currentTime)" :x2="xOf(currentTime)" :y1="0" :y2="size.h" stroke="#e8b04a" stroke-width="1" />
          <!-- The Dope Sheet's rows and keys -->
          <g v-if="dope">
            <g v-for="(row, i) in dopeRows" :key="row.track">
              <rect :x="RULER.left" :y="rowY(i) - ROW / 2" :width="size.w" :height="ROW" :fill="i % 2 ? '#ffffff' : '#000000'" :fill-opacity="i % 2 ? 0.02 : 0.08" />
              <rect
                v-for="k in row.keys"
                :key="k.index"
                :x="xOf(k.t) - 4"
                :y="rowY(i) - 4"
                width="8"
                height="8"
                :transform="`rotate(45 ${xOf(k.t)} ${rowY(i)})`"
                :fill="row.channels.every((c) => pickedKeys.has(keyId(c, k.index))) ? '#ffffff' : row.color"
                stroke="#15171a"
                stroke-width="1"
              />
            </g>
          </g>
          <!-- Curves and keys -->
          <g v-for="c in dope ? [] : curves" :key="c.channel.id">
            <path :d="c.path" :stroke="c.channel.color" stroke-width="1.5" fill="none" />
            <rect
              v-for="k in c.keys"
              :key="k.index"
              :x="xOf(k.t) - 3.5"
              :y="yOf(k.v) - 3.5"
              width="7"
              height="7"
              :fill="pickedKeys.has(keyId(c.channel, k.index)) ? '#ffffff' : '#15171a'"
              :stroke="pickedKeys.has(keyId(c.channel, k.index)) ? '#ffffff' : c.channel.color"
              stroke-width="1.2"
            />
          </g>
          <!-- The picked key's handles -->
          <g v-if="handle">
            <line :x1="handle.in.x" :y1="handle.in.y" :x2="handle.x" :y2="handle.y" stroke="#d8dce2" stroke-width="1" />
            <line :x1="handle.x" :y1="handle.y" :x2="handle.out.x" :y2="handle.out.y" stroke="#d8dce2" stroke-width="1" />
            <circle :cx="handle.in.x" :cy="handle.in.y" r="3.5" fill="#15171a" stroke="#d8dce2" />
            <circle :cx="handle.out.x" :cy="handle.out.y" r="3.5" fill="#15171a" stroke="#d8dce2" />
          </g>
          <rect
            v-if="box"
            :x="Math.min(box.x0, box.x1)"
            :y="Math.min(box.y0, box.y1)"
            :width="Math.abs(box.x1 - box.x0)"
            :height="Math.abs(box.y1 - box.y0)"
            fill="#e8b04a"
            fill-opacity="0.08"
            stroke="#e8b04a"
            stroke-dasharray="3 3"
          />
        </svg>
        <p v-if="channels.length && !curves.some((c) => c.keys.length)" class="pointer-events-none absolute inset-0 grid place-items-center text-[12px] text-muted">No keys on the curves shown.</p>
      </div>
    </div>
    <WindowResize :start="startResize" />
  </section>
</template>
