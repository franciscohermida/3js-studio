// Editable Spline's operations, the rollouts of SplinePanel.vue: each is one `editSpline` request on what is picked at
// the level, written as the base's shape, or as one more step on an Edit Spline. Attach and Refine wait for a click in
// the views. Fillet, Chamfer and Outline also run live, as Max's: their spinners dragged, or their buttons' drag modes
// (drag up on a vertex, or a spline for Outline, to set the amount), through liveEdit.ts. Convert To Editable Spline keeps
// a stack's end result as a shape in the document.
import { type Id, newId, type SplineData } from "@3js-studio/scene";
import type { PointerTool } from "@3js-studio/viewport";
import { editSpline, type SplineEditStep, type SplineShape } from "@open-formats/three-modifiers";
import * as THREE from "three";
import { ref, watch } from "vue";

import { splineAmounts } from "./levelState.ts";
import { endLive, type LiveEdit, liveEdit, startLive, updateLive } from "./liveEdit.ts";

import { toRows } from "./levels/common.ts";
import { curveOf, engineLevel, knotsOf, segmentsOf, selectionOf } from "./levels/spline.ts";
import { nextName } from "./names.ts";
import { pickingTarget, pickPrompt } from "./picking.ts";
import { actions, deleteNodes, model, sceneView, selected, viewports } from "./studio.ts";
import { pickedPoints, splineFrame, subObject } from "./subobjects.ts";

/** Why the last operation did nothing. */
export const splineNote = ref("");
/** Refine is waiting for a click on a segment. */
export const refining = ref(false);
export const attaching = ref(false);
// A right click or Esc ends picking (tools.ts): the button lets go with it.
watch(pickingTarget, (pick) => {
  if (!pick) attaching.value = false;
});

function writeShape(f: NonNullable<ReturnType<typeof splineFrame>>, step: SplineEditStep, shape: SplineShape, label: string) {
  if (f.modifier === "base") model.set(`object:${f.object}/base/shape`, shape as never, { label });
  else model.set(`modifier:${f.modifier}/params/ops`, [...((f.params.ops as SplineEditStep[] | undefined) ?? []), step] as never, { label });
}

/** One operation on what is picked. `keep` leaves the picks as they are, when it doesn't renumber the parts. */
export function runSplineOp(op: string, label: string, settings: Record<string, unknown> = {}, keep = false): void {
  const f = splineFrame();
  const s = subObject.value;
  if (!f?.shape || !s) return;
  const step: SplineEditStep = { op, level: engineLevel(s.level), selection: selectionOf(f.shape, s.level, pickedPoints.value), ...settings };
  try {
    const result = editSpline(f.shape, step);
    splineNote.value = result.note ?? "";
    model.transact(label, () => {
      writeShape(f, step, result.shape, label);
      if (result.detached?.splines.length) addSplineObject(f.node, result.detached);
    });
    if (!keep) pickedPoints.value = new Set();
  } catch (error) {
    splineNote.value = String((error as Error).message ?? error);
  }
}

/** The operations that run live: an amount dragged, from 0 (Outline's either way, the others outward only). */
export type LiveSplineOp = "fillet" | "chamfer" | "outline";
const LIVE_LABELS: Record<LiveSplineOp, string> = { fillet: "Fillet", chamfer: "Chamfer", outline: "Outline" };
const liveLevel = (op: LiveSplineOp) => (op === "outline" ? "spline" : "knot");
/** Which live operation is running now, so a spinner or a drag knows whether the edit live is its own. */
let liveOp: LiveSplineOp | null = null;

/**
 * Starts a live Fillet, Chamfer or Outline on what is picked (or `picks` in their place), from the shape as it is now;
 * false when nothing is picked at its level.
 */
