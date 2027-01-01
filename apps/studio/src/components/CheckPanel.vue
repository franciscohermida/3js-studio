<script setup lang="ts">
// Utilities > Check Scene (lib/check/checkScene.ts): what is wrong or heavy in the scene, worst first, in plain words. A click on a line
// selects what it is about and shows where; nothing runs until Check is pressed.
import { Check, ChevronDown, EyeOff } from "@lucide/vue";
import { computed, onUnmounted, ref } from "vue";

import { canFix, checking, checkScene, fix, ignore, ignored, ignoreNone, mended, problem, report, show, shown, stale, stopCheck } from "../lib/check/checkScene.ts";
import { count, type Finding, FIXES, type Kind, KINDS, megabytes } from "../lib/check/findings.ts";
import { selection } from "../lib/studio.ts";

/** Lines of a group shown before it is unfolded. */
const FEW = 3;
/** And after it: a list this long is one fault repeated, and drawing it all would stop the page. */
const MANY = 200;
const unfolded = ref(new Set<string>());
const toggle = (key: string) => (unfolded.value.has(key) ? unfolded.value.delete(key) : unfolded.value.add(key));

const left = computed(() => report.value?.findings.filter((f) => !ignored.value.has(f.key)) ?? []);
const passedOver = computed(() => (report.value ? report.value.findings.length - left.value.length : 0));
const groups = computed(() => {
  const by = new Map<Kind, Finding[]>();
  for (const f of left.value) (by.get(f.kind) ?? by.set(f.kind, []).get(f.kind)!).push(f);
  return [...by].map(([kind, all]) => ({ kind, all, lines: all.slice(0, unfolded.value.has(kind) ? MANY : FEW) }));
});
const by = ref<"triangles" | "pictures">("triangles");
const heaviest = computed(() => {
  const w = report.value?.weighs;
  return w ? (by.value === "triangles" ? w.byTriangles : w.byPictures).slice(0, unfolded.value.has("weighs") ? 20 : FEW) : [];
});
const amount = (n: number) => (by.value === "triangles" ? count(n) : megabytes(n));
const share = (n: number) => `${Math.max(1, (100 * n) / (heaviest.value[0]?.amount || 1))}%`;

onUnmounted(() => show(null));

const BUTTON = "h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-40";
</script>

