// The operators on signed volumes (closed meshes as distances, under nought inside): added, cut and crossed, one with
// another or many in order, and made a mesh again. In the editor they stand under Surface, after Volume from Mesh. Part of
// packages/cook's procedural graphs (graph.ts re-exports them; docs/graphs.md).
import { combineFields, combineSolids, Geometry, geometryFromMesh, narrowField, NotClosedError, solidField, type SolidPart, type SparseField, surfaceNets, volumesOf } from "@open-formats/geo";
import { type Params } from "@3js-studio/scene";
import { type GraphOperator } from "../types.ts";
import { clamp, first, int, num, str } from "../util.ts";

/** The volumes Volume from Mesh made without Signed: distances with no inside. Known by the field, so what they are on stays as it was. */
const unsigned = new WeakSet<SparseField>();
export const markUnsigned = (field: SparseField): SparseField => (unsigned.add(field), field);

/**
 * What a volume may take before it is refused: the grid points it spans (a box of 25 million takes half a second, and of
 * 50 million more than 45), and those its triangles reach (each is measured from every point within its band, so a wide
 * band round many triangles is the slow one: a billion takes 25 seconds). Past them a voxel typed a digit too small holds
 * the machine and fills its memory.
 */
const MOST_POINTS = 32e6;
const MOST_REACHED = 4e9;

const OPS: Record<string, "add" | "cut" | "cross"> = { Add: "add", Cut: "cut", Cross: "cross" };
export const COMBINE_OPS = Object.keys(OPS);

const short = (x: number) => Number(x.toPrecision(4));
/** Above nought, whatever the scene's unit (a kilometre's 0.00005 is 5 cm): one too fine is `mustFit`'s to refuse. */
export const voxelOf = (p: Params, fallback: number) => Math.max(1e-7, num(p, "voxel", fallback));

/** Says no to a voxel too fine for meshes (nine numbers a triangle, and how far round each is measured), and which would do. */
function mustFit(voxel: number, meshes: { tris: ArrayLike<number>; reach: number; name: string }[]) {
  let all = 0;
  for (const { tris, reach, name } of meshes) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let reached = 0;
    for (let o = 0; o + 8 < tris.length; o += 9) {
      let within = 1;
      for (let k = 0; k < 3; k++) {
        const a = tris[o + k]!, b = tris[o + 3 + k]!, c = tris[o + 6 + k]!;
        const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
        if (lo < min[k]!) min[k] = lo;
        if (hi > max[k]!) max[k] = hi;
        within *= (hi - lo + 2 * reach) / voxel + 1;
      }
      reached += within;
    }
    all += reached;
    const size = min.map((lo, k) => Math.max(0, max[k]! - lo));
    const over = Math.max(size.reduce((n, s) => n * ((s + 2 * reach) / voxel + 1), 1) / MOST_POINTS, all / MOST_REACHED);
    if (over > 1)
      throw new Error(`a voxel of ${short(voxel)} is too fine for ${name}, ${size.map(short).join(" × ")} in ${tris.length / 9} triangles with ${short(reach)} measured round it (its band, and the softness of what comes after it): it would take minutes. Give a Voxel Size of about ${short(Number((voxel * Math.cbrt(over)).toPrecision(2)))}, or less softness`);
  }
}

/** An open mesh in a modeller's words: the engine's own (how many edges, and where the first is), and what mends it. */
function saying(error: unknown): unknown {
  if (!(error instanceof NotClosedError)) return error;
  const mend = [error.open ? "close it first (Cap Holes does, on an object of the scene)" : "", error.against ? "turn the faces that point the other way (Flip, on an Edit Poly's polygons)" : ""].filter(Boolean).join(", and ");
  return new Error(`${error.message}, in this graph object's own space: ${mend}`);
}

/** Signed distance to a closed mesh, for Volume from Mesh's Signed. */
export function signedVolume(tris: ArrayLike<number>, voxel: number, band: number): SparseField {
  mustFit(voxel, [{ tris, reach: band * voxel, name: "the mesh" }]);
  try {
    return solidField(tris, { voxel, band });
  } catch (error) {
    throw saying(error);
  }
}

/** A geometry's volume where its surface stands, or why it isn't one that has an inside. */
function solidIn(g: Geometry | null | undefined, socket: string): SparseField {
  const held = g && volumesOf(g).find((v) => v.name === "field");
  if (!held) throw new Error(`${socket} holds no volume: wire a Volume from Mesh with Signed on into it, a Volume from Objects or a Combine Volumes`);
  if (unsigned.has(held.field)) throw new Error(`the volume in ${socket} has no inside: turn on Signed on the Volume from Mesh that makes it`);
  if (held.iso) throw new Error(`the volume in ${socket} is a skin's, standing ${short(held.iso)} off what it wraps (Skin from Triangles), which can't be combined: take a Volume from Mesh, Signed, of the skin itself`);
  return held.field;
}

