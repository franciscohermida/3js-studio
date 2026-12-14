// Max's Line tool: each click places a vertex, a press and drag places a Bezier one with its handles along the
// drag, Shift keeps a segment square to the plane's axes, Backspace takes the last vertex back, a click on the
// first vertex closes the spline, and a right click ends it. One undo step per line.
import { DEFAULT_LAYER, newId, type SceneNode, type SceneObject, type SplineData } from "@3js-studio/scene";
import type { PointerTool, ToolHit } from "@3js-studio/viewport";
import * as THREE from "three";

import { createPrompt, stopCreating } from "./create.ts";
import { nextName } from "./names.ts";
import { snapPoint } from "./snaps.ts";
import { model, selection, WIRE_COLORS } from "./studio.ts";

type Knot = SplineData["splines"][number]["knots"][number];

const UP = new THREE.Vector3(0, 1, 0);
/** Within this of the first vertex (pixels), a click closes the spline. */
const CLOSE_REACH = 8;
/** A press moved less than this (pixels) is a click. */
const DRAG_REACH = 3;
export const LINE_PROMPT = "Click to place vertices, drag for a curve. Right click ends the line.";

interface Drawing {
  node: string;
  object: string;
  plane: THREE.Plane;
  /** The first vertex, the node's place. */
  origin: THREE.Vector3;
  turn: THREE.Quaternion;
  /** The last is the one following the pointer. */
  knots: Knot[];
  pressed: { x: number; y: number } | null;
}
let drawing: Drawing | null = null;

/** A point on the plane as the object holds it: Max's object space, the plane's normal its Z. */
function toObject(d: Drawing, p: THREE.Vector3): [number, number, number] {
  const q = p.clone().sub(d.origin).applyQuaternion(d.turn.clone().invert());
  return [q.x, -q.z, q.y];
}

function pointOn(hit: ToolHit, plane: THREE.Plane, ignore?: string): THREE.Vector3 | null {
  const p = hit.ray.intersectPlane(plane, new THREE.Vector3());
  const snapped = p && snapPoint(p, new Set(ignore ? [ignore] : []));
  return snapped ? plane.projectPoint(snapped, new THREE.Vector3()) : p;
}

function write(closed = false) {
  const d = drawing;
  if (d) model.set(`object:${d.object}/base/shape`, { splines: [{ closed, knots: d.knots }], steps: 6, optimize: true } satisfies SplineData as never);
}

function finish(closed: boolean) {
  const d = drawing;
  if (!d) return;
  // The vertex following the pointer isn't one that was placed.
  d.knots = d.knots.slice(0, -1);
  if (d.knots.length < 2) {
    model.cancel();
    selection.clear();
  } else {
    write(closed);
    model.commit();
  }
  drawing = null;
  lineTool.view = null;
  window.removeEventListener("keydown", onKey, true);
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Backspace" || !drawing) return;
  event.preventDefault();
  event.stopPropagation();
  if (drawing.knots.length > 2) {
    drawing.knots.splice(-2, 1);
    write();
  }
}

function begin(hit: ToolHit) {
  const normal = hit.plane.normal.clone();
  const plane = hit.plane.clone();
  const origin = pointOn(hit, plane);
  if (!origin) return;
  const turn = new THREE.Quaternion().setFromUnitVectors(UP, normal);
  const object: SceneObject = { id: newId(), base: { kind: "spline", label: "Line", shape: { splines: [], steps: 6, optimize: true } }, modifiers: [] };
  const node: SceneNode = {
    id: newId(),
    name: nextName("Line"),
    parent: null,
    transform: { position: origin.toArray(), rotation: turn.toArray() as [number, number, number, number], scale: [1, 1, 1] },
    object: object.id,
    layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER,
    wireColor: WIRE_COLORS[Math.floor(Math.random() * WIRE_COLORS.length)]!,
  };
  model.begin("Create Line");
  model.set(`object:${object.id}`, object);
  model.set(`node:${node.id}`, node);
  drawing = { node: node.id, object: object.id, plane, origin, turn, knots: [{ kind: "corner", point: [0, 0, 0] }], pressed: { x: hit.x, y: hit.y } };
  lineTool.view = hit.view;
  selection.set([node.id]);
  write();
  window.addEventListener("keydown", onKey, true);
}

/** Shift keeps the segment along one of the plane's axes, whichever is nearer, as Max's Line does. */
function squared(d: Drawing, at: [number, number, number], hit: ToolHit): [number, number, number] {
  if (!hit.event.shiftKey || d.knots.length < 2) return at;
  const was = d.knots.at(-2)!.point;
  return Math.abs(at[0] - was[0]) > Math.abs(at[1] - was[1]) ? [at[0], was[1], at[2]] : [was[0], at[1], at[2]];
}

export const lineTool: PointerTool = {
  view: null,
  cursor: "crosshair",
  down(hit) {
    const d = drawing;
    if (!d) return begin(hit);
    const p = pointOn(hit, d.plane, d.node);
    // On the first vertex, with something to close: closed.
    if (p && d.knots.length > 2 && p.distanceTo(d.origin) / hit.worldPerPixel < CLOSE_REACH) return finish(true);
    d.pressed = { x: hit.x, y: hit.y };
  },
  move(hit, pressed) {
    const d = drawing;
    if (!d) {
      const p = hit.point;
      if (p) snapPoint(p);
      return;
    }
    const p = pointOn(hit, d.plane, d.node);
    if (!p) return;
    const at = toObject(d, p);
    const last = d.knots.at(-1)!;
    if (pressed && d.pressed) {
      if (Math.hypot(hit.x - d.pressed.x, hit.y - d.pressed.y) < DRAG_REACH) return;
      // A drag: a Bezier vertex, its handles either side along the drag.
      last.kind = "bezier";
      last.out = at;
      last.in = [2 * last.point[0] - at[0], 2 * last.point[1] - at[1], 2 * last.point[2] - at[2]];
    } else if (!pressed) last.point = squared(d, at, hit);
    write();
  },
  up(hit) {
    const d = drawing;
    if (!d) return;
    const p = pointOn(hit, d.plane, d.node);
    d.pressed = null;
    // The next vertex follows the pointer from here.
    d.knots.push({ kind: "corner", point: p ? toObject(d, p) : [...d.knots.at(-1)!.point] });
    write();
  },
  cancel() {
    if (drawing) return finish(false);
    stopCreating();
  },
};

/** Takes back a line being drawn (another tool was chosen). */
export function cancelLine(): void {
  if (!drawing) return;
  model.cancel();
  selection.clear();
  drawing = null;
  lineTool.view = null;
  window.removeEventListener("keydown", onKey, true);
  createPrompt.value = "";
}
