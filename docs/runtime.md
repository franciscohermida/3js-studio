# The runtime: a scene in a game, driven by what it publishes

`@3js-studio/runtime` (`packages/runtime`) loads a scene the studio made, cooks it, and hands a game three.js objects
it can drive. The scene owns how its lid opens; the game says when. It needs three.js and the cooker
(`packages/cook`), nothing of the editor. The materials come from `packages/materials` when the game passes them;
without, a material's plain colours and amounts are drawn, and no maps.

```ts
import { materialFor } from "@3js-studio/materials";
import { loadAsset } from "@3js-studio/runtime";

const asset = await loadAsset("/scenes/lamp-box/v1.scene.json", { material: materialFor });
const box = asset.make(); // as many copies as you like, on one geometry
scene.add(box.object);

box.send("press"); // an event the scene takes
box.inputs.lampColor = "#ffd9a0"; // an input, set by hand
box.click(raycaster); // what the player clicked, and the scene knows what that does
box.on("arrived", ({ part, state }) => part === "lid" && state === "open" && play("creak"));

// each frame
box.update(dt);
```

`/controls.html` in development is a page made this way (`apps/studio/src/controls-lab`), and
`packages/runtime/example/lamp-box` the scene it loads. `/controls.html?scene=<address>` shows another scene alone instead,
its panel folded to its name. A part of it that joints carry can be dragged there.

## What a scene publishes

`asset.interface` in the scene document, plain data (`packages/scene/src/interface.ts`):

- **Inputs**: a key, a label, a sentence, a type (number, boolean, choice, colour), a default and a range. Each
  **drives** any number of paths. With no `stops` a path takes the input's value as it is; with them, it is what the
  stops say at that value, mixed between two (a rotation by the shorter way), as 3ds Max's Reaction Manager does. A
  switch or a choice with no stop for one of its values leaves the path at the scene's own there. An input with a
  range can also drive a **clip**: its two ends are the clip's, so halfway along it stands halfway through.
- **Events**: an input of type `trigger`. It holds no value; moves name it.
- **Parts**: a thing in one state at a time (a lid, a lamp). A **state** is a set of input values. A **move** goes from
  one state to another, on an event or, with none, by itself once the first is reached (warming, then on), over some
  seconds with an easing. Parts move at the same time as each other, and each input belongs to one part at most.
