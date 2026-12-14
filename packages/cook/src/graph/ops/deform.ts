// The Deform operators (the editor's category of that name). Part of packages/cook's procedural graphs (graph.ts
// re-exports them; docs/graphs.md).
import { keepPrimitives, growthMask, sweep, displace, Geometry, merge, smoothPoints, transform, settlePoints, volumeOf } from "@open-formats/geo";
import { type GraphOperator } from "../types.ts";
import { num, int, str, bool, clamp, matrix, first } from "../util.ts";

export const DEFORM: GraphOperator[] = [
  {
    type: "displace",
    version: 1,
    label: "Displace",
    category: "Deform",
    inputs: ["Geometry"],
    houdini: "Peak (by an attribute)",
    blender: "Set Position (offset along the normal)",
    summary: "Moves each point along its normal by an attribute times a scale.",
    params: [
      { name: "attribute", label: "Attribute", kind: "string", default: "noise" },
      { name: "scale", label: "Scale", kind: "number", default: 0.2, step: 0.01, length: true },
    ],
    run: (inputs, p) => displace(first(inputs), { attribute: str(p, "attribute", "noise"), scale: num(p, "scale", 0.2) }),
  },
  {
    type: "transform",
    version: 1,
    label: "Transform",
    category: "Deform",
    inputs: ["Geometry"],
    houdini: "Transform",
    blender: "Transform Geometry",
    summary: "Moves, turns and scales the whole geometry; normals and vectors turn with it.",
    params: [
      { name: "x", label: "Move X", kind: "number", default: 0, step: 0.05, length: true },
      { name: "y", label: "Move Y", kind: "number", default: 0, step: 0.05, length: true },
      { name: "z", label: "Move Z", kind: "number", default: 0, step: 0.05, length: true },
      { name: "rx", label: "Turn X", kind: "number", default: 0, step: 1 },
      { name: "ry", label: "Turn Y", kind: "number", default: 0, step: 1 },
      { name: "rz", label: "Turn Z", kind: "number", default: 0, step: 1 },
      { name: "scale", label: "Scale", kind: "number", default: 1, step: 0.05 },
      // Added after the first graphs were saved: 1, their meaning when missing, changes nothing.
      { name: "sx", label: "Scale X", kind: "number", default: 1, step: 0.05 },
      { name: "sy", label: "Scale Y", kind: "number", default: 1, step: 0.05 },
      { name: "sz", label: "Scale Z", kind: "number", default: 1, step: 0.05 },
    ],
    run: (inputs, p) => {
      const s = num(p, "scale", 1);
      return transform(first(inputs), matrix([num(p, "x"), num(p, "y"), num(p, "z")], [num(p, "rx"), num(p, "ry"), num(p, "rz")], [s * num(p, "sx", 1), s * num(p, "sy", 1), s * num(p, "sz", 1)]));
    },
  },
  {
    type: "smooth",
    version: 1,
    label: "Smooth",
    category: "Deform",
    inputs: ["Geometry"],
    houdini: "Smooth",
    blender: "Smooth (Blur Attribute on position)",
    summary: "Relaxes the points toward their neighbours without shrinking the shape (Taubin).",
    params: [
      { name: "iterations", label: "Iterations", kind: "integer", default: 4, min: 0, max: 200 },
      { name: "strength", label: "Strength", kind: "number", default: 0.5, min: 0, max: 1, step: 0.05 },
    ],
    run: (inputs, p) => {
      const lambda = clamp(num(p, "strength", 0.5), 0, 1);
      return smoothPoints(first(inputs), { iterations: clamp(int(p, "iterations", 4), 0, 200), lambda, mu: -(lambda + 0.03) });
    },
  },
  {
    type: "resampleCurves",
    version: 1,
    label: "Resample Curves",
    category: "Deform",
    inputs: ["Curves"],
    houdini: "Resample (with Subdivision Curves)",
    blender: "Resample Curve (after Smooth)",
    summary: "Polylines with their corners rounded (Chaikin, so many times) and then stepped evenly, every point attribute carried along by where each new point falls; other primitives pass through. Before a sweep, so its rings fall evenly. With Curve Attributes, each point also gets curveu (0 at its curve's start, 1 at its end), curvenum (its curve's number, for rand(curvenum, seed): one value per curve) and curvelength (its curve's length).",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "step", label: "Step", kind: "number", default: 0.01, min: 0.001, step: 0.001, length: true },
      { name: "smooth", label: "Round Corners", kind: "integer", default: 2, min: 0, max: 5 },
      { name: "curveAttributes", label: "Curve Attributes", kind: "boolean", default: true },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const P = g.get("point", "position")?.data;
      if (!P) return g;
      const groupName = str(p, "curves", "");
      const group = groupName ? g.get("primitive", groupName) : undefined;
      if (groupName && !group) throw new Error(`there is no primitive group "${groupName}"`);
      const step = Math.max(1e-3, num(p, "step", 0.01));
      const rounds = clamp(int(p, "smooth", 2), 0, 5);
      // Point attributes that are numbers ride along (position among them); groups, strings and integers are left out.
      const CURVE = ["curveu", "curvenum", "curvelength"];
      const carried = [...g.attributes.point].filter(([name, a]) => a.storage === "f32" && !a.group && !CURVE.includes(name));
      const curveu: number[] = [], curvenum: number[] = [], curvelength: number[] = [];
      const out = new Geometry();
      const rows: number[][] = [];
      const runs: number[][] = [];
      const keepPrim = new Set<number>();
      /** Each new curve's old primitive, and whether it closes. */
      const runPrims: number[] = [], runClosed: boolean[] = [];
      for (let prim = 0; prim < g.primitiveCount; prim++) {
        if (g.kindOf(prim) !== "polyline" || (group && !group.data[prim])) {
          keepPrim.add(prim);
          continue;
        }
        // Each point as one row of every carried attribute's numbers.
        let pts = [...g.primitivePoints(prim)].map((q) => carried.flatMap(([, a]) => Array.from(a.data.subarray(q * a.size, q * a.size + a.size))));
        // A closed one is walked round to its start, and its last step (the start again) left off.
        const closed = !!g.primClosed[prim] && pts.length > 2;
        if (closed) pts.push(pts[0]!.slice());
        for (let r = 0; r < rounds && pts.length > 2; r++) {
          const next = [pts[0]!];
          for (let i = 0; i + 1 < pts.length; i++) {
            const x = pts[i]!, y = pts[i + 1]!;
            next.push(x.map((v, c) => 0.75 * v + 0.25 * y[c]!), x.map((v, c) => 0.25 * v + 0.75 * y[c]!));
          }
          next.push(pts[pts.length - 1]!);
          pts = next;
        }
        const posAt = carried.findIndex(([n]) => n === "position");
        const offset = carried.slice(0, posAt).reduce((n, [, a]) => n + a.size, 0);
        const lenOf = (x: number[], y: number[]) => Math.hypot(y[offset]! - x[offset]!, y[offset + 1]! - x[offset + 1]!, y[offset + 2]! - x[offset + 2]!);
        // Lengths along the curve to each point, then each new point where its share of the whole falls.
        const along = [0];
        for (let i = 1; i < pts.length; i++) along.push(along[i - 1]! + lenOf(pts[i - 1]!, pts[i]!));
        const total = along[along.length - 1]!;
        const n = Math.max(2, Math.round(total / step) + 1);
        const run: number[] = [];
        let seg = 0;
        for (let k = 0; k < (closed ? n - 1 : n); k++) {
          const want = (total * k) / (n - 1);
          while (seg < pts.length - 2 && along[seg + 1]! < want) seg++;
          const span = along[seg + 1]! - along[seg]! || 1;
          const t = Math.min(1, Math.max(0, (want - along[seg]!) / span));
          const x = pts[seg]!, y = pts[seg + 1] ?? x;
          run.push(rows.push(x.map((v, c) => v + (y[c]! - v) * t)) - 1);
          curveu.push(n > 1 ? k / (n - 1) : 0);
          curvenum.push(runs.length);
          curvelength.push(total);
        }
        runs.push(run);
        runPrims.push(prim);
        runClosed.push(closed);
      }
      if (!runs.length) return g;
      const keep = keepPrimitives(g, (q) => keepPrim.has(q));
      out.addPoints(new Float32Array(rows.length * 3));
      let col = 0;
      for (const [name, a] of carried) {
        const target = name === "position" ? out.write("point", "position") : out.add("point", name, { size: a.size, meaning: a.meaning });
        rows.forEach((r, i) => {
          for (let c = 0; c < a.size; c++) target.data[i * a.size + c] = r[col + c]!;
        });
        col += a.size;
      }
      if (bool(p, "curveAttributes", true)) {
        out.add("point", "curveu").data.set(curveu);
        out.add("point", "curvenum").data.set(curvenum);
        out.add("point", "curvelength").data.set(curvelength);
      }
      runs.forEach((run, r) => out.addPrimitive("polyline", run, runClosed[r]!));
      // Each curve keeps its primitive's groups and attributes (a sweep after finds it by its group), and the whole its
      // detail attributes (a growth's maxAlong).
      for (const [name, a] of g.attributes.primitive) {
        const t = out.add("primitive", name, { storage: a.storage, size: a.size, meaning: a.meaning, group: a.group });
        runPrims.forEach((prim, r) => {
          for (let c = 0; c < a.size; c++) t.data[r * a.size + c] = a.data[prim * a.size + c]!;
        });
      }
      if (groupName && !g.get("primitive", groupName)) out.add("primitive", groupName, { group: true }).data.fill(1);
      const whole = keep.primitiveCount ? merge([keep, out]) : out;
      for (const [name, d] of g.attributes.detail) if (!whole.get("detail", name)) whole.add("detail", name, { storage: d.storage, size: d.size, meaning: d.meaning, group: d.group }).data.set(d.data);
      return whole;
    },
  },
  {
    type: "growthMask",
    version: 1,
    label: "Growth Mask",
    category: "Deform",
    inputs: ["Curves"],
    houdini: "Carve by an age attribute (a growth's frame), with pscale thinned at the front",
    blender: "Trim Curve by a factor, with the radius thinned toward the end",
    summary: "A growth at a moment: each curve cut where its age passes Grown (a share of the whole age), its radius thinned toward that front. Animate Grown from 0 to 1 and it grows.",
    params: [
      { name: "grown", label: "Grown", kind: "number", default: 1, min: 0, max: 1, step: 0.01 },
      { name: "along", label: "Age Attribute", kind: "string", default: "along" },
      { name: "maxAlong", label: "Whole Age", kind: "number", default: 0, min: 0, step: 0.01, length: true },
      { name: "front", label: "Front", kind: "number", default: 0.12, min: 0, step: 0.01, length: true },
      { name: "radius", label: "Radius Attribute", kind: "string", default: "radius" },
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
    ],
    run: (inputs, p) => {
      const curves = str(p, "curves", "");
      // A whole age of 0 is the network's own (its detail maxAlong); a length keeps that much of each root's run.
      const whole = num(p, "maxAlong", 0);
      return growthMask(first(inputs), { ...(whole > 0 ? { maxAlong: whole } : {}), grown: clamp(num(p, "grown", 1), 0, 1), along: str(p, "along", "along") || "along", front: num(p, "front", 0.12), radius: str(p, "radius", "radius") || "radius", ...(curves ? { curves } : {}) });
    },
  },
  {
    type: "settleOntoField",
    version: 1,
    label: "Settle onto Field",
    category: "Deform",
    inputs: ["Geometry", "Surface"],
    houdini: "Ray (minimum distance) onto a surface, or a VDB's gradient stepped down in a wrangle",
    blender: "Geometry Proximity into Set Position, along the field's normal",
    summary: "Each point stepped down a field's gradient until it stands Height off the surface the field was made of (the Surface input's field, else the geometry's own), and its normal taken from the field there. Skin from Triangles lays its skin a little off what it wraps (about three quarters of a voxel); settled to a few millimetres, what grows over it lies on the walls rather than floating over them.",
    params: [
      { name: "height", label: "Height", kind: "number", default: 0.002, step: 0.001, length: true },
      { name: "steps", label: "Steps", kind: "integer", default: 4, min: 1, max: 12 },
      { name: "normals", label: "Normals from the Field", kind: "boolean", default: true },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const source = inputs[1] ?? g;
      const field = volumeOf(source, "field");
      if (!field) throw new Error("settles onto a field: wire in Skin from Triangles' output (or anything carrying its field)");
      if (!g.get("point", "position")) return g;
      const out = settlePoints(g, field, { iso: num(p, "height", 0.002), steps: clamp(int(p, "steps", 4), 1, 12) });
      if (bool(p, "normals", true)) {
        const P = out.get("point", "position")!.data;
        const N = out.get("point", "normal") ? out.write("point", "normal") : out.add("point", "normal", { size: 3, meaning: "normal" } as never);
        for (let i = 0; i < out.pointCount; i++) {
          const n = field.gradient(P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!);
          const l = Math.hypot(n[0], n[1], n[2]);
          if (l > 1e-9) N.data.set([n[0] / l, n[1] / l, n[2] / l], i * 3);
        }
      }
      return out;
    },
  },
  {
    type: "extendCurves",
    version: 1,
    label: "Extend Curves",
    category: "Deform",
    inputs: ["Curves"],
    houdini: "PolyExtend (the end drawn on along its tangent)",
    blender: "Extend the last control point (a Curve's end extended)",
    summary: "Each polyline's end (or start, or both) drawn on along the way it was heading, Length further (or an attribute at that end times Length: a strand rounded off over its own radius) in steps of Step, the new points carrying that end's attributes; every point of the curve gets fromEnd and fromStart, its distance along the curve to the new end and from the new start. Round a curve off over them: a twig's bulb is a ball whose far side is the end (radius = r × sqrt(1 − ((fromEnd − r) / r)²)), not a swelling cut off by the cap; a branch's start closed where it forks, so no open ring shows beside its parent. fromEnd and fromStart are point attributes: curves sharing points (a network's runs at their forks) share them, the last curve's winning; Resample Curves first gives each curve its own points.",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "length", label: "Length", kind: "number", default: 0.01, min: 0, step: 0.001, length: true },
      { name: "step", label: "Step", kind: "number", default: 0.0015, min: 0.0002, step: 0.0005, length: true },
      { name: "ends", label: "Ends", kind: "choice", default: "end", choices: ["end", "start", "both"] },
      { name: "lengthBy", label: "Length by Attribute", kind: "string", default: "" },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const P = g.get("point", "position")?.data;
      if (!P) return g;
      const groupName = str(p, "curves", "");
      const group = groupName ? g.get("primitive", groupName) : undefined;
      if (groupName && !group) throw new Error(`there is no primitive group "${groupName}"`);
      const length = Math.max(0, num(p, "length", 0.01));
      const step = Math.max(2e-4, num(p, "step", 0.0015));
      const ends = str(p, "ends", "end");
      const byName = str(p, "lengthBy", "");
      const by = byName ? g.get("point", byName) : undefined;
      if (byName && !by) throw new Error(`there is no point attribute "${byName}"`);
      // How far a curve is drawn on past one of its ends (that end's point): Length, or its attribute times Length.
      const lengthAt = (q: number) => (by ? Math.max(0, by.data[q * by.size]!) * length : length);
      const stepsFor = (L: number) => (L > 0 ? Math.min(64, Math.max(1, Math.round(L / step))) : 0);
      // Every polyline's runs, and the points added at each end: drawn on from the end point, heading away from its
      // neighbour (at the start, back the way the curve came).
      const runs: { prim: number; pts: number[]; before: number[]; after: number[] }[] = [];
      for (let prim = 0; prim < g.primitiveCount; prim++) if (g.kindOf(prim) === "polyline" && !g.primClosed[prim] && (!group || group.data[prim])) runs.push({ prim, pts: [...g.primitivePoints(prim)], before: [], after: [] });
      const added: number[] = [];
      const from: number[] = [];
      const grow = (b: number, a: number): number[] => {
        const d = [P[b * 3]! - P[a * 3]!, P[b * 3 + 1]! - P[a * 3 + 1]!, P[b * 3 + 2]! - P[a * 3 + 2]!];
        const l = Math.hypot(d[0]!, d[1]!, d[2]!);
        const L = lengthAt(b);
        const n = stepsFor(L);
        if (l < 1e-9 || !n) return [];
        const made: number[] = [];
        for (let k = 1; k <= n; k++) {
          const t = (L * k) / n / l;
          made.push(added.length / 3);
          added.push(P[b * 3]! + d[0]! * t, P[b * 3 + 1]! + d[1]! * t, P[b * 3 + 2]! + d[2]! * t);
          from.push(b);
        }
        return made;
      };
      for (const r of runs) {
        if (r.pts.length < 2) continue;
        const m = r.pts.length;
        if (ends !== "start") r.after = grow(r.pts[m - 1]!, r.pts[m - 2]!);
        // Added outward from the start, so laid in reverse ahead of it.
        if (ends !== "end") r.before = grow(r.pts[0]!, r.pts[1]!).reverse();
      }
      // A new geometry of the old points and the added ones (each carrying its curve's last point's attributes), the
      // curves drawn through them.
      const out = g.derive();
      const first0 = out.pointCount;
      if (added.length) {
        out.addPoints(added);
        for (const [name, a] of out.attributes.point) {
          if (name === "position") continue;
          const w = out.write("point", name);
          from.forEach((q, i) => w.data.set(a.data.subarray(q * a.size, (q + 1) * a.size), (first0 + i) * a.size));
        }
      }
      // The curves again, extended: each polyline rebuilt with its new points (other primitives as they were).
      const rebuilt = new Geometry();
      rebuilt.addPoints(out.get("point", "position")!.data);
      // Every attribute with its string table (a name's index means nothing in another table), and the fields and packed
      // geometry the volume and packed primitives point into.
      const copy = (domain: "point" | "detail" | "primitive" | "vertex", name: string, a: NonNullable<ReturnType<Geometry["get"]>>) => {
        const t = rebuilt.add(domain, name, { storage: a.storage, size: a.size, meaning: a.meaning, group: a.group, anonymous: a.anonymous });
        if (a.strings) t.strings = a.strings.slice();
        return t;
      };
      for (const [name, a] of out.attributes.point) if (name !== "position") copy("point", name, a).data.set(a.data);
      for (const [name, d] of out.attributes.detail) copy("detail", name, d).data.set(d.data);
      rebuilt.volumes = g.volumes;
      rebuilt.packed = g.packed;
      const extendedOf = new Map<number, number[]>();
      for (const r of runs) if (r.before.length || r.after.length) extendedOf.set(r.prim, [...r.before.map((k) => first0 + k), ...r.pts, ...r.after.map((k) => first0 + k)]);
      // In batches of one kind and closure, in order (one at a time regrew every array per primitive: a 140,000-face skin
      // ran out of memory).
      const primOf: number[] = [];
      let batch: number[][] = [];
      let batchKind = g.primitiveCount ? g.kindOf(0) : "polygon";
      let batchClosed = !!g.primClosed[0];
      const flush = () => {
        if (batch.length) rebuilt.addPrimitives(batchKind, batch, batchClosed);
        batch = [];
      };
      for (let prim = 0; prim < g.primitiveCount; prim++) {
        const kind = g.kindOf(prim), closed = !!g.primClosed[prim];
        if (kind !== batchKind || closed !== batchClosed) {
          flush();
          batchKind = kind;
          batchClosed = closed;
        }
        primOf.push(prim);
        batch.push(extendedOf.get(prim) ?? [...g.primitivePoints(prim)]);
      }
      flush();
      for (const [name, a] of g.attributes.primitive) {
        const t = copy("primitive", name, a);
        primOf.forEach((q, i) => t.data.set(a.data.subarray(q * a.size, (q + 1) * a.size), i * a.size));
      }
      // Vertex attributes (UVs and the like): a primitive's own vertices in order, the vertices drawn on before and after
      // an extended curve taking its first and last vertex's values.
      const beforeOf = new Map(runs.map((r) => [r.prim, r.before.length]));
      for (const [name, a] of g.attributes.vertex) {
        const t = copy("vertex", name, a);
        primOf.forEach((q, i) => {
          const from = g.primStart[q]!, n = g.primStart[q + 1]! - from;
          const to = rebuilt.primStart[i]!, m = rebuilt.primStart[i + 1]! - to;
          const lead = beforeOf.get(q) ?? 0;
          for (let k = 0; k < m; k++) {
            const src = from + Math.min(n - 1, Math.max(0, k - lead));
            t.data.set(a.data.subarray(src * a.size, (src + 1) * a.size), (to + k) * a.size);
          }
        });
      }
      // fromEnd and fromStart: each curve's points' distance along it to its end and from its start.
      const F = rebuilt.add("point", "fromEnd");
      const S = rebuilt.add("point", "fromStart");
      const RP = rebuilt.get("point", "position")!.data;
      const gap = (u: number, v: number) => Math.hypot(RP[u * 3]! - RP[v * 3]!, RP[u * 3 + 1]! - RP[v * 3 + 1]!, RP[u * 3 + 2]! - RP[v * 3 + 2]!);
      for (let prim = 0; prim < rebuilt.primitiveCount; prim++) {
        if (rebuilt.kindOf(prim) !== "polyline") continue;
        const pts = [...rebuilt.primitivePoints(prim)];
        let acc = 0;
        F.data[pts[pts.length - 1]!] = 0;
        for (let i = pts.length - 2; i >= 0; i--) F.data[pts[i]!] = acc += gap(pts[i]!, pts[i + 1]!);
        acc = 0;
        S.data[pts[0]!] = 0;
        for (let i = 1; i < pts.length; i++) S.data[pts[i]!] = acc += gap(pts[i]!, pts[i - 1]!);
      }
      return rebuilt;
    },
  },
];
