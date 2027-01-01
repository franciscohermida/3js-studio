<script setup lang="ts">
// The line under the top bar when part of the studio couldn't be loaded (lib/notLoaded.ts): the site was updated since this tab was opened, or
// can't be reached. In it too, that someone was put out of the shared scene: the Share panel says so, and may be what didn't load.
import { Eye } from "@lucide/vue";
import { computed, ref, watch } from "vue";

import { leavePage } from "../lib/files.ts";
import { canReload, notLoaded, partsMissing } from "../lib/notLoaded.ts";
import { putOut, putOutRead, roomId } from "../lib/sync/client.ts";

const comesBack = computed(() => (roomId.value ? "you come back to this shared scene" : "your scene comes back as it is"));
const says = computed(() => {
  if (notLoaded.value === "updated") return `3js Studio was updated. Reload to go on: ${comesBack.value}.`;
  if (notLoaded.value === "away") return "Part of 3js Studio couldn't be loaded: the connection seems to be down. Leave this tab open; your scene is still in it.";
  if (notLoaded.value === "back") return `The connection is back, and part of 3js Studio is still missing here. Reload to get it: ${comesBack.value}.`;
  if (notLoaded.value === "failed") return `Part of 3js Studio didn't load. Reload to get it: ${comesBack.value}.`;
  return "";
});
/** What the room said as it let this tab go, until it is read here or in the Share panel. */
const out = computed(() => (notLoaded.value && putOut.value && !putOut.value.read ? putOut.value.why : ""));
const hidden = ref(false);
watch([partsMissing, notLoaded], () => (hidden.value = false));
watch(out, (news) => news && (hidden.value = false));
function hide() {
  hidden.value = true;
  if (out.value) putOutRead();
}
// The scene is kept first, and its person asked when it can't be.
async function reload() {
  if (await canReload()) leavePage("Reloading 3js Studio", "3js Studio wasn't reloaded", () => location.reload());
}
</script>

<template>
  <div v-if="(says || out) && !hidden" class="col-span-full flex items-center gap-2 border-b border-rule bg-raised px-3 py-1.5" data-not-loaded>
    <span class="size-1.5 shrink-0 rounded-full bg-sodium" aria-hidden="true" />
    <div class="grid min-w-0 flex-1 gap-0.5 text-ink">
      <p v-if="out" role="alert" data-not-loaded-out>
        {{ out }}
        <a v-if="putOut?.look" :href="putOut.look" target="_blank" rel="noopener" class="ml-1 inline-flex items-center gap-1 underline underline-offset-2"><Eye class="size-3.5" aria-hidden="true" /> See the shared scene</a>
      </p>
      <p v-if="says" role="status">{{ says }}</p>
    </div>
    <button v-if="says && notLoaded !== 'away'" type="button" class="h-6 shrink-0 rounded-[3px] bg-sodium px-2.5 font-semibold text-sunken hover:brightness-110" @click="reload">Reload</button>
    <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule px-2 text-muted hover:bg-hover hover:text-ink" @click="hide">Hide</button>
  </div>
</template>
