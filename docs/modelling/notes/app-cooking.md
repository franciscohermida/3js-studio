# A model an app cooks

Status: untested (2026-12-09).

For an app's session: what an app's own build of the cooker (`@3js-studio/cook`) draws differently from the studio.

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

**Open:** which of these 0.2.30 fixes.