<template>
  <div class="overflow-y-auto" data-check>
    <div class="space-y-2 p-3">
      <div v-if="checking" class="space-y-1.5" role="status">
        <div class="flex items-center justify-between gap-2">
          <span class="min-w-0 truncate text-muted">{{ checking.doing }}…</span>
          <button type="button" :class="BUTTON" @click="stopCheck">Stop</button>
        </div>
        <div class="h-1 overflow-hidden rounded-full bg-sunken"><div class="h-full rounded-full bg-sodium/80" :style="{ width: `${100 * checking.share}%` }" /></div>
      </div>
      <button v-else type="button" :class="[BUTTON, stale || !report ? 'text-sodium' : '']" class="w-full" @click="checkScene().catch(() => {})">{{ report ? "Check Again" : "Check" }}</button>
      <p v-if="problem" class="text-danger">{{ problem }}</p>
      <p v-if="!report && !checking && !problem" class="text-muted">Looks for what is broken, missing or heavy: holes, faces turned round, pictures not found, things that go through each other or hang in the air. Nothing in the scene changes.</p>
      <p v-if="stale && !checking" class="text-sodium">The scene has changed since this was checked.</p>
      <p v-if="report?.findings.length && !left.length" class="text-muted">{{ report.findings.length === 1 ? "The one line it found is ignored." : `All ${count(report.findings.length)} lines it found are ignored.` }}</p>
      <p v-else-if="report && !left.length" class="flex items-center gap-1.5"><Check class="size-3.5 text-sodium" aria-hidden="true" />Nothing wrong found in {{ count(report.checked) }} {{ report.checked === 1 ? "object" : "objects" }}.</p>
    </div>

    <template v-if="report">
      <section v-for="g in groups" :key="g.kind" class="border-t border-rule py-2" :aria-label="KINDS[g.kind]">
        <h3 class="flex items-baseline gap-2 px-3 pb-1 font-semibold">{{ KINDS[g.kind] }}<span class="font-normal text-faint tabular-nums">{{ g.all.length }}</span></h3>
        <ul>
          <li v-for="f in g.lines" :key="f.key" class="group relative" :class="shown === f.key ? 'bg-raised' : 'hover:bg-raised'">
            <button type="button" class="block w-full py-1 pr-9 pl-3 text-left" :aria-pressed="shown === f.key" @click="show(f)">
              <span class="block truncate" :class="shown === f.key ? 'text-sodium' : 'text-ink'" :title="f.title">{{ f.title }}</span>
              <span class="block">{{ f.what }}</span>
              <span class="block text-muted">{{ f.leads }}</span>
            </button>
            <button type="button" class="absolute top-1 right-2 grid size-6 place-items-center rounded-[3px] text-faint opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100" title="Ignore this until the scene is opened again" @click="ignore(f)"><EyeOff class="size-3.5" aria-hidden="true" /><span class="sr-only">Ignore {{ f.title }}</span></button>
            <div v-if="f.fix && (mended.has(f.key) || canFix(f))" class="px-3 pb-1.5">
              <span v-if="mended.has(f.key)" class="flex items-center gap-1.5 text-muted"><Check class="size-3.5" aria-hidden="true" />Done</span>
              <button v-else type="button" :class="BUTTON" :title="FIXES[f.fix].does" @click="fix(f)">{{ FIXES[f.fix].label }}</button>
            </div>
          </li>
        </ul>
        <button v-if="g.all.length > FEW" type="button" class="flex items-center gap-1 px-3 pt-1 text-muted hover:text-ink" :aria-expanded="unfolded.has(g.kind)" @click="toggle(g.kind)">
          <ChevronDown class="size-3.5" :class="{ 'rotate-180': unfolded.has(g.kind) }" aria-hidden="true" />{{ unfolded.has(g.kind) ? (g.all.length > MANY ? `Fewer (the first ${MANY} are shown)` : "Fewer") : `${g.all.length - FEW} more` }}
        </button>
      </section>

      <section v-if="report.weighs.byTriangles.length" class="border-t border-rule px-3 py-2">
        <div class="flex items-center justify-between gap-2 pb-1">
          <h3 class="font-semibold">What weighs most</h3>
          <div class="flex overflow-hidden rounded-[3px] border border-rule" role="group" aria-label="Weigh by">
            <button v-for="o in (['triangles', 'pictures'] as const)" :key="o" type="button" class="px-2 py-0.5" :class="by === o ? 'bg-sodium/90 text-sunken' : 'text-muted hover:bg-hover hover:text-ink'" :aria-pressed="by === o" :title="o === 'triangles' ? 'Triangles drawn' : 'What pictures take on the graphics card'" @click="by = o">{{ o === "triangles" ? "Triangles" : "Pictures" }}</button>
          </div>
        </div>
        <p class="pb-1 text-muted">{{ by === "triangles" ? `${count(report.weighs.triangles)} triangles in all` : report.weighs.pictures ? `${megabytes(report.weighs.pictures)} on the graphics card in all` : "No pictures" }}</p>
        <button v-for="o in heaviest" :key="o.id" type="button" class="-mx-1 grid w-[calc(100%+0.5rem)] grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded-[3px] px-1 py-0.5 text-left hover:bg-hover" @click="selection.set([o.id])">
          <span class="truncate">{{ o.name }}</span><span class="text-muted tabular-nums">{{ amount(o.amount) }}</span>
          <span class="col-span-2 h-0.5 overflow-hidden rounded-full bg-sunken"><span class="block h-full bg-ink/40" :style="{ width: share(o.amount) }" /></span>
        </button>
        <button v-if="(by === 'triangles' ? report.weighs.byTriangles : report.weighs.byPictures).length > FEW" type="button" class="flex items-center gap-1 pt-1 text-muted hover:text-ink" :aria-expanded="unfolded.has('weighs')" @click="toggle('weighs')"><ChevronDown class="size-3.5" :class="{ 'rotate-180': unfolded.has('weighs') }" aria-hidden="true" />{{ unfolded.has("weighs") ? "Fewer" : "More" }}</button>
      </section>

      <section class="space-y-1 border-t border-rule px-3 py-2 text-faint">
        <p v-if="passedOver">{{ passedOver }} ignored. <button type="button" class="text-muted underline hover:text-ink" @click="ignoreNone">Show</button></p>
        <details v-if="report.passed.length">
          <summary class="cursor-pointer hover:text-ink">Taken for meant, or too small to see</summary>
          <ul class="space-y-0.5 pt-1 pl-3"><li v-for="p in report.passed" :key="p">{{ p }}</li></ul>
        </details>
        <p>{{ count(report.checked) }} {{ report.checked === 1 ? "object" : "objects" }} checked in {{ report.seconds.toFixed(1) }} s.</p>
      </section>
    </template>
  </div>
</template>
