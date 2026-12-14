// Editable Spline's and Edit Spline's levels: Vertex, Segment and Spline. Shift+drag with Move extrudes what is picked (the
// moved part joined to where it was, as Max's Connect Copy), a closed spline's segments by Smart Extrude, which joins or cuts
// the area they sweep; Ctrl+Shift+drag, or Shift+drag at Spline, copies them alone. A level's picks are indices into a flat
// list of its parts, in the shape's order; at Vertex, the handles of a picked Bezier vertex are parts too, numbered
// after the vertices, and a handle picked alone moves by itself. Moves are the engine's own (`editSpline`), written
// as the row's shape, or as one more step on an Edit Spline.
import { LAYER, makeDots } from "@3js-studio/viewport";
import { editSpline, type SplineEditStep, type SplineKnot, type SplineLevel, type SplineShape } from "@open-formats/three-modifiers";
import * as THREE from "three";
import { ref } from "vue";

import type { SubLevel } from "../levelState.ts";
import { type Frame, type LevelHandler, line, toRows, type Vec3 } from "./common.ts";

const RED: [number, number, number] = [1, 0.25, 0.2];
const WHITE: [number, number, number] = [0.92, 0.92, 0.92];
const YELLOW: [number, number, number] = [0.94, 0.83, 0.37];
const GREEN: [number, number, number] = [0.3, 0.85, 0.4];
const TICK: [number, number, number] = [0.72, 0.74, 0.78];

export const isSplineLevel = (level: SubLevel | undefined): boolean => level === "knot" || level === "segment" || level === "spline";
export const engineLevel = (level: SubLevel): SplineLevel => (level === "knot" ? "vertex" : level === "segment" ? "segment" : "spline");

const v3 = (p: Vec3) => new THREE.Vector3(...p);

/** Every knot, in order: a pick at Vertex is an index into this. */
export function knotsOf(shape: SplineShape) {
  return shape.splines.flatMap((s, spline) => s.knots.map((knot, k) => ({ spline, k, knot })));
}

/** Every segment, in order: a pick at Segment is an index into this. */
export function segmentsOf(shape: SplineShape) {
  return shape.splines.flatMap((s, spline) => {
    const n = s.knots.length;
    return Array.from({ length: s.closed ? n : Math.max(0, n - 1) }, (_, k) => ({ spline, k, a: s.knots[k]!, b: s.knots[(k + 1) % n]! }));
  });
}

const SAMPLES = 16;
/** A segment as points evenly along its parameter, so a point's place in the list gives its `t`. */
export function curveOf(a: SplineKnot, b: SplineKnot): THREE.Vector3[] {
  const [p0, p3] = [v3(a.point), v3(b.point)];
  if (a.line || !a.out || !b.in) return [p0, p3];
  const curve = new THREE.CubicBezierCurve3(p0, v3(a.out), v3(b.in), p3);
  return curve.getPoints(SAMPLES);
}

/** What a level's picks name, as `editSpline` takes them: pairs at Vertex and Segment, spline numbers at Spline. */
export function selectionOf(shape: SplineShape, level: SubLevel, picked: Set<number>): unknown[] {
  if (level === "spline") return [...picked].filter((s) => s < shape.splines.length).sort((a, b) => a - b);
  const parts = level === "knot" ? knotsOf(shape) : segmentsOf(shape);
  return [...picked].filter((k) => k < parts.length).sort((a, b) => a - b).map((k) => [parts[k]!.spline, parts[k]!.k]);
}

/** A handle's number in the picks: after the vertices, two for each. */
const handleIndex = (count: number, knot: number, side: "in" | "out") => count + 2 * knot + (side === "out" ? 1 : 0);
const handleOf = (count: number, index: number) => (index < count ? null : { knot: (index - count) >> 1, side: (index - count) & 1 ? ("out" as const) : ("in" as const) });
const hasHandles = (knot: SplineKnot) => knot.kind === "bezier" || knot.kind === "bezierCorner";

/** The vertices whose handles show: those picked, and that of a handle picked. */
function showingHandles(count: number, picked: Set<number>): Set<number> {
  return new Set([...picked].map((k) => handleOf(count, k)?.knot ?? k));
}

/** The knots a level's picks move, as pairs. */
function movedKnots(shape: SplineShape, level: SubLevel, picked: Set<number>): [number, number][] {
  if (level === "knot") {
    const knots = knotsOf(shape);
    return [...picked].filter((k) => k < knots.length).map((k) => [knots[k]!.spline, knots[k]!.k]);
  }
  if (level === "segment") {
    const segments = segmentsOf(shape);
    return [...picked].filter((k) => k < segments.length).flatMap((k) => {
      const s = segments[k]!;
      const n = shape.splines[s.spline]!.knots.length;
      return [[s.spline, s.k], [s.spline, (s.k + 1) % n]] as [number, number][];
    });
  }
  return [...picked].flatMap((s) => (shape.splines[s]?.knots ?? []).map((_, k) => [s, k] as [number, number]));
}

