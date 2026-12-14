# Bent tube frames

Status: untested (2026-12-08).

**In 3ds Max:** a spline with filleted corners (Fillet or Spline Chamfer on its vertices), made renderable or swept
with a pipe section.

**The studio has:**
- **Spline Chamfer**, which rounds a shape's corners;
- **Renderable Spline**, and `studio.tubeAlong`;
- **Sweep** with a pipe or tube section.

**Seen in runs:**
- Two builds of a chair computed the fillet arcs themselves: one passed them to `studio.tubeAlong`, the other to its
  own sweep.
- Stretchers end inside the legs they meet (butt joints).
- Bends computed by hand need 20 or more segments and smoothing, or they read as kinks.

**Use the live route** (SKILL.md, rule 4): a Line through the corners, Spline Chamfer for the bends, Renderable Spline
or `studio.tubeAlong` for the tube. Computed arcs fixed the radius into the points.

**Open:** Spline Chamfer plus Renderable Spline against computed fillets: the bend's smoothness, triangles, and the
time to change a radius.
