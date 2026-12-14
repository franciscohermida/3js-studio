<script setup lang="ts">
// A sub-object level's icon, drawn as Max's are: a box with its corners for Vertex, an edge, an open
// rim, a face, the whole.
defineProps<{ level: string }>();
</script>

<template>
  <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2">
    <path d="M4 7l6-3 6 3v7l-6 3-6-3z M4 7l6 3 6-3 M10 10v7" stroke-opacity="0.45" />
    <g v-if="level === 'vertex'" fill="currentColor" stroke="none"><circle cx="4" cy="7" r="1.6" /><circle cx="10" cy="4" r="1.6" /><circle cx="16" cy="7" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="4" cy="14" r="1.6" /><circle cx="16" cy="14" r="1.6" /><circle cx="10" cy="17" r="1.6" /></g>
    <path v-else-if="level === 'edge'" d="M10 10v7" stroke-width="2.4" />
    <path v-else-if="level === 'border'" d="M4 7l6-3 6 3 -6 3z" stroke-width="2.2" />
    <path v-else-if="level === 'polygon'" d="M4 7l6 3v7l-6-3z" fill="currentColor" stroke="none" />
    <path v-else d="M4 7l6-3 6 3v7l-6 3-6-3z" fill="currentColor" fill-opacity="0.85" stroke="none" />
  </svg>
</template>
