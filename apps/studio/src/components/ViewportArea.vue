<script setup lang="ts">
// The four viewports, and what sits on them: each view's frame, its label menus (the view, and how
// it is drawn), and what to do when the scene is empty.
import { chordFor } from "@3js-studio/behaviour";
import { onRendererTrouble, type ViewKind, webgpuRenderer } from "@3js-studio/viewport";
import { Lock, Play } from "@lucide/vue";
import { TresCanvas } from "@tresjs/core";
import { useEventListener } from "@vueuse/core";
import { NeutralToneMapping, PCFShadowMap } from "three";
import { choiceOf, pickChoice, RENDERER_CHOICES } from "../lib/render/renderers.ts";
import { computed, onBeforeUnmount, ref, toValue, useTemplateRef, watch, watchEffect } from "vue";

import {
  actions,
  fileName,
  keymap,
  loading,
  model,
  docVersion,
  region,
  selectionLocked,
  viewports,
  viewportVersion,
} from "../lib/studio.ts";
import { backdropOf, backdropVersion, cameraOfView, setBackground, setViewFov } from "../lib/cameraViews.ts";
import { safeFrame } from "../lib/lightLister.ts";
import { renderSettings } from "../lib/render/render.ts";
import { linkLine } from "../lib/hierarchy.ts";
import { activeShadeDenoise, activeShadeTracer, followTracedView, startTraced, stopTraced, traceHost, traceLabel, tracedView, traceProgress, traceShowing } from "../lib/render/activeShade.ts";
import { initNotes } from "../lib/notes.ts";
import { playable, playOpen } from "../lib/playControls.ts";
import { closeOnEscape } from "../lib/popups.ts";
import AgentActivity from "./AgentActivity.vue";
import AgentLink from "./AgentLink.vue";
import Spinner from "./Spinner.vue";
import ViewportsHost from "./ViewportsHost.vue";

defineProps<{ dragging: boolean }>();

// The scene's notes over the views, and their tools (lib/notes.ts).
initNotes();

/** The views draw on WebGPU only (no WebGL 2 fallback: @3js-studio/viewport webgpuRenderer). Tres awaits its init(). */
let viewsRenderer: unknown = null;
const makeRenderer = ({ canvas }: { canvas: Parameters<typeof toValue<HTMLCanvasElement>>[0] }) => {
  const renderer = webgpuRenderer({ canvas: toValue(canvas), antialias: true });
  renderer.onDeviceLost = (info) => viewsLost(info);
  // three passes its error record ({ api, type, message }), though its types say a string.
  renderer.onError = ((info: { type?: string; message?: string }) => viewsGpuError(info)) as never;
  viewsRenderer = renderer;
  return renderer;
};

/**
 * What stops the views is said over them, in plain words with what to do, and as a console error (an agent's page_errors).
 * A view that has stopped drawing keeps its last picture, which looks like a working view.
 */
const viewsNotice = ref("");
let noticeTimer = 0;
function sayOverViews(text: string, forMs = 10_000) {
  window.clearTimeout(noticeTimer);
  viewsNotice.value = text;
  if (forMs) noticeTimer = window.setTimeout(() => (viewsNotice.value = ""), forMs);
}
// The renderer put right after something left it drawing elsewhere, or a compile that holds the rest back.
onBeforeUnmount(
  onRendererTrouble((renderer, message) => {
    if (renderer !== viewsRenderer) return;
    sayOverViews(`The views: ${message} If they still look stuck, save, then reload the page.`, 20_000);
  }),
);
/** The views have stopped for good (until a reload): their last picture is covered, so it isn't taken for a working view. */
const viewsStopped = ref(false);

/**
 * The GPU refusing the views' work: what it refused isn't drawn. Out of memory is the one a person can act on (other tabs
 * or programs holding the GPU); another error is said as the GPU gave it. Once every few seconds at most.
 */
let gpuErrorSaid = 0;
function viewsGpuError(info: { type?: string; message?: string }) {
  const out = info.type === "GPUOutOfMemoryError";
  console.error(`3js Studio: the views' GPU refused their work (${info.type ?? "GPU error"}): ${info.message ?? "no message"}`);
  const now = performance.now();
  if (now - gpuErrorSaid < 5_000) return;
  gpuErrorSaid = now;
  sayOverViews(
    out
      ? "The GPU is out of memory: parts of the scene may not be drawn. Close other tabs or programs using the GPU, then save and reload the page."
      : `The GPU refused some of the views' work (${(info.message ?? info.type ?? "no reason given").split("\n")[0]!.slice(0, 160)}): parts of the scene may not be drawn. Save, then reload the page.`,
    30_000,
  );
}

