import { mkdir } from "node:fs/promises";
import { applyPlan } from "./apply.ts";
import { listRemote } from "./client.ts";
import { etagMd5, hashLocal, sameHash } from "./hash.ts";
import { computePlan, renderPlan } from "./plan.ts";
import { saveState } from "./state.ts";
import type { SyncOptions, SyncResult } from "./types.ts";
import { walkLocal } from "./walk.ts";

/**
 * Orchestrates the pipeline:
 *
 *   1. walkLocal             → Map<key, LocalFile>
 *   2. listRemote            → Map<key, RemoteObject>
 *   3. computePlan(direction) → SyncPlan
 *   4. renderPlan             → stdout
 *   5. if !apply: return early
 *   6. applyPlan              → ApplyResult
 *
 * Writes progress + plan to stdout. Returns a structured `SyncResult` for
 * programmatic callers.
 */
export async function runSync(options: SyncOptions): Promise<SyncResult> {
  const direction = options.direction ?? "push";
  const concurrency = options.concurrency ?? 16;
  const allowDelete = options.delete ?? false;
  const verbose = options.verbose ?? false;

  // A pull is the one direction that legitimately starts with nothing local: the staging folder is
  // gitignored, so a fresh clone has none, and "no local dir" is simply the empty side of the diff,
  // which is exactly when you most want to pull. Create it rather than throwing ENOENT out of the walk.
  // Push deliberately keeps failing there: an absent local side means "delete everything remote"
  // under --delete, and that must not be something an empty checkout can ask for.
  if (direction === "pull") await mkdir(options.localDir, { recursive: true });

  process.stdout.write(`Walking ${options.localDir}… `);
  const local = await walkLocal(options.localDir, {
    onProgress: (done, total) => {
      process.stdout.write(`\r  stat'ing ${done}/${total}    `);
    },
  });
  process.stdout.write(`\r  ${local.size} local files                       \n`);

  console.log(`Listing remote objects…`);
  const remote = await listRemote(options.baseUrl, {
    token: options.token,
    onPage: (total, page) => {
      process.stdout.write(`\r  listed ${total} objects (page ${page})…`);
    },
  });
  process.stdout.write(`\r  listed ${remote.size} remote objects.                \n`);

  // Only with a baseline or a sync state: without either there is nothing to hold the fingerprints
  // against, and an MD5 pass over a large tree is not worth paying for an answer nobody reads.
  if (options.baseline || options.state) {
    process.stdout.write(`Fingerprinting local files… `);
    await hashLocal(local, {
      onProgress: (done, total) => {
        process.stdout.write(`\r  hashed ${done}/${total}    `);
      },
    });
    process.stdout.write(`\r  hashed ${local.size} files.                       \n`);
  }

  process.stdout.write(`Computing diff (${direction})… `);
  const plan = computePlan(direction, local, remote, { baseline: options.baseline, state: options.state });
  console.log("done.");
  renderPlan(plan, { verbose, allowDelete });

  if (!options.apply) {
    console.log(`\nDry run complete. Re-run with --apply to execute.`);
    return { plan, applied: 0, deleted: 0, failed: 0 };
  }

  const result = await applyPlan(plan, {
    baseUrl: options.baseUrl,
    token: options.token,
    syncRoot: options.localDir,
    concurrency,
    allowDelete,
  });

  console.log(`\nDone. applied=${result.applied} deleted=${result.deleted} failed=${result.failed}`);
  if (options.statePath) {
    await writeSyncState(options, plan.skippedKeys, result.transferred, result.removed, local, remote, direction);
    console.log(`  sync state updated: ${options.statePath}`);
  }

  return { plan, ...result };
}

/**
 * Record what this machine and the bucket now agree on.
 *
 * Only three things enter the state, and each is something that happened rather than something that
 * was planned: keys the diff found identical on both sides, keys that actually transferred, and keys
 * that actually went away. Everything else — held back as `behind`, left `diverged`, failed
 * mid-transfer — keeps whatever the state already said, because none of those reached agreement.
 * Entries for keys this run never looked at are carried through untouched: a run scoped to part of a
 * tree must not amount to forgetting the rest of it.
 *
 * The hash recorded is the side that is now authoritative — the local file after a push, the remote
 * object after a pull. Where the bucket offers no usable MD5 (a multipart upload), nothing is written
 * for that key: an unbackable claim about a large master is worse than no memory of it, because the
 * next run would trust it.
 */
async function writeSyncState(
  options: SyncOptions,
  skippedKeys: string[],
  transferred: string[],
  removed: string[],
  local: Map<string, { hash?: string }>,
  remote: Map<string, { etag: string }>,
  direction: "push" | "pull",
): Promise<void> {
  const next = new Map(options.state ?? []);
  const remoteHash = (key: string): string | undefined => {
    const r = remote.get(key);
    return r ? (etagMd5(r.etag) ?? undefined) : undefined;
  };

  for (const key of skippedKeys) {
    // "Identical" can also have been decided by size alone, when an ETag was unusable. Only a
    // fingerprint both sides actually produced is worth remembering.
    const l = local.get(key)?.hash;
    const r = remoteHash(key);
    if (l && r && sameHash(l, r)) next.set(key, l);
  }
  for (const key of transferred) {
    const agreed = direction === "push" ? local.get(key)?.hash : remoteHash(key);
    if (agreed) next.set(key, agreed);
  }
  for (const key of removed) next.delete(key);

  await saveState(options.statePath as string, next);
}
