# Small detail: knurling, screws, lettering

Status: untested (2026-12-08).

**The studio has:**
- **Text** (`studio.text({ text, size })`, centred on its origin at z = 0);
- **NGon** and **Star** shapes;
- **Extrude**, **Bevel**, **Array**, **Noise**.

**Seen in runs:**
- **Knurling, flutes, scallops:** a toothed outline, extruded. A fine knurl is many teeth under 1 mm deep.
- **Engraved scales and ticks:** small dark boxes on the surface, each placed on a frame taken from the surface normal
  there.
- **Screws and rivets:** a short cylinder with a dark slot, or a domed lathe. Put them where the real ones are.
- **Domes:** a sphere squashed by `scale` and sunk into what it caps.
- **Grilles without Booleans:** bars laid over a frame plate.
- **Rough heaps:** a segmented box with a Noise modifier.
- **Contrast:** polished metal vanishes on a near-white ground, and amber on orange. Choose colours that set a detail
  apart from what it sits on, or it isn't seen at a viewer's distance.

**Open:** Array along a spline for rows of screws or ticks, against instances placed by script.
