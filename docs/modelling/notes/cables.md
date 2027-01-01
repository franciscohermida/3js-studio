# Loose cables: leads, cords, hoses

Status: untested (2026-12-28).

A lead that lies where it fell: a lamp's cord across a desk and down to the wall, a gamepad's lead looped on the floor, a wire hung
between two posts. For pipes along a wall, bundles and rails, whose way is drawn and not fallen, see
[bent-tubes](bent-tubes.md).

**In 3ds Max:** a Line drawn by eye and made renderable, or a rope simulated and collapsed.

**The studio has** the **Cable** (Create > Shapes, `studio.cable`, `create_cable`): two points, a length and a thickness. It finds its
way round what stands between them, lies on the real shapes of what is there, goes through nothing, and keeps its line in the scene. Moving
an end, or what it lies on, settles it again; nothing else does.

## Building one

- **Two points, two names.** Both are Point helpers, linked to the part they are on and exposed, so whoever places the model names them and
  what is on them goes with it from then on. Without them, a Point has to be put beside every placement by hand.
  - **"Socket"** is the mouth a plug goes into, its Z straight out of the device. With more than one, say which: "Video socket",
    "Power socket".
  - **"Lead"** is where a cable leaves, its Z the way it goes: the end of a plug's sleeve, or of the strain relief of a lead that is fixed
    to the device.
- **Give the model a socket** where something plugs into it, and a "Lead" where its own lead is fixed. A lamp with a fixed lead has the cable's
  end at `"Lamp/Lead"`; a monitor has only its sockets, and a cable ends at the plug that is in one.
- **Give it its real length.** Slack is for a quick one. A lamp's lead is 1.5 to 2 m, a mouse's 1.8, a gamepad's 2 or more: what is left
  over is what makes its loops. As long as the way between its ends it looks pulled, and shorter it is drawn taut and said.
- **Thickness and stiffness:** a mains lead 6 to 7 mm and 0.5; a mouse's or an earphone's 3 mm and 0.35 or less; a hose 0.8 and more.
- **Fallen some other way:** `drop` 0, 1, 2 … Choose the one that suits the picture before moving anything.
- **Taken somewhere:** a Point it passes by, behind the desk or through a hole; `held` where a clip or a hook carries it.
- **Its plugs are objects of their own,** best a scene each, which exposes its "Lead". Its pivot is what goes to the socket's mouth, its Z out of
  the device, sleeve and all. The plug stands on the socket and the cable leaves from the plug, so all of it goes with the monitor:

  ```js
  studio.node("Video Plug").standOn("Monitor/Video socket");
  studio.cable({ name: "Video Lead", from: "Video Plug/Lead", to: "Tower Plug/Lead", length: 1.8, thickness: 0.007 });
  ```

  Model the plug round its own axis, not along a lead that will lie some other way tomorrow. Put the "Lead" at the
  sleeve's end or just inside: a cable passes freely through parts under 12 cm that its end is in or touches, so its own plug isn't in its way.
- **Order matters where they cross:** each lies over those made before it.
- **Its section** is a round tube with a mapping, V along it. For a flat strap, a Sweep on it; for a braid, PolyWire: both take its line.

## In a scene that moves

A control, a key, an IK handle or a hand can move either end: the lead follows in each frame, and comes to rest after. In a game too, with
nothing to set up. A cable inside a placed scene belongs to that scene; one between two placed scenes, to the scene that places both.

**Missing:** wind; plugs that come out; two cables tangled in each other's loops (each lies over the last, never under).
