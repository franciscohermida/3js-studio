# Wear and ageing as geometry

Status: untested (2026-12-09).

**In 3ds Max:** wear is mostly in the material: dirt, edge wear and scratches by maps (VRayDirt, a curvature mask, a
blend), with dents in the geometry by FFD or Noise.

**When the target can't show maps** (an app whose cooker reads only a colour, a roughness and a glow per part),
wear has to be geometry:
- **Worn paint, stains, rust patches:** thin ragged plates 1.5–2 mm proud of the surface, in their own colour and
  finish. Each is a small irregular outline extruded, or a patch laid onto the surface with Conform
  ([plate-on-a-curve](plate-on-a-curve.md)).
- **Dents:** FFD or Noise on the body. Measured: 0.12 ms and 0.11 ms a cook on a skip.
- **Edge wear in its own colour:** Chamfer with Set ID puts the chamfer's faces on their own material ID, worn in a
  Multi/Sub-Object ([booleans-and-edges](booleans-and-edges.md)). Check the target reads Multi/Sub-Object and the
  cooker build has Set ID ([app-cooking](app-cooking.md)).
- **Chipped and rounded edges:** a Chamfer where the profile shows at the viewer's distance. A Chamfer multiplies
  triangles: 80 became 256 on a skip.

**When the target reads masks** ([materials](materials.md), "Procedural masks"), keep them in the object's space so
the wear stays put when the prop moves.

**Seen in runs:** a first batch of four models (2026-12-09). The lowest-scored criterion on all four
was paint and finish: flat and clean. Wear plates were the fix in the second pass. When the target does read maps,
see [materials](materials.md) for the grain, dirt and wear maps.

**Open:** plates against a vertex-colour or map route where the app reads one, in looks at the app's camera and in
cost.
