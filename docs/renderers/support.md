# What each renderer supports

One scene, every renderer: a material, light or setting is one record, and each renderer's adapter translates it as
closely as it can, saying when it falls back. This is the matrix of where each stands, kept as work lands. Max's name
is the one the studio shows. The ".vrscene" column names what the studio writes for each record when it exports a
`.vrscene` (File > Export, read by boa-ray and by other programs that read the format).

- **yes**: renders as meant. **near**: renders, approximated (how, in the cell). **falls back**: left out or made
  simpler, with a warning in the Frame Window. **no**: not there, not yet warned.
- Views are the shaded viewports (three's WebGPU renderer, raster): a preview, not a render.
- MuTracer 0.4.0, three-gpu-pathtracer 0.0.31, boa-ray (which renders a `.vrscene`) as of 2026-12-12.

## Lights

| Record (Max name) | .vrscene | Views | MuTracer | three-gpu-pathtracer | boa-ray |
| --- | --- | --- | --- | --- | --- |
| Plane light | `LightRectangle` | yes (RectAreaLight) | yes | yes | yes |
| Disc light | `LightRectangle` `is_disc` | near: a square of the same area | yes: its DiskLight | yes: `isCircular` | written as a disc; boa-ray renders discs as rectangles |
| Sphere light | `LightSphere` | near: a point light | yes: its SphereLight | near: a point (it has no point-light radius) | yes |
| Plane and disc lights seen by the camera | an area light's surface shows unless Invisible | — | no: its lights are never seen | yes: `visibleToCameraRays` (it hid every light before) | yes |
| Invisible (area lights) | `invisible`: hidden from camera and refraction rays, seen in reflections | — | yes (none is seen) | yes | yes |
| Omni, Free/Target Spot, Free/Target Direct | `LightOmni`, `LightSpot`, `LightDirect` | yes | yes | yes | yes |
| Sun (with sky) | `SunLight` + `TexSky` | yes: one sky image for all | yes: the same image | yes: the same image | yes: the same image |
| Dome | `LightDome` | yes: environment | yes | yes | yes |
| Photometric (IES) | `LightIES` | no: drawn as an icon, no light | no: nothing reaches it | no: it reads IES profiles (`iesMap`), but nothing sets one yet | ? |
| Glowing surfaces light the scene | mesh lights, `self_illumination_gi` | no (raster) | yes | yes: sampled as lights (light tree, 0.0.29) | yes |

## Object Properties

| Record | .vrscene | Views | MuTracer | three-gpu-pathtracer | boa-ray |
| --- | --- | --- | --- | --- | --- |
| Renderable off | not exported | hidden in renders | yes | yes | yes |
| Cast Shadows off | `MtlRenderStats.shadow_visibility` | no | no, warned | yes: `visibleToShadowRays` (shadows from sampled lights; it still blocks bounced light) | yes |
| Visible to Camera off | `MtlRenderStats.camera_visibility` | — | no | no (it has no per-object camera mask) | yes |
| Visible to Reflections/Refractions off | `MtlRenderStats.reflections/refractions_visibility` | — | no | no | yes |
| Matte / shadow catcher | `MtlWrapper` `matte_surface` | — | no: it has a shadow catcher, not yet wired | no: it has `matte` (a hole, without the shadow), not yet wired | yes |

## Materials

| Record | .vrscene | Views | MuTracer | three-gpu-pathtracer | boa-ray |
| --- | --- | --- | --- | --- | --- |
| OpenPBR Surface (constants) | `BRDFVRayMtl` in OpenPBR mode | yes | yes | yes | yes |
| MaterialX maps (procedural graphs) | `.mtlx` beside the scene: its CPU evaluates about 75 stdlib nodes; its GPU refuses a graph and the render falls back to the CPU | yes | yes: reads the graph from the document | yes: traces the node graph (0.0.29) | falls back: the record's constants |
| Max maps (Bitmap, Noise, Checker, Gradient) | `TexBitmap`, `TexNoiseMax` … | yes | yes | yes | yes for Bitmap; others baked |
| Bump | `BRDFBump` | yes | yes | yes (0.0.29) | yes |
| Subsurface (OpenPBR `subsurface_*`) | VRayMtl translucency 6 (SSS) | near | yes | near: a transmissive copy with a scattering volume (mean free path per channel, `scatterStrength`, `multiscatterColor`, `scatterAnisotropy`), its transmission the subsurface weight; not yet measured against MuTracer and boa-ray | yes: a medium (translucency modes 3 and 6) |
| Transmission scatter (OpenPBR `transmission_scatter`) | VRayMtl translucency 5 | no | yes (taken whole) | yes: the scatter colour in the transmission's volume | yes |
| Dispersion | `dispersion_on` | no | yes | yes | yes |

## Volumes and atmosphere

| Record | .vrscene | Views | MuTracer | three-gpu-pathtracer | boa-ray |
| --- | --- | --- | --- | --- | --- |
| Fog Volume (Helpers › Atmospheric Apparatus: a box or sphere of fog) | `EnvironmentFog` on a BoxGizmo / SphereGizmo: Fog distance, density, colour, phase | the gizmo, as Max shows it | falls back, said: 0.4.0 declares `SceneVolume` but renders none | yes: a fog material in the box or sphere (extinction density / distance a unit, the colour its albedo, the scatter direction) | falls back, said (not in boa-ray yet; not written to the .vrscene yet) |

## Camera and output

| Record | .vrscene | Views | MuTracer | three-gpu-pathtracer | boa-ray |
| --- | --- | --- | --- | --- | --- |
| Depth of field (Physical Camera) | `CameraPhysical` `use_dof` | no (sharp, as Max's views) | yes | yes | yes |
| Lens shift | `CameraPhysical` `horizontal/vertical_shift` | yes | yes (the adapter's patch) | yes | yes |
| Denoiser | OIDN element | — | yes | yes | yes |
| Progress: share finished, render time | the VFB's | — | samples | yes: pixels done and time tracing, in the Frame Window | passes |
| Upscaling a viewport (ActiveShade at half size) | — | — | yes: EASU with display-size AOVs | yes: FSR (`@pmndrs/upscaler`, its spatial pass) | — |
| Debug views (sample density, albedo, normal) | the VFB's render elements | — | its AOVs (not offered yet) | yes: `frame_window` `debug` (samples heat map; albedo and normal with the denoiser on) | render elements |
| Max Depth | `DMCGISettings` bounces | — | yes (one less passed) | yes (as it stands, since 0.0.29) | yes |
