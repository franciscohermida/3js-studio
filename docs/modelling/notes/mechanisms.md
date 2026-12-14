# Mechanisms: gears, chains, threads, linkages

Status: untested (2026-12-08). The two snippets below were built and checked closed in the studio
(2026-12-07). No other way of building them was compared.

**The studio has:** neither gear nor thread primitives (nor does Max). It has **Helix**, **Loft**, **Extrude** and
**Boolean**.

- **A chain or belt round several wheels:**
  - give each circle an orientation: +1 counter-clockwise, −1 clockwise;
  - the span from circle 1 to circle 2 leaves at outward normal n₁ and arrives at n₂ = (o₁/o₂)·n₁, with
    D·n₁ = r₁ − (o₁/o₂)·r₂;
  - keep the root whose segment runs along the direction of travel;
  - add the arcs between spans, a pin every pitch, then the plates and rollers.
- **Chain sprocket pitch radius:** p / (2 sin(π/N)).
- **Spoked wheels (two-cross):**
  - rim holes every 1/N of a turn, alternating sides;
  - on one side, leading and trailing spokes in turn;
  - each hub hole a quarter turn from its rim hole.
- **A gear train:** centre distance = R_wheel + m·leaves/2, at the pair's module.
- **Rods and linkages:** crank pins from their angle. A rod of length L from a pin to a slide at height z₀ puts the
  crosshead at x = pin.x + √(L² − (pin.z − z₀)²).
- **Frets:** at L·2^(−n/12) from the bridge.

## Spur gear

```js
const teeth = 20, module = 0.002, pressureDeg = 20, thickness = 0.01, bore = 0.008, flankSteps = 8, arcSteps = 4;
const a = (pressureDeg * Math.PI) / 180, rp = (module * teeth) / 2, rb = rp * Math.cos(a), ra = rp + module, rf = rp - 1.25 * module;
const inv = (x) => Math.tan(x) - x;
const half = (r) => Math.PI / (2 * teeth) + inv(a) - inv(Math.acos(Math.min(1, rb / r)));
const pt = (r, t) => [r * Math.cos(t), r * Math.sin(t), 0];
const pts = [];
for (let k = 0; k < teeth; k++) {
  const c = (2 * Math.PI * k) / teeth, low = Math.max(rb, rf);
  pts.push(pt(rf, c - half(low)));
  for (let s = 0; s <= flankSteps; s++) { const r = low + ((ra - low) * s) / flankSteps; pts.push(pt(r, c - half(r))); }
  for (let s = 1; s < arcSteps; s++) pts.push(pt(ra, c - half(ra) + (2 * half(ra) * s) / arcSteps));
  for (let s = flankSteps; s >= 0; s--) { const r = low + ((ra - low) * s) / flankSteps; pts.push(pt(r, c + half(r))); }
  pts.push(pt(rf, c + half(low)));
  const next = (2 * Math.PI * (k + 1)) / teeth;
  for (let s = 1; s < arcSteps; s++) pts.push(pt(rf, c + half(low) + ((next - c - 2 * half(low)) * s) / arcSteps));
}
const gear = studio.line(pts, { closed: true }); gear.name = "Gear";
gear.addModifier("extrude", { amount: thickness });
gear.boolean("subtract", studio.cylinder({ name: "Bore", pos: [0, 0, -0.001], radius: bore / 2, height: thickness + 0.002, sides: 48, heightSegs: 1 }));
```

## Threaded rod (a profile lofted along a helix)

```js
const h = studio.helix({ name: "Thread", pos: [0, 0, -0.002], radius1: 0.008, radius2: 0.008, height: 0.104, turns: 52, steps: 10 });
const p = studio.line([[-0.001, 0, 0], [-0.0001, 0.0009, 0], [0.0002, 0.0009, 0], [0.0002, -0.0009, 0], [-0.0001, -0.0009, 0]], { closed: true });
p.name = "Profile"; p.pos = [0.05, 0, 0]; p.hidden = true;
h.addModifier("loft", { shapes: [{ at: 0, shape: "Profile" }], pathSteps: 0, shapeSteps: 0, banking: false });
const rod = studio.cylinder({ name: "Rod", pos: [0, 0, -0.003], radius: 0.008, height: 0.106, sides: 64, heightSegs: 1 });
rod.boolean("union", h);
rod.boolean("intersect", studio.cylinder({ name: "Trim", radius: 0.0095, height: 0.1, sides: 48, heightSegs: 1 }));
```
