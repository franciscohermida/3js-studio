# Embedding: what another app can import

3js Studio is meant to be used in parts by other apps, not only run whole. Two ways in, and one rule that keeps the
second open.

## The host contract

An app with procedural generators of its own hands the studio one module (docs/hosts.md): its packages, materials,
surroundings, and how its set pieces load and save. That module is the stable contract. It works the same whether the
studio runs on its own, as today, or one day inside the app: the app writes it once.

## Importing by path

Wherever the studio is linked (a monorepo beside it, a workspace link), an app can import a single file by its path;
nothing needs to be a package of its own for that. What matters is what the file brings with it.

- **The packages** (`packages/scene`, `editor`, `viewport`, `poly`, `script`, `renderers`, `behaviour`) hold no UI
  framework and no editor state. Anything in them can be imported.
- **`packages/cook`** is what an app ships to draw what the studio edits: a scene document cooked to three.js geometry,
  in a browser or in Node, by the same code the studio draws with (Max's primitives, a record as the engine takes it,
  picked splines, where things stand). An app outside the monorepo takes its packed build, a versioned tarball
  (docs/hosts.md, "Assets").
- **`packages/materials`** draws the materials a cooked scene names (`materialFor(doc, id)`), as the studio does: every
  family's maps, node materials where a map needs them, a plain twin for a renderer (`renderTwinOf`). The app says
  where Bitmaps' images come from once (`useMaterialImages`: a key, a loader, a version); the studio's are its assets
  and its project folder (apps/studio/src/lib/materials/build.ts). Browser only (it bakes Checker, Noise and Gradient
  on a canvas).
- **`apps/studio/src/lib/studio.ts` builds the whole editor as it loads**: the scene, the views, the actions, the
  panels' state. Any file that imports it, however indirectly, starts the studio when it is imported.
- **The embeddable files** never reach it:
  - `src/lib/core/`: the host bridge's core (`hosts.ts`): the contract's types, guides to and from scene records, the
    world a generator reads, the order generators cook in, and a recipe's modifiers on what they cook.
  - `src/lib/sceneView.ts`: the scene document drawn as three.js objects, kept in step with its changes.
  - `src/lib/core/MaxGizmo.vue`: 3ds Max's transform gizmo as a TresJS component. Inside a TresCanvas,
    `<MaxGizmo :object="mesh" mode="rotate" :size="1.2" @object-change="save" />`: it draws with Tres's camera at a
    constant size on screen, takes the canvas's pointer before OrbitControls does, pauses the scene's controls while a
    handle is held, and only ever moves its object (`mouseDown` and `mouseUp` bracket a drag, for an undo step). For
    plain three.js, the class itself: `MaxTransformControls` from `@3js-studio/viewport/maxGizmo` (three and nothing
    else), driven like three's TransformControls with the pointer handed to it. `/gizmo.html` in development shows
    it beside three's.

`apps/studio/scripts/check-embeddable.ts`, run by `pnpm type-check`, follows each embeddable file's imports (static and
dynamic) and fails, naming the chain, if one reaches `studio.ts`, or if an import isn't a file it can follow. A file
that should be importable goes in `src/lib/core/`, or is added to the script's list.

What an app importing them provides:

- **One three.js.** A file imported by path resolves `three` from the studio's own `node_modules`, so the app and the
  studio would each have a copy, and a mesh of one is not an instance of the other's classes. Dedupe it in the app's
  Vite config (`resolve: { dedupe: ["three"] }`). The core takes meshes by `isMesh` and builds its own bounds trees, so
  its world still works with two copies, if more slowly (the app's meshes are hit without three-mesh-bvh's raycast).
- **The modifier engine, loaded.** `applyRecipe` runs on three-modifiers: `await loadModifiers()` on the copy the core
  imports (dedupe `@open-formats/three-modifiers` too, if the app has its own) before cooking a recipe.

## One editor per page, for now

The editor's parts are single objects in `studio.ts`, which suits one editor on a page: the studio itself, or a
development page in another app mounting it whole. For several on one page, each would need its own. Code written from
now on takes the parts from `editor` (`studio.ts`'s `EditorContext`: the model, the scene view, the views, the
selection, the actions), read where they are used rather than as a module loads, since `studio.ts` imports many of the
modules that use it. Older code moves over as it is touched, so the switch to one context per editor, when it is
needed, is a change in one place.
