# Glass and lights

Status: untested (2026-12-08).

**The studio has:**
- **OpenPBR Surface (the default material):** `transmission_weight: 1` and its `specular_ior` for glass, `geometry_thin_walled: true` for a pane. The transmission colour tints the glass, not the base colour. It exports to a .glb cleanly: a thin-walled pane as such, a solid one with its own thickness (its box's thinnest side: a 1 cm pane exports 0.01). Use `geometry_opacity` (about 0.12, exported as alpha blend) instead when the page should blend rather than refract;
- **Physical material:** `transparency` and `ior`, in Max's names;
- for parts that glow: OpenPBR's `emission_luminance` and `emission_color` (Physical's `emission` and `emitColor`);
- light objects: plane, disc, sphere, dome, omni, spot, direct and IES.

**Seen in runs** (before OpenPBR was the default): a Physical material with `transparency` 0.85 reads as a clear pane in the studio's view.

**Open:** a solid glass against a thin-walled pane, in the viewport and in the path tracer.
