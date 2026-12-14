<script setup lang="ts">
// Our own marks for Max's three transform centres: a pivot on each object; one centre for the box
// round them; the axes' origin.
import type { CenterMode } from "../lib/transform.ts";

defineProps<{ mode: CenterMode }>();
</script>

<template>
  <svg viewBox="0 0 16 16" class="size-4 shrink-0" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
    <template v-if="mode === 'pivot'">
      <rect x="1.5" y="6.5" width="5" height="5" /><rect x="9.5" y="2.5" width="5" height="5" />
      <circle cx="4" cy="9" r="0.9" fill="currentColor" /><circle cx="12" cy="5" r="0.9" fill="currentColor" />
    </template>
    <template v-else-if="mode === 'selection'">
      <rect x="1.5" y="6.5" width="5" height="5" /><rect x="9.5" y="2.5" width="5" height="5" />
      <rect x="1" y="2" width="14" height="10" stroke-dasharray="1.5 1.5" stroke-width="0.8" />
      <circle cx="8" cy="7" r="1.1" fill="currentColor" />
    </template>
    <template v-else>
      <path d="M2.5 13.5h11M2.5 13.5v-11" /><circle cx="2.5" cy="13.5" r="1.4" fill="currentColor" />
      <rect x="7.5" y="3.5" width="5" height="5" />
    </template>
  </svg>
</template>
