# Host apps: another app's generators in the studio

An app with procedural generators of its own (a city's cables, ivy and walkways) can use 3js Studio as its
world editor at development time. The studio hosts each of its generators as a parametric object; nothing of the
studio ships in that app, and the app's own JSON stays the source of truth.

## Setting one up

`apps/studio/hosts.local.json`, beside `vite.config.ts` and kept out of git (each machine's own paths):

```json
{
  "hosts": [
    {
      "name": "my-game",
      "module": "/path/to/my-game/src/studio-plugins.ts",
      "root": "/path/to/my-game",
      "setpieces": "data/setpieces",
      "assets": "src/assets"
    }
  ]
}
```

`watch` lists folders under `root` the dev server also watches (data a module reads at run time, such as
annotations). `module` may be left out for a host with assets only and no generators: it then has
no packages and draws nothing of its own. Restart the dev server after changing it. The dev server imports `module` by path (`virtual:studio-hosts`), lets the page
read files under `root`, and reads and writes `.json` files in `setpieces` only (`/@hosts/<name>/setpieces/<file>`), and
`.scene.json` files under `assets` only (`/@hosts/<name>/assets/<folder>/<file>`). A production build carries no host. A host's
module takes three.js, the modifier engine and the cooker from the studio, whatever it imports itself (`resolve.dedupe`
in vite.config.ts): one engine on the page, with one state.

A change to a host's files (its code, or a set piece its code imports) doesn't hot-update the studio: what is drawn was
cooked by the host's code as the page loaded it. The Set Pieces and Assets window says what changed and offers a reload, which
writes the scene to autosave first and opens the same set piece again after. The studio's own saves aren't reported.

A host's own pages can link straight to one of its files, in the dev server's paths:
`http://localhost:8440/#open=<host>/assets/<file>.scene.json` or `#open=<host>/setpieces/<file>.json` (an "Open in 3js Studio"
link). It opens as File > Set Pieces and Assets > Open does, in place of the last scene, in a new tab or
one already open; the link is then taken off the address, so a reload brings back the scene as edited.

## What a host's module gives

All in three.js's coordinates (metres, y up):

- `packages`: each with `id`, `name`, `kind` (`renderer`, `world-aware` or `world-changing`), `what`, `guides`
  (a key, a label, a kind: point, line, spline, rect or box), `params` (number, bool or choice, each with its value) and
  `start`, the guides a new one starts from.
- `cookInstance(instance, world?)`: one generator cooked from `{ id, package, seed, params, guides }`. `world` answers
  `ray(from, dir, far)` and `nearest(p, r)` for packages that look around.
- `meshOf(cooked)`: what it cooked as a still and a swaying geometry.
- `materials()`: the host's own materials for the views (`game`), and a standard one for the path tracers (`plain`).
- `load(setpiece)` and `save(setpiece, generators)`: a set piece's generators, and the set piece written back with
  every other key kept.
- `guidesOf(type)` (for assets): a generator type's guides, builders' included (`[]` for a builder, which is in no
  package list); the studio asks it to know a builder's host.
- `cookParts(input)` (for assets): a builder cooked into named parts, each `{ key, material, geometry }` in the asset's
  space, from `{ type, seed, params, guides }` (the cooker's `CookHost`); `materialOf(key)`, the material the views draw
  a part's material key with.
- `reference(name)`: what is drawn beside a set piece or an asset and never saved into it, sync or async. For a set
  piece, its surroundings built in code (no mesh file: a world made procedurally isn't exported), `name` its file
  without `.json`; for an asset, its guides (annotations from the app's own file), `name` its file without
  `.scene.json` (`rock-01/v1`). Each part is `{ name, geometry }`, placed in the world and painted as `meshOf`'s
  output, or `{ name, points, colour?, closed? }`, a line through world points (three's axes, metres). It is asked
  again when the host reports a change to one of its files: list the folders it reads under `watch` in the host's
  entry, since the dev server watches only the code it imports. A change to data there needs no reload. Agents' `look`
  draws it too.

- `materialFor(node, asset)` (for assets): the host's own material for a node of its open asset (`asset` the file
  without `.scene.json`), or undefined for the studio's; sync or async. The views draw the node with it (renders keep
  the document's material); it is asked again when the node's name, `extensions` or material change. One app
  projects a texture by each node's `extensions.<app>.part`, so its own TSL draws in the studio.
- `prepare({ renderer, scene, camera(name, aspect), layer })`: called just before the views draw (at most once a frame,
  only when something changed), for passes the host's materials read, such as a projector's depth from its camera.
  `camera` is a camera node (by name or id) where it stands now, its FOV across a frame `aspect` wide; `layer` (16) is
  one the views leave free (they use 0 to 8: 3 is render-only objects) for the host's receivers. A material that samples
  a target must stay out of the pass that writes it (WebGPU refuses the loop). The render target is put back after.

Importing it must need nothing of the app running: no renderer, no world, no DOM.

Two traps for a module that fetches its own files:
- Vite rewrites ``new URL(`…${x}`, import.meta.url)`` into an asset lookup, so every fetch got the studio's page.
  Resolve against a plain `const here = import.meta.url` instead: `new URL(path, here)`.
- A file that isn't there comes back from the dev server as the studio's index.html with status 200, not 404. Check
  the response's content type before reading it.

A module may bring its own build of a package the studio uses too (its own branch of three-mesh-bvh, say). Vite's
pre-bundler keeps one copy a name, so whichever loaded first was served to the studio as well: three-gpu-pathtracer
then failed to load, its `intersectsTriangle` renamed in the host's build. three-mesh-bvh is now left out
of pre-bundling (`optimizeDeps.exclude` in `apps/studio/vite.config.ts`), so each importer resolves its own; a package
that breaks the same way goes in that list, unless both sides should share the studio's copy (`resolve.dedupe`).

## In the studio

- **File > Set Pieces and Assets...** lists each host's set pieces and assets. Open replaces the scene with the set piece's surroundings
  (from `reference`, drawn beside the document, not in it: never selected, saved or edited, and gone with a new scene)
  and its generators; Save writes the generators back into that file. Only the top-level keys whose value changed are
  written anew, so the rest of the file keeps its own layout; guide points are kept to the micrometre. The window says
  where it saved and when, or why it didn't, and the dev server's terminal logs each save. The window also places a new
  generator of any package.
- **Save keeps what the studio doesn't model.** Each generator is written over the one it was opened from, so a key the
  studio has no field for (a `why`, a param no package declares, a point guide's `facing`) stays as it was; the
  generators keep the file's order, new ones after. One whose package no host has is not drawn, and written back
  unchanged. A generator's `id` is its node's name: renaming the node renames it.
- **A generator** is a node whose object is `{ kind: "generator", type, seed, params, guides }`, standing at its pivot.
  Its guides are ordinary objects linked under it: a point is a Point helper, a line or spline a Line, a rect or box a
  two-vertex Line between its corners. Every tool works on them: moving, snapping, editing vertices. Cloning a generator
  clones its guides with it and drives the clone by them; an Instance or Reference clone of one is made a Copy, as what
  it cooks stands where its own guides are. Linking it under another object doesn't move what it cooks.
- **Its settings**, the seed among them, are in the Modify panel, drawn from the package's params; a number param whose
  `step` is a whole number is spun in whole numbers.
- **Its modifiers** work on what it cooks: the Modifier List adds them above it as on any object, and three-modifiers
  (0.3.0 on) carries the host's per-vertex attributes (colour, glow, finish, sway) through each, so its materials still
  read them. A set piece saves them on the generator as `modifiers`, bottom first, each `{ type, ...settings }` as
  three-modifiers takes it and `enabled: false` where one is off: package, guides and stack together are a recipe the
  game cooks the same way, with `applyModifiers` on `meshOf`'s output. The stack runs as every other object's does:
  in Max's object space (z up) about the generator's pivot, so a Bend along Z bends up the piece, about the piece.
  The pivot is the generator node's place (it stands at its first guide when placed; Affect Pivot Only moves it), saved
  with the modifiers as `pivot: { at, rotation? }` in three's world. Both sides build the stack's space as
  compose(pivot.at, pivot.rotation, 1) · makeRotationX(-π/2) and hand it to `applyModifiers` as `frame`
  (three-modifiers 0.5.0 on). A recipe with no `pivot` works about its first guide, in the package's order (a point's
  `at`, a line's first point, a spline's first knot, a rect's `a`, a box's `min`), unturned.
- **Cooking**: any edit cooks the generators again, at most once a frame, those whose inputs changed. World-changing
  ones cook first, as what they build is part of the world the others read. A generator that reads the world cooks
  again when anything else in the scene changes, or a world-changing one before it cooks again or is hidden or shown.
  Its world, as the game gives it, is every drawn mesh but what generators made, apart from the still meshes of the
  world-changing ones cooked before it: never its own last result (cooking against it would cook something else from
  the same inputs), nor what one after it made. A cook that fails is tried again at the next edit.
- What they cook is drawn in place with the host's materials, picked as the generator, and rendered by the path tracers
  with the plain material. It is never kept in the document; a `.3js` keeps the generators and their guides, and draws
  nothing for a package no host has registered.

## Not yet

- Snapping a guide as its spec says (`surface`, `level`, `plane`): guides snap as any object does, with the snaps on.
- Cooking only what a change reaches (`cooked.reach`): world-aware generators cook again on any change.
- The surroundings are only what `reference` builds: for a game's level, its shell, not yet the rooms and
  facade the game also gives its generators.

## Assets

A host's props (a skip, a fridge) can be 3js Studio scene documents: geometry and recipes in the studio's document,
cooked in the app by `@3js-studio/cook` (packages/cook), the same code the studio draws them with. The app depends on
the cooker's packed build (`pnpm run release` in packages/cook, a versioned tarball the app keeps in its repository); the
studio never imports the app beyond its host module.

- **Files.** A folder per asset under the host's `assets` folder, a file per version: `skip/v1.scene.json`,
  `skip/v2.scene.json`, each a whole scene document. **Open** loads one in place of the scene; **Save** writes it back
  (only the top-level keys that changed are rewritten); **Save as New Version** writes the next `v<N>` beside the newest
  and goes on with it open, the one opened left as it was. Which version the app draws is the app's to say. The open
  asset survives a reload, as a set piece does.
- **For an agent**: `open_host_asset` lists a host's asset files or opens one, and `save_host_asset` writes the scene
  as a host's file (then open), back into the open one, or as its next version (docs/scripting.md).
- **Images.** A scene file carries no images. A camera's background (`node.background.image`) may name a path under
  the host's folder (`public/assets/scenes/rock-01/concept.png`), which the studio reads through the dev server and
  the app reads as its own file; an asset key (Alt+B's) lives only in the studio.
- **Units.** An asset says its unit (`"units": "m"`), as every scene does; one without reads as inches, which
  lights and exports would take for its size.
- **What the document holds for an asset.**
  - Nodes as anywhere: primitives with their stacks, splines, and the app's generators.
  - A builder (a generator with no guides) has named outputs: a child node whose base is `{ kind: "output", key }`
    takes the builder's part of that key, and its own modifiers run on it. One modifier record may sit on several
    outputs' stacks (an instanced modifier), so the shell and body of a skip dent with one Noise.
  - A node marked `piece: true` is cooked apart with what is under it, and handed back with its pivot: a lid, a door.
  - `asset.exposed` lists what a use of the asset may set, each a key and a path in the document
    (`modifier:<id>/params/seed`).
  - **Scenes in scenes** (Max's XRefs and Containers are the precedent). Everything is a scene, and a scene placed in another is an instance of it (as Godot has it):
    `{ kind: "scene", file, values }`, the file a version (`fridge/v2.scene.json`), `values` for its exposed settings.
    It is cooked from its file each time, never copied in, in its own unit, and set where the node stands; its pieces
    stay pieces, named under the node (`fridge left/drawer0`). A scene that would place one that places it (itself, or a scene up the chain) is refused, when the caller
    names its own file in `within` (`cookAsset(doc, host, { within: ["kitchen/v1.scene.json"] })`; the studio does for
    the scene it has open); left out, a scene placing itself is cooked one level deep before the refusal. **Place**
    beside each scene in the Set Pieces and Assets window places one at the origin. The cooker reads a placed scene
    through the host's `sceneOf(file)`. Selected, a placed scene shows the settings it exposes in the Modify panel,
    each key once, ranged as the setting it writes, its lengths in this scene's unit; a change is this placement's
    value (`values`), and the scene's own stays its default. A setting nothing reads (a primitive's `segs` where Max's sphere says
    `segments`, a modifier's misspelt setting) is said in `problems`, since the engine would take its default unsaid. An app may call some scenes assets, for what it catalogues and places.
  - `extensions`, on the document or a node, holds the app's own data under its name (`"my-game": {...}`): footprint,
    spots, slots, what drives a piece, emitters. The studio keeps it as it is and never reads it.
- **Load the engine first.** An app awaits `loadModifiers()` from `@open-formats/three-modifiers` before its first
  cook. Without it a primitive with no stack still cooks, but an Editable Poly or any
  stack fails with "Cannot read properties of undefined (reading '__wbindgen_add_to_stack_pointer')".
- **Cooking.** `cookAsset(doc, host, { values })` gives every shown node's geometry in the asset's space by node and
  material key, the pieces apart, and what it couldn't cook. Each node's stack runs in its own Max object space (its
  pivot, Z up) through three-modifiers' `frame`; Conform's `targets` are other nodes' results (`before` their bases, for
  rigid parts that keep their gap); a picked spline (Path Deform's path, Array's spline) is read from the document.
  A builder's output is many parts; its stack runs once over all of them, as Max's does over one mesh (a Bend or an
  FFD deforms the output whole), and each part comes back with its own material. A stack with a Conform runs part by
  part, as its Step and Facing work piece by piece.
  The studio draws builders' outputs through the same cooker, so what is drawn is what the app cooks; checked on a
  crate: the same 150 vertices and bounds in the studio, in the cooker run from the workspace, and from the tarball in
  plain Node. `scripts/check-cook.ts` in packages/cook runs the contract in Node (`pnpm check`).
- **As the studio draws it** (0.2.29 on): a Max primitive's, an Editable Poly's and a shape's stack start from Max's own
  polygons and splines, as the views start them, with a Boolean's operands and a Conform's targets set on each. From
  0.2.30 an Editable Poly's own selection reaches the modifiers above it, and a Boolean's operand is handed over as the
  views hand it, its own stack's polygons, so a cut cooks to the views' triangles too.
- **Instances** (0.2.27): with `{ instances: true }` (or `{ instances: { min } }`), nodes that share an object (Edit >
  Clone's Instance) and a material come out in `instances` as one geometry in the object's own space (Max's axes, Z up, metres; the matrices bring it into three's) and each
  node's place (`nodes`, `matrices`), for an InstancedMesh, cooked once, instead of one mesh each. Never grouped: a
  stack that reads other objects (Boolean, Conform, Path Deform, Loft, a picked spline), a generator, a graph, a placed scene, a
  piece, a mirrored node, a node the timeline moves. Off by default, so an app that doesn't ask sees no change.
- **Animation** (0.2.26). The timeline's named ranges (Time Configuration's
  Ranges, `animation.clips`: a name, start and end frames, Loop) come out of `cookAsset` as `clips`, each:
  - `clip`, a three.js `AnimationClip` whose tracks are `<name>.position`, `.quaternion` and `.scale`: each moving
    node's change from where it was cooked, in metres, about the space its meshes are in (the asset's, or its piece's).
    Hold each node's meshes in an object named `clipNodeName(id)` (its id as three's bindings read a name: an imported
    object's `max:12` has a colon they would read as a path), at rest, and play the clip on those with an `AnimationMixer`;
    blending and handing over between states are the app's. A node linked under a keyed one has its own tracks.
    Places are sampled a frame at a time, so Max's smooth and custom tangents and the out-of-range types come across as
    they play in the studio;
  - `params`, every other keyed value with its path and `sample(seconds)`: above all a number the app keeps on a node
    (`node:<id>/extensions/my-game/wake`, keyed with `set_key`'s `extensions` or a script's `node.key(frame, {
    extensions: { "my-game/wake": 1 } })`, Max's custom attributes), which the app's own shaders read;
  - `events`, the Time Tags within the range (Time Configuration's Time Tags, `animation.tags`), in seconds from its
    start, for the app's statechart.
  Keys on modifiers and generator settings aren't played: each frame would need a cook of its own.
- **Not yet:**
  - a placed scene moving with a piece of the scene that places it, or carrying its own animation;
  - reference and imported bases in the cooker (Editable Poly bases cook from their polygons with their stack since
    0.2.24, and with a Boolean or Conform since 0.2.26);
  - the app's panels and overlays for its own `extensions` (seeing and dragging a spot), and a panel to make and key
    them by hand (Max's Parameter Editor); levels of detail;

