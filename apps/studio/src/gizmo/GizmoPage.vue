<script setup lang="ts">
// The transform gizmos side by side in a plain TresJS scene: 3ds Max's (lib/core/MaxGizmo.vue, what another app
// mounts) and three's TransformControls, one at a time on the same boxes, to judge which handles are easier to take.
// W, E and R pick Move, Rotate and Scale; - and = size the gizmo; Q swaps the two. A development page: not built.
import { TresCanvas } from "@tresjs/core";
import { useLocalStorage } from "@vueuse/core";
import { MathUtils, type Object3D } from "three";
import { onBeforeUnmount, onMounted, ref } from "vue";

import { Kbd } from "../components/ui/kbd/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group/index.ts";
import GizmoScene from "./GizmoScene.vue";

type Mode = "translate" | "rotate" | "scale";
const kind = useLocalStorage<"max" | "three">("3js-studio:gizmo-page-kind", "max");
const mode = ref<Mode>("translate");
const size = ref(1);
const readout = ref({ name: "", pos: "", rot: "", scale: "" });

const show = (o: Object3D) => {
  const f = (v: number) => v.toFixed(2);
  readout.value = {
    name: o.name || "Box",
    pos: [o.position.x, o.position.y, o.position.z].map(f).join("  "),
    rot: [o.rotation.x, o.rotation.y, o.rotation.z].map((r) => `${MathUtils.radToDeg(r).toFixed(1)}°`).join("  "),
    scale: [o.scale.x, o.scale.y, o.scale.z].map(f).join("  "),
  };
};

const keys = (e: KeyboardEvent) => {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest("input, textarea")) return;
  const k = e.key.toLowerCase();
  if (k === "w") mode.value = "translate";
  else if (k === "e") mode.value = "rotate";
  else if (k === "r") mode.value = "scale";
  else if (k === "q") kind.value = kind.value === "max" ? "three" : "max";
  else if (k === "-") size.value = Math.max(0.2, +(size.value - 0.1).toFixed(2));
  else if (k === "=" || k === "+") size.value = Math.min(4, +(size.value + 0.1).toFixed(2));
};
onMounted(() => window.addEventListener("keydown", keys));
onBeforeUnmount(() => window.removeEventListener("keydown", keys));
</script>

<template>
  <div class="flex h-full flex-col bg-background text-foreground">
    <header class="flex flex-wrap items-center gap-x-6 gap-y-2 border-b px-4 py-2 text-sm">
      <h1 class="font-medium">Transform gizmos</h1>
      <!-- One of each is always pressed: pressing the pressed item again (reka writes undefined) changes nothing. -->
      <ToggleGroup :model-value="kind" type="single" size="sm" variant="outline" aria-label="Gizmo" @update:model-value="(v) => v && (kind = v)">
        <ToggleGroupItem value="max">3ds Max</ToggleGroupItem>
        <ToggleGroupItem value="three">three.js</ToggleGroupItem>
      </ToggleGroup>
      <ToggleGroup :model-value="mode" type="single" size="sm" variant="outline" aria-label="Transform" @update:model-value="(v) => v && (mode = v)">
        <ToggleGroupItem value="translate">Move <Kbd class="bg-raised text-foreground">W</Kbd></ToggleGroupItem>
        <ToggleGroupItem value="rotate">Rotate <Kbd class="bg-raised text-foreground">E</Kbd></ToggleGroupItem>
        <ToggleGroupItem value="scale">Scale <Kbd class="bg-raised text-foreground">R</Kbd></ToggleGroupItem>
      </ToggleGroup>
      <span class="text-muted-foreground">Size {{ size.toFixed(1) }} <Kbd class="bg-raised text-foreground">-</Kbd> <Kbd class="bg-raised text-foreground">=</Kbd></span>
      <span class="text-muted-foreground">Swap gizmos <Kbd class="bg-raised text-foreground">Q</Kbd></span>
    </header>
    <main class="relative min-h-0 flex-1">
      <div class="absolute inset-0">
        <TresCanvas clear-color="#2b3038" render-mode="on-demand">
          <GizmoScene :kind="kind" :mode="mode" :size="size" @change="show" />
        </TresCanvas>
      </div>
      <dl v-if="readout.name" class="pointer-events-none absolute bottom-3 left-3 grid grid-cols-[auto_auto] gap-x-3 rounded bg-black/55 px-3 py-2 font-mono text-xs tabular-nums">
        <dt class="text-muted-foreground">Position</dt>
        <dd>{{ readout.pos }}</dd>
        <dt class="text-muted-foreground">Rotation</dt>
        <dd>{{ readout.rot }}</dd>
        <dt class="text-muted-foreground">Scale</dt>
        <dd>{{ readout.scale }}</dd>
      </dl>
      <p class="pointer-events-none absolute right-3 bottom-3 text-xs text-muted-foreground">Click a box to pick it. Drag empty space to orbit.</p>
    </main>
  </div>
</template>
