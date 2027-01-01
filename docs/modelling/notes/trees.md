# Trees and other foliage: many small copies

Status: untested (2026-12-25). From one large broadleaf tree. The figures were measured on it; other ways were not compared.

**The studio has:** graph objects with **Copy to Points** (Pack and Instance on: one packed copy per point), **Phyllotaxis**, **Grow Vines**,
**Curves to Surface**, **Merge**.

**Seen in use:**
- **Pack the copies.** 67,200 packed copies of a 120-leaf spray exported in about a second, to a 5.4 MB .glb, which keeps them as instances.
- **Shade per copy:** a packed copy carries no colour or value of its own, and the occlusion bake refuses packed copies. What worked: work out in the script how
  open to the sky each point is, sort the points into about five shades, and make one graph object per shade, each with its own material.

**What the views leave out** (as of 2026-12-26; remove each line once it is fixed):
- Plane, Disc and Dome lights and a Sun's sky light and cast no shadow in the views and `look` (three can't); a render has them. Spot, Direct, Omni and Sphere lights and the Sun cast, packed copies
  and leaves cut out by an opacity map included, the four strongest where a scene has more.

**Limits met:**
- A game's cooker writes packed copies out as full geometry (2,171 copies became 72 MB) unless the game asks for them as instances (`instances` in docs/hosts.md; the runtime does).
- `export_glb` answers `done: false` when a heavy export goes past 15 seconds: call it again with `wait` for the result.
- **Merge** takes a limited number of inputs (16 worked, 69 did not): merge in groups.
- **Curves to Surface** carries single numbers only; a vector gives an empty mesh and no error.
- There are no levels of detail: every copy is drawn in full at any distance.
