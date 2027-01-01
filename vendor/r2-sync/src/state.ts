import { readFile, writeFile } from "node:fs/promises";

/**
 * **What THIS machine last exchanged with the bucket** — key → hex MD5, written after every
 * successful apply, never committed.
 *
 * ## Why a baseline was not enough
 *
 * A baseline (the app's committed record) answers *"is your copy different from what the team
 * agreed?"* The plan then reads a difference on the source side as **you changed it**. That
 * inference is only sound if your local tree was derived from the record — and a sync mirror is
 * gitignored, so nothing guarantees it was.
 *
 * A stale mirror and freshly authored work are the same signal. A machine whose mirror was filled
 * weeks ago, then handed a newer record by `git pull`, differs from that record in every file it
 * holds — so every file reads as `mine`, and a routine push overwrites the newer bucket with an old
 * copy of everything. That is not a hypothetical: it is how ~180 objects in one app's public bucket were
 * rolled back over three pushes in September 2026, with the guard reporting nothing, because from
 * the plan's point of view one person had authored 157 files in an evening.
 *
 * The same ambiguity blocks the repair. Ask that machine to `--pull` and the local side now looks
 * like the changed one, so the good remote files are held back as *yours*. Neither direction can
 * move, and the reason is that nobody wrote down which bytes this machine actually last saw.
 *
 * ## What it adds
 *
 * This file is that record, and it is git's index by another name: the third point that separates
 * *what I have* from *what I did*. With it,
 *
 *   - local matches the state → this machine did not touch it → never pushed, whatever the shared
 *     record says. The stale mirror above pushes nothing, and a file since deleted from the bucket
 *     isn't sent back.
 *   - local differs from the state → authored here → pushed, as before.
 *   - remote differs from the state → changed elsewhere → held back, as before.
 *
 * and a pull works again, because a file this machine never touched is no longer mistaken for its
 * work.
 *
 * ## Its limits, on purpose
 *
 * Per key, the state simply *replaces* the baseline as the reference point (`plan.ts`). A key it has
 * never seen falls through to the committed record, so a fresh clone behaves exactly as before and
 * one clean run bootstraps the rest. Deleting it is safe and costs only that: the tool reverts to
 * the baseline-only reading.
 *
 * It is deliberately not a lock, a lease or a clock. It says nothing about anyone else's machine,
 * and it cannot settle a genuine divergence — two people editing the same asset still have to
 * decide. It removes exactly one failure: *being stale is no longer indistinguishable from having
 * done the work.*
 */
export async function loadState(path: string): Promise<Map<string, string>> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    // No memory yet — a first run, or a mirror that predates the flag. Not an error: an empty state
    // falls through to the baseline for every key, which is the behaviour that existed before this
    // file did. `--baseline` is strict about a missing file for the opposite reason: there, silence
    // would *downgrade* the comparison to the two-way one it exists to prevent.
    return new Map();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A corrupt state is worse than none: it would assert things about this machine that are not
    // true. Say so and carry on from the baseline.
    console.error(`! Sync state at ${path} is not valid JSON — ignoring it and reading from the baseline.`);
    return new Map();
  }
  const map = new Map<string, string>();
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) map.set(key, value);
    }
  }
  return map;
}

/** Sorted on the way out, so a human diffing two machines' states reads a diff and not a shuffle. */
export async function saveState(path: string, state: Map<string, string>): Promise<void> {
  const sorted = Object.fromEntries([...state].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  await writeFile(path, `${JSON.stringify(sorted, null, 2)}\n`);
}
