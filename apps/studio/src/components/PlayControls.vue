<script setup lang="ts">
// Play Controls: what a scene publishes, to play with over the views as a game would (lib/playControls.ts). Its events, the
// state each part is in, and its inputs; nothing to set up, and nothing here writes the scene but Keep This Pose.
import type { PrimitiveParameter, SceneInput } from "@3js-studio/scene";
import { Pause, Play } from "@lucide/vue";
import { computed } from "vue";

import { dragSays, drawable, registerPlayDrag } from "../lib/playDrag.ts";
import { closePlay, keepPose, playClip, playEvent, playInput, playOn, playOpen, playOpening, playProblem, playQuiet, playState, playView, putBack, registerPlayControls, slides } from "../lib/playControls.ts";
import { model } from "../lib/studio.ts";
import ParameterField from "./ParameterField.vue";
import ToolWindow from "./ToolWindow.vue";

// Here and not as studio.ts registers its parts: what this reads (the runtime, the cooker) would then load before the studio's own.
registerPlayControls();
registerPlayDrag();

const view = computed(() => playView.value);
/** A part with the one slider that is its own, and the inputs left over. */
const parts = computed(() => (view.value?.parts ?? []).map((p) => ({ ...p, own: view.value!.inputs.find((i) => i.input.key === p.slider) })));
const others = computed(() => (view.value?.inputs ?? []).filter((i) => !parts.value.some((p) => p.own === i)));
const specFor = (i: SceneInput): PrimitiveParameter => ({ name: i.key, label: i.label ?? i.key, kind: i.type as "number", default: i.default!, ...(i.options && { choices: i.options }), ...(i.doc && { hint: i.doc }) });
const hint = computed(() => [drawable.value && "Draw a part in the views, and what carries it follows.", view.value?.clicks && "Click a part where the pointer is a hand."].filter(Boolean).join(" "));
const span = (i: SceneInput) => Math.abs(i.max! - i.min!);
/** As many decimals as its steps have, or as tell a hundredth of its range apart. */
const decimals = (i: SceneInput) => (i.step ? (String(i.step).split(".")[1]?.length ?? 0) : Math.max(2 - Math.floor(Math.log10(span(i) || 1)), 0));
const said = (i: SceneInput, v: unknown) => Number(v).toFixed(Math.min(decimals(i), 4));
const name = computed(() => {
  const node = playOpening.value?.node ?? view.value?.node;
  return node ? (model.doc.nodes[node]?.name ?? "") : "";
});
/** Over the lower end of the command panel, so the views stay clear: what is played is what is looked at. */
const at = { x: Math.max(window.innerWidth - 284, 0), y: Math.max(window.innerHeight - 484, 80) };
const BUTTON = "h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";
</script>

<template>
  <ToolWindow v-if="playOpen" name="play-controls" title="Play Controls" :width="280" :at="at" folds :quiet="playQuiet" @close="closePlay">
    <template #title>
      <span v-if="name" class="min-w-0 truncate text-muted" :title="name">{{ name }}</span>
    </template>
    <p v-if="playProblem" class="p-3 text-danger" role="alert">{{ playProblem }}</p>
    <p v-else-if="!view" class="p-3 text-muted" role="status">Reading what it publishes…</p>
    <div v-else class="grid gap-2.5 p-3">
      <div v-if="view.events.length" class="flex flex-wrap gap-1">
        <button v-for="e in view.events" :key="e.key" type="button" :class="BUTTON" class="max-w-full min-w-0 flex-auto truncate" :disabled="!e.can" :title="e.can ? e.doc : 'It does nothing in the states its parts are in'" @click="playEvent(e.key)">{{ e.label }}</button>
      </div>
      <div v-if="parts.length" class="grid gap-2">
        <div v-for="p in parts" :key="p.key" class="grid grid-cols-[minmax(0,6.25rem)_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5" :title="p.doc">
          <span class="break-words text-muted">{{ p.label }}</span>
          <div class="flex min-h-6 flex-wrap overflow-hidden rounded-[3px] border border-rule" role="radiogroup" :aria-label="p.label">
            <button
              v-for="s in p.states"
              :key="s.name"
              type="button"
              role="radio"
              class="min-w-0 flex-1 truncate px-1"
              :class="p.at === s.name ? 'bg-sodium/90 font-semibold text-sunken' : p.to === s.name ? 'bg-sodium/25' : 'bg-sunken hover:bg-hover'"
              :aria-checked="p.at === s.name"
              :title="s.doc ?? s.name"
              @click="playState(p.key, s.name)"
            >
              {{ s.name }}
            </button>
          </div>
          <template v-if="p.own">
            <span class="text-right tabular-nums text-muted">{{ said(p.own.input, p.own.value) }}</span>
            <input type="range" class="block h-4 w-full accent-sodium" :aria-label="p.own.input.label ?? p.own.input.key" :title="p.own.input.doc ?? p.own.input.label ?? p.own.input.key" :min="p.own.input.min" :max="p.own.input.max" :step="p.own.input.step ?? 'any'" :value="p.own.value as number" @input="playInput(p.own.input.key, ($event.target as HTMLInputElement).valueAsNumber)" />
            <p v-if="p.own.silent" class="col-span-2 text-faint">Nothing to see here: {{ p.own.silent }}.</p>
          </template>
        </div>
      </div>
      <div v-if="others.length" class="grid gap-1">
        <template v-for="i in others" :key="i.input.key">
          <label v-if="slides(i.input)" class="grid min-h-6 grid-cols-[minmax(0,6.25rem)_minmax(0,1fr)_2.25rem] items-center gap-x-2" :title="i.input.doc">
            <span class="break-words text-muted">{{ i.input.label ?? i.input.key }}</span>
            <input type="range" class="w-full accent-sodium" :min="i.input.min" :max="i.input.max" :step="i.input.step ?? 'any'" :value="i.value as number" @input="playInput(i.input.key, ($event.target as HTMLInputElement).valueAsNumber)" />
            <span class="text-right tabular-nums">{{ said(i.input, i.value) }}</span>
          </label>
          <ParameterField v-else :spec="specFor(i.input)" :value="i.value" :scale="1" @change="playInput(i.input.key, $event)" />
          <p v-if="i.silent" class="text-faint">Nothing to see here: {{ i.silent }}.</p>
        </template>
      </div>
      <div v-if="view.clips.length" class="grid gap-1">
        <button v-for="c in view.clips" :key="c.name" type="button" :class="BUTTON" class="flex min-w-0 items-center gap-1.5" :aria-pressed="c.playing" @click="playClip(c.name)">
          <component :is="c.playing ? Pause : Play" class="size-3 shrink-0" aria-hidden="true" /><span class="truncate">{{ c.name }}</span>
        </button>
      </div>
    </div>
    <p v-if="view && (drawable || view.clicks)" class="min-h-7 px-3 pb-2 text-muted" aria-live="polite">{{ dragSays || hint }}</p>
    <template v-if="view" #footer>
      <button v-if="view.held" type="button" :class="BUTTON" class="mr-auto" title="Held at a moment on its way" @click="playOn">Go On</button>
      <button type="button" :class="BUTTON" :disabled="!view.changed" title="Everything as the scene has it" @click="putBack">Put Back</button>
      <button type="button" :class="BUTTON" :disabled="!view.keeps" title="Writes this pose into the scene: one step to undo. The rest of what is played here changes nothing." @click="keepPose()">Keep This Pose</button>
    </template>
  </ToolWindow>
</template>
