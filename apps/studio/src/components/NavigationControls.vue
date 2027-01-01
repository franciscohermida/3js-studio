<script setup lang="ts">
// Max's viewport navigation controls, bottom right: Zoom, Pan and Orbit are modes (left-drag does
// it until a right click or Esc), for trackpads and mice without a middle button; Zoom Extents and
// Maximize act at once. Orbit is Max's flyout: its corner opens the choice of what orbiting turns
// about, which Alt+middle-drag follows too.
import { chordFor } from "@3js-studio/behaviour";
import type { OrbitCenter } from "@3js-studio/viewport";
import { Box, Crosshair, Expand, Focus, Hand, Maximize2, Rotate3d, ScanLine, ZoomIn } from "@lucide/vue";
import { computed, onBeforeUnmount, ref } from "vue";

import { closeOnEscape } from "../lib/popups.ts";
import { actions, keymap, viewports, viewportVersion } from "../lib/studio.ts";

const mode = computed(() => {
  void viewportVersion.value;
  return viewports.value?.mode ?? null;
});
const maximized = computed(() => {
  void viewportVersion.value;
  return viewports.value?.maximized ?? false;
});

const BUTTONS = [
  { id: "zoom", action: "viewport.mode.zoom", label: "Zoom", icon: ZoomIn },
  { id: "extents", action: "viewport.zoomExtents", label: "Zoom Extents Selected", icon: Focus },
  { id: "extentsAll", action: "viewport.zoomExtentsAll", label: "Zoom Extents All", icon: Expand },
  { id: "pan", action: "viewport.mode.pan", label: "Pan View", icon: Hand },
  { id: "orbit", action: "viewport.mode.orbit", label: "Orbit", icon: Rotate3d },
  { id: "maximize", action: "viewport.maximize", label: "Maximize Viewport Toggle", icon: Maximize2 },
] as const;

const ORBITS: { id: OrbitCenter; label: string; icon: unknown; ready: boolean }[] = [
  { id: "view", label: "Orbit", icon: Rotate3d, ready: true },
  { id: "selected", label: "Orbit Selected", icon: Box, ready: true },
  { id: "subobject", label: "Orbit Sub-Object", icon: ScanLine, ready: false },
  { id: "pointOfInterest", label: "Orbit Point of Interest", icon: Crosshair, ready: true },
];
const orbitCenter = computed(() => {
  void viewportVersion.value;
  return viewports.value?.orbitCenter ?? "selected";
});
const orbit = computed(() => ORBITS.find((o) => o.id === orbitCenter.value)!);
const flyout = ref(false);
const flyoutRoot = ref<HTMLElement | null>(null);

function chooseOrbit(id: OrbitCenter) {
  const v = viewports.value;
  flyout.value = false;
  if (!v) return;
  v.orbitCenter = id;
  v.setMode("orbit");
}

const close = (event: PointerEvent) => {
  if (flyout.value && !flyoutRoot.value?.contains(event.target as Node)) flyout.value = false;
};
window.addEventListener("pointerdown", close);
onBeforeUnmount(() => window.removeEventListener("pointerdown", close));
closeOnEscape(() => flyout.value, () => (flyout.value = false));

const pressed = (id: string) => id === mode.value || (id === "maximize" && maximized.value);
const title = (b: (typeof BUTTONS)[number]) => {
  const chord = chordFor(keymap, b.action);
  return chord ? `${b.label} (${chord})` : b.label;
};
</script>

<template>
  <div class="flex items-center gap-0.5" role="toolbar" aria-label="Viewport navigation">
    <template v-for="b in BUTTONS" :key="b.id">
      <div v-if="b.id === 'orbit'" :ref="(el) => (flyoutRoot = el as HTMLElement | null)" class="relative">
        <button
          type="button"
          class="relative grid size-6 place-items-center rounded-[3px]"
          :class="pressed(b.id) ? 'bg-sodium/90 text-sunken' : 'text-muted hover:bg-hover hover:text-ink'"
          :aria-pressed="pressed(b.id)"
          :title="`${orbit.label} (${chordFor(keymap, b.action)}); the corner opens the other orbits`"
          @click="actions.run(b.action)"
        >
          <component :is="orbit.icon" class="size-3.5" aria-hidden="true" />
          <span class="sr-only">{{ orbit.label }}</span>
        </button>
        <!-- Max's flyout corner: here it opens the choice. -->
        <button type="button" class="absolute right-0 bottom-0 grid size-2.5 place-items-end" aria-haspopup="menu" :aria-expanded="flyout" aria-label="Orbit options" @click="flyout = !flyout">
          <svg viewBox="0 0 4 4" class="size-1.5 text-muted" aria-hidden="true"><path d="M4 0V4H0Z" fill="currentColor" /></svg>
        </button>
        <div v-if="flyout" class="absolute right-0 bottom-8 z-20 w-max rounded-[4px] border border-rule bg-panel py-1 shadow-[0_8px_24px_rgb(0_0_0/0.45)]" role="menu" aria-label="Orbit">
          <button
            v-for="o in ORBITS"
            :key="o.id"
            type="button"
            role="menuitemradio"
            :aria-checked="orbitCenter === o.id"
            :disabled="!o.ready"
            class="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-hover disabled:text-faint disabled:hover:bg-transparent"
            :class="orbitCenter === o.id ? 'text-sodium' : ''"
            @click="chooseOrbit(o.id)"
          >
            <component :is="o.icon" class="size-3.5" aria-hidden="true" />
            {{ o.label }}{{ o.ready ? "" : " (later)" }}
          </button>
        </div>
      </div>
      <button
        v-else
        type="button"
        class="grid size-6 place-items-center rounded-[3px]"
        :class="pressed(b.id) ? 'bg-sodium/90 text-sunken' : 'text-muted hover:bg-hover hover:text-ink'"
        :aria-pressed="pressed(b.id)"
        :title="title(b)"
        @click="actions.run(b.action)"
      >
        <component :is="b.icon" class="size-3.5" aria-hidden="true" />
        <span class="sr-only">{{ b.label }}</span>
      </button>
    </template>
  </div>
</template>
