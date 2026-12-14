<script setup lang="ts">
import { gizmoStyle } from "../lib/lightLister.ts";
// The viewports inside a TresCanvas: they draw with Tres's renderer and scene, from Tres's loop, so
// TresJS components (<TresMesh>, cientos helpers) live in the same scene as the opened file.
// Tres's pointer events read one camera for the whole canvas; before each event reaches them,
// that camera becomes a stand-in for the view under the pointer.
import { Viewports } from "@3js-studio/viewport";
import { useLoop, useTresContext } from "@tresjs/core";
import type { WebGPURenderer } from "three/webgpu";
import { onBeforeUnmount } from "vue";

import { attachViewports, detachViewports, keymap } from "../lib/studio.ts";
import { pointer } from "../lib/snaps.ts";
import { cursorPoint, trackCursor } from "../lib/transform.ts";

const { scene, renderer, camera } = useTresContext();
const canvas = renderer.instance.domElement as HTMLCanvasElement;
const host = canvas.parentElement!;

const v = new Viewports(host, scene.value, { navigation: keymap.navigation, renderer: renderer.instance as WebGPURenderer, gizmo: gizmoStyle.value });
v.onRequestRender = () => renderer.invalidate();
// Development only: the views, for a browser test to find a gizmo handle on screen and drag it as a person would.
if (import.meta.env.DEV) (globalThis as unknown as { __studioViewports?: Viewports }).__studioViewports = v;
useLoop().render((notify) => {
  v.render();
  notify();
});

for (const standIn of v.pointerCameras) camera.registerCamera(standIn);
const aim = (event: PointerEvent | WheelEvent) => {
  const standIn = v.cameraAt(event);
  if (standIn) camera.setActiveCamera(standIn);
  if (event.type === "pointermove") {
    trackCursor(event as PointerEvent);
    pointer.value = { clientX: event.clientX, clientY: event.clientY };
  }
};
const leave = () => (cursorPoint.value = null);
host.addEventListener("pointerleave", leave);
const EVENTS = ["pointerdown", "pointermove", "pointerup", "wheel"] as const;
// Capture on the canvas's parent runs before the canvas's own listeners, Tres's among them.
for (const type of EVENTS) host.addEventListener(type, aim, { capture: true, passive: true });

attachViewports(v);

onBeforeUnmount(() => {
  for (const type of EVENTS) host.removeEventListener(type, aim, { capture: true });
  host.removeEventListener("pointerleave", leave);
  for (const standIn of v.pointerCameras) camera.deregisterCamera(standIn);
  detachViewports();
});
</script>

<template></template>
