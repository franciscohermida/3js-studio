<script setup lang="ts">
// Max's buttons at the main toolbar's right end: the Slate Material Editor, then the render buttons:
// Rendered Frame Window, Render Production and ActiveShade (V-Ray's IPR), each lit while in use.
import { chordFor } from "@3js-studio/behaviour";
import { AppWindow, Aperture, Palette, Settings, Sparkles } from "@lucide/vue";

import { editorOpen } from "../lib/materials/editor.ts";
import { tracedView } from "../lib/render/activeShade.ts";
import { mode, setupOpen, windowOpen } from "../lib/render/render.ts";
import { farText, underWay } from "../lib/program/queue.ts";
import { actions, keymap } from "../lib/studio.ts";

const key = (action: string) => chordFor(keymap, action);
const button = (on: boolean) =>
  on ? "bg-sodium/90 text-sunken" : "text-muted hover:bg-hover hover:text-ink";
</script>

<template>
  <div class="flex items-center gap-0.5">
    <button
      type="button"
      class="grid size-7 place-items-center rounded-[3px]"
      :class="button(editorOpen)"
      :aria-pressed="editorOpen"
      :title="`Slate Material Editor (${key('material.editor')})`"
      @click="actions.run('material.editor')"
    >
      <Palette class="size-4" aria-hidden="true" /><span class="sr-only"
        >Slate Material Editor</span
      >
    </button>
    <button
      type="button"
      class="grid size-7 place-items-center rounded-[3px]"
      :class="button(setupOpen)"
      :aria-pressed="setupOpen"
      :title="`Render Setup (${key('render.setup')})`"
      @click="actions.run('render.setup')"
    >
      <Settings class="size-4" aria-hidden="true" /><span class="sr-only">Render Setup</span>
    </button>
    <button
      type="button"
      class="relative grid size-7 place-items-center rounded-[3px]"
      :class="button(windowOpen)"
      :aria-pressed="windowOpen"
      :title="underWay.length ? `Rendered Frame Window: the local program renders ${underWay.map((j) => `${j.name}, ${farText(j)}`).join('; ')}` : 'Rendered Frame Window'"
      @click="actions.run('render.window')"
    >
      <AppWindow class="size-4" aria-hidden="true" /><span v-if="underWay.length" class="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-sodium" aria-hidden="true" /><span class="sr-only"
        >Rendered Frame Window</span
      >
    </button>
    <button
      type="button"
      class="grid size-7 place-items-center rounded-[3px]"
      :class="button(mode === 'production')"
      :title="`Render Production (${key('render.production')})`"
      @click="actions.run('render.production')"
    >
      <Aperture class="size-4" aria-hidden="true" /><span class="sr-only">Render Production</span>
    </button>
    <button
      type="button"
      class="grid size-7 place-items-center rounded-[3px]"
      :class="button(mode === 'activeShade' || tracedView !== null)"
      :aria-pressed="mode === 'activeShade' || tracedView !== null"
      title="ActiveShade: renders while you work"
      @click="actions.run('render.activeShade')"
    >
      <Sparkles class="size-4" aria-hidden="true" /><span class="sr-only">ActiveShade</span>
    </button>
  </div>
</template>
