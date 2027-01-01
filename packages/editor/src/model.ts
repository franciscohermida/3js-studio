// The open scene as an editor holds it: the document, every write to it going through `set`, and
// each write recorded for undo. Writes made between `begin` and `commit` are one undo step (a box
// being drawn, a gizmo drag); `cancel` takes them back (a right click mid-creation).
//
// Listeners hear every change, whatever made it (an edit, undo, redo), with the paths that changed,
// so a renderer updates only what moved.
import { apply, type Change, emptyDocument, migrateDocument, type Path, placedFilesOf, type SceneDocument, type Value, write, writeHeld } from "@3js-studio/scene";

import { History } from "./history.ts";

/** Why the document changed: an edit here, undo or redo, a new document, or someone else (multiplayer). */
export type ChangeCause = "edit" | "undo" | "redo" | "load" | "remote" | "animate";

export class SceneModel {
  doc: SceneDocument;
  readonly history = new History();
  #open: { label: string; changes: Change[] } | null = null;
  /**
   * A window previewing an edit it hasn't written yet (an operation's settings, Mirror, Array, Align):
   * any other edit accepts it first, its write landing before (Max accepts a caddy when you go on
   * working); undo asks it to cancel; a new document tells it it was dropped. One at a time, set by
   * the window and cleared when it closes.
   */
  session: { commit(): void; cancel(): void; dropped(): void } | null = null;
  #ending = false;
  /** A transact's changes, told to the listeners at its end. */
  #held: Change[] | null = null;
  /** More writes an edit brings with it, in its undo step: Auto Key's keys, a target camera's turn. */
  readonly companions: ((change: Change) => { path: Path; value: Value | object | undefined }[])[] = [];

  /** Accepts the open session, if any, before another edit. */
  #endSession(): void {
    const s = this.session;
    if (!s || this.#ending) return;
    this.session = null;
    this.#ending = true;
    try {
      s.commit();
    } finally {
      this.#ending = false;
    }
  }
  /** The step the writes being told belong to, where `settle` adds to one already done. */
  settlingInto: number | null = null;
  #listeners = new Set<(changes: readonly Change[], cause: ChangeCause) => void>();

  constructor(doc: SceneDocument = emptyDocument()) {
    this.doc = doc;
  }

