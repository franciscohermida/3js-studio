# Water, for an agent

Water is the studio's water rung by footsteps, a plugin ([README.md](README.md) says what it is and how it works). Everything a
person does with it, an agent does through the studio's page tools in the person's tab. It is experimental: say what you made and show
the result. It runs in the tab (WebGPU): no project or local server is needed.

## Before anything

- `plugins` with `{ "on": "water" }` turns it on; a scene with a Water Surface turns it on by itself. `{ "demo": "water" }` opens its
  demo scene in place of the scene (save first); with Mist turned on first, the demo is Mist's Footsteps demo with the water merged
  in, the steam over it.

## The tools

| Tool | What it does |
| --- | --- |
| `water_surface` | Makes a Water Surface (`create: true`, `name`, `position` in Max's axes and scene units, `rotation` about Z) with the default water and its material, or changes one's `settings` by name; `camera` picks the camera its meshes are made for, `door` the door the draught follows. Answers its settings, its fine grid, its last cooks. One undo step. |
| `water_cook` | Goes to `frame` (or stays), waits for the cook, and answers each surface's: the footsteps pressing it, the views' mesh and the last render's (camera, vertices, triangles, milliseconds). |
| `footsteps` | The core's: the scene's footsteps (where, which way, the frame each lands, which foot, how hard); `add` a row of them, `along` a shape (a Line where someone walks), `remove` some or `"all"`. |

Then the studio's own tools: `go_to_frame`, and `frame_window` with `renderer: "boa-ray"` to render it.

## A walk, start to end

```text
plugins           { "demo": "water" }
footsteps         { "add": [ { "position": [-0.9, -1.4, 0], "frame": 180, "foot": "left", "strength": 2, "heading": -95 },
                             { "position": [-0.7, -2.2, 0], "frame": 200, "foot": "right", "strength": 2, "heading": -95 } ] }
water_cook        { "frame": 230 }
frame_window      { "renderer": "boa-ray", "render": true, "image": true, "waitSeconds": 600 }
```

## The surface's space and settings

- **Its space**: metres, Max's axes, the water at its Z 0, without an edge: every footstep in the scene rings it. The steps' short
  waves are worked out on a fine grid `grid_width` × `grid_length` at `cell` (4.096 × 6.144 m at 2 mm by default, its sides rounded
  to lengths made of 2s and 3s) lying ahead of the camera; the long ones on a wide grid 30.7 m across. A step far from the camera's
  fine grid shows only its long waves.
- **A footstep**: its place is where the foot lands, its turn about Z is the walk's way (degrees from +X; the water turns each foot out
  by `toe_out`), `frame` when, `foot`, `strength` (1 an ordinary step, the demo's 1.2 to 3.3; times the surface's `strength`).
- **Which camera**: the one picked, else Render Setup's, else the active view; a render makes its own mesh for the camera it renders
  through unless one is picked. The mesh is fine near that camera's lens and coarse far off. The views draw a lighter one
  (`view_spacing`, 4) made on the GPU where it is drawn; a render's is four times as fine, times `spacing`.
- **The draught**: `draught_gain` above 0 (0 by default) and a `door` picked: as the door turns between `draught_from` and
  `draught_calm` the breath near `draught_x`, `draught_y` swells outward.
- **Settings**: by name (each says what it does in Modify): the steps' (`strength`, `foot_size`, `soft`, `press`,
  `damping`, `fade`, …), the idle water's (`ambient_*`), the breath's (`breath_*`; `breath_slope` 0 turns it off), the draught's
  (`draught_*`), the mesh's (`mesh_*`, and `spacing` and `view_spacing`, multiples of the finest spacing). Rows settings take JSON
  arrays, `""` for the default.

## Judging the result

Pictures are the person's to judge. Render the frame, put it beside what it should look like (a
reference, or an earlier render), and say what you see as your reading. The rings
show in light lying on the water: a light low behind something, its reflection on the water toward the camera. Lit from above, still
water shows almost nothing.
