# Holes, cuts, edges and joins

Status: untested (2026-12-08).

**The studio has:**
- **Boolean** of live objects: union, subtract, intersect, split, merge, attach, insert;
- **Chamfer**;
- **Edit Poly** and **Poly Select**;
- **Cap Holes** and **Vertex Weld**.

**Seen in use:**
- **Booleans:**
  - Put unions before subtractions in one modifier.
  - Make each cutter longer than what it cuts.
  - Never let two operands' faces lie in one plane, or come within a hair of each other: strict refuses it, and when
    it doesn't, the cut can take nothing away.
  - A part unioned flush onto a face needn't be sunk into it (three-modifiers 0.9.8, 2026-12-14): the Boolean dissolves
    the slivers it makes, and Chamfer and Smart Bevel clean their input's first. If `mesh_check` still finds slivers or
    a bevel folds, `save_repro` with `before` naming the Boolean writes the input, the operands and the result, for a bug
    report. Slivers that stay can be the model's own: a
    flush part whose side runs into the body's chamfer leaves a real step a few µm high (2026-12-14);
    keep the part clear of the chamfer's rise.
  - **A bevel on a Boolean's result is unstable** (the engine's random tests, 2026-12-20; until the engine fixes it): in
    156 of 2,000 cases a Chamfer or Smart Bevel above a Boolean changed under an exact 90° turn or a move, Chamfer
    sometimes left an open surface, and Smart Bevel panicked once. The Boolean alone is sound, apart from tiny volume drift.
    Where the design allows, bevel the parts before the Boolean; where it doesn't, check the bevelled result with
    `mesh_check` (closed, the number of pieces, the volume).
- **Intersect** with several operands keeps only what is inside all of them: use one mask per region.
- **Repeated cut-outs round an axis:** one window outline with a radial Array, as a single operand.
- **Chamfer:**
  - `depth: 0` makes a flat bevel; 0.5 makes Max's rounded curve.
  - Its angle limits are between face normals. A newly added Chamfer starts with Limit Effect on at a Min Angle of 35° (since
    2026-12-11; Max starts with it off), so a round object's facets are left alone; `limitEffect: false` chamfers every
    edge.
  - To chamfer only some edges, select them below it (Edit Poly with `poly_select`).
  - A chamfer on small parts folds inside out above a size (about 0.3 mm on rivets).
- **No raw box edge** where the real thing has a radius: a Box with Chamfer, or a Rectangle with a Corner Radius,
  Extruded and Chamfered by angle.
- **Edge wear in a second material:** Chamfer's Set ID puts the faces it makes on a material ID (checked in Max 2027).
  Extrude already gives its caps IDs 1 and 2 and its sides 3, so use a free one:
  Rectangle (Corner Radius) → Extrude → Chamfer
  `{ limitEffect: true, useMinAngle: true, minAngle, setMaterial: true, materialId: 4 }`, with ID 4 the edge's
  material in a Multi/Sub-Object. The part stays one live object; don't split it into a second mesh.
- **A Rectangle with fully round ends:** a corner radius a hair under half its length, for an Extrude. Under a Bevel of several levels leave more: a radius
  of 7.4 mm on a 15 mm length left two triangles inside out, 7.0 did not ([profiles](profiles.md), "Bevel collapses narrow features").
- **Parts meeting at a seam** (a front shell on a case body, a lid on a box):
  - make one body, round its edges once, then split it at the seam, so each part ends at the seam's walls and
    neither crosses past it;
  - keep both parts on the same pivot, so procedural materials continue across the seam;
  - check that the two parts' intersect comes out empty.

**Open:** Chamfer by angle against Chamfer by selection on a Rectangle with a Corner Radius, Extruded.
