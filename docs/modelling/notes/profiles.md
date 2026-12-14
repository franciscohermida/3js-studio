# Turned parts and profiles: Lathe, Extrude, Bevel, Loft, Sweep

Status: untested (2026-12-08).

**The studio has:** shapes (Line, Rectangle, Circle, NGon, Helix, Text…) and the modifiers that make a mesh from them:
- **Lathe:** a profile turned about an axis;
- **Extrude:** a shape pushed out to a height;
- **Bevel:** an extrude in up to three levels, each with its own outline;
- **Loft:** shapes carried along a path;
- **Sweep:** a built-in section carried along a shape.

**Seen in runs:**
- **Lathe:** turned parts are a closed Line profile in XZ with `axis: [0, 0, 1]`. Use `weldCore` when the profile
  touches the axis. Write the profile counter-clockwise in XZ: a clockwise one came out inside out in an app's cooker
  (2026-12-09) without `mesh_check` flagging it; look at it lit from inside and out to be sure. Knobs, cups, glides and domes are all this.
- **A sphere meeting a neck of radius r:** start its arc where z = c − √(R² − r²).
- **Corner radius and edge chamfer are separate settings:** an outline's corner radius rounds its corners in plan,
  a Chamfer rounds the edges along them. A request for rounder corners is never a bigger chamfer all round.
- **Extrude:** a shape drawn in XY and turned `[90, 0, 0]` stands in XZ and extrudes toward −Y.
- **Bevel's levels make exact edge profiles.** A rim chamfer of c is a start outline of −c, then +c over c, 0 up the
  side, and −c over the last c.
- **Bevel collapses narrow features.** Keep the total inward outline under half the narrowest part, and under the
  radius of the tightest concave turn.
- **Loft:** the shape's X points away from the path and its Y up; X lands on the left of the direction of travel, so a
  loop drawn counter-clockwise in plan puts a moulding inside the room. Drawn along a polyline with `pathSteps: 0`,
  `shapeSteps: 0`, `banking: false`, its corners mitre cleanly. Shapes are left out of a .glb export, as Max leaves a
  spline out, so the profile needn't be hidden for it. For a profile on a vertical path (an architrave), draw the path flat and turn the object. On a helix, keep `banking: false`; on a path you
  sampled yourself, set `pathSteps: 0`. A shape's own transform is ignored.

- **Sweep:** size the section with `sectionSize` (`{ section: "bar", sectionSize: { length, width } }`, a cylinder
  `{ radius }`); left out, it is Max's default, 6 units across.

**Open:** Sweep's built-in sections against Loft for mouldings and rails.
