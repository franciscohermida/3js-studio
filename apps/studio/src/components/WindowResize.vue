<script setup lang="ts">
// The resize grips of a floating window (lib/floatingWindow.ts): its right edge, bottom edge and corner.
defineProps<{ start: (event: PointerEvent, edges: "x" | "y" | "xy") => void }>();
</script>

<template>
  <div
    class="absolute top-8 right-0 bottom-3 z-10 w-1.5 cursor-ew-resize"
    aria-hidden="true"
    @pointerdown.stop="start($event, 'x')"
  />
  <div
    class="absolute right-3 bottom-0 left-0 z-10 h-1.5 cursor-ns-resize"
    aria-hidden="true"
    @pointerdown.stop="start($event, 'y')"
  />
  <div
    class="absolute right-0 bottom-0 z-10 size-3 cursor-nwse-resize"
    title="Resize"
    @pointerdown.stop="start($event, 'xy')"
  >
    <svg viewBox="0 0 12 12" class="size-3 text-faint" aria-hidden="true">
      <path d="M11 5 5 11M11 8 8 11" stroke="currentColor" stroke-width="1.2" />
    </svg>
  </div>
</template>
