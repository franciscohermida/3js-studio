<script setup lang="ts">
// Light baked for this scene in the local program, that isn't on its objects: baked while the scene was closed, or the scene is otherwise
// since. What is otherwise is named, and the person puts it on or leaves it (lib/program/bakes.ts). In the Bake window, and as a line under
// the top bar (`notice`) until they have seen it.
import { computed } from "vue";

import { leftForLater, puttingOn, putOn, troubles, waitingLight, type WaitingLight } from "../lib/program/bakes.ts";
import { removeRender } from "../lib/program/queue.ts";

const props = defineProps<{ notice?: boolean }>();
const shown = computed(() => waitingLight.value.filter((w) => !props.notice || (w.job.by === "person" && !leftForLater.value.has(w.job.id))));
const several = (names: string[]) => (names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "));
function says({ job, about, changes, since, lost }: WaitingLight): string {
  const what = `${job.by === "agent" ? "Light an agent asked for" : "Light"} for ${about.ids.length === 1 ? (about.was.nodes[about.ids[0]!]?.name ?? "an object") : `${about.ids.length} objects`} is baked.`;
  if (!since) return `${what} The scene is as it was then.`;
  if (!changes.fits.length) return `${what} It fits none of them any more: ${since}. Bake again.`;
  return `${what} Since then: ${since}. ${lost.length ? `It can't go on ${several(lost)}, whose surface changed. ` : ""}The light still shows the scene as it was.`;
}
// What goes wrong is in `troubles`, said in its line
const put = (id: string) => putOn(id).catch(() => undefined);
const later = (id: string) => (leftForLater.value = new Set([...leftForLater.value, id]));
const button = "h-6 shrink-0 rounded-[3px] border border-rule px-2 text-muted hover:bg-hover hover:text-ink disabled:opacity-40";
</script>

<template>
  <div v-for="w in shown" :key="w.job.id" class="col-span-full flex flex-wrap items-center gap-2 border-b border-rule bg-raised px-3 py-1.5" role="status" data-waiting-light>
    <span class="size-1.5 shrink-0 rounded-full bg-sodium" aria-hidden="true" />
    <span class="min-w-48 flex-1 text-ink">{{ says(w) }}<span v-if="troubles.get(w.job.id)" class="text-red-300"> It couldn't be put on: {{ troubles.get(w.job.id) }}.</span></span>
    <button v-if="w.changes.fits.length" type="button" class="h-6 shrink-0 rounded-[3px] bg-sodium px-2.5 font-semibold text-sunken hover:brightness-110 disabled:opacity-40" :disabled="!!puttingOn" @click="put(w.job.id)">{{ puttingOn === w.job.id ? "Putting it on…" : w.since ? "Put It On Anyway" : "Put Light On" }}</button>
    <button v-if="notice" type="button" :class="button" title="It stays in Rendering > Bake and in the Render Queue" @click="later(w.job.id)">Later</button>
    <button v-else type="button" :class="button" title="The program lets go of this light" @click="removeRender(w.job.id)">Remove</button>
  </div>
</template>
