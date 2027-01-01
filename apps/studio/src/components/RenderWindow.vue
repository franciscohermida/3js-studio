<script setup lang="ts">
// The Rendered Frame Window, after V-Ray's VFB: a floating window over the views with the render's
// controls on top (Render, ActiveShade, Stop, the output size, Fit resolution to window), the image
// refining pass by pass, an exposure in stops for looking into darks and lights, Save Image, and
// boa-ray's warnings below. Drag its title to move it and its edges or corner to resize it (both
// remembered). The image fits the window; as in Max's frame window, the wheel zooms about the
// cursor and a middle drag pans, and the zoom readout goes back to fitting it.
import { chordFor } from "@3js-studio/behaviour";
import { Download, Maximize, Play, Square, Sparkles, X, SlidersHorizontal } from "@lucide/vue";
import { useElementSize, useIntervalFn, useLocalStorage } from "@vueuse/core";
import { computed, reactive, ref, useTemplateRef, watch } from "vue";

import {
  finishedAt,
  fitToWindow,
  frame,
  mode,
  outputSize,
  problem,
  renderSize,
  sequence,
  startedAt,
  tracerStats,
  status,
  stopRender,
  viewSize,
  usedRenderer,
  frameToPng,
  renderFrame,
  elsewhere,
  grainFrame,
  boaRayBackend,
  shownDenoised,
  warnings,
  windowOpen,
} from "../lib/render/render.ts";
import { tracerKind } from "@3js-studio/renderers";
import { useFloatingWindow } from "../lib/floatingWindow.ts";
import { display, gradeImage, look } from "../lib/render/grade.ts";
import { programIn, programJobs } from "../lib/program/program.ts";
import { openQueue, queueText } from "../lib/program/queue.ts";
import GradePanel from "./GradePanel.vue";
import { denoised, denoiseInfo, denoiseQuality, showDenoised } from "../lib/render/denoise.ts";
import { compilingText } from "../lib/render/codeMapsInRay.ts";
import { changing, renderWaits } from "../lib/render/warm.ts";
import { actions, keymap } from "../lib/studio.ts";
import WindowResize from "./WindowResize.vue";

const header = useTemplateRef<HTMLElement>("header");
const { style, startResize, raise } = useFloatingWindow(
  "render-window",
  header,
  { x: 260, y: 80, width: 860, height: 620 },
  { width: 360, height: 240 },
  () => windowOpen.value,
);

// The image area: its size is what Fit resolution to window renders at.
const area = useTemplateRef<HTMLElement>("area");
const areaSize = useElementSize(area);
watch([areaSize.width, areaSize.height], ([w, h]) => {
  if (w >= 16 && h >= 16) viewSize.value = { width: Math.round(w), height: Math.round(h) };
});

const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
/**
 * Preview Exposure: brighter or darker for looking into darks and lights, not part of the image (Save Image leaves it
 * out), as Max's Scene Linear Exposure in a view's colour management. The image's own exposure is the Exposure layer.
 */
const exposure = computed({
  get: () => display.value.exposure,
  set: (value: number) => (display.value = { ...display.value, exposure: value }),
});
const showGrade = useLocalStorage("3js-studio:render-show-grade", false);
const showWarnings = ref(false);

/** The image on screen: the denoised one when it is wanted and there is one, else the frame. */
const picture = computed(() => shownDenoised.value ? { ...shownDenoised.value, bitmap: null } : frame.value);

/** The finish is on the GPU and comes back later: while one runs, frames that arrive are drawn once after it, the latest. */
let drawing = false;
let again = false;
function put(bitmap: ImageBitmap) {
  const c = canvas.value;
  // One that is already on a canvas has no size left: it stays there.
  if (!c || !bitmap.width) return;
  if (c.width !== bitmap.width) c.width = bitmap.width;
  if (c.height !== bitmap.height) c.height = bitmap.height;
  c.getContext("bitmaprenderer")?.transferFromImageBitmap(bitmap);
}
async function draw() {
  if (drawing) {
    again = true;
    return;
  }
  drawing = true;
  try {
    do {
      again = false;
      const f = picture.value;
      if (!f || !canvas.value) return;
      // ActiveShade's on the GPU come drawn.
      if (f.bitmap) {
        put(f.bitmap);
        continue;
      }
      const image = await gradeImage(f.width, f.height, f.color, f.alpha, look.value, display.value, true, false, grainFrame());
      put(await createImageBitmap(image));
    } while (again);
  } finally {
    drawing = false;
  }
}
watch([picture, canvas, look, display], draw, { deep: true });

