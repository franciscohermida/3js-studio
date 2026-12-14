# Repeats: instances and arrays

Status: untested (2026-12-08).

**The studio has:**
- `clone({ mode: "instance", pos })` for copies that stay the same;
- the **Array** modifier: a grid, radial, or along a spline;
- the **Symmetry** and **Mirror** modifiers.

Instances cook to an InstancedMesh when the cooker is asked for `{ instances: true }`.

**Seen in runs:** instances in a loop for repeated parts; radial patterns placed from cos and sin in the script. The
Array along a spline was not used.

**Open:** Array along a spline against instances placed by script, for the same row of parts: draw time, triangles,
and how easily each is changed later.
