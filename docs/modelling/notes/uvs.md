# UVs

Status: untested (2026-12-08; the automatic unwrap landed the same day).

**The studio has:**
- **`studio.unwrap(node, { mode: "normal" })`:** lays UVs out automatically. It cuts the surface into charts, unfolds
  them and packs them, as an Unwrap UVW on top, like the UV Editor's Unwrap.
  - `mode: "lightmap"` lays them out for baking: unwrap the whole set together onto channel 2 ([baking](baking.md)).
  - It works on an object already drawn. A `studio.poly` mesh has no UVs until it is unwrapped.
- **UVW Map:** a planar, box, cylindrical or spherical projection. Its `size` and `gizmo` set the real-world tile: a box
  map 2 m across tiles a plaster image every 2 m on any wall.
- **Unwrap UVW:** a layout by hand. The UV Editor's Flatten by facing gives each of six directions its own square.
- **Mapping coordinates made by the tools themselves:** primitives' Generate Mapping Coords, Loft's `mapCoords` (by
  length along the path, used for the stitch strip in [stitching](stitching.md)), and Sweep's.
- **Maps that need no UVs:** MaterialX's 3D noises (`mx_noise3d`, `mx_fractal3d`, `mx_worleynoise3d`) work by position
  ([materials](materials.md)).

**Seen in runs:** a box UVW Map on every leather part, so that a grain texture could be added later, on a chair.

**Open, to measure:** `studio.unwrap` against a box UVW Map against a 3D map with no UVs, for a grain on a curved
computed part (a cushion): stretching, seams, and the cook time.
