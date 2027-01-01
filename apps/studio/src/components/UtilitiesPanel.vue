<script setup lang="ts">
// The command panel's Utilities tab: a list with a search over it, and the chosen one under it (lib/utilities.ts).
import { useLocalStorage } from "@vueuse/core";
import { ExternalLink } from "@lucide/vue";
import { computed, ref } from "vue";

import { actions } from "../lib/studio.ts";
import { UTILITIES, utilitiesFor, type Utility } from "../lib/utilities.ts";

const typed = ref("");
const shown = computed(() => utilitiesFor(typed.value));
/** The one open in the tab, by name, kept between visits; "" for none. */
const chosen = useLocalStorage("3js-studio:utility", "");
const open = computed(() => UTILITIES.find((u) => u.panel && u.name === chosen.value));

function pick(u: Utility | undefined) {
  if (!u) return;
  if (u.action) return void actions.run(u.action);
  chosen.value = chosen.value === u.name ? "" : u.name;
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <div class="shrink-0 px-3 pt-2.5 pb-2">
      <input
        v-model="typed"
        type="search"
        placeholder="Search utilities"
        aria-label="Search utilities"
        class="h-6 w-full min-w-0 rounded-[3px] border border-rule bg-sunken px-1.5 outline-none focus:border-sodium/70"
        @keydown.enter="pick(shown[0])"
      />
    </div>
    <ul class="max-h-[45%] shrink-0 overflow-y-auto pb-1" aria-label="Utilities">
      <li v-for="u in shown" :key="u.name">
        <button
          type="button"
          class="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-3 py-1.5 text-left"
          :class="u.panel && u.name === chosen ? 'bg-raised' : 'hover:bg-raised'"
          :aria-expanded="u.panel ? u.name === chosen : undefined"
          @click="pick(u)"
        >
          <span class="truncate font-semibold" :class="{ 'text-sodium': u.panel && u.name === chosen }">{{ u.name }}</span>
          <ExternalLink v-if="u.action" class="size-3 text-faint" aria-label="Opens a window" />
          <span v-else class="text-faint tabular-nums">{{ u.now?.() }}</span>
          <span class="col-span-2 text-muted">{{ u.about }}</span>
        </button>
      </li>
      <li v-if="!shown.length" class="px-3 py-1.5 text-muted">Nothing here is called that.</li>
    </ul>
    <component :is="open.panel" v-if="open" class="min-h-0 flex-1 border-t border-rule" />
  </div>
</template>