/** A volume by itself: the meshes it was made from are not what it is any more. */
function alone(field: SparseField): Geometry {
  const out = new Geometry();
  out.addVolume("field", field, 0);
  return out;
}

/** What a list's row says: the object, what it does to those before it, and how softly. */
interface Row {
  object: string;
  op: string;
  soft: number;
}
/** Volume from Objects' list, whatever was written there: a row that says nothing of a thing has its default. */
export function rowsOf(p: Params): Row[] {
  const list = Array.isArray(p.objects) ? p.objects : [];
  return list.map((r) => {
    const row = (r && typeof r === "object" && !Array.isArray(r) ? r : {}) as Record<string, unknown>;
    return { object: typeof row.object === "string" ? row.object : "", op: typeof row.op === "string" ? row.op : "Add", soft: typeof row.soft === "number" && Number.isFinite(row.soft) ? Math.max(0, row.soft) : 0 };
  });
}

export const VOLUMES: GraphOperator[] = [
  {
    type: "combineVolumes",
    version: 1,
    label: "Combine Volumes",
    category: "Surface",
    inputs: ["First", "Second"],
    slow: true,
    houdini: "VDB Combine (SDF Union, Difference, Intersection)",
    blender: "SDF Grid Boolean",
    summary:
      "The second signed volume added to the first, cut out of it, or crossed with it (only what both hold is kept). Softness runs the two together over that length where their skins meet: 0 is a sharp edge. Both need one Voxel Size, and must reach a voxel further than the softness: Volume from Mesh's Band times its voxel is how far one reaches, and each softness is taken off what the result reaches. Many pieces in a row are easier in Volume from Objects, which works that out by itself. Mesh from Volume makes it a surface.",
    params: [
      { name: "operation", label: "Operation", kind: "choice", default: "Add", choices: COMBINE_OPS },
      { name: "softness", label: "Softness", kind: "number", default: 0, min: 0, step: 0.01, length: true },
    ],
    run: (inputs, p) => {
      const a = solidIn(inputs[0], "First"), b = solidIn(inputs[1], "Second");
      const op = OPS[str(p, "operation", "Add")];
      if (!op) throw new Error(`Operation is ${COMBINE_OPS.join(", ")}, not "${str(p, "operation")}"`);
      if (Math.abs(a.voxel - b.voxel) > a.voxel * 1e-9) throw new Error(`First has voxels of ${short(a.voxel)} and Second of ${short(b.voxel)}: give both one Voxel Size (a graph setting both are written over keeps them alike)`);
      const soft = Math.max(0, num(p, "softness", 0));
      const reach = Math.min(a.background, b.background);
      // Where both are near, the result is right to the softness short of what they reach; a voxel must be left for a surface.
      const lacks = soft + a.voxel - reach;
      if (lacks > a.voxel * 1e-3) {
        const which = [a, b].map((f, k) => (soft + a.voxel - f.background > a.voxel * 1e-3 ? `${["First", "Second"][k]} reaches ${short(f.background)}` : "")).filter(Boolean).join(" and ");
        throw new Error(`a softness of ${short(soft)} needs volumes that reach ${short(soft + a.voxel)} from their skins, and ${which}: raise Band by ${Math.ceil(lacks / a.voxel - 1e-3)} on the Volume from Mesh before it, or lower the softness`);
      }
      const made = combineFields(a, b, { op, soft });
      if (!soft) return alone(made);
      // Held only as far as it is right, so that a next softness past that is refused here, not blended wrongly.
      try {
        return alone(narrowField(made, reach - soft));
      } finally {
        made.free();
      }
    },
  },
  {
    type: "volumeFromObjects",
    version: 1,
    label: "Volume from Objects",
    category: "Surface",
    inputs: ["Start"],
    slow: true,
    houdini: "Object Merge → VDB from Polygons → VDB Combine, one after the other",
    blender: "Object Info → Mesh to SDF Grid → SDF Grid Boolean, one after the other",
    summary:
      "Objects of the scene as one signed volume, in the order listed: each is added to what stands before it, cut out of it, or crossed with it, with a softness of its own (a length; 0 is a sharp edge). They stay objects: move one, or change its modifiers, and the volume follows. Hide those that should not be seen beside the result: hidden ones count too. Each must be closed; an inner shell is a hollow only when its faces are turned inward, and one turned outward like the shell round it is just more solid. Start takes a volume that is there before the first of them (land). Another graph's World doesn't see the result, as none sees a graph that reads the scene: an Object Merge hands it on.",
    params: [
      { name: "voxel", label: "Voxel Size", kind: "number", default: 0.05, min: 0.002, step: 0.005, length: true },
      { name: "band", label: "Band (voxels)", kind: "integer", default: 3, min: 1, max: 64 },
      { name: "objects", label: "Objects", kind: "json", default: [], shape: '[{ object: "name or id", op: "Add" | "Cut" | "Cross", soft: a length }], in order' },
    ],
    // evaluateGraph reads the objects (it can reach the scene) and hands them over in `env`.
    run: (inputs, p, env) => {
      const rows = rowsOf(p);
      const start = inputs[0] ? solidIn(inputs[0], "Start") : undefined;
      if (!rows.length) throw new Error("lists no objects: name one in Objects");
      for (const [k, r] of (p.objects as { soft?: unknown }[]).entries())
        if (r?.soft !== undefined && typeof r.soft !== "number") throw new Error(`${rows[k]!.object}: its softness is a number, not ${JSON.stringify(r.soft)}`);
      const voxel = voxelOf(p, 0.05), band = Math.max(1, int(p, "band", 3));
      const parts: SolidPart[] = rows.map((r, k) => {
        const op = OPS[r.op];
        if (!op) throw new Error(`${r.object}: its operation is ${COMBINE_OPS.join(", ")}, not "${r.op}"`);
        if (!k && !start && op !== "add") throw new Error(`${r.object} comes first and is to ${r.op}, with nothing before it: add something first`);
        return { mesh: env.meshes![k]!, op, soft: r.soft, name: r.object };
      });
      if (start) {
        if (Math.abs(start.voxel - voxel) > voxel * 1e-9) throw new Error(`Start has voxels of ${short(start.voxel)} and this node of ${short(voxel)}: give both one Voxel Size`);
        const need = band * voxel + rows.reduce((n, r) => n + r.soft, 0);
        if (start.background < need * 0.999) throw new Error(`Start reaches ${short(start.background)} from its skin, and the softness of what comes after it needs ${short(need)}: give the Volume from Mesh that makes it a Band of ${Math.ceil(need / voxel - 1e-3)}`);
        parts.unshift({ field: start, name: "Start" });
      }
      // Each is measured as far round as the softness of those after it asks, its own among them unless it is the first.
      let reach = band * voxel + rows.reduce((n, r, k) => n + (k || start ? r.soft : 0), 0);
      mustFit(voxel, rows.map((r, k) => {
        const own = reach;
        if (k || start) reach -= r.soft;
        return { tris: env.meshes![k]!, reach: own, name: r.object };
      }));
      try {
        return alone(combineSolids(parts, { voxel, band }));
      } catch (error) {
        throw saying(error);
      }
    },
  },
  {
    type: "meshFromVolume",
    version: 1,
    label: "Mesh from Volume",
    category: "Surface",
    inputs: ["Volume"],
    slow: true,
    houdini: "Convert VDB (to polygons)",
    blender: "Volume to Mesh",
    summary:
      "A volume's skin as a mesh, closed and facing outward, a point about every voxel, each with its normal (Surface Nets). Detail finer than a voxel is gone, and a sharp edge comes out rounded over about one: give the volume a smaller Voxel Size for more. Offset grows the skin outward, or shrinks it when negative, as far as the volume's band reaches. What settles or walks on the skin, or reads distances from it, takes the volume from the node before this one.",
    params: [{ name: "offset", label: "Offset", kind: "number", default: 0, step: 0.005, length: true }],
    run: (inputs, p) => {
      const g = first(inputs);
      const held = volumesOf(g).find((v) => v.name === "field");
      if (!held) throw new Error("reads a volume: wire one into Volume (Volume from Mesh with Signed on, Volume from Objects or Combine Volumes makes one)");
      const { field } = held;
      const offset = num(p, "offset", 0);
      if (unsigned.has(field) && !(offset > 0)) throw new Error("the volume has no inside, so no skin: turn on Signed on the Volume from Mesh that makes it, or give an Offset for a shell round the mesh");
      const iso = (held.iso ?? 0) + offset;
      const most = field.background - field.voxel;
      if (Math.abs(iso) > most * 1.001) throw new Error(`an Offset of ${short(offset)} is past what the volume reaches (${short(clamp(most, 0, Infinity))}): raise Band by ${Math.ceil((Math.abs(iso) - most) / field.voxel - 1e-3)} on what makes it`);
      // The mesh alone: with its volume it could be neither moved nor copied, as a volume stays where it was made.
      return geometryFromMesh(surfaceNets(field, { iso }));
    },
  },
];
