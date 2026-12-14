<script setup lang="ts">
// Customize > Units Setup, as Max's: the System Unit (the scene's, saved with it) and the Display Unit (yours, kept in
// this browser). lib/units.ts.
import { displayChoice, setSystemUnit, systemUnit, UNITS, unitsSetupOpen } from "../lib/units.ts";
import ToolWindow from "./ToolWindow.vue";
</script>

<template>
  <ToolWindow v-if="unitsSetupOpen" name="units-setup" title="Units Setup" :width="320" @close="unitsSetupOpen = false">
    <div class="space-y-4 p-3">
      <section class="space-y-1.5">
        <label class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">System Unit</span>
          <select
            class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover"
            :value="systemUnit"
            @change="setSystemUnit(($event.target as HTMLSelectElement).value as never)"
          >
            <option v-for="u in UNITS" :key="u.id" :value="u.id">1 unit = 1 {{ u.one }}</option>
          </select>
        </label>
        <p class="text-faint">The scene's own, saved with it: what one unit is. Changing it changes what the numbers mean, not the numbers, as Max's does. Lights, renders and exports read it.</p>
      </section>
      <section class="space-y-1.5">
        <label class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] items-center gap-x-2">
          <span class="text-muted">Display Unit</span>
          <select v-model="displayChoice" class="h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover">
            <option value="scene">As the scene</option>
            <option v-for="u in UNITS" :key="u.id" :value="u.id">{{ u.label }}</option>
          </select>
        </label>
        <p class="text-faint">Yours, in this browser: how lengths are shown and typed. The scene keeps its own unit.</p>
      </section>
    </div>
  </ToolWindow>
</template>
