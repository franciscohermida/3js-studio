<script setup lang="ts">
// The scene inside the gizmo page's TresCanvas: a camera with three's OrbitControls, a ground grid, two boxes (one
// turned, so the gizmo's own axes show), and the gizmo the page chose on the picked box.
import { useTres } from "@tresjs/core";
import { type Mesh, type Object3D, Raycaster, Vector2 } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { onBeforeUnmount, shallowRef, watch, watchEffect } from "vue";

import MaxGizmo from "../lib/core/MaxGizmo.vue";

const props = defineProps<{ kind: "max" | "three"; mode: "translate" | "rotate" | "scale"; size: number }>();
const emit = defineEmits<{ change: [object: Object3D] }>();

const { camera, renderer, controls, scene, invalidate } = useTres();
const canvas = renderer.domElement as HTMLCanvasElement;
// The camera registers as the template mounts, after this runs.
let orbit: OrbitControls | null = null;
watch(
  camera,
  (cam) => {
    if (!cam || orbit) return;
    orbit = new OrbitControls(cam, canvas);
    orbit.target.set(0.8, 0.4, -0.3);
    orbit.update();
    orbit.addEventListener("change", () => invalidate());
    controls.value = orbit as never;
  },
  { immediate: true },
);
// For scripted checks of the page (development only).
if (import.meta.env.DEV) Object.assign(globalThis, { __gizmoScene: { camera, scene, canvas } });

const picked = shallowRef<Object3D | null>(null);
const boxA = shallowRef<Mesh>();
const boxB = shallowRef<Mesh>();
watch(boxA, (box) => box && !picked.value && ((picked.value = box), emit("change", box)), { immediate: true });

// A click that isn't a drag picks a box (or nothing).
let pressed: { x: number; y: number } | null = null;
canvas.addEventListener("pointerdown", (e) => (pressed = { x: e.clientX, y: e.clientY }));
canvas.addEventListener("pointerup", (e) => {
  // A press the Max gizmo took never reaches the listener above, so it leaves nothing here.
  const from = pressed;
  pressed = null;
  if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 3) return;
  const box = canvas.getBoundingClientRect();
  const ray = { x: ((e.clientX - box.left) / box.width) * 2 - 1, y: -((e.clientY - box.top) / box.height) * 2 + 1 };
  const r = new Raycaster();
  r.setFromCamera(new Vector2(ray.x, ray.y), camera.value!);
  const hit = r.intersectObjects([boxA.value, boxB.value].filter((b) => !!b))[0];
  if (hit || !threeGizmo?.axis) picked.value = hit?.object ?? null;
  if (picked.value) emit("change", picked.value);
  invalidate();
});

// three's own TransformControls, for comparing.
let threeGizmo: TransformControls | null = null;
watchEffect(() => {
  const cam = camera.value;
  if (props.kind !== "three" || !cam) {
    threeGizmo?.getHelper().removeFromParent();
    threeGizmo?.dispose();
    threeGizmo = null;
    return;
  }
  threeGizmo ??= (() => {
    const t = new TransformControls(cam, canvas);
    t.setSpace("local"); // as the Max gizmo draws
    t.addEventListener("change", () => invalidate());
    t.addEventListener("dragging-changed", (e) => orbit && (orbit.enabled = !e.value));
    t.addEventListener("objectChange", () => t.object && emit("change", t.object));
    scene.value.add(t.getHelper());
    return t;
  })();
  if (picked.value) threeGizmo.attach(picked.value);
  else threeGizmo.detach();
  threeGizmo.setMode(props.mode);
  threeGizmo.size = props.size;
  invalidate();
});
onBeforeUnmount(() => {
  threeGizmo?.dispose();
  orbit?.dispose();
});
</script>

<template>
  <TresPerspectiveCamera :position="[4.5, 3.2, 5.5]" />
  <TresAmbientLight :intensity="0.6" />
  <TresDirectionalLight :position="[4, 8, 3]" :intensity="2" />
  <TresGridHelper :args="[20, 20, '#5a6270', '#3a404b']" />
  <TresMesh ref="boxA" :position="[0, 0.5, 0]">
    <TresBoxGeometry />
    <TresMeshStandardMaterial color="#5fc4a8" />
  </TresMesh>
  <TresMesh ref="boxB" :position="[2.4, 0.4, -1]" :rotation="[0, 0.6, 0.3]">
    <TresBoxGeometry :args="[0.8, 0.8, 0.8]" />
    <TresMeshStandardMaterial color="#d48a4a" />
  </TresMesh>
  <MaxGizmo v-if="kind === 'max'" :object="picked" :mode="mode" :size="size" @object-change="emit('change', $event)" />
</template>
