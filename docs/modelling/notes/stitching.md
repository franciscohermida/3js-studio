# Stitching

Status: **measured** (2026-12-08). Trial: each way built side by side and compared.

**In 3ds Max:** one stitch object repeated along the seam's spline (Array or the Spacing Tool along a path, or Path
Deform), or a stitch texture on a strip of faces along the seam.

**Use: one stitch with an Array modifier along the seam's spline.**

1. Draw the seam as a Line, just under the surface, and hide it.
2. Make a small box for the stitch at the origin: about 4.2 × 1.5 × 1.1 mm.
3. Add an Array to the box:

   ```js
   { arrayType: "spline", referenceSpline: "Seam", splineDistributionMethod: "evenly",
     countX: Math.round(length / pitch), useSplineAxis: true, splineAxis: "x" }
   ```

It follows curved seams on curved surfaces and stays editable.

- **A plain box:** 12 triangles a stitch. It reads as stitching from a metre away.
- **With a Chamfer:** for close-ups. Keep the Chamfer's segments low: 2 segments make 300 triangles a stitch.

Thread colour matters more than shape. A stitch the leather's colour reads as "no stitching" at a viewer's distance
(seen in a review).

**The other ways, measured:**
- **Path Deform** on a straight row gives the same result. It lays the path's start at the object's pivot, so the stitch
  must stand at the seam's first point (Max's Move to Path).
- **Stitches baked by a script** look no better, lose the parameters, and took 3 times A2's cook time in the trial.
- **A lofted strip with a Checker map** is the cheapest. It reads at a distance but looks printed close up.
  - Make it with Loft (`mapCoords: true`, Length Repeat = the stitch count) and a thin rectangle as its section.
  - Set the Checker's V Tiling to 0.5.

