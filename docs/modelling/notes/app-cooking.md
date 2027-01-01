# A model an app cooks

Status: untested (2026-12-09).

For a model that an app of its own will load and draw with the cooker (`@3js-studio/cook`): what an app's build of the
cooker may draw differently from the studio. Skip it when the model stays in the studio.

**Seen with cook 0.2.23** (an app's own build, 2026-12-09; the studio was on 0.2.30). Each worked in the studio and failed in
the app:
- An Editable Poly isn't cooked ("a poly isn't cooked yet"), so computed `studio.poly` meshes don't reach the app.
- An Edit Poly selecting by index hit other faces or vertices: a box's faces and a Lathe's vertices are numbered
  differently there.
- An FFD below a Boolean cooked to nothing; above it, it worked.
- A recess cut by a Boolean showed in the studio but not in the app.
- Lathe's Weld Core, Cap Start and Cap End weren't read.
- A hemisphere sphere came out with no normals.

What does survive 0.2.23 (measured on a bar stool): smooth normals through TurboSmooth, a Boolean and an FFD.
A shell that looks faceted in the app is short of sides: 8 sides with one TurboSmooth is 22.5° steps, which a glossy
finish shows as bands. Use 24 to 32 sides on a curved shell seen close.

These are 0.2.23's; newer cookers fix them (an Editable Poly cooks from 0.2.25).

**A graph that reads the scene** (World, Guide) cooks from the scene's own meshes and guides, unless the app gives its own world (`graphContext`). Look at the cook's `problems`: a graph
that comes out empty names the node there.

In Node, a graph with Simplify, or with fields (surfaces from points, volumes), needs the engine's kernels first: `await loadModifiers(); useKernels(fieldKernels())`
(from `@open-formats/three-modifiers` and `@open-formats/geo`).

**Open:** which of these 0.2.30 fixes.
