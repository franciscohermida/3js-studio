// The materials' private build (`pnpm run release`): `vp pack` into release/dist (vite.config.ts), release/package.json
// written from this package's own, and `npm pack` into release/3js-studio-materials-<version>.tgz, which an app vendors. The release says the commit it was built from, and whether the tree had changes beyond it.
// Bump `version` in package.json before a release that changes anything: a new version is a new file name. As the
// cooker's (packages/cook/scripts/release.ts).
import { execSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const release = join(root, "release");
const run = (command: string, cwd = root) => execSync(command, { cwd, stdio: "inherit" });
const read = (command: string) => execSync(command, { cwd: root }).toString().trim();

const own = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string; description: string; license: string; peerDependencies: Record<string, string> };
rmSync(join(release, "dist"), { recursive: true, force: true });
run("vp pack");
// The notices of the code from other projects that goes in the bundle, its own and the scene package's: their licences ask for them in every copy.
writeFileSync(join(release, "dist/THIRD-PARTY-NOTICES.md"), ["materials", "scene"].map((name) => readFileSync(join(root, "..", name, "THIRD-PARTY-NOTICES.md"), "utf8")).join("\n"));
writeFileSync(
  join(release, "package.json"),
  `${JSON.stringify(
    {
      name: own.name,
      version: own.version,
      private: true,
      type: "module",
      license: own.license,
      description: own.description,
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
      files: ["dist"],
      peerDependencies: own.peerDependencies,
      "3jsStudio": { commit: read("git rev-parse --short HEAD"), changesBeyondCommit: read("git status --porcelain -- .") !== "" },
    },
    null,
    2,
  )}\n`,
);
run("npm pack", release);
console.log(`release/${own.name.replace("@", "").replace("/", "-")}-${own.version}.tgz`);
