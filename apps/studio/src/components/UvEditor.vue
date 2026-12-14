<script setup lang="ts">
// The UV Editor's window: an Unwrap UVW's or Editable Poly's UV faces on the 0 to 1 square. A drag on empty space picks UV vertices
// (Ctrl adds), a drag on what is picked moves it; the buttons lay out, turn and scale.
import { computed, reactive, ref } from "vue";

import { addModifier, modifierChoices, rowsOf } from "../lib/stacks.ts";
import { selectedItems } from "../lib/studio.ts";
import { flattenAutomatic, flattenByFacing, pickedUvs, transformPicked, uvEditorOpen, uvTarget } from "../lib/uvEditor.ts";
import ToolWindow from "./ToolWindow.vue";

/** Why the last Unwrap made nothing (its charts didn't fit the page). */
const unwrapProblem = ref<string | null>(null);
const SIZE = 520;
const MARGIN = 24;
const SPAN = SIZE - 2 * MARGIN;
const toX = (u: number) => MARGIN + u * SPAN;
const toY = (v: number) => MARGIN + (1 - v) * SPAN;

const uv = computed(() => uvTarget.value?.uv ?? null);
/** Lays out what has no way to hold UVs yet: an Unwrap UVW on the selected object. */
const canAddUnwrap = computed(() => selectedItems.value.length === 1 && !!rowsOf(selectedItems.value[0]!.id) && modifierChoices.some((c) => c.key === "unwrap"));
function addUnwrap() {
  const choice = modifierChoices.find((c) => c.key === "unwrap");
  const item = selectedItems.value[0];
  if (choice && item) addModifier(item.id, choice);
}
const faces = computed(() => (uv.value?.faces ?? []).map((corners) => corners.map((k) => `${toX(uv.value!.coords[2 * k]!)},${toY(uv.value!.coords[2 * k + 1]!)}`).join(" ")));
const dots = computed(() => {
  const coords = uv.value?.coords ?? [];
  return Array.from({ length: coords.length / 2 }, (_, k) => ({ k, x: toX(coords[2 * k]!), y: toY(coords[2 * k + 1]!) }));
});

const box = ref<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
const drag = reactive<{ from: { x: number; y: number } | null; start: number[] | null }>({ from: null, start: null });

const at = (event: PointerEvent) => {
  const r = (event.currentTarget as SVGElement).getBoundingClientRect();
  return { x: ((event.clientX - r.left) / r.width) * SIZE, y: ((event.clientY - r.top) / r.height) * SIZE };
};

function down(event: PointerEvent) {
  if (event.button !== 0) return;
  (event.currentTarget as SVGElement).setPointerCapture(event.pointerId);
  const p = at(event);
  const near = dots.value.find((d) => Math.hypot(d.x - p.x, d.y - p.y) < 6);
  if (near) {
    if (!pickedUvs.value.has(near.k)) pickedUvs.value = new Set(event.ctrlKey || event.metaKey ? [...pickedUvs.value, near.k] : [near.k]);
    drag.from = p;
    drag.start = [...(uv.value?.coords ?? [])];
    return;
  }
  box.value = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
}

function move(event: PointerEvent) {
  const p = at(event);
  if (drag.from && drag.start) {
    transformPicked({ du: (p.x - drag.from.x) / SPAN, dv: -(p.y - drag.from.y) / SPAN }, drag.start);
    return;
  }
  if (box.value) box.value = { ...box.value, x1: p.x, y1: p.y };
}

function up(event: PointerEvent) {
  drag.from = null;
  drag.start = null;
  const b = box.value;
  box.value = null;
  if (!b) return;
  const [left, right] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)];
  const [top, bottom] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
  const inside = dots.value.filter((d) => d.x >= left && d.x <= right && d.y >= top && d.y <= bottom).map((d) => d.k);
  pickedUvs.value = new Set(event.ctrlKey || event.metaKey ? [...pickedUvs.value, ...inside] : inside);
}

const button = "h-7 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:cursor-default disabled:opacity-40 disabled:hover:bg-raised";
</script>

<template>
  <ToolWindow v-if="uvEditorOpen" name="uv-editor" title="UV Editor" :width="SIZE + 24" @close="uvEditorOpen = false">
    <div v-if="!uvTarget" class="p-3 text-muted">
      <p v-if="!canAddUnwrap">Select one object to lay out its UVs.</p>
      <template v-else>
        <p class="mb-2">This object has no Unwrap UVW yet.</p>
        <button type="button" :class="button" @click="addUnwrap">Add Unwrap UVW</button>
      </template>
    </div>
    <template v-else>
      <div class="flex flex-wrap gap-1 border-b border-rule p-2">
        <button type="button" :class="button" title="Lay polygons out by which way they face" @click="flattenByFacing">Flatten</button>
        <button type="button" :class="button" title="Cut the mesh into charts by angle, unfold each (least squares) and pack them: for texturing" @click="unwrapProblem = flattenAutomatic('normal')">Unwrap</button>
        <button type="button" :class="button" title="Charts kept flat and even in density, packed with gaps: for baking light" @click="unwrapProblem = flattenAutomatic('lightmap')">Unwrap for Baking</button>
        <button type="button" :class="button" :disabled="!pickedUvs.size" @click="transformPicked({ turn: Math.PI / 2 })">Rotate 90°</button>
        <button type="button" :class="button" :disabled="!pickedUvs.size" @click="transformPicked({ scale: 1.1 })">Grow</button>
        <button type="button" :class="button" :disabled="!pickedUvs.size" @click="transformPicked({ scale: 1 / 1.1 })">Shrink</button>
        <span class="ml-auto self-center text-muted">{{ uvTarget.label }}: {{ pickedUvs.size }} picked of {{ dots.length }}</span>
      </div>
      <svg :viewBox="`0 0 ${SIZE} ${SIZE}`" class="block w-full touch-none select-none bg-sunken" role="application" aria-label="UV layout" @pointerdown="down" @pointermove="move" @pointerup="up">
        <rect :x="MARGIN" :y="MARGIN" :width="SPAN" :height="SPAN" fill="none" stroke="currentColor" class="text-rule" />
        <polygon v-for="(points, k) in faces" :key="k" :points="points" fill="rgb(143 184 222 / 0.12)" stroke="#8fb8de" stroke-width="0.75" />
        <circle v-for="d in dots" :key="d.k" :cx="d.x" :cy="d.y" :r="pickedUvs.has(d.k) ? 3.5 : 2" :fill="pickedUvs.has(d.k) ? '#ff4033' : '#e8e8e8'" />
        <rect v-if="box" :x="Math.min(box.x0, box.x1)" :y="Math.min(box.y0, box.y1)" :width="Math.abs(box.x1 - box.x0)" :height="Math.abs(box.y1 - box.y0)" fill="none" stroke="#f0d35e" stroke-dasharray="4 3" />
      </svg>
      <p v-if="unwrapProblem" class="px-3 pt-2 text-[#ff6b5e]">{{ unwrapProblem }}</p>
      <p v-if="!uv" class="p-3 text-muted">No layout yet: Flatten or Unwrap makes one.</p>
    </template>
  </ToolWindow>
</template>
