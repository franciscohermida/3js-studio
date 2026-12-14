# Soft goods: cushions, slings, panels

Status: untested (2026-12-08).

**In 3ds Max:** a cloth simulation (Cloth, or Marvelous Designer), or a box cage with TurboSmooth, FFD and Push, with
wrinkles from a displacement map.

**The studio has:**
- **TurboSmooth**, **FFD**, **Push**, **Relax** and **Noise**;
- **Shell**, which gives a surface thickness;
- a small Editable Poly cage under TurboSmooth where the live route below can't give the shape (SKILL.md, rule 4).

**The live route first:** a cushion is a Box (or a Rectangle with a Corner Radius, Extruded) with enough segments,
TurboSmooth, then FFD or Push for its fullness and Noise for its folds. A sling or panel is a Plane with Shell, bent by
FFD or Path Deform.

No cloth tool.

**Seen in runs:**
- **The cushion's section decides how it reads.** A cushion whose height falls off from the middle (a dome) reads thin;
  one near full height almost to the seam reads as a full pillow (two chair builds: the full
  pillow judged best, the dome judged thin).
  Compare the section with the reference before adding wrinkles.
- **Folds:** creases run in from the seam, puckers cluster at the corners, and a low waviness crosses the whole. Keep
  the underside quieter than the top: a lumpy underside shows from the front.
- **Slings and panels:** a thin closed sheet over a surface, wrapped round the rails it hangs from. Change a part's
  pose (a recline) and look again at everything attached to it.

**Open:** a TurboSmoothed box cage with Push and Noise, against a computed cushion.
