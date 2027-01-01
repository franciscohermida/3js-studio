<script setup lang="ts">
// The Create tab, laid out as Max's: the category buttons, the subcategory list, the Object Type
// rollout (a button per object; the one held down is what the mouse makes in the views), then
// Name and Color and the Parameters of the object just made, which can be changed until another
// is made.
import { maxPanels, panelShows } from "@3js-studio/behaviour";
import { CABLE, fogSettingShown, objectSpec } from "@3js-studio/scene";
import { Box, Camera, ChevronDown, Lightbulb, Orbit, PenTool, Settings2, Wind } from "@lucide/vue";
import { computed, onBeforeUnmount, ref } from "vue";

import { autoGrid, creating, startCreating, stopCreating } from "../lib/create.ts";
import { createEntries, objectPanels, pluginOfType } from "../lib/plugins/plugins.ts";
import { isInside } from "../lib/inside.ts";
import { baseOf, updateBase } from "../lib/stacks.ts";
import { docVersion, model, selectedItems, viewportVersion, viewports } from "../lib/studio.ts";
import CablePanel from "./CablePanel.vue";
import ParameterField from "./ParameterField.vue";

const ICONS: Record<string, unknown> = { geometry: Box, shapes: PenTool, lights: Lightbulb, cameras: Camera, helpers: Settings2, spacewarps: Wind, systems: Orbit };
// Max's categories, with what plugins add listed in subcategories of their own (as tyFlow lists its own).
const categories = computed(() =>
  maxPanels.create.categories.map((c) => {
    const added = createEntries.value.filter((e) => e.category === c.id).map((e) => ({ label: e.subcategory, objects: e.types }));
    return added.length ? { ...c, subcategories: [...c.subcategories, ...added] } : c;
  }),
);
const category = ref(maxPanels.create.categories[0]!.id);
const subcategory = ref(0);
const current = computed(() => categories.value.find((c) => c.id === category.value)!);
/** A plugin's object type still being found is said so on its button. */
const experimental = (type: string) => !!pluginOfType(type)?.experimental;
const objects = computed(() => current.value.subcategories[subcategory.value]?.objects ?? []);

function chooseCategory(id: string) {
  category.value = id;
  subcategory.value = 0;
  stopCreating();
}

function press(type: string) {
  if (creating.value === type) stopCreating();
  else startCreating(type);
}

onBeforeUnmount(stopCreating);

// The object just made (or selected): its name, colour and parameters.
const item = computed(() => {
  void docVersion.value;
  const one = selectedItems.value.length === 1 ? selectedItems.value[0]! : null;
  // What is picked inside a placed scene is named and coloured in that scene.
  return one && !one.max && !isInside(one.id) ? one : null;
});
const base = computed(() => {
  void docVersion.value;
  return item.value ? baseOf(item.value.id) : null;
});
const scale = computed(() => (void viewportVersion.value, viewports.value?.gridSpacing ?? 1));
const open = ref({ type: true, name: true, parameters: true });

function rename(event: Event) {
  const name = (event.target as HTMLInputElement).value.trim();
  if (item.value && name && name !== item.value.name) model.set(`node:${item.value.id}/name`, name, { label: "Rename" });
}

function recolor(event: Event) {
  if (item.value) model.set(`node:${item.value.id}/wireColor`, (event.target as HTMLInputElement).value, { label: "Object Color", merge: `color:${item.value.id}` });
}
</script>

