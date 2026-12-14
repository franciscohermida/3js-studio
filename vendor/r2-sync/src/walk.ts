import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import type { LocalFile } from "./types.ts";

async function walkRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkRecursive(full)));
    else if (e.isFile()) out.push(full);
  }
  return out;
}

/**
 * Walk `root` recursively and return a Map keyed by R2 key (path relative
 * to `root`, with backslashes normalised to forward slashes).
 *
 * `stat()` calls run through a small worker pool — sequential stat on 6000+
 * files takes ~30s on Windows; concurrency 16 brings it under 2s. Progress
 * fires through `onProgress` so callers can render an in-place line.
 */
export async function walkLocal(
  root: string,
  options?: {
    statConcurrency?: number;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<Map<string, LocalFile>> {
  const concurrency = options?.statConcurrency ?? 16;
  const files = await walkRecursive(root);
  const local = new Map<string, LocalFile>();
  const queue = [...files];
  let done = 0;
  const total = files.length;

  async function worker(): Promise<void> {
    while (queue.length) {
      const path = queue.shift();
      if (!path) break;
      const key = relative(root, path).split(/[\\/]/).join("/");
      const s = await stat(path);
      local.set(key, { key, path, size: s.size });
      done++;
      options?.onProgress?.(done, total);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return local;
}
