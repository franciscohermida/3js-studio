<script setup lang="ts">
// Help > What's New: what changed, by the day the site was updated (lib/whatsNew.ts).
import { news, newsOpen } from "../lib/whatsNew.ts";
import { INSTALLED } from "../lib/program/installed.ts";
import ToolWindow from "./ToolWindow.vue";

/** The changelog is the site's: what it says of accounts isn't here without their service. */
const noAccounts = !__ACCOUNT_SERVICE__;

const dayName = (day: string) => {
  const at = new Date(`${day}T00:00`);
  return Number.isNaN(at.getTime()) ? INSTALLED ? "In this version" : "Not on the site yet" : at.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
};
</script>

<template>
  <ToolWindow v-if="newsOpen" name="whats-new" title="What's New" :width="460" @close="newsOpen = false">
    <div class="max-h-[60vh] space-y-6 overflow-y-auto p-4 leading-relaxed">
      <p v-if="noAccounts && news.length" class="text-muted">Signing in, the dashboard and private scenes are on 3js.studio, not in this studio.</p>
      <section v-for="d in news" :key="d.day" class="space-y-3">
        <h3 class="text-[14px] font-semibold text-ink">{{ dayName(d.day) }}</h3>
        <div v-for="g in d.groups" :key="g.label" class="space-y-1.5">
          <h4 v-if="g.label" class="text-sodium">{{ g.label }}</h4>
          <ul class="space-y-1.5">
            <li v-for="(line, k) in g.lines" :key="k" class="text-muted">
              <component :is="p.as" v-for="(p, n) in line" :key="n" :class="p.as === 'span' ? '' : 'font-medium text-ink'">{{ p.text }}</component>
            </li>
          </ul>
        </div>
      </section>
      <p v-if="!news.length" class="text-muted">Nothing is written yet.</p>
    </div>
  </ToolWindow>
</template>
