<script setup lang="ts">
// A number field that works like Max's spinner: drag its arrows up or down to change the value
// (Ctrl for ten times faster, Alt for ten times slower), click an arrow for one step, right-click
// the arrows for zero. Typing a value and pressing Enter sets it; Escape puts it back. A drag of the arrows is told as it
// starts and ends (`start`, `end`), for a spinner whose changes are one live edit (a spline's Fillet).
import { ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    modelValue: number;
    /** Change per pixel dragged. */
    step?: number;
    min?: number;
    max?: number;
    integer?: boolean;
    suffix?: string;
    label: string;
    /** Greyed out, as Max's spinners are when their setting doesn't apply: no typing, dragging or reset. */
    disabled?: boolean;
  }>(),
  { step: 0.1, min: -Infinity, max: Infinity, integer: false, suffix: "", disabled: false },
);
const emit = defineEmits<{ "update:modelValue": [value: number]; start: []; end: [] }>();

const format = (v: number) => (props.integer ? String(Math.round(v)) : String(Number(v.toFixed(3))));
const text = ref(format(props.modelValue));
watch(
  () => props.modelValue,
  (v) => (text.value = format(v)),
);

function set(value: number) {
  let v = Math.min(props.max, Math.max(props.min, value));
  if (props.integer) v = Math.round(v);
  if (v !== props.modelValue) emit("update:modelValue", v);
  text.value = format(v);
}

function commit() {
  const parsed = Number.parseFloat(text.value);
  if (Number.isFinite(parsed)) set(parsed);
  else text.value = format(props.modelValue);
}

const increment = () => (props.integer ? 1 : props.step * 10);

let drag: { y: number; from: number; moved: boolean; up: boolean } | null = null;
function onDown(event: PointerEvent) {
  if (event.button !== 0 || props.disabled) return;
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  const box = target.getBoundingClientRect();
  drag = { y: event.clientY, from: props.modelValue, moved: false, up: event.clientY < box.top + box.height / 2 };
}
function onMove(event: PointerEvent) {
  if (!drag) return;
  const dy = drag.y - event.clientY;
  if (!drag.moved && Math.abs(dy) > 2) {
    drag.moved = true;
    emit("start");
  }
  if (!drag.moved) return;
  const rate = event.ctrlKey ? 10 : event.altKey ? 0.1 : 1;
  set(drag.from + dy * props.step * rate);
}
function onUp() {
  if (drag && !drag.moved) set(props.modelValue + (drag.up ? increment() : -increment()));
  const moved = drag?.moved;
  drag = null;
  if (moved) emit("end");
}
function onCancel() {
  const moved = drag?.moved;
  drag = null;
  if (moved) emit("end");
}
</script>

<template>
  <div class="flex h-6 min-w-0 items-stretch rounded-[3px] border border-rule bg-sunken focus-within:border-sodium/70" :class="{ 'opacity-50': disabled }">
    <input
      v-model="text"
      class="w-full min-w-0 bg-transparent px-1.5 text-right outline-none"
      inputmode="decimal"
      :aria-label="label"
      :disabled="disabled"
      @focus="($event.target as HTMLInputElement).select()"
      @keydown.enter="commit"
      @keydown.esc="text = format(modelValue)"
      @keydown.up.prevent="set(modelValue + increment())"
      @keydown.down.prevent="set(modelValue - increment())"
      @blur="commit"
    />
    <span v-if="suffix" class="flex items-center pr-1 text-faint">{{ suffix }}</span>
    <span
      class="flex w-3.5 shrink-0 cursor-ns-resize flex-col items-center justify-center gap-[3px] border-l border-rule text-faint hover:bg-hover hover:text-ink"
      aria-hidden="true"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onCancel"
      @contextmenu.prevent="disabled || set(0)"
    >
      <svg viewBox="0 0 6 3" class="w-1.5"><path d="M0 3 3 0 6 3z" fill="currentColor" /></svg>
      <svg viewBox="0 0 6 3" class="w-1.5"><path d="M0 0 3 3 6 0z" fill="currentColor" /></svg>
    </span>
  </div>
</template>
