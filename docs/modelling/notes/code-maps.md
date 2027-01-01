# Surfaces as code: writing a Code Map

Status: measured (2026-12-22): twelve surfaces and effects written this way, four of them matched to a photograph.

A **Code Map** (`studio.map("code", { params: { code }, maps })`) is one small WGSL function that gives a colour or a number for a point of a surface. A
rich material is three to five of them on one OpenPBR material: 2 to 4 KB of text, with no image and no UVs needed. Use one where a texture would need a high
resolution, where the pattern must agree on every side of an object, where a surface follows the shape (worn edges, snow on top), or where it moves. Use the
ready maps (`script_reference materials`) for a plain noise, a gradient or a checker.

## The function

`fn colour(p: vec3f, px: f32, a: vec3f) -> vec3f { … }`: the map's function comes first; helpers, `const`s and structs come after it. It returns
`vec3f` (a colour, or three numbers) or `f32`. Ask for what it needs by name, in any order:

| Name | What it is |
| --- | --- |
| `p` | the point in the object's own space, in the scene's unit: the one to begin with. The same wherever the scene is placed inside another, at any size |
| `wp` | the point in the world, for a pattern that runs on across objects |
| `n` | the surface's direction in the world, Z up, without the material's bump |
| `uv` | the UVs, 0 to 1 |
| `px` | how wide a pixel is there, in `p`'s unit |
| `time` | seconds |
| any other name | an input of your own: `paint: vec3f` is a colour, or three plain numbers as `"0.5, 0, -1"`, `wear: f32` a number, and either takes another map. 16 at most, 8 of them wired |

- **Name what differs.** The same worn paint in three colours is one function with `paint`, `rust`, `wear` and `scale`, worn by three materials: one shader, and a value changed shows at once.
  The numbers typed into the code make three functions, and a compile at every change.
- **Before writing one, look for one to reuse:** `studio.maps()` gives each map's code and `inputs`. The same code with other values is a new map:

```js
const worn = `fn worn(p: vec3f, px: f32, paint: vec3f, rust: vec3f, wear: f32, scale: f32) -> vec3f {
  return mix(rust, paint, smoothstep(wear, wear + 0.05, fbm3(p * scale, 5, px * scale) * 0.5 + 0.5));
}`;
const inputs = { scale: { min: 1, max: 40, default: 8 } }; // a number is 0 to 1 unless its range is said
const door = studio.map("code", { name: "door paint", params: { code: worn, inputs, paint: "#2255aa", rust: "#6b3a1e", wear: 0.4 } });
const gate = studio.map("code", { name: "gate paint", params: { code: worn, inputs, paint: "#7a1f1f", rust: "#6b3a1e", wear: 0.6 } });
studio.setMap("gate paint", { wear: 0.7 });
```

- `px` can be 0 (a renderer that doesn't know it), so never divide by it. The function has to give an answer for any point by itself: there are no
  textures and no derivatives (`dpdx`, `fwidth`), since a path tracer has no neighbouring pixel.
- In a bump slot (`geometry_normal`) the number is a **height in the scene's unit**, and the slope is worked out from it. Give real sizes: 0.0002 for the
  grain of leather, 0.004 for a stone's face. An object scaled down shrinks its pattern but not its heights, so its relief looks deeper. A height too tall for its width is the usual reason a close-up looks like foil.
- Colours are linear light, not screen values: `screenColour(vec3f(0.80, 0.42, 0.20))` turns a picked `#cc6b33` into one. A colour over 1 is only for
  `emission_color` (with `emission_luminance: 1`).
- Loops may take 4096 turns in all for one point; past that it draws magenta, or 1 where it returns a number.
- Don't write noise: `script_reference { topic: "map:code" }` lists the library (noise, cells, bricks, weave, hexagons, scratches, distances, blends,
  colour), one line each, and `code:<name>` shows one. Call them by name; only what is used goes in the shader. Their last argument `w` is the pixel's
  width in the pattern's own unit: `fbm3(p * 40.0, 6, px * 40.0)`. It fades detail out before it would shimmer.

## How to write one

1. **Decide the size first.** Work in metres: a brick is 0.215, a leather grain 0.002, a wood ring 0.004. Then the scale of a pattern is one over that.
2. **One masks map, then small maps that read it.** The masks map does the work and returns three numbers (how much paint is left, how high, how dirty).
   Colour, roughness, metalness and height each take it in `a` and pick what they need. They agree with each other because they read the same edge, and
   it is worked out once for a pixel.
3. **Think in layers, as the thing was made:** steel, then primer, then paint, then dirt. A layer ends at a threshold on noise: `smoothstep(e, e + w, m)`
   with a small `w`, so the edge is crisp. Wide soft blends are what make a procedural surface look like one.
