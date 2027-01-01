<script setup lang="ts">
// A placed scene by its name and version ("lamp-box, version 2"), where its file is on hover. The version is never cut off.
import { computed } from "vue";

import { placedHost } from "../lib/generators.ts";
import { placedVersion } from "../lib/generatorTypes.ts";
import { placedPath } from "../lib/project/disk.ts";
import { sceneName } from "../lib/placedPanel.ts";
import { docVersion } from "../lib/studio.ts";

const props = defineProps<{ file: string }>();
const said = computed(() => sceneName(props.file));
const host = computed(() => (void docVersion.value, void placedVersion.value, placedHost()));
/** Where it is on this computer, in a scene open from the disk. */
const path = computed(() => (void placedVersion.value, placedPath(props.file)));
</script>

<template>
  <span class="flex min-w-0" :title="path ?? (host ? `${file}, in the project folder ${host}` : file)">
    <span class="min-w-0 truncate">{{ said.name }}</span><span v-if="said.version !== undefined" class="shrink-0">, version {{ said.version }}</span>
  </span>
</template>
