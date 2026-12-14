# Building with scripts: strict builds, placement, smoothing

Status: untested (2026-12-08). These are facts from runs, not alternatives measured side by side.

**The studio has:**
- `run_script`: many objects in one undo step.
- `script_reference`: the API in brief, `"<type>"` for one type's settings, `"modifiers"`, `"materials"`.
- `measure`: sizes, `gap`, and `section` cuts.
- `mesh_check`: open, non-manifold, degenerate and inside-out faces.
- `look`: views, `ortho`, `fit`, and a `reference` picture beside the model.

## Building

- **Build with `strict: true`.** Strict takes the whole script back if any object it touched ends open, non-manifold or
  empty. Its refusal names the object, the operand and why. Fix what it names; don't answer a refusal by building
  without strict.
- **Read the whole answer.** The refusal comes first, then the geometry report: size, triangles, closed, volume, and
  problems with a severity. A broken object's `where` says where.
- **Clean edges don't mean every cutter cut.** A Boolean whose cutter took nothing away leaves the object closed, and
  `mesh_check` finds nothing wrong. Confirm a cut with a section or a look.
- **Start a new scene in a call of its own** (`run_action` `file.new`). Inside a building script it is refused.
- **Look only after a build has succeeded.**
- **Read a type's settings before using it** (`script_reference "<type>"`). An unknown setting is refused, and the
  script is taken back.
- **Before calling a tool's geometry wrong, cut a section** (`measure` with `section`): a volume fits many shapes.

## Placement

- A box's width is X, its length Y, its height Z.
- Every primitive's pivot is at its bottom centre. Cylinders, cones and tubes stand along +Z: `rotation: [0, 90, 0]`
  lays one along +X, `[-90, 0, 0]` along +Y.
- Round parts: enough sides for how close they are seen (a multiple of 4 keeps the box on the radius).
- Name every part apart. Duplicate names are accepted silently, and a lookup by name finds only one.
- Seat parts on a curved surface at the surface's own height there: keep the function that built the surface and call
  it.
- An angled subassembly (a headstock, a lid) gets its own local frame, written once; every part is placed through it.

## Deforms (FFD, Bend, Path Deform…)

- **FFD on a shape moves only its knots:** a straight length of a Line doesn't bend until it has knots along it
  (Refine, or more points when drawing it).
- **FFD's `extent` takes `[[minX, minY, minZ], [maxX, maxY, maxZ]]` only.** A `{ min, max }` object is accepted
  today and does nothing, so a part meant to share another's lattice silently doesn't (seen in a modelling run,
  2026-12-11; the script layer will refuse it later).

## Editable Poly and `studio.poly`

For a small cage under TurboSmooth (SKILL.md, rule 4), not a dense mesh computed point by point. An older app cooker
may not cook an Editable Poly ([app-cooking](app-cooking.md)). When you make one:

- `studio.poly(vertices, polygons)` builds an Editable Poly from computed points. The polygons run counter-clockwise
  as seen from outside.
- **Coincident vertices weld:** parts of one mesh that meet at a corner become non-manifold. Overlap them instead.
- **Long surfaces need sections along them:** two rings make a ruled surface whose quads split arbitrarily.
- **A computed mesh shades faceted** until it has smoothing:
  - `addModifier("smooth", { groups: 1 })` for an organic part;
  - `{ auto: true, threshold: 40 to 60 }` for a part with edges to keep.
- **A Catmull-Rom path through unevenly spaced points loops back on itself.** Space the points evenly, or don't smooth
  a path that is already dense where it bends.

## Open

- Nothing has been compared: for example, a computed mesh against the same part from primitives and modifiers, in edit
  time and draw time.
