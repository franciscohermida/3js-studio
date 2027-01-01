<script setup lang="ts">
// Max's Object Properties for the selection (Edit menu, quad menu), its General tab: what the
// object is, Hide and Freeze, Display Properties (how the views draw it) and Rendering Control
// (which rays see it in a render); and the renderer's object properties (V-Ray's, which boa-ray reads;
// Max opens them from the quad menu as V-Ray Properties, named here for our renderer) as a second tab.
// Every box is three-state across a mixed selection; a change applies at
// once to every selected object, one undo step (lib/objectProperties.ts).
import { type DisplayFlags, type RenderFlags, type VRayObjectProperties } from "@3js-studio/scene";
import * as THREE from "three";
import { computed } from "vue";

import { propertiesTab, propertyOf, setProperty, setState, stateOf, targets } from "../lib/objectProperties.ts";
import { docVersion, model, sceneView, selected } from "../lib/studio.ts";
import { isCopyWire } from "../lib/sceneView.ts";
import { displayUnit, toDisplay } from "../lib/units.ts";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

// Read again on every edit and selection change (the document isn't reactive itself).
const live = <T,>(read: () => T) =>
  computed(() => {
    void docVersion.value;
    void selected.value;
    return read();
  });
const nodes = live(() => targets());

/** One object's facts (Max's Object Information); a count for several. */
const info = live(() => {
  const list = targets();
  if (list.length !== 1) return null;
  const node = list[0]!;
  // The node's own meshes (not its children, a light's icon or the box a Display as Box picks by).
  const meshes = sceneView.partsOf(node.id).filter((p): p is THREE.Mesh => p instanceof THREE.Mesh && !p.userData.helper && !isCopyWire(p));
  const box = new THREE.Box3();
  for (const m of meshes) box.union(new THREE.Box3().setFromObject(m));
  const size = box.isEmpty() ? null : box.getSize(new THREE.Vector3());
  const triangles = meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : (m.geometry.getAttribute("position")?.count ?? 0)) / 3 * (m instanceof THREE.InstancedMesh ? m.count : 1), 0);
  return {
    name: node.name,
    layer: model.doc.layers[node.layer]?.name ?? "",
    // three's axes back to Max's: width x, length (Max's y) is three's z, height is three's y.
    dimensions: size ? `${[size.x, size.z, size.y].map((v) => Number((v * toDisplay.value).toPrecision(4))).join(" × ")} ${displayUnit.value}` : "",
    triangles: Math.round(triangles),
  };
});

type Row<F> = { key: keyof F & string; label: string; hint?: string };
const DISPLAY: Row<DisplayFlags>[] = [
  { key: "seeThrough", label: "See-Through", hint: "Drawn semi-transparent in the views (Alt+X); renders as it is" },
  { key: "boxMode", label: "Display as Box", hint: "Drawn as its bounding box in the views; renders as itself" },
  { key: "backfaceCull", label: "Backface Cull", hint: "Faces turned away from the view aren't drawn" },
];
const RENDER: Row<RenderFlags>[] = [
  { key: "renderable", label: "Renderable", hint: "Off: left out of renders, though it still shows (and a Boolean operand still cuts)" },
  { key: "visibleToCamera", label: "Visible to Camera", hint: "Off: unseen by the camera, still seen in reflections and still casting shadows" },
  { key: "visibleToReflections", label: "Visible to Reflection/Refraction" },
  { key: "receiveShadows", label: "Receive Shadows", hint: "Kept for V-Ray and Max; boa-ray doesn't use it yet" },
  { key: "castShadows", label: "Cast Shadows" },
];
const VRAY_FLAGS: Row<VRayObjectProperties>[] = [
  { key: "visibleToGI", label: "Visible to GI" },
  { key: "visibleToReflections", label: "Visible to reflections" },
  { key: "visibleToRefractions", label: "Visible to refractions" },
];
const MATTE_FLAGS: Row<VRayObjectProperties>[] = [
  { key: "shadows", label: "Shadows", hint: "Shadows cast onto the matte show in the render" },
  { key: "affectAlpha", label: "Affect alpha", hint: "Those shadows go into the alpha too" },
  { key: "noGIOnOtherMattes", label: "No GI on other mattes" },
];
type Amount = Row<VRayObjectProperties> & { min: number; max: number };
const MATTE_AMOUNTS: Amount[] = [
  { key: "alphaContribution", label: "Alpha contribution", min: -1, max: 1, hint: "1 solid in the alpha, 0 none, -1 a hole in what is behind" },
  { key: "shadowBrightness", label: "Brightness", min: 0, max: 10 },
  { key: "reflectionAmount", label: "Reflection amount", min: 0, max: 1 },
  { key: "refractionAmount", label: "Refraction amount", min: 0, max: 1 },
  { key: "giAmount", label: "GI amount", min: 0, max: 1 },
];

