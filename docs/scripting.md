# Scripting and agents

One surface for people and agents: `packages/script`, objects and handles over the scene document, as MAXScript is to
Max. It has no three.js, Vue or wasm, so the same code runs in the page and in a shared scene's Durable Object. Every
call is path writes through the document, so what a script does undoes, saves and shares like any edit.

Axes are Max's wherever a position, turn or scale is given: Z is up. The document's world is Y up, and this package is
the one place that crosses over.

## In the page

**Scripting > Script Listener** (F11). Enter runs, Shift+Enter breaks the line, Up and Down step through what ran. A
script runs as one undo step, taken back whole if it throws or would leave the document broken, with `studio` in hand. One that uses `await` lets go of the page as
it waits, so the views redraw between its edits, and its edits are still one undo step when it ends, or all taken back if it
fails. A handle's `pos`, `rotation` and `scale` write through
(`pot.pos[2] = 5` moves it), `node.params.width = 2` sets it, and a property or parameter a handle doesn't have is refused
with the one meant. What a script prints with `console.log` comes back to an agent's `run_script` as `logs:`. Selecting, the time, running an action and framing the views wait until a
script's step has closed, since the views hear of its edits only then. Macro Recorder prints what you do as `studio.set(path, value)`
lines. In the browser's console, `studio` is the same object.

```js
const pot = studio.teapot({ name: "Pot", radius: 25 });
pot.addModifier("bend", { angle: 40 });
pot.key(0, { pos: [0, 0, 0] });
pot.key(30, { pos: [50, 0, 20], rotation: [0, 0, 90] });

const hoop = studio.circle({ name: "Hoop", radius: 40, pos: [0, 60, 0] });
hoop.addModifier("extrude", { amount: 10 });
hoop.material = studio.material("openPBR", { name: "Leaf", params: { base_color: "#30a050" } });

studio.node("Pot").pos = [10, 0, 0];
studio.select("Pot", "Hoop");
studio.time = 15;
studio.action("render.production");
```

