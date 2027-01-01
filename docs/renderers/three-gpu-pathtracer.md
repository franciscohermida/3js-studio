# three-gpu-pathtracer

[`three-gpu-pathtracer`](https://github.com/gkjohnson/three-gpu-pathtracer), MIT, by the author of
`three-mesh-bvh`. Read the source with `opensrc path three-gpu-pathtracer@<version>` (the npm package: see the Windows
note below). Adapter: `packages/renderers/src/threeGpuPathtracer.ts`. On 0.0.31.

**What it is:** a path tracer in WebGPU compute shaders, built with TSL on three's own `WebGPURenderer`.
Its `WebGPUPathTracer` needs three r187 or later (the adapter r188) and three-mesh-bvh 0.10.1 or later, and WebGPU itself: there is no
WebGL 2 fallback, so `canRun` keeps it off the menu without WebGPU. The old `WebGLPathTracer` is gone since 0.0.29.

## How we use it

- A second `WebGPURenderer` with its own canvas, so it sits beside the views' renderer as the other tracers
  do, and an app needn't have moved to WebGPU to use it.
- `setBVHWorker(GenerateMeshBVHWorker)` from `three-mesh-bvh/worker`, then `setScene`, which returns a promise once
  the scene renders (0.0.29 dropped `setSceneAsync`; `setScene` builds in the workers when they are set).
- `adaptiveFrameBudget` measures the GPU by itself, with three's `GPUTimer` (before r188 the renderer had to be made with
  `trackTimestamp: true`).
- It stops at 2048 samples (none when measuring), and an edit starts it again.
- It gets copies of the scene's geometry and of the camera: it reorders a geometry's index and adds to it, and it
  changes a camera's coordinate system.
- **A change without new geometry doesn't rebuild it.** The trace scene says whether any geometry came, went or
  changed, its attributes' versions included (`TraceScene.geometryChanged`); the tracers are told with
  `changed("scene", { geometry })`. Without new geometry the adapter copies places, materials, lights and the
  environment onto the copy it holds and calls `updateTransforms`, `updateMaterials`, `updateLights` and
  `updateEnvironment`; with it, `setScene` again. So a sequence's camera move or moved objects keep the BVH (before,
  every frame of a sequence rebuilt it).
- For measuring: `dynamicLowRes = false`, `minSamples = 0`, `fadeDuration = 0`, `renderDelay = 0`.
- **Reading the image:** `renderTo(target, { output })`, linear and before tone mapping, then
  `readRenderTargetPixelsAsync`: the raw samples (`"accumulated"`) into a float target, or with the denoiser the
  presented image (`"beauty"`, the denoised one once there), which blends, so into a half float target. Full range, not
  the 8-bit canvas. The canvas's own tone mapping (the views' Neutral at their exposure) is put aside while it draws.
- Samples come from its `progress` event (`samples.avg`, `samples.min`); `complete` says it finished.
- **Bounces:** Render Setup's Max Depth is its `maxBounces` as it stands. Before 0.0.29 it needed one more (it counted
  the hit on a glowing surface as a bounce and sampled no emissive mesh as a light); on 0.0.31 at Max Depth 1 a wall is
  lit by a glowing panel, and a wall lit only by a spot's bounce off the floor is black at 1 and lit at 2,
  as in boa-ray: 1 is the direct light alone. MuTracer's least is the direct light and one bounce.

## What it reads from three

- **Node materials' graphs, MaterialX included (0.0.29):** the studio's OpenPBR materials with MaterialX maps are
  three's MaterialX loader's node materials, and the tracer now traces their graphs, with their textures in its atlas.
  A sphere with `mx_fractal3d` on its base colour renders its noise, where 0.0.28 read only the constants.
  Its limits (its API notes): `positionNode`, `thicknessNode`, attenuation, `aoNode`, `envNode` and the shadow nodes
  are ignored; `opacityNode` and the colour's alpha don't change shadows; emissive graphs are sampled as lights as if
  their emission were 1; transmission graphs don't make a volume; screen-space derivatives are zero, so
  `mx_heighttonormal` adds no relief; uv channels past `uv1` and vertex-stage values aren't there; every distinct graph
  is compiled into the kernels.
