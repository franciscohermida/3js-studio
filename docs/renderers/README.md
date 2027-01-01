# Renderers

The one place to find out which path tracer to use in a three.js app, and how. Three are behind one small
interface in `packages/renderers`: an app picks one, or lets people choose, as 3js Studio does. Each has
its own notes: [three-gpu-pathtracer](three-gpu-pathtracer.md). What each supports, record by record: [support.md](support.md).

To see them yourself, open **Rendering > Compare Renderers** in the studio (`/compare.html`): the same
scenes through each, a wipe between any two, and the numbers.

## What each one is

| | boa-ray | MuTracer | three-gpu-pathtracer |
| --- | --- | --- | --- |
| **What it's for** | Production stills from a `.vrscene`, the scene file the studio exports | Interactive path tracing in the browser, heavy scenes included | Path tracing as part of three's own WebGPU renderer |
| **Runs on** | WebGPU when the scene is within its GPU kernel (about 35× its workers, the same image within 0.2%), else the CPU in workers, said in `gpuReason` | The GPU: WebGPU only (its WebGL 2 fallback is refused: it gave no image here) | The GPU: WebGPU only |
| **Who makes it** | Us (a sibling project) | One active author, 0.x, moving fast | The author of `three-mesh-bvh`; long-standing, 0.0.x |
| **Reads** | `.vrscene`: its materials and lights as the format defines them | A three.js scene; OpenPBR underneath | A three.js scene |
| **Materials today** | The format's own: diffuse, reflection with metalness, glass (refraction with fog, dispersion), coat, sheen, thin film, anisotropy, glow, bitmaps and bump; @boxofapps/ray-three writes three's physical material whole, glass included | Physical materials, glass, glow, plus OpenPBR's coat, fuzz, thin film, subsurface | Physical materials, glass, glow, subsurface, bump; node materials' graphs, MaterialX included (0.0.29) |
| **Follows edits** | Sends the scene again as text; a camera move is cheap | Incrementally, per object; moving something only refits | Builds its BVH again only when geometry changed; places, materials, lights and the environment update in place (the adapter) |
| **Needs from your page** | Nothing but workers and memory | Its own canvas; any recent three | Its own canvas here; three r188 or later |
| **Lens shift** (`setViewOffset`) | Yes | Through the adapter: its camera has no shift, so the adapter patches its projection (run on a fast GPU; check it on each new version) | Yes (run) |
| **Tone mapping** | Linear here; the Frame Window has its own corrections | AgX, ACES, Cineon, Reinhard, linear | Whatever three's renderer has, Neutral included (run) |
| **Shadow catcher** | Yes | Listed in its docs, not run | No: `matte` makes a surface fully transparent, with no shadow on it (run) |
| **Max Depth** (Render Setup's bounces; 1 is direct light only) | Not checked against the other two | Its count starts after the direct light, and its least is 1, so Max Depth 1 renders direct light and one bounce; the adapter passes one less | Since 0.0.29 it samples glowing surfaces as lights, and Max Depth goes in as it stands: at 1 a wall lit only by bounced light is black, as in boa-ray, and at 2 both light it |
| **Denoiser** | OIDN on the latest pass, the last clean image held until the next. Raw only until its network has loaded | OIDN on every preview sample and as it refines. Raw only until its network has loaded | OIDN only once the render stops: in a view being edited it stops at 64 samples to denoise (about a second on a small scene); a render takes all its passes and is denoised once at the end |
| **Extras** | A light cache, frame-buffer presets, a tested denoiser | OIDN, caustics, shadow catcher, transparent background, deterministic `converge()` | OIDN, FSR upscaling, glowing surfaces sampled as lights (a light tree), fog volumes (not wired yet) |

Use a **GPU tracer** when someone is looking at it live, and for heavy scenes. Use **boa-ray** for production stills and
to render a `.vrscene`, on scenes it can hold. Between the two GPU tracers there's little to choose
on these scenes: three-gpu-pathtracer was faster on the 20,000 copies and tied at 2 M triangles, and MuTracer alone gave an
image at 8 M. What decides it is what a project needs: MuTracer stays denoised while things move, with OpenPBR materials, a shadow catcher and a
deterministic `converge()` on its list (the last two not run here); three-gpu-pathtracer uses three's tone mapping, Neutral included, and reads lens shift from three's projection, where MuTracer needs a patch that has its limits.

## What we saw

One run on one computer: an RTX 40-series GPU, 32 threads, Chrome 156, 800 × 450. It shows the shape
of things, not a precise ranking. A sample here is one pass over the image.

| Scene | boa-ray | MuTracer | three-gpu-pathtracer |
| --- | --- | --- | --- |
| Lit room (84 triangles) | 0.3 s to first image, 23 samples/s | 1.5 s, 246 | 2.8 s, 351 |
| Materials (25 k) | 0.6 s, 21, 30% apart from the other two (since boa-ray's later fixes the spheres and the sky match; the checker floor's colour still differs) | 3.2 s, 375 | 4.5 s, 337 |
| 20,000 copies (41 M to trace) | Crashes (`unreachable`) | 1.6 s, 30 | 2.3 s, 86 |
| 2 M triangles | 15 s, 5 | 2.2 s, 148 | 4.1 s, 149 |
| 8 M triangles | Fails: its scene text is too long for a string | 4.8 s, 109 | No image after 60 s; on another try the page stopped answering |

boa-ray on its GPU kernel after its fixes:
the fastest of the three on the lit room (1,253 samples a second against 649 and 272) and on 2 M triangles (242 against
152 each); 20,000 copies decline to its CPU (3 a second; its GPU takes instanced scenes since); 8 M triangles give no image
in 60 s on its CPU. The materials scene's remaining difference is the checker floor's colour.

- **boa-ray reads meshes as the format's binary lists** (`ListVectorHex`, `ListIntHex`, the studio's vrscene.ts),
  not `ListVector(Vector(…), …)` text: most of its 37 s start on 2 M triangles was reading that text. To measure on the
  next run.