<template>
  <div class="overflow-y-auto">
    <div class="grid grid-cols-7 gap-0.5 border-b border-rule p-1.5" role="toolbar" aria-label="Object categories">
      <button
        v-for="c in categories"
        :key="c.id"
        type="button"
        class="grid h-7 place-items-center rounded-[3px]"
        :class="category === c.id ? 'bg-hover text-sodium' : 'text-muted hover:bg-raised hover:text-ink'"
        :aria-pressed="category === c.id"
        :title="c.label"
        @click="chooseCategory(c.id)"
      >
        <component :is="ICONS[c.id]" class="size-4" aria-hidden="true" />
        <span class="sr-only">{{ c.label }}</span>
      </button>
    </div>

    <select v-model.number="subcategory" class="mx-3 mt-3 h-7 w-[calc(100%-1.5rem)] rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" aria-label="Subcategory" @change="stopCreating()">
      <option v-for="(s, k) in current.subcategories" :key="s.label" :value="k">{{ s.label }}{{ s.objects.length ? "" : " (not built yet)" }}</option>
    </select>

    <section class="mt-3 border-t border-rule">
      <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open.type" @click="open.type = !open.type">
        <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.type ? '' : '-rotate-90'" aria-hidden="true" />
        Object Type
      </button>
      <div v-if="open.type" class="px-3 pb-3">
        <label v-if="objects.length" class="mb-2 flex items-center gap-2" title="Make objects on the surface under the cursor, standing along its normal">
          <input v-model="autoGrid" type="checkbox" class="size-3.5 accent-sodium" />
          AutoGrid
        </label>
        <div v-if="objects.length" class="grid grid-cols-2 gap-1">
          <button
            v-for="type in objects"
            :key="type"
            type="button"
            class="h-7 rounded-[3px] border"
            :class="creating === type ? 'border-sodium bg-sodium/90 font-semibold text-sunken' : 'border-rule bg-raised hover:bg-hover'"
            :aria-pressed="creating === type"
            @click="press(type)"
          >
            {{ objectSpec(type)?.label ?? type }}<span v-if="experimental(type)" class="sr-only"> (experimental)</span>
          </button>
        </div>
        <p v-else class="text-muted">{{ current.subcategories[subcategory]?.label }} aren't built yet.</p>
      </div>
    </section>

    <template v-if="item">
      <section class="border-t border-rule">
        <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open.name" @click="open.name = !open.name">
          <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.name ? '' : '-rotate-90'" aria-hidden="true" />
          Name and Color
        </button>
        <div v-if="open.name" class="flex items-center gap-2 px-3 pb-3">
          <input :key="item.id + item.name" class="h-6 min-w-0 flex-1 rounded-[3px] border border-rule bg-sunken px-2" :value="item.name" aria-label="Object name" @change="rename" @keydown.enter="($event.target as HTMLInputElement).blur()" />
          <input type="color" class="h-6 w-8 cursor-pointer rounded-[3px] border border-rule bg-sunken" :value="item.color" aria-label="Object color" @input="recolor" />
        </div>
      </section>

      <section v-if="base" class="border-t border-rule">
        <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open.parameters" @click="open.parameters = !open.parameters">
          <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.parameters ? '' : '-rotate-90'" aria-hidden="true" />
          Parameters
        </button>
        <!-- A plugin's object type lays out its own settings, here as in Modify. -->
        <div v-if="open.parameters && objectPanels.has(base.spec.type)" class="px-3 pb-4">
          <component :is="objectPanels.get(base.spec.type)" :node-id="item.id" />
        </div>
        <div v-else-if="open.parameters" class="grid gap-1.5 px-3 pb-4">
          <ParameterField
            v-for="p in base.spec.type === 'fogVolume' ? base.spec.parameters.filter((s) => fogSettingShown(base!.params, s.name)) : base.spec.parameters"
            :key="p.name"
            :spec="p"
            :value="base.params[p.name] ?? p.default"
            :scale="scale"
            :node="item.id"
            :disabled="!panelShows(maxPanels.objects[base.spec.type]?.[p.name], (n) => base!.params[n] ?? base!.spec.parameters.find((s) => s.name === n)?.default)"
            @change="updateBase(item.id, p.name, $event as never)"
          />
          <CablePanel v-if="base.spec.type === CABLE" :id="item.id" :key="item.id" />
        </div>
      </section>
    </template>
  </div>
</template>
