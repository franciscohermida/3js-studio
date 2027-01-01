# Plugins

Techniques added to the studio's core, as V-Ray and tyFlow are added to 3ds Max's: simulators, renderers, bakers, importers.
The core is modelling, materials, the viewport, time, projects and the data types several plugins share (the volume from a file, the
Fog Volume); each plugin is a folder here, built with the studio, that adds to the core through its registries and talks to other
plugins only through the scene. The studio starts
without them; each is loaded when a scene uses it or a person turns it on.

## What a plugin is

```
plugins/<name>/
  plugin.json        what it is: name, label, about, experimental, needs, and what it adds
  studio/index.ts    its studio side: `activate()` registers what it adds; loaded on demand
  server.ts          its local-server side (optional, development only: a plugin works without it, in the tab)
  README.md          what it is, how it works, why
  AGENTS.md          how an agent uses it
```

`plugin.json`:

| Key | What |
| --- | --- |
| `name` | its folder's name, and how scenes and tools name it |
| `label`, `about` | how the studio shows it |
| `experimental` | still being found: said so in Create and the menus |
| `needs` | what it needs besides the page (none so far: plugins run in the tab) |
| `adds.objects` | the object types it registers (the type names scenes keep): the studio loads the plugin when a scene uses one |
| `adds.windows`, `adds.actions`, `adds.pageTools` | what it registers, for the `plugins` page tool to say |
| `adds.demo` | the action that opens its demo scene |

## What it adds to, and where

