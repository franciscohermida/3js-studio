<script setup lang="ts">
// The objects inside a placed scene that it offers, under its controls in the Modify panel: each picked from here as from the
// views and the Scene Explorer. Under them what was changed here otherwise than its file has it: put back one by one or all,
// or written into the file as its next version.
import { INSIDE } from "@3js-studio/scene";
import { computed, ref } from "vue";

import { applying, planApply } from "../lib/applyToSource.ts";
import { placedVersion } from "../lib/generatorTypes.ts";
import { closeInside, differenceKey, differencesOf, isInside, objectsInside, opened, openInside, pickInside, plainly, revertInside, splitInside, unopenable } from "../lib/inside.ts";
import { lostControls, revertControl, revertPlacement } from "../lib/placedPanel.ts";
import { docVersion } from "../lib/studio.ts";
import PutBack from "./PutBack.vue";

const props = defineProps<{ node: string }>();
const now = <T,>(read: () => T) => computed(() => (void docVersion.value, void placedVersion.value, read()));
const list = now(() => objectsInside(props.node));
/** What was changed is listed where it is kept: on the open scene's own placed scene, for however deep. */
const own = computed(() => !isInside(props.node));
const differ = now(() => (own.value ? differencesOf(props.node) : []));
const lost = now(() => (own.value ? lostControls(props.node) : []));
const changed = now(() => new Set(differencesOf(splitInside(props.node)[0]).map((d) => d.key)));
const isOpen = computed(() => opened.value.has(props.node));
const shut = now(() => unopenable(props.node));
const base = computed(() => props.node.split(INSIDE).length);
const depth = (id: string) => id.split(INSIDE).length - base.value - 1;
const said = ref("");
async function apply() {
  said.value = "";
  try {
    applying.value = await planApply(props.node);
  } catch (error) {
    said.value = plainly(error instanceof Error ? error.message : String(error));
  }
}
const BUTTON = "h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";
</script>

<template>
  <section class="grid grid-cols-[minmax(0,1fr)] gap-1.5" aria-label="Objects Inside">
    <template v-if="list.length">
      <div class="flex h-6 items-center justify-between">
        <h3 class="font-semibold">Objects Inside</h3>
        <button
          type="button"
          class="h-6 rounded-[3px] border px-2 disabled:opacity-40"
          :class="isOpen ? 'border-sodium/70 bg-sodium/20 text-ink' : 'border-rule bg-raised hover:bg-hover'"
          :aria-pressed="isOpen"
          :disabled="!isOpen && !!shut"
          :title="isOpen ? 'On: a click in the views picks what is inside. Press, or Escape, and it is picked as one again' : 'A click in the views then picks what is inside, one by one (Group > Open)'"
          @click="isOpen ? closeInside(node) : openInside(node)"
        >
          Pick in Views
        </button>
      </div>
      <p v-if="shut" class="text-muted">{{ shut }}</p>
      <ul class="max-h-60 overflow-y-auto rounded-[3px] border border-rule bg-sunken">
        <li v-for="o in list" :key="o.id">
          <button type="button" class="flex h-6 w-full items-center gap-1.5 pr-2 text-left hover:bg-raised disabled:opacity-40" :style="{ paddingLeft: `${0.5 + depth(o.id) * 0.75}rem` }" :title="o.exposed.doc" :disabled="!!shut" @click="pickInside(o.id)">
            <span class="min-w-0 truncate">{{ o.exposed.name }}</span>
            <!-- Its kind says nothing more where it is its name again. -->
            <span class="min-w-0 flex-1 truncate text-faint">{{ o.exposed.kind?.toLowerCase() === o.exposed.name.toLowerCase() ? "" : o.exposed.kind }}</span>
            <span v-if="changed.has(differenceKey(o))" class="shrink-0 text-sodium">changed</span>
          </button>
        </li>
      </ul>
    </template>
    <template v-if="differ.length || lost.length">
      <h3 class="mt-1 text-faint">Changed Here</h3>
      <div v-for="d in differ" :key="d.key" class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-1">
        <span class="min-w-0 py-1" :class="d.gone ? 'text-muted' : ''">{{ d.path }}: <span class="text-muted">{{ d.what.join(", ") }}</span></span>
        <PutBack shown :title="`${d.path} back as its scene has it`" @press="revertInside(node, d.key)" />
        <p v-if="d.idle" class="col-span-2 text-muted">Does nothing now: {{ plainly(d.idle) }}.</p>
      </div>
      <div v-for="l in lost" :key="`control ${l.key}`" class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-1">
        <span class="min-w-0 py-1 text-muted">{{ l.key }}: {{ l.value }}</span>
        <PutBack shown :title="`Forget what ${l.key} was set to here`" @press="revertControl(node, l.key)" />
        <p class="col-span-2 text-muted">Does nothing now: its scene has no such control any more. It is kept, for if it comes back.</p>
      </div>
      <div class="flex gap-1">
        <button type="button" :class="BUTTON" class="flex-1" title="All of these back as its scene has them" @click="revertPlacement(node)">Revert All</button>
        <button v-if="differ.length" type="button" :class="BUTTON" class="flex-1" title="Write these into its scene, as a new version of it. Asks first." @click="apply">Apply to Source...</button>
      </div>
      <p v-if="said" class="text-danger" role="alert">{{ said }}</p>
    </template>
  </section>
</template>
