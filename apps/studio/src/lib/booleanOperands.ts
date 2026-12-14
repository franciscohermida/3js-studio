// A Boolean's operands in the views, as Max 2024 on shows them: the Display rollout's Results,
// Operands or Selected Operands (Max's default), each drawn as a wire with a light shading in its
// operation's colour (Wire & Shaded, Max's default mode), and an operand picked in the Operands list
// moved, turned and scaled with the transform tools while the Boolean's row is selected, the result
// following every frame of the drag as Max's interactive update does. The operand is a node of the
// scene (booleans.ts), usually hidden: the drag writes its transform, which the Boolean reads.
import { LAYER } from "@3js-studio/viewport";
import type { Id, Transform } from "@3js-studio/scene";
import * as THREE from "three";
import { ref, watch } from "vue";

import { BOOLEAN_OPERATIONS, type BooleanOperand } from "./booleans.ts";
import { snapProxy } from "./snaps.ts";
import { docVersion, model, sceneView, selected, selectedRow, tool, viewports, world } from "./studio.ts";
import { attachGizmo, frameFor, setOperandGizmo, transformTick } from "./transform.ts";

/** What the views show of a Boolean's operands while its row is selected (Max's Display Selection). */
export type OperandDisplay = "results" | "operands" | "selected";
export const operandDisplay = ref<OperandDisplay>("selected");
/** The operand picked in the Operands list, by its Boolean modifier and node. */
export const selectedOperand = ref<{ modifier: Id; id: Id } | null>(null);

/** The Boolean whose row is selected in the stack, on the one selected node. */
function activeBoolean(): { node: Id; modifier: Id } | null {
  if (selected.value.length !== 1) return null;
  const node = selected.value[0]!;
  const object = model.doc.objects[model.doc.nodes[node]?.object ?? ""];
  if (!object) return null;
  const row = selectedRow.value.get(node) ?? 0;
  const modifier = object.modifiers[object.modifiers.length - 1 - row];
  return modifier && model.doc.modifiers[modifier]?.type === "boolean" ? { node, modifier } : null;
}
const operandsOf = (modifier: Id) => (model.doc.modifiers[modifier]?.params.operands as BooleanOperand[] | undefined) ?? [];

/** The operand the gizmo moves: the one picked in the list, while its Boolean's row is selected and it still stands. */
function movingOperand(): Id | null {
  const active = activeBoolean();
  const s = selectedOperand.value;
  if (!active || !s || s.modifier !== active.modifier) return null;
  return operandsOf(s.modifier).some((o) => o.id === s.id) && model.doc.nodes[s.id] ? s.id : null;
}

export function selectOperand(modifier: Id, id: Id): void {
  const s = selectedOperand.value;
  selectedOperand.value = s?.modifier === modifier && s.id === id ? null : { modifier, id };
}

const overlay = new THREE.Group();
overlay.name = "boolean operands";
const proxy = new THREE.Object3D();
proxy.name = "operand gizmo";
let added = false;

/** Draws the operands the Display setting shows, in their operations' colours. */
function draw(): void {
  if (!added) {
    world.add(overlay, proxy);
    added = true;
  }
  for (const child of [...overlay.children]) {
    overlay.remove(child);
    // The geometry is the scene view's (shared); only the materials are this overlay's.
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) (child.material as THREE.Material).dispose();
  }
  const active = activeBoolean();
  if (active && operandDisplay.value !== "results") {
    const picked = movingOperand();
    world.updateMatrixWorld(true);
    const toWorld = world.matrixWorld.clone().invert();
    for (const operand of operandsOf(active.modifier)) {
      if (operandDisplay.value === "selected" && operand.id !== picked) continue;
      const color = BOOLEAN_OPERATIONS.find((o) => o.id === operand.operation)?.color ?? "#ffffff";
      const [surface, edges] = sceneView.partsOf(operand.id);
      if (!(surface instanceof THREE.Mesh) || !(edges instanceof THREE.LineSegments)) continue;
      const strong = operand.id === picked;
      // Readable rather than a tangle: the shading writes depth, so the operand's own far side drops
      // out; the edges in front of everything are drawn solid in a lighter tint of the colour, and
      // the ones behind (inside the result, the operand's back) faintly, through it.
      const light = new THREE.Color(color).lerp(new THREE.Color("#ffffff"), 0.35);
      const shade = new THREE.Mesh(surface.geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: strong ? 0.18 : 0.1, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      const front = new THREE.LineSegments(edges.geometry, new THREE.LineBasicMaterial({ color: light, transparent: true, opacity: strong ? 1 : 0.7 }));
      const behind = new THREE.LineSegments(edges.geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity: strong ? 0.22 : 0.12, depthTest: false }));
      for (const [o, from, order] of [[shade, surface, 150], [behind, edges, 151], [front, edges, 152]] as const) {
        o.matrixAutoUpdate = false;
        o.matrix.copy(toWorld).multiply(from.matrixWorld);
        o.layers.set(LAYER.overlay);
        o.renderOrder = order;
        o.raycast = () => {};
        overlay.add(o);
      }
    }
  }
  viewports.value?.requestRender();
}

