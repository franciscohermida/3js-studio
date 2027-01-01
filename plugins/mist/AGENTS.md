# Mist, for an agent

Mist is the studio's steam and smoke simulator, a plugin ([README.md](README.md) says what it is and how it works). Everything a
person does with it, an agent does through the studio's page tools in the person's tab. It is experimental: say what you ran and show
the result.

## Before anything

- The tab needs a **project**: the frames are written into it (`project` says which; `project_new` or `project_open` by path).
- It simulates in the tab, on the page's GPU (WebGPU): no local server, nothing to build. It works in the published studio too.
- `plugins` with `{ "on": "mist" }` turns it on; a scene with a Mist object turns it on by itself. `run_action` with `mist.demo`
  (steam round a door) or `mist.demoChimney` (smoke off a chimney past a flying crate) opens a demo in place of the scene (save first).

## The tools

| Tool | What it does |
| --- | --- |
| `mist_simulator` | Makes a simulator (`create: true`, `name`, `position` in Max's axes and scene units, `rotation` about Z) or changes one's settings (`object`, `settings` by name); `solids` and `emitters` replace its lists by the objects' names. Answers its settings, its grid (cells, box), what it takes from the scene, the walker, the run it would make and where its frames go. One undo step. |
| `mist_emitter` | Makes a Mist Emitter or changes one: `length`, `width` (its core, metres), `steam`, `warmth`, `variation`, `emissionMap` (a map's id). |
| `mist_run` | Runs it in the tab: goes on from the last run's checkpoint while the scene that made it holds (`over: true` begins again, and clears every frame the simulator made before, whatever their range); `waitSeconds` answers when it ends (or then: it goes on). |
| `mist_progress` | The run's stage, message, frames of air and droplets stepped, frames written, seconds, GPU memory; the checkpoint; the frames made. |
| `mist_frames` | The frames made, as ranges with sizes, and the path the simulator renders. |
| `mist_stop` | Stops a run at its next frame; it keeps a checkpoint to go on from. |

Then the studio's own tools: `go_to_frame` to a frame made, `frame_window` with `renderer: "boa-ray"` to render it, `export_vrscene`
for boa-ray's command line, `transform_object` and `set_key` to place and animate solids and emitters.

## A short run, start to end

```text
project_new        { "path": "<a folder's full path>/steam-shot", "name": "Steam shot" }
plugins            { "on": "mist" }
run_action         { "action": "mist.demo" }
mist_simulator     { "object": "Footsteps Steam", "settings": { "endFrame": 226 } }
mist_run           { "object": "Footsteps Steam", "waitSeconds": 600 }
mist_frames        { "object": "Footsteps Steam" }
go_to_frame        { "frame": 226 }
frame_window       { "renderer": "boa-ray", "render": true, "image": true, "waitSeconds": 600 }
```

The Footsteps demo's frames 224 to 232 take about a minute on an RTX 4070 Ti SUPER (25 s for the air's warm-up and the droplets'
lead, then about 2 s a frame written, 105 MB each), and about 3 GB of the GPU. Check with a few frames before a long range.

## Making a setup

- **The box**: `length`, `width` (metres along its X and Y, its base centre at its pivot), `height` (the steam's top; the air goes
  0.4 m higher), `cell` (the air's, 0.02), `voxel` (the frames', 0.004). Cells round up to sizes the transform takes (products of
  2, 3 and 5); `mist_simulator` answers the grid. GPU memory goes with the cells and the droplets: about 3 GB for 256 × 256 × 64 cells
  and 40 million droplets.
- **Solids**: any objects, still or animated, by name in `solids`. A Box primitive is the box it is; anything else is taken by its
  mesh (rigid: it may move and turn, not bend). An animated solid pushes the air with its motion (a door on a hinge sweeps it).
- **Emitters**: Mist Emitters (`mist_emitter`), each a soft patch on its own level, steam upward from it; `steam` goes about with the
  square of steam born per m², `warmth` makes the wisps stand. With `emitters` empty, every Mist Emitter in the scene.
- **Wind**: `windDirection` (degrees from the world's +X about Z), `windSpeed` (m/s), `gust`.
- **Open sides**: `dampXlo` … `dampYhi` (how far in the air is stilled), `fadeXlo` … `fadeYhi` (how far in the steam fades).
- **Smoke**: `dry` 0 (droplets don't go sooner in cool air), a longer `life`, more `warmth` on the emitter and more `buoyancy`; the
  chimney demo is one.
- **The one who walks**: follows the scene's footsteps (the core's `footsteps` tool places them), from `walkerStart` ([[seconds, x, y],
  …] in the world; "" for a second before the first step); `walker` how solid (0.8; 0 nobody), `walker_radius`.
- **What needs a run again**: everything but the rendering's (`density`, `color`, `anisotropy`, `scatterGI`), which need only a render.
  A run goes on from its checkpoint only while everything up to that frame is as it was.

## Judging the result

Pictures are the person's to judge. Render the frame, put it beside what it should look like (a reference, or an
earlier render), and say what you see as your reading. Steam is thin by design: lit from behind it
glows; lit from the front it nearly vanishes.