export function startSplineLive(op: LiveSplineOp, picks: Set<number> = pickedPoints.value): boolean {
  const f = splineFrame();
  const s = subObject.value;
  if (!f?.shape || !s || s.level !== liveLevel(op) || !picks.size) return false;
  const shape = structuredClone(f.shape);
  const steps = (f.params.ops as SplineEditStep[] | undefined) ?? [];
  const selection = selectionOf(shape, s.level, picks);
  const before = new Set(pickedPoints.value);
  type Done = { shape: SplineShape; step: SplineEditStep };
  const edit: LiveEdit<number, Done> = {
    label: LIVE_LABELS[op],
    object: f.object,
    run: (amount) => {
      const step: SplineEditStep = { op, level: engineLevel(s.level), selection, amount };
      try {
        const result = editSpline(shape, step);
        splineNote.value = result.note ?? "";
        return { shape: result.shape, step };
      } catch (error) {
        splineNote.value = String((error as Error).message ?? error);
        return null;
      }
    },
    preview: (done) =>
      f.modifier === "base" ? { object: f.object, modifier: "base", shape: done?.shape ?? shape } : { object: f.object, modifier: f.modifier, steps: done ? [...steps, done.step] : steps },
    write: (done) => writeShape(f, done.step, done.shape, LIVE_LABELS[op]),
    ended: (kept) => {
      liveOp = null;
      // What was picked numbers the parts before the edit: kept, nothing is picked, as after the button.
      pickedPoints.value = kept === false ? before : new Set();
    },
  };
  // The picks are drawn on the shape as it was: they go while it shows the edit.
  pickedPoints.value = new Set();
  if (!startLive(edit, 0)) {
    pickedPoints.value = before;
    return false;
  }
  liveOp = op;
  return true;
}

/** Max's live spinners: a drag of Fillet's, Chamfer's or Outline's spinner runs it live, kept on release. */
export function spinnerStart(op: LiveSplineOp): void {
  startSplineLive(op);
}
/** The spinner moved: the live edit follows; a value typed or stepped (no drag) runs it once. Either way the spinner goes back to 0 after. */
export function spinnerSet(op: LiveSplineOp, amount: number): void {
  if (liveOp === op && liveEdit.value) {
    splineAmounts[op] = amount;
    updateLive(amount);
    return;
  }
  if (amount !== 0) runSplineOp(op, LIVE_LABELS[op], { amount });
  splineAmounts[op] = 0;
}
export function spinnerEnd(op: LiveSplineOp): void {
  if (liveOp === op) endLive(splineAmounts[op] !== 0);
  splineAmounts[op] = 0;
}

/** The drag mode on, by operation: its button stays pressed until it is pressed again, or a right click or Esc. */
export const splineDragMode = ref<LiveSplineOp | null>(null);
/** The vertex (or for Outline the spline) under the pointer, within a few pixels, by its number in the picks. */
function partAt(hit: Parameters<NonNullable<PointerTool["down"]>>[0], op: LiveSplineOp): number | null {
  const f = splineFrame();
  const v = viewports.value;
  if (!f?.shape || !v) return null;
  if (op === "outline") {
    const found = segmentAt(hit, f.shape, f.space);
    return found ? segmentsOf(f.shape)[found.index]!.spline : null;
  }
  const view = v.views[hit.view]!;
  const rect = v.layout().find((l) => l.index === hit.view)!.rect;
  let best: { k: number; d: number } | null = null;
  knotsOf(f.shape).forEach(({ knot }, k) => {
    const q = new THREE.Vector3(...knot.point).applyMatrix4(f.space).project(view.camera);
    const d = Math.hypot(((q.x + 1) / 2) * rect.width - hit.x, ((1 - q.y) / 2) * rect.height - hit.y);
    if (d < 10 && (!best || d < best.d)) best = { k, d };
  });
  return (best as { k: number; d: number } | null)?.k ?? null;
}
/** The drag under way: where it started and the world length of a pixel there, for the amount. */
let dragFrom: { y: number; perPixel: number; amount: number } | null = null;
const dragTool: PointerTool = {
  cursor: "ns-resize",
  down(hit) {
    const op = splineDragMode.value;
    const part = op && partAt(hit, op);
    if (!op || part == null) return;
    // A picked part takes every picked part with it; another is taken alone, as in Max.
    const picks = pickedPoints.value.has(part) ? new Set(pickedPoints.value) : new Set([part]);
    if (startSplineLive(op, picks)) dragFrom = { y: hit.y, perPixel: hit.worldPerPixel, amount: 0 };
  },
  move(hit, pressed) {
    const op = splineDragMode.value;
    if (!pressed || !dragFrom || !op || liveOp !== op) return;
    const amount = (dragFrom.y - hit.y) * dragFrom.perPixel;
    dragFrom.amount = op === "outline" ? amount : Math.max(0, amount);
    updateLive(dragFrom.amount);
  },
  up() {
    if (!dragFrom) return;
    // A click without a drag leaves the shape as it was, and no undo step.
    const kept = dragFrom.amount !== 0;
    dragFrom = null;
    endLive(kept);
  },
  cancel: () => toggleSplineDrag(null),
};
/** Turns an operation's drag mode on (or off, given the one on, or null). */
export function toggleSplineDrag(op: LiveSplineOp | null): void {
  const v = viewports.value;
  if (!v) return;
  if (dragFrom) {
    dragFrom = null;
    endLive(false);
  }
  if (splineDragMode.value) v.removeTool(dragTool);
  splineDragMode.value = op && splineDragMode.value !== op ? op : null;
  if (splineDragMode.value) v.pushTool(dragTool);
}
// Leaving the level, or its object, ends the mode.
watch(subObject, (s) => {
  if (splineDragMode.value && s?.level !== liveLevel(splineDragMode.value)) toggleSplineDrag(null);
});

