# Mist

**Experimental.** Steam and smoke from the scene's objects, simulated on the GPU in the tab: thin steam that rises, curls, tears
and dissolves, or smoke blown off a chimney. A **Mist Simulator** is a box of air; **Mist Emitters** give off steam and warmth in it;
any scene objects picked as **solids** stand in its way, still or animated; a wind blows through it; the one who walks the scene's
footsteps parts it. Millions of droplets ride the air, and every frame is written into the tab's project as OpenVDB (the steam's
density and the air's speed), which the simulator renders itself. The
reference for this kind of simulator is tyFlow's Zenith: emitters, colliders and forces as scene objects, the
simulation on the GPU. An agent does all of it by page tools ([AGENTS.md](AGENTS.md)).

## Using it

1. **Turn it on**: Customize > Turn On Mist (experimental). A scene with a Mist object turns it on by itself.
2. **The demos**: Mist > Open Demo Scene: **Footsteps** (steam round a door on dark water, someone unseen walking through it, frames 224 to 232, lit from behind) or
   **Chimney Smoke** (smoke off a chimney blown past a crate that flies through it, frames 0 to 60).
3. **Or make one**: Create > Geometry > Mist > Mist Simulator, a click where its base centre stands; Mist Emitter, a click where a
   patch of steam sits (it gives off steam upward from where it stands, turned any way about Z).
4. **Modify the simulator**: its box (**Length**, **Width**, **Height**: the steam rises to it, the air goes on 0.4 m above),
   **Cell Size** (the air's, 2 cm) and **Output Voxel** (the frames', 4 mm). The panel says the grid and the GPU memory it
   takes. Then the **Scene**: **Solids** (Add, then click objects: a Box primitive is taken as the box it is, any other object by its
   mesh; an animated one pushes the air), **Emitters** (none picked: every Mist Emitter in the scene), the frames (**Start Frame**,
   **End Frame**, **Warm-Up** seconds of air before, **Droplet Lead** frames of droplets before). The rollouts: **Air** (its pace,
   lift, stir, swirl, **Wind Direction** and **Wind Speed**, gust), **Open Sides** (how far in from each side the air is stilled and
   the steam fades), **Droplets** (how many, their life; **Dry** 0 for smoke), **Walker**, **Rendering**.
5. **Modify an emitter**: **Length** and **Width** of its core (it reaches about 2.4 times as far, fading), **Steam**, **Warmth**,
   **Variation** (emitters with one variation breathe alike), **Emission Map**: a 3D map its steam is multiplied by at each place of
   the patch, through the same kind of slot as a Fog Volume's Density Map.
6. **Run**: Mist > Mist Window. **Start** runs from the air's first frame; after a run stopped or ended, **Go On** continues from the
   last frame written while the scene it was made from still holds; **Start Over** clears every frame made before and begins again; **Stop**. It
   shows the stage (the air's warm-up, the droplets' lead, the frames), the frames written and the GPU memory, then the frames made
   with their size, and **Show** moves the time slider to a range made.
7. **See it**: the views draw the box; boa-ray renders the steam in the tab (Render, ActiveShade) and from an exported scene.

A tab needs a project (File > New Project or Open Project): the frames go into it. It runs wherever the studio runs, the published
studio included, on WebGPU: no local server and nothing to build.

## What it writes

Into `assets/mist/<the simulator's name>/` in the project:

| | |
| --- | --- |
| `steam.####.vdb` | the frames: OpenVDB with a `density` fog volume (extinction in m⁻¹, in leaves of 8³ voxels) and `vel`, the air's speed where the steam is (metres a second of film, the box's own axes), for retiming and motion blur; half floats; in the simulator's own space, metres. A frame of the Footsteps demo is about 105 MB (95 of it density) |
| `resume/` | where the last run stopped or ended: the air, the two frames of it the droplets read, the droplets (about 1.2 GB for the Footsteps demo's box and 40 million droplets), and what it was made from |

A run clears its range's frames as it starts and writes them again one by one, unless it goes on from `resume/`. Frames outside its
range stay, unless it was started with Start Over, which clears them all. When they can't be cleared, nothing is run and the window says why.

## How it works, and why

**The problem.** Steam that slides and folds looks right in a still and wrong in motion: real steam is carried by air that swirls
and tears it, and a grid that holds the steam blurs every thread finer than a cell. So the air and the steam are kept apart: a modest
grid for the air, and many separate droplets for the steam.

All of it runs on the page's GPU, through WebGPU (`solver/`):

1. **The air** (`air.wgsl.ts`): the box in cells, Stam's stable fluids: carried along itself (back along its speed from a midpoint,
   Catmull-Rom held between neighbours), warmth lifting it, a breeze leaning it, small random pushes tearing it, swirl feeding back
   what the grid would smooth away; the solids and the walker holding it to their own speed; the pressure taken out exactly by a
   Fourier transform over the box and its mirror under the lid, the finest smoothed. Its sides wrap, stilled over ramps so air leaves
   them as open sides; the floor and the lid are mirrors. The transform runs a line at a time in the workgroup's memory, Stockham's
   form in radix 4, 2, 3 and 5, so any box whose cells are products of 2, 3 and 5 works (the panel's grid says how the box rounds).
2. **The droplets** (`droplets.wgsl.ts`): 40 million by default, in four batches, born at the emitters where their noise says, riding
   the air between every second frame of it (two frames of air are kept on the GPU: no air goes to disk), wandering a little,
   curling finely, living a few seconds, dying inside solids and past the box.
3. **The frames** (`MARK`, `SPLAT`, `frameFile.ts`): each frame's droplets spread over their eight nearest voxels on the GPU, into the
   leaves they reach only, read back and written as OpenVDB by `@open-formats/vdb` in a worker (`studio/frameWorker.ts`), then into the
   project through the resolver, whichever backend holds it.
4. **In the studio**: the simulator renders its sequence as a volume from a file, the core's piece a Volume Grid also uses
   (apps/studio/src/lib/volumes/fileVolume.ts).

The air and the droplets step together, two frames apart. Times on an RTX 4070 Ti SUPER in Chrome, the Footsteps demo's box
(256 × 256 × 64 cells, 40 million droplets, about 2.9 GB of the GPU at most):

| | In the tab |
| --- | --- |
| Frames 0 to 30, 12 s of warm-up | 84 s, the checkpoint included |
| Frames 224 to 232 (the air from −360) | 58 s |
| Going on from frame 227 to 232 | 18 s |

Firefox runs it too (the chimney's 21 frames in 26 s, against Chrome's 12 s).

**From the scene** (`studio/simulator.ts` `setupOf`, `solids.ts`). Plugins talk through the scene, never to each other; every input
is a scene object. A solid's pose at every frame of the run is read from its keys (and its parents'), with its motion to the next
frame as a turn about an axis through a point and a slide, so a door on a hinge sweeps the air as a real one does. A Box primitive is
the box it is; any other object a field of how deep each place is inside its mesh, made once in its own space (half the air's cell,
three cells either side of its surface), so it can move rigidly; a mesh that bends isn't followed yet. Emitters are read where they
stand at the run's first frame; their maps (`studio/maps.ts`) drawn over their patch with the map's own TSL node, once. The one who
walks follows the core's Footstep objects (`walkRows`): an upright body the air goes round, never
seen. The wind is a direction and a speed in the world.

**The grid behind one interface.** Every kernel reads and writes the fields through the cell index, and the solver asks its `Grid`
for its buffers; emitters, solids and the output know places, never the box's storage. A sparse domain of bricks can replace the dense
box behind that interface; the part that would change is the pressure, which the Fourier transform solves only for a whole periodic
box (a sparse domain would solve it over its bricks, by multigrid).

## Files

| Folder | What |
| --- | --- |
| `plugin.json` | what the plugin is and adds |
| `settings.ts` | the defaults, the walker's way, the frames' folder |
| `solver/` | the solver on WebGPU: the setup it takes, the air and the droplets' kernels, a run, the frames' files |
| `studio/` | the simulator and the emitter, solids and maps from the scene, the runs in the tab, the panel, the window, the page tools, the demos |
| `film/` | the Footsteps demo's camera (with its door's opening) and steps, by frame |

## Where it came from

The solver was a pair of Rust programs first, written for the short film the plugins were made for ([plugins/README.md](../README.md)): the
air on the processor, the droplets on the GPU. Ported to WebGPU and made general, it matches them: the air's first 30 frames are the same to
the 16 bits those programs stored, and the finished frames hold the same steam within 1 %.