let editing = false;
let start: { proxy: THREE.Matrix4; operand: THREE.Matrix4 } | null = null;

/** With an operand picked under a selected Boolean row, the gizmo goes on it; true when it takes the gizmo. */
export function attachOperandGizmo(): boolean {
  const v = viewports.value;
  const id = movingOperand();
  if (!v || !id) return false;
  // Mid-drag the gizmo stays where the drag has it (each write attaches it again).
  if (editing) return true;
  const group = sceneView.groupOf(id);
  const mode = tool.value === "select" ? null : tool.value;
  // None while a tool waits for a click in the views (Add Operands' pick among them).
  if (!group || !mode || v.pointerTool) {
    v.setTransform(null, null);
    return true;
  }
  group.updateMatrixWorld(true);
  proxy.position.copy(group.getWorldPosition(new THREE.Vector3()));
  if (proxy.parent) proxy.position.applyMatrix4(proxy.parent.matrixWorld.clone().invert());
  // The operand's own axes in Local and Parent, as Max's gizmo on a picked operand.
  proxy.quaternion.copy(frameFor(null, id));
  proxy.scale.set(1, 1, 1);
  proxy.updateMatrixWorld(true);
  start = { proxy: proxy.matrixWorld.clone(), operand: group.matrixWorld.clone() };
  v.setTransform(mode, proxy);
  return true;
}

/** Moves the picked operand by the gizmo, writing its transform each frame (one undo step); true when it took the drag. */
export function followOperand(phase: "change" | "end"): boolean {
  const id = movingOperand();
  if (!id && !editing) return false;
  if (phase === "end") {
    if (editing) model.commit();
    editing = false;
    attachOperandGizmo();
    return true;
  }
  const group = id ? sceneView.groupOf(id) : undefined;
  if (!id || !group || !start) return true;
  const controls = viewports.value?.gizmo.controls;
  if (controls?.mode === "translate") snapProxy(proxy, controls.axis);
  proxy.updateMatrixWorld(true);
  if (!editing) {
    if (model.inProgress) return true;
    model.begin(controls?.mode === "rotate" ? "Rotate Operand" : controls?.mode === "scale" ? "Scale Operand" : "Move Operand");
    editing = true;
  }
  const worldNow = proxy.matrixWorld.clone().multiply(start.proxy.clone().invert()).multiply(start.operand);
  const local = group.parent ? group.parent.matrixWorld.clone().invert().multiply(worldNow) : worldNow;
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  local.decompose(p, q, s);
  const transform: Transform = { position: p.toArray(), rotation: q.toArray() as Transform["rotation"], scale: s.toArray() };
  model.set(`node:${id}/transform`, transform);
  transformTick.value++;
  return true;
}

/** Follows the document, the selection and the stack row; studio.ts calls it once it has loaded (the two import each other). */
export function initBooleanOperands(): void {
  watch([docVersion, selected, selectedRow, selectedOperand, operandDisplay], () => draw());
  // Another selection drops the pick, so selecting the object again moves the object, not a hidden operand.
  watch(selected, () => (selectedOperand.value = null));
  // Picking or dropping an operand moves the gizmo onto it or back to the object.
  watch([selectedOperand, selected, selectedRow], () => editing || attachGizmo());
  setOperandGizmo(attachOperandGizmo);
}