/**
 * When the browser takes the GPU device away (memory pressure from several tabs tracing at once, a driver reset), three
 * logs it and stops drawing: every view and `look` went blank with no page error, the scene intact, until a reload. The
 * views are made again on a new device in place, as a reload would, without one:
 * the canvas (and its renderer) mounts afresh and the views attach to the same scene. Said on screen; a device lost
 * again and again within a minute is left to a reload, said so.
 */
const rendererGeneration = ref(0);
const losses: number[] = [];
function viewsLost(info: { message?: string; reason?: string | null }) {
  const why = [info.reason, info.message].filter(Boolean).join(": ") || "no reason given";
  console.error(`3js Studio: the views' GPU device was lost (${why}).`);
  const now = performance.now();
  losses.push(now);
  while (losses.length && now - losses[0]! > 60_000) losses.shift();
  if (losses.length > 3) {
    sayOverViews(`The graphics device keeps being lost (${why}), so the views have stopped drawing. Save, then reload the page.`, 0);
    viewsStopped.value = true;
    return;
  }
  sayOverViews(`The graphics device was lost (${why}): the views were made again.`);
  // Laid out, framed and drawn as they were: the new ones start as a fresh tab's.
  void import("../lib/files.ts").then(({ keepViewsForRemount }) => {
    const putBack = keepViewsForRemount();
    rendererGeneration.value++;
    return putBack();
  });
}

const menu = ref<{ view: number; kind: "view" | "shading" } | null>(null);
// A press anywhere else closes it (its own and its labels' stop at them): left open, it would keep the keys.
useEventListener(window, "pointerdown", () => (menu.value = null));
closeOnEscape(() => !!menu.value, () => (menu.value = null));

/** The scene's view exposure in stops (the views draw every scene through it; studio.ts applies it). */
const viewExposure = computed(() => {
  void docVersion.value;
  return typeof model.doc.viewExposure === "number" ? model.doc.viewExposure : 0;
});
function setViewExposure(stops: number) {
  model.set("scene/viewExposure", stops ? stops : undefined, { label: "Views' Exposure", merge: "view-exposure" });
}

const views = computed(() => {
  void viewportVersion.value;
  const v = viewports.value;
  if (!v) return [];
  return v.layout().map(({ index, view, rect }) => ({
    index,
    rect,
    label: view.label,
    shading:
      tracedView.value === index
        ? `ActiveShade: ${traceLabel.value}`
        : view.shading === "wireframe"
          ? "Wireframe"
          : view.surfaceLook
            ? (BAKE_LOOKS.find((l) => l.id === view.surfaceLook)?.label ?? "Shaded")
          : view.edgedFaces
            ? "Shaded + Edges"
            : "Shaded",
    traced: tracedView.value === index,
    active: index === v.active,
    edgedFaces: view.edgedFaces,
    shadows: view.shadows,
    wireframe: view.shading === "wireframe",
    look: view.surfaceLook,
    perspective: view.kind === "perspective",
    fov: view.fov,
    camera: !!view.cameraLabel,
    // The frame a camera view's FOV spans: its background's shape or the render's (cameraViews.ts).
    frameAspect: view.frameAspect,
    backdrop: backdropOf(index),
    hasBackground: !!(view.cameraLabel && cameraBackground(index)),
    backgroundShown: !cameraBackground(index)?.hidden,
    backgroundOpacity: cameraBackground(index)?.opacity ?? 1,
  }));
});

/** The background record of a view's camera, shown or not. */
/** A box placed in the whole viewport area: the view's rect offset by a box inside it. */
function offsetBox(rect: { x: number; y: number }, box: { left: string; top: string; width: string; height: string }) {
  return { left: `${rect.x + parseFloat(box.left)}px`, top: `${rect.y + parseFloat(box.top)}px`, width: box.width, height: box.height };
}

function cameraBackground(index: number) {
  void backdropVersion.value;
  void docVersion.value;
  const id = cameraOfView(index);
  return id ? model.doc.nodes[id]?.background : undefined;
}

