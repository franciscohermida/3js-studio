<script setup lang="ts">
// Hierarchy > IK, as Max has it: Sliding Joints and Rotational Joints (JointRollout.vue), then IK Handle: made for the end of
// an arm, and which of the joints that carry it one moves.
import { computed } from "vue";

import { handleReads, handleSet, setHandle } from "../lib/ikHandles.ts";
import { isInside } from "../lib/inside.ts";
import { actions, docVersion, selectedItems } from "../lib/studio.ts";
import JointRollout from "./JointRollout.vue";
import Rollout from "./Rollout.vue";

/** The one object selected, of this scene: a handle is set where it is. */
const id = computed(() => (selectedItems.value.length === 1 && !isInside(selectedItems.value[0]!.id) ? selectedItems.value[0]!.id : undefined));
const handled = computed(() => (selectedItems.value.length === 1 ? selectedItems.value[0]!.id : ""));
const inside = computed(() => isInside(handled.value));
const handle = computed(() => (void docVersion.value, handleSet(handled.value)));
const reads = computed(() => (void docVersion.value, handled.value ? handleReads(handled.value) : null));
/** The chain ended at the joint `k` up from the handle; at the top one, it is all of them, however many come to be. */
const endChain = (k: number) => setHandle(handled.value, { kind: "ik", ...(k < reads.value!.all.length - 1 && { joints: k + 1 }) });
const BUTTON = "h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";
</script>

<template>
  <JointRollout kind="slide" />
  <JointRollout kind="turn" />
  <Rollout title="IK Handle">
    <div class="grid gap-2">
      <template v-if="handle && reads">
        <p>{{ reads.says }}</p>
        <div class="grid gap-0.5" role="group" aria-label="Joints it moves">
          <span class="text-muted">Joints, from the handle up</span>
          <button
            v-for="(j, k) in reads.all"
            :key="j.id"
            type="button"
            class="flex h-6 items-center gap-2 rounded-[3px] px-1.5 text-left hover:bg-hover"
            :class="j.moves ? '' : 'text-faint line-through'"
            :aria-pressed="j.moves"
            :disabled="inside"
            :title="inside ? 'Set in the scene it is in' : `The chain ends with ${j.name}: what is above it stays`"
            @click="endChain(k)"
          >
            <span class="size-1.5 shrink-0 rounded-full" :class="j.moves ? 'bg-sodium' : 'bg-rule'" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate">{{ j.name }}</span>
            <span v-if="j.aims" class="text-muted">aims</span>
          </button>
        </div>
        <button v-if="!inside" type="button" :class="BUTTON" title="The object stays, moved like any other" @click="setHandle(id!, undefined)">No Longer a Handle</button>
      </template>
      <template v-else-if="handle">
        <p class="text-muted">Nothing that carries it has a joint that can move, so it moves as any object: link it under the part it should pull.</p>
        <button v-if="!inside" type="button" :class="BUTTON" @click="setHandle(id!, undefined)">No Longer a Handle</button>
      </template>
      <template v-else-if="reads && !inside">
        <p class="text-muted">Carried by {{ reads.all.map((j) => j.name).join(", ") }}.</p>
        <button type="button" :class="BUTTON" title="An object at the end of the arm to move it by, with the ordinary Move and Rotate" @click="actions.run('ik.createHandle')">Create IK Handle</button>
        <button type="button" :class="BUTTON" title="No new object: this one, moved, brings along what carries it (a lamp's own light)" @click="setHandle(id!, { kind: 'ik' })">Make This Object the Handle</button>
      </template>
      <p v-else class="text-muted">Select the part at the end of an arm whose parts have joints, to make a handle that moves it.</p>
    </div>
  </Rollout>
</template>
