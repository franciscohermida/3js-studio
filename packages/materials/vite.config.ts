// The materials' release (`pnpm run release`, scripts/release.ts): one ES module and its types in release/dist, for a
// game or app that vendors it as a versioned tarball, to draw a scene's materials as the studio's views do (MaterialX
// graphs included). The scene document's code and types go in with it; three.js (its MaterialX loader included) stays
// the app's, so there is one copy.
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts"],
    platform: "neutral",
    outDir: "release/dist",
    dts: { resolve: ["@3js-studio/scene"], eager: true },
    deps: { neverBundle: ["three", /^three\//], alwaysBundle: ["@3js-studio/scene"] },
  },
});
