// Undo and redo (Ctrl+Z, Ctrl+Y): a list of entries, each knowing how to undo and redo itself.
// After the three.js editor's History, without its editor object: anything can record an entry.
// Entries pushed with the same merge key in quick succession become one (a spinner drag is one
// step, as in Max).

export interface HistoryEntry {
  /** What Max's Undo menu item would say: "Create Box", "Move". */
  label: string;
  undo(): void;
  redo(): void;
}

interface Stored {
  entry: HistoryEntry;
  merge?: string;
  at: number;
  /** Its place in the order entries were pushed: what `mark` counts from. */
  seq: number;
  /** What `collapse` made it of. */
  parts?: Stored[];
}
/** The place of what `also` added to a step made of others: none of its own. */
const ADDED = -1;

const joined = (label: string, parts: Stored[]): HistoryEntry => ({ label, undo: () => [...parts].reverse().forEach((p) => p.entry.undo()), redo: () => parts.forEach((p) => p.entry.redo()) });

/** How long, in ms, after the last push an entry with the same merge key still joins it. */
const MERGE_WINDOW = 1000;

export class History {
  /** Max keeps 20 by default; memory is cheaper here. */
  limit = 100;
  #done: Stored[] = [];
  #undone: Stored[] = [];
  #listeners = new Set<() => void>();
  #seq = 0;

  push(entry: HistoryEntry, options: { merge?: string } = {}): void {
    const last = this.#done.at(-1);
    const now = performance.now();
    if (options.merge && last?.merge === options.merge && !this.#undone.length && now - last.at < MERGE_WINDOW) {
      const first = last.entry;
      last.entry = { label: first.label, undo: () => (entry.undo(), first.undo()), redo: () => (first.redo(), entry.redo()) };
      last.at = now;
    } else {
      this.#done.push({ entry, merge: options.merge, at: now, seq: this.#seq++ });
      if (this.#done.length > this.limit) this.#done.shift();
    }
    this.#undone = [];
    this.#emit();
  }

  get canUndo(): boolean {
    return this.#done.length > 0;
  }

  get canRedo(): boolean {
    return this.#undone.length > 0;
  }

  /** The label of what Undo would undo, and of what Redo would redo. */
  get next(): { undo: string | null; redo: string | null } {
    return { undo: this.#done.at(-1)?.entry.label ?? null, redo: this.#undone.at(-1)?.entry.label ?? null };
  }

  undo(): string | null {
    const stored = this.#done.pop();
    if (!stored) return null;
    stored.entry.undo();
    this.#undone.push(stored);
    this.#emit();
    return stored.entry.label;
  }

  redo(): string | null {
    const stored = this.#undone.pop();
    if (!stored) return null;
    stored.entry.redo();
    stored.at = 0;
    this.#done.push(stored);
    this.#emit();
    return stored.entry.label;
  }

  /**
   * Where history stands now, for `collapse` or `rollback` later: a script that awaits writes in several steps, and is
   * one undo step for the person (atomic scripts, as an agent runtime needs them).
   */
  mark(): number {
    return this.#seq;
  }

  /** The entries pushed since `mark`, as one with this label. False when there were none. */
  collapse(mark: number, label: string): boolean {
    const since = this.#since(mark);
    if (!since.length) return false;
    this.#done.splice(this.#done.length - since.length);
    const parts = since.flatMap((s) => s.parts ?? [s]);
    this.#done.push({ entry: joined(label, parts), at: performance.now(), seq: this.#seq++, parts });
    this.#emit();
    return true;
  }

  /** Undoes the entries pushed since `mark`, and Redo can't bring them back. How many were taken back. */
  rollback(mark: number): number {
    const since = this.#since(mark);
    for (const stored of [...since].reverse()) stored.entry.undo();
    this.#done.splice(this.#done.length - since.length);
    this.#undone = [];
    this.#emit();
    return since.length;
  }

  /**
   * Lets go of the entry pushed at a place `mark` gave, or of that part of the one it was collapsed into: what it did was taken
   * back by someone else (a shared scene that refused it).
   */
  forget(seq: number): void {
    const without = (list: Stored[]) =>
      list.flatMap((s) => {
        if (s.seq === seq) return [];
        if (!s.parts?.some((p) => p.seq === seq)) return [s];
        const parts = s.parts.filter((p) => p.seq !== seq);
        return parts.some((p) => p.seq !== ADDED) ? [{ ...s, parts, entry: joined(s.entry.label, parts) }] : [];
      });
    this.#done = without(this.#done);
    this.#undone = without(this.#undone);
    this.#emit();
  }

  /** The place of the last step done, for `also`; null with none. */
  get last(): number | null {
    return this.#done.at(-1)?.seq ?? null;
  }

  /**
   * Adds to a step already done, by its place (or to that part of the one it was collapsed into): what came of it a moment later
   * (a cable that settled) is undone and done again with it. False when it isn't among the steps done any more.
   */
  also(seq: number, more: Pick<HistoryEntry, "undo" | "redo">): boolean {
    const stored = this.#done.find((s) => s.seq === seq || s.parts?.some((p) => p.seq === seq));
    if (!stored) return false;
    const part = stored.seq === seq ? stored : stored.parts!.find((p) => p.seq === seq)!;
    const { label, undo, redo } = part.entry;
    // One made of others is made anew from them, so what is added is one of them.
    if (part.parts) part.parts = [...part.parts, { entry: { label, ...more }, at: part.at, seq: ADDED }];
    else part.entry = { label, undo: () => (more.undo(), undo()), redo: () => (redo(), more.redo()) };
    if (stored.parts) stored.entry = joined(stored.entry.label, stored.parts!);
    return true;
  }

  /** The done entries pushed at or after `mark`, oldest first (those at the end of the list). */
  #since(mark: number): Stored[] {
    let k = this.#done.length;
    while (k > 0 && this.#done[k - 1]!.seq >= mark) k--;
    return this.#done.slice(k);
  }

  clear(): void {
    this.#done = [];
    this.#undone = [];
    this.#emit();
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit() {
    for (const listener of this.#listeners) listener();
  }
}