/** The knots that stay put while a level's picks move, in world space: what the moving ones snap to (Max's Vertex snap). */
export function fixedKnots(f: Frame, level: SubLevel, picked: Set<number>): THREE.Vector3[] {
  if (!f.shape) return [];
  const moved = new Set(movedKnots(f.shape, level, picked).map(([spline, k]) => `${spline}:${k}`));
  return knotsOf(f.shape)
    .filter(({ spline, k }) => !moved.has(`${spline}:${k}`))
    .map(({ knot }) => new THREE.Vector3(...knot.point).applyMatrix4(f.space));
}

/**
 * What is picked after a Shift+drag: the copies, which stand where the picked parts were moved to, as Max leaves them
 * picked. Found by place, since an edit numbers the parts anew.
 */
export function picksAfterCopy(before: SplineShape, after: SplineShape, level: SubLevel, picked: Set<number>, change: THREE.Matrix4): Set<number> {
  const box = new THREE.Box3();
  for (const p of knotsOf(after)) box.expandByPoint(v3(p.knot.point));
  const reach = Math.max(box.getSize(new THREE.Vector3()).length() * 1e-4, 1e-6);
  const near = (a: THREE.Vector3, b: Vec3) => a.distanceTo(v3(b)) <= reach;
  const out = new Set<number>();
  if (level === "knot") {
    const targets = knotsOf(before).filter((_, k) => picked.has(k)).map((p) => v3(p.knot.point).applyMatrix4(change));
    knotsOf(after).forEach((p, k) => targets.some((t) => near(t, p.knot.point)) && out.add(k));
  } else if (level === "segment") {
    const targets = segmentsOf(before).filter((_, k) => picked.has(k)).map((s) => [v3(s.a.point).applyMatrix4(change), v3(s.b.point).applyMatrix4(change)] as const);
    segmentsOf(after).forEach((s, k) => targets.some(([a, b]) => (near(a, s.a.point) && near(b, s.b.point)) || (near(b, s.a.point) && near(a, s.b.point))) && out.add(k));
  } else {
    const targets = before.splines.filter((_, k) => picked.has(k)).map((s) => s.knots.map((k) => v3(k.point).applyMatrix4(change)));
    after.splines.forEach((s, k) => targets.some((t) => t.length === s.knots.length && t.every((p, j) => near(p, s.knots[j]!.point))) && out.add(k));
  }
  return out;
}

/** Writes an edit of the shape: the row's own shape, or one more step on an Edit Spline. */
/** Why the last drag did less than it might have (Smart Extrude's splines overlap), for the panel; empty when it didn't. */
export const dragNote = ref("");

function write(start: Frame, step: SplineEditStep, set: (key: string, value: unknown) => void) {
  const result = editSpline(start.shape!, step);
  dragNote.value = result.note ?? "";
  if (start.type === "spline") set("shape", result.shape);
  else set("ops", [...((start.params.ops as SplineEditStep[] | undefined) ?? []), step]);
}

