import { join } from "node:path";
import { deleteLocalFile, deleteRemoteObject, getObject, putObject } from "./client.ts";
import type { PlanEntry, SyncPlan } from "./types.ts";

export interface ApplyContext {
  baseUrl: string;
  token?: string;
  syncRoot: string;
  concurrency: number;
  allowDelete: boolean;
}

export interface ApplyResult {
  applied: number;
  deleted: number;
  failed: number;
  /**
   * Keys that actually made it across, and keys actually removed. The counts alone cannot say
   * *which*, and the sync state must record only what really happened — a half-failed run that
   * remembered its whole plan would claim agreement it never reached.
   */
  transferred: string[];
  removed: string[];
}

/**
 * Bounded worker pool with an in-place progress line. Per-item errors are
 * logged inline above the progress line and counted; the function never
 * throws — callers inspect the returned `failed` count.
 */
export async function runPool<T>(
  items: T[],
  fn: (item: T) => Promise<void>,
  concurrency: number,
  label: string,
): Promise<{ done: number; failed: number }> {
  const queue = [...items];
  const total = items.length;
  let done = 0;
  let failed = 0;
  const start = Date.now();

  const tick = setInterval(() => {
    const elapsed = (Date.now() - start) / 1000;
    const rate = elapsed > 0 ? (done / elapsed).toFixed(1) : "0";
    process.stdout.write(`\r  ${label} ${done}/${total} (${rate}/s)    `);
  }, 250);

  async function worker(): Promise<void> {
    while (queue.length) {
      const item = queue.shift();
      if (item === undefined) break;
      try {
        await fn(item);
      } catch (err) {
        failed++;
        const msg = err instanceof Error ? err.message : String(err);
        process.stdout.write(`\r  ! ${msg.split("\n")[0]}\n`);
      }
      done++;
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  clearInterval(tick);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  process.stdout.write(`\r  ${label} ${done}/${total} in ${elapsed}s              \n`);
  return { done, failed };
}

/**
 * Execute a plan against the host app. Push uploads + (optionally) deletes
 * remote-only; pull downloads + (optionally) deletes local-only.
 */
export async function applyPlan(plan: SyncPlan, ctx: ApplyContext): Promise<ApplyResult> {
  const { baseUrl, token, syncRoot, concurrency, allowDelete } = ctx;
  let applied = 0;
  let deleted = 0;
  let failed = 0;
  const transferred: string[] = [];
  const removed: string[] = [];

  const toTransfer = [...plan.create, ...plan.update];
  if (toTransfer.length) {
    const label = plan.direction === "push" ? "uploaded" : "downloaded";
    console.log(
      `\n${plan.direction === "push" ? "Uploading" : "Downloading"} ${toTransfer.length} files (concurrency ${concurrency}):`,
    );
    const result = await runPool(
      toTransfer,
      async (e: PlanEntry) => {
        if (plan.direction === "push") {
          if (!e.localPath) throw new Error(`missing localPath for push entry ${e.key}`);
          await putObject(baseUrl, e.key, e.localPath, { token });
        } else {
          await getObject(baseUrl, e.key, join(syncRoot, ...e.key.split("/")), { token });
        }
        transferred.push(e.key);
      },
      concurrency,
      label,
    );
    applied = result.done - result.failed;
    failed += result.failed;
  }

  if (allowDelete && plan.remove.length) {
    const onlySide = plan.direction === "push" ? "remote" : "local";
    console.log(`\nDeleting ${plan.remove.length} ${onlySide}-only files:`);
    const result = await runPool(
      plan.remove,
      async (e: PlanEntry) => {
        if (plan.direction === "push") {
          await deleteRemoteObject(baseUrl, e.key, { token });
        } else {
          await deleteLocalFile(e.localPath ?? join(syncRoot, ...e.key.split("/")));
        }
        removed.push(e.key);
      },
      concurrency,
      "deleted",
    );
    deleted = result.done - result.failed;
    failed += result.failed;
  }

  return { applied, deleted, failed, transferred, removed };
}
