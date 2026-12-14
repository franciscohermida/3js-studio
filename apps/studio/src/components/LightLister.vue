<script setup lang="ts">
// Max's Light Lister (Tools): every light in the scene in one table, to balance them without selecting each.
import { computed } from "vue";

import { lightListerOpen } from "../lib/lightLister.ts";
import { docVersion, model, selection } from "../lib/studio.ts";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

const lights = computed(() => {
  void docVersion.value;
  return Object.values(model.doc.nodes).flatMap((node) => {
    const object = node.object ? model.doc.objects[node.object] : undefined;
    return object?.base.kind === "light" ? [{ id: node.id, name: node.name, object: object.id, params: object.base.params, type: object.base.type }] : [];
  });
});
const set = (object: string, name: string, value: unknown) => model.set(`object:${object}/base/params/${name}`, value as never, { label: "Light Lister", merge: `light-lister:${object}/${name}` });
</script>

<template>
  <ToolWindow v-if="lightListerOpen" name="light-lister" title="Light Lister" :width="440" @close="lightListerOpen = false">
    <p v-if="!lights.length" class="p-3 text-muted">This scene has no lights yet. Create > Lights makes one.</p>
    <table v-else class="w-full border-collapse">
      <thead>
        <tr class="text-left text-faint">
          <th class="px-3 py-1.5 font-normal">On</th>
          <th class="px-1 py-1.5 font-normal">Name</th>
          <th class="px-1 py-1.5 font-normal">Multiplier</th>
          <th class="px-3 py-1.5 font-normal">Color</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="l in lights" :key="l.id" class="border-t border-rule">
          <td class="px-3 py-1"><input type="checkbox" class="size-3.5 accent-sodium" :checked="l.params.enabled !== false" :aria-label="`${l.name} on`" @change="set(l.object, 'enabled', ($event.target as HTMLInputElement).checked)" /></td>
          <td class="max-w-40 truncate px-1 py-1"><button type="button" class="truncate hover:text-sodium" :title="`Select ${l.name}`" @click="selection.set([l.id])">{{ l.name }}</button></td>
          <td class="px-1 py-1"><Spinner class="w-24" :model-value="Number(l.params.intensity ?? 1)" :label="`${l.name} multiplier`" :step="0.05" :min="0" @update:model-value="set(l.object, 'intensity', $event)" /></td>
          <td class="px-3 py-1"><input type="color" class="h-6 w-10 cursor-pointer rounded-[3px] border border-rule bg-sunken" :value="String(l.params.color ?? '#ffffff')" :aria-label="`${l.name} color`" @input="set(l.object, 'color', ($event.target as HTMLInputElement).value)" /></td>
        </tr>
      </tbody>
    </table>
  </ToolWindow>
</template>