export const splineLevels: LevelHandler = {
  types: ["spline", "editspline"],
  levels: [
    { id: "knot", label: "Vertex", editable: true },
    { id: "segment", label: "Segment", editable: true },
    { id: "spline", label: "Spline", editable: true },
  ],
  frame: (_params, below) => ({ min: below.min.clone(), max: below.max.clone(), gizmo: new THREE.Matrix4() }),
  draw(f, level, picked, add, toWorld) {
    const shape = f.shape;
    if (!shape || !isSplineLevel(level ?? undefined)) return;
    if (level === "knot") {
      const knots = knotsOf(shape);
      const colors = knots.flatMap((p, k) => (picked.has(k) ? RED : p.k === 0 ? YELLOW : WHITE));
      const dots = makeDots(knots.map((p) => toWorld(v3(p.knot.point))), colors, 7, LAYER.overlay, false);
      dots.renderOrder = 160;
      add(dots);
      const handles: THREE.Vector3[] = [];
      const lines: THREE.Vector3[] = [];
      const handleColors: number[] = [];
      for (const k of showingHandles(knots.length, picked)) {
        const knot = knots[k]?.knot;
        if (!knot || !hasHandles(knot)) continue;
        for (const side of ["in", "out"] as const) {
          const h = knot[side];
          if (!h) continue;
          const at = toWorld(v3(h));
          handles.push(at);
          lines.push(toWorld(v3(knot.point)), at);
          handleColors.push(...(picked.has(handleIndex(knots.length, k, side)) ? RED : GREEN));
        }
      }
      if (handles.length) {
        add(line(lines, 0x4cd966));
        const marks = makeDots(handles, handleColors, 6, LAYER.overlay, false);
        marks.renderOrder = 161;
        add(marks);
      }
      return;
    }
    // The vertices as ticks, as Max shows them at every level: where segments meet, the first in yellow (Max boxes it).
    const knots = knotsOf(shape);
    const ticks = makeDots(knots.map((p) => toWorld(v3(p.knot.point))), knots.flatMap((p) => (p.k === 0 ? YELLOW : TICK)), 5, LAYER.overlay, false);
    ticks.renderOrder = 155;
    add(ticks);
    // The picked segments or splines in red, along their curves.
    const strokes: THREE.Vector3[] = [];
    const curves = level === "segment" ? segmentsOf(shape).filter((_, k) => picked.has(k)) : segmentsOf(shape).filter((s) => picked.has(s.spline));
    for (const s of curves) {
      const points = curveOf(s.a, s.b).map(toWorld);
      for (let k = 0; k + 1 < points.length; k++) strokes.push(points[k]!, points[k + 1]!);
    }
    if (strokes.length) add(line(strokes, 0xff4033));
  },
  gizmo(f, level, mode, picked) {
    const shape = f.shape;
    if (!shape || !picked.size) return null;
    if (level === "knot" && picked.size === 1) {
      const knots = knotsOf(shape);
      const handle = handleOf(knots.length, [...picked][0]!);
      const h = handle && knots[handle.knot]?.knot[handle.side];
      if (h) return { at: v3(h), mode: "translate" };
      if (handle) return null;
    }
    const points = movedKnots(shape, level, picked).map(([s, k]) => v3(shape.splines[s]!.knots[k]!.point));
    if (!points.length) return null;
    return { at: points.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(points.length), mode };
  },
  apply(start, level, change, picked, set, options) {
    const shape = start.shape;
    if (!shape) return;
    if (options?.shift) {
      const segments = level === "spline" ? segmentsOf(shape).filter((s) => picked.has(s.spline)).map((s) => [s.spline, s.k]) : selectionOf(shape, level, picked);
      if (!segments.length) return;
      const offset = new THREE.Vector3().setFromMatrixPosition(change).toArray();
      const step: SplineEditStep =
        // Copying alone is for segments and splines: a vertex has nothing to copy but where it is.
        (options.ctrl && level === "segment") || level === "spline"
          ? { op: "cloneSegments", level: "segment", selection: segments, matrix: toRows(change) }
          : level === "segment" && segments.every((p) => shape.splines[(p as number[])[0]!]?.closed)
            ? { op: "smartExtrude", level: "segment", selection: segments, offset }
            : { op: "extrude", level: engineLevel(level), selection: segments, matrix: toRows(change) };
      try {
        write(start, step, set);
      } catch {
        // Refused at this offset (a sweep the engine can't close): the last one stands until the drag moves on.
      }
      return;
    }
    if (level === "knot" && picked.size === 1) {
      const knots = knotsOf(shape);
      const handle = handleOf(knots.length, [...picked][0]!);
      if (handle) {
        const owner = knots[handle.knot];
        const h = owner?.knot[handle.side];
        if (!owner || !h) return;
        const moved = v3(h).applyMatrix4(change);
        const request: SplineEditStep = { op: "setHandles", level: "vertex", selection: [[owner.spline, owner.k]], [handle.side]: moved.toArray() };
        // A Bezier vertex's two handles stay in line and of a length; a Bezier Corner's move one by one.
        if (owner.knot.kind === "bezier") request[handle.side === "in" ? "out" : "in"] = v3(owner.knot.point).multiplyScalar(2).sub(moved).toArray();
        write(start, request, set);
        return;
      }
    }
    const selection = movedKnots(shape, level, picked);
    if (selection.length) write(start, { op: "move", level: "vertex", selection, matrix: toRows(change) }, set);
  },
  points(f, level, picked, region) {
    const shape = f.shape;
    if (!shape) return [];
    if (level === "knot") {
      const knots = knotsOf(shape);
      const out: THREE.Vector3[] = knots.map((p) => v3(p.knot.point));
      if (region) return out;
      // The handles that show can be picked; the list has gaps where they don't.
      for (const k of showingHandles(knots.length, picked ?? new Set())) {
        const knot = knots[k]?.knot;
        if (!knot || !hasHandles(knot)) continue;
        for (const side of ["in", "out"] as const) if (knot[side]) out[handleIndex(knots.length, k, side)] = v3(knot[side]!);
      }
      return out;
    }
    if (level === "segment") return segmentsOf(shape).map((s) => curveOf(s.a, s.b)[curveOf(s.a, s.b).length >> 1]!);
    return shape.splines.map((s) => s.knots.reduce((a, k) => a.add(v3(k.point)), new THREE.Vector3()).divideScalar(Math.max(1, s.knots.length)));
  },
  lines(f, level) {
    const shape = f.shape;
    if (!shape || level === "knot") return null;
    const segments = segmentsOf(shape);
    if (level === "segment") return segments.map((s) => curveOf(s.a, s.b));
    return shape.splines.map((_, n) => segments.filter((s) => s.spline === n).flatMap((s) => curveOf(s.a, s.b)));
  },
  dragLabel: (level) => (level === "knot" ? "Move Vertices" : level === "segment" ? "Move Segments" : "Move Splines"),
};
