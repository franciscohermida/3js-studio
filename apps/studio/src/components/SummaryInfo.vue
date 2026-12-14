<script setup lang="ts">
// File > Summary Info (lib/summaryInfo.ts): what the scene weighs as saved, what each part of the file holds, and each
// object's share, by what it keeps in the scene or by what it draws. A click on an object selects it.
import { computed, ref, shallowRef, watch } from "vue";

import { selection } from "../lib/studio.ts";
import { type SceneSummary, sceneSummary, summaryOpen } from "../lib/summaryInfo.ts";
import ToolWindow from "./ToolWindow.vue";

const summary = shallowRef<SceneSummary | null>(null);
const busy = ref(false);
const problem = ref("");
const by = ref<"stored" | "triangles">("stored");

async function refresh() {
  busy.value = true;
  problem.value = "";
  try {
    summary.value = await sceneSummary();
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
watch(summaryOpen, (open) => open && void refresh(), { immediate: true });

const size = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} kB` : `${n} B`);
const count = (n: number) => n.toLocaleString();

const parts = computed(() => {
  const p = summary.value?.file.parts;
  if (!p) return [];
  const rows = [
    { label: "Scene document", note: "settings, stacks and stored meshes", bytes: p.document },
    { label: "Meshes from files", note: "objects imported from .max or .3js files", bytes: p.importedMeshes },
    { label: "glTF sources", note: "imported .glb files, kept whole", bytes: p.gltfSources },
    { label: "Images", note: "bitmaps, lightmaps, backgrounds", bytes: p.images },
    { label: "Other", note: "views and the file's index", bytes: p.other },
  ].filter((r) => r.bytes > 0);
  const total = rows.reduce((n, r) => n + r.bytes, 0) || 1;
  return rows.map((r) => ({ ...r, share: r.bytes / total }));
});

const COUNT_LABELS: Record<string, string> = {
  primitive: "Primitives",
  poly: "Editable Polys",
  import: "From files",
  reference: "References",
  shape: "Shapes",
  spline: "Editable Splines",
  light: "Lights",
  camera: "Cameras",
  helper: "Helpers",
  generator: "Host generators",
  output: "Generator outputs",
  scene: "Placed scenes",
  graph: "Graphs",
  group: "Groups",
  materials: "Materials",
  maps: "Maps",
  modifiers: "Modifiers",
};
const counts = computed(() =>
  Object.entries(summary.value?.counts ?? {})
    .filter(([key, n]) => key !== "objects" && n > 0)
    .map(([key, n]) => ({ label: COUNT_LABELS[key] ?? key, n })),
);

const objects = computed(() => {
  const list = [...(summary.value?.objects ?? [])];
  if (by.value === "triangles") list.sort((a, b) => b.triangles - a.triangles);
  return list.slice(0, 40);
});
const heaviest = computed(() => Math.max(1, ...objects.value.map((o) => (by.value === "stored" ? o.stored : o.triangles))));
</script>

<template>
  <ToolWindow v-if="summaryOpen" name="summary-info" title="Summary Info" :width="460" @close="summaryOpen = false">
    <div class="space-y-4 p-3">
      <section class="flex items-baseline justify-between gap-3">
        <div>
          <p class="text-[22px] leading-none font-semibold text-ink tabular-nums">{{ summary ? size(summary.file.bytes) : "…" }}</p>
          <p class="mt-1 text-faint">The scene as a save writes it now, compressed.</p>
        </div>
        <button type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover disabled:opacity-50" :disabled="busy" @click="refresh">
          {{ busy ? "Weighing…" : "Refresh" }}
        </button>
      </section>
      <p v-if="problem" class="text-danger">{{ problem }}</p>

      <section v-if="parts.length" class="space-y-1.5">
        <h3 class="text-muted">What the file holds</h3>
        <div v-for="p in parts" :key="p.label" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5">
          <span :title="p.note">{{ p.label }}</span>
          <span class="text-muted tabular-nums">{{ size(p.bytes) }}</span>
          <div class="col-span-2 h-1 overflow-hidden rounded-full bg-sunken">
            <div class="h-full rounded-full bg-sodium/80" :style="{ width: `${Math.max(1, p.share * 100)}%` }" />
          </div>
        </div>
      </section>

      <section v-if="summary" class="space-y-1.5">
        <h3 class="text-muted">The scene</h3>
        <p class="tabular-nums">
          {{ count(summary.counts.objects ?? 0) }} objects drawing {{ count(summary.drawn.triangles) }} triangles,
          {{ count(summary.drawn.vertices) }} vertices
        </p>
        <p v-if="summary.counts.scene" class="text-faint">
          {{ summary.counts.scene }} placed {{ summary.counts.scene === 1 ? "scene draws" : "scenes draw" }} from {{ summary.counts.scene === 1 ? "its own file" : "their own files" }}: drawn here, not in this file's size.
        </p>
        <div class="grid grid-cols-2 gap-x-4 gap-y-0.5">
          <div v-for="c in counts" :key="c.label" class="flex justify-between gap-2">
            <span class="text-muted">{{ c.label }}</span>
            <span class="tabular-nums">{{ count(c.n) }}</span>
          </div>
        </div>
      </section>

      <section v-if="objects.length" class="space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-muted">Heaviest objects</h3>
          <div class="flex overflow-hidden rounded-[3px] border border-rule" role="group" aria-label="Weigh by">
            <button
              v-for="option in [
                { id: 'stored', label: 'In the file', title: 'What each keeps in the scene document: its settings and modifiers, or a whole stored mesh' },
                { id: 'triangles', label: 'Drawn', title: 'Triangles each draws now' },
              ] as const"
              :key="option.id"
              type="button"
              class="px-2 py-0.5"
              :class="by === option.id ? 'bg-sodium/90 text-sunken' : 'text-muted hover:bg-hover hover:text-ink'"
              :aria-pressed="by === option.id"
              :title="option.title"
              @click="by = option.id"
            >
              {{ option.label }}
            </button>
          </div>
        </div>
        <div class="max-h-72 overflow-y-auto">
          <button
            v-for="o in objects"
            :key="o.id"
            type="button"
            class="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded-[3px] px-1 py-0.5 text-left hover:bg-hover"
            :title="`${o.kind}${o.modifiers ? `, ${o.modifiers} modifier${o.modifiers === 1 ? '' : 's'}` : ''}. Click to select.`"
            @click="selection.set([o.id])"
          >
            <span class="truncate">{{ o.name }} <span class="text-faint">{{ o.kind }}</span></span>
            <span class="text-muted tabular-nums">{{ by === "stored" ? size(o.stored) : `${count(o.triangles)} tris` }}</span>
            <div class="col-span-2 h-0.5 overflow-hidden rounded-full bg-sunken">
              <div class="h-full bg-ink/40" :style="{ width: `${((by === 'stored' ? o.stored : o.triangles) / heaviest) * 100}%` }" />
            </div>
          </button>
        </div>
      </section>

      <section v-if="summary?.images.length" class="space-y-1">
        <h3 class="text-muted">Images</h3>
        <div v-for="i in summary.images" :key="i.name" class="flex justify-between gap-3">
          <span class="truncate">{{ i.name }}</span>
          <span class="text-muted tabular-nums">{{ size(i.bytes) }}</span>
        </div>
      </section>
    </div>
  </ToolWindow>
</template>
