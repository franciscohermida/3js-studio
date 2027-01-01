# @boxofapps/ray-wasm

boa-ray in the browser: a `.vrscene` rendered progressively, on the page's GPU (WebGPU) where it has one and the scene is one
the GPU kernel takes, else in Web Workers.

```ts
import { BoaRayRenderer } from "@boxofapps/ray-wasm";

const renderer = await BoaRayRenderer.create(vrscene, [{ name: "wood.png", bytes }]);
renderer.onFrame((frame) => draw(frame.width, frame.height, frame.color));
console.log(renderer.backend, renderer.gpuReason, renderer.scene.warnings);
```

- `create(vrscene, files, options)`: the scene's text, and the files it names (bitmaps, meshes, `.mtlx`, code maps), found by
  their file names whatever path the scene writes.
- `update({ plugins, removed, files })`: an edit. Plugins that changed, each in full; the names of those that are gone; files that
  are new or changed. What it leaves out stays, and isn't decoded or sent to the GPU again.
- `setCamera`, `setResolution`, `setPasses`, `setCoarse`, `stop`, `dispose`. With the last options set anew, one renderer serves a moving view
  and a final render in turn; only `maxDepth`, `workers`, `band` and `gpu` are fixed when it is made.
- `setDenoiser`, `setLook`, `read`: pictures denoised and drawn on the GPU (below). `./denoise` runs the same network, Open Image Denoise's, on
  a frame the page has: for the CPU renderer.

`pnpm --filter @boxofapps/ray-wasm build` writes the WebAssembly and its bindings to `src/wasm`, and has to run first.

## A view that moves

Call `setCamera` for every frame of the page, without waiting for the one before: on the GPU the newest camera is taken as soon as the
picture under way is done, together with a size set at the same time, and the promises of those it passed over resolve with it.

- **While the view moves, a frame can be smaller than the size asked for** (`frame.coarse`, `frame.width`): as large as can be made in about
  20 ms, up to the whole size. Draw it stretched over the same place. 150 ms after the last camera or size the whole size renders, and
  its first frame has as many samples as the small one it replaces.
- **`coarse: 1`** in the options, or the smallest size you allow as 1/`coarse` (4 when left out): with 1 every frame is the whole size, for a
  final render. A picture that would take over 150 ms goes smaller than 1/`coarse`.
- **A listener that denoises by itself (`./denoise`) returns a promise** of being done with its frame, or of having passed it over for a newer one:

  ```ts
  let newest;
  let work = Promise.resolve();
  renderer.onFrame((frame) => {
    newest = frame;
    return (work = work.then(async () => {
      if (frame === newest) draw(await denoise(frame));
    }));
  });
  ```

  With two frames in work, a moving view makes no more until one is done, so the denoiser has the GPU to itself. One that never settles
  stops a moving view's pictures.

## Denoised and drawn on the GPU

Read back, denoised on another GPU device and drawn by the page, a frame spends most of its time being carried. On the GPU
renderer it can stay where it is, and come as a picture ready for a canvas:

```ts
const weights = new Uint8Array(await (await fetch(tzaUrl)).arrayBuffer());
await renderer.setLook({ exposure: 0, tone: "neutral" });
await renderer.setDenoiser(weights);
const context = canvas.getContext("bitmaprenderer");
renderer.onFrame((frame) => {
  if (frame.bitmap) context.transferFromImageBitmap(frame.bitmap);
});
```

- **`setLook({ exposure, tone, raw })`**: `exposure` in stops, `tone` `"neutral"` (Khronos PBR Neutral) or `"none"`, then sRGB. Frames come with
  a `bitmap`, which is the page's to transfer or close, and their number arrays are empty. Another look draws the last frame again
  without rendering, after a `stop` too. `raw` shows it as traced though there is a denoiser. `null`: numbers again.
- **`setDenoiser(weights, moving)`**: a network of OIDN's as a `.tza` archive. Rendering goes on, not denoised, until it is loaded
  (`frame.denoised` says which). `moving` is another network for the small pictures of a moving view: the fast one, where `weights` is
  the large one. `guides` can stay off. Without a look, frames have the denoised colour in `frame.clean`, beside `color`.
- **`read()`**: the last frame with its numbers, traced and denoised, to save it or read a value.
- **On the CPU** `setLook` and `setDenoiser` give `false` and change nothing: the page draws `frame.color`.

## MaterialX

A material from a `.mtlx` document (`MtlVRmat`) renders on the GPU and on the CPU. Its graphs are handled as code maps are ("Speed"
below): interpreted at once, then compiled in beside the rendering. Documents alike but for their numbers share one function, so an
edited number or colour compiles nothing. The GPU can't draw a graph that reads an image.

## Code maps

A material's map written as one WGSL function. The plugin is boa-ray's own, an addition to the `.vrscene` format.

```
BoaCodeMap marble {
  file="marble.wgsl";
  a=AColor(0.0103, 0.0103, 0.0103, 1);  b=AColor(0.7454, 0.7454, 0.7454, 1);  x=4;  y=1;
  time=0;
  uvwgen=marble_uv;
}
BRDFVRayMtl stone { diffuse=marble; }
```

The function is a file beside the scene: `{ name: "marble.wgsl", bytes }` in `files`. A slot names the plugin as it would a bitmap's.

