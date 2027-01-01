<script setup lang="ts">
// The Modify panel of an object picked inside a placed scene: what its scene says it is, what was changed of it here and the
// way back, whether it is hidden, and, for a placed scene, what that one offers in turn. Its place is the gizmo's and the
// status bar's.
import { computed, ref } from "vue";

import { placedVersion } from "../lib/generatorTypes.ts";
import { changeInside, differenceKey, differencesOf, heldByInput, hiddenBy, insideHidden, insideOf, plainly, revertInside, splitInside } from "../lib/inside.ts";
import { sceneFileOf } from "../lib/placedPanel.ts";
import { docVersion } from "../lib/studio.ts";
import { transformTick } from "../lib/transform.ts";
import OpenScene from "./OpenScene.vue";
import PlacedScene from "./PlacedScene.vue";
import PutBack from "./PutBack.vue";
import SceneTitle from "./SceneTitle.vue";

const props = defineProps<{ id: string }>();
const at = computed(() => (void docVersion.value, void placedVersion.value, insideOf(props.id)));
const file = computed(() => (at.value ? sceneFileOf(props.id) : null));
const about = computed(() => {
  const { kind, doc, name } = at.value!.exposed;
  // Its kind says nothing more where it is its name again.
  return [kind?.toLowerCase() === name.toLowerCase() ? "" : kind, doc].filter(Boolean).join(": ");
});
const channels = computed(() => (["position", "rotation", "scale", "hidden"] as const).filter((c) => at.value?.change?.[c] !== undefined));
/** An IK handle holds the pose of what it moves: one thing to put back, wherever its parts are kept. */
const posed = computed(() => (void docVersion.value, !!at.value?.node.handle && differencesOf(at.value.placement).some((d) => d.key === differenceKey(at.value!))));
const held = computed(() => (at.value ? (["position", "rotation", "scale", "hidden"] as const).flatMap((c) => plainly(heldByInput(at.value!, c)) ?? []) : []));
const hidden = computed(() => (void transformTick.value, void docVersion.value, !!at.value && insideHidden(at.value)));
const hiddenWith = computed(() => (void docVersion.value, at.value ? hiddenBy(at.value) : null));
const said = ref("");
function attempt(run: () => void) {
  said.value = "";
  try {
    run();
  } catch (error) {
    said.value = plainly(error instanceof Error ? error.message : String(error));
  }
}
const revert = (channel?: string) => revertInside(...splitInside(props.id), channel);
const BUTTON = "h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-40";
</script>

<template>
  <template v-if="at">
    <div class="grid grid-cols-[minmax(0,1fr)] gap-2 px-3 py-3">
      <p v-if="about">{{ about }}</p>
      <p class="text-muted">What you change of it is kept in this scene. Its own scene stays as it is.</p>
      <label class="flex items-center gap-2">
        <input type="checkbox" class="size-3.5 accent-sodium" :checked="hidden" :disabled="!!heldByInput(at, 'hidden') || (hidden && !!hiddenWith)" @change="attempt(() => changeInside(id, { hidden: ($event.target as HTMLInputElement).checked }))" />
        Hidden<span v-if="hidden && hiddenWith" class="text-muted">by {{ hiddenWith }}</span>
      </label>
      <div v-if="channels.length || posed" class="grid">
        <h3 class="text-faint">Changed Here</h3>
        <div v-for="c in channels" :key="c" class="flex items-center justify-between">
          <span class="capitalize">{{ c }}</span>
          <PutBack shown :title="`${c[0]!.toUpperCase()}${c.slice(1)} back as its scene has it`" @press="revert(c)" />
        </div>
        <div v-if="posed" class="flex items-center justify-between">
          <span>Pose</span>
          <PutBack shown title="Everything the handle moves back as its scene has it" @press="revertInside(at.placement, differenceKey(at))" />
        </div>
      </div>
      <button v-if="at.change" type="button" :class="BUTTON" title="Everything of it back as its scene has it, its controls too" @click="revert()">Revert All</button>
      <p v-for="h in held" :key="h" class="text-muted">{{ h }}</p>
      <p v-if="said" class="text-danger" role="alert">{{ said }}</p>
    </div>
    <section v-if="file" class="border-t border-rule px-3 pt-1 pb-4">
      <div class="flex h-8 items-center justify-between gap-2">
        <h3 class="min-w-0 font-semibold"><SceneTitle :file="file" /></h3>
        <OpenScene :file="file" />
      </div>
      <PlacedScene :id="id" class="mt-1" />
    </section>
  </template>
  <p v-else class="px-3 py-3 text-muted">Its scene is still being read, or doesn't offer it any more.</p>
</template>
