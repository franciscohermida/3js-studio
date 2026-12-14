// The renderers' private build (`pnpm run release`): `vp pack` into release/dist (vite.config.ts), release/package.json
// written from this package's own, and `npm pack` into release/3js-studio-renderers-<version>.tgz, which an app vendors. It carries MuTracer's adapter (`makeTracer`), the interface's types, and the Sun & Sky (`./sky`). The release
// says the commit it was built from, and whether the tree had changes beyond it. Bump `version` before a release that
// changes anything: a new version is a new file name.
import { execSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const release = join(root, "release");
const run = (command: string, cwd = root) => execSync(command, { cwd, stdio: "inherit" });
const read = (command: string) => execSync(command, { cwd: root }).toString().trim();

const own = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string; license: string; peerDependencies: Record<string, string> };
rmSync(join(release, "dist"), { recursive: true, force: true });
run("vp pack");
writeFileSync(
  join(release, "package.json"),
  `${JSON.stringify(
    {
      name: own.name,
      version: own.version,
      private: true,
      type: "module",
      license: own.license,
      description: "MuTracer behind 3js Studio's path-tracer interface (a plain three.js scene and camera path traced into a canvas, progressive, denoised on request), and the Sun & Sky its views and every tracer share. See docs/renderers in 3js-studio.",
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
      files: ["dist"],
      peerDependencies: { three: own.peerDependencies.three, "@meimu/mutracer": own.peerDependencies["@meimu/mutracer"], "oidn-webgpu": own.peerDependencies["oidn-webgpu"] },
      // oidn-webgpu is a plain peer though loaded only when denoising: Vite resolves the import when it builds the module.
      "3jsStudio": { commit: read("git rev-parse --short HEAD"), changesBeyondCommit: read("git status --porcelain -- .") !== "" },
    },
    null,
    2,
  )}\n`,
);
run("npm pack", release);
console.log(`release/${own.name.replace("@", "").replace("/", "-")}-${own.version}.tgz`);
