import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { hashLocal } from "./hash.ts";
import { walkLocal } from "./walk.ts";

/** One committed record file: key → content hash (the first ten hex digits of the MD5). */
export interface RecordFile {
  path: string;
  /** Which keys belong in this file, when an app splits its record. Default: all of them. */
  holds?: (key: string) => boolean;
}

/**
 * Write an app's committed record of its bucket from the folder it has just pushed.
 *
 * **Only behind a push that ended well.** `r2:push` chains the app's record script with `&&`, and no app has
 * a script that runs it alone: it reads the local folder and writes it down as what the bucket holds. Run on
 * its own, it makes the deployed app ask for files nobody uploaded.
 *
 * ## A file missing here keeps its line
 *
 * The folder is gitignored, so it is as complete as this machine happens to be, while a push never deletes:
 * a recorded file that isn't here is still in the bucket. Dropping its line would make the app stop asking
 * for art that is there. Refusing to write would be no better: the push has already sent the new files, and
 * the record would be left describing the old ones.
 *
 * So a line leaves only on purpose, once its file has left the bucket: by hand, or with `prune`, which writes
 * down this folder and nothing else, and so belongs on a machine whose folder is complete.
 *
 * Returns every key recorded, sorted.
 */
export async function writeRecord(options: {
  /** The folder that was pushed, `public-r2/`. */
  folder: string;
  record: string | RecordFile[];
  prune?: boolean;
}): Promise<string[]> {
  const files: RecordFile[] = typeof options.record === "string" ? [{ path: options.record }] : options.record;
  if (!existsSync(options.folder)) {
    throw new Error(
      `${options.folder} not found: refusing to rewrite ${files.map((f) => basename(f.path)).join(", ")}`,
    );
  }

  const before = new Map<string, string>();
  for (const { path } of files) {
    // A record that can't be read throws: taken as empty, it would lose every line for a file missing here.
    if (!existsSync(path)) continue;
    for (const [key, hash] of Object.entries(JSON.parse(await readFile(path, "utf8")) as Record<string, string>)) {
      before.set(key, hash);
    }
  }

  const local = await walkLocal(options.folder);
  await hashLocal(local);
  const here = new Map([...local.values()].map((f) => [f.key, f.hash!.slice(0, 10)]));

  const missing = [...before.keys()].filter((key) => !here.has(key)).sort();
  const next = options.prune ? here : new Map([...before, ...here]);
  const keys = [...next.keys()].sort();

  for (const { path, holds } of files) {
    const own = holds ? keys.filter(holds) : keys;
    await writeFile(path, `${JSON.stringify(Object.fromEntries(own.map((k) => [k, next.get(k)])), null, 2)}\n`);
    console.log(`${basename(path)}: ${own.length} keys`);
  }

  const added = keys.filter((k) => !before.has(k)).length;
  const changed = keys.filter((k) => before.has(k) && before.get(k) !== next.get(k)).length;
  console.log(`  ${added} new, ${changed} changed`);
  if (missing.length) {
    console.log(
      options.prune
        ? `  ${missing.length} removed, not in ${basename(options.folder)}/:`
        : `  ${missing.length} not in ${basename(options.folder)}/ on this machine, kept as recorded:`,
    );
    for (const key of missing.slice(0, 20)) console.log(`    ${key}`);
    if (missing.length > 20) console.log(`    … and ${missing.length - 20} more`);
  }

  return keys;
}
