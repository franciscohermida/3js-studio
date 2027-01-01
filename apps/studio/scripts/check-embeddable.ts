// Keeps the embeddable files embeddable (docs/embedding.md): what another app may import by path must never reach
// src/lib/studio.ts, which builds the whole editor as it loads (the scene, the views, the actions). This follows each
// file's relative imports, static and dynamic, skipping `import type` (erased, so it runs nothing), and fails naming the
// chain that does.
// Part of `pnpm type-check`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
const src = join(app, "src");

/** What another app may import by path: lib/core/ whole (its components too), and the files named here; viewer/show.ts, for a page of another site one day. */
const EMBEDDABLE = [...readdirSync(join(src, "lib/core")).filter((f) => /\.(ts|vue)$/.test(f)).map((f) => join(src, "lib/core", f)), join(src, "lib/sceneView.ts"), join(src, "viewer/show.ts")];
/** What they must never reach. */
const FORBIDDEN = new Set([join(src, "lib/studio.ts")]);

const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["'](\.{1,2}\/[^"']+)["']/gm;
const DYNAMIC = /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
const shown = (f: string) => relative(app, f).replaceAll("\\", "/");

let failed = false;

/** A file's relative imports, static and dynamic; one that isn't a file (written without its extension) fails the check, as it can't be followed. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  // A query (`?raw`, `?url`) is Vite's: the file is the path before it.
  const found = [...text.matchAll(IMPORT), ...text.matchAll(DYNAMIC)].map((m) => resolve(dirname(file), m[1]!.replace(/\?.*$/, "")));
  for (const f of found)
    if (!existsSync(f)) {
      console.error(`Not followed: ${shown(file)} imports ${shown(f)}, which isn't a file (write its extension).`);
      failed = true;
    }
  return found.filter((f) => existsSync(f));
}
for (const entry of EMBEDDABLE) {
  // Breadth first, keeping how each file was reached, to name the shortest chain.
  const via = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift()!;
    if (FORBIDDEN.has(file)) {
      const chain: string[] = [];
      for (let f: string | null = file; f; f = via.get(f) ?? null) chain.unshift(shown(f));
      console.error(`Not embeddable: ${chain.join(" → ")}`);
      failed = true;
      break;
    }
    if (!file.endsWith(".ts")) continue;
    for (const next of importsOf(file))
      if (!via.has(next)) {
        via.set(next, file);
        queue.push(next);
      }
  }
}
if (failed) {
  console.error("These files are for other apps to import by path; studio.ts builds the whole editor as it loads (docs/embedding.md).");
  process.exit(1);
}
console.log(`Embeddable: ${EMBEDDABLE.length} files, none reaching studio.ts.`);
