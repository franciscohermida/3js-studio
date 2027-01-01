// The Attributes operators (the editor's category of that name). Part of packages/cook's procedural graphs (graph.ts
// re-exports them; docs/graphs.md).
import { type Value } from "@3js-studio/scene";
import { attributeNamed, compileExpression } from "../../expression.ts";
import { deleteAttributes, groupBy, promoteAttribute, renameAttribute, type Comparison, type Domain, beadCurves, veinWeb, visibleFrom, networkRadius, geodesicDistance, attributeNoise, attributeRandomize, Geometry, PointGrid, volumeOf, attributeTransfer, withNormals, type Meaning } from "@open-formats/geo";
import { type GraphOperator } from "../types.ts";
import { num, int, str, bool, clamp, bounds, splitTopLevel, first } from "../util.ts";

export const ATTRIBUTES: GraphOperator[] = [
  {
    type: "noise",
    version: 1,
    label: "Attribute Noise",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Attribute Noise",
    blender: "Noise Texture → Store Named Attribute",
    summary: "A point attribute from fractal noise in space, repeatable by its seed.",
    params: [
      { name: "attribute", label: "Attribute", kind: "string", default: "noise" },
      { name: "amplitude", label: "Amplitude", kind: "number", default: 1, step: 0.05 },
      { name: "offset", label: "Offset", kind: "number", default: 0, step: 0.05 },
      { name: "size", label: "Size", kind: "number", default: 1, min: 0.001, step: 0.05, length: true },
      { name: "octaves", label: "Octaves", kind: "integer", default: 3, min: 1, max: 8 },
      { name: "ridged", label: "Ridged", kind: "boolean", default: false },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) =>
      attributeNoise(first(inputs), {
        attribute: str(p, "attribute", "noise"),
        amplitude: num(p, "amplitude", 1),
        offset: num(p, "offset", 0),
        size: num(p, "size", 1),
        octaves: int(p, "octaves", 3),
        ridged: bool(p, "ridged"),
        seed: int(p, "seed", 1),
      }),
  },
  {
    type: "randomize",
    version: 1,
    label: "Attribute Randomize",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Attribute Randomize",
    blender: "Random Value → Store Named Attribute",
    summary: "A point attribute of a random value between two, the same for a point each time.",
    params: [
      { name: "attribute", label: "Attribute", kind: "string", default: "scale" },
      { name: "min", label: "Min.", kind: "number", default: 0.5, step: 0.05 },
      { name: "max", label: "Max.", kind: "number", default: 1, step: 0.05 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) => attributeRandomize(first(inputs), { attribute: str(p, "attribute", "scale"), min: num(p, "min", 0.5), max: num(p, "max", 1), seed: int(p, "seed", 1) }),
  },
  {
    type: "geodesicDistance",
    version: 1,
    label: "Geodesic Distance",
    category: "Attributes",
    inputs: ["Surface", "From"],
    houdini: "Find Shortest Path's distance (a geodesic from start points)",
    blender: "Shortest Edge Paths' Total Cost",
    summary: "How far each point is from the nearest start, along the surface, never through it: from the From input's points (each at the surface point nearest it) or from a point group. A cost attribute makes some ground slower to cross. Writes distance, and nearest (the start each point is closest to).",
    params: [
      { name: "group", label: "From Group", kind: "string", default: "" },
      { name: "maxDist", label: "Stop Past", kind: "number", default: 0, min: 0, step: 0.1, length: true },
      { name: "rings", label: "Rings", kind: "integer", default: 2, min: 1, max: 3 },
      { name: "cost", label: "Cost Attribute", kind: "string", default: "" },
      { name: "start", label: "Start Attribute", kind: "string", default: "" },
      { name: "attribute", label: "Attribute", kind: "string", default: "distance" },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      if (!g.pointCount) return g;
      const P = g.get("point", "position")?.data;
      if (!P) throw new Error("has no points with a position to measure over");
      // The From input's points, each the surface point nearest it: looked up in a grid, rings wider until one is found.
      const starts: number[] = [];
      const from = inputs[1];
      const F = from?.get("point", "position")?.data;
      if (F && from!.pointCount) {
        const span = Math.max(bounds(g).size, 1e-3);
        const cell = Math.max(span / 64, 1e-3);
        const grid = new PointGrid(P, cell, Array.from({ length: g.pointCount }, (_, i) => i));
        for (let i = 0; i < from!.pointCount; i++) {
          let best = -1;
          // Rings out to 8 cells; a point farther from the surface than that is looked for in every point once (a ring
          // search grows as its radius cubed: a guide 10 m off took over a minute).
          for (let r = cell; best < 0 && r <= cell * 8; r *= 2) best = grid.nearest(F[i * 3]!, F[i * 3 + 1]!, F[i * 3 + 2]!, r);
          if (best < 0) {
            let d = Infinity;
            for (let q = 0; q < g.pointCount; q++) {
              const e = (P[q * 3]! - F[i * 3]!) ** 2 + (P[q * 3 + 1]! - F[i * 3 + 1]!) ** 2 + (P[q * 3 + 2]! - F[i * 3 + 2]!) ** 2;
              if (e < d) (d = e), (best = q);
            }
          }
          if (best >= 0) starts.push(best);
        }
      }
      const group = str(p, "group", "");
      if (!starts.length && !group) throw new Error("starts from nothing: wire points into From, or name a point group");
      const maxDist = num(p, "maxDist", 0);
      const cost = str(p, "cost", "");
      return geodesicDistance(g, { from: starts.length ? starts : group, ...(maxDist > 0 ? { maxDist } : {}), rings: clamp(int(p, "rings", 2), 1, 3), ...(cost ? { cost } : {}), ...(str(p, "start", "") ? { start: str(p, "start", "") } : {}), attribute: str(p, "attribute", "distance") || "distance" });
    },
  },
  {
    type: "attributeMath",
    version: 1,
    expressions: ["expression"],
    label: "Attribute Math",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Attribute Wrangle (one line of arithmetic)",
    blender: "Math nodes into Store Named Attribute",
    summary: "A point attribute from an expression of the others: max(0.04, exp(1.05 * wander) * (1 - 0.5 * crease)), distance < 0.3, normal.z > 0.6 ? 2 : 1. Names are point attributes (P and N stand for position and normal, read or written; .x .y .z for a component), with ptnum, npoints, pi, the usual operators and min, max, clamp, abs, exp, log, pow, sqrt, sin, cos, length(P) or length(x, y, z), lerp, fit, smoothstep, and rand(x, seed), noise(x, y, z, seed), fbm(x, y, z, octaves, seed) for randomness. Several expressions split by commas write a vector (P.x - centre.x, P.y - centre.y, P.z - centre.z), and an attribute named with a component (motion.w, motion[3]) writes only that part of it, made with Size parts when it isn't there yet. As a group, a point is in it where the value isn't 0.",
    params: [
      { name: "attribute", label: "Attribute", kind: "string", default: "value" },
      { name: "expression", label: "Expression", kind: "string", default: "0" },
      { name: "group", label: "As a Group", kind: "boolean", default: false },
      { name: "size", label: "Size", kind: "integer", default: 1, min: 1, max: 4 },
      // Houdini's Type Info: what a space change does to it. A game cook turns a point by the whole matrix, a vector by
      // its rotation and scale, a normal by the inverse transpose, and leaves a value alone (a growth's offset attribute, a
      // vector left as a value, reached a game in Max's axes, and its lash pulled each ring off its centre line).
      { name: "type", label: "Type", kind: "choice", default: "keep", choices: ["keep", "value", "point", "vector", "normal", "color"] },
    ],
    run: (inputs, p, env) => {
      const g = first(inputs).derive();
      const parts = splitTopLevel(str(p, "expression", "0")).map((text) => compileExpression(text));
      const reads = [...new Set(parts.flatMap((c) => c.reads))];
      // A name is a point attribute, else a detail attribute (one value for all), else one of the graph's settings.
      const attrs = new Map(reads.flatMap((name) => (g.get("point", name) ? [[name, g.get("point", name)!] as const] : [])));
      const detail = new Map(reads.flatMap((name) => (!attrs.has(name) && g.get("detail", name) ? [[name, g.get("detail", name)!] as const] : [])));
      for (const name of reads) if (!attrs.has(name) && !detail.has(name) && env.settings[name] === undefined) throw new Error(`there is no point or detail attribute, nor setting, "${name}"`);
      const asGroup = bool(p, "group");
      // "motion.w" or "motion[3]": one component of a vector attribute.
      const target = /^(.+?)(?:\.([xyzwrgb])|\[(\d)\])$/.exec(str(p, "attribute", "value") || "value");
      const written = target ? target[1]! : str(p, "attribute", "value") || "value";
      // P and N are the position and the normal; a group of that name is one of its own.
      const name = asGroup ? written : attributeNamed(written);
      const place = name === "position" || name === "normal";
      const component = target ? (target[2] ? ({ x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2 } as Record<string, number>)[target[2]]! : Number(target[3])) : 0;
      const had = g.get("point", name);
      const size = target ? Math.max(place ? 3 : (had?.size ?? 0), int(p, "size", 1), component + parts.length) : Math.max(parts.length, asGroup ? 1 : int(p, "size", 1));
      if (asGroup && parts.length > 1) throw new Error("a group takes one expression");
      if (asGroup && target) throw new Error(`a group is a whole attribute: name it without ".${target[2] ?? target[3]}"`);
      if (place && asGroup) throw new Error(`"${name}" is what the points have already: name the group something else`);
      if (place && size !== 3) throw new Error(`the ${name} has 3 parts: give three expressions split by commas, or write one part (${name}.z)`);
      if (size > 4) throw new Error(`"${name}" would have ${size} parts; 4 at most`);
      const out = asGroup
        ? g.add("point", name, { group: true })
        : had && had.storage === "f32" && !had.group && had.size === size
          ? g.write("point", name)
          : (() => {
              const made = g.add("point", name, { size });
              // A component written into an attribute made larger keeps the parts it had.
              if (target && had && had.storage === "f32") for (let i = 0; i < g.pointCount; i++) for (let c = 0; c < had.size; c++) made.data[i * size + c] = had.data[i * had.size + c]!;
              return made;
            })();
      const scope = {
        ptnum: 0,
        npoints: g.pointCount,
        attribute: (n: string, c: number) => {
          const a = attrs.get(n);
          if (a) return c < a.size ? a.data[scope.ptnum * a.size + c] : undefined;
          const d = detail.get(n);
          if (d) return c < d.size ? d.data[c] : undefined;
          return c === 0 ? env.settings[n] : undefined;
        },
      };
      for (let i = 0; i < g.pointCount; i++) {
        scope.ptnum = i;
        if (asGroup) out.data[i] = parts[0]!.run(scope) ? 1 : 0;
        else for (let c = 0; c < parts.length; c++) out.data[i * size + component + c] = parts[c]!.run(scope);
      }
      // "keep": as it was, or as its name says (position, normal, velocity…), else a value.
      const type = str(p, "type", "keep");
      if (type !== "keep" && !asGroup) {
        if ((type === "point" || type === "vector" || type === "normal") && size !== 3) throw new Error(`a ${type} has 3 parts; "${name}" has ${size}`);
        out.meaning = type as Meaning;
      }
      return g;
    },
  },
  {
    type: "attributeTransfer",
    version: 2,
    label: "Attribute Transfer",
    category: "Attributes",
    inputs: ["Geometry", "From"],
    houdini: "Attribute Transfer",
    blender: "Sample Nearest, then Sample Index into Store Named Attribute",
    summary: "Point attributes copied from the From input's nearest point within a distance (names, or * for all), or blended from its k nearest; each point first settled onto From's field when asked (a body under a thin wall takes from the face it lies on, not the far one); a point with none that near takes the Default. open-formats' attributeTransfer.",
    params: [
      { name: "attributes", label: "Attributes", kind: "string", default: "*" },
      { name: "distance", label: "Within", kind: "number", default: 0.1, min: 0.001, step: 0.01, length: true },
      { name: "k", label: "Blend Nearest", kind: "integer", default: 1, min: 1, max: 16 },
      { name: "settle", label: "Settle onto Its Field", kind: "boolean", default: false },
      { name: "steps", label: "Settling Steps", kind: "integer", default: 3, min: 1, max: 12 },
      { name: "fallbackDistance", label: "Else Within, Unsettled", kind: "number", default: 0, min: 0, step: 0.05, length: true },
      { name: "cell", label: "Look Up per Cell", kind: "number", default: 0, min: 0, step: 0.005, length: true },
      { name: "fallback", label: "Default", kind: "number", default: 0, step: 0.1 },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const from = inputs[1];
      if (!from) throw new Error("copies from the From input: wire a geometry into it");
      // Nothing to copy to, or from: what came in goes on.
      if (!g.get("point", "position") || !from.get("point", "position") || !g.pointCount || !from.pointCount) return g;
      const wanted = str(p, "attributes", "*").split(/[\s,]+/).filter(Boolean);
      // "*" is every number attribute From has: not its groups, whole numbers or strings, which would overwrite the
      // target's own of the same name (a skin's band groups).
      const all = [...from.attributes.point].filter(([n, a]) => n !== "position" && a.storage === "f32" && !a.group && !a.anonymous).map(([n]) => n);
      const settle = bool(p, "settle");
      if (settle && !volumeOf(from, "field")) throw new Error("settles onto From's field, and From carries none (Skin from Triangles hands one on)");
      const cell = num(p, "cell", 0);
      return attributeTransfer(g, from, {
        attributes: wanted.includes("*") ? all : wanted,
        // Within at most 10 (a blend gathers and sorts every point within it, for each point).
        maxDistance: clamp(num(p, "distance", 0.1), 1e-3, 10),
        ...(num(p, "fallbackDistance", 0) > 0 ? { fallbackDistance: clamp(num(p, "fallbackDistance", 0), 0, 10) } : {}),
        k: clamp(int(p, "k", 1), 1, 16),
        ...(settle ? { settle: true, steps: clamp(int(p, "steps", 3), 1, 12) } : {}),
        ...(cell > 0 ? { cell } : {}),
        missing: num(p, "fallback", 0),
      });
    },
  },
  {
    type: "networkRadius",
    version: 1,
    label: "Network Radius",
    category: "Attributes",
    inputs: ["Network"],
    houdini: "Attribute Wrangle on flow (the pipe model's width)",
    blender: "Set Curve Radius from a flow attribute",
    summary: "Each network point's radius by the pipe model (thicker where more tips lie beyond), swollen near the root and thinning to the tips, times a thickness: a growth's.",
    params: [
      { name: "thickness", label: "Thickness", kind: "number", default: 1, min: 0, step: 0.05 },
      { name: "prefix", label: "Prefix", kind: "string", default: "" },
      { name: "attribute", label: "Attribute", kind: "string", default: "radius" },
    ],
    run: (inputs, p) => {
      const prefix = str(p, "prefix", "");
      return networkRadius(first(inputs), { thickness: num(p, "thickness", 1), attribute: str(p, "attribute", "radius") || "radius", ...(prefix ? { prefix } : {}) });
    },
  },
  {
    type: "beadCurves",
    version: 1,
    label: "Bead Curves",
    category: "Attributes",
    inputs: ["Curves"],
    houdini: "Attribute Wrangle swelling pscale along a curve",
    blender: "Set Curve Radius from a float curve along the spline",
    summary: "Beads in a strand's own width, as marbles under a stocking: each curve's radius swelled round a few centres into a round profile, wider than the strand there; a bead attribute says how much each point is one.",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "radius", label: "Radius Attribute", kind: "string", default: "radius" },
      { name: "perMetre", label: "Beads a Metre", kind: "number", default: 2.5, min: 0, step: 0.1 },
      { name: "spanFrom", label: "From (share)", kind: "number", default: 0.12, min: 0, max: 1, step: 0.01 },
      { name: "spanTo", label: "To (share)", kind: "number", default: 0.88, min: 0, max: 1, step: 0.01 },
      { name: "widerFrom", label: "Wider From", kind: "number", default: 0.7, min: 0, step: 0.05 },
      { name: "widerTo", label: "Wider To", kind: "number", default: 1.5, min: 0, step: 0.05 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
      { name: "bead", label: "Bead Attribute", kind: "string", default: "bead" },
      // Soft: (1 − x²)² over 1.4 half-lengths, so a bead swells out of its strand; round,
      // a half circle, met the strand with a step (a cuff).
      { name: "profile", label: "Profile", kind: "choice", default: "round", choices: ["round", "soft"] },
      // Twig: a twig's placement on its capillaries (by the primitive `key` Walk Surface writes, its own seeds, span
      // 0.15 to 0.85, 1.3 to 2.5 times wider): Span and Wider are the tendrils' then, and these left as they are.
      { name: "placement", label: "Placement", kind: "choice", default: "tendril", choices: ["tendril", "twig"] },
    ],
    run: (inputs, p) => {
      const curves = str(p, "curves", "");
      return beadCurves(first(inputs), { radius: str(p, "radius", "radius") || "radius", perMetre: num(p, "perMetre", 2.5), span: [num(p, "spanFrom", 0.12), num(p, "spanTo", 0.88)], wider: [num(p, "widerFrom", 0.7), num(p, "widerTo", 1.5)], seed: int(p, "seed", 1), bead: str(p, "bead", "bead") || "bead", profile: str(p, "profile", "round") === "soft" ? "soft" : "round", ...(str(p, "placement", "tendril") === "twig" ? { placement: "twig" as const, span: undefined, wider: undefined } : {}), ...(curves ? { curves } : {}) });
    },
  },
  {
    type: "veinWeb",
    version: 1,
    label: "Vein Web",
    category: "Attributes",
    inputs: ["Surface"],
    houdini: "Attribute Noise (ridged), remapped",
    blender: "Voronoi or ridged Noise Texture into a Color Ramp",
    summary: "A web of veins over a skin as a point attribute (0 between, 1 on a vein): a ridged noise's crests, for a material to darken.",
    params: [
      { name: "attribute", label: "Attribute", kind: "string", default: "vein" },
      { name: "scale", label: "Scale", kind: "number", default: 24, min: 0.1, step: 0.5 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) => veinWeb(first(inputs), { attribute: str(p, "attribute", "vein") || "vein", scale: num(p, "scale", 24), seed: int(p, "seed", 1) }),
  },
  {
    type: "visibleFrom",
    version: 1,
    label: "Visible From",
    category: "Attributes",
    inputs: ["Geometry", "Against", "From"],
    houdini: "Ray (or an intersect() wrangle) toward a viewpoint, into a group",
    blender: "Raycast toward a point, its Is Hit into a selection",
    summary: "A point group of the points seen from the From input's first point: facing it, and with nothing of the Against input in the way of a ray to it. A growth's \"only where seen\".",
    params: [
      { name: "group", label: "Group Written", kind: "string", default: "seen" },
      { name: "facing", label: "Facing At Least", kind: "number", default: 0.05, min: -1, max: 1, step: 0.01 },
      { name: "offset", label: "Ray Starts Off", kind: "number", default: 0.04, min: 0, step: 0.005, length: true },
      { name: "margin", label: "Stops Short By", kind: "number", default: 0.08, min: 0, step: 0.01, length: true },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const F = inputs[2]?.get("point", "position")?.data;
      if (!F || !inputs[2]?.pointCount) throw new Error("sees from nothing: wire a point (a Guide) into From");
      return visibleFrom(g, { from: [F[0]!, F[1]!, F[2]!], against: inputs[1] ?? g, group: str(p, "group", "seen") || "seen", facing: num(p, "facing", 0.05), offset: num(p, "offset", 0.04), margin: num(p, "margin", 0.08) });
    },
  },
  {
    type: "group",
    version: 1,
    label: "Group",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Group Create (and Group by Range)",
    blender: "Compare into Store Named Attribute (a selection)",
    summary: "A group of the points or primitives a pattern picks, or whose attribute compares with a value, or both; joined with a group of that name already there.",
    params: [
      { name: "name", label: "Group", kind: "string", default: "group1" },
      { name: "domain", label: "Of", kind: "choice", default: "point", choices: ["point", "primitive", "vertex"] },
      { name: "pattern", label: "Pattern", kind: "string", default: "" },
      { name: "attribute", label: "Attribute", kind: "string", default: "" },
      { name: "compare", label: "Compare", kind: "choice", default: ">", choices: ["<", "<=", "==", "!=", ">=", ">"] },
      { name: "value", label: "Value", kind: "number", default: 0, step: 0.01 },
      { name: "combine", label: "With One There", kind: "choice", default: "replace", choices: ["replace", "union", "intersect", "subtract"] },
    ],
    run: (inputs, p) => {
      const pattern = str(p, "pattern", ""), attribute = str(p, "attribute", "");
      return groupBy(first(inputs), {
        name: str(p, "name", "group1") || "group1",
        domain: str(p, "domain", "point") as Domain,
        ...(pattern ? { pattern } : {}),
        ...(attribute ? { attribute, compare: str(p, "compare", ">") as Comparison, value: num(p, "value", 0) } : {}),
        combine: str(p, "combine", "replace") as "replace",
      });
    },
  },
  {
    type: "attributePromote",
    version: 1,
    label: "Attribute Promote",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Attribute Promote",
    blender: "Capture Attribute on another domain (Evaluate on Domain)",
    summary: "An attribute moved to another domain (points to primitives, primitives to detail…), its values gathered by a mean, sum, least, most or the first. Numbers are averaged unless told otherwise. Whole numbers, ids, groups and words take the first on Auto and on Mean, to any domain: a mean of material ids 3 and 8 is no id, and Mean is what every node placed before 2026-11-19 holds, when it meant the first for them (geo honours a named gathering for every kind of value since 0.3.10). Sum, Least and Most are sent as picked.",
    params: [
      { name: "name", label: "Attribute", kind: "string", default: "" },
      { name: "from", label: "From", kind: "choice", default: "point", choices: ["point", "vertex", "primitive", "detail"] },
      { name: "to", label: "To", kind: "choice", default: "detail", choices: ["point", "vertex", "primitive", "detail"] },
      { name: "reduce", label: "Gathered By", kind: "choice", default: "auto", choices: ["auto", "mean", "sum", "min", "max", "first"] },
      { name: "as", label: "New Name", kind: "string", default: "" },
      { name: "keep", label: "Keep the Original", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const as = str(p, "as", "");
      const g = first(inputs);
      const name = str(p, "name", "");
      const from = str(p, "from", "point") as Domain;
      const picked = str(p, "reduce", "auto");
      // Auto and Mean are one thing: an average for numbers, the first for the rest. A node can't tell a Mean that was
      // picked from the one every node was made holding, and geo's own unasked choice differs by where it promotes to.
      const reduce = picked === "auto" || picked === "mean" ? (g.get(from, name)?.storage === "f32" ? "mean" : "first") : picked;
      return promoteAttribute(g, { name, from, to: str(p, "to", "detail") as Domain, reduce: reduce as "mean", keep: bool(p, "keep"), ...(as ? { as } : {}) });
    },
  },
  {
    type: "attributeRename",
    version: 1,
    label: "Attribute Rename",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Attribute Rename",
    blender: "Store Named Attribute under another name, then Remove Named Attribute",
    summary: "An attribute given another name: how a graph hands its own words to what reads it (a material's names, a game's).",
    params: [
      { name: "domain", label: "On", kind: "choice", default: "point", choices: ["point", "vertex", "primitive", "detail"] },
      { name: "from", label: "From", kind: "string", default: "" },
      { name: "to", label: "To", kind: "string", default: "" },
    ],
    run: (inputs, p) => renameAttribute(first(inputs), str(p, "domain", "point") as Domain, str(p, "from", ""), str(p, "to", "") || str(p, "from", "")),
  },
  {
    type: "colorRamp",
    version: 1,
    label: "Color Ramp",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Color (Ramp from Attribute)",
    blender: "Map Range → Color Ramp → Store Named Attribute",
    summary:
      "A number attribute through colour stops into a colour attribute (`color` by default, the vertex colour a material reads): an age from heart to tip, a height, a distance. Each stop is a colour or \"=name\", one of the graph's colour settings, so a palette lives in the graph.",
    params: [
      { name: "domain", label: "On", kind: "choice", default: "point", choices: ["point", "vertex", "primitive"] },
      { name: "attribute", label: "Attribute", kind: "string", default: "" },
      { name: "from", label: "From", kind: "number", default: 0, step: 0.05 },
      { name: "to", label: "To", kind: "number", default: 1, step: 0.05 },
      { name: "stops", label: "Stops", kind: "json", default: [{ at: 0, color: "#2a1d14" }, { at: 1, color: "#d8c27a" }] },
      { name: "output", label: "Into", kind: "string", default: "color" },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const domain = str(p, "domain", "point") as "point" | "vertex" | "primitive";
      const name = str(p, "attribute", "");
      const a = g.get(domain, name);
      if (!a) throw new Error(name ? `there is no ${domain} attribute "${name}"` : "say which attribute (Attribute)");
      // Stops in order, each colour from sRGB "#rrggbb" to linear, as the renderers take vertex colours.
      const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      const stops = (Array.isArray(p.stops) ? (p.stops as { at?: unknown; color?: unknown }[]) : [])
        .map((s) => {
          const hex = typeof s.color === "string" ? s.color : "";
          if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`a stop's colour is "#rrggbb" or "=name" of a colour setting, not ${JSON.stringify(s.color)}`);
          return { at: Number(s.at), c: [1, 3, 5].map((k) => linear(parseInt(hex.slice(k, k + 2), 16) / 255)) };
        })
        .filter((s) => Number.isFinite(s.at))
        .sort((x, y) => x.at - y.at);
      if (!stops.length) throw new Error("give it at least one stop ({ at, color })");
      const [from, to] = [num(p, "from", 0), num(p, "to", 1)];
      const span = to - from || 1;
      const out = g.derive();
      const colour = out.add(domain, str(p, "output", "color") || "color", { size: 3, meaning: "color" });
      const n = out.count(domain);
      for (let e = 0; e < n; e++) {
        const v = a.data[e * a.size]!;
        const t = Number.isFinite(v) ? (v - from) / span : 0;
        let k = 0;
        while (k < stops.length - 1 && stops[k + 1]!.at <= t) k++;
        const lo = stops[k]!, hi = stops[Math.min(k + 1, stops.length - 1)]!;
        const w = hi.at > lo.at ? clamp((t - lo.at) / (hi.at - lo.at), 0, 1) : 0;
        for (let c = 0; c < 3; c++) colour.data[e * 3 + c] = lo.c[c]! + (hi.c[c]! - lo.c[c]!) * w;
      }
      return out;
    },
  },
  {
    type: "attributeDelete",
    version: 1,
    label: "Attribute Delete",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Attribute Delete",
    blender: "Remove Named Attribute",
    summary: "Attributes dropped by a pattern (names, * and ^ to spare some), on one domain or all: a graph's working values gone before it hands on.",
    params: [
      { name: "pattern", label: "Pattern", kind: "string", default: "" },
      { name: "domain", label: "On", kind: "choice", default: "all", choices: ["all", "point", "vertex", "primitive", "detail"] },
    ],
    run: (inputs, p) => {
      const d = str(p, "domain", "all");
      return deleteAttributes(first(inputs), str(p, "pattern", ""), d === "all" ? undefined : (d as Domain));
    },
  },
  {
    type: "groupByBounds",
    version: 1,
    label: "Group by Bounds",
    category: "Attributes",
    inputs: ["Geometry", "Bounds"],
    houdini: "Group (Bounding Object: the second input's box)",
    blender: "Compare each position against a box (Bounding Box of the second input)",
    summary: "A point group of the points inside the Bounds input's box (the box round its points, a margin out or in), or outside it with Invert. With nothing in Bounds, every point is in it (an optional box keeps everything when there is none). Blast after it keeps a growth to a room.",
    params: [
      { name: "group", label: "Group Written", kind: "string", default: "inside" },
      { name: "margin", label: "Margin", kind: "number", default: 0, step: 0.01, length: true },
      { name: "invert", label: "Outside Instead", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const g = first(inputs).derive();
      const P = g.get("point", "position")?.data;
      const name = str(p, "group", "inside") || "inside";
      const out = g.add("point", name, { group: true });
      if (!P) return g;
      const B = inputs[1]?.get("point", "position")?.data;
      const invert = bool(p, "invert");
      if (!B || !inputs[1]!.pointCount) {
        out.data.fill(invert ? 0 : 1);
        return g;
      }
      const box = bounds(inputs[1]!);
      const m = num(p, "margin", 0);
      for (let i = 0; i < g.pointCount; i++) {
        let inside = true;
        for (let k = 0; k < 3 && inside; k++) inside = P[i * 3 + k]! >= box.min[k]! - m && P[i * 3 + k]! <= box.max[k]! + m;
        out.data[i] = inside !== invert ? 1 : 0;
      }
      return g;
    },
  },
  {
    type: "materialId",
    version: 1,
    label: "Material ID",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Material (shop_materialpath per primitive)",
    blender: "Set Material Index",
    summary: "Each primitive (of a group, or all) given a material ID, as Max's Material ID modifier gives faces one: drawn with that slot of the object's Multi/Sub-Object material, and cooked for a game as a mesh of its own with that slot's material. Written as the primitive attribute material (the ID less one).",
    params: [
      { name: "group", label: "Primitive Group", kind: "string", default: "" },
      { name: "id", label: "Material ID", kind: "integer", default: 1, min: 1, max: 128 },
    ],
    run: (inputs, p) => {
      const g = first(inputs).derive();
      const groupName = str(p, "group", "");
      const group = groupName ? g.get("primitive", groupName) : undefined;
      if (groupName && !group) throw new Error(`there is no primitive group "${groupName}"`);
      const had = g.get("primitive", "material");
      const m = had && had.storage === "i32" && had.size === 1 ? g.write("primitive", "material") : g.add("primitive", "material", { storage: "i32" } as never);
      // Another kind kept as whole numbers, its first part where it has several.
      if (had && had !== m) for (let i = 0; i < g.primitiveCount; i++) m.data[i] = Math.round(Number(had.data[i * had.size]) || 0);
      const id = clamp(int(p, "id", 1), 1, 128) - 1;
      for (let i = 0; i < g.primitiveCount; i++) if (!group || group.data[i]) m.data[i] = id;
      return g;
    },
  },
  {
    type: "normal",
    version: 1,
    label: "Normal",
    category: "Attributes",
    inputs: ["Geometry"],
    houdini: "Normal",
    blender: "Set Shade Smooth (normals from the faces)",
    summary: "Each point's normal worked out again from the faces round it (or each vertex's, split where faces meet at more than Angle): after an operator that moves points or cuts faces and leaves the normals stale or gone. A part merged without normals had them filled with zeros, and shaded black.",
    params: [
      { name: "domain", label: "On", kind: "choice", default: "point", choices: ["point", "vertex"] },
      { name: "angle", label: "Split Past (degrees)", kind: "number", default: 60, min: 0, max: 180, step: 1 },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      if (!g.get("point", "position") || !g.primitiveCount) return g;
      const domain = str(p, "domain", "point") === "vertex" ? "vertex" : "point";
      return withNormals(g, domain === "vertex" ? { domain, by: "angle", angle: num(p, "angle", 60) } : { domain });
    },
  },
];