| Call | Does |
| --- | --- |
| `studio.box(…)`, `.sphere`, `.circle`, `.omniLight`, `.physicalCamera`, … | Makes that object: `{ name, pos, rotation, scale, wirecolor, …its parameters }` |
| `studio.create(type, options)` | The same by name; a wrong type or parameter says what there is. A parameter goes by its name or by its label in the Modify panel, as MAXScript mostly names it: a light's `multiplier` is its `intensity` |
| `studio.line(points, { closed })` | A Line; a point is `[x, y, z]` or `{ point, in, out }` |
| `studio.poly(vertices, polygons, { materials })` | An Editable Poly from points (object space, Max's axes) and polygons (vertex indices, counter-clockwise seen from outside): a cage for Edit Poly and TurboSmooth, or a loft between outlines sampled alike |
| `studio.graph({ output, nodes, settings }, { name, pos })` | A procedural graph object ([graphs.md](graphs.md)): nodes by names of your own (without `/` or `|`, as they are part of a path), `{ op: "sphere@1", params, inputs }`, `inputs` naming the nodes wired in and `output` the one it is. `graph_operators` lists the operators, `script_reference "graph"` has the rest |
| `studio.material(type, { name, params, maps })` | A material's id (OpenPBR when no type is given); `maps` feeds settings from maps by name: `{ base_color: studio.map("checker") }`. A Multi/Sub-Object's slots take materials, one for each material ID: `studio.material("multi", { params: { count: 2 }, maps: { slot1: "Steel", slot2: "Glass" } })` |
| `studio.map(type, { name, params, maps })` | A map's id: any type of `script_reference "materials"` (Max's, V-Ray's, MaterialX's `mx_*` nodes, wired by `maps`). A bitmap's `angle` (W Angle, degrees) turns the picture clockwise about the map's middle, after its offset and before its tiling, as in Max; a normal map's relief stays along the surface, a height's turns with its picture. `breakUpTiling: true` lays a repeated picture in random overlapping patches, so a wide floor shows no grid; `patchTurn` (0 to 180 degrees) is how far each may turn. Give a material's colour, roughness, height and normal maps the same values, tiling and offset, and pictures of one shape, and they break up in the same places |
| `studio.map("code", { params: { code, wear: 0.4 }, maps: { paint: "Tiles" } })` | A map of your own: one WGSL function of the surface point, whose own parameters (`paint: vec3f`, `wear: f32`) are its settings and map slots (`script_reference "map:code"`: what it is given, and a library of noises, patterns and blends to call). A mistake comes back in the answer with its line. How to write one: [modelling/notes/code-maps.md](modelling/notes/code-maps.md) |
| `studio.materials()`, `.materialOf(name)`, `.maps()` | The scene's materials and maps: settings, wired maps, the objects using a material, unused or not |
| `studio.setMaterial(name, params, maps)`, `.setMap(…)`, `.deleteMaterial(name | "unused")`, `.deleteMap(…)` | Changes one in place (merged, checked; a map slot set to null unwires it); deletes one, emptying the slots that held it, or every unused one. A slot the type hasn't got, a map where a material goes (or the other way round), and one that isn't in the scene yet are refused at that line, by `studio.set` on a slot's path too (`material:<id>/maps/slot1`), which takes the id, not the name |
| `studio.fogVolume({ densityMap })`, `node.params.densityMap = …` | A Fog Volume's Density Map (V-Ray's Density texture): a map's name or id, `{ type, params }` for a new one, or `""` for even fog. It renders Max's Noise, Smoke and Cellular through space (`coords: "World XYZ"` or `"Object XYZ"`, offsets `offsetX`…`offsetZ`), and Gradient and Gradient Ramp planar (`coords: "Planar from World XYZ"` or `"Planar from Object XYZ"`, `uOffset`, `vOffset`, `uTiling`, `vTiling`; a Gradient Ramp's `flags`, 2 to 7, each `flagNPos` 0 to 100 and `flagNColor`), with any of these wired into their colours (`studio.map("noise", { params, maps: { color2: gradient } })`); anything else renders as even fog, said in the render's warnings. Its offsets keyed (`studio.set`/`set_key` on `map:<id>/params/offsetX`) make the fog drift |
| `studio.volumeGrid({ file, grid, density, color, anisotropy, scatterGI })` | V-Ray's Volume Grid: a volume from an OpenVDB file or `####` sequence, `density` its Density × (extinction a scene unit at the file's density 1); its box is the file's own |
| `studio.unwrap(node, { mode })` | UVs laid out automatically (an Unwrap UVW on top, as the UV Editor's Unwrap): `"normal"` for texturing, `"lightmap"` for baking; on an object already drawn |
| `studio.node(nameOrId)`, `.need`, `.nodes()` | Handles |
| `studio.timeRange({ start, end, fps })` | Time Configuration |
| `studio.renderSettings({ width, height, passes, time, rangeStart, rangeEnd, every, camera, reflectCaustics, refractCaustics })` | Render Setup; `camera` is View to Render, by name (null for the active view); the caustics are V-Ray's GI caustics, both on by default as in 3ds Max |
| `studio.step(label, fn)` | One undo step |
| `studio.get(path)`, `studio.set(path, value)` | Any document path; undefined removes, except a map or a material something still holds (`deleteMap` and `deleteMaterial` do both) |
| `studio.summary()` | The scene as JSON |
| In the page: `.selection`, `.select(…)`, `.time`, `.action(id)`, `.zoomExtents()` | What needs a browser |
| In the page: `await studio.image(url)` | Fetches an image and keeps it with the scene; the key a Dome light's `image` or a bitmap's `asset` takes |

A handle has `pos`, `rotation`, `scale`, `name`, `wirecolor`, `material`, `parent`, `hidden`, `frozen`, `params`,
`modifiers`, and `move(by)`, `param(name, value)`, `addModifier(type, params)`, `modify(which, params)`,
`enableModifier(which, on)` (false turns a modifier off, as the light bulb in the stack: the object is as if it weren't
there, its settings kept; true turns it on again; setting `enabled` or a setting in `params` on one of `modifiers` does the
same as these two), `deleteModifier(which)` (a modifier's settings by name or panel label; a name it lacks is refused with the list;
settings that name other objects take them by name, id or handle: Conform's `targets` and `before` as lists, Path
Deform's `path` and Array's `referenceSpline` as one spline; length settings left out take Max's defaults in the
scene's unit),
`boolean(operation, ...operands)`, `key(frame, values, kind)`, `offsetKeys(frames)`, `outOfRange(type)`,
`clone({ mode, pos | move, rotation, scale, name, keyOffset })`, `delete()`, `summary()`.
A clone is a `copy`, an `instance` (one object for both: a change to either's parameters or stack changes the other)
or a `reference`, and keeps its animation, except what it is placed anew by (`pos`, `rotation`, `scale`); one `move`d
from its source keeps the whole path it travels, moved with it. `key` takes `pos`, `rotation`, `scale`,
base `params`, `modifiers` by the modifier's type or id (`{ twist: { angle: 300 } }`), and a graph object's own
`settings` (`{ grown: 0.2 }`); keys show at the current frame
at once. `key` returns the handle, so keys chain; its `kind` is "smooth" (the default), "linear" or "step".

**A joint** is the one axis a part turns about at its pivot, or slides along, and how far. From then on every turn or move of it is about or along that axis and stops at its limits:

```js
const arm = studio.node("Arm");
arm.joint = { axis: "y", from: -15, to: 35 }; // degrees; an axis of the object's own, or [x, y, z]; no from and to, no limits
arm.joint.angle = 60; // stops at 35
arm.publishJoint({ key: "arm" }); // a number the scene is driven by, its limits the range
arm.joint = null; // taken off; the part stays as it stands
const drawer = studio.node("Drawer");
drawer.joint = { kind: "slide", axis: "y", from: -0.35, to: 0 }; // in the scene's units, along its own axis as it stands; it may still be turned
drawer.joint.distance = -0.2; // `distance` where one that turns has `angle`
drawer.publishJoint({ key: "drawer" }); // needs its limits: they are the slider's two ends
```

**A click** on an object sets off an event or a switch that the scene publishes, in a game and in Play Controls:

```js
studio.node("Switch").click = "flip"; // an event's key (a trigger) or a switch's (a boolean); [] or null for none
studio.node("Sash").click = ["raise", "lower"]; // several: of those, the first the scene publishes that does something then
```

It covers what is linked under the object too. The events themselves are published in Utilities, Published Controls, or by `publish_controls`.

**An IK handle** moves the arm that such parts make. It is an ordinary helper under the part at the end, and any object there can be one:

```js
const h = studio.node("Shade").createHandle({ name: "Head" }); // at the wrist, pointing as the light in it does; exposed. `joints: 3` stops at the third up
h.worldPos = [0.4, 0.1, 0.6]; // the arms bring it there, the head pointing as it did
h.worldRotation = [0, 30, 0]; // the head alone turns
studio.node("Bulb").handle = {}; // that light is one now; null, and it isn't
studio.inside("Desk/Lamp/Head").worldPos = [0.4, 0.1, 0.6]; // of a placed scene, nothing published: changed "pose", revert("pose")
```

What it can't reach it comes as near to as it can: read `worldPos` after. Its joints are what is written, never its own place. An arm with no
wrist has no place a script can tell by itself, so give `at`, in the part's own frame.

Keys on its rotation are held as they play: the part stops at the limit, the keys keep what they were given.

**An exposed object** is one that whoever places the scene can move there. What a scene that is placed here exposes is worked on by the names to it:

```js
studio.node("Lamp").expose({ kind: "lamp", doc: "Stands anywhere on the desk." }); // in the desk's scene; `unexpose()` takes it off
const lamp = studio.inside("Desk/Lamp"); // in a room that places it; "Desk/Lamp/Bulb" for what the lamp's own scene exposes
lamp.move([0.1, 0, 0]); // also pos, rotation, scale, hidden, and values where it is a placed scene
lamp.changed; // what differs from the desk's own file
lamp.revert(); // all of it back, or one: revert("position")
studio.node("Desk").inside(); // everything it exposes
```

It is kept on the placement in the open scene; the desk's file stays as it is. `pos` is under its parent in the desk's scene, in this scene's
units. What an input of the desk sets is refused, naming the input. Agents have the same as tools: `list_scene` gives what each placement exposes, `transform_object` takes
`"Desk/Lamp"`, and `expose_object`, `placed_object` and `make_scene` do the rest.

**Standing on a point.** An object can stand on another, or on a point of it, and follows it from then on, turned as it is:

```js
studio.node("Cup").standOn("Tray/Rim"); // any object, a Point helper, or one that a placed scene exposes
studio.node("Cup").standOn("Tray", { keep: true }); // where it is now, and along with the tray from there
studio.node("Cup").standsOn; // { point: "Tray/Rim", says }; `gone: true` where the point has gone, and it stayed where it was
studio.node("Cup").standOn(null); // lets it go, in place
```

It isn't linking: the tray needn't be its parent, and may be inside a placed scene. Moved afterwards, it keeps its new distance. Two that
would follow each other are refused, by name.

**A Cable** is a lead between two such points, which lies on what is there:

```js
const wall = studio.create("point", { name: "Wall Lead", pos: [1.4, 0.6, 0.3], rotation: [90, 0, 0] }); // Z is the way the cable goes
const lead = studio.cable({ name: "Lamp Lead", from: "Lamp/Lead", to: wall, length: 1.8, thickness: 0.006 });
lead.params = { stiffness: 0.3, via: ["Desk Hole", { point: "Clip", held: true }] }; // passes by one, carried by the other
lead.cable; // in the next call: { from, to, long, shortest, liesOn, says }, and `taut` or `stuck` where something is wrong
```

A device exposes a "Socket" (or "Video socket", "Power socket") at the mouth a plug goes into, Z straight out of it. A plug, or a device whose lead
is fixed, exposes a "Lead" where the cable leaves, Z the way it goes. So a plug stands on `"Monitor/Video socket"`, the cable leaves from
`"Video Plug/Lead"`, and both go with the monitor.

It settles after the script, off the page's thread, into the same undo step; `script_reference "cable"` has every setting. Agents have `create_cable` and
`stand_on`, and hear in the answer, under `cables`, what each lies on, how long it is beside the shortest way, and where it couldn't be laid clear.
A script run with no studio open (Node, a scene made of a script) leaves it to whoever opens or cooks the scene; `layCables` of
`@3js-studio/cook` lays them there.

`boolean("subtract", "Drill001", "Drill002")` takes other objects out of this one (or "union", "intersect", "split",
"merge", "attach", "insert") through its topmost Boolean modifier, adding one if there is none, and hides them, as
picking operands in the panel does.

**Passing a move along.** `outOfRange("cycle")` makes an object's keys repeat before the first and after the last
("pingPong" plays them forward and back, "constant" holds the ends again): Max's Parameter Curve Out-of-Range Types. A
cycle that ends on the value it began with is passed without a stop. `clone({ keyOffset: 6 })` gives the clone the same
keys six frames later, and `offsetKeys(frames)` moves an object's own. Together they make a loop from one keyed object:

```js
const slab = studio.box({ length: 20, width: 20, height: 4.4 });
slab.key(0, { pos: [0, 5, 0] }).key(30, { pos: [0, -5, 0] }).key(60, { pos: [0, 5, 0] }).outOfRange("cycle");
for (let k = 1; k < 10; k++) slab.clone({ mode: "instance", move: [0, 0, 4.4 * k], keyOffset: 6 * k });
```

A first key away from the segment's start also keys the start, as Auto Key does, which a cycle then repeats: key the
source from the segment's start and offset the clones, rather than keying each clone at its own time.

```js
const tower = studio.rectangle({ length: 24, width: 24, cornerRadius: 3 });
tower.addModifier("extrude", { amount: 100, segments: 30 });
tower.addModifier("twist", { angle: 90 });
for (let k = 1; k < 10; k++) tower.clone({ mode: "instance", move: [k * 40, 0, 0], scale: [1, 1, 0.5 + k / 10] });
```

## For agents

Two sets of the page's tools, on the dev server: `/__mcp`, every tool (83, about 32,000 tokens of schemas), and
`/__mcp-lean`, ten (about 3,600): `modelling_guide` for how to model well, `script_reference` to read the API in brief,
`run_script` to build, `measure`, `mesh_check` and `look` to check, `undo` to step back, `new_scene` to start one, and `pages` and `use_tab` for the tab. The lean set is a few tools and one
language; in testing it passed as many tasks in fewer calls. Both reach
the same tab and the same tools; only what is listed changes (apps/studio/vite.config.ts).

**Looking one thing up.** `script_reference` with a `topic` answers for one object or modifier (its settings, with units, ranges and
defaults), one material or map (in the page), or one call by its name. `text`, `line`, `tubeAlong`, `poly`, `unwrap`, `bake`,
`bakeLight`, `bakeMaterial` and `createShape` answer with their use, what they take, the defaults and an example that runs in an empty scene (a list where each
script is a call of its own, since the page draws the objects between them); any other call the brief names answers with the lines
that name it. A topic goes by any case, a modifier by its panel name too ("Unwrap UVW"), a call as a script writes it (`studio.text`). One there isn't
is refused with the nearest names and the list.

**A material's images.** `bake_material` (page tool) bakes base colour, roughness, metalness, emission, `normal` and `height` in one call: on `nodes`' own UVs, or a `material` by itself on a flat square,
`tile: { metres: 4 }`, no object needed. It answers with each image's asset, the height's black and white in metres (`height: { black: -0.2, white: 0.2 }`), whether a tile `repeats` with how far its
`edges` are apart, and `notes` on what isn't as the views draw it. `folder` writes the PNGs and a `.json` record of all that. A long one says `done: false`; call it again with `wait: true`.
`studio.bakeMaterial` is the same in a script; one sent through a shared scene gives the
objects their material and gets no answer back, and that scene's agents have no `bake_material`: a tile and files need an agent connected to the studio itself.

**Path traced light.** `bake` with a path traced recipe (`"lightmap-traced"`) takes seconds to hours, and is baked in the tab. The answer has the passes, the noise reached as a share of the light, and `warnings`.

**The modelling guide** ([modelling/](modelling/README.md)) comes with the connection, from the dev server and from a
shared scene alike; nothing is installed. A client that loads skills from an MCP server (the Skills extension, on MCP's
revision 2026-07-28: Claude Code in an interactive session, for one) lists it as the skill `modelling`. Any other finds it
through the server's instructions and one tool: `modelling_guide` answers the rules and the index of notes, and `{ note }`
one note. WebMCP and `window.studio` have the tool. The rules are about 1,800 tokens, read once; a note is 240 to 1,900,
read when the model has that feature. `packages/script/src/guide.ts` makes both from the files, and `mcpModern.ts` answers
the newer revision; a request in an older one is answered as before.

The same things as typed tools (`packages/script/src/tools.ts`): list and read the scene, make objects, place them, set
parameters, stacks, materials with their maps, a map in an object's map slot (`set_map_slot`: a Fog Volume's Density Map, by
map name or `{ type, params }`), clones and arrays of them (`clone_object`), keys (modifier settings too),
aim at a target, Render Setup (`set_render_settings`), and read or write any path.

Every writing tool in the page (`create_object`, `add_modifier`, `boolean`, `poly_edit`, `run_script` and the rest) answers
with a second part, `geometry`: for each object its step touched (through its node, its object, its modifiers, or a
Boolean operand it moved), the size in Max's axes (the scene's units, as `measure`'s answer names them), the triangles, whether the surface is closed and manifold, and its
problems (open edges, non-manifold edges, faces wound against their neighbours, triangles inside out, a closed surface facing in
throughout, slivers on bends) or that it draws nothing (`empty`). An agent checks a step from the answer, without a `measure` or
`mesh_check`. Hidden objects, lights and cameras are left out; past 12 objects, how many more. The check counts each edge by the
direction its faces run it: one face is a hole, two running it the same way are faces wound against each other, and two each way
are two solids touching along an edge (a Boolean's parts meeting there), which is noted and not a fault. A closed object carries
its `volume`, signed: negative is a surface facing in throughout, noted as inside out. `pieces` (parts no edge joins) and, closed,
`genus` (holes through it) are given where they aren't 1 and 0, so a part a union left floating, or a hole meant to be blind,
shows. One with problems has a `severity`: `broken` (non-manifold or wound against itself, or open where it isn't a Plane),
`renders-black` (triangles inside out or a surface facing in, which a path tracer shows from behind) or `cosmetic` (empty
triangles, slivers on bends). `almostTouching` lists what the step left within 2% of the smaller one's size of a shown
neighbour without touching it (`gap` and the two closest points): a handle left floating off its mug. It looks at the nearest
16 pairs by their boxes, for at most 0.3 s, and is never a reason to refuse. An object's `notes` also name each Boolean operand that
was applied but did nothing useful, with the operand's name: "the cut misses the part: it removes nothing", "the added piece
doesn't touch the rest: it stays a separate piece", "the operand doesn't overlap the part: nothing is left" (decided by volume and
pieces, so a cutter inside the part's box that misses its shape is caught too). A note isn't a fault: the result is right, just
likely not what was meant, and strict doesn't take the step back for one. The Boolean's panel says the same under the operand. A setting given to a modifier turns on
the switches it hangs on (a Bevel's Level 2 Height its Level 2, a Chamfer's Min Angle Value its Min Angle, a Noise's Roughness
its Fractal, a Smooth's Threshold its Auto Smooth), and so does one given to an object, made or changed (an Ellipse's or an
Egg's Thickness its Outline, a camera's Focus Distance its Custom Focus, a Sun's Sky Multiplier its Sky; a Corner Radius 2
turns Sync Corner Fillets off, a Direct light's cone its Overshoot), unless the switch is given in the same call, or the setting is given as the 0, true or
false it has anyway (for an object, any 0 but a Corner Radius 2 or a cone's, where it is a size as any other: a sharp inside corner; a new Chamfer starts with Limit Effect and Min Angle on, at 35°, where Max's starts with them off), by the
panel's own rules (`packages/behaviour/data/panels`, which also grey the setting there), in scripts and tools alike; a tool's answer lists them as `turnedOn`. With `strict: true` any
writing tool takes its step back, and refuses it, when it leaves an object it touched open, non-manifold, wound against itself,
inside out or empty that wasn't so before (a new object counts as not so before): a step on something already open, such as a
Plane, passes, and so does a Boolean that leaves two solids touching along an edge.

**Loft** is Max's, as a modifier on its path (a spline or shape): `add_modifier` on the path with `shapes: [{ at, shape }]`,
each shape (a spline or shape, by name) at a level along the path in percent, blended from one to the next; `scaleX`,
`scaleY`, `twist`, `teeterX`, `teeterY` and `bevel` are curves along it, `[{ at, value }]` (Scale in percent, Twist and
Teeter in degrees, Bevel a length; a Y curve left out follows X). Shapes are kept by node, as Get Shape keeps them in the
Modify panel, so the Loft follows a shape as it is edited.

`poly_select` with `keep: true` keeps what it picks as that Edit Poly's (or Editable Poly's) sub-object selection, left at
its level, so the modifiers above act on those parts alone (Max's route to a Chamfer on a box's top edges only); a game's cook
passes it up the same way (cook 0.2.30).

`place` moves an object by its drawn box against another or a coordinate: `on` another (resting on its top, `centered`,
`gap`), or `align` rules ({ axis, edge, to, toEdge } or { axis, edge, value }), so an agent says "on the table" or "flush
with the wall" instead of working out coordinates.

What an agent can build is listed by the tools themselves, and the page's MCP instructions point to them, so an agent
that has never seen this repository finds them: `list_object_types` (each type's parameters with `type`),
`list_modifier_types` (all 41 modifiers grouped by what they are for, each with a line on its use, a modelling guide
in Max's habits, and one modifier's settings with `type`), `graph_operators`, and in the page `list_actions` (every
action this build runs, with its label, description and Max key; `search` narrows it). They exist because agents that
saw only a dozen modifier names went straight to Editable Poly and cut by hand what a Boolean, a Shell or a Chamfer
does as one live step. The guide is `packages/script/src/catalogue.ts`. A Boolean's operands go through
`boolean` (`node.boolean(operation, ...operands)` in a script): they stay objects of the scene, hidden, and the cut
follows them.

- **In a shared scene, over MCP.** Share panel > Copy agent address gives
  `https://<host>/agents/scene-room/<room>/mcp`. Streamable HTTP, a JSON answer each, no extra package. The agent joins
  as one more person: it is in the people list with a colour of its own, each step shows over the views for a few seconds
  as it lands ("create material Blue Glass", with Undo), what it just touched shows as its selection,
  and each tool call is one step that anyone in the room can take back (Undo beside its name), or the agent itself
  (`undo_my_last_step`). `add_image` fetches an image by its https address (a sky's HDR or EXR, a texture; at most
  48 MB, 24 MB when its server doesn't say the size; one at a time in a room; redirects only to https) into the room's files and returns the key a Dome light's `image` or a bitmap's `asset` takes, since an agent
  has no way to upload one. The room's link is its key, as it is for people; another site's pages are refused. Where the link doesn't let anyone edit (a view-only or a private
  scene), whoever shared or owns it copies the address with a second line, `Authorization: Bearer agent-…`: a header to send with every request, that lets their agents edit this one scene for 12 hours, or until they press Take back in the
  Share panel or the Agent window. Those agents' scripts and pictures go to that person's own tab, and once the key has ended every call is refused and says so. Agents that
  go quiet for ten minutes leave. A room may sleep between an agent's calls: the agent and its steps are kept in the room's
  storage, except a step too big to hold there (about 600,000 characters), which lasts while the room is awake; its undo is
  then refused once, and the next takes back the step before it. A room holds 16 people,
  agents among them, and at most 4 agents; a session begins with `initialize`, and an agent without one is the room's one
  anonymous agent. MCP's newer revision has no sessions: there an agent is known by its address and client, and each edit's
  answer names its step (`step: …`), which `undo_my_last_step` takes. A tool call that would break the document is refused and taken back, in the page too; calls are limited per address, 600 a minute.
- **The page you have open, from an agent on this machine** (development): the dev server serves the page's tools as
  an MCP server at `/__mcp` (`@boxofapps/page-mcp`, a small bridge from a page's tools to MCP), and a call goes to the
  studio tab looked at last, over Vite's own websocket, its answer back the same way: the same tools the page offers
  WebMCP, plus `pages`. Local requests only. Connect Claude Code once, on this machine:
  `claude mcp add --transport http --scope local studio-page http://localhost:8440/__mcp`. `capture_views` takes a
  view alone (`"perspective"`, a view's kind or number) at the whole canvas, and `zoom_extents` the objects to
  frame. A hot update of script.ts offers the tools again (its listeners go with the old module). `create_graph_object`
  makes a procedural graph object from a starting graph (graphs.md), whose graph the path tools then edit, and
  `graph_operators` lists what its nodes can be; `graph_stats` gives each node's points, primitives, time and
  problem (and, for a node named, each point attribute's least and most per part), `show_graph` sets what a graph object's views show (a node, an attribute as colour), `object_bounds` where
  objects' drawn parts reach (to 0.1 mm), `page_errors` the page's last 50 errors and warnings (what a cook in a timer left, which
  nothing on screen shows), `page_memory` its JavaScript heap, the engine's WebAssembly memory, the graph cache and the
  heaviest objects, and `reload_page` reloads a page a hot update left half-loaded. `save_scene_file` returns the scene as a `.3js`,
  `export_glb` as a `.glb` (maps a `.glb` can't hold drawn into images, at `texelsPerMetre` up to `largestPage`; the answer's `pages` and `notCarried` say what was
  made and what the file won't show; with a folder, to disk; one that takes longer than `waitSeconds` answers `done: false`, and `wait: true` or `stop: true` goes on from there), `export_vrscene` the render as boa-ray takes it (the `.vrscene` and the files it names; with a folder, into the tab's project's
  `exports/`), and
  `open_scene_file` opens a `.3js` or `.max` (`merge_scene_file` also takes a `.glb` or a `.mtlx`), each as base64 for the caller to read or
  write on disk, since a page can't open a file dialog for an agent: saving the person's scene to a file before opening
  another in their tab is two calls. A file doesn't hold the undo history, the file on disk the scene was
  saved to, or a host's asset it was open as: those don't come back with it. A scene replaced by an open or a New stays in
  File > Recover Scene (`recent_scenes`, whose last entry is `notListed` when the project's folder didn't answer; `recover_scene`), and an open or a New is refused when what it would replace can't be kept:
  `save_scene_file` first, and it goes ahead for as long as the scene is as you took it. When the
  person's last scene couldn't be read back, `save_scene_file` says so (`restoreHeld`): the empty scene shown isn't theirs. A failed open, recovery or merge is
  an error with the page's reason. A call the page hasn't answered in 20 s is reported as unanswered but may still
  land: look before sending it again. A request may be up to 256 MB. `merge_scene_file` merges one into the open scene and, with `under`, links what came in to a
  Point helper put at `pos` and `rotation`: an assembly built from parts saved apart. `reload_page` writes the autosave and
  reloads; where the page is too broken to answer in 4 s, the dev server reloads it over Vite's socket (what wasn't
  autosaved is then lost), and where it answered but its socket is still there 5 s later, the dev server reloads it too. `frame_window` reads and merges the Rendered Frame Window's corrections
  (`display.exposure` is the Preview Exposure), picks the production renderer, and with `render` starts a production
  render of the active view and waits for it (`waitSeconds`, 120 by default), returning the image as Save Image
  writes it when asked (`image`). For the person's own agent `render` answers with
  a name (`job`), and `job` with `waitSeconds` waits for that one, as often as needed, answering at once when it is `over`
  (`complete`, or with a `problem`); `jobs` lists the tab's own. The tab renders one at a time, in its own window. `from`, `to` and `every` render an
  animation as one job, its full PNGs written to `folder`, which it needs, and `size` is the image's longest side. A shared
  scene's agents have none of this. Calls go to the studio tab looked at last; a header
  `x-page-tab` names another (a tab's number from `pages`, or `automated` for the newest page a browser automation
  drives), so a test never writes into the scene someone is working on.
- **A project on this computer** (development; apps/studio/projectsPlugin.ts, src/lib/project/): `project_new` makes a project at a
  folder's full path (its `project.json`, `scenes/`, `assets/`, `renders/`, `exports/` and an `AGENTS.md`) and puts the tab in it,
  `project_open` opens one, `project` says which the tab is in, `project_files` lists its files by their paths in it, and
  `project_close` leaves it. While a tab is in one, each autosave is also written to its `autoback/`, the newest three of each scene. A project belongs to a tab: two tabs can each be in their own, and a reload stays in it. A file is then
  named by its path in the project (a Volume Grid's `assets/volumes/steam.####.vdb`); the agent puts files there with the file system.
  `create_volume_grid` makes a Volume Grid from a file by path, `set_file` sets an object's file setting by path, as Browse does in
  the file dialog (a path in the project or a full one, marked outside), `project_files` with `sequences` (and `kind`) lists numbered
  files as one sequence with its frames, as the dialog shows them, and `volume_grids` reads which grids an OpenVDB file holds (by
  path, or a Volume Grid's own by `object`).
- **A project in the published studio** (no local server; src/lib/project/browser.ts): the browser holds the project, a folder the
  person picks in Chrome and Edge (kept between visits; after a lapse the browser asks again on a click, Reopen in the top bar) or a
  folder in the browser's private storage in Firefox and Safari. The same tools work on it through `window.studio.tools`, and the
  project's root is a key, `folder:<id>` or `private:<name>`, not a path. `project_new` makes one in private storage by name (a folder
  on the computer is the person's to pick); `project_open` takes a name or root. A page can't read a full path: files come in through
  the person (File > Add Files or Add Folder, or Add Files in Browse's dialog), exports name a project's files by their paths in it,
  and File > Download Project takes the project out as a zip.
- **An agent's own eye and hand** (apps/studio/src/lib/agentTools.ts). Modelling to a 2D drawing by numbers and
  renders alone, proportions drift and Booleans leave faults no one sees until later: an agent sees no viewport and
  picks no part by mouse. These tools give it both, after 3dsmax-mcp (`agent_viewport`, `inspect_mesh`,
  `geometry_qa`) and blender-mcp (`look`), and add what neither has, a reference image laid over the model.
  `look` draws a view off screen at its own size (the views on screen stay as they are, and a tab in the background
  draws too): a view or camera by name, objects fitted from a direction, or an eye and target, perspective or
  ortho; shaded as the views, clay (a grey matcap, form alone), clay+wire, wire, normals, a mask or `surfaces` (each exact
  plane, cylinder, cone, sphere or torus the engine knows in a colour of its own, faces on none grey, counted in the caption); objects shown
  alone; dots labelled at points. A shaded look has the shadows the scene's lights cast (`shadows: false` for none; `castNoShadow` in the caption
  names the lights that light and cast none there). While a new Code Map's shader compiles it answers within 15 s (or `waitSeconds`)
  with `compiling` and `askAgainInSeconds` in place of the picture: ask the same again, as nothing failed. A graph's packed copies are drawn, picked, measured and framed as the objects they stand for;
  `mesh_check` looks at one of each and says how many there are. A `reference` (an asset key, URL or data: URL, cropped) takes the frame's aspect
  and lies over it: as edges (its outlines magenta, the model's cyan, white where they agree), blended, as a
  difference or side by side. With ortho, `fit` on the outermost parts, margin 0 and the reference cropped to the
  same outline, the two line up and the caption gives pixels per millimetre. `map` or
  `material` draws one by itself on a sphere, a square or a floor of a real size under a light that never changes, or a
  map's plain value with its least, most and mean; `light: "low"` puts that light almost along the square, for its relief, and with a
  `reference` of a known width (`across`) the material is held against a photograph in numbers: what differs, the largest first, in detail at each size,
  colours and their shares, tones and grain ([code-maps](modelling/notes/code-maps.md#against-a-photograph)). Each look returns a token: `view_point`
  projects points to its pixels and picks pixels to the surface there (object, point, normal). `measure` gives
  boxes to a tenth of a millimetre (as `object_bounds` now does), a `section` (where a plane cuts objects, as
  outlines: a profile to hold against a drawing) and a `gap` (the closest two surfaces come). `mesh_check` counts
  open edges, edges faces share unevenly (three, or two wound the same way), edges two solids touch along (not a fault),
  empty triangles, triangles wound inside out against their own normals (the
  views draw them by the normals, so they pass; a path tracer renders a single-sided one black), a closed surface facing in
  throughout, and slivers, listing those along a bend (where a Boolean
  leaves them; a chamfer's strips are such slivers too, so look where), with the signed volume, the pieces and the genus. With `quality: true` it also says how good the mesh is
  (quads, irregular vertices, the worst quads, loops, crowded edges, each with places), and `against` a modifier of its own stack,
  its `"base"` or another object, the share of the sharp edges kept and how far apart the two surfaces are. That takes seconds on a
  million triangles, so nothing runs it unasked. With `parts: true` it holds the objects against each other instead (those named with what is
  linked below them, or everything shown): `samePlane`, faces of two parts within the `tolerance` of one plane (a tenth of a millimetre unless given, in the
  scene's units), looking the same way and overlapping, which flicker, with the area, a place and the way they face; and `floating`,
  parts that touch nothing, or only each other, with the nearest part, the gap and its two ends. Faces meeting face to face (a leg under a top), an overlap thinner than
  the tolerance (an edge) are not faults, and a sheet lying face down on another part isn't found. What lies inside another part's closed surface is left out and
  said: `held`, parts that touch nothing but are inside one, and `buried`, the pairs sharing a plane only there, both naming the part around them. A sky,
  glass or water counts as one too, so name the parts without it; a room, whose faces look in, and an open part don't. It looks at whole
  objects: loose pieces within one are `pieces`, above. With `scene: true` it answers with the list a person gets from Utilities, Check Scene, for the whole scene: worst first, each line in words with its objects and its place, what weighs
  most, and what was passed over as meant. `poly_select` and `poly_edit` pick an
  Edit Poly's parts by where they are (a box of the world), which way they face, their material, an edge's angle or
  being open, then grow, shrink, loop or ring, and run one of the engine's operations on them as a step of the
  modifier; an empty pick says how many each filter kept. `look` numbers an Edit Poly's parts on the image
  (`labels`, those facing the camera), so a pick by `ids` names what was seen; `poly_select` gives the mesh's token,
  and `poly_edit` with `expect` refuses once the mesh has changed under those indices. `run_script` runs a Listener script and returns its value (an expression's, or what a script of statements `return`s):
  many edits in one call and one undo step. A camera's background is a path like any other: `load_image` gives the key, and
  `write_path` sets `node:<camera id>/background` to `{ image: <key> }` (Alt+B for a person). Lights' and cameras' icons stay out of looks and picks.
  `controls` reads what a scene publishes ([runtime.md](runtime.md)), each input, state and event with its sentence, where it stands and the objects a click on which sets it off;
  `drive` sets inputs and sends an event, on a placed scene or the open one; `publish_controls` writes the open scene's own. `joint` gives a part an axis to turn about or slide along (`kind`) and limits, and publishes it;
  `ik_handle` makes a handle or makes an object one, `list_scene` says in a sentence what each moves, and `transform_object` moves it by `worldPos` or `worldRotation`.
  `reach` brings any other point of a part to a place, with a way to face if asked, and says the angles and how far parts slid, the distance left and which joints stopped at a limit. An agent in a shared scene's room isn't lent `controls`, `drive`, `publish_controls`, `joint` and `reach`.
- **In the page, over WebMCP.** Where the browser has `document.modelContext` (an experimental draft), the page offers
  the same tools plus the selection, the time, running any action, `load_image` (an image by URL, for a Dome light or a
  bitmap), and `capture_views`, a picture of the viewports. Tried through a stand-in for `modelContext`, not yet in a
  browser that has it.

## Scenes from scripts

A game or app can build a scene with this API when it cooks it, instead of in its own builder code: the logic that
varies per placement (paint from a palette by seed, a patch on some copies, a number) lives in a script, and the scene
it makes is cooked as any other (`packages/cook`, docs/hosts.md, "Assets").

- The script is a module file beside the scene's files (`skip/v5.script.ts`), type-checked with the app and imported
  by it, never evaluated from a string. It exports a function `(studio, values) => void` (`SceneScript`) that builds
  through the API above.
- `sceneFromScript(script, values)` runs it on a new document in metres, with no editor, and returns the document, or
  refuses it with `ScriptError` if what it made isn't a valid scene. `cookAsset(doc, host)` cooks it.
- The script may also export `values`, the settings a placement gives it, each with its range:
  `export const values = { variant: { min: 0, max: 7 }, fill: { min: 0, max: 100 } }` (a value is a whole number when
  its bounds are, unless it says `integer: false`; `label` names it).
- In the studio, File › Set Pieces and Assets lists a host's scripts beside its scene versions (`skip/v5 (script)`).
  Open runs one and shows the scene it makes in place of this one, with a field for each of its `values`; a change to
  a value, or a save of the script file, runs it again with the views left where they were. Save as New Version writes
  the scene it made as the next version beside it (`skip/v6.scene.json`), which then opens as any scene does.
- The cooker's packed build carries both (`sceneFromScript`, `Studio`, `ScriptError` from `@3js-studio/cook`), so an
  app vendors one tarball; open-formats' engine and its `/parameters` entry are its peers.

An agent opens one with the page tool `open_host_asset` (`file: "skip/v5.script.ts"`, `values: { variant: 3, fill: 80 }`):
it runs on those values, shows the scene it makes, and answers with the values it ran and each one's range; the same call
with other values runs it again, keeping the ones not given.

## Back to Max

File > Export MAXScript writes a `.ms` that rebuilds the scene in Max with live objects and modifiers, as one undo step,
and lists in the Listener what it couldn't carry over. Run in 3ds Max 2027: primitives, shapes, Lines, Editable Polys
(with material IDs, smoothing and UVs), modifiers by Max's class names, OpenPBR (as Max's own OpenPBR Material; a constant opacity left out, Max takes it only as a map), Physical, VRayMtl and Multi/Sub-Object materials with
their maps, lights, cameras, targets, parents, layers, keys, the time segment and the render size. Left out, and said so:
a Boolean's operands, an Edit Poly's or Edit Spline's recorded steps, an Unwrap UVW's layout (the modifier goes across, empty), and a Camera Map's Outside (its colour or the map in it) and the depth its ZBuffer Mask reads (Max takes it from a file you render). A file's object comes across as a mesh of the
geometry under its modifiers. A Reference comes across as a copy of what it refers to.

Try it without opening Max's window: `3dsmaxbatch.exe a-script-that-file-ins-the-export.ms`.