/** A box of the frame's shape (a camera's, else the render's), as large as fits the view, at a share of that size. */
function safeBox(rect: { width: number; height: number }, share: number, frame?: number | null) {
  const aspect = frame ?? renderSettings.value.width / Math.max(renderSettings.value.height, 1);
  const width = Math.min(rect.width, rect.height * aspect) * share;
  const height = (width / aspect);
  return { left: `${(rect.width - width) / 2}px`, top: `${(rect.height - height) / 2}px`, width: `${width}px`, height: `${height}px` };
}

const VIEW_CHOICES: { kind: ViewKind; label: string; action: string }[] = [
  { kind: "perspective", label: "Perspective", action: "viewport.view.perspective" },
  { kind: "orthographic", label: "Orthographic", action: "viewport.view.orthographic" },
  { kind: "top", label: "Top", action: "viewport.view.top" },
  { kind: "bottom", label: "Bottom", action: "viewport.view.bottom" },
  { kind: "front", label: "Front", action: "viewport.view.front" },
  { kind: "back", label: "Back", action: "viewport.view.back" },
  { kind: "left", label: "Left", action: "viewport.view.left" },
  { kind: "right", label: "Right", action: "viewport.view.right" },
];

const chord = (action: string) => chordFor(keymap, action);

function toggleMenu(view: number, kind: "view" | "shading") {
  viewports.value?.activate(view);
  menu.value = menu.value?.view === view && menu.value.kind === kind ? null : { view, kind };
}

/** Runs an action on the view whose menu it came from, as the key would on the active view. */
function choose(action: string) {
  if (menu.value) viewports.value?.activate(menu.value.view);
  actions.run(action);
  menu.value = null;
}

function shade(view: number, wireframe: boolean) {
  if (tracedView.value === view) stopTraced();
  viewports.value?.setLook(null, view);
  viewports.value?.setShading(wireframe ? "wireframe" : "shaded", view);
  menu.value = null;
}

/** A view's look at the scene's bakes: one view baked beside one live is the comparison. */
const BAKE_LOOKS = [
  { id: "baked", label: "Baked", needs: "light", note: "Each baked surface as a game or a viewer draws it from the bake: its colour times its lightmap, lit by nothing else" },
  { id: "bakedLight", label: "Baked Light Only", needs: "light", note: "The lightmap alone on the baked surfaces: the light, without their colours" },
  { id: "occlusion", label: "Occlusion", needs: "occlusion", note: "The baked ambient occlusion, white open to black closed in, from a texture or per vertex" },
  { id: "complete", label: "Complete", needs: "complete", note: "The Complete bake drawn unlit: the final lit colour as a viewer that draws only that image shows it" },
] as const;
/** The looks some baked object can show, by what was baked. */
const bakeLooks = computed(() => {
  void docVersion.value;
  const has = { light: false, occlusion: false, complete: false };
  for (const n of Object.values(model.doc.nodes)) {
    if (n.bake?.lightMap) has.light = true;
    if (n.bake?.occlusionMap || n.bake?.vertexOcclusion) has.occlusion = true;
    if (n.bake?.completeMap) has.complete = true;
  }
  return BAKE_LOOKS.filter((l) => has[l.needs]);
});
const anyBaked = computed(() => bakeLooks.value.length > 0);
function look(view: number, id: string) {
  if (tracedView.value === view) stopTraced();
  viewports.value?.setShading("shaded", view);
  viewports.value?.setLook(id, view);
  menu.value = null;
}

function toggleHelpers() {
  const v = viewports.value;
  if (v) v.tracedHelpers = !v.tracedHelpers;
}

function trace(view: number, choice: string) {
  menu.value = null;
  if (tracedView.value === view && choiceOf(activeShadeTracer.value) === choice) return stopTraced();
  viewports.value?.setShading("shaded", view);
  void startTraced(view, pickChoice(choice));
}