4. **Break every regular thing three times:** bend its coordinates with noise, give each cell its own size, tone and turn (`hash12` of its id), and lay
   something large and slow over the whole.
5. **Far away.** A thin line (a crack, a joint, a wire) is never drawn thinner than a pixel, and is dimmed by as much:
   `let w = max(width, 0.6 * px * scale); line = exp(-d / w) * width / w;`. Without it, glowing cracks break into sparks. A threshold's edge may soften with
   `px`, up to a limit (`e + min(px * 20.0, 0.08)`): without one, snow far away turned grey.
6. **Three sizes of detail:** what is seen across the room, at arm's length and up close. Fade the fine one with `fadeOut(px * scale)`.
7. **Roughness carries as much as colour.** Water, wear, grease and dust show in it first.

```js
const masks = studio.map("code", { name: "masks", params: { code: `fn masks(p: vec3f, px: f32) -> vec3f {
  let damp = fbm3(p * 5.0, 6, px * 5.0);
  let fine = fbm3(p * 60.0, 5, px * 60.0);
  let rust = smoothstep(0.10, 0.16, damp + 0.25 * fine);
  return vec3f(rust, fine, damp);
}` } });
const on = (code) => studio.map("code", { params: { code }, maps: { a: masks } });
studio.material("openPBR", { name: "rusty", maps: {
  base_color: on(`fn colour(a: vec3f) -> vec3f { return mix(vec3f(0.62, 0.60, 0.52), vec3f(0.22, 0.07, 0.015) * (1.0 + 0.5 * a.y), a.x); }`),
  specular_roughness: on(`fn rough(a: vec3f) -> f32 { return mix(0.35, 0.85, a.x); }`),
  geometry_normal: on(`fn height(a: vec3f) -> f32 { return 0.0004 * a.x * (1.0 + a.y); }`),
} });
```

## Look, correct, look

- A mistake comes back in `run_script`'s answer with its line and the compiler's reason. The last version that worked stays drawn.
- `look { material: "rusty", across: 0.5 }` draws it on a sphere and a square 0.5 across under a light that never changes; `shape: "square"`, `"floor"` or
  `"sphere"` for one of them. `look { map: "masks", shading: "value" }` draws the plain number, with its least, most and mean: do this first when a surface
  isn't what you meant, since a threshold outside a noise's range is the usual reason nothing shows.
- Always look three times: from where it will be seen, up close (`across: 0.03`) and far away. Far away, look at `size: 512` and again at `size: 2048`: where
  the small one is speckled or has another tone, detail is thinner than a pixel.
- **For relief, `light: "low"`:** `look { material: "rusty", light: "low" }` lights the square from 8 degrees above it. A height too deep goes half black, one
  too flat shows nothing, and one that repeats shows its copies side by side (Break Up Tiling is for a Bitmap that does). It is darker than the usual light and no measure of colour.
