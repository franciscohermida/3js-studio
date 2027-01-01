# One scene or several: a flat scene, and scenes placed in it

Status: untested (2026-12-28).

For a scene of many things: a room, a dressed desk, a shelf of goods. Either everything stands side by side in one scene
(flat), or what belongs together is a scene of its own, placed in the larger one (nested). Both are good, and each turns into
the other in one step, so start with the handier one.

## What each gives

| | Flat | Nested, with its objects exposed |
| --- | --- | --- |
| Moving one thing | Any object, at once | What the inner scene exposes, once the placement is opened (Group > Open, or `studio.inside("Desk/Lamp")`) |
| Moving the lot | Select them all, or group them | One object |
| A second one | Copies, each its own from then on | The same file placed again: shared geometry, each with its own changes |
| Changing a mesh, a modifier, a material | Here | In the scene it belongs to, and every place it stands follows |
| Used in another scene | Merged in, a copy | Placed by its file |
| Animation keys | On any object | Not on what is inside: publish an input there and key that, or play a clip of the inner scene |
| Cutting or bending with it | Any object | The placement as a whole; one with modifiers of its own can't be opened |

Nest what is used more than once, what moves as one thing, and what is worked on by itself. Leave flat what stands only here
and is still being arranged.

## Building it

- **From flat to nested:** select the objects and choose Group > Make a Scene (`make_scene`). They are written to a file of
  their own, placed where they stood, each exposed under its name, and look the same. Back: Group > Take Apart (`apart: true`).
  Refused, saying why: what a scene of its own would lose. Keys; a camera, a Dome or a Sun & Sky; half of a Boolean; what the open
  scene drives or exposes; baked light; an image or an import this scene carries; render properties that differ between them.
  Taken apart, things stand as they were set: the inner scene's inputs and keys stay in its file.
- **Expose what a person would move by hand:** the lamp, the mouse, a drawer, a light, its "Lead" and its sockets ([cables](cables.md)). Not the
  screws. Right-click > Expose Object, Utilities > Published Controls, `handle.expose({ name, kind, doc })` or `expose_object`.
- **Each level passes on what is exposed under it.** A room reaches the desk's lamp where the desk exposes it. For the house to
  reach it, the room exposes the desk.
- **Expose an object to be placed; publish an input for what it does.** The lamp's place on the desk is the exposed lamp; how bright
  it is is an input ([controls](controls.md)). How its arm is bent is its IK handle, exposed: whoever places the lamp drags it, without opening anything. A drawer's handle is the same: pulled from the room, along its line, to its ends. Where an input already moves an object, it can't also
  be moved by hand: set the input.
- **A click belongs to the scene of what is clicked.** The lamp's own scene says that its switch turns it on, and in a game it does so wherever the lamp
  is placed, however deep. In the studio, select the lamp and open Play Controls. An outer scene can name the whole placement for a click of its own; it has what the inner one leaves alone.
- **Name it for whoever finds it from outside** ("Lamp", not "Group014"), and give a sentence where moving it means something.
  The name can change later: what was moved stays bound to the object.

## What is changed from outside

- Place, turn, scale, hidden, and the inputs of a scene in it. Nothing else: open the inner scene for the rest.
- It is kept on the placement. The inner file and its other placements stay as they are, and what wasn't changed follows
  the file when it changes.
- The Modify panel lists what differs, and marks a control set otherwise than its scene has it. The arrow beside each puts it back, **Revert All** all of them; **Apply to Source** writes a new version of the inner
  scene with it, after saying which placements follow.
- To change the inner scene itself: **Open Scene** (the Modify panel, or a right click in the Scene Explorer), in a tab of its own.
- A new version doesn't move into the scenes that place the old one. The panel says it is there; **Update** places it and keeps what was changed here. Look at what it says does nothing any more.
- A lead drawn between two things doesn't follow when one is moved from outside. Move its end too.

## Checking it

`list_scene` gives each placement's `exposes` and `changed`; `get_object "Desk/Lamp"` one of them. `look` before and after Make a
Scene from the same camera: nothing should move.
