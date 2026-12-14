<script setup lang="ts">
// Customize > 3D Mouse: a 3Dconnexion puck (SpaceNavigator, SpaceMouse) moving the active viewport, and its dials
// (kept in this browser). lib/spaceMouse.ts.
import { AXES, BUTTON_ACTIONS, connectSpaceMouse, device, disconnectSpaceMouse, spaceMouse, spaceMouseOpen } from "../lib/spaceMouse.ts";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

const select = "h-6 w-full rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover";
const row = "grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] items-center gap-x-2";
</script>

<template>
  <ToolWindow v-if="spaceMouseOpen" name="space-mouse" title="3D Mouse" :width="340" @close="spaceMouseOpen = false">
    <div class="space-y-4 p-3">
      <section v-if="!device.supported" class="space-y-1.5">
        <p class="text-muted">This browser can't read a 3D mouse. Chrome and Edge can (WebHID).</p>
      </section>
      <section v-else class="flex items-center gap-2">
        <span class="min-w-0 flex-1 truncate" :class="device.name ? '' : 'text-muted'">{{ device.name || "No 3D mouse connected" }}</span>
        <button
          v-if="!device.name"
          type="button"
          class="h-6 rounded-[3px] bg-sodium/90 px-3 font-semibold text-sunken hover:bg-sodium"
          @click="connectSpaceMouse"
        >
          Connect
        </button>
        <button v-else type="button" class="h-6 rounded-[3px] border border-rule px-3 hover:bg-hover" @click="disconnectSpaceMouse">
          Disconnect
        </button>
      </section>
      <p v-if="device.error" class="text-danger">{{ device.error }}</p>

      <section class="space-y-1.5">
        <label :class="row">
          <span class="text-muted">Navigation</span>
          <select v-model="spaceMouse.mode" :class="select">
            <option value="camera">Camera: fly the view</option>
            <option value="object">Object: move the scene</option>
          </select>
        </label>
        <p class="text-faint">
          Camera flies the eye: push to move, twist to turn, tilt to look up and down. Object
          moves the scene with your hand and turns it about the selection. Top, Front and the other axis views pan and zoom only.
        </p>
      </section>

      <section class="space-y-1.5">
        <div :class="row">
          <span class="text-muted">Speed</span>
          <Spinner v-model="spaceMouse.speed" class="w-20" label="Speed" :min="0.05" :max="20" :step="0.01" />
        </div>
        <div :class="row">
          <span class="text-muted">Turn speed</span>
          <Spinner v-model="spaceMouse.turn" class="w-20" label="Turn speed" :min="0.05" :max="4" :step="0.01" />
        </div>
        <div :class="row">
          <span class="text-muted">Smoothing</span>
          <Spinner v-model="spaceMouse.smooth" class="w-20" label="Smoothing" :min="0" :max="2" :step="0.01" suffix=" s" />
        </div>
        <div class="flex gap-4 pt-1">
          <label class="flex items-center gap-1.5"><input v-model="spaceMouse.moves" type="checkbox" class="size-3.5 accent-sodium" />Moves</label>
          <label class="flex items-center gap-1.5"><input v-model="spaceMouse.turns" type="checkbox" class="size-3.5 accent-sodium" />Turns</label>
        </div>
      </section>

      <section class="space-y-1">
        <div class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-center gap-x-2 text-faint">
          <span>Axis</span><span>Now</span><span>Invert</span>
        </div>
        <div v-for="a in AXES" :key="a.id" class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-center gap-x-2">
          <span class="text-muted">{{ a.label }}</span>
          <span class="relative h-1.5 rounded-full bg-sunken">
            <span
              class="absolute top-0 h-full rounded-full bg-sodium"
              :style="{
                left: `${50 + Math.min(0, device.axes[a.id]) * 50}%`,
                width: `${Math.abs(device.axes[a.id]) * 50}%`,
              }"
            />
            <span class="absolute top-[-2px] left-1/2 h-[10px] w-px bg-rule" />
          </span>
          <input v-model="spaceMouse.invert[a.id]" type="checkbox" class="size-3.5 justify-self-center accent-sodium" :aria-label="`Invert ${a.label}`" />
        </div>
      </section>

      <section class="space-y-1.5">
        <label :class="row">
          <span class="text-muted">Left button</span>
          <select v-model="spaceMouse.buttons.left" :class="select">
            <option v-for="b in BUTTON_ACTIONS" :key="b.id" :value="b.id">{{ b.label }}</option>
          </select>
        </label>
        <label :class="row">
          <span class="text-muted">Right button</span>
          <select v-model="spaceMouse.buttons.right" :class="select">
            <option v-for="b in BUTTON_ACTIONS" :key="b.id" :value="b.id">{{ b.label }}</option>
          </select>
        </label>
      </section>

      <p class="text-faint">
        It moves the active viewport, a camera's view taking the camera with it. 3DxWare also drives a browser as a mouse
        wheel: turn the device off for this browser in 3DxWare's settings, or the wheel zooms the view as well.
      </p>
    </div>
  </ToolWindow>
</template>