| Registry | Where | What for |
| --- | --- | --- |
| Object types | `registerHelperSpec` (packages/scene helpers.ts) | Create makes them, Modify shows them, scripts make them by type, `objectSpec` finds them |
| Create's list | `registerCreateEntry` (apps/studio/src/lib/plugins/plugins.ts) | a subcategory of a category's list (Geometry > Mist) |
| Modify | `registerObjectPanel` | the object's settings laid out by the plugin, in place of the plain list |
| Its look in the views | `registerHelperIcon` (lightView.ts) | lines in the object's space (Max's axes) |
| A volume it renders | `registerVolumeSource` (volumes/fileVolume.ts) | a volume from an OpenVDB file or sequence, from the object's settings: drawn as its box in the views, rendered by boa-ray in the tab and in exported scenes |
| Floating windows | `registerWindow` | mounted beside the studio's own |
| Menu actions | `registerPluginAction` | an action (keys, menus, `run_action`), on the plugin's menu |
| Page tools | `registerPageTools` | offered to agents beside the studio's own |
| A mesh it draws itself | `sceneView.spaceOf(id)` (apps/studio/src/lib/sceneView.ts) | the object's own space (Max's axes), hidden with it: a mesh hung there with `setRenderMaterial` is drawn and rendered as any mesh (Water's surface) |
| Work a picture waits for | `waitBeforeDrawing` (apps/studio/src/lib/settled.ts) | a render or a picture waits until the plugin has made the frame shown (Water's cook) |
| Work a render needs first | `beforeRender` (apps/studio/src/lib/settled.ts) | called with the render's camera and size before any render, export or tracer reads the scene: what renders and the views don't draw (Water's full mesh, on the render-only layer) |
| A mesh for the views alone | `userData.viewsOnly` on a mesh | the views draw it, no render takes it: a lighter mesh, or one whose vertices live on the GPU (Water's views' mesh, written on the page's device) |
| The page's GPU device | `viewports.value.renderer` (its WebGPU backend's device) | compute a plugin does on the device the views draw with, so what it makes is drawn where it is made (Water's cook) |
| Its local-server side | `plugins/<name>/server.ts` exporting `server` | routes of the dev server (apps/studio/vite.config.ts loads it); `rootOf` and `insideRoot` from apps/studio/projectsPlugin.ts keep it inside a registered project |

## When it loads

The page starts with the core alone. A plugin loads when:
- **a scene uses it**: a node's object type is one its manifest adds (as Max loads a plugin for a scene that names its class);
- **it is turned on**: Customize > Turn On *label* (kept in this browser), or the `plugins` page tool's `on`.

A scene that names an object type no plugin here adds keeps the object, drawing nothing, and `plugins` lists it as missing. The plugins'
code is the studio's: Vite finds `plugins/*/plugin.json` and `plugins/*/studio/index.ts` at build time
(`import.meta.glob`), `apps/studio/tsconfig.json` type-checks them with the app, and a checkout without this folder has
none.

A plugin's files import the studio's by relative path (`../../../apps/studio/src/lib/studio.ts`) and the packages the studio has
(`vue`, `three`, `@3js-studio/scene`), resolved from the studio (`resolve.dedupe` in vite.config.ts, `paths` in apps/studio/tsconfig.json).

## A plugin in another repo

An app can keep a plugin of its own, for the studio on that machine: `apps/studio/hosts.local.json` lists its folder, beside the hosts
([docs/hosts.md](../docs/hosts.md)), by full path.

```json
{ "plugins": ["/path/to/my-app/studio-plugin"] }
```

The folder has the same `plugin.json` and `studio/index.ts`. The dev server reads the list as it starts; a build carries none of them, so a
scene opened at 3js.studio keeps such an object and draws nothing for it. The page may read files under the package the folder is in
(its nearest `package.json`), and the plugin may start workers and import pictures from there.

It imports nothing of the studio's. `activate(studio)` is handed what it may use, and `three` is the studio's own copy:

| Handed | What |
| --- | --- |
| `registerObject({ type, label, settings })` | an object type, listed in `adds.objects`: its settings are the scene's (saved, undone, in Modify, set by scripts) |
| `registerCreateEntry(category, label, types)` | where Create lists it |
| `registerPageTools(tools)` | tools for agents, `run(args)` |
| `onChange(type, changed)` | `changed(id, settings)` for each object: now, when its settings, its space or the scene's unit change, and with nothing once it is gone |
| `spaceOf(id)` | where its drawing hangs (Z up, in the scene's unit), counted as the object's: picked, framed, rendered |
| `edit({ type, id?, name?, position?, settings })` | makes one or changes one, one undo step; `onChange` has been called when it answers |
| `objects(type)` | the scene's, with their settings |
| `waitBeforeDrawing(wait)` | what a picture or a render waits for |
| `setRenderMaterial(mesh, material)` | what a mesh renders with, where the views draw it with another |
| `redraw()` | after hanging something anew: the views draw again, and an open render follows |
| `say(id, words)` | a line under the object's settings in Modify |
| `metresPerUnit()` | the scene's unit |

The types are `HandedStudio` in [handed.ts](../apps/studio/src/lib/plugins/handed.ts); a plugin keeps the part it uses in a file of its own.
Many copies of a mesh go in an `InstancedMesh`, which every renderer draws as copies. When its code changes the page says so, and the
next load has it. An object inside a placed scene draws nothing yet, nor does one in a wireframe view.

## The plugins

All three are experimental: they work and are used, and their settings may still change. They were first made for one short film of a
door standing in dark water, which is why their demos show it. "The film" in their files is that one, and their defaults are its
settings.

| Plugin | What |
| --- | --- |
| [mist](mist/README.md) | Steam and smoke from the scene's objects, simulated on WebGPU in the tab |
| [water](water/README.md) | Still water rung by footsteps, exact at any frame, cooked on the GPU in the tab |
| [dust](dust/README.md) | Motes in the air as real geometry, drifting and settling, traced by boa-ray with the camera's own lens |

## What plugins share through the scene

Plugins never call each other; what two of them read is a core object of the scene. **Footsteps** (packages/scene footsteps.ts, the
studio's footsteps.ts): a Footstep helper is where a foot lands, its turn the walk's way, its frame, foot and strength; Create >
Helpers > Footsteps places one, Animation > Footsteps Along Path spaces them along a shape, the `footsteps` page tool does both, and
`stepsIn(doc, object)` reads them in an object's own space. Water's surface rings at each; Mist's walker follows them through the
steam. Mist's solids and emitters are scene objects too: any object picked stands in its air, and its Mist Emitters are objects of its own.