- **Against a photograph:** [below](#against-a-photograph).
- **A render by boa-ray draws it too**, live, with its height and its time. A function the views take may still be more than boa-ray does at one point, or write into an array at an index worked out as it
  runs: the script's answer says so with the line (`boa-ray can't draw it: …`), and it is magenta there until put right.
- **After an edit, no small pictures first:** a `look` that answers `compiling` is asked again after the seconds it says, and a large render waits by itself for the function's compiled form
  (`frame_window` says so in `waitsFor`).
- Expect two to five tries.

## Against a photograph

`look { material: "rusty", reference: { image, crop: [x, y, w, h], across: 0.5 } }` draws the square as wide as the crop is in reality (`across`, in the scene's
unit), the material left and the photograph right at one scale and light level, and says in the caption what differs, the largest first. A map can be held
the same way.

- **What it reads:** `detail`, the material's strength over the photograph's for marks of each width, in lightness, in colour and, in the fine sizes, in the
  plain places between the edges (1 is alike; under `byChance` times off is nothing); `colours`, the photograph's main colours with the share each covers in both,
  and `toPhoto`, what to multiply the material's own by, in linear light (null for a layer that is missing); `tones`; `grain`, which way it runs and how strongly, or none.
- **`difference.now`** is 0 for the same and 1 for nothing in common. Hold it against `photoHalves`, what the photograph's own two halves score against each other:
  well over it is another surface. At it or under is near, but halves are smaller than the whole and differ more, so stop only when `differs` has nothing left to say too.
- **It holds amounts, not shapes.** Round or angular marks, whole or broken lines, their spacing and layout aren't measured, and a wrong pattern with the right
  amounts scores well. Get the pattern right by eye first, then the amounts by the numbers; "nothing beyond chance" is said of the amounts alone.
- **Choosing the crop:** flat, seen straight on, evenly lit, of one material, wide enough to hold many of its largest marks. Hold a wide crop and a close one
  in turn, each with its own `across`: one has the layout, the other the fine detail.
- **What is left out:** `comparedSizes` says which sizes both pictures can show; nothing finer than about three pixels of the photograph is compared. A slow
  change of light over the photograph is divided out, and with it any change of the surface's own as wide as the crop. How light the photograph is as a whole
  isn't counted either (that is its exposure): `light` gives both. Between two layers it tells that one is too light against the other, not which of them is wrong. Shine isn't read at all.
- **Read `warnings`:** a crop too small, blurred, unevenly lit, burnt out, or with halves too unlike makes the numbers rough.
- **Drawn colour isn't the colour typed in:** the light, the reflection and the relief change it. Multiply by `toPhoto` rather than copying the photograph's values.
- **The square's middle is the origin of `p`,** so a mark placed at a point stands where you expect it.
- Correct in this order: the size of the pattern, the share each layer covers, the colours, the strength at each size, then the edges.

## Following the shape

- **What faces up:** `n.z` is 1 on top and 0 on a wall. Snow or dust is a threshold on `n.z` plus some noise, plus more in the corners.
- **Edges and corners:** `studio.map("geompropvalue", { params: { geomprop: "edge" } })` (0.5 flat, towards 1 on an outside edge) and `"occlusion"` (1 open, 0
  closed in), wired into `x` and `y`. They are measured at the vertices, so an edge needs a chamfer to have any to hold it, and a small chamfer reads low: 0.55
  on one of 6 mm. Look at the value and stretch it with `low` and `high`. They also cut the mesh finer to have vertices to hold them: one model went from
  30,000 to 53,000 triangles. Where a budget matters, work the edge out in the code from the part's own sizes, in `p`.
- **`n` is the world's normal:** a pattern that reads it changes when the object is turned. For a prop that will be placed at any angle, choose sides by `p`.
- **A mask by position needs a limit on every side.** One that says "left of here and below there" also covers the outside of the object; turn it all the way
  round and look.
- On a flat pattern without UVs, take the plane the surface most faces: `let a = abs(n); var q = p.xy; if (a.x > a.y && a.x > a.z) { q = p.yz; } else if
  (a.y > a.z) { q = p.xz; }`.

## Moving

- Make it loop: choose the seconds, then use only things that come back. `flow3` and `flowFbm3` take a turn in radians and are back at the start after a full
  one; `fract(time / LOOP + its own random start)` is an event that repeats; any other speed is a whole number of turns.
- `look { …, time: 1.5 }` shows a moment. Look at two, and check that time 0 and the loop's end give the same picture.

## Where it stops

- **It is a surface, not a shape.** A height shades and doesn't move the outline, so bricks seen along a wall are flat at its edge. Make large relief as
  geometry (a Noise modifier, modelled stones) and let the code do what is smaller.
- **Bump in the distance.** Colour fades cleanly with `px`; a glossy, bumpy surface far away still sparkles. Raise its roughness as `px` grows.
- **Cost.** A surface filling a 1920 × 1080 view took 2 to 11 ms a frame on a fast desktop card, where a plain material took 1; twelve on screen together
  took 6. The octaves of noise are the cost, and a height is worked out three times for its slope: keep octaves to what is seen, and share one masks map.
  For a phone or a scene full of them, bake the material (the [baking](baking.md) note).
- **As a tile for a game** (`bake_material` with `tile: { metres: 4 }`; [baking](baking.md)), the pattern has to come back at that size: whole periods in it for waves and rows, and
  for noise a lattice that wraps, its cell numbers taken modulo the cells across (`fract(cell / N) * N` before the hash). Keep the size in one constant, or in an input (`x`), and
  give the bake the same. `repeats: false` in the answer says it doesn't, `edges` by how much. The height goes out in metres as the bump slot reads it.
- **In a .glb it is images.** `export_glb` (and File > Export glTF) draws every slot's code into a page of the object's own, a height or a normal as a normal
  map, so nothing has to be baked first. Say `texelsPerMetre` by the finest thing the code draws: 1024 (the usual) is a millimetre a texel, right for wood grain on
  a desk; 1 mm letters on a radio's dial want 4096. `largestPage` caps a side. Give `images: "jpeg"` for a web page and a `folder` to have it on disk. Read
  `notCarried` in the answer: `time` is drawn as it stands, and what else the file can't show is named there. A map that reads `wp` gives each object a page
  of its own; one that reads `p` lets objects of one shape and size share.
- **No view direction**, so nothing that changes with the angle of looking beyond what the material does itself: no parallax, no inside seen through a pane.
- **`geometry_opacity` is a cut-out** in the views, all or nothing. For a veil of light, use a clear thin material (`transmission_weight: 1`,
  `geometry_thin_walled: true`) with the map in `emission_color`.
- **Things with a drawn shape** (letters, a printed label, a face, embroidery) are an image's work.