// Zoom and pan: 1 fits the image to the area; the wheel zooms about the cursor, a middle drag pans.
const view = reactive({ zoom: 1, x: 0, y: 0 });
const fit = () => Object.assign(view, { zoom: 1, x: 0, y: 0 });
function onWheel(e: WheelEvent) {
  const r = area.value!.getBoundingClientRect();
  // The cursor from the area's centre, where the image's transform starts.
  const cx = e.clientX - r.left - r.width / 2;
  const cy = e.clientY - r.top - r.height / 2;
  const next = Math.min(Math.max(view.zoom * Math.exp(-e.deltaY * 0.0015), 0.25), 16);
  const k = next / view.zoom;
  Object.assign(view, { zoom: next, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k });
}
function onPointerDown(e: PointerEvent) {
  if (e.button !== 1) return;
  e.preventDefault();
  const target = e.currentTarget as HTMLElement;
  target.setPointerCapture(e.pointerId);
  const from = { x: e.clientX - view.x, y: e.clientY - view.y };
  const move = (m: PointerEvent) =>
    Object.assign(view, { x: m.clientX - from.x, y: m.clientY - from.y });
  const up = () => {
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", up);
  };
  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", up);
}

// The time since the image began, ticking while it renders.
const now = ref(performance.now());
useIntervalFn(() => (now.value = performance.now()), 250);
const elapsed = computed(() => {
  const s = Math.max(
    0,
    Math.floor(
      ((status.value === "rendering" ? now.value : finishedAt.value) - startedAt.value) / 1000,
    ),
  );
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
});
/** What the denoiser did to the picture shown, after what it is. */
const denoiseNote = computed(() => {
  const f = frame.value;
  if (!f || denoiseQuality.value === "off") return "";
  if (denoiseInfo.error) return ` · denoiser: ${denoiseInfo.error}`;
  const d = denoised.value;
  // By boa-ray itself, which gives no time for it.
  if (f.denoised && (f.bitmap || d?.color === f.clean)) return " · denoised";
  if (d) return ` · denoised at ${d.passes} ${d.passes === 1 ? "pass" : "passes"} (${denoiseInfo.ms} ms, ${denoiseInfo.backend})`;
  return denoiseInfo.busy ? " · loading the denoiser…" : "";
});
const statusText = computed(() => {
  const seq = sequence.value ? `Frame ${sequence.value.frame} (${sequence.value.at} of ${sequence.value.total}) · ` : "";
  if (elsewhere.value && status.value !== "error") {
    const { text, more } = elsewhere.value;
    const time = finishedAt.value - startedAt.value >= 1000 ? ` · ${elapsed.value}` : "";
    return `${text}${time}${denoiseNote.value}.${more ? ` ${more}` : ""}`;
  }
  if (status.value === "preparing") return `${seq}${compilingText(now.value) || (renderWaits.value ? "Preparing the renderer…" : "Preparing the scene…")}`;
  if (status.value === "error") return problem.value;
  if (changing.value) return `${seq}Preparing the renderer for the change…`;
  const f = frame.value;
  if (!f) return status.value === "idle" ? "Render the active perspective view (Shift+Q)." : "";
  const passes = f.coarse ? "first look" : `${f.passes} ${f.passes === 1 ? "pass" : "passes"}`;
  // three-gpu-pathtracer samples pixels unevenly: the share already at their last pass, and its time tracing.
  const t = tracerStats.value;
  const settled = t?.settled !== undefined && status.value !== "done" ? ` · ${Math.floor(t.settled * 100)}% of pixels done` : "";
  const gpu = t?.renderMs ? ` (${(t.renderMs / 1000).toFixed(1)} s tracing)` : "";
  const main =
    status.value === "done"
      ? `Done: ${passes} in ${elapsed.value}${gpu}`
      : `${passes}${settled} · ${elapsed.value}`;
  return seq + main + denoiseNote.value;
});
/** What traced the picture, beside the window's title, and more of it under the cursor. */
const tracedBy = computed(() => {
  const label = tracerKind(usedRenderer.value)?.label ?? "boa-ray";
  const by = usedRenderer.value === "boa-ray" ? boaRayBackend.value : null;
  if (!by) return { label };
  if (by.backend === "program") return { label: `${label} (local program)`, title: `On ${by.reason}` };
  return by.backend === "gpu" ? { label: `${label} (GPU)` } : { label: `${label} (CPU)`, title: `On the CPU: ${by.reason}` };
});
const hasQueue = computed(() => programIn.value || programJobs.value.length > 0);
const warningCount = computed(() => warnings.value.split("\n").filter(Boolean).length);

