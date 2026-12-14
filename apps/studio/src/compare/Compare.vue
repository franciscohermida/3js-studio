<script setup lang="ts">
// The renderers side by side: run the bench's scenes through the tracers on this machine, or read a
// saved run from the results folder the glob below reads (none in a tree without one). A wipe between two images,
// their difference, and the numbers.
// The notes on each renderer, and what the numbers mean, are in docs/renderers.
import { canRun, TRACERS, type TracerId, tracerKind } from "@3js-studio/renderers";
import { BENCH_SCENES, type BenchRun, difference, machine, type Measurement, measure, VERSIONS } from "@3js-studio/renderers/bench";
import { computed, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";

import { Button } from "../components/ui/button/index.ts";
import { Checkbox } from "../components/ui/checkbox/index.ts";

// Saved runs, newest first, each with the images saved beside it.
const savedFiles = import.meta.glob<BenchRun>("../../../../docs/renderers/results/*.json", { eager: true, import: "default" });
const savedImages = import.meta.glob<string>("../../../../docs/renderers/results/*/*.webp", { eager: true, query: "?url", import: "default" });
const saved = Object.entries(savedFiles)
  .map(([path, run]) => ({ name: path.split("/").pop()!.replace(".json", ""), run }))
  .sort((a, b) => b.name.localeCompare(a.name));

const SIZE = { width: 800, height: 450 };
const BUDGETS = [5, 15, 30, 60];
const scenes = ref<string[]>(["room", "materials"]);
const available = TRACERS.filter(canRun);
const tracers = ref<TracerId[]>(available.map((t) => t.id));
const seconds = ref(15);
const denoise = ref(false);

const running = ref(false);
const status = ref("");
const live = useTemplateRef<HTMLDivElement>("live");
/** The run shown: this page's, or a saved one's name. */
const source = ref<string>(saved[0]?.name ?? "here");
const here = shallowRef<BenchRun | null>(null);
const images = shallowRef(new Map<string, string>());
let stop = false;

const run = computed(() => (source.value === "here" ? here.value : (saved.find((s) => s.name === source.value)?.run ?? null)));
// In the order of the choices, however the run came to add them.
const order = (m: Measurement) => BENCH_SCENES.findIndex((s) => s.id === m.scene) * 10 + TRACERS.findIndex((t) => t.id === m.tracer);
const rows = computed(() => [...(run.value?.measurements ?? [])].sort((a, b) => order(a) - order(b)));
const shownScenes = computed(() => [...new Set(rows.value.map((m) => m.scene))]);
const scene = ref("");
watch(shownScenes, (list) => {
  if (!list.includes(scene.value)) scene.value = list[0] ?? "";
}, { immediate: true });

const key = (sceneId: string, tracer: string) => `${sceneId}/${tracer}`;
function imageOf(sceneId: string, tracer: string): string | undefined {
  if (source.value === "here") return images.value.get(key(sceneId, tracer));
  const name = `/results/${source.value}/${sceneId}-${tracer}.webp`;
  return Object.entries(savedImages).find(([path]) => path.endsWith(name))?.[1];
}

const withImages = computed(() => rows.value.filter((m) => m.scene === scene.value && imageOf(m.scene, m.tracer)).map((m) => m.tracer));
const left = ref<TracerId | "">("");
const right = ref<TracerId | "">("");
watch(withImages, (list) => {
  if (!list.includes(left.value as TracerId)) left.value = list[0] ?? "";
  if (!list.includes(right.value as TracerId)) right.value = list[1] ?? list[0] ?? "";
}, { immediate: true });

const leftImage = computed(() => (left.value ? imageOf(scene.value, left.value) : undefined));
const rightImage = computed(() => (right.value ? imageOf(scene.value, right.value) : undefined));
const wipe = ref(50);
const mode = ref<"wipe" | "difference">("wipe");
const area = useTemplateRef<HTMLDivElement>("area");
const differenceCanvas = useTemplateRef<HTMLCanvasElement>("differenceCanvas");

function dragWipe(event: PointerEvent) {
  if (mode.value !== "wipe" || (event.type === "pointermove" && !event.buttons)) return;
  const r = area.value!.getBoundingClientRect();
  wipe.value = Math.min(100, Math.max(0, ((event.clientX - r.left) / r.width) * 100));
}

const load = (url: string) =>
  new Promise<ImageData>((done, fail) => {
    const image = new Image();
    image.onload = () => {
      const c = document.createElement("canvas");
      c.width = image.width;
      c.height = image.height;
      const g = c.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(image, 0, 0);
      done(g.getImageData(0, 0, c.width, c.height));
    };
    image.onerror = fail;
    image.src = url;
  });

// The difference, eight times brighter, so what's left of it can be seen.
watch([mode, leftImage, rightImage], async () => {
  if (mode.value !== "difference" || !leftImage.value || !rightImage.value) return;
  const [a, b] = await Promise.all([load(leftImage.value), load(rightImage.value)]);
  const c = differenceCanvas.value;
  if (!c || a.width !== b.width || a.height !== b.height) return;
  c.width = a.width;
  c.height = a.height;
  const out = new ImageData(a.width, a.height);
  for (let k = 0; k < a.data.length; k += 4) {
    for (let n = 0; n < 3; n++) out.data[k + n] = Math.abs(a.data[k + n]! - b.data[k + n]!) * 8;
    out.data[k + 3] = 255;
  }
  c.getContext("2d")!.putImageData(out, 0, 0);
});

const labelOf = (id: string) => tracerKind(id)?.label ?? id;
const sceneLabel = (id: string) => BENCH_SCENES.find((s) => s.id === id)?.label ?? id;
const toggle = <T,>(list: T[], item: T, on: boolean) => (on ? [...list, item] : list.filter((x) => x !== item));

const ms = (v: number | null) => (v === null ? "–" : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`);
const num = (v: number | null) => (v === null ? "–" : v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en"));
const triangles = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : `${n}`);
const percent = (v: number | null | undefined) => (v === null || v === undefined || Number.isNaN(v) ? "–" : `${(v * 100).toFixed(1)}%`);
const noiseAt = (m: Measurement, index: number) => m.checkpoints[index]?.noise ?? null;
const between = computed(() => {
  if (!left.value || !right.value || left.value === right.value) return null;
  const d = run.value?.differences ?? {};
  return d[`${scene.value}/${left.value}/${right.value}`] ?? d[`${scene.value}/${right.value}/${left.value}`] ?? null;
});

/** One renderer on one scene, in a fresh canvas: a WebGPU and a 2D context can't share one. */
async function once(sceneId: string, tracer: TracerId, onImage: (data: ImageData) => void): Promise<Measurement> {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, SIZE);
  canvas.className = "block size-full";
  live.value?.replaceChildren(canvas);
  const { measurement, image } = await measure(sceneId, tracer, canvas, {
    ...SIZE,
    seconds: seconds.value,
    denoise: denoise.value,
    onProgress: (text) => (status.value = `${sceneLabel(sceneId)}, ${labelOf(tracer)}: ${text}`),
  });
  if (image) onImage(image);
  live.value?.replaceChildren();
  // The GPU's memory goes back only after the frame: let it, before the next one starts.
  await new Promise((done) => setTimeout(done, 400));
  return measurement;
}

async function runBench(sceneIds = scenes.value, tracerIds = tracers.value, budget = seconds.value, denoised = denoise.value): Promise<BenchRun> {
  seconds.value = budget;
  denoise.value = denoised;
  running.value = true;
  stop = false;
  source.value = "here";
  images.value = new Map();
  const result: BenchRun = {
    date: new Date().toISOString().slice(0, 10),
    machine: await machine(),
    versions: { ...VERSIONS },
    size: SIZE,
    seconds: budget,
    denoise: denoised,
    measurements: [],
    differences: {},
  };
  here.value = result;
  const data = new Map<string, ImageData>();
  for (const sceneId of sceneIds) {
    for (const tracer of tracerIds) {
      if (stop) break;
      const m = await once(sceneId, tracer, (image) => {
        data.set(key(sceneId, tracer), image);
        const c = document.createElement("canvas");
        Object.assign(c, { width: image.width, height: image.height });
        c.getContext("2d")!.putImageData(image, 0, 0);
        images.value = new Map(images.value).set(key(sceneId, tracer), c.toDataURL("image/webp", 0.9));
      });
      result.measurements.push(m);
      here.value = { ...result };
      scene.value ||= sceneId;
    }
    for (const a of tracerIds)
      for (const b of tracerIds) {
        const [x, y] = [data.get(key(sceneId, a)), data.get(key(sceneId, b))];
        if (a < b && x && y) result.differences[`${sceneId}/${a}/${b}`] = difference(x, y);
      }
  }
  running.value = false;
  status.value = stop ? "Stopped." : "";
  here.value = { ...result };
  return result;
}

function saveRun() {
  if (!here.value) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(here.value, null, 2)], { type: "application/json" }));
  Object.assign(document.createElement("a"), { href: url, download: `${here.value.date}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** How far apart each scene's images are, given them by `scene/tracer`: the terminal's run takes a fresh page per pair. */
async function differences(all: Record<string, string>): Promise<Record<string, number>> {
  const data = new Map(await Promise.all(Object.entries(all).map(async ([k, url]) => [k, await load(url)] as const)));
  const out: Record<string, number> = {};
  for (const [ka, a] of data)
    for (const [kb, b] of data) {
      const [sa, ta] = ka.split("/");
      const [sb, tb] = kb.split("/");
      if (sa === sb && ta! < tb!) out[`${sa}/${ta}/${tb}`] = difference(a, b);
    }
  return out;
}

// For a benchmark script that drives this page from outside and saves its results as files.
onMounted(() => {
  (window as unknown as { compareBench: unknown }).compareBench = {
    run: runBench,
    images: () => Object.fromEntries(images.value),
    differences,
  };
});
</script>

<template>
  <div class="grid h-full grid-cols-[17rem_minmax(0,1fr)] bg-sunken text-[12px] text-ink">
    <aside class="flex min-h-0 flex-col gap-5 overflow-y-auto border-r border-rule bg-panel p-4">
      <header>
        <h1 class="text-[15px] font-semibold tracking-tight">Compare renderers</h1>
        <p class="mt-1 text-muted">The same scenes through each renderer, on this computer, for the same time.</p>
      </header>

      <fieldset class="space-y-1.5">
        <legend class="mb-1.5 font-semibold">Scenes</legend>
        <label v-for="s in BENCH_SCENES" :key="s.id" class="flex items-start gap-2" :title="s.note">
          <Checkbox class="mt-px" :model-value="scenes.includes(s.id)" :disabled="running" @update:model-value="scenes = toggle(scenes, s.id, !!$event)" />
          <span>
            {{ s.label }}
            <span class="block text-muted">{{ s.note }}</span>
          </span>
        </label>
      </fieldset>

      <fieldset class="space-y-1.5">
        <legend class="mb-1.5 font-semibold">Renderers</legend>
        <label v-for="t in available" :key="t.id" class="flex items-start gap-2">
          <Checkbox class="mt-px" :model-value="tracers.includes(t.id)" :disabled="running" @update:model-value="tracers = toggle(tracers, t.id, !!$event)" />
          <span>
            {{ t.label }}
            <span class="block text-muted">{{ t.note }}</span>
          </span>
        </label>
      </fieldset>

      <fieldset>
        <legend class="mb-1.5 font-semibold">Time for each</legend>
        <div class="flex gap-1">
          <button
            v-for="b in BUDGETS"
            :key="b"
            type="button"
            class="h-6 flex-1 rounded-[3px] border border-rule hover:bg-hover"
            :class="seconds === b ? 'bg-raised text-sodium' : 'text-muted'"
            :aria-pressed="seconds === b"
            :disabled="running"
            @click="seconds = b"
          >
            {{ b }} s
          </button>
        </div>
        <p class="mt-1.5 text-muted">Counted from each one's first image; building it is timed apart.</p>
      </fieldset>

      <label class="flex items-start gap-2">
        <Checkbox class="mt-px" :model-value="denoise" :disabled="running" @update:model-value="denoise = !!$event" />
        <span>
          Denoise
          <span class="block text-muted">Open Image Denoise on all of them. Three-gpu-pathtracer stops at 64 samples to run it.</span>
        </span>
      </label>

      <div class="flex gap-2">
        <Button v-if="!running" class="flex-1" :disabled="!scenes.length || !tracers.length" @click="runBench()">Run</Button>
        <Button v-else class="flex-1" variant="secondary" @click="stop = true">Stop after this one</Button>
        <Button v-if="here && !running" variant="secondary" @click="saveRun">Save</Button>
      </div>

      <label v-if="saved.length" class="block">
        <span class="mb-1.5 block font-semibold">Showing</span>
        <select v-model="source" class="h-6 w-full rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover" :disabled="running">
          <option v-if="here" value="here">This run</option>
          <option v-for="s in saved" :key="s.name" :value="s.name">{{ s.name }}</option>
        </select>
      </label>
    </aside>

    <main class="min-h-0 min-w-0 overflow-y-auto p-4">
      <p v-if="run" class="mb-3 text-muted">
        {{ run.date }}. {{ run.machine.gpu }}, {{ run.machine.cores }} threads, {{ run.machine.browser }}.
        {{ run.size.width }} × {{ run.size.height }}, {{ run.seconds }} s each{{ run.denoise ? ", denoised" : "" }}.
        <template v-for="(version, name) in run.versions" :key="name"> {{ name }} {{ version }}. </template>
      </p>

      <div v-show="running" class="mb-4">
        <div ref="live" class="aspect-video w-full max-w-[800px] overflow-hidden rounded-[3px] bg-black" />
        <p class="mt-2 text-sodium" role="status">{{ status }}</p>
      </div>

      <section v-if="!running && !run" class="grid h-[60%] place-items-center text-center text-muted">
        <p>Choose scenes and renderers, then Run. It takes the time shown for each pair, plus each one's preparation.</p>
      </section>

      <section v-if="!running && withImages.length" class="mb-5">
        <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <label class="flex items-center gap-1.5">
            <span class="text-muted">Scene</span>
            <select v-model="scene" class="h-6 rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover">
              <option v-for="s in shownScenes" :key="s" :value="s">{{ sceneLabel(s) }}</option>
            </select>
          </label>
          <label class="flex items-center gap-1.5">
            <span class="text-muted">Left</span>
            <select v-model="left" class="h-6 rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover">
              <option v-for="t in withImages" :key="t" :value="t">{{ labelOf(t) }}</option>
            </select>
          </label>
          <label class="flex items-center gap-1.5">
            <span class="text-muted">Right</span>
            <select v-model="right" class="h-6 rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover">
              <option v-for="t in withImages" :key="t" :value="t">{{ labelOf(t) }}</option>
            </select>
          </label>
          <div class="flex gap-1">
            <button
              v-for="m in ['wipe', 'difference'] as const"
              :key="m"
              type="button"
              class="h-6 rounded-[3px] border border-rule px-2 capitalize hover:bg-hover"
              :class="mode === m ? 'bg-raised text-sodium' : 'text-muted'"
              :aria-pressed="mode === m"
              @click="mode = m"
            >
              {{ m === "difference" ? "Difference × 8" : "Wipe" }}
            </button>
          </div>
          <span v-if="between !== null" class="text-muted">They differ by {{ percent(between) }}.</span>
        </div>
        <div
          ref="area"
          class="relative aspect-video w-full max-w-[800px] touch-none select-none overflow-hidden rounded-[3px] bg-black"
          :class="mode === 'wipe' ? 'cursor-ew-resize' : ''"
          @pointerdown="dragWipe"
          @pointermove="dragWipe"
        >
          <template v-if="mode === 'wipe'">
            <img v-if="rightImage" :src="rightImage" alt="" class="absolute inset-0 size-full" draggable="false" />
            <img v-if="leftImage" :src="leftImage" alt="" class="absolute inset-0 size-full" :style="{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }" draggable="false" />
            <div class="absolute inset-y-0 w-px bg-sodium" :style="{ left: `${wipe}%` }" />
            <span class="absolute top-1.5 left-1.5 rounded-[3px] bg-sunken/70 px-1.5 py-0.5">{{ labelOf(left) }}</span>
            <span class="absolute top-1.5 right-1.5 rounded-[3px] bg-sunken/70 px-1.5 py-0.5">{{ labelOf(right) }}</span>
          </template>
          <canvas v-else ref="differenceCanvas" class="block size-full" />
        </div>
      </section>

      <section v-if="rows.length">
        <table class="w-full max-w-[1100px] border-collapse text-left tabular-nums">
          <thead class="text-muted">
            <tr class="border-b border-rule">
              <th class="py-1 pr-4 font-normal">Scene</th>
              <th class="py-1 pr-4 font-normal">Renderer</th>
              <th class="py-1 pr-4 text-right font-normal" title="From starting to the first full sample: conversion, BVH, shaders">First image</th>
              <th class="py-1 pr-4 text-right font-normal">Samples a second</th>
              <th class="py-1 pr-4 text-right font-normal" title="How far the image still was from the run's last image, a second after its first">Noise at 1 s</th>
              <th class="py-1 pr-4 text-right font-normal" title="Seconds until it was within 2% of the run's last image">Settled</th>
              <th class="py-1 pr-4 text-right font-normal" title="JavaScript memory only: a page can't see GPU memory">Page memory</th>
              <th class="py-1 font-normal">Notes</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in rows" :key="key(m.scene, m.tracer)" class="border-b border-rule/60 align-top hover:bg-panel" @click="scene = m.scene">
              <td class="py-1 pr-4 whitespace-nowrap">{{ sceneLabel(m.scene) }} <span class="text-muted">{{ triangles(m.triangles) }}</span></td>
              <td class="py-1 pr-4 whitespace-nowrap">{{ labelOf(m.tracer) }}</td>
              <td class="py-1 pr-4 text-right whitespace-nowrap">{{ ms(m.firstImageMs) }}</td>
              <td class="py-1 pr-4 text-right whitespace-nowrap">{{ num(m.samplesPerSecond) }}</td>
              <td class="py-1 pr-4 text-right whitespace-nowrap">{{ percent(noiseAt(m, 0)) }}</td>
              <td class="py-1 pr-4 text-right whitespace-nowrap">{{ m.settledSeconds === null ? "–" : `${m.settledSeconds.toFixed(0)} s` }}</td>
              <td class="py-1 pr-4 text-right whitespace-nowrap">{{ m.heapMB === null ? "–" : `${m.heapMB} MB` }}</td>
              <td class="py-1">
                <span v-if="m.problem" class="text-danger">{{ m.problem }}</span>
                <span v-else class="text-muted">{{ m.notes.join(" ") }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </main>
  </div>
</template>
