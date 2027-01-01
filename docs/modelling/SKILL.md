---
name: modelling
description: How to model well in 3js Studio. The rules (work against the reference, keep it parametric, rate your own work) and an index of technique notes such as cuts and edges, cushions, stitching, glass and UVs. Load it before building or changing any model there.
---

# Modelling in 3js Studio

For an agent building a model in 3js Studio through its page tools. The studio works the way 3ds Max does: Max's axes
(Z up), metres unless the scene says otherwise, primitives, shapes, modifier stacks, Editable Poly and Booleans. The
rules below always apply. The index after them points to a note for each feature a model may have: look one up when
your model has that feature. A note says what exists and what has been measured; it is not a plan to follow.

## Rules

1. **Read what the request asks for:** what the model is for, how close it is seen, and any score it must reach ("at
   least 8/10"). Name the level at the top of the hand-over.
2. **Correctness is the minimum:** every object closed, parts attached (nothing floating or poking through), cuts that
   cut, sizes as asked.
3. **Work against the reference.** List its visible features first and tick them off at the end. Get each main
   part's shape and section right beside the reference before its detail, and size what people use against a person
   (a seat, a handle). When the reference is a real product, look up its published dimensions before reading sizes
   off a picture. Primitives are parts of a shape, not the shape: a box standing in for a cushion is a first pass.
4. **Parametric first:** primitives and shapes with their modifiers, looked up in the index (the studio may have the
   tool). Where a shape is better made by hand, poly-model it: a low-poly cage (an Editable Poly) subdivided by
   TurboSmooth keeps it light and its smoothness a setting. Where parts share a shape or a size, make them share it in
   the scene (one shape used by both, as an instance or a reference), so a change carries to every part. When fixes
   pile up on a part, rebuild it cleanly before the next fix.
5. **Rate your own work before you stop.** Score it against the reference, honestly, with the evidence for each score.
   If the request set a score, keep working until you reach it. To get there, look at the model beside the reference
   from the reference's own angle and at the distance it will be seen, name the largest difference, fix it, and look
   again. The page tool `look` with `reference: { image, crop, opacity, mode: "blend" }` draws the reference over
   the view from any camera, so this needs no render. A capture only shows the two; the judging is yours.

## Index

Each feature's note: what a 3ds Max artist would use, what the studio has, what has been measured, and what is
missing.
- **Untested:** the note says only what exists.
- **Measured:** ways of building it were tried side by side and compared.

| Feature | Note | Status | Checked |
| --- | --- | --- | --- |
| Matching a reference sheet | [reference-sheets](notes/reference-sheets.md) | untested | 2026-12-23 |
| Scripts, strict builds, placement, smoothing | [building-scripts](notes/building-scripts.md) | untested | 2026-12-08 |
| Stitching | [stitching](notes/stitching.md) | measured | 2026-12-08 |
| Piping and seams | [piping](notes/piping.md) | untested | 2026-12-08 |
| Straps, sleeves and bands on a tube | [straps-and-sleeves](notes/straps-and-sleeves.md) | untested | 2026-12-08 |
| A plate or badge on a curved surface | [plate-on-a-curve](notes/plate-on-a-curve.md) | measured | 2026-12-08 |
| Loose cables: leads, cords, hoses | [cables](notes/cables.md) | untested | 2026-12-28 |
| Bent tube frames | [bent-tubes](notes/bent-tubes.md) | untested | 2026-12-08 |
| Carved surfaces over an outline | [carved-surfaces](notes/carved-surfaces.md) | untested | 2026-12-08 |
| Soft goods: cushions, slings, panels | [soft-goods](notes/soft-goods.md) | untested | 2026-12-08 |
| Turned parts and profiles: Lathe, Extrude, Bevel, Loft, Sweep | [profiles](notes/profiles.md) | untested | 2026-12-08 |
| Holes, cuts, edges and joins | [booleans-and-edges](notes/booleans-and-edges.md) | untested | 2026-12-08 |
| Parts melted into one solid: land, rock, caves | [volumes](notes/volumes.md) | untested | 2026-12-28 |
| Repeats: instances, arrays | [repeats](notes/repeats.md) | untested | 2026-12-08 |
| Trees and other foliage | [trees](notes/trees.md) | untested | 2026-12-25 |
| Mechanisms: gears, chains, threads, linkages | [mechanisms](notes/mechanisms.md) | untested | 2026-12-08 |
| Lids, drawers, switches and lamps that work, and showing them | [controls](notes/controls.md) | untested | 2026-12-26 |
| One scene or several: flat, or scenes placed in scenes whose objects still move | [scenes-in-scenes](notes/scenes-in-scenes.md) | untested | 2026-12-28 |
| Gap lines: parting lines, panel gaps, small holes | [gap-lines](notes/gap-lines.md) | untested | 2026-12-23 |
| Small detail: knurling, screws, lettering | [small-detail](notes/small-detail.md) | untested | 2026-12-08 |
| Wear and ageing as geometry | [wear](notes/wear.md) | untested | 2026-12-09 |
| A model an app cooks (what its cooker draws) | [app-cooking](notes/app-cooking.md) | untested | 2026-12-09 |
| Glass and lights | [glass](notes/glass.md) | untested | 2026-12-08 |
| Materials and maps | [materials](notes/materials.md) | untested | 2026-12-08 |
| Base colours: how dark, how bright, and how each tone mapping shows them | [base-colours](notes/base-colours.md) | measured | 2026-12-29 |
| Surfaces and effects as code (Code Map): wood, stone, rust, cloth, wear, snow, water, light that moves | [code-maps](notes/code-maps.md) | measured | 2026-12-22 |
| UVs | [uvs](notes/uvs.md) | untested | 2026-12-08 |
| Rendering: a picture or an animation while you model on | [rendering](notes/rendering.md) | untested | 2026-12-30 |
| Baking: lightmaps and materials for a cheap draw | [baking](notes/baking.md) | untested | 2026-12-10 |

[categories.md](categories.md) groups the notes by kind of object (furniture, instruments, vehicles…).