- **Emissive surfaces are lights (0.0.29):** picked with a light tree by power and distance, so a scene lit by glowing
  panels converges much faster. The studio's emissive materials (Light Material, OpenPBR emission) light the scene
  directly.
- **Bump maps (0.0.29)**, `bumpScale` as a height in object units.
- **Lens shift works**: it builds rays from the camera's projection matrix, so `setViewOffset` frames the same picture
  as three's renderer.
- **Tone mapping**: the display material's own, Neutral included; its exposure is a uniform since 0.0.29.
- **`material.matte = true`** makes a surface fully transparent to the camera with no shadow on it: a hole, not a
  shadow catcher.
- An environment can be equirectangular, a cube texture, or (0.0.29) a render target's texture. A PMREM isn't one.
- Fields it reads beside three's own: `Object3D.visibleToShadowRays`, `Material.matte`, `MeshPhysicalMaterial`'s
  `scatterStrength`, `multiscatterColor` and `scatterAnisotropy` (volume scattering inside transmissive materials, the
  proposed `KHR_materials_scatter`), `Light.visibleToCameraRays`, `SpotLight.radius`, `RectAreaLight.isCircular`; and
  `FogVolumeMaterial` (0.0.28).

## Getting it into a build

- Leave `three-gpu-pathtracer`, `three-mesh-bvh` and `three-mesh-bvh/worker` out of Vite's pre-bundling.
- Peers: `three` >= 0.187 (`packages/renderers` asks for 0.188), `three-mesh-bvh` >= 0.10.1; `@react-three/fiber` and `react` only for its `/r3f` entry.
  `xatlas-web` is no longer one (0.0.29), so the studio dropped it.
- **On Windows, git can't check out its repository**: `src/webgpu/nodes/aux.wgsl.js` has a name git refuses
  there, so `opensrc` reports a failed fetch and that one file is missing from the clone. The npm package
  installs fine.

Stopping it mid-frame can leave an unhandled `mapAsync` rejection in the console ("Buffer was unmapped before mapping
was resolved"), from its own read back. It does no harm.

## Denoising

`denoise: true` attaches `OIDNDenoiser` with its albedo and normal guides, which the tracer accumulates from the first
scatter of every sample (0.0.28). The library runs it only once the render stops and starts each pass from the raw
image, wiping across it by tiles, so the adapter stops once, at 64 samples, while it's on and the view is being edited.
The app supplies `oidn-webgpu` and the weights; the adapter takes `rt_hdr_alb_nrm.tza` from `@meimu/mutracer`.

## Measured on 0.0.31

- A small scene (floor, wall, a box, a glass sphere, a glowing panel), 800 × 600, 256 passes: 4.7 s.
- A product film's scene (a sink and toilet, 341 objects, 46 materials, most of them OpenPBR), 1920 × 1080,
  64 passes and the high-quality denoiser: 70 s cold, 27 s warm.

## Not yet taken up

- `SpotLight.radius` (the studio's spots have no size yet); a Sphere light stays a point (it has no point radius).
- `renderDebugBounds` (the BVH's boxes), and its fog volumes' haze in the views (`FogVolumeNodeMaterial`): the views
  show a Fog Volume's gizmo, as Max does.
- `matte` (a hole for compositing) and IES profiles (`iesMap`): the tracer has them, the studio doesn't pass them yet.

Taken up: Cast Shadows as `visibleToShadowRays`, plane and
disc lights seen by the camera unless Invisible (`visibleToCameraRays`), the Disc as `isCircular`, subsurface and
transmission scatter, the share of pixels done and the time tracing in the Frame Window, FSR for ActiveShade, Fog
Volumes (its fog material in a box or sphere), and the debug views through `frame_window`.
