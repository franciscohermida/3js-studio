# Building with scripts: strict builds, placement, smoothing

Status: untested (2026-12-08). These are facts seen in use, not alternatives measured side by side.

**The studio has:**
- `run_script`: many objects in one undo step.
- `script_reference`: the API in brief, `"<type>"` for one type's settings, `"<call>"` for what one call takes
  (`"line"`, `"text"`, `"unwrap"`, `"bake"`, with an example), `"modifiers"`, `"materials"`.
- `measure`: sizes, `gap`, and `section` cuts.
- `mesh_check`: open, non-manifold, degenerate and inside-out faces. With `parts: true`, faces of two parts in one plane
  (they flicker) and parts touching nothing: ask it once the model is together. With `scene: true`, the whole scene as a
  person's Check Scene lists it, worst first: missing pictures, holes, things through each other, what weighs most. Ask it
  before calling a scene done; a line may still be meant, so look at it before mending.
- `look`: views, `ortho`, `fit`, and a `reference` picture beside the model.

A short tool set (a shared scene, `/__mcp-lean`) has fewer tools than these notes name:
work with the ones listed.

## Building

- **Build with `strict: true`.** Strict takes the whole script back if any object it touched ends open, non-manifold or
  empty. Its refusal names the object, the operand and why. Fix what it names; don't answer a refusal by building
  without strict.
- **Read the whole answer.** The refusal comes first, then the geometry report: size, triangles, closed, volume, and
  problems with a severity. A broken object's `where` says where.
- **Clean edges don't mean every cutter cut.** A Boolean whose cutter took nothing away leaves the object closed, and
  `mesh_check` finds nothing wrong. Confirm a cut with a section or a look.
- **Start a new scene in a call of its own** (`new_scene`, or `run_action` with `file.new`, where it is listed). Inside a building script it is refused.
- **To find the step that broke a mesh,** turn its modifiers off from the top down (`handle.enableModifier(id, false)`, the ids
  from `handle.modifiers`) and read the report after each: they keep their settings, and `true` turns them on again.
- **Look only after a build has succeeded.**
- **Read a type's settings before using it** (`script_reference "<type>"`). An unknown setting is refused, and the
  script is taken back.
- **Before calling a tool's geometry wrong, cut a section** (`measure` with `section`): a volume fits many shapes.

## Keeping the scripts

The scene keeps its objects, stacks, settings and Code Maps, so a small change (a size, a colour, an edge) is made in
the open scene. What it doesn't keep is what a script computed (points handed to `studio.poly`, cloth settled outside)
and the sizes its parts share: changing those is a rebuild, quick with the script and a fresh start without it.

- **With files of your own,** give each model one folder, unless the project already has a place for it: the numbered
  scripts (one per part, the shared sizes in the first), whatever data they read, the reference, and a short `notes.md`
  with the build order and what was decided. Not a temporary folder. What the scene loads, such as pictures, needs a
  lasting place too.
- **Keep the last version of each script,** the one that built the saved scene. Earlier tries aren't needed.
- **After a change by hand in the scene,** put it in the script too, or say in the notes that the scene is ahead.
- **To check a set of scripts:** build them in an empty scene and compare `measure`'s answer with the saved scene's.
- **With only the tab,** save the scene, and offer the person the script as text if they may want changes later.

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
  today and does nothing, so a part meant to share another's lattice silently doesn't
  (2026-12-11).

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