const flags = live(() => ({
  display: Object.fromEntries(DISPLAY.map((r) => [r.key, propertyOf("display", r.key)])),
  render: Object.fromEntries(RENDER.map((r) => [r.key, propertyOf("render", r.key)])),
  vray: Object.fromEntries((Object.keys({ ...Object.fromEntries([...VRAY_FLAGS, ...MATTE_FLAGS, ...MATTE_AMOUNTS].map((r) => [r.key, 1])), matte: 1, generateGI: 1, receiveGI: 1, shadowColor: 1 }) as (keyof VRayObjectProperties)[]).map((k) => [k, propertyOf("vray", k)])),
  hidden: stateOf("hidden"),
  frozen: stateOf("frozen"),
}));
const matte = computed(() => flags.value.vray.matte!.value === true || flags.value.vray.matte!.mixed);
/** A mixed box turns on for all; otherwise it flips. */
const next = (p: { value: unknown; mixed: boolean }) => (p.mixed ? true : !p.value);
const title = computed(() => (nodes.value.length > 1 ? `Object Properties: ${nodes.value.length} objects` : "Object Properties"));
</script>

<template>
  <ToolWindow v-if="propertiesTab" name="object-properties" :title="title" :width="360" @close="propertiesTab = null">
    <div class="flex border-b border-rule px-2 pt-1.5" role="tablist">
      <button
        v-for="t in [{ id: 'general', label: 'General' }, { id: 'vray', label: 'boa-ray' }] as const"
        :key="t.id"
        type="button"
        role="tab"
        :aria-selected="propertiesTab === t.id"
        class="-mb-px rounded-t-[3px] border border-b-0 px-3 py-1"
        :class="propertiesTab === t.id ? 'border-rule bg-panel text-ink' : 'border-transparent text-muted hover:text-ink'"
        @click="propertiesTab = t.id"
      >
        {{ t.label }}
      </button>
    </div>

    <p v-if="!nodes.length" class="p-3 text-muted">Nothing selected. Select objects to see and change their properties.</p>

    <div v-else-if="propertiesTab === 'general'" class="grid gap-3 p-3">
      <section>
        <h3 class="mb-1 text-muted">Object Information</h3>
        <dl v-if="info" class="grid grid-cols-[6rem_minmax(0,1fr)] gap-y-0.5">
          <dt class="text-muted">Name</dt><dd class="truncate">{{ info.name }}</dd>
          <dt class="text-muted">Layer</dt><dd class="truncate">{{ info.layer }}</dd>
          <dt class="text-muted">Dimensions</dt><dd class="tabular-nums">{{ info.dimensions }}</dd>
          <dt class="text-muted">Triangles</dt><dd class="tabular-nums">{{ info.triangles }}</dd>
        </dl>
        <p v-else class="text-muted">{{ nodes.length }} objects selected; each box shows whether they agree.</p>
      </section>

      <section>
        <h3 class="mb-1 text-muted">Interactivity</h3>
        <div class="grid grid-cols-2">
          <label v-for="k in ['hidden', 'frozen'] as const" :key="k" class="flex h-6 items-center gap-2">
            <input type="checkbox" class="size-3.5 accent-sodium" :checked="flags[k].value && !flags[k].mixed" :indeterminate="flags[k].mixed" @change="setState(k, next(flags[k]))" />{{ k === "hidden" ? "Hide" : "Freeze" }}
          </label>
        </div>
      </section>

      <section>
        <h3 class="mb-1 text-muted">Display Properties</h3>
        <label v-for="r in DISPLAY" :key="r.key" class="flex h-6 items-center gap-2" :title="r.hint">
          <input type="checkbox" class="size-3.5 accent-sodium" :checked="!!flags.display[r.key]!.value && !flags.display[r.key]!.mixed" :indeterminate="flags.display[r.key]!.mixed" @change="setProperty('display', r.key, next(flags.display[r.key]!))" />{{ r.label }}
        </label>
      </section>

      <section>
        <h3 class="mb-1 text-muted">Rendering Control</h3>
        <label v-for="r in RENDER" :key="r.key" class="flex h-6 items-center gap-2" :title="r.hint">
          <input type="checkbox" class="size-3.5 accent-sodium" :checked="!!flags.render[r.key]!.value && !flags.render[r.key]!.mixed" :indeterminate="flags.render[r.key]!.mixed" @change="setProperty('render', r.key, next(flags.render[r.key]!))" />{{ r.label }}
        </label>
      </section>
    </div>

    <div v-else class="grid gap-3 p-3">
      <section>
        <h3 class="mb-1 text-muted">Object properties</h3>
        <div class="mb-1 grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-2 gap-y-1">
          <span>Generate GI</span>
          <Spinner label="Generate GI" :model-value="flags.vray.generateGI!.value as number" :min="0" :max="100" :step="0.01" @update:model-value="setProperty('vray', 'generateGI', $event)" />
          <span>Receive GI</span>
          <Spinner label="Receive GI" :model-value="flags.vray.receiveGI!.value as number" :min="0" :max="100" :step="0.01" @update:model-value="setProperty('vray', 'receiveGI', $event)" />
        </div>
        <label v-for="r in VRAY_FLAGS" :key="r.key" class="flex h-6 items-center gap-2" :title="r.hint">
          <input type="checkbox" class="size-3.5 accent-sodium" :checked="!!flags.vray[r.key]!.value && !flags.vray[r.key]!.mixed" :indeterminate="flags.vray[r.key]!.mixed" @change="setProperty('vray', r.key, next(flags.vray[r.key]!) as never)" />{{ r.label }}
        </label>
      </section>

      <section>
        <h3 class="mb-1 text-muted">Matte properties</h3>
        <label class="flex h-6 items-center gap-2" title="Seen as the background behind it, keeping the shadows and reflections set below (a shadow catcher)">
          <input type="checkbox" class="size-3.5 accent-sodium" :checked="flags.vray.matte!.value === true && !flags.vray.matte!.mixed" :indeterminate="flags.vray.matte!.mixed" @change="setProperty('vray', 'matte', next(flags.vray.matte!) as boolean)" />Matte object
        </label>
        <fieldset class="mt-1 grid gap-1 border-0 p-0" :disabled="!matte" :class="matte ? '' : 'opacity-45'">
          <label v-for="r in MATTE_FLAGS" :key="r.key" class="flex h-6 items-center gap-2" :title="r.hint">
            <input type="checkbox" class="size-3.5 accent-sodium" :checked="!!flags.vray[r.key]!.value && !flags.vray[r.key]!.mixed" :indeterminate="flags.vray[r.key]!.mixed" @change="setProperty('vray', r.key, next(flags.vray[r.key]!) as never)" />{{ r.label }}
          </label>
          <label class="flex h-6 items-center gap-2">
            <input type="color" class="h-5 w-8 rounded-[2px] border border-rule bg-sunken" :value="flags.vray.shadowColor!.value as string" @input="setProperty('vray', 'shadowColor', ($event.target as HTMLInputElement).value)" />Shadow colour
          </label>
          <div class="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-2 gap-y-1">
            <template v-for="r in MATTE_AMOUNTS" :key="r.key">
              <span :title="r.hint">{{ r.label }}</span>
              <Spinner :label="r.label" :model-value="flags.vray[r.key]!.value as number" :min="r.min" :max="r.max" :step="0.01" @update:model-value="setProperty('vray', r.key, $event as never)" />
            </template>
          </div>
        </fieldset>
      </section>
      <p class="text-faint">boa-ray renders the matte, its alpha and shadows, and visibility to the camera and to shadows. It takes reflections and GI as one: either off hides the object from both. Visible to refractions, Generate and Receive GI, the matte's reflection, refraction and GI amounts and No GI on other mattes are written for V-Ray only for now.</p>
    </div>
  </ToolWindow>
</template>
