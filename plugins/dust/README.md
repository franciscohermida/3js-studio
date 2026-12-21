# Dust

Dust in the air as real geometry. A Dust object fills its box, or a camera's view, with motes made from its settings and seed. They
drift, settle and turn, and are exact at any frame. A renderer traces them as it traces any mesh: lit by the
scene's lamps, shadowed by the scene, blurred by the camera's own lens. Nothing is painted afterwards. Experimental.

## What it is

- **The object** (Create > Geometry > Dust; the `dust` page tool): its settings (below) are in millimetres in the object's own space (Max's axes):
  - **Fill**: what it fills. Box is its own box round its pivot. View is the camera's view from View From to View To along the aim,
    widened by Margin, so motes drift in from outside the frame.
  - **Camera**: the camera whose view it fills. The few large motes close before the lens hang in front of this camera too.
- **The motes** (`dust/motes.ts`): made with numpy's random numbers, draw for draw (`packages/scene` numpyRandom.ts), so the same
  settings always give the same motes: a Poisson count over the volume, thinned into drifts by fourteen waves,
  lognormal sizes, and each mote's kind, turn, wandering and settling. `Walk` moves them to any step. It integrates the room's drift, seven
  slow eddies, the settling and each mote's own wandering from the start, so a frame is exact however it is reached.
- **The mesh** (`dust/mesh.ts`, `studio/cook.ts`): each frame's motes as one mesh hung in the object's space:
  - plain motes are spheres as wide as the mote (20 triangles under 0.1 mm, 80 above);
  - flakes are flat discs facing their turned normal, glossy so they glint where a lamp and the lens meet across their face;
  - lint is a thin bent tube along nine points;
  - every material is opaque.

  The views draw it, and every render takes it: the tab's boa-ray, an exported `.vrscene`.
- **Real time** (`packages/realtime` dust.ts): `DustMotes` draws the same motes for a shot, in 0.27 ms a frame.

## Why it is made so

- **One method for both outputs.** boa-ray traces the motes, and real time draws the same ones. What still differs: real time draws each
  mote as a disc of its circle of confusion (exact for a point, and it costs nothing) where a path tracer samples the lens, and it averages
  three steps over the half frame the shutter is open where the mesh is the middle step.
- **Physical, so dim.** A traced mote has the light it really gets, with no help for the soft ones and no haze painted in: light it
  strongly, against a dark background.
- **A mesh, not instances or a particle primitive.** boa-ray traverses one mesh of this size faster than instances. Below a pixel the
  tessellation can't be seen. The studio's exporters write a mesh as it is, whereas they drop instances.
- **Join To Lens** (on by default): the motes' mesh carries `boa_lens_connect=0.25` in its Node's user attributes (the mesh's
  `userData.userAttributes`, which the exporter writes on that Node alone). boa-ray's GPU then also joins points on the motes straight
  to points on the lens each pass, a quarter as many as the frame has pixels, put where the camera alone finds the motes least (those
  far out of focus), so a defocused mote lights its whole circle of confusion instead of a rare pixel. On the CPU it renders without,
  unbiased and noisier. The quarter is the exporter's, not a setting: it paid on both scenes measured. At equal time on the motes' own
  layer:
  - a close-up at f/5.6, mostly in focus: 17% less error (1.44 times as efficient);
  - boa-ray measured the f/2.8 demo at 35 times as efficient.
- **Motes stay Dust's, not a core particle type.** Only Dust hands particles to a renderer today. Mist's droplets are particles, but they
  are spread into a volume before anything draws them. The mesh in the object's space is already the core's shared form. A core Particles
  type becomes worth making once a second technique gives a renderer particles of its own.

## Settings

| Settings | What they change |
| --- | --- |
| Per Litre, Clumps, Clump Size | how many; how uneven; the size of the drifts, in mm |
| Size, Size Spread, Size Most | the middle size in mm (most are far under a pixel), how unlike each other, the largest |
| Flakes, Turn | the share that are flat flakes, and how fast they turn: a flake flashes as its face passes between a lamp and the lens |
| Fibres | the share that are bent threads of lint |
| Drift, Eddies, Eddy Size, Wander, Settle | the room's drift in mm/s; the slow eddies motes near each other share; each mote's own wandering; how fast it sinks |
| By The Lens | the few large faint ones close before the lens |
| Seed | another handful of dust |

## The demo

Dust > Open Demo Scene. A dark room, and a lamp behind two black boards that leave a hard-edged beam falling across it. The camera,
at f/2.8, looks across the beam toward the dark and is focused where it crosses. A box of dust
fills the air round it.

## Files

| Where | What |
| --- | --- |
| `dust/settings.ts` | the settings and their defaults |
| `dust/motes.ts` | the motes from the settings, their walk, their turn |
| `dust/mesh.ts` | a frame's motes as one mesh: spheres, flakes, lint, in albedo bins |
| `studio/` | the object (`object.ts`), its panel, its cook, page tools and the demo (`demo.ts`) |
