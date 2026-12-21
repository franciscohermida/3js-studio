// TypeScript 7 ships no JavaScript compiler API: its main entry exports only the version (the API moved to
// `typescript/sync` and `typescript/ast`). The TypeScript team's answer for tools that still call the TS 6 API is to
// run 6.0 side by side with 7 ("Running side-by-side with TypeScript 6.0", in the 7.0 announcement on devblogs). The
// packages below call it through a peer `typescript`, which pnpm resolves to the workspace's own, now 7.1, so each gets
// TypeScript 6 as a dependency of its own instead, and the workspace's `typescript` (the Vue content mapper's) stays
// 7.1. A peer cannot be moved by `overrides` or `packageExtensions`. Each entry, and what ends it:
//   - vue: `vue/compiler-sfc` registers `require("typescript")` to resolve types imported into defineProps and
//     defineEmits, so a build of a component that imports its prop types fails without it. Ends with a Vue release
//     that fixes vuejs/core#15997.
//   - typescript-eslint, @typescript-eslint/* and ts-api-utils: `eslint` parses through them (peer
//     `typescript <6.1.0`). Ends when typescript-eslint no longer needs classic TS 6 (typescript-eslint#13181).
// The version follows the last TS 6 the catalog had.
const TS6 = "6.0.3";
const TS6_API_USERS = /^(vue|typescript-eslint|@typescript-eslint\/.+|ts-api-utils)$/;

export const hooks = {
  readPackage(pkg) {
    if (TS6_API_USERS.test(pkg.name) && pkg.peerDependencies?.typescript) {
      delete pkg.peerDependencies.typescript;
      if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta.typescript;
      pkg.dependencies = { ...pkg.dependencies, typescript: TS6 };
    }
    return pkg;
  },
};
