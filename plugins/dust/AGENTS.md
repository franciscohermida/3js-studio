# Dust, for an agent

Dust is the studio's motes in the air: real geometry that boa-ray traces. It is a plugin ([README.md](README.md) says what it is and
how it works), and it is experimental: say what you ran and show the result.

## Before anything

- `plugins` with `{ "on": "dust" }` turns it on; a scene with a Dust object turns it on by itself. `run_action` with `dust.demo` opens
  the demo (a beam through dusty air) in place of the scene (save first).
- It runs in the tab and needs nothing else: the motes are made on the processor, a few milliseconds a frame.

## The tools

| Tool | What it does |
| --- | --- |
| `dust` | Makes a Dust object (`create: true`, `name`, `position` in Max's axes and scene units, `rotation` about Z) or changes one's settings (`object`, `settings` by name). `fill` is `"box"` (`box_width`, `box_length` and `box_height`, mm, round its pivot) or `"view"` (the camera's view, `view_from` to `view_to` mm). `camera` takes a camera by name. One undo step. Answers its settings and what its motes came to. |
| `dust_motes` | Builds the motes for a `frame` and answers how many there are of each kind, the mesh's triangles and the milliseconds. `list: n` gives the first n motes' places (mm, in its space), widths and kinds. |

Then the studio's own tools:
- `go_to_frame` to the frame;
- `frame_window` with `renderer: "boa-ray"`, `denoise: "off"` to render it in the tab;
- `export_vrscene` with a `folder`, for boa-ray's command line (`boa-ray render --gpu --spp N`).

## Rendering motes

- **Denoiser off.** The denoiser takes a defocused mote's rare hits for noise and erases them.
- **Join To Lens** (`lens_connect`, on by default) lets boa-ray's GPU join motes straight to the lens, a quarter of a connection a
  pixel each pass, where the camera finds them least: the dust converges sooner for the time, in focus or not. Turn it off only to
  compare.
- **Time**: a heavy scene (65 MB with its maps) takes about 35 ms a pass at 1080 × 1350 on an RTX 4070 Ti SUPER, 50 ms with Join To Lens
  on. `frame_window` with `stop: true` stops a render (its workers end at once); File > New or Open
  ends one too.
- **To see the dust alone,** render the frame with the Dust object and again with it hidden (`write_path` `node:<id>/hidden`), using the
  same seed, and take the difference.

## A short run

```text
plugins          { "on": "dust" }
run_action       { "action": "dust.demo" }
dust_motes       { "frame": 30 }
frame_window     { "renderer": "boa-ray", "denoise": "off", "render": true, "image": true, "waitSeconds": 600 }
dust             { "object": "Dust", "settings": { "per_litre": 30, "seed": 7 } }
```
