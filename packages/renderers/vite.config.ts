// The renderers' release (`pnpm run release`, scripts/release.ts): MuTracer's adapter and the shared Sun & Sky, one ES module and its types
// in release/dist, for an app that vendors it as a versioned tarball. three.js and
// MuTracer stay the app's, so there is one copy of each; its denoiser (oidn-webgpu) is loaded only when asked for, and
// its weights come through MuTracer's own `?url` import, which the app's Vite resolves.
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: { index: "src/release.ts" },
    platform: "browser",
    outDir: "release/dist",
    dts: true,
    deps: { neverBundle: ["three", /^three\//, /^@meimu\/mutracer/, "oidn-webgpu"] },
  },
});
