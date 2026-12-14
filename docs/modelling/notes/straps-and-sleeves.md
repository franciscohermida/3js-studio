# Straps, sleeves and bands on a tube

Status: untested (2026-12-08).

**In 3ds Max:** a sleeve is a Lathe or a Sweep along the tube's path. A strap is a Sweep with a flat rectangular section
along a loop, or a Tube primitive flattened. Buckles are small extruded outlines.

**The studio has:**
- **Sweep**, with a section along a shape (bar, tube…);
- **Lathe**, for a sleeve round a straight tube;
- the **Tube** primitive;
- **Loft**, for a custom section along a path;
- **Shell**, to give a surface thickness;
- **Extrude**, for a buckle's outline.

**Seen in runs:**
- Computed rings for the sleeves, and computed flat loops and tabs for the straps, on a chair.
- Another build made its sleeves as revolved profiles, after a Chamfer on a `tubeAlong` sleeve broke its mesh (112 open edges)
- The reference had a strap round a leg, which one build missed: list the reference's straps.
- A strap that changes direction over a rail: a path coming down the front of a rail can only pass under it. To hang
  over the rail, the strap meets its back.

**Use the live route** (SKILL.md, rule 4): a sleeve is a Tube primitive or a Lathe; a strap a Tube primitive (short and
wide), or a Rectangle with a Corner Radius Extruded and bent by Path Deform; a tab a Rectangle with a Corner Radius,
Extruded.

**Open:** a Sweep with a bar section along a loop, against a computed band. Chamfer on `tubeAlong` output.
