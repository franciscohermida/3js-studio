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
| A light's Visible to Camera, Visible to Reflection/Refraction off (Object Properties) | `invisible`, `affectReflections` | — | none is seen; said in the notes | no, said in the notes | camera: yes, and a plane or disc is hidden through glass too, as by Invisible. Reflections: out of perfectly smooth mirrors and glass, a rougher surface keeps the highlight; a Dome or a sky stays in them. Said in the notes |
| Omni, Free/Target Spot, Free/Target Direct with Overshoot | `LightOmni`, `LightSpot`, `LightDirect` | yes | yes | yes | yes |
| Free/Target Direct's Light Cone (Hotspot and Falloff as radii, Circle or Rectangle, Aspect) | `LightDirectMax`, as V-Ray for 3ds Max writes it; it lands π times its intensity, so the multiplier goes over π | yes | falls back: lights the whole world, said | falls back: lights the whole world, said | yes |
| Sun (with sky) | `SunLight` + `TexSky` | yes: one sky image for all | yes: the same image | yes: the same image | yes: the same image |
| Directional (a plane or disc light narrowed, as a grid on a softbox) | `LightRectangle.directional`, `directional_strength` | no | no, said in the notes | no, said in the notes | yes |
| Affect Diffuse, Specular (amounts) and Reflections, for each light | `affectDiffuse`, `diffuse_contribution`, `affectSpecular`, `specular_contribution`, `affectReflections` | no | no, said in the notes | no, said in the notes | yes |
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
| Cutout: an opacity map, or the colour image's alpha in a glTF | `BRDFVRayMtl.opacity`, a `TexBitmap` or its `out_alpha` | yes | near: an even number of tiles lands half a tile off | yes | yes |
| MaterialX maps (procedural graphs) | `.mtlx` beside the scene: its CPU evaluates about 75 stdlib nodes; its GPU refuses a graph and the render falls back to the CPU | yes | yes: reads the graph from the document | yes: traces the node graph (0.0.29) | yes on the CPU, where a scene with a graph goes by itself; on a GPU chosen by hand, the record's constants, said |
| Max maps (Bitmap, Noise, Checker, Gradient) | `TexBitmap`, `TexNoiseMax` … | yes | yes | yes | yes for Bitmap; others baked |
| A Bitmap's Break Up Tiling | three `TexBitmap`s on `UVWGenRandomizer`s, mixed by `BoaCodeMap`s; beside MaterialX maps, and for V-Ray itself, one that repeats | yes | falls back: repeats, said | falls back: repeats, said | yes, on the GPU and the CPU; beside MaterialX maps and in the light bake it repeats, said |
| A Bitmap's Map Channel (2 to 4) | `UVWGenChannel.uvw_channel`, its tiling, offset and angle in `uvw_transform`; the mesh's channel as it is | yes | ? | ? | yes; a mesh whose maps read two channels, or whose normal map is on one past the first, renders on the CPU, and the render says so. boa-ray GPU and the light bake put such a mesh's maps on channel 1, and name them |
| Code Map (one WGSL function) | `BoaCodeMap`, boa-ray's own plugin; for V-Ray itself the slot's own value (`forVRay`) | yes | the slot's own value | the slot's own value | yes, on the GPU and the CPU; its light bake takes them as images |
| Bump | `BRDFBump` | yes | yes | yes (0.0.29) | yes |
| Subsurface (OpenPBR `subsurface_*`) | VRayMtl translucency 6 (SSS) | near | yes | near: a transmissive copy with a scattering volume (mean free path per channel, `scatterStrength`, `multiscatterColor`, `scatterAnisotropy`), its transmission the subsurface weight; not yet measured against MuTracer and boa-ray | yes: a medium (translucency modes 3 and 6) |
| Transmission scatter (OpenPBR `transmission_scatter`) | VRayMtl translucency 5 | no | yes (taken whole) | yes: the scatter colour in the transmission's volume | yes |
| Dispersion | `dispersion_on` | no | yes | yes | yes |

## Volumes and atmosphere

| Record | .vrscene | Views | MuTracer | three-gpu-pathtracer | boa-ray |
| --- | --- | --- | --- | --- | --- |
| Fog Volume (Helpers › Atmospheric Apparatus: a box or sphere of fog; its Density Map any of Noise, Smoke, Cellular, Gradient and Gradient Ramp, and trees of them, through space) | `EnvironmentFog` on a BoxGizmo / SphereGizmo: Fog distance, density, colour, phase; the Density Map as `density_tex`, V-Ray's own texture for each (`TexNoiseMax`, `TexSmoke`, `TexCellular` …; World XYZ or Object XYZ) through `ColorTextureToMono` | the gizmo, as Max shows it | falls back, said: 0.4.0 declares `SceneVolume` but renders none | yes: a fog material in the box or sphere (extinction density / distance a unit, the colour its albedo, the scatter direction); its Density Map as even fog, said | yes, on its GPU, its Density Map and its drift too (Turbulence drawn as Fractal). With Scatter GI on, it and three-gpu-pathtracer agree within 1% and both pass the white fog test; off (V-Ray's default), the fog agrees, and surfaces seen through it are darker in boa-ray, where fog doesn't light them |
| Volume Grid (Geometry › VRay: an OpenVDB file, `####` for the frame) | V-Ray's Volume Grid as 3ds Max exports it: `PhxShaderCache` (`cache_path` the file, `usrchmap` "2,<grid>;") and `PhxShaderSim` (`node_transform` after the file's index-to-world, `smoketransp` 1 − e^−k for k a unit at density 1, `basedensityscale` past 4 a unit, `simple_color` the albedo, `phase_function`, `noscatter` 3), in an exported scene; a range keeps the `####` for `--frames` | the density grid's active bounds as a box, read from the file's header, in a built page too | falls back, said | falls back, said | yes, in the page: the frame shown is read from the project and sent once. The command line renders an exported scene, sequences with `--frames` (checked on a simulation's frame and a Blender smoke sequence, each inside the box the views draw) |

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
