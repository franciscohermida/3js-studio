# A plate or badge on a curved surface

Status: **measured** (2026-12-08). Trial: each way built side by side and compared.

**In 3ds Max:** Conform wraps a flat plate onto the surface, then Shell gives it thickness. Alternatively a Boolean into
the body, or the surface's own faces detached and given thickness.

**Use Conform plus Shell.** Make the plate a segmented Plane above the body, with enough segments to bend (48 × 24 for
a 60 × 30 mm plate on a 0.1 m radius). Then add:

```js
addModifier("conform", { targets: ["Body"], method: "axis", standOff: 0.0002 })   // wraps along −Z
addModifier("shell", { inner: 0, outer: thickness })
addModifier("smooth", { auto: true, threshold: 40 })   // or the top shades in facets
```

It sits 0.14 to 0.20 mm off a sphere (the sphere's own facets), works on any body, and stays a parametric plane. Conform also
takes `method: "normals"` or `"nearest"`, and `rigid: true` moves each element whole (for a row of studs,
not a plate).

**The other ways, measured:**
- **The surface's offset, computed** (a sheet lifted along the surface's normal) fits exactly and cooks fastest, but
  it is a computed mesh, which doesn't stay live (SKILL.md, rule 4). Conform plus Shell stays the way.
- **Booleans** (a grown copy of the body, less a slightly grown copy, intersected with the footprint) fit as well, but
  cook ten times slower, since Booleans are evaluated at every load.
- **A flat plate on a curve floats:** 4.7 mm at the ends of a 60 mm plate on a 0.1 m radius.

**Missing:**
- A `measure` section through a curved plate comes back as a chord (filed), so check a plate's fit with a look from
  low beside its end, or `measure` `gap` against the body (fast since 2026-12-08).
