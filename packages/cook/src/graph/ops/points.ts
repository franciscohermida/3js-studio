// The Points operators (the editor's category of that name). Part of packages/cook's procedural graphs (graph.ts
// re-exports them; docs/graphs.md).
import { sweep, veinCurves, pickPoints, poissonPick, select, phyllotaxis, Geometry, scatterPoints, tube, hash, fanSeeds, volumeOf, type V3 } from "@open-formats/geo";
import { type GraphOperator } from "../types.ts";
import { num, int, str, bool, clamp, first, empty } from "../util.ts";

export const POINTS: GraphOperator[] = [
  {
    type: "scatter",
    version: 1,
    label: "Scatter",
    category: "Points",
    inputs: ["Surface"],
    houdini: "Scatter",
    blender: "Distribute Points on Faces (Poisson Disk)",
    summary: "Points on the surface's faces, as many to an area as to another, none closer than the spacing; each takes the face's normal and the surface's point attributes there.",
    params: [
      { name: "count", label: "Count", kind: "integer", default: 200, min: 0, max: 20000 },
      { name: "spacing", label: "Min. Spacing", kind: "number", default: 0.1, min: 0, step: 0.01, length: true },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) => scatterPoints(first(inputs), { count: int(p, "count", 200), spacing: num(p, "spacing", 0), seed: int(p, "seed", 1) }),
  },
  {
    type: "phyllotaxis",
    version: 1,
    label: "Phyllotaxis",
    category: "Points",
    inputs: [],
    houdini: "Point Generate and an Attribute Wrangle (the golden angle)",
    blender: "Points, with Set Position from the index",
    summary: "Points in a sunflower's spiral: each turned the golden angle from the last and set out by the square root of its number, so they pack evenly; a dome lifts the middle. Each has a scale growing toward the rim and a normal off the dome.",
    params: [
      { name: "count", label: "Count", kind: "integer", default: 600, min: 1, max: 20000 },
      { name: "radius", label: "Radius", kind: "number", default: 1, min: 0, step: 0.05, length: true },
      { name: "angle", label: "Angle", kind: "number", default: 137.508, step: 0.01 },
      { name: "dome", label: "Dome", kind: "number", default: 0.25, step: 0.01, length: true },
      { name: "facing", label: "Normals", kind: "choice", default: "dome", choices: ["dome", "outward"] },
      { name: "layout", label: "Layout", kind: "choice", default: "disc", choices: ["disc", "ring"] },
      { name: "up", label: "Up Along Z", kind: "boolean", default: false },
    ],
    run: (_i, p) =>
      phyllotaxis({
        count: int(p, "count", 600),
        radius: num(p, "radius", 1),
        angle: num(p, "angle", 137.508),
        dome: num(p, "dome", 0.25),
        facing: str(p, "facing", "dome") === "outward" ? "outward" : "dome",
        layout: str(p, "layout", "disc") === "ring" ? "ring" : "disc",
        up: bool(p, "up"),
      }),
  },
  {
    type: "pickPoints",
    version: 1,
    label: "Pick Points",
    category: "Points",
    inputs: ["Geometry"],
    houdini: "Scatter's relax over existing points, then Group",
    blender: "Points of a group, thinned by distance (Merge by Distance's opposite)",
    summary: "A point group of points picked no closer than the spacing, from a group (or all), likelier ones (by a 0–1 weight attribute) winning the space first: a growth's ends, a crowd's spots.",
    params: [
      { name: "group", label: "Group Written", kind: "string", default: "picked" },
      { name: "from", label: "From Group", kind: "string", default: "" },
      { name: "spacing", label: "Spacing", kind: "number", default: 0.2, min: 0, step: 0.01, length: true },
      { name: "weight", label: "Weight Attribute", kind: "string", default: "" },
      { name: "max", label: "At Most", kind: "integer", default: 100, min: 0 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
      // A growth's ends: picked over the whole far band (Tries of them, three times the tendrils), then those seen from
      // the view kept in the order picked until there are At Most. A hidden pick still takes its space, so the ends spread
      // as over the whole band; picked among the seen alone, they packed the visible floor (19 ends on floors in v1, 28
      // in the graph).
      { name: "keep", label: "Keep Only (group)", kind: "string", default: "" },
      { name: "tries", label: "Tries (with Keep Only)", kind: "integer", default: 0, min: 0 },
    ],
    run: (inputs, p) => {
      const from = str(p, "from", ""), weight = str(p, "weight", ""), keep = str(p, "keep", "");
      const group = str(p, "group", "picked") || "picked";
      const max = int(p, "max", 100);
      if (!keep) return pickPoints(first(inputs), { group, spacing: num(p, "spacing", 0.2), max, seed: int(p, "seed", 1), ...(from ? { from } : {}), ...(weight ? { weight } : {}) });
      const g = first(inputs);
      const mask = from ? select(g, "point", from) : new Uint8Array(g.pointCount).fill(1);
      const kept = select(g, "point", keep);
      const candidates: number[] = [];
      for (let i = 0; i < g.pointCount; i++) if (mask[i]) candidates.push(i);
      const W = weight ? g.get("point", weight) : undefined;
      if (weight && !W) throw new Error(`there is no point attribute "${weight}"`);
      const picked = poissonPick(g.get("point", "position")!.data, candidates, {
        spacing: num(p, "spacing", 0.2),
        seed: int(p, "seed", 1),
        max: Math.max(max, int(p, "tries", 0)),
        ...(W ? { weight: (i: number) => W.data[i * W.size]! } : {}),
      });
      const out = g.derive();
      const o = out.add("point", group, { group: true });
      let n = 0;
      for (const i of picked) {
        if (n >= max) break;
        if (kept[i]) {
          o.data[i] = 1;
          n++;
        }
      }
      return out;
    },
  },
  {
    type: "veinCurves",
    version: 1,
    label: "Vein Curves",
    category: "Points",
    inputs: ["Strands"],
    houdini: "Curves offset across a strand by a noise (a wrangle on the curve)",
    blender: "Curve offset along its normal by a noise, then Curve to Mesh",
    summary: "One or two thin curves wandering over each strand's back by a noise, at the height its profile has there, ending where the strand gets too thin: veins to sweep or tube. Run before beads (a bead swells over its veins).",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "radius", label: "Radius Attribute", kind: "string", default: "radius" },
      { name: "up", label: "Up Attribute", kind: "string", default: "normal" },
      { name: "veins", label: "Vein Size", kind: "number", default: 1, min: 0, step: 0.05 },
      { name: "least", label: "Strands From", kind: "number", default: 0.005, min: 0, step: 0.001, length: true },
      { name: "smooth", label: "Smooth", kind: "integer", default: 1, min: 0, max: 4 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) => {
      const curves = str(p, "curves", "");
      return veinCurves(first(inputs), { radius: str(p, "radius", "radius") || "radius", up: str(p, "up", "normal") || "normal", veins: num(p, "veins", 1), least: num(p, "least", 0.005), smooth: clamp(int(p, "smooth", 1), 0, 4), seed: int(p, "seed", 1), ...(curves ? { curves } : {}) });
    },
  },
  {
    type: "curveEnds",
    version: 1,
    label: "Curve Ends",
    category: "Points",
    inputs: ["Curves"],
    houdini: "Points at each curve's last vertex (a Group by Range, then Add with only points), the heading from the tangent",
    blender: "Endpoint Selection into Curve to Points, with the tangent",
    summary: "A point at the end of each polyline (of a group, or all), heading the way the curve was going (direction, over its last few points), with every point attribute it had there. Free Ends Only leaves out an end another curve carries on from (a fork). Chance keeps some by chance. With Side Points, a few more back along its last stretch (Side From to Side To before the end, each kept by Side Chance), heading out to alternate sides about its normal and marked side 1 (Fan Seeds makes one shorter twig of each). Before Fan Seeds, so each tendril's end grows a fan.",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "freeEnds", label: "Free Ends Only", kind: "boolean", default: true },
      { name: "back", label: "Heading Over (points)", kind: "integer", default: 3, min: 1, max: 20 },
      { name: "chance", label: "Chance", kind: "number", default: 1, min: 0, max: 1, step: 0.05 },
      { name: "sides", label: "Side Points", kind: "integer", default: 0, min: 0, max: 4 },
      { name: "sideFrom", label: "Side From", kind: "number", default: 0.06, min: 0, step: 0.01, length: true },
      { name: "sideTo", label: "Side To", kind: "number", default: 0.26, min: 0, step: 0.01, length: true },
      { name: "sideChance", label: "Side Chance", kind: "number", default: 0.8, min: 0, max: 1, step: 0.05 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const P = g.get("point", "position")?.data;
      if (!P) return empty();
      const N = g.get("point", "normal");
      const curves = str(p, "curves", "");
      const group = curves ? g.get("primitive", curves) : undefined;
      if (curves && !group) throw new Error(`there is no primitive group "${curves}"`);
      const runs: number[][] = [];
      for (let prim = 0; prim < g.primitiveCount; prim++) if (g.kindOf(prim) === "polyline" && !g.primClosed[prim] && (!group || group.data[prim])) runs.push([...g.primitivePoints(prim)]);
      // An end another curve carries on from is a fork, not a free end.
      const keyOf = (q: number) => `${Math.round(P[q * 3]! * 1000)},${Math.round(P[q * 3 + 1]! * 1000)},${Math.round(P[q * 3 + 2]! * 1000)}`;
      const firsts = new Set(runs.filter((r) => r.length).map((r) => keyOf(r[0]!)));
      const freeOnly = bool(p, "freeEnds", true);
      const back = clamp(int(p, "back", 3), 1, 20);
      const chance = num(p, "chance", 1), seed = int(p, "seed", 1);
      const ends: { point: number; dir: V3; side: number }[] = [];
      const sides = clamp(int(p, "sides", 0), 0, 4);
      const sideFrom = Math.max(0, num(p, "sideFrom", 0.06)), sideTo = Math.max(sideFrom, num(p, "sideTo", 0.26)), sideChance = num(p, "sideChance", 0.8);
      const at3 = (q: number): V3 => [P[q * 3]!, P[q * 3 + 1]!, P[q * 3 + 2]!];
      runs.forEach((run, k) => {
        if (run.length < 2) return;
        const last = run[run.length - 1]!, from = run[Math.max(0, run.length - 1 - back)]!;
        if (freeOnly && firsts.has(keyOf(last))) return;
        if (hash(k, seed + 220) >= chance) return;
        const d: V3 = [P[last * 3]! - P[from * 3]!, P[last * 3 + 1]! - P[from * 3 + 1]!, P[last * 3 + 2]! - P[from * 3 + 2]!];
        const l = Math.hypot(d[0], d[1], d[2]);
        if (l > 1e-9) ends.push({ point: last, dir: [d[0] / l, d[1] / l, d[2] / l], side: 0 });
        // Side points: back along the run by distance, each heading out to one side, about the curve's normal there.
        if (!sides) return;
        const along = [0];
        for (let i = run.length - 1; i > 0; i--) {
          const a = at3(run[i]!), b = at3(run[i - 1]!);
          along.push(along[along.length - 1]! + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
        }
        for (let s = 0; s < sides; s++) {
          if (hash(k * 7 + s, seed + 213) >= sideChance) continue;
          const want = sideFrom + (sideTo - sideFrom) * hash(k * 7 + s, seed + 211);
          const i = along.findIndex((x) => x >= want);
          if (i < 1 || i >= run.length - 1) continue;
          const q = run[run.length - 1 - i]!, ahead = at3(run[run.length - i]!), behind = at3(run[run.length - 2 - i]!);
          const t: V3 = [ahead[0] - behind[0], ahead[1] - behind[1], ahead[2] - behind[2]];
          const u: V3 = N && N.size >= 3 ? [N.data[q * N.size]!, N.data[q * N.size + 1]!, N.data[q * N.size + 2]!] : [0, 0, 1];
          // Out to one side: the tangent turned about the normal by about a radian, alternating sides.
          const angle = (s % 2 ? 1 : -1) * (1 + 0.5 * hash(k, seed + 215 + s));
          const c = Math.cos(angle), sn = Math.sin(angle), ud = u[0] * t[0] + u[1] * t[1] + u[2] * t[2];
          const x: V3 = [u[1] * t[2] - u[2] * t[1], u[2] * t[0] - u[0] * t[2], u[0] * t[1] - u[1] * t[0]];
          const r: V3 = [t[0] * c + x[0] * sn + u[0] * ud * (1 - c), t[1] * c + x[1] * sn + u[1] * ud * (1 - c), t[2] * c + x[2] * sn + u[2] * ud * (1 - c)];
          const rl = Math.hypot(r[0], r[1], r[2]);
          if (rl > 1e-9) ends.push({ point: q, dir: [r[0] / rl, r[1] / rl, r[2] / rl], side: 1 });
        }
      });
      const out = new Geometry();
      out.addPoints(ends.flatMap((e) => [P[e.point * 3]!, P[e.point * 3 + 1]!, P[e.point * 3 + 2]!]));
      // Every point attribute the end had, numbers or not (a group stays a group), and its heading.
      for (const [name, a] of g.attributes.point) {
        if (name === "position" || name === "direction" || a.anonymous) continue;
        const t = out.add("point", name, { storage: a.storage, size: a.size, meaning: a.meaning, group: a.group });
        ends.forEach((e, i) => t.data.set(a.data.subarray(e.point * a.size, (e.point + 1) * a.size), i * a.size));
      }
      out.add("point", "direction", { size: 3 }).data.set(ends.flatMap((e) => e.dir));
      if (sides) out.add("point", "side").data.set(ends.map((e) => e.side));
      for (const [name, d] of g.attributes.detail) if (!d.group) out.add("detail", name, { storage: d.storage, size: d.size, meaning: d.meaning }).data.set(d.data);
      return out;
    },
  },
  {
    type: "fanSeeds",
    version: 1,
    label: "Fan Seeds",
    category: "Points",
    inputs: ["Seeds", "Surface"],
    houdini: "Copy to Points of a fan of start points, each turned about the normal (a wrangle)",
    blender: "Instance on Points of a fan, rotated about the normal, realized",
    summary: "Each seed point (with a direction) into a fan of start points ahead of it, opened about the surface's normal there: three, and up to 1 + 4 × Fullness more by chance, each with a direction, a radius (half the seed's, at most Radius, Most), a length (0.07 to 0.27 m by chance, times Length Scale), fan (the seed's number) and the seed's other attributes. The normal is the seed's up, else its normal, else the Surface's field's. For Walk Surface. open-formats' fanSeeds.",
    params: [
      { name: "fullness", label: "Fullness", kind: "number", default: 0.5, min: 0, max: 1, step: 0.05 },
      { name: "spread", label: "Spread (rad)", kind: "number", default: 2.1, min: 0, max: 6.28, step: 0.05 },
      { name: "jitter", label: "Jitter (rad)", kind: "number", default: 0.35, min: 0, max: 3, step: 0.05 },
      { name: "lengthScale", label: "Length Scale", kind: "number", default: 1, min: 0, max: 5, step: 0.05 },
      { name: "maxRadius", label: "Radius, Most", kind: "number", default: 0.0042, min: 0, step: 0.0005, length: true },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      if (!g.pointCount || !g.get("point", "position")) return empty();
      const D = g.get("point", "direction");
      if (!D || D.size < 3) throw new Error("its seeds need a direction: Curve Ends writes one");
      const P = g.get("point", "position")!.data;
      const field = inputs[1] ? volumeOf(inputs[1], "field") : undefined;
      const U = g.get("point", "up") ?? g.get("point", "normal");
      if (!U && !field) throw new Error("opens each fan about the surface's normal: its seeds need up or normal, or wire in a Surface with a field");
      // Each seed's up, and its heading taken into the surface: one along the normal (straight into a wall) would make a
      // fan that never moves.
      const seeds = g.derive();
      const up = seeds.add("point", "up", { size: 3 });
      const dir = seeds.add("point", "direction", { size: 3 });
      for (let i = 0; i < g.pointCount; i++) {
        let u: V3 = U && U.size >= 3 ? [U.data[i * U.size]!, U.data[i * U.size + 1]!, U.data[i * U.size + 2]!] : field!.gradient(P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!);
        const ul = Math.hypot(u[0], u[1], u[2]);
        u = ul > 1e-9 ? [u[0] / ul, u[1] / ul, u[2] / ul] : [0, 0, 1];
        const d: V3 = [D.data[i * D.size]!, D.data[i * D.size + 1]!, D.data[i * D.size + 2]!];
        const k = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
        let t: V3 = [d[0] - u[0] * k, d[1] - u[1] * k, d[2] - u[2] * k];
        let tl = Math.hypot(t[0], t[1], t[2]);
        if (tl < 1e-6) {
          const o: V3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
          t = [u[1] * o[2] - u[2] * o[1], u[2] * o[0] - u[0] * o[2], u[0] * o[1] - u[1] * o[0]];
          tl = Math.hypot(t[0], t[1], t[2]);
        }
        up.data.set(u, i * 3);
        dir.data.set([t[0] / tl, t[1] / tl, t[2] / tl], i * 3);
      }
      const fullness = clamp(num(p, "fullness", 0.5), 0, 1);
      return fanSeeds(seeds, {
        fullness,
        spread: clamp(num(p, "spread", 2.1), 0, 6.3),
        jitter: clamp(num(p, "jitter", 0.35), 0, 3),
        // At most 5 times the growth graph's twig length (0.27 m × 1.4 × 5, 1.9 m).
        lengthScale: clamp(num(p, "lengthScale", 1), 0, 5) * (0.6 + 0.8 * fullness),
        maxRadius: Math.max(0, num(p, "maxRadius", 0.0042)),
        seed: int(p, "seed", 1),
      });
    },
  },
];