- **Clicks**: an event or a switch (`trigger`, `boolean`) has `click`, a list of objects by their ids: a click on one of them, or on anything
  linked under it, sends the event or turns the switch over ([below](#a-click)).

`asset.exposed`, a key for one path ([hosts.md](hosts.md)), is read as an input too.

A scene is published in the studio (Utilities, Published Controls), or by an agent (`publish_controls`). A placed scene
shows its states, events and inputs in the Modify panel, and `controls` and `drive` do the same for an agent. The
placement keeps only its inputs' values; its states are read back from them. These set a pose, as an edit: an event goes
straight to where it ends.

**A joint** is a part's own: the axis it turns about at its pivot, with from and to in degrees, or slides along, with from and to in the
scene's units (Hierarchy, Rotational Joint and Sliding Joint; `joint` for an agent, a handle's `joint` in a script). Published, it is a number
in degrees or in those units with the limits as its range (one that slides without limits has no range to publish), and an input
that asks for more stops at the limit. What else that input drives (a plate turned back to stay level, a spring) follows
the part however it is moved. A joint needs no input to be worked: an **IK handle** ([below](#an-ik-handle)) moves them unpublished.

## Playing it in the studio

**Play Controls** (Tools, a right click, a button over the views of a scene that publishes any, and Utilities, Published
Controls) is the same scene as a game has it: events at their own speed, turned back halfway, several parts at once, by this
package's own `Controls`. It plays the open scene, or the placed scene that is selected. **The scene isn't written**: there is
nothing to undo, save or send to a shared scene, and closing it (Escape, in the panel) shows the scene as it is. **Keep This Pose** is
the one edit it makes, in one step. What a clip moves is kept by the time slider alone, which is no edit. An edit or an undo of
something it moves puts it at rest. Renders, exports and bakes made meanwhile are of the scene, not of the pose.

**A part is dragged by any point of it** while the panel is open, where the scene publishes the joints that carry it: they turn and slide as the
sliders do, and that is played too, not written. To pose the scene itself, move its IK handle.

**A click on a part does what the scene says it does**, and the pointer is a hand over what would do something now. Pressed and drawn, the same part is
dragged. What is played is one scene and those inside it: with the open scene played, a scene placed in it takes clicks as an object of the open scene, not by
controls of its own; select it and play it for those. In a game every scene has its own. A light's icon is looked through, as a game has none.

An agent has `play`: an event, a click on an object by its name (`{ click: "Switch" }`), inputs or states, and `seconds` to stop at on the way (`{ event: "raise", seconds: 0.4 }`);
`look` then draws the scene at that moment.

A scene placed inside the one played moves by the inputs it is given. An input that sets something a game can't change says so in the panel, and one whose material is seen only see-through,
culled or with its baked light. A placed scene with modifiers of its own is opened to
be played: they bend it as one piece.

## A copy

| | |
| --- | --- |
| `object` | The three.js group for the game's scene |
| `inputs.<key>` | Read it, or set it: applied at once, and taken out of a move that was easing it. A key or value the scene doesn't publish throws, saying what it takes |
| `state.<part>` | The state a part is in, or on its way to. Setting it puts the part there at once (a saved game) |
| `at(part)` | The state its inputs stand at now, whoever set them; null between two (on its way, or pulled halfway by hand) |
| `send(event)`, `can(event)` | Sends an event; whether it moved anything, or would |
| `click(on)`, `clickable(on)` | [Below](#a-click). Does what a click there does; says what it would do |
| `moving(part?)` | Whether it is on its way, or about to be: a state that goes on by itself, reached, leaves at the next `update` |
| `play(clip)`, `stop(clip?)`, `playing(clip?)` | A clip no input drives, once or round; stopped, it stays where it was |
| `rewind()` | Stops every clip and puts what they moved back where the scene has it |
| `reset(values?)` | As it was made, with these inputs' values or the scene's own: its clips stopped, nothing on its way, each part in the state they say, the scenes inside too |
| `on(kind, listener)` | `state`, `arrived`, `input`, `ended` (a clip). Returns what stops it |
| `part(name)` | One of the scene's objects, a three.js object as any other |
| `grab(part, point?)`, `nodeOf(object)` | [Below](#a-part-pulled-by-hand) |
| `takeOver(name)`, `giveBack(name)` | Below |
| `needsCook`, `cook()` | Below |
| `update(dt)` | Moves what is moving on |

**A state is where a part is going.** `state.lid` is `open` as soon as the lid is asked to open, and `moving("lid")`
until it gets there. So an event halfway is an event in that state: the lid turns back from where it is, at the speed
it has (held back where a slow way home couldn't take it), and takes the part of the time that the way back is. Nothing
has to be written for an interruption.

**An input set by hand moves its part's state too.** Pulled to where a state has it, the part is in that state (`state` and
`arrived` are told). Left halfway, `at` is null and `state` stays the last one it was in. An event then takes it on from where it
stands: by the move it has from that last state, or, where it has none from there, by the first move the scene lists for
it. A move a hand has taken one of the inputs from goes on with the rest, and tells no `arrived` unless it ends in its state.
Of two states with the same values, a part is in the one it was sent to.

**When the game and the scene move the same thing**, the last to write shows. The scene writes a path only when an
input that drives it changes, so what a game does to an object stays until then. To keep it, `takeOver("lid")`: the
scene's states and inputs go on, and nothing they do reaches the object (or the material of that name) until
`giveBack("lid")`, which puts what the inputs drive back where they say.

A joint's limits hold what the inputs do, not a game that turns `part("arm").rotation` itself.

**A graph that reads the scene** (World) reads it as the scene stands, hidden nodes left out, scenes placed in it too. What an input or a clip
moves or hides afterwards isn't read again, and `needsCook` doesn't say so.

**Geometry is cooked.** An input that changes geometry (a chamfer's amount) shows once `cook()` has run; `needsCook`
says it is waiting. A moved object that cuts another moves at once, and its cut follows at the cook. It takes from a few milliseconds to over a second, so it belongs to a load. The copy's meshes stay
the same objects, with what the game set on them, and get new geometry. A place, `hidden`, a light and a material never
need it. Moving an object needs it only where its geometry was cut by another that stays behind: link a cutter under
what it cuts.

**A material that reads the object's own space** (a Code Map's `p`, Object XYZ, MaterialX's object position) finds it as in the studio, in
the unit of the scene the object is made in. Its mesh stands in its node by a matrix of its own, so its scale may not be 1: move and scale the node.

**Each copy has its own** materials where an input drives them, and shares the rest and the geometry. The ids `material`
is asked for are the asset's own, so two scenes that hold a material of one id don't share it. Dispose a copy with
`dispose()`, and the asset once its copies are gone.

**An app's own data on an object** (a node's `extensions`) is in its `userData`, and an input can drive it: a number the
game reads.

`asset.problems` lists what couldn't be cooked, and what the interface asks for that a game can't have (a material
setting a map covers or a MaterialX graph draws, a map's own setting, a light three.js has none of, a state that sets a
cooked input). Read it when an input seems to do nothing.

## A scene that places scenes

A scene placed inside the one loaded is a copy of its own inside the outer copy, and so is one placed inside that, at any depth.
An input of the outer scene that drives a placement's value (`object:<id>/base/values/<key>`) moves, hides, dims or recolours its
parts in the frame it is set, as an input of its own would, and nothing is cooked. One that changes the inner scene's geometry shows at
the next `cook()`, which cooks that scene alone. `box.placed` holds the inner copies by the id of the node that places each: a game
can read them, and publishes an input on the outer scene for what it wants to drive. An inner copy stands as it is given: a state of its
own that would go on by itself waits there, since `update` moves the outer copy alone (a game that drives an inner one calls its `update`).

All the copies of one file share its geometry, however many scenes place it, and each stands as its own values say. The scenes placed
are `asset.pool`, one asset a file.

**Objects a scene exposes** ([hosts.md](hosts.md#assets)) are found by the names to them: `room.exposed("Desk/Lamp")` is the three.js object, as `part` gives one of the
scene's own, and the game may move it, hide it or hang something on it. It stands where the placement in the room put it. A name that isn't exposed throws, saying which are.
What a game wants kept as data goes in `changes`, as a placement keeps it: `asset.copy({ values, changes })`, or `copy.change(changes)` later, which moves
only what differs from before and cooks nothing unless a value in it changes geometry.

A placement that has modifiers of its own, or one an input can switch on, is the exception: they bend it as one piece, so it is cooked whole, with the outer scene, and
any input that reaches into it needs `cook()`. An object that takes a placed scene's geometry (a Boolean cut by it, a cloth conformed to it) follows a change in it at the cook too.

**Materials.** `material(doc, id)` is asked for a placed scene's materials too, with that scene's document. To make them another way,
give `placedMaterial(file, id)`, asked with the placed scene's file.

**Lights.** A placed scene's lights light what is round it, at any depth: where its parts stand, with the strength and colour its inputs
give. Two kinds stay with their own scene, a Dome and a Sun & Sky, since each scene has its own surroundings. A light is kept to its own scene by
switching off its **Light Where Placed**; opened by itself, the scene still shows it. `lights: false` makes none at all, for a game with
its own.

## Cables, and what stands on a point

What stands on a point goes with it, whatever moves it: an input, a clip, a handle, the game's own code moving a part. So does a
[cable](scripting.md)'s end. There is nothing to call: `copy.update(dt)`, which plays the copy's clips and springs, carries them too.

```ts
const desk = asset.make();
desk.inputs.slide = 1; // the lamp slides
desk.update(dt); // its lead's end is where the lamp is in the same frame; the rest of the lead falls and slides over the desk, and rests
desk.carrying; // whether any is still on its way
```

At rest a cable is the mesh it was cooked with, and costs a few comparisons a frame. Moving, it takes 1 to 2 ms a frame, all of a copy's cables
together at most 3: what doesn't fit waits for the next frame. The first frames read what it may touch, a few milliseconds
each. A cable no studio has laid is laid as the asset is cooked, which takes a tenth of a second or so each.

It meets what is in its own scene: not the game's own floor or a character, and nothing of another copy.

## An IK handle

An object of the scene with `handle: { kind: "ik" }`, linked under the end of an arm. Moved, the joints that carry it turn so that it
gets there, each within its limits, and the end keeps pointing the way it did as far as they allow. Turned, only the joints at the
end turn, and the arms stay. A part that slides goes along too, and one alone, a drawer, only slides. The joints are the pose: whoever moves a joint, the handle stands where that puts it.

```ts
const handle = room.handle("Desk/Lamp/Head"); // by the names to it, as `exposed` finds objects
handle.to({ position: point }); // in the world, metres, or under a pointer's ray (`raycaster.ray`); `most: 12` to swing there over the frames of a drag
handle.to({ quaternion: way });
handle.object; // the three.js object: where it stands
handle.back(); // as it was when it was taken
```

Nothing has to be published for it. A joint an input turns is turned by setting that input, and the others on their own parts. Take it
anew for each drag: the aim it keeps is the one it was taken with. A joint that an input sets in some other way (a choice, a clip) stays as that has it.

## A click

The scene says which objects are clicked and what that sets off (`click`, above); the game says where the player clicked:

```ts
canvas.addEventListener("click", (e) => {
  raycaster.setFromCamera(pointerOf(e), camera);
  box.click(raycaster); // or a THREE.Ray
});
canvas.style.cursor = box.clickable(raycaster) ? "pointer" : "";
```

The nearest thing of the copy that shows, along the ray, takes the click. A game with things of its own in the way casts its own ray and passes the object it hit:
`box.click(hit.object)`; another copy's object does nothing. Both return `{ key, on, copy }` (the event or the switch, the object that takes the click by
its name, and the copy it is a control of), or null where a click does nothing, or nothing now: a lamp still warming up isn't `clickable`.

Of the object hit and those it is linked under, the first that any control names has the click. Of several controls naming it, the first published that does something in
the states the scene is in is the one: `raise` and `lower` on one sash make it go up and then down.

A scene placed inside has its own clicks first (a lamp's switch, on a desk), and what it leaves alone is the outer scene's. What a click sets going in there is moved on by the
outer copy's `update`, unless the game has called `update` on the inner one, which then goes by that alone.

A switch in there that the outer scene says by an input of its own (`lampOn` drives the lamp's `on`) is turned over by that input, so the two stay in step and a game
that saves `inputs` saves it. An event inside moves the inner scene's own parts alone: where the outer scene also drives a value those parts set, the last to write it has it.

A game can leave `click` alone and `send` events itself. Under XR or on a touch screen it is the same call, with that pointer's ray.

## A part pulled by hand

A lamp dragged by its shade, a drawer pulled open, a crane that lowers its hook: `grab` takes hold of any point of a part, by its name or by a mesh of it a
ray hit, and the joints that carry it turn and slide to bring it where it is asked, each within its limits.

```ts
const hold = lamp.grab(hit.object, hit.point); // null where no joint carries that part; `{ published: true }` for only those with an input
// each frame, while the hand is down
const { reached, distance, atLimit } = hold.to(raycaster.ray, { most: 12 });
hold.back(); // the inputs as they were when it was taken
```

`to` takes a place in the world or a pointer's ray. Under a ray, a part that only slides comes to the point of its line nearest to the ray, so
a drawer keeps under the pointer from any side; one that turns goes in the plane facing the first ray. For planes of your own, give the place.

It sets the copy's inputs, and moves the parts whose joints have none; `solve` answers the same without setting them. The answer has the inputs'
`values`, where the point held then is (`end`), the `distance` left in metres, and the inputs standing at a limit. Out of
reach, it goes as near as it can. It is always the nearest pose from the one it is in, so a point drawn along a path never
turns an arm over; `most` is the most any part turns in one call, in degrees (it doesn't hold back what slides), for the places where a joint coming off its
limit would jump. `settled` is false while that holds it back, so keep calling it each frame. `direction` is a way for the
part to face too, `facing` which of its own axes that is; reaching the point comes first. `search` tries the other ways of
bending where this one doesn't reach: for a pose asked for once.

A pose takes under a tenth of a millisecond for four joints.

## Without a scene's objects

`@3js-studio/runtime/controls` is the states, events and easing alone, with no three.js: for a server that keeps a
door's state, or a game that draws by other means.

A game that draws the parts itself reads what they do from the scene's document, each placed asset from its own (tried in Node, 2026-12-26):

```ts
import { interfaceOf, writerOf } from "@3js-studio/scene";

const of = interfaceOf(doc);
const writers = new Map(of.inputs.map((i) => [i.key, writerOf(doc, i)]));
const controls = new Controls(of, (input, value) => writers.get(input.key)!(value, (path, v) => move(path, v)));
```

`move` gets `node:<id>/transform/rotation` and the like: the node's own place, under its parent, Y up, a position in the document's unit (`metresPerUnit(doc)`). Nothing is written until an input changes, so a
placement's `values` are set by hand.

The same for a part pulled by hand, on numbers alone, in the scene's own space (Y up, its unit):

```ts
import { ikChain, solveIk } from "@3js-studio/runtime"; // or @3js-studio/scene, which has no three.js

const chain = ikChain(doc, shadeId, { values: controls.inputs, inputsOnly: true });
const { values, distance } = solveIk(chain, { target: [0.3, 0.4, 0.1], pose: chain.pose, most: 12 });
```

`values` are the inputs to set, by key. `solveIk` also takes a chain written by hand: links (a place, a turn, an axis, and `slides` for one
that goes along it, then in the axes of the link before) and joints (from, to). `ikChain` reads the scene as it stands in the document: where an input also moves or scales a link,
write that link's place anew first, as `grab` does.

## Not here

- Bones and skinning, springs and physics: joints move whole parts.
- Sounds and collisions: the game's.
- The pointer over a part, as an event: only clicks are the scene's. `clickable` says what is under the pointer, for a game to light it up.
- States and events of a scene placed inside the one loaded, sent from outside: publish an input or an event on the outer scene for them.
- An input made of two others (on, and how bright): give each its own setting, or do it in the game.
