# AGENTS.md

3js Studio: a browser 3D editor on three.js that works the way 3ds Max does. Start with
[README.md](README.md), then [docs/README.md](docs/README.md) for the design docs of the area you touch.

## Familiar, not a copy

Keep Max's behaviour and placement: hotkeys, mouse gestures, what sits where in the command panel,
the stack's order and toggles, the spinners, the viewport layout. The look is ours, so leave Max's
icons, colours and artwork alone. When unsure what Max does, check Max's own documentation, or 3ds Max
itself when you have it (Autodesk's MCP server reaches a running Max), rather than going from memory.

## What goes where

- Behaviour that is right when it matches 3ds Max (reading `.max`, modifiers, primitives) belongs
  to the sibling engine, open-formats (its packages are in `vendor/open-formats`). Ask there rather than reimplementing a
  modifier or patching reader output here.
- The scene document (`packages/scene`) is the source of truth; three.js draws it
  (`apps/studio/src/lib/sceneView.ts`). Edits go through `SceneModel` as path writes, which gives
  undo and multiplayer for free; writing to three.js objects directly bypasses both.
- Keys, gestures, menus and panel layouts are data in `packages/behaviour/data`, bound to action ids,
  so a key and its menu item reach the same action.
- `packages/scene`, `packages/editor` and `packages/viewport` stay free of Vue (and `scene` of
  three.js), so other apps and the Worker can use them.
- World axes are three.js's (Y up); inside each node, objects live in Max's object space (Z up), so
  modifiers act along Max's axes. Views are named and oriented as Max's.

## WebGPU only

The studio and its packages run on WebGPU and nothing else: no WebGL 2 fallback, no code or design for one. Renderers
are made with `webgpuRenderer` (`@3js-studio/viewport`), which fails at once where WebGPU can't start, and the page says
what the studio needs. Use WebGPU-only features freely (compute, WGSL, storage buffers).

## Shared scenes

`apps/studio/server` is a Cloudflare Worker; each shared scene is a room (`SceneRoom.ts`, an
Agents SDK Agent) that validates and orders writes. A protocol change touches both sides
(`src/lib/sync/protocol.ts`). Treat anything a client sends as untrusted. Deploying is the maintainer's
to run.

## Comments and docs

Code comments and the design docs say what a thing does and why, never who asked or where it was
seen: no clients, private projects, people's words or local paths. A reason is written as the reason
("a reload inside the autosave's three seconds dropped the last edits"), not as its story.

## Working here

- The engine and the renderer are copies in `vendor/`, from their own repositories: a change to them is made there.
- `pnpm type-check` is the type gate: wrangler types, then tsrs (TypeScript 7.1's checker) for the app, its `.vue`
  files through Vue's content mapper (`tsconfig.vue.json`), the packages and the Worker.
- A change someone using the studio would notice gets a line under Next in [CHANGELOG.md](CHANGELOG.md), in the same branch: what it does and
  where to find it, in their words.
- Ask before adding a dependency.
- The dev server is `pnpm dev`, on port 8440, and runs the Worker too. Use the one already running
  rather than starting a second.
- How a picture looks is the user's call, not yours. A model's reading of an image misses things
  (a faint line, a wrong shade, missing detail) and feels sure when it is wrong. Whenever the result
  is visual (a render, a look matched to a reference, a UI), give the user what it should look like
  and what it looks like now, side by side in one image, and say what you read in it as your reading,
  not as a verdict. Numbers measured from the image (a mean, a difference, a count) back it up; they
  don't replace the user's look.