/** The image as a sequence's frames are saved (frameToPng): without the Preview Exposure, with its alpha. */
async function save() {
  const png = await frameToPng();
  if (!png) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
  a.download = "render.png";
  a.click();
  URL.revokeObjectURL(a.href);
}

function setSize(axis: "width" | "height", value: string) {
  const n = Math.round(Number(value));
  if (n >= 16 && n <= 4096) outputSize.value = { ...outputSize.value, [axis]: n };
}
/** The size fields show what is rendered; they are typed only when that is the output size, not running. */
const sizeShown = computed(() => (mode.value && elsewhere.value?.size) || renderSize.value);
const sizeLocked = computed(() => !!mode.value || sizeShown.value.width !== outputSize.value.width || sizeShown.value.height !== outputSize.value.height);

const key = (action: string) => chordFor(keymap, action);
const button =
  "grid size-7 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";
const lit = "bg-sodium/90 text-sunken hover:bg-sodium hover:text-sunken";
</script>

<template>
  <section
    v-if="windowOpen"
    @pointerdown.capture="raise"
    @focusin="raise"
    class="fixed flex flex-col overflow-hidden rounded-[4px] border border-rule bg-panel shadow-[0_12px_32px_rgb(0_0_0/0.5)]"
    :style="style"
    aria-label="Rendered Frame Window"
  >
    <header
      ref="header"
      class="flex h-8 shrink-0 cursor-move items-center gap-2 border-b border-rule bg-raised px-3 select-none"
    >
      <h2 class="text-[12px] font-semibold">Rendered Frame Window</h2>
      <span class="text-[11px] text-faint" :title="tracedBy.title">{{ tracedBy.label }}</span>
      <button
        type="button"
        class="ml-auto grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink"
        title="Close"
        @click="windowOpen = false"
      >
        <X class="size-3.5" aria-hidden="true" /><span class="sr-only">Close</span>
      </button>
    </header>

    <div class="flex shrink-0 flex-wrap items-center gap-1 border-b border-rule px-2 py-1">
      <button
        type="button"
        :class="[button, mode === 'production' ? lit : '']"
        :title="`Render (${key('render.production')})`"
        @click="renderFrame()"
      >
        <Play class="size-4" aria-hidden="true" /><span class="sr-only">Render</span>
      </button>
      <button
        type="button"
        :class="[button, mode === 'activeShade' ? lit : '']"
        :aria-pressed="mode === 'activeShade'"
        title="ActiveShade: keeps rendering while you move the view and edit"
        @click="actions.run('render.activeShade')"
      >
        <Sparkles class="size-4" aria-hidden="true" /><span class="sr-only">ActiveShade</span>
      </button>
      <button type="button" :class="button" :disabled="!mode" title="Stop" @click="stopRender()">
        <Square class="size-3.5" aria-hidden="true" /><span class="sr-only">Stop</span>
      </button>
      <span class="mx-1 h-4 border-l border-rule" />
      <label class="flex items-center gap-1 text-[11px] text-muted">
        <span class="sr-only">Width</span>
        <input
          class="h-6 w-14 rounded-[3px] border border-rule bg-sunken px-1.5 text-right text-ink disabled:text-muted"
          :value="sizeShown.width"
          :disabled="sizeLocked"
          aria-label="Output width"
          @change="setSize('width', ($event.target as HTMLInputElement).value)"
        />
        ×
        <input
          class="h-6 w-14 rounded-[3px] border border-rule bg-sunken px-1.5 text-right text-ink disabled:text-muted"
          :value="sizeShown.height"
          :disabled="sizeLocked"
          aria-label="Output height"
          @change="setSize('height', ($event.target as HTMLInputElement).value)"
        />
      </label>
      <button
        type="button"
        :class="[button, fitToWindow ? lit : '']"
        :aria-pressed="fitToWindow"
        title="Fit resolution to window (ActiveShade): resizing the window changes the resolution rendered. Off, the output size is kept and the image scaled to fit."
        @click="fitToWindow = !fitToWindow"
      >
        <Maximize class="size-3.5" aria-hidden="true" /><span class="sr-only"
          >Fit resolution to window</span
        >
      </button>
      <span class="mx-1 h-4 border-l border-rule" />
      <label
        class="flex items-center gap-2 text-[11px] text-muted"
        title="Preview Exposure in stops: only how the window shows the image, not what Save Image writes. Double-click to reset."
        @dblclick="exposure = 0"
      >
        <span :class="exposure ? 'text-sodium' : ''">Preview Exposure</span>
        <input
          v-model.number="exposure"
          type="range"
          min="-3"
          max="3"
          step="0.25"
          class="w-24 accent-sodium"
        />
        <span class="w-8 text-ink tabular-nums">{{ exposure > 0 ? "+" : "" }}{{ exposure }}</span>
      </label>
      <span class="mx-1 h-4 border-l border-rule" />
      <label
        class="flex items-center gap-1.5 text-[11px] text-muted"
        title="Open Image Denoise on the render, with boa-ray's albedo and normals: Fast (small network) or High (large). Loads on first use."
      >
        Denoise
        <select
          v-model="denoiseQuality"
          class="h-6 rounded-[3px] border border-rule bg-sunken px-1 text-ink"
          aria-label="Denoise"
        >
          <option value="off">Off</option>
          <option value="fast">Fast</option>
          <option value="high">High</option>
        </select>
      </label>
      <div
        v-if="denoiseQuality !== 'off' && usedRenderer === 'boa-ray'"
        class="flex h-6 overflow-hidden rounded-[3px] border border-rule text-[11px]"
        role="group"
        aria-label="Show"
      >
        <button
          v-for="v in [false, true]"
          :key="String(v)"
          type="button"
          class="px-2"
          :class="
            showDenoised === v
              ? 'bg-sodium/90 text-sunken'
              : 'text-muted hover:bg-hover hover:text-ink'
          "
          :aria-pressed="showDenoised === v"
          :title="v ? 'Show the denoised image' : 'Show the raw passes'"
          @click="showDenoised = v"
        >
          {{ v ? "Denoised" : "Raw" }}
        </button>
      </div>
      <button
        type="button"
        :class="[button, 'ml-auto', showGrade ? lit : '']"
        :aria-pressed="showGrade"
        title="Color corrections: exposure, white balance, filmic tonemap… (V-Ray's layers)"
        @click="showGrade = !showGrade"
      >
        <SlidersHorizontal class="size-4" aria-hidden="true" /><span class="sr-only"
          >Color corrections</span
        >
      </button>
      <button
        type="button"
        :class="button"
        :disabled="!frame"
        title="Save Image (PNG), as shown"
        @click="save"
      >
        <Download class="size-4" aria-hidden="true" /><span class="sr-only">Save Image</span>
      </button>
    </div>

    <div class="flex min-h-0 flex-1">
      <div
        ref="area"
        class="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[#16181b]"
        @wheel.prevent="onWheel"
        @pointerdown="onPointerDown"
        @auxclick.prevent
      >
        <div
          class="absolute inset-0 grid place-items-center"
          :style="{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }"
        >
          <canvas
            v-show="frame"
            ref="canvas"
            class="size-full object-contain"
            :class="(picture?.coarse && boaRayBackend?.backend === 'cpu') || view.zoom > 2 ? '[image-rendering:pixelated]' : ''"
          />
        </div>
        <p
          v-if="!frame"
          class="absolute inset-0 grid place-items-center px-6 text-center text-[12px] text-muted"
        >
          {{ statusText }}
        </p>
      </div>
      <GradePanel v-if="showGrade" />
    </div>

    <footer class="flex min-h-7 shrink-0 items-center gap-3 border-t border-rule px-3 text-[11px]">
      <span data-render-state class="truncate" :class="status === 'error' ? 'text-red-300' : 'text-muted'">{{
        statusText
      }}</span>
      <button
        v-if="hasQueue"
        type="button"
        class="ml-auto shrink-0 text-faint hover:text-ink"
        title="Opens the Render Queue"
        @click="openQueue"
      >
        {{ queueText }}
      </button>
      <button
        v-if="warningCount"
        type="button"
        class="shrink-0 text-faint hover:text-ink"
        :class="hasQueue ? '' : 'ml-auto'"
        @click="showWarnings = !showWarnings"
      >
        {{ warningCount }} {{ warningCount === 1 ? "note" : "notes" }} from {{ tracerKind(usedRenderer)?.label ?? "boa-ray" }}
      </button>
      <button
        type="button"
        class="shrink-0 text-faint tabular-nums hover:text-ink"
        :class="warningCount || hasQueue ? '' : 'ml-auto'"
        title="Zoom (wheel; middle drag pans). Click to fit the image to the window."
        @click="fit"
      >
        {{ view.zoom === 1 && !view.x && !view.y ? "Fit" : `${Math.round(view.zoom * 100)}%` }}
      </button>
    </footer>
    <pre
      v-if="showWarnings && warningCount"
      class="max-h-32 shrink-0 overflow-auto border-t border-rule px-3 py-2 text-[11px] whitespace-pre-wrap text-muted"
      >{{ warnings }}</pre>

    <WindowResize :start="startResize" />
  </section>
</template>
