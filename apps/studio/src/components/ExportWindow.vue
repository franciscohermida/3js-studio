<script setup lang="ts">
// File > Export glTF (.glb)…: how the maps a .glb can't hold (Code Maps, procedurals, MaterialX graphs) are drawn into images
// for it, how far that is, a Stop, and then what the file has: each page's size, and what it doesn't show as the views do.
// lib/glbExport.ts runs it, as an agent's `export_glb` does.
import { computed, ref } from "vue";
import { baseName, download, type GlbFile } from "../lib/files.ts";
import { glbExporting, glbSettings, glbWindowOpen, makeGlb, STOPPED } from "../lib/glbExport.ts";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

const SIZES = [512, 1024, 2048, 4096];
const made = ref<{ name: string; bytes: number; seconds: number; leftOut: number; pages: GlbFile["pages"]; notCarried: string[] } | null>(null);
const failed = ref("");
const share = computed(() => (glbExporting.value?.of ? Math.round((100 * glbExporting.value.done) / glbExporting.value.of) : 0));

async function run() {
  made.value = null;
  failed.value = "";
  const started = performance.now();
  try {
    const { bytes, ...more } = await makeGlb({ ...glbSettings.value }, "person");
    const name = `${baseName()}.glb`;
    download(bytes, name, "model/gltf-binary");
    made.value = { name, bytes: bytes.length, seconds: (performance.now() - started) / 1000, ...more };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    failed.value = why === STOPPED ? why : `Not exported: ${why}`;
  }
}
const megabytes = (n: number) => (n < 1e5 ? `${Math.ceil(n / 1000)} KB` : `${(n / 1e6).toFixed(1)} MB`);
</script>

<template>
  <ToolWindow v-if="glbWindowOpen" name="export-glb" title="Export glTF (.glb)" :width="340" @close="glbWindowOpen = false">
    <div class="space-y-3 p-3">
      <section class="space-y-1.5">
        <label class="flex items-center gap-1.5">
          <input v-model="glbSettings.drawMaps" type="checkbox" />
          Draw maps into images
        </label>
        <p class="text-faint">Code Maps, procedurals and MaterialX graphs, which a .glb can't hold: each object gets a page of its own, and relief becomes a normal map. The scene isn't changed.</p>
        <label class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] items-center gap-x-2" title="How finely the pages are drawn. 1024 is about a millimetre a texel: enough for furniture. A thing held in the hand, with small print, wants 2048 or 4096.">
          <span class="text-muted">Texels per metre</span>
          <Spinner v-model="glbSettings.texelsPerMetre" label="Texels per metre" integer :min="1" :max="65536" :step="8" :disabled="!glbSettings.drawMaps" />
        </label>
        <label class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] items-center gap-x-2" title="An object that would need more is drawn coarser, to fit.">
          <span class="text-muted">Largest page</span>
          <select v-model.number="glbSettings.largestPage" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover disabled:opacity-50" :disabled="!glbSettings.drawMaps">
            <option v-for="s in SIZES" :key="s" :value="s">{{ s }}</option>
          </select>
        </label>
        <label class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">Images</span>
          <select v-model="glbSettings.images" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover">
            <option value="original">As they are; drawn ones PNG</option>
            <option value="jpeg">JPEG, but see-through ones</option>
          </select>
        </label>
      </section>

      <section class="space-y-1.5">
        <button type="button" class="h-7 w-full rounded-[3px] border border-rule bg-sunken font-medium hover:bg-hover disabled:opacity-50" :disabled="!!glbExporting" @click="run">
          {{ glbExporting ? `Exporting… ${share}%` : "Export" }}
        </button>
        <template v-if="glbExporting">
          <div class="h-1 overflow-hidden rounded-full bg-sunken"><div class="h-full bg-accent" :style="{ width: `${share}%` }" /></div>
          <p class="truncate text-faint" :title="glbExporting.doing">{{ glbExporting.by === "agent" ? "An agent's: " : "" }}{{ glbExporting.doing }}</p>
          <button type="button" class="h-6 w-full rounded-[3px] border border-rule hover:bg-hover" @click="glbExporting.stop()">Stop</button>
        </template>
        <p v-if="failed" class="text-muted">{{ failed }}</p>
      </section>

      <section v-if="made" class="space-y-2">
        <p class="text-muted">
          {{ made.name }}: {{ megabytes(made.bytes) }} in {{ made.seconds.toFixed(1) }} s{{ made.pages.length ? `, with ${made.pages.length} ${made.pages.length === 1 ? "page" : "pages"} drawn` : "" }}.
          <template v-if="made.leftOut">{{ made.leftOut === 1 ? "1 track of a setting or a modifier isn't" : `${made.leftOut} tracks of settings or modifiers aren't` }} glTF's to carry; the places' animation is there.</template>
        </p>
        <div v-if="made.notCarried.length" class="space-y-1">
          <div class="font-medium">Not as in the views</div>
          <ul class="max-h-40 space-y-1 overflow-y-auto rounded-[3px] border border-rule p-2 text-muted">
            <li v-for="said in made.notCarried" :key="said">{{ said }}</li>
          </ul>
        </div>
        <details v-if="made.pages.length">
          <summary class="cursor-default text-muted">Pages</summary>
          <ul class="mt-1 max-h-40 space-y-0.5 overflow-y-auto rounded-[3px] border border-rule p-2">
            <li v-for="(p, k) in made.pages" :key="k" class="flex gap-2" :title="`${p.objects.join(', ')}: ${p.images.join(', ')}, ${p.texelsPerMetre} texels per metre, ${p.unwrapped ? 'unwrapped for the file' : 'on its own UVs'}`">
              <span class="min-w-0 flex-1 truncate">{{ p.objects[0] }}{{ p.objects.length > 1 ? ` and ${p.objects.length - 1} more` : "" }}</span>
              <span class="shrink-0 text-muted">{{ p.width }} × {{ p.height }}</span>
            </li>
          </ul>
        </details>
      </section>
    </div>
  </ToolWindow>
</template>
