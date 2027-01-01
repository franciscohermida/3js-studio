import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { writeRecord } from "./record.ts";

/**
 * The break these guard: four apps rebuilt their record from the local folder alone, so a push from a machine
 * missing a file dropped its line, and the app stopped asking for art that was still in the bucket.
 */

let dir: string;
let folder: string;
let record: string;

const hash = (text: string) => createHash("md5").update(text).digest("hex").slice(0, 10);
const read = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Record<string, string>;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  dir = await mkdtemp(join(tmpdir(), "r2-record-"));
  folder = join(dir, "public-r2");
  record = join(dir, "r2-versions.json");
  await mkdir(join(folder, "img"), { recursive: true });
  await writeFile(join(folder, "img", "here.png"), "new");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("writeRecord", () => {
  it("keeps the line of a file missing here, and updates the ones that are", async () => {
    await writeFile(record, JSON.stringify({ "img/missing.png": "aaaaaaaaaa", "img/here.png": "bbbbbbbbbb" }));
    await writeRecord({ folder, record });
    expect(await read(record)).toEqual({ "img/here.png": hash("new"), "img/missing.png": "aaaaaaaaaa" });
  });

  it("drops it only when asked to", async () => {
    await writeFile(record, JSON.stringify({ "img/missing.png": "aaaaaaaaaa" }));
    await writeRecord({ folder, record, prune: true });
    expect(await read(record)).toEqual({ "img/here.png": hash("new") });
  });

  it("keeps a missing file's line in the half of a split record it belongs to", async () => {
    const dev = join(dir, "r2-versions.dev.json");
    const isDev = (key: string) => key.startsWith("dev/");
    await writeFile(record, JSON.stringify({ "img/missing.png": "aaaaaaaaaa" }));
    await writeFile(dev, JSON.stringify({ "dev/missing.png": "cccccccccc" }));
    await writeRecord({
      folder,
      record: [
        { path: record, holds: (key) => !isDev(key) },
        { path: dev, holds: isDev },
      ],
    });
    expect(await read(record)).toEqual({ "img/here.png": hash("new"), "img/missing.png": "aaaaaaaaaa" });
    expect(await read(dev)).toEqual({ "dev/missing.png": "cccccccccc" });
  });

  it("leaves the record alone when the folder is missing or the record can't be read", async () => {
    await writeFile(record, "<<<<<<< HEAD");
    await expect(writeRecord({ folder, record })).rejects.toThrow();
    await expect(writeRecord({ folder: join(dir, "gone"), record })).rejects.toThrow(/refusing/);
    expect(await readFile(record, "utf8")).toBe("<<<<<<< HEAD");
  });
});
