import { remoteHashes, sameHash } from "./hash.ts";
import type { Direction, LocalFile, PlanEntry, RemoteObject, SyncPlan } from "./types.ts";

/**
 * Compute a sync plan from the two side maps.
 *
 *   push: source = local,  dest = remote
 *     create  → source-only        → transfer
 *     update  → both, differ       → transfer
 *     skip    → both, identical    → no-op
 *     remove  → dest-only          → delete from dest (if --delete)
 *
 *   pull: the same with the sides swapped.
 *
 * ## Two comparisons, and why the second one needs a third party
 *
 * **Without a baseline** the two sides are compared directly: by content when both offer a usable
 * fingerprint, by size when they don't. Content comparison closes the hole where a regenerated file
 * of identical length was reported as unchanged and silently skipped.
 *
 * But comparing two sides can only ever say *that* they differ — never which one is newer. Storage
 * has no memory of who wrote an object or what it replaced, so a plain diff will happily overwrite
 * a colleague's newer file with your older one and report it as an ordinary update.
 *
 * **With a baseline** — the fingerprints as last agreed, in practice the app's committed asset list
 * — the question becomes answerable, because there is now a third point of reference. A side that
 * still matches the baseline did not change; a side that doesn't, did. That resolves every
 * difference into one of three cases:
 *
 *   - only the source moved   → yours              → transfer
 *   - only the destination moved → somebody else's → `behind`, never transferred
 *   - both moved, differently  → a decision        → `diverged`, never transferred
 *
 * Which is git's model, applied to bytes git never stores.
 *
 * ## And why the baseline alone still gets it wrong
 *
 * The reference point above is *shared* — the committed record. Held against it, a stale mirror and
 * freshly authored work are the same signal: both differ from the record, so both read as `mine`.
 * That is how a machine whose mirror was weeks old pushed an old copy of 157 files over newer ones
 * with nothing reported; see `state.ts` for the account.
 *
 * `options.state` is the missing half: what THIS machine last exchanged with the bucket. Per key it
 * simply takes the baseline's place as the reference — so "did I change this?" is answered from a
 * fact about this machine instead of inferred from a fact about the team. A key the state has never
 * seen falls through to the baseline, which is why adding the flag changes nothing for a fresh
 * clone and everything for a stale one.
 */
