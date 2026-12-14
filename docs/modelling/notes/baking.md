# Baking: lightmaps and materials for a cheap draw

Status: the tools checked on a test room (2026-12-12); not yet used on a real model.

**When:** bake when what is shown must be cheap to draw, as in a game or a web viewer. A model that stays in the studio
or goes to a renderer needs no bake.

**In 3ds Max:** Render to Texture: a lightmap or complete map baked onto a second map channel, laid out by an automatic
flatten, with the bakes wired into a new material.

**The studio has (2026-12-12): recipes.** `studio.bake([set], "recipe")` (or the `bake` page tool) runs a named bake;
`bake_recipes` lists them. Built in: `lightmap` (bounced light; direct stays live), `lightmap-all`, `complete` (the final
lit colour, drawn unlit), `occlusion` (in a texture), `occlusion-vertices` (per vertex, no UVs: for a game with no
textures), `material` (procedural materials to bitmaps and a new material of them). A recipe can be written out whole
in the call, or kept in the scene (the Bake window's Duplicate, key 0). It unwraps the set together on channel 2 first
when the set has no UVs there. See the result with `look`'s `bake` ("baked", "bakedLight", "occlusion", "complete").

**Step by step, when a recipe doesn't fit:**
1. **`studio.unwrap([set], { mode: "lightmap", channel: 2 })`:** one atlas for the whole set at one density, on map
   channel 2, beside the texturing UVs on channel 1. Always unwrap the set together: unwrapping each object alone onto
   channel 2 overlaps them on the page.
2. **`studio.uvReport([set], { channel: 2 })`** (or the `uv_report` page tool): each object's density and stretch, how
   much of the page is covered, overlapping texels (a lightmap must have none), and UVs outside 0 to 1.
3. **`studio.bakeLight([set], { size, samples, light: "bounce" | "all" })`, in a later call:** a lightmap of the light
   the set receives, drawn in the views (View > Show Baked Lighting).
4. **`studio.bakeMaterial([set], { size })`:** procedural materials baked into base colour, roughness and metalness
   bitmaps on channel 2, with a new material made of them.

A Bitmap map has Max's Map Channel, so a baked map reads channel 2 while the texturing stays on 1.

**Seen in runs:**
- **Per-vertex occlusion on big flat faces** (cooker 0.2.33 and the views, 2026-12-14): the bake splits the
  triangles where occlusion strays from the blend of their corners (`refine`, on by default; `refine: false` turns it
  off; `{ tolerance, minEdge, levels, maxTriangles }` tune it; the report says `added` and `capped`), and the cooked
  asset carries the new vertices. On one model it added 10% to the triangles, on another 44%. A big panel no longer
  needs a region mask or a tight threshold against the smear; keep a mask only where it shapes the look. Since cooker
  0.2.34 the `edge` attribute is refined the same way, and a point buried inside a sunk part (a label set into a panel)
  takes its value from its visible neighbours instead of reading 0.
- **A material reading `occlusion` through geompropvalue needs no recipe:** the views and the cooker bake it themselves,
  refined. The `occlusion-vertices` recipe is something else: values stored at the object's own vertices for the Baked
  looks.
- **Whatever stays in the scene counts as the asset:** a preview floor plane occludes the model's underside in the
  bake. Take preview planes and lights out of an asset before it ships.

**For a .glb:** a baked atlas over a whole room is coarse (about 130 m² at 2048² is 6 mm a texel); tiled bitmaps at
real-world size ([uvs](uvs.md)) keep floors and walls sharp, and the bake suits props. Whether baked images reach the
file is unchecked; see [materials](materials.md) for what the export carries.

**Open:** a lightmap's size and samples against its look at the viewer's camera; what an app's cooker carries of channel 2
and the baked material ([app-cooking](app-cooking.md)).
