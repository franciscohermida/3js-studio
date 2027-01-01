# Gap lines: parting lines, panel gaps, small holes

Status: untested (2026-12-23). From two builds of moulded plastic (a games console, a television), checked against their reference sheets.

**The studio has:** **Boolean** (subtract), **Chamfer**, **Smart Bevel** (with the Boolean's `selectSeam`, it bevels the cut's edge alone), **XForm**.

**Seen in use:**
- **A gap is a real cut with a dark strip in it.** On a part about 20 cm wide: a cut 0.6 to 0.7 mm wide, and a separate dark strip 0.1 to 0.15 mm under
  the skin. A line drawn in the material alone has no lip to catch the light.
- **Keep the dark near the surface.** With the strip deeper than about 0.25 mm the lower lip caught the light, and the dark line turned into a white one
  from above. The same goes for the holes of a socket: the dark 0.35 mm behind the face.
- **Not too black, not too even.** A pure black line of one width reads as drawn. Real gaps are dark grey-brown and carry a small bevel on each lip.
- **Two halves of a case:** one body, its edges rounded once, then cut at the seam ([booleans-and-edges](booleans-and-edges.md), "Parts meeting at a seam").
- **Look at it from where it will be seen.** From 3.5 m with a long lens, parts less than a millimetre apart flicker into each other in `look`; the same
  place is clean from 0.8 m in the same direction. That is the view, not the model.

**Open:** the width that still shows at a given distance; a cut against a height in a code map for lines nobody sees up close.
