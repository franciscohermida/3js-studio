// An edit run live, as Max runs its caddies, a spline's Fillet spinner and its drag modes: it starts from a copy of what
// it works on, runs again from that copy at every change of its settings, is drawn in place of the object without
// writing the document (levelState's editPreview, which the drawing reads), and is written once, as one undo step, when
// it is kept. Any other edit keeps it first; undo cancels it; a new document drops it (model.session).
//
// One edit is live at a time. What it edits says how through a LiveEdit: Editable Poly's operations (poly/ops.ts) and
// Editable Spline's (splines.ts) each give one; the caddy, the spinners and the drag modes only change its settings.
import type { Change } from "@3js-studio/scene";
import { shallowRef } from "vue";

import { type EditPreview, editPreview } from "./levelState.ts";
import { model, sceneView } from "./studio.ts";

export interface LiveEdit<S, R> {
  /** The undo step's name. */
  label: string;
  /** The object it draws in place of. */
  object: string;
  /** The edit from the copy it started from, with these settings; null when it can't (the object is drawn as it was). */
  run(settings: S): R | null;
  /** What is drawn in place of the object for a result (null: as it was). */
  preview(result: R | null): EditPreview;
  /** Writes a result to the document, inside the undo step. */
  write(result: R): void;
  /** Whether these changes of someone else's (a shared scene) are to what it started from: it is then taken back, not written over them. */
  overtaken?(changes: readonly Change[]): boolean;
  /** After each run, for what it shows besides the object (the picks it leaves). */
  shown?(result: R | null): void;
  /** It ended: kept (true), taken back (false) or dropped with the document or its object (null). */
  ended?(kept: boolean | null, result: R | null): void;
}

interface Open {
  edit: LiveEdit<unknown, unknown>;
  settings: unknown;
  result: unknown;
  /** Stops listening for others' changes. */
  stop(): void;
}
let open: Open | null = null;
/** The edit live now, for windows and buttons to show (its label). */
export const liveEdit = shallowRef<{ label: string } | null>(null);

/** Starts an edit live with its first settings; false when another edit is under way. */
export function startLive<S, R>(edit: LiveEdit<S, R>, settings: S): boolean {
  if (open) endLive(true);
  if (model.inProgress) return false;
  const stop = model.onChange((changes, cause) => {
    if (cause !== "remote" || !open) return;
    if (!model.doc.objects[edit.object]) endLive(null);
    else if (edit.overtaken?.(changes)) endLive(false);
  });
  open = { edit: edit as LiveEdit<unknown, unknown>, settings, result: null, stop };
  liveEdit.value = { label: edit.label };
  model.session = { commit: () => endLive(true), cancel: () => endLive(false), dropped: () => finish(null) };
  draw();
  return true;
}

/** Runs the live edit again from its copy, with new settings. */
export function updateLive<S>(settings: S): void {
  if (!open) return;
  open.settings = settings;
  draw();
}

/** The live edit's settings now, or null when none is live. */
export const liveSettings = <S>(): S | null => (open ? (open.settings as S) : null);

function draw() {
  if (!open) return;
  const { edit } = open;
  open.result = edit.run(open.settings);
  editPreview.value = edit.preview(open.result);
  sceneView.refresh(edit.object);
  edit.shown?.(open.result);
}

/** Ends the live edit: kept writes its last result as one undo step; otherwise the object is drawn as it was (null: it is gone). */
export function endLive(keep: boolean | null): void {
  if (!open) return;
  if (model.session) model.session = null;
  finish(keep);
}

function finish(kept: boolean | null) {
  const ending = open;
  open = null;
  liveEdit.value = null;
  editPreview.value = null;
  if (!ending) return;
  ending.stop();
  const { edit, result } = ending;
  // Dropped with the document, or deleted by someone else: the object it drew is gone.
  if (kept !== null) sceneView.refresh(edit.object);
  if (kept && result) model.transact(edit.label, () => edit.write(result));
  edit.ended?.(kept, result);
}
