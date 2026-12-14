import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { LocalFile, RemoteObject } from "./types.ts";

/**
 * Content fingerprints — the only signal that can tell "these two files differ" from
 * "these two files are the same picture at a different size on disk".
 *
 * MD5 throughout, because that is what R2 already gives us for free and what the apps already
 * compute when they build their committed asset lists. Same number in three places (the file on
 * disk, the object in the bucket, the list in git) is what makes a three-way comparison possible
 * without inventing a fourth.
 *
 * Not a security choice — nothing here defends against a crafted collision. It is a change detector.
 */

/** Streamed so a multi-GB video master doesn't have to fit in memory. */
export function md5File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("md5");
    createReadStream(path)
      .on("data", (c) => h.update(c))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

/**
 * The MD5 an R2 ETag carries, or `null` when it carries something else.
 *
 * For an object written in a single request the ETag *is* the hex MD5 of the bytes, which is why
 * this comparison costs nothing on the remote side. An object uploaded in parts gets a hash of its
 * parts' hashes with a `-<n>` suffix — a different function of different input, so it will never
 * equal the file's MD5 and must never be compared against one. Large video masters will hit this,
 * so the fallback is not hypothetical.
 */
export function etagMd5(etag: string): string | null {
  const raw = etag.trim().replace(/^(W\/)?"|"$/g, "");
  return /^[0-9a-f]{32}$/i.test(raw) ? raw.toLowerCase() : null;
}

/**
 * Compare two fingerprints that may have been recorded at different lengths.
 *
 * The apps store a truncated hash in their committed lists (short enough to read in a diff, long
 * enough that an accidental collision is not a thing that happens), while R2 and `md5File` return
 * the full 32 characters. Comparing on the shorter of the two lets all three sources be held
 * against each other without forcing any of them to change format.
 */
export function sameHash(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const n = Math.min(a.length, b.length);
  return a.slice(0, n).toLowerCase() === b.slice(0, n).toLowerCase();
}

/**
 * Fill in `hash` on every local file, with a small worker pool.
 *
 * Only called when a baseline is in play. Hashing every local file costs real time on a large tree,
 * and the plain size diff stays the default precisely so that apps which have not opted into the
 * three-way comparison pay nothing for it.
 */
export async function hashLocal(
  local: Map<string, LocalFile>,
  options?: { concurrency?: number; onProgress?: (done: number, total: number) => void },
): Promise<void> {
  const queue = [...local.values()];
  const total = queue.length;
  let done = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const f = queue.shift();
      if (!f) return;
      f.hash = await md5File(f.path);
      done++;
      options?.onProgress?.(done, total);
    }
  };
  await Promise.all(Array.from({ length: options?.concurrency ?? 8 }, worker));
}

/** Remote fingerprints by key, skipping objects whose ETag isn't a usable MD5. */
export function remoteHashes(remote: Map<string, RemoteObject>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, o] of remote) {
    const h = etagMd5(o.etag);
    if (h) out.set(key, h);
  }
  return out;
}