/** A detached part: its own object where this one stands, with the next free name. */
function addSplineObject(from: Id, shape: SplineShape) {
  const node = model.doc.nodes[from];
  if (!node) return;
  const object = newId();
  model.set(`object:${object}`, { id: object, base: { kind: "spline", shape: shape as SplineData }, modifiers: [] });
  const id = newId();
  const { group: _group, ...rest } = structuredClone(node);
  model.set(`node:${id}`, { ...rest, id, object, name: nextName(node.name) });
}

/** The nearest segment under a click, with where along it. */
function segmentAt(hit: Parameters<NonNullable<PointerTool["down"]>>[0], shape: SplineShape, space: THREE.Matrix4) {
  const v = viewports.value;
  if (!v) return null;
  const view = v.views[hit.view]!;
  const rect = v.layout().find((l) => l.index === hit.view)!.rect;
  const screen = (p: THREE.Vector3) => {
    const q = p.clone().applyMatrix4(space).project(view.camera);
    return new THREE.Vector2(((q.x + 1) / 2) * rect.width, ((1 - q.y) / 2) * rect.height);
  };
  const at = new THREE.Vector2(hit.x, hit.y);
  let best: { index: number; t: number; distance: number } | null = null;
  segmentsOf(shape).forEach((s, index) => {
    const points = curveOf(s.a, s.b).map(screen);
    for (let k = 0; k + 1 < points.length; k++) {
      const [a, b] = [points[k]!, points[k + 1]!];
      const along = b.clone().sub(a);
      const u = Math.min(1, Math.max(0, at.clone().sub(a).dot(along) / (along.lengthSq() || 1)));
      const distance = a.clone().add(along.multiplyScalar(u)).distanceTo(at);
      if (distance < 10 && (!best || distance < best.distance)) best = { index, t: (k + u) / (points.length - 1), distance };
    }
  });
  return best as { index: number; t: number; distance: number } | null;
}

// Max's Refine: each click on a segment adds a vertex there, until a right click.
const refineTool: PointerTool = {
  cursor: "copy",
  down(hit) {
    const f = splineFrame();
    if (!f?.shape) return;
    const found = segmentAt(hit, f.shape, f.space);
    if (!found) return;
    const s = segmentsOf(f.shape)[found.index]!;
    const step: SplineEditStep = { op: "refine", level: "segment", selection: [[s.spline, s.k]], t: found.t };
    writeShape(f, step, editSpline(f.shape, step).shape, "Refine");
    pickedPoints.value = new Set();
  },
  cancel: () => toggleRefine(),
};

export function toggleRefine(): void {
  const v = viewports.value;
  if (!v) return;
  refining.value = !refining.value;
  if (refining.value) v.pushTool(refineTool);
  else v.removeTool(refineTool);
}

