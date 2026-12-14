# Materials and maps

Status: untested (2026-12-08; the API it describes landed the same day).

**The studio has:**
- **OpenPBR Surface, the default:** `studio.material(type, …)` with no type makes one. It covers base, specular,
  transmission, subsurface, coat, fuzz, thin film and emission. The views and both path tracers draw it, it is read and
  written as `.mtlx`, and it goes back to Max as its own OpenPBR Material.
  - Settings use OpenPBR's names: `base_color`, `specular_roughness`, `transmission_weight`, `geometry_thin_walled`…
  - Physical (Max's names), VRayMtl and Multi/Sub-Object remain, for scenes from and to those tools.
- **`script_reference "materials"`** gives every material and map grouped by what it is for, each with what it makes.
  `script_reference "<type>"` gives one type's settings; for a map whose name is also a modifier's, ask for
  `"map:<type>"` (`"map:noise"`).
- **Maps:** 88 types, scripts can make every one, and they wire into a material's slots by name.
  - Max's own: Bitmap, Checker, Noise, Gradient, Cellular, Normal Bump…
  - MaterialX nodes (`mx_*`), wired into each other's inputs.
  - V-Ray's.
- **Leather grain and wear, as the registry describes them:**
  - Cellular, or `mx_worleynoise2d` over the UVs, or `mx_worleynoise3d` through space without UVs: "leather grain,
    scales, cracks".
  - Noise, `mx_fractal2d`, or `mx_fractal3d` (no UVs): grain, stains, wear.
  - Normal Bump or `mx_normalmap`: relief from an image.
  - VRayDirt: dirt in creases.
- **Reading and changing in place:**
  - `studio.materials()` lists every material with its settings, wired maps, the objects using it, and whether it is
    unused.
  - `studio.materialOf(name)`.
  - `studio.setMaterial(name, { setting: value }, { slot: mapName | null })`: change a colour without making a new
    material.
  - `studio.setMap`, the same for a map.
  - `studio.deleteMaterial(name)`, or `"unused"` for every material nothing uses.

**Procedural masks** (grime by height, a patina's region, ring stains; from a washing machine, 2026-12-09):
- Keep every mask in the object's or prop's space, never in world space. A world-space mask slides across the prop when
  it moves.
- MaterialX's world space is three's frame (Y up, Z toward the viewer). Object space is the part's own Max frame
  (Z up), so a height mask reads Z in object space and Y in world space.
- MuTracer 0.4 doesn't take `mx_magnitude`: write a length as `sqrt(dot(v, v))`.

**Seen in runs** (before the API above): one material per finish (leather, steel, plastic, brass); agents couldn't
change a material, so they made new ones and left the old ones behind.

**Into a .glb** (what the export carries; measured 2026-12-11, four gaps fixed the same day):
- Bitmaps reach the file in their own type: a JPEG stays a JPEG. For a web page, `export_glb` with `images: "jpeg"`
  makes every image JPEG except see-through ones, and `maxTextureSize` caps them (a 512² image at 256 came to 53 KB).
  File > Export keeps each image's own type and has no cap.
- A roughness bitmap exports, packed as glTF's metallic-roughness texture.
- Normal maps (Normal Bump, VRayNormalMap, `mx_normalmap` in `geometry_normal`) export as `normalTexture`.
- A map in a colour slot replaces the colour, as in Max's materials. To tint it, wire it through a map that multiplies
  (Color Correction, Mix). Those are shader nodes only, so the plain material a .glb is written from leaves them at
  their value: for a .glb, bake the material (`studio.unwrap([nodes], { mode: "lightmap", channel: 2 })`, then
  `studio.bakeMaterial([nodes], { size })`), which writes the tinted result as an image ([baking](baking.md)).
- A procedural material exports as its plain colour: bake it first ([baking](baking.md)), or use images.
- Glass: see [glass](glass.md).

**Seen elsewhere, untested here** (the scan-to-threejs skill of the open-source 3D Model Anything project, read
2026-12-15):
- A colour sampled from a photo is darker than the material, since the photo's lighting is in it: brighten it about
  1.3–1.4×, then nudge it toward the photo.
- Clearcoat roughness below 0.05 under strong lights overflowed half floats into black frames; anisotropy on a mesh
  without tangents gave NaNs. Keep clearcoat roughness at 0.05 or above, and give an anisotropic mesh tangents.
- For the app that draws the model: every forward light is evaluated on every lit pixel and costs more than linearly
  (there, 1 light about 7 ms, 10 about 40 ms), and transmission re-renders the scene each frame. Let emissive parts
  and bloom stand in for small glow lights, and prefer alpha to transmission where the two look the same.

**Open, to measure:** which of the grain maps reads as leather at a viewer's distance and close up, with UVs from
`studio.unwrap` against the 3D maps that need none; OpenPBR's fuzz and coat for leather against plain roughness.