  /**
   * Sets a path (undefined removes it). Outside a `begin`/`commit` it is an undo step of its own,
   * joined with the previous one when both carry the same `merge` key and come quickly. A jointed node turns only as its
   * joint lets it, and brings what its published input drives (scene's joints.ts).
   */
  set(path: Path, value: Value | object | undefined, options: { label?: string; merge?: string } = {}): void {
    if (!this.#open) this.#endSession();
    const made = writeHeld(this.doc, path, value);
    // A handle pulled where it can't go: nothing turned.
    if (!made.length) return;
    const changes = [...made, ...made.flatMap((m) => this.companions.flatMap((follow) => follow(m))).map((c) => write(this.doc, c.path, c.value))];
    if (this.#open) {
      for (const c of changes) {
        // A drag writes the same path every frame: the step keeps the first `before` and the latest `after`.
        const same = this.#open.changes.findLast((o) => o.path === c.path);
        const last = this.#open.changes.at(-1);
        if (same && (same === last || changes.length > 1)) same.after = c.after;
        else this.#open.changes.push(c);
      }
    } else this.#record(options.label ?? "Change", changes, options.merge);
    this.#emit(changes, "edit");
  }

  /**
   * The values the current time gives animated paths: applied and announced as "animate", neither undone nor
   * sent to a shared scene, as moving the time slider is no edit.
   */
  applyAnimated(writes: readonly { path: Path; value: Value }[]): void {
    const changes: Change[] = [];
    for (const w of writes) {
      try {
        changes.push(write(this.doc, w.path, w.value));
      } catch {
        // What it animated has gone.
      }
    }
    if (changes.length) this.#emit(changes, "animate");
  }

  /**
   * Writes that came of an edit a moment after it, worked out off the page's thread: told and sent as an edit is, and undone
   * with the step they came of (`seq`, from the history's `last`); null for one that is nobody's step. `before` is what an undo
   * puts back, where what stood there meanwhile was only drawn. False, with nothing written, when that step has been undone.
   */
  settle(seq: number | null, writes: readonly { path: Path; value: Value | object | undefined; before: Value | object | undefined }[]): boolean {
    const changes: Change[] = writes.map((w) => ({ path: w.path, before: structuredClone(w.before) as Value, after: structuredClone(w.value) as Value }));
    if (seq !== null && !this.history.also(seq, { undo: () => this.#emit(this.#applyAll([...changes].reverse(), "back"), "undo"), redo: () => this.#emit(this.#applyAll(changes, "forward"), "redo") })) return false;
    const done = this.#applyAll(changes, "forward");
    this.settlingInto = seq;
    try {
      if (done.length) this.#emit(done, "edit");
    } finally {
      this.settlingInto = null;
    }
    return true;
  }

  /**
   * Several writes as one undo step, joined with the previous one like `set`'s when `merge` matches. Listeners hear
   * them together at the end, so a thousand writes redraw once.
   */
  transact(label: string, run: () => void, options: { merge?: string } = {}): void {
    const outer = this.#open;
    // Inside a step already open (a drag), its writes are still told as one: listeners never see half of them (a drag of
    // a Boolean and its operand was told node by node, and the Boolean ran with its operand where it had been, 2026-12-11).
    if (outer) {
      if (this.#held) return run();
      this.#held = [];
      try {
        run();
      } finally {
        const held = this.#held;
        this.#held = null;
        if (held.length) this.#emit(held, "edit");
      }
      return;
    }
    this.begin(label);
    this.#held = [];
    try {
      run();
      const held = this.#held;
      this.#held = null;
      this.commit(options);
      if (held.length) this.#emit(held, "edit");
    } catch (error) {
      // Nobody heard these writes: they just go.
      this.#held = null;
      const open = this.#open;
      this.#open = null;
      if (open) for (const change of [...open.changes].reverse()) apply(this.doc, change, "back");
      throw error;
    }
  }

  begin(label: string): void {
    if (!this.#open) this.#endSession();
    if (this.#open) throw new Error(`SceneModel: "${this.#open.label}" is still open`);
    this.#open = { label, changes: [] };
  }

  /** Whether a path's record was brought into being in the step now open: a creation's own writes, not edits of what was there. */
  isNew(path: Path): boolean {
    return !!this.#open?.changes.some((c) => c.before === undefined && (path === c.path || path.startsWith(`${c.path}/`)));
  }

  get inProgress(): string | null {
    return this.#open?.label ?? null;
  }

  commit(options: { merge?: string } = {}): void {
    const open = this.#open;
    this.#open = null;
    if (open?.changes.length) this.#record(open.label, open.changes, options.merge);
  }

  /** Takes back everything since `begin`. */
  cancel(): void {
    const open = this.#open;
    this.#open = null;
    if (!open?.changes.length) return;
    const back = [...open.changes].reverse();
    for (const change of back) apply(this.doc, change, "back");
    this.#emit(back, "undo");
  }

  /**
   * Writes that came from elsewhere (another person in a shared scene): applied, heard by the
   * listeners as "remote", not recorded for undo (undo stays each person's own).
   */
  applyRemote(writes: readonly { path: Path; value?: unknown }[]): { failed: number } {
    // A write to something already gone here is skipped; the rest still apply and are announced.
    const changes: Change[] = [];
    let failed = 0;
    for (const w of writes) {
      try {
        changes.push(write(this.doc, w.path, w.value as Value | undefined));
      } catch {
        failed++;
      }
    }
    if (changes.length) this.#emit(changes, "remote");
    return { failed };
  }

  /** Replaces the document, brought up to date if it is older (migrateDocument); undo starts over. */
  load(doc: SceneDocument): void {
    migrateDocument(doc);
    const session = this.session;
    this.session = null;
    this.#open = null;
    session?.dropped();
    this.doc = doc;
    this.history.clear();
    this.#emit([], "load");
  }

  onChange(listener: (changes: readonly Change[], cause: ChangeCause) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #record(label: string, changes: Change[], merge?: string) {
    this.history.push(
      {
        label,
        // A change whose record someone else removed since (a shared scene) is skipped, not fatal.
        undo: () => this.#emit(this.#applyAll([...changes].reverse(), "back"), "undo"),
        redo: () => this.#emit(this.#applyAll(changes, "forward"), "redo"),
      },
      { merge },
    );
  }

  #applyAll(changes: Change[], direction: "forward" | "back"): Change[] {
    const done: Change[] = [];
    for (const change of changes) {
      // The folder placed scenes come from is everyone's who placed one since: it goes back only once none is left. A step
      // writes it before what it places, so its own have gone by then.
      if (change.path === "scene/placesFrom" && placedFilesOf(this.doc).length) continue;
      try {
        apply(this.doc, change, direction);
        done.push(change);
      } catch {
        // Gone: nothing to put back.
      }
    }
    return done;
  }

  #emit(changes: readonly Change[], cause: ChangeCause) {
    if (this.#held && cause === "edit") {
      this.#held.push(...changes);
      return;
    }
    for (const listener of this.#listeners) listener(changes, cause);
  }
}