- **Again on three-gpu-pathtracer 0.0.31** (Chrome 158, other sessions on the same GPU, so not an idle computer): it reaches a first image sooner on every scene (the room
  2.2 s, 2 M triangles 2.5 s, from 4.2 s on 0.0.28) and samples faster on the heavier ones (2 M triangles 140 a second, from
  114; the copies 88, from 74), slower on the small ones (the room 177, from 286; materials 258, from 319). 8 M triangles still
  gives it no image in 60 s. The images agree as before: the room within 0.4% of MuTracer and 0.8% of boa-ray.
- **They agree on light.** On the lit room all three are within about 1% of each other as shown, with no tuning.
  One omni light over a box looked the same by eye too, once MuTracer's point lights were set up right; that's
  not in the saved run.
- **The GPU tracers aren't noticeably apart** on ordinary scenes: each was within 2% of its own last image at the first check, a
  second in (MuTracer took two on the copies). That's at 800 × 450, on a fast GPU.
- **boa-ray starts first on small scenes**, since it has no shaders to compile, and slows down most as scenes grow.
  Most of that is reading text, not tracing: on 2 M triangles it took about 15 s to load, then 5 samples a second.
  In this run it was on the processor, and the other two on the GPU.
- **Not a real production scene here**: these are generated, to be repeatable.
- **The denoiser changes the picture more than the speed does.** The numbers above are with it off. At 8 samples of the lit room each tracer is
  speckled without it and clean with it, all three nearly alike (by eye, once). Turn it on with `denoise: true`, or `setDenoise(on)` while running.
  Through a camera move on that room, MuTracer and boa-ray showed no raw frames; three-gpu-pathtracer was raw for about a second.

## Using one in an app

An app that vendors builds takes MuTracer's adapter as a tarball: `pnpm run release` in packages/renderers packs
`release/3js-studio-renderers-<version>.tgz` (the adapter and the interface's types; three, MuTracer and oidn-webgpu
stay the app's), which the app keeps beside its own code. Bump the
package's `version` before a release that changes anything.

Other apps link the package from this repository:

```jsonc
// package.json: a path relative to the app
"@3js-studio/renderers": "link:<this repository>/packages/renderers",
"@meimu/mutracer": "0.4.0" // and only the renderer you use
```

```ts
import { makeTracer } from "@3js-studio/renderers/mutracer";

// A canvas of its own, laid where the image goes. The app's own renderer stays as it is.
const tracer = makeTracer(canvas, { scene, camera }, { width, height });
tracer.changed("scene"); // after an edit; "camera" after moving the camera
tracer.resize(width, height);
tracer.progress(); // phase, samples, problem
tracer.dispose();
```

Three things to get right:

1. **Give it only what should render.** Tracers walk the whole scene, and don't all read three's layers. Hand them a
   clean scene with the same geometry and materials, not one with grids, gizmos and icons in it. The three-gpu-pathtracer adapter copies geometry and the camera itself, as that library alters them ([its notes](three-gpu-pathtracer.md)). The studio's
   [`lib/render/traceScene.ts`](../../apps/studio/src/lib/render/traceScene.ts) is the example, and it is also how edits and moved
   objects are noticed. It imports the studio's internals, so read it as a pattern.
2. **Vite:** one copy of three (`resolve.dedupe: ["three"]`); `three`, `three/webgpu` and `three/tsl` in
   `optimizeDeps.include`, or the pre-bundler leaves two copies of three's core and WebGPU stops recognising lights;
   the tracers in `optimizeDeps.exclude`; `worker: { format: "es" }`; this repository's folder in `server.fs.allow`, since their workers and
   WebAssembly are loaded from there. The link means this repository's copy of a tracer is the one that runs, unless it's in `resolve.dedupe` too.
   TypeScript needs `paths` for three, as in the studio's `tsconfig.json`. See [`vite.config.ts`](../../apps/studio/vite.config.ts).
3. **An environment must be an equirectangular texture**, not a PMREM: `scene.environment` from `PMREMGenerator` is
   left out by all three. `sunAndSky` (`@3js-studio/renderers/sky`, in the build since 0.2.0) gives a sky as one, with
   its sun as a directional light, which lights a raster view and a tracer alike.

A material can also be handed to MuTracer as a MaterialX document: `material.userData.materialX` holds the `.mtlx` text
(OpenPBR), and `userData.materialXBase` where its image files are (a folder URL ending in "/", or the document's own
URL). The adapter parses it into MuTracer's OpenPBR with the document's graph, fetches the images the graph uses and sets
them in, and starts the image again once they are; until then they draw their defaults. Without a base, or for a file
that fails, the frame's notes say so. The raster view keeps the three.js material as it is. MuTracer 0.4.0 can't take a
map on every input (a mapped `subsurface_color` warns "Unsupported OpenPBR graph input" and falls back to a constant).
Vertex colours still multiply the document's base colour when the three material has `vertexColors: true` (MuTracer
packs the colour attribute from the three material's flag; checked: a blue tint scaled a MaterialX checker
by its 0.2), but a graph can't read them: MuTracer 0.4.0 has no `geomcolor` or `geompropvalue` node, and vertex alpha
isn't read.