```wgsl
fn marble(p: vec3f, a: vec3f, b: vec3f, x: f32) -> vec3f {
  let t = 0.5 + 0.5 * sin(p.z * x * 6.2831853);
  return mix(a, b, t);
}
```

The first function in the text is the map. Helper functions, structs and `const`s may stand beside it. It takes any of these, by
name and in any order:

| Parameter | What it is |
| --- | --- |
| `uv: vec2f` | the UVs, through `uvwgen` (channel 1 without one); 0 on a mesh that has none |
| `p: vec3f` | the point in the object's own space, in the scene's unit and axes |
| `wp: vec3f` | the point in the world |
| `n: vec3f` | the smooth normal in the world, facing out, before any bump |
| `px: f32` | how wide a pixel is on the surface, in `p`'s unit, where the camera sees it; 0 on a bounce, so never divide by it |
| `time: f32` | the plugin's `time` |
| `a: vec3f`, `b: vec3f` | the plugin's `a` and `b`: each a colour or another texture, a code map too |
| `x: f32`, `y: f32` | the plugin's `x` and `y`: each a number or another texture |

It returns `vec3f`, linear, or `f32`, a grey.

- **Any slot takes one**: colour, reflection, roughness or glossiness, metalness, anisotropy, bump, opacity, emission, refraction, the coat's amount and colour,
  the sheen's colour, a thin film's thickness (0 to 1, between its two thicknesses).
- **A slot that takes a number** (roughness, glossiness, metalness, opacity, the coat's amount, the film) reads a colour's luminance (Rec. 709).
- **In a bump slot** the number is a height in the scene's unit, times the slot's amount. The slope is worked out on the surface, so it
  needs no UVs, and a function of `uv` gives the same height however the UVs are scaled.
- **It stands by itself**: no textures, no bindings, no derivatives, no `var` outside a function. An array inside a function can be
  read at an index worked out as it runs, not written at one, and holds 64 numbers or vectors at most.
- **Lookup tables** are constant arrays outside the functions (`const GLYPHS = array<vec4u, 794>(…);`): 4,096 numbers and vectors in
  all of a map's tables together. Picking from one counts as one step however long it is; past its ends it gives the last entry.
- **What it may do at one point is limited**, in all its loops together, by the code in them. Past the limit it is magenta there (1 where the
  function returns `f32`), and on the GPU from there along that light path. On the GPU
  all the maps along one light path have a limit too, 32 times that: past it they are black from there on.
- **Eight noises and hashes run as one step each** where a map holds them word for word: `noise3`, `noise2`, `hash12`, `hash13`, `hash32`, `hash33`,
  `hashU` and `hashV`, as they are in `crates/boa-ray-code/src/known.wgsl`. Copy them from there with what they call: a map made of noise is several
  times faster than with a noise of its own.
- **`pow(x, y)` is of `abs(x)`**, on both backends: WGSL leaves it open below 0.
- **Hash with integers** (`bitcast<u32>`, multiplications, shifts), which give the same everywhere, bit for bit. Noise built on
  `fract(sin(x) * 43758.5)` hangs on a float's last bits, so another machine, or the CPU, draws another pattern.

### When one is wrong

`create` and `update` don't fail for it: the scene renders, and `renderer.scene.problems` says what is wrong after each.

```ts
type BoaRayProblem = { map: string; line: number; column: number; message: string };
```

`map` is the plugin's name; line and column are in the function's own text, from 1 (0 where the whole text or its file is meant). A map
that can't be read stays as it last was, or is magenta if it never could. A missing file is a problem too, and so is a map that
runs past the limit, with the loop it does it in (found by trying points over the scene's objects: one stopped only in a small spot
may not be listed).

With `gpu: true`, a material whose MaterialX graph the GPU can't draw is there too, `map` its name and `message` the reason; it is
magenta. With `gpu: "auto"` such a scene goes to the CPU, and `gpuReason` says why.

### Speed

- **An edit shows at once.** The kernel interprets the functions, so a changed line, an input or the time compiles nothing: a few tenths of a
  second to the first new frame.
- **Then it gets faster by itself.** Once edits have paused, the functions are compiled into a kernel of their own beside the
  rendering, which takes a browser some seconds, up to half a minute in a scene with many kinds of material or on a busy machine. The image goes on in it, not
  started again. An edit meanwhile drops that compile.
- **The first code map in a scene** needs the interpreting kernel, as long a compile. The scene before it goes on refining, and the `update`
  resolves once the map shows. `await renderer.prepareCodeMaps()` compiles it ahead: call it when an editor for them opens. That kernel
  has colour, roughness, metalness and bump: the first map in a scene's opacity, emission, or another part its materials didn't
  have (a coat, a sheen) waits for one more compile, the same way.
- **A heavy map** is slow until it is compiled in, a few seconds a pass at 720p for the heaviest: a small picture comes first (`frame.coarse`).
- A scene without code maps loads and renders as if there were no such thing.
- **Only what the scene uses is compiled**, so a page opens sooner on a simple scene. The first glass, coat, bump or kind of texture an
  edit brings into a scene waits for a compile, the picture before it going on meanwhile; from then on it is there.
- On the CPU the functions are always interpreted.
