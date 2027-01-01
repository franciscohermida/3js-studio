// Max's drag modes: with an operation's button down, a drag on a part in a view runs the operation live (liveEdit.ts), the
// pointer's way from the press setting its amounts, and letting go keeps it as one undo step. One tool for all of them: a
// spline's Fillet, Chamfer and Outline (splines.ts) and Editable Poly's Extrude, Bevel, Chamfer, Inset and Outline
// (poly/drags.ts) each say what a press starts and what its steps set.
//
// A right click or Escape during a drag takes it back, and the mode stays on; between drags it ends the mode, as do the
// mode's button again, another tool and a level it doesn't run at.
//
// In a shared scene, Editable Poly's are taken back when someone else changes what the drag started from; a spline's is still
// written over their change.
import type { PointerTool, ToolHit } from "@3js-studio/viewport";

import { endLive, liveEdit } from "./liveEdit.ts";
import { onToolChange, viewports } from "./studio.ts";

/** A drag under way: what it sets, step by step. */
export interface LiveDrag {
  /** The length one pixel stands for in the view as it is now, in the units the amounts are in. */
  perPixel(hit: ToolHit): number;
  cursor: string;
  /**
   * Each step sets its amounts from how far the pointer went right and up since the step began, and says whether they do
   * anything. The first follows the drag; any after it the pointer with the button up, until a click (Bevel's outline).
   */
  steps: ((right: number, up: number) => boolean)[];
}

export interface DragMode {
  /** Starts its live edit on the part at the press; null when there is none, or it can't. */
  start(press: ToolHit): LiveDrag | null;
  /** The cursor over what is under the pointer, when it isn't the mode's plain one. */
  cursor?(hit: ToolHit): string | undefined;
  /** The mode is off: its button comes up. */
  ended(): void;
}

/** A press that moves no further than this (pixels) is a click, and does nothing. */
const SLOP = 2;
const PLAIN = "crosshair";

let mode: DragMode | null = null;
/** Where the button went down, until the pointer has moved enough to start the edit. */
let press: ToolHit | null = null;
let drag: Under | null = null;
interface Under extends LiveDrag {
  step: number;
  /** Where the pointer is counted from, and how far the step had gone there: zero, until the view moves during the drag. */
  from: { x: number; y: number; right: number; up: number; scale: number; camera: string };
  /** How far the step has gone, right and up, in the amounts' units. */
  right: number;
  up: number;
  /** Whether the amounts do anything as they are. */
  does: boolean;
  live: typeof liveEdit.value;
}
/** How a view looks at the scene now: another string once it is panned, orbited, zoomed or resized. */
function cameraOf(hit: ToolHit): string {
  const { matrixWorld, projectionMatrix } = viewports.value!.views[hit.view]!.camera;
  return [...matrixWorld.elements, ...projectionMatrix.elements].join();
}
/** Counts the drag from here on at the view's scale as it is now. */
function countFrom(d: Under, hit: ToolHit, x: number, y: number) {
  d.from = { x, y, right: d.right, up: d.up, scale: d.perPixel(hit), camera: cameraOf(hit) };
}

/** The drag under way; none once its edit has ended some other way (Ctrl+Z, another edit, someone else's in a shared scene). */
function running() {
  if (drag && liveEdit.value !== drag.live) letGo();
  return drag;
}
function letGo() {
  press = null;
  drag = null;
  tool.view = null;
}
function finish(keep: boolean) {
  const was = running();
  letGo();
  if (was) endLive(keep);
}

const tool: PointerTool = {
  view: null,
  cursor: PLAIN,
  down(hit) {
    if (running()) return;
    press = hit;
    // The drag goes on in the view it began in, and past its edges.
    tool.view = hit.view;
  },
  move(hit, pressed) {
    const { clientX, clientY, buttons } = hit.event;
    // With the left button held, the right one comes as a move.
    if (pressed && buttons & 2) return finish(false);
    if (!running() && press) {
      // Let go where the page didn't see it.
      if (!pressed) return letGo();
      const { clientX: x, clientY: y } = press.event;
      if (Math.hypot(clientX - x, clientY - y) <= SLOP) return;
      const started = mode?.start(press);
      press = null;
      if (!started) return letGo();
      drag = { ...started, step: 0, from: { x, y, right: 0, up: 0, scale: started.perPixel(hit), camera: cameraOf(hit) }, right: 0, up: 0, does: false, live: liveEdit.value };
      tool.cursor = started.cursor;
    }
    if (!drag) {
      if (!pressed) tool.cursor = mode?.cursor?.(hit) ?? PLAIN;
      return;
    }
    // The release went unseen (the browser took the pointer): the drag ends as it stands.
    if (!pressed && drag.step === 0) return finish(drag.does);
    // The view was panned or zoomed meanwhile: the amounts stay as they are, and go on from here.
    if (cameraOf(hit) !== drag.from.camera) countFrom(drag, hit, clientX, clientY);
    const { from } = drag;
    drag.right = from.right + (clientX - from.x) * from.scale;
    drag.up = from.up + (from.y - clientY) * from.scale;
    drag.does = drag.steps[drag.step]!(drag.right, drag.up);
  },
  up(hit) {
    if (!running()) return letGo();
    if (drag!.step + 1 === drag!.steps.length) return finish(drag!.does);
    drag!.step++;
    drag!.right = drag!.up = 0;
    countFrom(drag!, hit, hit.event.clientX, hit.event.clientY);
  },
  cancel: () => cancelDragMode(),
};

/** Turns a mode on, in place of any other. */
export function startDragMode(next: DragMode): void {
  endDragMode();
  mode = next;
  tool.cursor = PLAIN;
  viewports.value?.pushTool(tool);
}

/** Turns the mode off, taking back a drag under way. */
export function endDragMode(): void {
  finish(false);
  const was = mode;
  mode = null;
  viewports.value?.removeTool(tool);
  was?.ended();
}

/** A right click or Escape: takes back the drag under way, or else ends the mode. */
export function cancelDragMode(): void {
  if (press || running()) finish(false);
  else if (mode) endDragMode();
}

/** Another tool takes the views (a Create tool ends the mode itself); studio.ts calls it once it has loaded. */
export function registerDragModes(): void {
  onToolChange(endDragMode);
}
