// Editable Poly's drag modes, as Max's: with Extrude, Bevel, Chamfer, Inset or Outline's button down, a drag on a part runs
// the operation on what is picked (or on that part alone, when it isn't picked). Up and down is the amount; Extrude at Vertex,
// Edge and Border also takes its Width from the drag sideways; Bevel's drag is its Height, then the pointer sets its Outline
// until a click. Its other settings (the type, the segments) are the ones last used, and the caddy opens on the amounts of
// the last drag.
//
// The tool is dragMode.ts, shared with the splines' Fillet; the operation is run live by ops.ts, as its caddy runs it.
import type { ToolHit } from "@3js-studio/viewport";
import * as THREE from "three";
import { computed, shallowRef, watch } from "vue";

import { type DragMode, endDragMode, startDragMode } from "../dragMode.ts";
import { updateLive } from "../liveEdit.ts";
import { viewports } from "../studio.ts";
import { isPolyLevel, partsUnder, pickedPoints, polyContext, subObject } from "../subobjects.ts";
import { asShown, showLength } from "../units.ts";
import { type PolyLevel, vertexAt, verticesOf } from "./editPoly.ts";
import { canRun, type PolyOp, startOpLive } from "./ops.ts";
import { paintMode, softEditStage, surfaceAt } from "./softEdit.ts";

/** Each operation's steps: the settings a step sets, from how far the pointer went right and up, and what comes after it. */
type Step = { next?: string; set: (right: number, up: number, level: PolyLevel) => Record<string, number> };
const amount: Step = { set: (_right, up) => ({ amount: Math.max(0, up) }) };
const STEPS: Record<string, Step[]> = {
  extrude: [{ set: (right, up, level) => ({ height: up, ...(level !== "polygon" && { width: Math.abs(right) }) }) }],
  bevel: [
    { next: "let go, then move for the outline", set: (_right, up) => ({ height: up, outline: 0 }) },
    { next: "click to finish", set: (_right, up) => ({ outline: up }) },
  ],
  chamfer: [amount],
  inset: [amount],
  outline: [{ set: (_right, up) => ({ amount: up }) }],
};

/** The operation whose drag mode is on, the amounts of its drag (or its last one), whether that drag is under way, and what comes next in it. */
export const opDrag = shallowRef<{ op: PolyOp; amounts: Record<string, number>; live?: boolean; next?: string } | null>(null);
/** The amounts, named as the caddy names them. */
export const dragAmounts = computed(() => {
  const d = opDrag.value;
  return Object.entries(d?.amounts ?? {}).map(([name, value]) => ({ name, label: d!.op.settings!.find((s) => s.name === name)!.label, value: showLength(value) }));
});
/** What the status bar says while a mode is on. */
export const dragPrompt = computed(() => {
  const d = opDrag.value;
  if (!d) return "";
  if (!d.live) return `${d.op.label}: ${d.op.hint}.`;
  return `${d.op.label}: ${[dragAmounts.value.map((a) => `${a.label} ${a.value}`).join(", "), d.next].filter(Boolean).join("; ")}.`;
});

type Context = NonNullable<ReturnType<typeof polyContext>>;

/** Where a press is on the parts under it, in the world: on the polygon, the nearest point of the edges, or the vertex. */
function pointOn(press: ToolHit, parts: number[], c: Context): THREE.Vector3 {
  const at = (i: number) => vertexAt(c.mesh, i).applyMatrix4(c.space);
  if (c.level === "edge" || c.level === "border") {
    let near = Infinity;
    const best = new THREE.Vector3();
    const on = new THREE.Vector3();
    for (const e of parts) {
      const [a, b] = c.t.edges[e]!;
      const d = press.ray.distanceSqToSegment(at(a), at(b), undefined, on);
      if (d >= near) continue;
      near = d;
      best.copy(on);
    }
    return best;
  }
  const on = c.level === "vertex" ? null : surfaceAt(c.mesh, press.ray.clone().applyMatrix4(c.space.clone().invert()));
  if (on) return on.applyMatrix4(c.space);
  const vertices = [...verticesOf(c.mesh, c.level, new Set(parts))];
  return vertices.reduce((sum, i) => sum.add(at(i)), new THREE.Vector3()).divideScalar(vertices.length);
}

/** The length a pixel covers at a point, as its view shows it now, in the object's own units, which the settings are in. */
function perPixel(hit: ToolHit, at: THREE.Vector3, c: Context): number {
  const scale = Math.cbrt(Math.abs(c.space.determinant())) || 1;
  const v = viewports.value!;
  const camera = v.views[hit.view]!.camera;
  if (!(camera instanceof THREE.PerspectiveCamera)) return hit.worldPerPixel / scale;
  const depth = at.clone().sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3()));
  const height = v.layout().find((l) => l.index === hit.view)!.rect.height;
  return (2 * depth * Math.tan((camera.fov * Math.PI) / 360)) / height / scale;
}

function modeOf(op: PolyOp): DragMode {
  const steps = STEPS[op.op]!;
  /** Which way the drag goes, over what is picked. */
  const cursorAt = (level?: PolyLevel) => (op.op === "extrude" && level !== "polygon" ? "move" : "ns-resize");
  return {
    start(press) {
      const c = polyContext();
      const parts = partsUnder(press.event, false);
      if (!c || !parts?.length) return null;
      // A picked part takes every picked part with it; another is taken alone, as in Max.
      const picks = parts.every((k) => pickedPoints.value.has(k)) ? [...pickedPoints.value] : parts;
      const amounts: Record<string, number> = {};
      // Taken back, its amounts go with it: the caddy opens on those of the last one kept.
      const settings = startOpLive(op, picks, steps[0]!.set(0, 0, c.level), (kept) => (opDrag.value = { op, amounts: kept ? amounts : {} }));
      if (!settings) return null;
      const at = pointOn(press, parts, c);
      return {
        perPixel: (hit) => perPixel(hit, at, c),
        cursor: cursorAt(c.level),
        steps: steps.map((step) => (right, up) => {
          // As the panel shows them, so typing the number shown makes the same mesh.
          for (const [name, value] of Object.entries(step.set(right, up, c.level))) amounts[name] = asShown(value);
          Object.assign(settings, amounts);
          updateLive(settings);
          opDrag.value = { op, amounts: { ...amounts }, live: true, next: step.next };
          return Object.values(amounts).some((v) => v !== 0);
        }),
      };
    },
    cursor(hit) {
      const parts = partsUnder(hit.event, false);
      if (!parts?.length || !parts.every((k) => pickedPoints.value.has(k))) return undefined;
      return cursorAt(polyContext()?.level);
    },
    ended: () => (opDrag.value = null),
  };
}

/** Turns an operation's drag mode on, or off when it is the one on. */
export function toggleOpDrag(op: PolyOp): void {
  if (opDrag.value?.op.op === op.op) return endDragMode();
  const c = polyContext();
  if (!c || !canRun(op.op, c.level)) return;
  softEditStage.value = null;
  paintMode.value = null;
  startDragMode(modeOf(op));
  opDrag.value = { op, amounts: {} };
}

/** Another mode at the level, or a level the operation doesn't run at, ends the mode; studio.ts calls it once it has loaded. */
export function registerOpDrags(): void {
  watch([softEditStage, paintMode], ([edit, paint]) => {
    if (opDrag.value && (edit || paint)) endDragMode();
  });
  watch(subObject, (s, was) => {
    const d = opDrag.value;
    if (d && !(s && s.node === was?.node && s.modifier === was?.modifier && isPolyLevel(s.level) && canRun(d.op.op, s.level))) endDragMode();
  });
}