/** Max's Attach: each object clicked joins this spline, where it stands, until a right click. */
export function toggleAttach(): void {
  if (attaching.value) {
    pickingTarget.value = null;
    pickPrompt.value = "";
    return;
  }
  attaching.value = true;
  pickPrompt.value = "Attach: click shapes to join them to this one (right click or Esc to stop)";
  pickingTarget.value = (id) => {
    if (!id) return;
    const f = splineFrame();
    const other = model.doc.nodes[id];
    const otherObject = other?.object;
    const stack = otherObject ? sceneView.stackOf(otherObject) : undefined;
    const shape = stack?.shape();
    const space = sceneView.groupOf(id)?.children[0];
    if (!f?.shape || !other || !shape || !space || id === f.node) return;
    space.updateMatrixWorld(true);
    const change = f.space.clone().invert().multiply(space.matrixWorld);
    const selection = knotsOf(shape).map((p) => [p.spline, p.k]);
    const placed = editSpline(shape, { op: "move", level: "vertex", selection, matrix: toRows(change) }).shape;
    const step: SplineEditStep = { op: "attach", shape: placed };
    model.transact("Attach", () => {
      writeShape(f, step, editSpline(f.shape!, step).shape, "Attach");
      deleteNodes([id]);
    });
  };
}

/**
 * Attach from a script (studio.attach): each other shape joins `target` where it stands, as the panel's Attach does,
 * as one step of the Edit Spline on top of its stack (a new one when the top is something else; an Editable Spline
 * with no modifiers takes it into its own shape), and the others are deleted, as Max does. One undo step; why it
 * couldn't, or null.
 */
export function attachShapes(target: Id, others: Id[]): string | null {
  const node = model.doc.nodes[target];
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  const space = sceneView.groupOf(target)?.children[0];
  if (!node || !object || !space || !sceneView.stackOf(object.id)?.shape()) return `${node?.name ?? target} isn't a shape to attach to (or isn't drawn yet: attach in a call after the one that made it).`;
  space.updateMatrixWorld(true);
  const into = space.matrixWorld.clone().invert();
  const steps: SplineEditStep[] = [];
  for (const id of others) {
    const other = model.doc.nodes[id];
    const shape = other?.object ? sceneView.stackOf(other.object)?.shape() : null;
    const at = sceneView.groupOf(id)?.children[0];
    if (!other || !shape || !at || id === target) return `${other?.name ?? id} isn't a shape that can be attached (or isn't drawn yet).`;
    at.updateMatrixWorld(true);
    const change = into.clone().multiply(at.matrixWorld);
    const selection = knotsOf(shape).map((p) => [p.spline, p.k]);
    steps.push({ op: "attach", shape: editSpline(shape, { op: "move", level: "vertex", selection, matrix: toRows(change) }).shape });
  }
  const top = object.modifiers.at(-1);
  const record = top ? model.doc.modifiers[top] : undefined;
  model.transact("Attach", () => {
    if (record?.type === "editspline") model.set(`modifier:${record.id}/params/ops`, [...((record.params.ops as SplineEditStep[] | undefined) ?? []), ...steps] as never);
    else if (!object.modifiers.length && object.base.kind === "spline") {
      let shape = object.base.shape as SplineShape;
      for (const step of steps) shape = editSpline(shape, step).shape;
      model.set(`object:${object.id}/base/shape`, shape as never);
    } else {
      const id = newId();
      model.set(`modifier:${id}`, { id, type: "editspline", params: { ops: steps }, enabled: true } as never);
      model.set(`object:${object.id}/modifiers`, [...object.modifiers, id]);
    }
    deleteNodes(others);
  });
  return null;
}

/** Convert To Editable Spline: each selected object still a shape at the top of its stack, kept as that shape. One undo step. */
export function convertToEditableSpline(): void {
  const shapes = new Map<Id, SplineShape>();
  for (const id of selected.value) {
    const object = model.doc.nodes[id]?.object;
    const shape = object ? sceneView.stackOf(object)?.shape() : null;
    if (object && shape) shapes.set(object, shape);
  }
  if (!shapes.size) return;
  model.transact("Convert to Editable Spline", () => {
    for (const [id, shape] of shapes) {
      const object = model.doc.objects[id]!;
      model.set(`object:${id}/base`, { kind: "spline", shape: shape as SplineData });
      model.set(`object:${id}/imported`, undefined);
      model.set(`object:${id}/modifiers`, []);
      for (const m of object.modifiers) if (!Object.values(model.doc.objects).some((o) => o.modifiers.includes(m))) model.set(`modifier:${m}`, undefined);
    }
  });
}

/** Registers the action; studio.ts calls it once it has loaded (the two import each other). */
export function registerSplineActions(): void {
  actions.register("convert.editableSpline", convertToEditableSpline);
}
