# Piping and seams

Status: untested (2026-12-08).

**In 3ds Max:** a spline along the seam (taken from the mesh's edge) made renderable, or a Sweep with a round section.

**The studio has:**
- the **Renderable Spline** modifier (a shape as a round tube), and `studio.tubeAlong(points, { radius, sides })` to
  make one along points;
- the **Sweep** modifier (a built-in section carried along a shape: pipe, tube, half round…).

**Seen in runs:**
- the seam ring returned by a computed cushion, with a tube of rings built round it (a chair);
- a 3.4 mm tube following a puckered seam, on another chair build.

**Open:** `tubeAlong` through the seam's points against a computed tube: draw time, and whether either follows puckers
without kinks.
