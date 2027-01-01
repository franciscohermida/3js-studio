<script setup lang="ts">
// Set Pieces and Assets (File): a host app's set pieces and assets, opened in place of the scene and saved back
// (generators.ts, assets.ts, docs/hosts.md). A set piece's JSON is the source of truth: Save writes the scene's
// generators into it, every other key as it was. An asset is a scene document: Save writes it whole, Save as New
// Version writes the next version beside it. Also the host's packages, to place one more.
import { computed, ref, watch } from "vue";

import { generatorTypes } from "../lib/generatorTypes.ts";
import { assetIsNewer, listAssets, openAsset, openAssetFile, openScript, openScriptFile, saveAssetAsking, saveAssetAsNewVersion, scriptProblem, setScriptValue } from "../lib/assets.ts";
import { assetHostNames, cookProblems, placeScene, hostChanged, hostNames, hostProblems, listSetPieces, openSetPiece, openSetPieceFile, placeGenerator, reloadForHost, saveSetPieceAsking, setPiecesOpen } from "../lib/generators.ts";
import { editor } from "../lib/studio.ts";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

const files = ref<Record<string, string[]>>({});
const assetFiles = ref<Record<string, string[]>>({});
/** Every host with set pieces or assets, in the order they load. */
const hosts = computed(() => [...new Set([...hostNames.value, ...assetHostNames.value])]);
const message = ref("");
/** Whether the last message is a failure, shown as one. */
const failed = ref(false);
const busy = ref(false);
const types = computed(() => [...generatorTypes.value.entries()].map(([id, t]) => ({ id, name: t.pkg.name, what: t.pkg.what, host: t.host })));

async function refresh() {
  const next: Record<string, string[]> = {};
  const nextAssets: Record<string, string[]> = {};
  for (const host of hostNames.value) next[host] = await listSetPieces(host).catch(() => []);
  for (const host of assetHostNames.value) nextAssets[host] = await listAssets(host).catch(() => []);
  files.value = next;
  assetFiles.value = nextAssets;
}
watch([setPiecesOpen, hostNames, assetHostNames, openAsset, openScript], ([open]) => open && void refresh(), { immediate: true });
const isScript = (f: string) => f.endsWith(".script.ts");
const isOpen = (host: string, f: string) => (openAsset.value?.host === host && openAsset.value.file === f) || (openScript.value?.host === host && openScript.value.file === f);

