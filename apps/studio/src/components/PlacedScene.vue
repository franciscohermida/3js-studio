<script setup lang="ts">
// What a placed scene offers to whoever places it, in the Modify panel: its controls (states, events, then settings) and the
// objects inside it, each only where there are any; and first what stands in the way: its file still being read or not
// there, a newer version of it. The same for one of the open scene and one picked inside another.
import { Play } from "@lucide/vue";
import type { PrimitiveParameter, Value } from "@3js-studio/scene";
import { useEventListener } from "@vueuse/core";
import { computed, ref, watch } from "vue";

import { controlsOf } from "../lib/controls.ts";
import { cookProblems, cookStats, placedHost, whyNotHere } from "../lib/generators.ts";
import { placedVersion } from "../lib/generatorTypes.ts";
import { differencesOf, isInside, objectsInside, plainly, sayInside } from "../lib/inside.ts";
import { lookForVersions, lostControls, newerVersion, placedControls, revertControl, sceneFileOf, setPlacedControl, updatePlaced } from "../lib/placedPanel.ts";
import { openPlay } from "../lib/playControls.ts";
import { unplayablePlacement } from "../lib/playPlaced.ts";
import { docVersion, viewports, viewportVersion } from "../lib/studio.ts";
import ParameterField from "./ParameterField.vue";
import PlacedObjects from "./PlacedObjects.vue";
import PlacedStates from "./PlacedStates.vue";
import PutBack from "./PutBack.vue";

const props = defineProps<{ id: string }>();
const now = <T,>(read: () => T) => computed(() => (void docVersion.value, void placedVersion.value, read()));
/** Its own of the open scene: only one of those is played here, or placed in another version. */
const own = computed(() => !isInside(props.id));
const file = now(() => sceneFileOf(props.id));
const why = now(() => (file.value ? whyNotHere(file.value) : ""));
/** What it ran into though its file is here: a scene inside it that isn't. */
const problem = computed(() => (own.value && !why.value ? cookProblems.value.get(props.id) : undefined));
const controls = now(() => placedControls(props.id));
const published = now(() => controlsOf(props.id)?.of);
const hasControls = computed(() => controls.value.length > 0 || !!published.value?.inputs.length);
const hasObjects = now(() => objectsInside(props.id).length > 0 || (own.value && (differencesOf(props.id).length > 0 || lostControls(props.id).length > 0)));
const unplayable = now(() => (own.value ? unplayablePlacement(props.id) : null));
const scale = computed(() => (void viewportVersion.value, viewports.value?.gridSpacing ?? 1));

const newer = computed(() => (own.value && file.value ? newerVersion(file.value) : null));
// A version may be saved while this is open, by another tab or another program.
const folder = now(() => placedHost());
watch([file, folder], () => own.value && void lookForVersions(), { immediate: true });
useEventListener(window, "focus", () => own.value && void lookForVersions());

const said = ref("");
const busy = ref(false);
watch(() => props.id, () => (said.value = ""));
function attempt(run: () => void) {
  said.value = "";
  try {
    run();
  } catch (error) {
    said.value = plainly(error instanceof Error ? error.message : String(error));
  }
}
async function update() {
  if (busy.value || !newer.value) return;
  const id = props.id;
  busy.value = true;
  said.value = "";
  try {
    sayInside(await updatePlaced(id, newer.value.file));
  } catch (error) {
    if (props.id === id) said.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
/** A value as its field shows it, for the title of what puts it back. */
const shown = (spec: PrimitiveParameter, v: Value) => (typeof v === "boolean" ? (v ? "on" : "off") : typeof v === "number" ? `${Number(v.toFixed(3))}${spec.unit === "degrees" ? "°" : ""}` : String(v));
const BUTTON = "h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";
</script>

<template>
  <div class="grid grid-cols-[minmax(0,1fr)] gap-3">
    <p v-if="why === 'reading'" class="text-muted" role="status">Reading its scene…</p>
    <p v-else-if="why"><span class="text-danger">{{ why }}</span> <span class="text-muted">It is kept as it was set here, and shows once the file is there.</span></p>
    <p v-if="problem" class="break-words text-danger">{{ problem }}</p>
    <div v-if="newer" class="flex items-center justify-between gap-2">
      <span>Version {{ newer.version }} is available</span>
      <button type="button" :class="BUTTON" :disabled="busy" :title="`Place version ${newer.version} here instead. What was moved or set here is kept.`" @click="update">{{ busy ? "Reading…" : "Update" }}</button>
    </div>
    <p v-if="!why && !hasControls && !hasObjects" class="text-muted">Its scene offers nothing to change from here: open it to make changes.</p>

    <section v-if="hasControls" class="grid grid-cols-[minmax(0,1fr)] gap-1.5" aria-label="Controls">
      <div class="flex h-6 items-center justify-between">
        <h3 class="font-semibold">Controls</h3>
        <button v-if="own && published?.inputs.length" type="button" :class="BUTTON" class="flex items-center gap-1" :disabled="!!unplayable" :title="unplayable ?? 'Play Controls: move it as a game would, without changing this scene'" @click="openPlay(id).catch(() => {})"><Play class="size-3 text-muted" aria-hidden="true" />Play</button>
      </div>
      <PlacedStates :node="id" @run="attempt" />
      <div v-for="c in controls" :key="c.spec.name" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1">
        <ParameterField :spec="c.spec" :value="c.value" :scale="scale" :disabled="!!c.held" :title="c.held ?? c.spec.hint" @change="attempt(() => setPlacedControl(id, c.spec, $event as Value))" />
        <PutBack :shown="c.changed" :title="`${c.spec.label} was changed here: back to ${shown(c.spec, c.was)}, as its scene has it`" @press="attempt(() => revertControl(id, c.spec.name, c.spec.label))" />
      </div>
    </section>

    <PlacedObjects v-if="hasObjects" :node="id" />
    <p v-if="said" class="text-danger" role="alert">{{ said }}</p>
    <pre v-if="cookStats.get(id)" class="whitespace-pre-wrap font-[inherit] text-faint">{{ cookStats.get(id) }}</pre>
  </div>
</template>
