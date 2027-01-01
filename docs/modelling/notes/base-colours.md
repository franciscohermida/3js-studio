# Base colours: how dark, how bright

Status: measured (2026-12-29) in the studio's view and with three.js r188's tone mappings. The colours of real materials are from physicallybased.info (CC0).

A base colour is how much light a surface sends back, not how bright it looks in a picture. Kept to real values, a model holds up under any light and in any
engine that reads glTF's materials. Numbers here are `#rrggbb` values, 0 to 255, and mean the colour's overall brightness: one channel of a strong
colour may well be 0.

| | Keep it within | Real materials |
| --- | --- | --- |
| Not metal, dark end | 30 or more | charcoal 39, tyre rubber 42, fresh asphalt 58 |
| Not metal, middle | | photographer's grey card 118, concrete 189 |
| Not metal, bright end | 240 or less | porcelain 224, office paper 235, snow 237 |
| Bare metal (`base_metalness` 1) | 170 or more | titanium 171, iron 190, stainless steel 210, brass 229, aluminium 246, silver 253 |

- **It is a default, not a law.** Leave it on purpose, and say so: a velvet-black lining, cast iron (46), anodised aluminium (black 63).
- **Clear glass and plastic are outside the table:** their colour is what passes through, up to 255.
- **Rust, paint and dirt on metal aren't metal:** `base_metalness` 0 there, and the table's first rows.

**Traps in the studio:**
- **The view can't judge a white or a black.** Under the views' own light a ball of 230 is burnt out over half its face, and one of 190 not at all; balls of 0 to 42
  look nearly alike, since what shows is the reflection. Don't darken a white because the view burns it out: read the value, or lower the light.
- **`look { material: "<name>" }` is the better judge:** its light never changes, and 230 is burnt out over only 3 % there (240: 17 %).
- **`"#808080"` is an sRGB value; numbers are linear.** `"0.5, 0.5, 0.5"` for a colour, or a colour a Code Map or MaterialX node returns, is `#bcbcbc`. In those
  numbers the table's limits are 0.013 (30), 0.40 (170) and 0.87 (240).
- **A colour picked from a photograph has the photograph's light in it** ([materials](materials.md)).

**The app's look comes after.** Tone mapping, grading and post change what a colour shows as, each app in its own way, so set the colour by its value and leave
the look to the app. The same flat colours through three.js:

| Base colour | 30 | 118 | 190 | 240 | 255 |
| --- | --- | --- | --- | --- | --- |
| No tone mapping | 30 | 118 | 190 | 240 | 255 |
| Neutral (the studio's views) | 3 | 105 | 183 | 233 | 240 |
| ACES Filmic | 12 | 128 | 198 | 222 | 226 |
| AgX | 24 | 128 | 176 | 197 | 202 |

These are flat colours that nothing lights. On a lit surface its reflection adds to the dark ones.

**To check a model:** `studio.materials()` lists every material's `base_color` and `base_metalness`. A colour that comes from a map needs its picture read.

**Open:** a check that lists the colours outside the table, maps included.
