<script setup lang="ts">
// Open Scene: a placed scene's own file in a tab of its own, so the scene that places it stays as it is. Saved there, this one
// is told and draws it again (generators.ts). A link, so it opens as any does; none where the file isn't here.
import { ExternalLink } from "@lucide/vue";
import { computed } from "vue";

import { placedVersion } from "../lib/generatorTypes.ts";
import { sceneAddress } from "../lib/placedPanel.ts";
import { place } from "../lib/program/installed.ts";
import { docVersion } from "../lib/studio.ts";

const props = defineProps<{ file: string }>();
const address = computed(() => (void docVersion.value, void placedVersion.value, sceneAddress(props.file)));
</script>

<template>
  <a v-if="address" :href="address" target="_blank" rel="noopener" class="flex h-6 shrink-0 items-center gap-1 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" :title="`Open its scene in a new ${place}. What is saved there shows here.`">
    Open Scene<ExternalLink class="size-3 text-muted" aria-hidden="true" />
  </a>
</template>
