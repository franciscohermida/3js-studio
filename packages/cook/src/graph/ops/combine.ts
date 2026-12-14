// The Combine operators (the editor's category of that name). Part of packages/cook's procedural graphs (graph.ts
// re-exports them; docs/graphs.md).
import { select, type Domain, keepPrimitives, realize, copyToPoints, Geometry, merge } from "@open-formats/geo";
import { type GraphOperator } from "../types.ts";
import { num, int, str, bool, clamp, empty, first } from "../util.ts";

export const COMBINE: GraphOperator[] = [
  {
    type: "copyToPoints",
    version: 1,
    label: "Copy to Points",
    category: "Combine",
    inputs: ["Geometry", "Points"],
    houdini: "Copy to Points",
    blender: "Instance on Points → Realize Instances",
    summary: "A copy of the first input at each point of the second, scaled by its scale attribute, standing along its normal, turned at random about it by its id.",
    params: [
      { name: "scale", label: "Scale", kind: "number", default: 1, min: 0, step: 0.05 },
      { name: "scaleAttribute", label: "Scale Attribute", kind: "string", default: "scale" },
      { name: "align", label: "Align to Normal", kind: "boolean", default: true },
      { name: "spin", label: "Random Spin", kind: "boolean", default: true },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
      { name: "pack", label: "Pack and Instance", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const g = inputs[0];
      const pts = inputs[1];
      if (!g || !pts) return new Geometry();
      return copyToPoints(g, pts, { scale: num(p, "scale", 1), scaleAttribute: str(p, "scaleAttribute", "scale"), align: bool(p, "align", true), spin: bool(p, "spin", true), seed: int(p, "seed", 1), pack: bool(p, "pack") });
    },
  },
  {
    type: "merge",
    version: 1,
    label: "Merge",
    category: "Combine",
    inputs: ["Geometry"],
    many: true,
    houdini: "Merge",
    blender: "Join Geometry",
    summary: "Everything wired in, as one geometry; attributes some lack are zero there.",
    params: [],
    run: (inputs) => merge(inputs.filter((g): g is Geometry => !!g)),
  },
  {
    type: "realize",
    version: 1,
    label: "Realize",
    category: "Combine",
    inputs: ["Geometry"],
    houdini: "Unpack",
    blender: "Realize Instances",
    summary: "Packed copies made into real geometry, so the operators after it can change each one's points.",
    params: [],
    run: (inputs) => realize(first(inputs)),
  },
  {
    type: "blast",
    version: 1,
    label: "Blast",
    category: "Combine",
    inputs: ["Geometry"],
    houdini: "Blast",
    blender: "Delete Geometry (by a selection)",
    summary: "Deletes what a pattern or group picks (points take the primitives they belong to; on points alone, just the points), or keeps only that.",
    params: [
      { name: "domain", label: "Of", kind: "choice", default: "primitive", choices: ["primitive", "point"] },
      { name: "pattern", label: "Pattern or Group", kind: "string", default: "" },
      { name: "keep", label: "Keep Only These", kind: "boolean", default: false },
      // Houdini's Blast by primitive type: only primitives of this kind are picked (volume: a field handed on that the
      // output shouldn't carry).
      { name: "kind", label: "Of Kind (primitives)", kind: "choice", default: "any", choices: ["any", "polygon", "polyline", "volume", "packed"] },
      // Houdini's Blast with Delete Unused Points off: the primitives go, every point stays (loose points a following
      // point Blast can pick from: a growth's lumps, picked on the skin, taken out alone).
      { name: "keepPoints", label: "Keep All Points", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const domain: Domain = str(p, "domain", "primitive") === "point" ? "point" : "primitive";
      const picked = select(g, domain, str(p, "pattern", ""));
      const kind = str(p, "kind", "any");
      if (domain === "primitive" && kind !== "any") for (let q = 0; q < picked.length; q++) if (g.kindOf(q) !== kind) picked[q] = 0;
      const keep = bool(p, "keep");
      const goes = (on: number) => (keep ? !on : !!on);
      // Nothing to delete: what came in goes on as it is, not copied (a box that keeps everything, an empty group).
      let any = false;
      for (let i = 0; i < picked.length && !any; i++) any = goes(picked[i]!);
      if (!any) return g;
      if (domain === "primitive") return keepPrimitives(g, (q) => !goes(picked[q]!), bool(p, "keepPoints") ? { keepPoints: true } : {});
      if (g.primitiveCount) return keepPrimitives(g, (q) => !g.primitivePoints(q).some((pt) => goes(picked[pt]!)));
      // Points alone: a new geometry of those left, each attribute with them.
      const left = [...picked.keys()].filter((pt) => !goes(picked[pt]!));
      const out = new Geometry();
      const P = g.get("point", "position")!.data;
      out.addPoints(Float32Array.from(left.flatMap((pt) => [P[pt * 3]!, P[pt * 3 + 1]!, P[pt * 3 + 2]!])));
      for (const [name, a] of g.attributes.point) {
        if (name === "position") continue;
        const b = out.add("point", name, { storage: a.storage, size: a.size, meaning: a.meaning, ...(a.group ? { group: true } : {}) });
        left.forEach((pt, i) => b.data.set(a.data.subarray(pt * a.size, pt * a.size + a.size), i * a.size));
        if (a.strings) b.strings = a.strings.slice();
      }
      for (const [name, a] of g.attributes.detail) out.attributes.detail.set(name, a);
      return out;
    },
  },
  {
    type: "switch",
    version: 1,
    label: "Switch",
    category: "Combine",
    inputs: ["Geometry"],
    many: true,
    houdini: "Switch",
    blender: "Switch (Index Switch)",
    summary: "One of the inputs wired in, by its number (counting from 0), and only that one is cooked: a choice of look, of detail, of variant, settable from the graph's settings.",
    params: [{ name: "index", label: "Input", kind: "integer", default: 0, min: 0 }],
    // Its input is chosen and cooked by evaluateGraph (lazily); here it is handed on.
    run: (inputs, p) => inputs[clamp(int(p, "index", 0), 0, Math.max(0, inputs.length - 1))] ?? empty(),
  },
  {
    type: "objectMerge",
    version: 1,
    label: "Object Merge",
    category: "Combine",
    inputs: [],
    houdini: "Object Merge",
    blender: "Object Info (its geometry)",
    summary: "Another graph object's result, by its name: change that one and this follows. Taken in its own object space, as if both stood in one place.",
    params: [{ name: "object", label: "Object", kind: "string", default: "" }],
    // Evaluated by evaluateGraph itself, which can reach the other object's graph.
    run: () => empty(),
  },
];
