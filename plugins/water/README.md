# Water

**Experimental.** Black, almost still water rung by footsteps: every step leaves a ring that sorts itself out as it spreads, fine
ripples running ahead, broad ones following, the middle falling calm. One of the studio's plugins
([plugins/README.md](../README.md)): a **Water Surface** object made in Create, set up in Modify, cooked on the page's GPU for the
frame shown, without an edge: every footstep in the scene rings it and no ring wraps. The views draw a light mesh made where it is
drawn; a render takes a fine mesh made when it starts. The steps are the core's **Footstep** objects, which Mist's
walker follows too. An agent does the same by page tools ([AGENTS.md](AGENTS.md)).

## Using it

1. **Turn it on**: Customize > Turn On Water (experimental). A scene with a Water Surface turns it on by itself.
2. **The demo**: Water > Open Demo Scene. A door standing in the water, opening over the first seconds, a
   camera keyed as it moves, three footsteps walking toward it (frames 168, 228 and 270), and a warm light behind the doorway whose
   light lies on the water as a streak the rings break up. Frames 0 to 300 at 30 a second. With Mist turned on first, the demo is
   Mist's Footsteps demo (its door, its footsteps, its steam round the door, frames 224 to 232) with the water, this demo's camera
   and the doorway's light merged in, its stand-in water and back light taken out, the draught following its door.
3. **Or make one**: Create > Geometry > Water > Water Surface, a click where its origin stands. Its space is its own: metres, Max's
   axes, the water at its Z 0. It has no edge: the icon is a metre's square about its origin.
4. **Footsteps**: Create > Helpers > Footsteps > Footstep, a click where a foot lands; in Modify its frame (**Lands At**), **Foot**
   and **Strength**; its turn about Z is where its toes point (its own +X). Or draw a Line where someone walks and run
   Animation > Footsteps Along Path…: steps left and right of it in turn, Step Length apart, a step every so many frames. Every
   footstep in the scene rings it at the frame it lands, wherever it lands.
5. **Modify**: the **Camera** the meshes are made for (empty: Render Setup's, and for a render the camera it renders through; else
   the active view's), **Render Spacing** and **View Spacing** (a multiple of the finest spacing: larger is lighter; the views' is 4),
   the steps' **Fine Grid Width** and **Length**, **Grid Cell**, **Edge Fade**, **Depth**; then **Steps**, **Idle Water**, **Breath**,
   **Draught** (an opening door's push: **Gain**, the **Door** picked in the views, where it starts, its pace and frames) and **Water
   Mesh** (each setting says what it does when hovered). The panel says the frame cooked, the
   footsteps pressing, and for the views' mesh and the last render's: the camera, the vertices and the time it took.
6. **See it**: the views draw the water at the frame shown, cooked again as the time slider, the camera, the steps or a setting
   change. boa-ray renders it in the tab (Render, ActiveShade) and from an exported scene, the tab's GPU tracers too; a render waits
   for the frame's cook and makes its own mesh first.

It needs no local server: the published studio cooks it in the tab too.

## How it works, and why

The water is a sum of plain waves, each at its own speed (ω² = (g k + σ/ρ k³) tanh(k h): gravity and surface tension in water of a
depth), friction taking the short ones first. A foot is two soft pads that press, the heel then the ball, and lift. Faint long waves
keep the water from being a mirror, and fine low waves show where a breath of air crosses it, in patches, curving round the door. Nothing
is stepped from frame to frame, so any frame is cooked alone and is exact.

- **On the processor** (`water/water.ts`, `fft.ts`, `mesh.ts`): the reference, in double precision, the random draws numpy's (`random.ts`),
  so a seed always gives the same water. A frame takes about 4 s, too long to work with.
- **On the GPU** (`water/gpu.ts`, WebGPU compute): the steps' spectrum on a fine grid (2048 × 3072 bins at 2 mm), the height and both slopes
  packed two to a complex transform, Stockham transforms in radix 4, 3 and 2; the idle water's and the breath's tiles, turned to the frame on
  the processor in double precision for a render (the finest breath swings through a thousand radians in ten seconds) and on the GPU for the
  views; then every vertex's height and slopes, averaged along its sight line. A render's mesh (399,283 vertices, 798,193 triangles) cooks
  in about 66 ms on an RTX 4070 Ti SUPER, with heights within 5e-7 m of the processor's.
- **The mesh** (`water/mesh.ts`): rings and spokes about the point under the lens, 2.5 mm apart near it and coarser far off, out to 60 m;
  past 2 to 3 m only the normals carry the waves. Made for one camera: from another view it shows its rings.
- **The draught** (`water.ts` `draughtAt`, and the same in the GPU's sampling): an opening door pushes air, a soft swell of the breath passing
  outward, driven by the turn of a door in the scene. Off while its gain is 0, the default.

**Without an edge** (`water/surfaceGpu.ts`): a transform's grid wraps, so a ring reaching its side would come back on the other. The surface
puts the steps on two grids that follow the camera: a fine one of the Fine Grid's size and Grid Cell lying ahead of the camera, holding waves
shorter than 10 to 18 cm; and a wide one, 30.7 m at 1.5 cm about it, holding the longer ones up to 3 m. Each wave of a step is kept in a grid
while its group's front (its group speed times the step's age) is short of the grid's nearest side, fading as it crosses the margin, so it
never reaches the side. Every step in the scene is cooked, wherever it lands: one far from the camera's fine grid keeps its long waves.

**In the studio** (`studio/`): the Water Surface is a helper object (a type the plugin registers). `cook.ts` cooks it on the page's own GPU
device, the views' renderer's, and hangs two meshes in the object's own space (sceneView `spaceOf`), so they are hidden with the object and
take the object's material (an OpenPBR water, made with the surface):
- **the views'**, made for the camera at View Spacing, its vertices written on the GPU straight into the vertex buffers the views draw from,
  nothing read back; marked for the views alone (`userData.viewsOnly`), so no render takes it;
- **a render's**, made when a render starts (the core's `beforeRender` hook, settled.ts, which every boa-ray render, export and GPU tracer
  calls before reading the scene) for the camera it renders through, at full density times Render Spacing, read back once (boa-ray and the
  tracers take their meshes from the processor), on the render-only layer so the views never draw it, and gone when the frame or anything it
  shows changes.

It reads the footsteps in its own space at the frame each lands (the core's `stepsIn`), the camera at the frame shown, and the draught's door
at every frame, and cooks again when any of them or the frame changes. A render or a picture waits for the frame's cook (settled.ts
`waitBeforeDrawing`). The views' cook takes 5 to 21 ms and their draw 4 to 5 ms (about 30,000 vertices).

**What it leaves out.** Waves don't bounce off the door. A step outside the fine grid ahead of the camera keeps only waves longer than
10 to 18 cm. The views' mesh has no vertices on the processor: picking it, or an exporter reading three's arrays, sees nothing (the
renders' mesh is whole).

## Files

| Folder | What |
| --- | --- |
| `plugin.json` | what the plugin is and adds |
| `film/` | the defaults (`params.json`), and the demo's steps and camera by frame: a shot of the short film the plugins were made for ([plugins/README.md](../README.md)) |
| `water/` | the water: settings, random draws, transforms, the surface, the mesh, the GPU's cook (`gpu.ts`), the grids that move (`field.ts`), the surface without an edge (`surfaceGpu.ts`) |
| `studio/` | the Water Surface, its cook in the studio, its panel, the page tools, the demo |
