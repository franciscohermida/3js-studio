# @open-formats/three-modifiers

3ds Max's modifiers on three.js geometry, and the WebAssembly door to the engine's Rust kernels for the other
packages. One module, `pkg/open_formats_geometry_wasm` (crates/geometry-wasm over crates/geometry), built by
`node build.ts`; it runs in a page, a worker and plain Node (the wasm read from disk there).

```ts
import { loadModifiers, applyModifiers, ModifierStack, fieldKernels, shadingKernels } from "@open-formats/three-modifiers";
await loadModifiers(); // once, before anything below
```

## What it holds

| Part | Where it is described |
| --- | --- |
| The modifier stack (`applyModifiers`, `ModifierStack`), Max's primitives and splines, Editable Poly editing | `src/index.ts`, `src/types.ts` |
| Functions for builders: `conform`, `ConformTarget`, `skinWrap`, `simplify`, `framesAlongPath`, `arrayAlongPath`, frames and face selections | `src/index.ts` |
| How good a mesh is: `meshQuality(mesh, original?)`, `ModifierStack.quality()` (quads and triangles, irregular vertices, the worst quads, open edges, loops; against an original, the sharp edges kept and the distance), each with where the worst are | `src/quality.ts` |
| Which exact surface a face lies on, a plane, cylinder, cone, sphere or torus by its size and place, where the engine made it (primitives, Extrude, Bevel, Lathe) and kept through Booleans and other modifiers; none on a mesh read from triangles: `ModifierStack.surfaces()` | `src/quality.ts` |
| Settings as data, no wasm and no three.js: `@open-formats/three-modifiers/parameters` (`modifierParameters`, `primitiveParameters`, `shapeParameters`) | `src/parameters.ts` |
| **Kernels for the other packages**: `fieldKernels()` for `@open-formats/geo` (`useKernels`), `simplifyArrays`, `shadingKernels()` for `@open-formats/shading` (`useShadingKernels`) | `src/index.ts`; packages/geo/README.md, "Faster kernels in Rust" |


Why the kernels live here: geo and shading load no WebAssembly of their own (each runs in TypeScript alone and takes
the Rust kernels when handed them, the same values either way), and this package already ships the geometry crate's
module. A package of their own would mean a second copy of that module or a shared build, for a name.

## Build and release

```sh
node build.ts                                   # the wasm, into pkg/
pnpm type-check                                 # types (tsrs, TypeScript 7.1)
node release.ts --to <folder>                   # a versioned tarball, recording its commit
```

`three` is a peer dependency (0.160 or later). In a Vite app keep the package out of pre-bundling
(`optimizeDeps.exclude`), so the wasm is served beside it.
