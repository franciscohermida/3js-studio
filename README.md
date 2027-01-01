# 3js Studio

A 3D editor in the browser, built on three.js, that works the way 3ds Max does. It is made for
people whose hands already know Max. It is familiar where that matters: the keys, the mouse, the
four viewports, and the command panel with its modifier stack. It has its own look, and none of
Max's waiting.

**Try it: [3js.studio](https://3js.studio)**. It runs in the browser, with no install and no account.

## What it does

- **Viewports as in Max**:
  - One large Perspective view to start with; Alt+W goes to four and back: Top, Front and Left in wireframe, and Perspective shaded.
  - Max's navigation, keys and orbit options.
  - Wireframe picking.
  - Viewport field of view.
  - Camera views (C), and Ctrl+C makes a camera from the view.
  - Fly mode: hold the right button and use WASD.
- **Modelling**:
  - Standard Primitives made with the mouse, with AutoGrid.
  - Move, Rotate and Scale, with Max's coordinate systems and centres, and the Transform Type-In.
  - Selection as in Max: the Selection Filter, Rectangular, Circular, Lasso and Paint regions,
    Window or Crossing, Selection Lock (Space).
  - Snaps to grid points and lines, pivots, bounding boxes, vertices, edges, midpoints and faces,
    in 2D, 2.5D or 3D, with Max's markers and the Grid and Snap Settings; axis constraints.
  - Mirror, Align and Array, previewed live.
  - The quad menu.
  - Clone (Copy, Instance, Reference).
  - Groups, links and pivots.
  - Editable Poly: vertex, edge, border, polygon and element, with Grow, Shrink, Loop, Ring, Ignore
    Backfacing and soft selection on Max's falloff curve. Every operation of Max's Editable Poly rollouts, among
    them Extrude (also Smart Extrude by Shift+dragging), Chamfer, Bevel, Inset, Bridge, Connect, Cut and QuickSlice,
    checked against Max's own results. The Edit Poly modifier does the same over a live stack.
  - Splines and shapes: Line, the Splines and Extended Splines, Text, and Editable Spline with its levels.
  - The Boolean modifier with live operands.
  - Cables: a lead between two points that lies on what is there, and follows when either end moves.
- **The modifier stack**:
  - Bend, Twist, Taper, FFD, UVW Map, Symmetry, Mirror, XForm, Extrude, Lathe, Sweep, Array, Path Deform,
    Conform and others, through open-formats' modifier engine.
  - Every modifier's sub-objects: gizmos (drawn deformed, as Max draws them), centres, control
    points, lattices and mirror planes.
  - Max-style spinners.
- **Procedural graphs**: geometry built from operators as in Houdini or Blender's geometry nodes, kept in the scene.
- **Scenes inside scenes**: a lamp is a file of its own, placed on a desk, placed in a room. Each says which of its parts can be moved from outside.
- **Things that work**: joints with limits, drawers that slide, IK handles, and the inputs, states and clicks a scene publishes. Play Controls
  tries them in the editor, and a game drives them with `packages/runtime`.
- **Animation**: the time slider, Auto Key and Set Key, the Curve Editor and the Dope Sheet.
- **Materials**:
  - The Slate Material Editor: Max's, V-Ray's and MaterialX's materials and maps, wired as nodes.
  - Textures, and UVW mapping with the UV Editor.
  - The Code Map: a map of your own, written as one WGSL function, its inputs shown as colours and sliders.
- **Lights and cameras**:
  - Plane, disc, sphere, dome, omni, spot and direct lights (with Max's Light Cone), and a Sun & Sky.
  - A physical camera with an optional target and lens shift.
- **Rendering** with path tracers that run in the browser (boa-ray, MuTracer and three-gpu-pathtracer):
  - Render, Render Setup's sequences, or ActiveShade, which keeps rendering while you work.
  - A frame window with V-Ray-style colour corrections, and a film finish (bloom, a shoulder, grain) saved with the scene.
  - Open Image Denoise on WebGPU.
  - Light and materials baked to textures, path traced by boa-ray or as a quick preview.
- **Fog, smoke and steam**: Fog Volumes, their density drawn by any of Max's 3D maps, and Volume Grids, which render OpenVDB files and
  sequences.
- **Plugins**, added to the core as V-Ray and tyFlow are to Max. Three come with it, all experimental and all on the GPU in the tab
  ([plugins/](plugins/README.md)):
  - **Mist**: steam and smoke that go round the scene's objects, written as OpenVDB.
  - **Water**: still water rung by footsteps, exact at any frame.
  - **Dust**: motes in the air as real geometry, blurred by the camera's own lens.
- **Files**:
  - Opens `.max` scenes without 3ds Max, through open-formats, with their layers, groups, instances and
    modifier stacks; opens `.glb`.
  - Saves `.3js`, a zip holding the scene, its meshes and its textures.
  - Exports glTF (procedural materials drawn into images), `.vrscene` (a frame or a range), and a MAXScript that rebuilds the scene in 3ds Max.
  - Projects: a folder holding a production's scenes and the files they use, on your computer or kept by the browser.
- **Shared scenes**: Share copies a link, and everyone who opens it edits the scene live, or only views it: you choose. Each
  person sees the others' cameras and selections.
- **Check Scene**: lists what is wrong or heavy in a scene, worst first.
- **Scripting and agents**: a Script Listener, and tools an agent calls over MCP, joining a shared scene as a person.

It runs on WebGPU alone: current Chrome or Edge, Safari 26, and Firefox 141 or later on Windows (145 on Apple silicon Macs).

What changed lately is in [CHANGELOG.md](CHANGELOG.md), and how the parts work in [docs/](docs/README.md).

## Sibling projects

3js Studio is built on two projects of the same author:

- **[open-formats](https://github.com/franciscohermida/open-formats)** reads, edits and writes the files of proprietary creative software without that
  software: 3ds Max (`.max`), Photoshop (`.psd`, `.psb`) and Illustrator (`.ai`). Each format is
  a Rust crate that runs natively and in the browser. It also implements Max's modifiers for
  three.js, checked against Max vertex by vertex. MIT or Apache-2.0.
- **[boa-ray](https://github.com/franciscohermida/boa-ray)** is a production renderer that reads V-Ray scenes and renders them the way V-Ray does: on
  the GPU (WebGPU) or the CPU, in the browser or from the command line, with Open Image Denoise. It is 3js
  Studio's Render and ActiveShade. Apache-2.0.

Their packages are copied into `vendor/` from their own repositories, WebAssembly built, so this repository builds on its own.

## Setup

The engine (open-formats) and the renderer (boa-ray) aren't on npm yet; their packages are in `vendor/`, WebAssembly built. Node (26.15.1 or later) and pnpm are all it needs:

```bash
pnpm install
pnpm dev          # http://localhost:8440, with the Worker (scene rooms)
pnpm type-check
pnpm build
```

## Deploy

The app and its Worker deploy to Cloudflare as `3js-studio`, on `3js.studio`
(`apps/studio/wrangler.jsonc`):

```bash
pnpm --filter @3js-studio/app deploy
```

Before it, give Next in [CHANGELOG.md](CHANGELOG.md) the day's date and open an empty one above it.

The Worker's name, routes and buckets in `wrangler.jsonc` are the live site's. A fork sets its own before
deploying; the account comes from Wrangler's login or `CLOUDFLARE_ACCOUNT_ID`, never the file. Running it
locally (`pnpm dev`) needs none of them.

Signing in, a dashboard of your scenes and private scenes, as 3js.studio has them, are an account service's, which is not part of this
repository. A studio built without one shows nothing of it and shares scenes all the same; [docs/embedding.md](docs/embedding.md) says how to add one.

## Layout

| Path | What |
| --- | --- |
| `packages/behaviour` | What keys, mouse gestures and panels do, as JSON: actions, a keymap per profile (`max` today), menus and each modifier's panel layout. It is kept as data so another editor can read it. |
| `packages/scene` | The scene document: nodes pointing at objects (a base and a modifier stack), layers, materials and maps, with every value addressable by a path. It is free of three.js. |
| `packages/editor` | The editor's model, free of three.js and of any UI framework: the open scene with undo and redo, actions, keymap matching and selection. |
| `packages/viewport` | Max-style viewports for any three.js scene: one renderer drawing up to four views, navigation from a keymap, grids, shading modes, selection brackets, fly mode, and modal pointer tools stacked over the views. |
| `packages/poly` | Editable Poly's mesh as data: open-formats' mesh bytes to and from the document's mesh, the topology the sub-object levels need (Max's edge numbering, borders, elements) and the Selection rollout's tools. Free of three.js and of any UI. |
| `packages/script` | The scripting API and its MCP tools: objects and handles over the scene document, Max's axes, no three.js, Vue or wasm, so it also runs in a Worker. [docs/scripting.md](docs/scripting.md). |
| `packages/cook` | A scene document cooked to three.js geometry with no editor in it, in a browser or in Node: Max's primitives, modifier stacks, placed scenes, scripted scenes and procedural graphs ([docs/graphs.md](docs/graphs.md)), by the code the studio draws with. What an app ships to draw what the studio edits ([docs/hosts.md](docs/hosts.md)). |
| `packages/runtime` | A scene in a game, driven by what it publishes: inputs to set, events to send, states to read, and three.js objects the game can still change itself ([docs/runtime.md](docs/runtime.md)). |
| `packages/materials` | A scene's materials and maps as three.js materials: the catalogue of families (Max's, V-Ray's, MaterialX's, in MAXScript's names), every map as TSL nodes, and materials made from the document's records, with plain twins for the renderers. Images come from the app (`useMaterialImages`). |
| `packages/renderers` | Path tracers behind one small interface: boa-ray, MuTracer and three-gpu-pathtracer, with the bench that compares them ([docs/renderers](docs/renderers/README.md)). |
| `packages/realtime` | Pieces of a real-time WebGPU renderer, free of Vue: a studio scene baked for a page, its lamps with soft shadows, water, steam and dust, the scene's finish, and GPU timing. An app builds its page from them; the studio's frame window uses the finish. |
| `plugins/` | Mist, Water and Dust, and how a plugin is made ([plugins/README.md](plugins/README.md)). |
| `apps/studio` | The editor itself: Vue 3 and Tailwind v4, with the viewports hosted in a TresJS canvas. `server/` is its Cloudflare Worker (scene rooms on Durable Objects). |
| `vendor/` | Copied in, not edited here: open-formats' packages (`vendor/open-formats`) and boa-ray's (`vendor/boa-ray`), each with its WebAssembly built and its licences beside it; and `vendor/page-mcp` (the page tools' bridge to an agent) and `vendor/r2-sync` (the public bucket's upload), the author's own libraries. A change to any of them is made in its own repository. |
| `docs/` | How the parts work: the scene graph, scripting, procedural graphs, host apps, embedding, the renderers, and the modelling guide agents read. |

The packages are plain TypeScript on three.js, so other apps can use the viewports and the
behaviour data without the studio's UI.

## Where things belong

- **open-formats**: anything that is right only when it matches 3ds Max, such as reading `.max` and
  the modifiers (`@open-formats/three-modifiers`, checked against Max vertex by vertex). A missing
  modifier or a reader problem goes there, never into a local reimplementation here.
- **boa-ray**: the renderer, which reads V-Ray's scene format and renders it in the browser.
- **3js Studio**: how an editor feels and works.

## Credits

3js Studio stands on these projects:

- **[three.js](https://threejs.org)** (MIT): everything drawn in the viewports. The Utah teapot
  primitive is Martin Newell's 1975 model, by way of three.js's TeapotGeometry.
- **[three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)** (MIT), by Garrett Johnson:
  fast picking in large scenes, and the ray casts of the bakes.
- **[MuTracer](https://github.com/pissang/mutracer)** (MIT), by Yi Shen (pissang): one of the path tracers.
- **[three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)** (MIT), by Garrett Johnson:
  another path tracer.
- **[@pmndrs/upscaler](https://github.com/pmndrs/upscaler)** (MIT), by Dennis Smolek and Poimandres: AMD's
  FSR upscaling for ActiveShade.
- **[TresJS](https://tresjs.org)** (MIT): the Vue host for the three.js canvas, with
  **[@pmndrs/pointer-events](https://github.com/pmndrs/xr)** (MIT), by Bela Bohlender, under it.
- **[Vue](https://vuejs.org)** (MIT) and **[VueUse](https://vueuse.org)** (MIT).
- **[Vue Flow](https://vueflow.dev)** (MIT), by Burak Cakmakoglu: the Slate Material Editor's node
  view.
- **[shadcn-vue](https://www.shadcn-vue.com)** and **[Reka UI](https://reka-ui.com)** (MIT): menus,
  dialogs and form controls. **[Lucide](https://lucide.dev)** (ISC): the icons.
- **[Tailwind CSS](https://tailwindcss.com)** (MIT).
- **[Open Image Denoise](https://www.openimagedenoise.org)** (Apache-2.0), by Intel: the denoiser's
  network, run in the browser through **[oidn-webgpu](https://github.com/pissang/oidn-webgpu)** (MIT), by
  pissang.
- **[Hono](https://hono.dev)** (MIT) and Cloudflare's **[Agents SDK](https://github.com/cloudflare/agents)**
  (MIT): the Worker and the shared scene rooms.
- **[open-formats](https://github.com/franciscohermida/open-formats)** and **[boa-ray](https://github.com/franciscohermida/boa-ray)**, sibling projects by the same author (above).
- **[polystrata](https://github.com/pboyer/polystrata)** (MIT), by Peter Boyer, and **[manifold-rust](https://github.com/larsbrubaker/manifold-rust)**
  (Apache-2.0), by Lars Brubaker, a port of [Manifold](https://github.com/elalish/manifold): polygon operations and Booleans, inside open-formats.

Ideas, not code, came from:

- **3ds Max**: how the whole editor behaves. Its documentation was the reference for keys,
  panels and behaviours.
- **Blender**: the outliner, editing and fly navigation. Blender is GPL, so its design was studied
  and none of its code was used.
- **tyFlow**: how plugins sit in the editor, and a simulator made of scene objects.
- **V-Ray**: the frame buffer, its colour corrections, and the light and camera settings.
- **[Pascal Editor](https://github.com/pascalorg/editor)**: how an editor of this kind is put together.

## License

MIT or Apache-2.0, at your option ([LICENSE-MIT](LICENSE-MIT), [LICENSE-APACHE](LICENSE-APACHE)), as
open-formats is.

`vendor/open-formats` and `vendor/boa-ray` carry their own licences and notices. `vendor/page-mcp` and `vendor/r2-sync` are under this repository's licence. `vendor/boa-ray/wasm/src/wasm` carries Open Image Denoise's trained weights (`.tza`), from [RenderKit/oidn-weights](https://github.com/RenderKit/oidn-weights), under Apache-2.0 ([its licence](vendor/boa-ray/wasm/src/wasm/OIDN-WEIGHTS-LICENSE.txt)). The Rust crates compiled into the WebAssembly are listed with their licences in each package's `THIRD-PARTY-LICENSES.txt`.

The Text shape's typeface is Helvetiker, from three.js's examples, after MgOpen Moderna by MAGENTA Ltd., under its
own licence ([packages/cook/src/fonts/LICENSE](packages/cook/src/fonts/LICENSE)), which the studio's site serves at
`/FONTS-LICENSE.txt` and the cooker's build carries beside its code.

`packages/scene` holds ports of NumPy's random number generator and of parts of three.js, and `packages/materials` parts of three.js and of
[shader-skills](https://github.com/gokayfem/shader-skills), with their licences in each one's THIRD-PARTY-NOTICES.md
([scene](packages/scene/THIRD-PARTY-NOTICES.md), [materials](packages/materials/THIRD-PARTY-NOTICES.md)).

## Trademarks

Autodesk and 3ds Max are trademarks of Autodesk, Inc. V-Ray is a trademark of Chaos Software.
Adobe, Photoshop and Illustrator are trademarks of Adobe Inc. Houdini is a trademark of Side Effects
Software Inc. (SideFX). Blender is a trademark of the Blender Foundation. tyFlow is Tyson Ibele Productions'. 3js Studio is not affiliated with or endorsed by
any of them. The names are used only to say what it works like and which files it reads.
