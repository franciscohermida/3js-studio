<script setup lang="ts">
// 3ds Max's transform gizmo for any TresJS scene: put it inside a TresCanvas and give it the object to move. It draws
// with Tres's active camera at a constant size on screen, takes the canvas's pointer, pauses the scene's controls
// (an OrbitControls made with `make-default`) while a handle is held, and says what changed; it never writes anywhere
// but the object. Size is Max's - and = keys' setting, a multiple of the default; the keys themselves are the app's.
//
//   <TresCanvas>
//     <TresPerspectiveCamera :position="[4, 3, 4]" />
//     <OrbitControls make-default />
//     <TresMesh ref="box">...</TresMesh>
//     <MaxGizmo :object="box" mode="rotate" @object-change="save" />
//   </TresCanvas>
import { MaxTransformControls, type GizmoMode } from "@3js-studio/viewport/maxGizmo";
import { useLoop, useTres } from "@tresjs/core";
import { type Object3D, PerspectiveCamera } from "three";
import { onBeforeUnmount, watch, watchEffect } from "vue";

const props = withDefaults(
  defineProps<{
    object: Object3D | null | undefined;
    mode?: GizmoMode;
    size?: number;
    enabled?: boolean;
    /** Snaps as three's TransformControls takes them: metres, radians, and a fraction for scale. */
    translationSnap?: number | null;
    rotationSnap?: number | null;
    scaleSnap?: number | null;
    showX?: boolean;
    showY?: boolean;
    showZ?: boolean;
  }>(),
  { mode: "translate", size: 1, enabled: true, translationSnap: null, rotationSnap: null, scaleSnap: null, showX: true, showY: true, showZ: true },
);
const emit = defineEmits<{
  /** The object moved, turned or scaled under the pointer. */
  objectChange: [object: Object3D];
  /** A handle was taken (the drag's start: save an undo step here). */
  mouseDown: [mode: GizmoMode];
  /** It was let go (the drag's end: commit the edit). */
  mouseUp: [mode: GizmoMode];
}>();

const { scene, camera, renderer, sizes, controls, invalidate } = useTres();
const gizmo = new MaxTransformControls(camera.value ?? new PerspectiveCamera()); // the scene's camera may register after this
scene.value.add(gizmo.getHelper());

watchEffect(() => {
  if (props.object) gizmo.attach(props.object);
  else gizmo.detach();
  gizmo.setMode(props.mode);
  gizmo.size = props.size;
  gizmo.enabled = props.enabled;
  gizmo.translationSnap = props.translationSnap;
  gizmo.rotationSnap = props.rotationSnap;
  gizmo.scaleSnap = props.scaleSnap;
  gizmo.showX = props.showX;
  gizmo.showY = props.showY;
  gizmo.showZ = props.showZ;
  invalidate();
});

const view = () => {
  if (camera.value) gizmo.setView(camera.value, sizes.width.value, sizes.height.value);
};
useLoop().onBeforeRender(view);
watch(camera, view);

gizmo.addEventListener("change", () => invalidate());
gizmo.addEventListener("objectChange", () => props.object && emit("objectChange", props.object));
gizmo.addEventListener("mouseDown", (e) => emit("mouseDown", e.mode));
gizmo.addEventListener("mouseUp", (e) => emit("mouseUp", e.mode));
gizmo.addEventListener("dragging-changed", (e) => {
  const held = controls.value as { enabled?: boolean } | null;
  if (held && "enabled" in held) held.enabled = !e.value;
});

// The pointer in the canvas's normalised coordinates, as the gizmo takes it.
const canvas = renderer.domElement as HTMLCanvasElement;
const at = (e: PointerEvent) => {
  const box = canvas.getBoundingClientRect();
  view();
  return { x: ((e.clientX - box.left) / box.width) * 2 - 1, y: -((e.clientY - box.top) / box.height) * 2 + 1, button: e.button };
};
const down = (e: PointerEvent) => {
  if (!props.enabled || !props.object || e.button !== 0) return;
  gizmo.pointerHover(at(e));
  if (!gizmo.axis) return;
  // The press is the gizmo's: the scene's controls and click handlers don't see it.
  e.stopImmediatePropagation();
  canvas.setPointerCapture(e.pointerId);
  gizmo.pointerDown(at(e));
};
const move = (e: PointerEvent) => (gizmo.dragging ? gizmo.pointerMove(at(e)) : gizmo.pointerHover(at(e)));
const up = (e: PointerEvent) => {
  if (!gizmo.dragging) return;
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  gizmo.pointerUp(at(e));
};
// Capture phase, so a press on a handle is taken before OrbitControls starts orbiting.
canvas.addEventListener("pointerdown", down, { capture: true });
canvas.addEventListener("pointermove", move);
canvas.addEventListener("pointerup", up);
canvas.addEventListener("pointercancel", up);

onBeforeUnmount(() => {
  canvas.removeEventListener("pointerdown", down, { capture: true });
  canvas.removeEventListener("pointermove", move);
  canvas.removeEventListener("pointerup", up);
  canvas.removeEventListener("pointercancel", up);
  gizmo.dispose();
  invalidate();
});

defineExpose({ gizmo });
</script>

<template>
  <slot />
</template>