async function run(task: () => Promise<string | void>) {
  busy.value = true;
  message.value = "";
  failed.value = false;
  try {
    message.value = (await task()) ?? "";
  } catch (error) {
    failed.value = true;
    message.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}

function placeGen(type: string) {
  const id = placeGenerator(type);
  if (id) editor.selection.set([id]);
}

/** Places that scene in this one (an instance), drawn from its file. */
function place(host: string, file: string) {
  return run(async () => editor.selection.set([placeScene(file, host)]));
}
</script>

<template>
  <ToolWindow v-if="setPiecesOpen" name="set-pieces" title="Set Pieces and Assets" :width="340" @close="setPiecesOpen = false">
    <div class="space-y-3 p-3">
      <p v-for="p in hostProblems" :key="p" class="text-danger">{{ p }}</p>
      <div v-if="hostChanged" class="flex items-start justify-between gap-2" role="status">
        <p class="text-muted">{{ hostChanged }}</p>
        <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule px-2 hover:bg-hover" title="Reload the page to cook with the new code; the scene and the open set piece come back" @click="reloadForHost">Reload</button>
      </div>
      <div v-if="openAsset && assetIsNewer" class="flex items-start justify-between gap-2" role="status">
        <p class="text-muted">{{ openAsset.file }} was written again by another tab or program, after it was opened here.</p>
        <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule px-2 hover:bg-hover disabled:opacity-50" :disabled="busy" title="Open the newer one in place of this scene, which stays in File > Recover Scene" @click="run(() => openAssetFile(openAsset!.host, openAsset!.file))">Open the Newer One</button>
      </div>
      <p v-if="!hosts.length && !hostProblems.length" class="text-muted">No host app is set up: hosts.local.json beside the studio's vite.config.ts names one (docs/hosts.md).</p>
      <section v-for="host in hosts" :key="host" class="space-y-1.5">
        <h3 class="font-semibold">{{ host }}</h3>
        <h4 v-if="files[host]?.length" class="text-faint">Set pieces</h4>
        <ul class="grid gap-1">
          <li v-for="f in files[host] ?? []" :key="f" class="flex items-center justify-between gap-2">
            <span :class="openSetPiece?.host === host && openSetPiece.file === f ? 'font-semibold text-sodium' : ''">{{ f.replace(/\.json$/, "") }}</span>
            <button type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover disabled:opacity-50" :disabled="busy" :title="`Open ${f} in place of this scene`" @click="run(() => openSetPieceFile(host, f))">Open</button>
          </li>
        </ul>
        <h4 v-if="assetFiles[host]?.length" class="text-faint">Assets</h4>
        <ul class="grid gap-1">
          <li v-for="f in assetFiles[host] ?? []" :key="f" class="flex items-center justify-between gap-2">
            <span :class="isOpen(host, f) ? 'font-semibold text-sodium' : ''">{{ isScript(f) ? f.replace(/\.script\.ts$/, "") + " (script)" : f.replace(/\.scene\.json$/, "") }}</span>
            <span class="flex shrink-0 gap-1">
              <button
                v-if="!isScript(f)"
                type="button"
                class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover disabled:opacity-50"
                :disabled="busy || isOpen(host, f)"
                :title="`Place ${f} in this scene, as an instance drawn from its file: a change to it shows wherever it is placed`"
                @click="place(host, f)"
              >
                Place
              </button>
              <button type="button" class="h-6 rounded-[3px] border border-rule px-2 hover:bg-hover disabled:opacity-50" :disabled="busy" :title="isScript(f) ? `Run ${f} and show the scene it makes in place of this one; it runs again when a value or the file changes` : `Open ${f} in place of this scene`" @click="run(() => (isScript(f) ? openScriptFile(host, f) : openAssetFile(host, f)))">Open</button>
            </span>
          </li>
        </ul>
      </section>
      <div v-if="openAsset" class="flex items-center justify-between gap-2 border-t border-rule pt-3">
        <span class="min-w-0 truncate text-muted">{{ openAsset.file }}</span>
        <span class="flex shrink-0 gap-1">
          <button type="button" class="h-7 rounded-[3px] border border-rule px-2 hover:bg-hover disabled:opacity-50" :disabled="busy" title="Write the scene as this asset's next version, beside this one, which stays as it was" @click="run(saveAssetAsNewVersion)">Save as New Version</button>
          <button type="button" class="h-7 rounded-[3px] bg-sodium/90 px-4 font-semibold text-sunken hover:bg-sodium disabled:opacity-50" :disabled="busy" title="Write the scene into this asset's file" @click="run(saveAssetAsking)">Save</button>
        </span>
      </div>
      <div v-if="openScript" class="space-y-1.5 border-t border-rule pt-3">
        <div class="flex items-center justify-between gap-2">
          <span class="min-w-0 truncate text-muted">{{ openScript.file }}</span>
          <button type="button" class="h-7 shrink-0 rounded-[3px] border border-rule px-2 hover:bg-hover disabled:opacity-50" :disabled="busy" title="Write the scene the script made as this asset's next version, a scene document beside the script" @click="run(saveAssetAsNewVersion)">Save as New Version</button>
        </div>
        <label v-for="r in openScript.ranges" :key="r.name" class="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-x-2">
          <span class="truncate text-muted">{{ r.label }}<template v-if="r.min !== undefined || r.max !== undefined"> ({{ r.min ?? "" }} to {{ r.max ?? "" }})</template></span>
          <Spinner :model-value="openScript.values[r.name] ?? 0" :label="r.label" :min="r.min" :max="r.max" :integer="r.integer" :step="r.integer ? 0.1 : ((r.max ?? 1) - (r.min ?? 0)) / 200" @update:model-value="setScriptValue(r.name, $event)" />
        </label>
        <p v-if="!openScript.ranges.length" class="text-faint">The script exports no values to set here (export const values = { name: { min, max } }).</p>
        <p v-if="scriptProblem" class="text-danger">{{ scriptProblem }}</p>
      </div>
      <div v-if="openSetPiece" class="flex items-center justify-between gap-2 border-t border-rule pt-3">
        <span class="text-muted">{{ openSetPiece.file }}</span>
        <button type="button" class="h-7 rounded-[3px] bg-sodium/90 px-4 font-semibold text-sunken hover:bg-sodium disabled:opacity-50" :disabled="busy" title="Write the scene's generators into this file, keeping the rest of it" @click="run(saveSetPieceAsking)">Save</button>
      </div>
      <p v-if="message" :class="failed ? 'text-danger' : 'text-muted'" role="status">{{ message }}</p>
      <p v-for="[id, problem] in cookProblems" :key="id" class="text-danger">Didn't cook: {{ problem }}</p>
      <section v-if="types.length" class="space-y-1.5 border-t border-rule pt-3">
        <h3 class="font-semibold">Generators</h3>
        <button v-for="t in types" :key="t.id" type="button" class="block w-full rounded-[3px] border border-rule px-2 py-1 text-left hover:bg-hover" :title="t.what" @click="placeGen(t.id)">
          {{ t.name }} <span class="text-faint">({{ t.host }})</span>
        </button>
      </section>
    </div>
  </ToolWindow>
</template>