For foliage, give the tracer three.js maps and OpenPBR constants, not a whole document. On a jacaranda tree
(0.78 M triangles, cutout leaf cards) documents traced about 90 times slower: 23 samples in 3 minutes,
against 2,048 in 44 to 139 s with the same look from maps and constants. The leaf document took `geometry_opacity`
from the base image's alpha through the graph, with base colour, normal and roughness images. Not isolated, but the
likely cost is the cutout: opacity from a graph is evaluated at every hit, shadow rays included, where a three.js
`alphaTest` map is a plain texture read.

From an app using the packed build:

- Leave `@3js-studio/renderers` and `@meimu/mutracer` out of pre-bundling (`optimizeDeps.exclude`): the pre-bundler
  can't load the denoiser's weights through MuTracer's `?url` import (`UNLOADABLE_DEPENDENCY …rt_hdr_alb_nrm_small.tza?url`)
  and the dev server stops.
- Install `oidn-webgpu` even though it is an optional peer: Vite resolves the denoiser's dynamic import when it builds
  the module, used or not.
- For a headless check, run installed Chrome (Playwright's `channel: "chrome"`): Playwright's own Chromium has no
  `dxil.dll` on Windows, so WebGPU fails (MuTracer used to fall back to WebGL 2 there and compile for minutes; it now fails at once).

An app doesn't need to be on WebGPU itself: each tracer brings its own canvas and device.

## ActiveShade in the studio

Max has one ActiveShade at a time, floating or docked in a view, each with its assigned renderer. The studio's follows
that: a perspective view's shading menu lists the renderers. Choosing one traces that view; choosing Shaded or Wireframe
stops it, as does starting ActiveShade in the Rendered Frame Window.

The closest product to this is **Chaos Vantage**, Chaos's GPU path tracer, which [its What's New page](https://www.chaos.com/vantage/whats-new)
says went into the 3ds Max viewport in Vantage 3, update 3. Its
pages don't say what it does with gizmos and icons in the viewport, though its own window has had a toggle for light gizmos since
2.3.0; compare by trying it in Max.

**Working inside it.** In a traced view:

- The gizmo, selection brackets and sub-object marks stay drawn on top. A click still selects: it reads the scene, not
  the image, so a light can be clicked where it is.
- **Light and camera icons show over the render**, with **Show Light and Camera Icons** in the shading menu to hide them
  for a clean look at the picture. They have nothing to hide behind, since the render has no depth for them.
- Moved objects and edits restart the image: 0.14 to 0.4 s on a single box, measured once, and longer on heavier scenes.
- **Denoise** in the shading menu runs Open Image Denoise over it, kept between visits. Off by default for now.
- It stops at 2048 samples, and an edit starts it again, so one left open doesn't hold the GPU for ever. That's a sample limit, not a noise
  threshold: only MuTracer's `converge()` samples by noise.

The tracer has its own canvas under the views' canvas, which leaves that view clear
([`activeShade.ts`](../../apps/studio/src/lib/render/activeShade.ts)).

## Moving a renderer to a new version

Both GPU tracers are 0.x and change quickly, so they are pinned exactly in `pnpm-workspace.yaml`. To move one:

1. Read its changelog (`opensrc path pissang/mutracer`; for a tagged read, `opensrc path pissang/mutracer@v0.4.0`).
2. Change the catalog, `peerDependencies` in `packages/renderers/package.json` and `VERSIONS` in `src/bench/index.ts`.
3. `pnpm install`, `pnpm type-check`, then compare it on Rendering > Compare Renderers, and add what changed to its notes here.