// Where the tracer's canvas sits: under the views' canvas, in its view's rectangle.
const host = useTemplateRef<HTMLElement>("traceHost");
watchEffect(() => (traceHost.value = host.value));
const tracedRect = computed(() => views.value.find((v) => v.traced)?.rect ?? null);
watch(views, () => {
  if (tracedView.value !== null && !tracedRect.value) stopTraced();
  else followTracedView();
});
const progressText = computed(() => {
  const p = traceProgress.value;
  if (!p) return "";
  if (p.phase === "error") return p.problem || "It stopped.";
  const samples = `${Math.floor(p.samples)} ${Math.floor(p.samples) === 1 ? "sample" : "samples"}`;
  // Drawn meanwhile with each material's constants: said first, so plain spheres aren't taken for the result.
  if (p.pending) return p.samples >= 1 ? `${samples}, ${p.pending}…` : `${p.pending[0]!.toUpperCase()}${p.pending.slice(1)}…`;
  if (p.phase === "preparing") return "Preparing…";
  if (p.samples < 1) return "Moving…";
  // On the CPU because its GPU kernel can't take the scene: why, in a few words (the whole note in the tooltip).
  const why = p.backend === "cpu" ? p.notes.find((n) => n.startsWith("On the CPU: "))?.slice("On the CPU: ".length) : undefined;
  const smaller = p.notes.find((n) => n.startsWith("The scene's textures are at "))?.match(/1\/\d+/)?.[0];
  const wrong = p.notes.some((n) => n.startsWith("boa-ray can't draw "));
  return `${samples}${p.backend ? `, ${p.backend}` : ""}${why ? ` (${why.replace(/^the GPU kernel doesn't do these yet: /, "GPU can't do ")})` : ""}${smaller ? `, textures at ${smaller} size` : ""}${wrong ? ", some materials wrong: point here" : ""}`;
});
</script>

<template>
  <section
    class="relative min-h-0 min-w-0 bg-sunken"
    aria-label="Viewports"
  >
    <!-- Select and Link's dashed line, from the child pressed to the pointer, as Max draws it. -->
    <svg v-if="linkLine" class="pointer-events-none fixed inset-0 z-50 h-full w-full" aria-hidden="true">
      <line :x1="linkLine.x1" :y1="linkLine.y1" :x2="linkLine.x2" :y2="linkLine.y2" stroke="#000" stroke-opacity="0.6" stroke-width="3" />
      <line :x1="linkLine.x1" :y1="linkLine.y1" :x2="linkLine.x2" :y2="linkLine.y2" stroke="#fff" stroke-width="1.5" stroke-dasharray="6 4" />
    </svg>
    <div
      ref="traceHost"
      class="absolute bg-black"
      :class="tracedRect ? (traceShowing ? '' : 'invisible') : 'hidden'"
      :style="tracedRect ? { left: `${tracedRect.x}px`, top: `${tracedRect.y}px`, width: `${tracedRect.width}px`, height: `${tracedRect.height}px` } : {}"
    />
    <!-- Cameras' backgrounds, beneath the canvas (their views clear transparent), each filling its camera's frame. -->
    <template v-for="v in views" :key="`backdrop-${v.index}`">
      <img
        v-if="v.backdrop"
        :src="v.backdrop.url"
        alt=""
        class="pointer-events-none absolute"
        :style="{ ...offsetBox(v.rect, safeBox(v.rect, 1, v.frameAspect)), opacity: v.backdrop.opacity }"
      />
    </template>
    <div class="absolute inset-0">
      <TresCanvas :key="rendererGeneration" :renderer="makeRenderer" render-mode="on-demand" :tone-mapping="NeutralToneMapping" :shadow-map-type="PCFShadowMap" :dpr="[1, 2]">
        <ViewportsHost />
      </TresCanvas>
    </div>
    <div v-if="viewsStopped" class="pointer-events-none absolute inset-0 z-10 bg-sunken/70" />
    <p
      v-if="viewsNotice"
      role="status"
      class="pointer-events-none absolute left-1/2 z-20 max-w-[min(90%,40rem)] -translate-x-1/2 rounded-[4px] border border-rule bg-panel/95 px-3 py-1.5"
      :class="viewsStopped ? 'top-1/2 -translate-y-1/2' : 'bottom-2'"
    >
      {{ viewsNotice }}
    </p>
    <!-- What is open, or the one placed scene selected, has controls to play with: the way to them. -->
    <button
      v-if="playable && !playOpen"
      type="button"
      class="absolute top-1.5 right-1.5 z-10 flex max-w-64 items-center gap-1.5 rounded-[3px] border border-rule bg-panel/90 px-2 py-0.5 font-semibold backdrop-blur-sm hover:bg-hover"
      title="Move what this scene publishes as a game would. Nothing in the scene changes."
      @pointerdown.stop
      @click="actions.run('tool.playControls')"
    >
      <Play class="size-3 shrink-0 text-sodium" aria-hidden="true" />
      <span class="truncate">Play Controls{{ playable.name ? `: ${playable.name}` : "" }}</span>
    </button>
    <AgentActivity />
    <AgentLink />

    <div
      v-for="v in views"
      :key="v.index"
      class="pointer-events-none absolute"
      :style="{
        left: `${v.rect.x}px`,
        top: `${v.rect.y}px`,
        width: `${v.rect.width}px`,
        height: `${v.rect.height}px`,
      }"
    >
      <div class="absolute inset-0" :class="v.active ? 'ring-2 ring-sodium ring-inset' : ''" />
      <!-- Max's Safe Frame: what a render shows, its action area and its title area inside. The render's edge is a light
           neutral, not sodium: sodium marks the active view, and with the frame on every view would read as active. -->
      <template v-if="safeFrame">
        <div class="absolute border border-ink/60" :style="safeBox(v.rect, 1, v.frameAspect)" />
        <div class="absolute border border-[#7fc9c4]/70" :style="safeBox(v.rect, 0.9, v.frameAspect)" />
        <div class="absolute border border-[#d58f9c]/70" :style="safeBox(v.rect, 0.8, v.frameAspect)" />
      </template>
      <div class="pointer-events-auto absolute top-1.5 left-1.5 flex gap-1" @pointerdown.stop>
        <button
          type="button"
          class="rounded-[3px] bg-sunken/70 px-1.5 py-0.5 font-semibold backdrop-blur-sm hover:bg-hover"
          :class="v.active ? 'text-sodium' : 'text-ink'"
          :aria-expanded="menu?.view === v.index && menu.kind === 'view'"
          @click="toggleMenu(v.index, 'view')"
        >
          {{ v.label }}
        </button>
        <button
          type="button"
          class="rounded-[3px] bg-sunken/70 px-1.5 py-0.5 text-muted backdrop-blur-sm hover:bg-hover hover:text-ink"
          :aria-expanded="menu?.view === v.index && menu.kind === 'shading'"
          @click="toggleMenu(v.index, 'shading')"
        >
          {{ v.shading }}
        </button>
        <!-- The selection is locked: said where a click that selects nothing is made, and let go here. -->
        <button
          v-if="v.active && selectionLocked"
          type="button"
          class="grid place-items-center rounded-[3px] bg-sodium/90 px-1.5 text-sunken backdrop-blur-sm hover:bg-sodium"
          :title="`Selection locked: click to unlock (${chord('selection.lock')})`"
          @click="actions.run('selection.lock')"
        >
          <Lock class="size-3.5" aria-hidden="true" /><span class="sr-only">Unlock the selection</span>
        </button>
      </div>

      <p
        v-if="v.traced && progressText"
        class="absolute bottom-1.5 left-1.5 max-w-[90%] truncate rounded-[3px] bg-sunken/70 px-1.5 py-0.5 backdrop-blur-sm"
        :class="traceProgress?.phase === 'error' ? 'text-danger' : 'text-muted'"
        :title="traceProgress?.problem || traceProgress?.notes.join('\n')"
      >
        {{ progressText }}
      </p>
      <div
        v-if="menu?.view === v.index"
        class="pointer-events-auto absolute top-8 z-10 w-52 rounded-[4px] border border-rule bg-panel py-1 shadow-[0_8px_24px_rgb(0_0_0/0.45)]"
        :class="menu.kind === 'view' ? 'left-1.5' : 'left-16'"
        role="menu"
        @pointerdown.stop
      >
        <template v-if="menu.kind === 'view'">
          <button
            v-for="c in VIEW_CHOICES"
            :key="c.kind"
            type="button"
            role="menuitem"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            :class="c.label === v.label ? 'text-sodium' : ''"
            @click="choose(c.action)"
          >
            {{ c.label }}
            <kbd v-if="chord(c.action)" class="font-sans text-faint">{{ chord(c.action) }}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            :class="v.camera ? 'text-sodium' : ''"
            @click="choose('view.camera')"
          >
            Camera
            <kbd v-if="chord('view.camera')" class="font-sans text-faint">{{
              chord("view.camera")
            }}</kbd>
          </button>
          <template v-if="v.perspective">
            <div class="my-1 border-t border-rule" />
            <label
              class="flex items-center justify-between gap-2 px-3 py-1"
              :title="v.camera ? 'The camera’s field of view: sets its focal length' : 'The view’s horizontal field of view, as Max’s Viewport Configuration sets it'"
            >
              <span class="text-muted">FOV</span>
              <Spinner
                class="w-24"
                :model-value="Math.round(v.fov * 100) / 100"
                label="Field of view"
                :step="0.2"
                :min="1"
                :max="175"
                suffix="°"
                @update:model-value="setViewFov(v.index, $event)"
              />
            </label>
            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
              @click="choose('view.background')"
            >
              Viewport Background...
              <kbd v-if="chord('view.background')" class="font-sans text-faint">{{ chord("view.background") }}</kbd>
            </button>
            <template v-if="v.hasBackground">
              <button
                type="button"
                role="menuitemcheckbox"
                :aria-checked="v.backgroundShown"
                class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
                :class="v.backgroundShown ? 'text-sodium' : ''"
                @click="setBackground(v.index, { hidden: v.backgroundShown })"
              >
                Show Background
              </button>
              <label class="flex items-center justify-between gap-2 px-3 py-1" title="How strongly the camera's background shows behind the scene">
                <span class="text-muted">Opacity</span>
                <Spinner class="w-24" :model-value="Math.round(v.backgroundOpacity * 100)" label="Background opacity" :step="5" :min="0" :max="100" suffix="%" @update:model-value="setBackground(v.index, { opacity: $event / 100 })" />
              </label>
              <button type="button" role="menuitem" class="flex w-full px-3 py-1 text-left hover:bg-hover" @click="setBackground(v.index, null)">Remove Background</button>
            </template>
          </template>
        </template>
        <template v-else>
          <button
            type="button"
            role="menuitemradio"
            :aria-checked="!v.wireframe && !v.traced && !v.look"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            :class="!v.wireframe && !v.traced && !v.look ? 'text-sodium' : ''"
            @click="shade(v.index, false)"
          >
            Shaded
          </button>
          <button
            type="button"
            role="menuitemradio"
            :aria-checked="v.wireframe"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            :class="v.wireframe ? 'text-sodium' : ''"
            @click="shade(v.index, true)"
          >
            Wireframe <kbd class="font-sans text-faint">{{ chord("viewport.wireframe") }}</kbd>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            :aria-checked="v.edgedFaces"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            :class="v.edgedFaces ? 'text-sodium' : ''"
            @click="choose('viewport.edgedFaces')"
          >
            Edged Faces <kbd class="font-sans text-faint">{{ chord("viewport.edgedFaces") }}</kbd>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            :aria-checked="v.shadows"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            :class="v.shadows ? 'text-sodium' : ''"
            title="The shadows the scene's own lights cast, in this view when it is shaded. Plane and Disc lights and a Dome cast none here; a render has them all."
            @click="choose('viewport.shadows')"
          >
            Shadows <kbd class="font-sans text-faint">{{ chord("viewport.shadows") }}</kbd>
          </button>
          <template v-if="anyBaked">
            <div class="my-1 border-t border-rule" />
            <p class="px-3 pt-0.5 pb-1 text-muted">Bake</p>
            <button
              v-for="l in bakeLooks"
              :key="l.id"
              type="button"
              role="menuitemradio"
              :aria-checked="v.look === l.id"
              class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
              :class="v.look === l.id ? 'text-sodium' : ''"
              :title="l.note"
              @click="look(v.index, l.id)"
            >
              {{ l.label }}
            </button>
            <div class="my-1 border-t border-rule" />
          </template>
          <label
            class="flex items-center justify-between gap-2 px-3 py-1"
            title="How bright the views draw the scene, in stops: Max's Scene Linear Exposure. Saved with the scene; renders keep their own."
          >
            <span class="text-muted">Exposure</span>
            <Spinner class="w-24" :model-value="viewExposure" label="Views' exposure" :step="0.25" :min="-20" :max="20" @update:model-value="setViewExposure" />
          </label>
          <template v-if="v.perspective">
            <div class="my-1 border-t border-rule" />
            <p class="px-3 pt-0.5 pb-1 text-muted">ActiveShade</p>
            <button
              v-for="c in RENDERER_CHOICES.filter((c) => !c.disabled)"
              :key="c.value"
              type="button"
              role="menuitemradio"
              :aria-checked="v.traced && choiceOf(activeShadeTracer) === c.value"
              class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
              :class="v.traced && choiceOf(activeShadeTracer) === c.value ? 'text-sodium' : ''"
              :title="c.note"
              @click="trace(v.index, c.value)"
            >
              {{ c.label }}
            </button>
            <button
              v-if="v.traced"
              type="button"
              role="menuitemcheckbox"
              :aria-checked="viewports?.tracedHelpers"
              class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
              :class="viewports?.tracedHelpers ? 'text-sodium' : ''"
              title="Light and camera icons over the render, so they can be seen and clicked"
              @click="toggleHelpers"
            >
              Show Light and Camera Icons
            </button>
            <button
              v-if="v.traced"
              type="button"
              role="menuitemcheckbox"
              :aria-checked="activeShadeDenoise"
              class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
              :class="activeShadeDenoise ? 'text-sodium' : ''"
              title="Open Image Denoise over the render. Loads its network the first time."
              @click="activeShadeDenoise = !activeShadeDenoise; menu = null"
            >
              Denoise
            </button>
          </template>
          <div class="my-1 border-t border-rule" />
          <button
            type="button"
            role="menuitemcheckbox"
            :aria-checked="viewports?.grid"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            @click="choose('viewport.grid')"
          >
            Show Grid <kbd class="font-sans text-faint">{{ chord("viewport.grid") }}</kbd>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            :aria-checked="viewports?.brackets"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            @click="choose('viewport.brackets')"
          >
            Selection Brackets
            <kbd class="font-sans text-faint">{{ chord("viewport.brackets") }}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            class="flex w-full items-center justify-between px-3 py-1 text-left hover:bg-hover"
            @click="choose('viewport.maximize')"
          >
            {{ viewports?.maximized ? "Restore Viewports" : "Maximize Viewport" }}
            <kbd class="font-sans text-faint">{{ chord("viewport.maximize") }}</kbd>
          </button>
        </template>
      </div>
    </div>

    <!-- The region being dragged: dashed for Crossing, solid for Window, as Max draws them. -->
    <svg v-if="region" class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
      <g
        class="fill-ink/5 stroke-ink/80"
        :stroke-dasharray="region.window ? undefined : '4 3'"
        stroke-width="1"
      >
        <rect
          v-if="region.shape === 'rectangle'"
          :x="Math.min(region.points[0]!.x, region.points.at(-1)!.x)"
          :y="Math.min(region.points[0]!.y, region.points.at(-1)!.y)"
          :width="Math.abs(region.points.at(-1)!.x - region.points[0]!.x)"
          :height="Math.abs(region.points.at(-1)!.y - region.points[0]!.y)"
        />
        <circle
          v-else-if="region.shape === 'circle'"
          :cx="region.points[0]!.x"
          :cy="region.points[0]!.y"
          :r="region.radius"
        />
        <polygon
          v-else-if="region.shape === 'lasso'"
          :points="region.points.map((p) => `${p.x},${p.y}`).join(' ')"
        />
        <template v-else>
          <polyline
            :points="region.points.map((p) => `${p.x},${p.y}`).join(' ')"
            class="fill-none stroke-sodium/40"
            stroke-linecap="round"
            stroke-linejoin="round"
            :stroke-width="region.radius * 2"
            stroke-dasharray="none"
          />
          <circle
            :cx="region.points.at(-1)!.x"
            :cy="region.points.at(-1)!.y"
            :r="region.radius"
            class="fill-none"
          />
        </template>
      </g>
    </svg>
    <div
      v-if="dragging"
      class="pointer-events-none absolute inset-0 grid place-items-center bg-sodium/8 ring-2 ring-sodium/60 ring-inset"
    >
      <p class="rounded-[4px] border border-rule bg-panel/95 px-4 py-2 text-[13px] font-semibold">
        Drop to open
      </p>
    </div>
    <div v-if="loading" class="pointer-events-none absolute inset-0 grid place-items-center">
      <p class="rounded-[4px] border border-rule bg-panel/95 px-4 py-2">Reading {{ fileName }}…</p>
    </div>
  </section>
</template>