export function computePlan(
  direction: Direction,
  local: Map<string, LocalFile>,
  remote: Map<string, RemoteObject>,
  options?: { baseline?: Map<string, string>; state?: Map<string, string> },
): SyncPlan {
  const rHashes = remoteHashes(remote);

  /**
   * If the bucket hands back no usable fingerprint for anything, a three-way comparison cannot be
   * done at all — and running it anyway would classify every single difference as somebody else's
   * work, so nothing would ever transfer and the tool would look broken rather than careful. Say so
   * and fall back to the two-way diff instead.
   *
   * Only the wholesale case. A few unreadable ETags in a bucket that mostly reports them is a real
   * signal about those objects, and the per-key path already treats it conservatively.
   */
  const degraded = !!(options?.baseline || options?.state) && remote.size > 0 && rHashes.size === 0;
  const baseline = degraded ? undefined : options?.baseline;
  const state = degraded ? undefined : options?.state;

  /**
   * The reference point for one key: this machine's own memory of it, or failing that the team's
   * record. Never both — they answer the same question, and the local one answers it better.
   */
  const referenceFor = (key: string): string | undefined => state?.get(key) ?? baseline?.get(key);
  /** Does any record claim this key belongs? Used to tell "you are behind" from "you hold an orphan". */
  const recorded = (key: string): boolean => !!state?.has(key) || !!baseline?.has(key);

  const create: PlanEntry[] = [];
  /** Keys identical on both sides — enumerated (not just counted) so the state can record them as agreed. */
  const skippedKeys: string[] = [];
  const update: PlanEntry[] = [];
  const remove: PlanEntry[] = [];
  const behind: PlanEntry[] = [];
  const diverged: PlanEntry[] = [];
  let skipCount = 0;

  const push = direction === "push";

  /** Both sides hold this key. Decide what — if anything — should move. */
  const classify = (key: string, l: LocalFile, r: RemoteObject): void => {
    const lHash = l.hash;
    const rHash = rHashes.get(key) ?? null;
    // Source/destination naming is direction-agnostic from here on; only the sizes and the
    // localPath have to remember which physical side is which.
    const entry: PlanEntry = push
      ? { key, size: l.size, otherSize: r.size, localPath: l.path }
      : { key, size: r.size, otherSize: l.size };

    const comparable = !!(lHash && rHash);
    const identical = comparable ? sameHash(lHash, rHash) : l.size === r.size;
    if (identical) {
      skipCount++;
      skippedKeys.push(key);
      return;
    }

    const base = referenceFor(key);
    if (!base) {
      // No reference at all — no baseline, no state, or a key neither has seen. Nothing to reason
      // from, so this is the plain two-way answer.
      update.push({ ...entry, reason: comparable ? "content" : "size" });
      return;
    }

    // A side that still matches the baseline has not been touched since the record was written.
    // An unusable fingerprint means "cannot prove it is unchanged", which is the safe reading:
    // it keeps a file we can't reason about out of the transfer rather than into it.
    const srcMoved = push ? !sameHash(lHash, base) : !sameHash(rHash, base);
    const dstMoved = push ? !sameHash(rHash, base) : !sameHash(lHash, base);

    if (srcMoved && !dstMoved) update.push({ ...entry, reason: "mine" });
    else if (!srcMoved && dstMoved) behind.push({ ...entry, reason: "theirs" });
    else diverged.push({ ...entry, reason: "diverged" });
  };

  for (const [key, l] of local) {
    const r = remote.get(key);
    if (r) {
      if (push) classify(key, l, r);
      continue;
    }
    // Local-only. When this machine synced the file and hasn't touched it since, it was the bucket's
    // copy that went away: uploading it would undo somebody's deletion. Only the state can say so; a
    // baseline alone still uploads, which is how a file missing from the bucket gets back there.
    if (sameHash(l.hash, state?.get(key))) {
      behind.push({ key, size: l.size, localPath: l.path, reason: "deleted" });
    } else if (push) create.push({ key, size: l.size, localPath: l.path });
    else if (recorded(key)) behind.push({ key, size: l.size, localPath: l.path, reason: "theirs" });
    else remove.push({ key, size: l.size, localPath: l.path });
  }

  for (const [key, r] of remote) {
    const l = local.get(key);
    if (l) {
      if (!push) classify(key, l, r);
      continue;
    }
    // Remote-only.
    if (!push) create.push({ key, size: r.size });
    else if (recorded(key)) {
      // A record says this asset belongs, and it is missing locally — you are behind, not holding
      // an orphan. Letting --delete prune it would destroy a file the app still expects to exist.
      behind.push({ key, size: r.size, reason: "theirs" });
    } else remove.push({ key, size: r.size });
  }

  return { direction, create, update, skipCount, skippedKeys, remove, behind, diverged, degraded };
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

/**
 * Group plan entries by their N-segment prefix (default depth=3). Turns a
 * dump of 6000 files into ~30 lines of "legacy/360/015-REDHILL/ — 14 files,
 * 8.3 MB". Avoids saturating the console.
 */
export function summarizeByPrefix(entries: PlanEntry[], depth = 3): Map<string, { count: number; bytes: number }> {
  const groups = new Map<string, { count: number; bytes: number }>();
  for (const e of entries) {
    const parts = e.key.split("/");
    const prefix = parts.length > depth ? parts.slice(0, depth).join("/") + "/" : e.key;
    const g = groups.get(prefix) ?? { count: 0, bytes: 0 };
    g.count++;
    g.bytes += e.size;
    groups.set(prefix, g);
  }
  return groups;
}

/** Why an entry landed where it did, in the words someone reading a plan would use. */
const WHY: Record<NonNullable<PlanEntry["reason"]>, string> = {
  mine: "you changed it",
  theirs: "they changed it",
  deleted: "deleted from the bucket",
  diverged: "both changed it",
  content: "contents differ",
  size: "size differs — contents not compared",
};

function printSection(items: PlanEntry[], mark: string, verbose: boolean): void {
  if (!items.length) return;
  if (verbose) {
    for (const e of items) {
      const sizeStr = e.otherSize !== undefined ? `${fmtSize(e.otherSize)} → ${fmtSize(e.size)}` : fmtSize(e.size);
      const why = e.reason ? `, ${WHY[e.reason]}` : "";
      console.log(`  ${mark} ${e.key}  (${sizeStr}${why})`);
    }
    return;
  }
  const groups = summarizeByPrefix(items);
  for (const [prefix, v] of groups) {
    console.log(`  ${mark} ${prefix}  (${v.count} file${v.count === 1 ? "" : "s"}, ${fmtSize(v.bytes)})`);
  }
}

/**
 * Render a plan to stdout. Default mode prefix-groups entries; `verbose:
 * true` prints per-entry.
 */
export function renderPlan(plan: SyncPlan, options: { verbose: boolean; allowDelete: boolean }): void {
  const { verbose, allowDelete } = options;
  const onlySide = plan.direction === "push" ? "remote" : "local";
  const otherEnd = plan.direction === "push" ? "pull" : "push";

  if (plan.degraded) {
    console.log(
      `\n! The bucket reported no usable content fingerprints, so this is a plain size comparison.\n` +
        `  It cannot tell your changes from somebody else's. Check nobody else has pushed before applying.\n`,
    );
  }

  console.log(
    `${plan.create.length} create · ${plan.update.length} update · ` +
      `${plan.skipCount} skip · ${plan.remove.length} ${onlySide}-only` +
      (allowDelete ? ` (will delete)` : ` (kept — pass --delete to remove)`) +
      (plan.behind.length ? ` · ${plan.behind.length} behind` : "") +
      (plan.diverged.length ? ` · ${plan.diverged.length} diverged` : ""),
  );

  if (plan.create.length) {
    console.log(`\nCreate:`);
    printSection(plan.create, "+", verbose);
  }
  if (plan.update.length) {
    console.log(`\nUpdate:`);
    printSection(plan.update, "~", verbose);
  }
  if (plan.remove.length) {
    const label = allowDelete ? `Delete (${onlySide}-only)` : `${onlySide}-only (kept):`;
    console.log(`\n${label}`);
    printSection(plan.remove, allowDelete ? "-" : "?", verbose);
  }
  const theirs = plan.behind.filter((e) => e.reason !== "deleted");
  const deleted = plan.behind.filter((e) => e.reason === "deleted");
  if (theirs.length) {
    console.log(`\nSomebody else changed these and you didn't — NOT transferred:`);
    printSection(theirs, "<", verbose);
    console.log(`  Run the ${otherEnd} first, then re-run this.`);
  }
  if (deleted.length) {
    console.log(`\nDeleted from the bucket since you last synced, and unchanged here — NOT transferred:`);
    printSection(deleted, "<", verbose);
    console.log(
      `  Delete your copies too (and their lines in the committed record, if it still names them), or publish one again with \`boa-r2-sync upload <file> <key>\`.`,
    );
    console.log(`  If the whole bucket was emptied, delete the --state file and push to fill it again.`);
  }
  if (plan.diverged.length) {
    console.log(`\nChanged on BOTH sides since the recorded version — NOT transferred:`);
    printSection(plan.diverged, "!", verbose);
    console.log(`  Decide which version ships. Send a single file either way with`);
    console.log(`  \`boa-r2-sync upload <file> <key>\`, or discard yours and ${otherEnd}.`);
  }
}
