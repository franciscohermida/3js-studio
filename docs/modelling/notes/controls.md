# Things that open, turn and light up

Status: untested (2026-12-26).

For a model with something to work: a lid, a drawer, a sash, a switch, a lamp. The scene publishes it and a game, or whoever
places the scene, moves it. What can be published is in the page tool `publish_controls`; how a game drives it, in the
runtime's own guide.

## Building it

- What moves together hangs from one node (a dummy, or the drawer's front), whose pivot is the hinge or the slide's start. One
  input then drives one place, and the knob goes with the drawer.
- **A part on a hinge or a swivel gets a joint** (`joint`, or `node.joint` in a script): its axis, from and to in degrees as the
  real one allows, and `publish`. Nothing then turns it past that, and the arms of a lamp or a crane follow when their end is
  pulled. Its pivot must be on the hinge. Give each part one axis: a ball joint is two or three parts linked one under another.
  A character's skeleton isn't made of these.
- **A drawer, a sash or a sliding lid gets one that slides**: `joint { object: "Drawer", kind: "slide", axis: "y", from: -0.35, to: 0,
  publish: "drawer" }`, in the scene's units along the part's own axis, 0 where it stands when it is made, so make it shut. Leave a
  little of the drawer in the desk at its end. Everything of it hangs from it; then a handle on it (`ik_handle`) is the knob a person pulls.
- **An arm of joints gets an IK handle** (`ik_handle` on the part at its end, or Create IK Handle by a right click): a small knob a
  person drags to pose the lamp, the head still pointing where it did, and turns to aim the head. It needs nothing published:
  publish an angle only for a slider, a state or a game. Give the head its light first, so the handle points as the light does.
- What moves with a joint without being linked under it (a plate that stays level, a spring that stretches, the second bar of
  a parallel pair) is driven by the same input, with stops.
- Name an input for what a person sees ("Lid open", 0 to 1), a state for how it stands ("shut", "open"), an event for what is
  done ("Raise the lower sash"). Give a move the seconds it takes by hand.
- **What a person would press is clicked**: `click` on the event or the switch, the objects by name (`publish_controls`), or
  `node.click = "flip"` in a script. Name what is easy to hit, not the 4 mm lever alone: the switch with its plate, or the group they hang
  from, since what is linked under it counts. A lever that tips away from under the pointer needs its plate for the second click. One event that does
  both ways (`flip`: off to on, on to off) makes a toggle; two on one object take turns.
- A place, a turn, `hidden`, a light's colour and strength and a material's plain colour or amount move at every frame. What
  changes geometry is cooked: for when the scene is placed, not for something that moves.
- Put a lamp out by its strength (an input from 0 to its multiplier), not by switching the light off: one light more or less
  has every shader made again, and the first press then stutters. Put the light at the shade's mouth: inside it, the bulb and the shade cast
  their shadow over all it lights.

## Checking it

`play` tries it and writes nothing. Look on the way as well as at the ends, since parts collide halfway:

1. `play { event: "raise", seconds: 0.4 }`, then `look`: the moment is held.
2. `play { seconds: 10 }` goes on to the end; the event again turns it back.
3. `play { click: "Switch" }` clicks it as a player would, and says what that set off.
4. `play { inputs: { lidOpen: 1 } }` for an end by itself, `play { close: true }` when done.

`drive` is for posing the scene to keep: it is an edit.

An arm or a drawer is checked by its handle: `transform_object { node: "Shade Handle", worldPos: [0.3, 0, 0.2] }` at the nearest, farthest and
lowest places the real one goes, and `look` at each; `undo` after each. `reach` does it for any other point, and its `atLimit` names the joint that stops it short.

## Showing someone

Open the scene and tell them **Play Controls**: a button at the top right of the views, there whenever what is open (or the one
placed scene selected) publishes something. It holds the events, the states and the sliders, and nothing they do there changes the
scene. With it open they can drag any part of an arm and click what the scene has a click for (the pointer is a hand there); to pose the scene itself, they drag its handle. Say which event to try first. Don't pose the scene to show it, or it is saved so.
