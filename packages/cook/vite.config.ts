// The cooker's release (`pnpm run release`, scripts/release.ts): one ES module and its types in release/dist, for a game
// or app that vendors it as a versioned tarball. The scene document's and the script API's code and types go in with
// it, and Editable Poly's mesh helpers (@3js-studio/poly: 0.2.24 left it out, and an app has no such package), and the
// panel rules the script API reads (@3js-studio/behaviour's data/panels/max.json, 0.2.29); three.js and open-formats' engine (its `/parameters` entry included) stay the app's, so there is one copy of each.
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts"],
    platform: "neutral",
    outDir: "release/dist",
    dts: { resolve: ["@3js-studio/scene", "@3js-studio/script", "@3js-studio/poly", "@3js-studio/behaviour"], eager: true },
    deps: { neverBundle: ["three", /^three\//, /^@open-formats\/three-modifiers/], alwaysBundle: ["@3js-studio/scene", "@3js-studio/script", "@3js-studio/poly", /^@3js-studio\/behaviour/] },
  },
});
