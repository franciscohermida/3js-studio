// The Surface operators (the editor's category of that name). Part of packages/cook's procedural graphs (graph.ts
// re-exports them; docs/graphs.md).
import { renameAttribute, sweep, curvesToSurface, growNetworkOn, simplifyGeometry, surfaceFromTriangles, growVines, pointsToSurface, Geometry, geometryFromMesh, merge, tube, clip, dropSmallParts, type V3, SparseField, walkSurface, volumeOf, volumesOf, keepPrimitives, sphere, shapesField, projectOntoVolume, filmOnSurface, trianglesField, volumeOcclusion, sampleVolume, projectOntoSurface } from "@open-formats/geo";
import { type GraphOperator } from "../types.ts";
import { markUnsigned, signedVolume, voxelOf } from "./volumes.ts";

/**
 * The geometry with `field` as its field, in place of the one it carried (what reads a geometry's field takes the
 * first): the volume primitive kept and pointed at the new field, nothing else copied. Rebuilding the geometry without the
 * old volume copied a 72,000-point skin each time (95 ms in a game's room).
 */
function withField(g: Geometry, field: SparseField): Geometry {
  const out = g.derive();
  const old = volumesOf(g).find((v) => v.name === "field");
  if (!old) {
    out.addVolume("field", field, 0);
    return out;
  }
  const index = g.get("primitive", "volume")!.data[old.primitive]!;
  out.volumes = out.volumes.map((f, i) => (i === index ? field : f));
  if (out.get("primitive", "iso")) out.write("primitive", "iso").data[old.primitive * out.get("primitive", "iso")!.size] = 0;
  return out;
}
import { num, int, str, bool, clamp, bounds, WALK_WRITES, meltedSize, empty, first } from "../util.ts";

export const SURFACE: GraphOperator[] = [
  {
    type: "pointsToSurface",
    version: 1,
    label: "Points to Surface",
    category: "Surface",
    inputs: ["Points"],
    houdini: "VDB from Particles → Convert VDB",
    blender: "Points to Volume → Volume to Mesh",
    summary: "A sphere at each point, melted into its neighbours, and the skin around them all: blobs, pebbles, foam.",
    params: [
      { name: "radius", label: "Radius", kind: "number", default: 0.15, min: 0, step: 0.01, length: true },
      { name: "radiusAttribute", label: "Radius Attribute", kind: "string", default: "scale" },
      { name: "melt", label: "Melt", kind: "number", default: 0.05, min: 0, step: 0.01, length: true },
      { name: "voxel", label: "Voxel Size", kind: "number", default: 0.03, min: 0.001, step: 0.005, length: true },
    ],
    run: (inputs, p) => pointsToSurface(first(inputs), { radius: num(p, "radius", 0.15), radiusAttribute: str(p, "radiusAttribute", "scale"), melt: num(p, "melt", 0.05), voxel: num(p, "voxel", 0.03) }),
  },
  {
    type: "clip",
    version: 1,
    label: "Clip by Attribute",
    category: "Surface",
    inputs: ["Geometry"],
    houdini: "Clip (by an attribute)",
    blender: "Delete Geometry (by a comparison), cut smooth",
    summary: "Keeps where a point attribute is at least the threshold (or below it, inverted), cut smoothly along the line where it equals it.",
    params: [
      { name: "attribute", label: "Attribute", kind: "string", default: "noise" },
      { name: "threshold", label: "Threshold", kind: "number", default: 0, step: 0.02 },
      { name: "invert", label: "Keep Below", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const name = str(p, "attribute", "noise");
      const a = g.get("point", name);
      if (!a) throw new Error(`no point attribute "${name}"`);
      const t = num(p, "threshold", 0);
      // Every point on the kept side: nothing to cut, what came in goes on as it is.
      const invert = bool(p, "invert");
      let cuts = false;
      for (let i = 0; i < g.pointCount && !cuts; i++) cuts = invert ? a.data[i * a.size]! > t : a.data[i * a.size]! < t;
      if (!cuts) return g;
      if (!invert) return clip(g, name, t);
      const flipped = Float32Array.from({ length: g.pointCount }, (_, i) => -a.data[i * a.size]!);
      return clip(g, flipped, -t);
    },
  },
  {
    type: "dropSmall",
    version: 1,
    label: "Delete Small Parts",
    category: "Surface",
    inputs: ["Geometry"],
    houdini: "Delete Small Parts",
    blender: "Mesh Island → Delete Geometry",
    summary: "Drops every connected piece with fewer points than the least.",
    params: [{ name: "minPoints", label: "Least Points", kind: "integer", default: 20, min: 0 }],
    run: (inputs, p) => dropSmallParts(first(inputs), Math.max(0, int(p, "minPoints", 20))),
  },
  {
    type: "growVines",
    version: 1,
    label: "Grow Vines",
    category: "Surface",
    inputs: ["Surface"],
    houdini: "Find Shortest Path from roots to targets, then PolyWire (a space-colonization look)",
    blender: "Shortest Edge Paths, Curve to Mesh with a radius",
    summary: "Branches grown over the surface from its lowest points to scattered targets, each joining what has grown where cheapest, so trunks form and fork late; each branch is a tube as thick as the tips it feeds (the pipe model), lying on the surface.",
    params: [
      { name: "roots", label: "Roots", kind: "integer", default: 3, min: 1, max: 50 },
      { name: "targets", label: "Targets", kind: "integer", default: 120, min: 1, max: 5000 },
      { name: "share", label: "Share Trunks", kind: "number", default: 0.85, min: 0, max: 1, step: 0.01 },
      { name: "thickness", label: "Trunk Radius", kind: "number", default: 0.035, min: 0, step: 0.002, length: true },
      { name: "tip", label: "Tip Radius", kind: "number", default: 0.004, min: 0, step: 0.001, length: true },
      { name: "sides", label: "Sides", kind: "integer", default: 6, min: 3, max: 24 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) =>
      growVines(first(inputs), {
        roots: int(p, "roots", 3),
        targets: int(p, "targets", 120),
        share: num(p, "share", 0.85),
        thickness: num(p, "thickness", 0.035),
        tip: num(p, "tip", 0.004),
        sides: int(p, "sides", 6),
        seed: int(p, "seed", 1),
      }),
  },
  {
    type: "surfaceFromTriangles",
    version: 1,
    label: "Skin from Triangles",
    category: "Surface",
    inputs: ["Triangles", "Air"],
    houdini: "VDB from Polygons, then Convert VDB",
    blender: "Mesh to Volume, then Volume to Mesh",
    summary: "One closed skin over separate meshes (a room's walls, floor and what stands in it), a little off them: their distance in a voxel grid, inside and outside told by flooding the air from the open sides and from the Air input's points, then its surface. Each point gets its normal and how deep in a concave corner it sits (crease, 0 to 1).",
    params: [
      { name: "voxel", label: "Voxel Size", kind: "number", default: 0.05, min: 0.005, step: 0.005, length: true },
      { name: "band", label: "Band (voxels)", kind: "integer", default: 4, min: 2, max: 12 },
      { name: "iso", label: "Stands Off", kind: "number", default: 0.0375, min: 0, step: 0.005, length: true },
      { name: "jitter", label: "Jitter", kind: "number", default: 0, min: 0, max: 1, step: 0.05 },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
      { name: "creaseReach", label: "Crease Reach (voxels)", kind: "integer", default: 3, min: 1, max: 12 },
      { name: "clipToWorld", label: "Only World's Box", kind: "boolean", default: true },
    ],
    run: (inputs, p) => {
      const world = first(inputs);
      if (!world.primitiveCount) return empty();
      const air = inputs[1];
      const A = air?.get("point", "position")?.data;
      const airPoints: V3[] = [];
      for (let i = 0; A && i < air!.pointCount; i++) airPoints.push([A[i * 3]!, A[i * 3 + 1]!, A[i * 3 + 2]!]);
      // Only the box World read (its detail worldMin and worldMax): a wall's or a floor's triangles reach far past it,
      // and a skin of all of them was 3.6 times the generator's own in a test room (the generator clips to its region).
      const lo = world.get("detail", "worldMin")?.data, hi = world.get("detail", "worldMax")?.data;
      const clip = bool(p, "clipToWorld", true) && lo && hi ? { min: [lo[0]!, lo[1]!, lo[2]!] as V3, max: [hi[0]!, hi[1]!, hi[2]!] as V3 } : undefined;
      // No finer than 200 voxels across what it covers, however small the voxel asked for.
      const span = clip ? Math.max(clip.max[0] - clip.min[0], clip.max[1] - clip.min[1], clip.max[2] - clip.min[2]) : bounds(world).size;
      const voxel = Math.max(num(p, "voxel", 0.05), span / 200, 1e-3);
      return surfaceFromTriangles(world, { ...(clip ? { clip } : {}), voxel, band: clamp(int(p, "band", 4), 2, 12), iso: num(p, "iso", 0.0375), air: airPoints, jitter: num(p, "jitter", 0), seed: int(p, "seed", 1), creaseReach: clamp(int(p, "creaseReach", 3), 1, 12) });
    },
  },
  {
    type: "growNetwork",
    version: 1,
    label: "Grow Network",
    category: "Surface",
    inputs: ["Surface"],
    houdini: "Find Shortest Path from a root group to an end group, with a cost (and a merge into trunks)",
    blender: "Shortest Edge Paths with an edge cost",
    summary: "A branching network over the surface's own points, from a root group to a target group, each branch joining what has grown where cheapest by a cost attribute, so trunks form and fork late. Polylines in the group network (or prefix + Network), with each point's flow (tips beyond: thickness), along (its age), beyond and parent.",
    params: [
      { name: "roots", label: "Root Group", kind: "string", default: "roots" },
      { name: "targets", label: "Target Group", kind: "string", default: "ends" },
      { name: "cost", label: "Cost Attribute", kind: "string", default: "" },
      { name: "share", label: "Share Trunks", kind: "number", default: 1, min: 0, max: 1, step: 0.05 },
      { name: "rings", label: "Rings", kind: "integer", default: 2, min: 1, max: 3 },
      { name: "prefix", label: "Prefix", kind: "string", default: "" },
    ],
    run: (inputs, p) => {
      const cost = str(p, "cost", ""), prefix = str(p, "prefix", "");
      return growNetworkOn(first(inputs), { roots: str(p, "roots", "roots"), targets: str(p, "targets", "ends"), share: num(p, "share", 1), rings: clamp(int(p, "rings", 2), 1, 3), ...(cost ? { cost } : {}), ...(prefix ? { prefix } : {}) });
    },
  },
  {
    type: "curvesToSurface",
    version: 1,
    label: "Curves to Surface",
    category: "Surface",
    inputs: ["Curves"],
    houdini: "VDB from Particles along curves (capsules), then Convert VDB",
    blender: "Curve to Mesh, then Mesh to Volume and back (a melted sweep)",
    summary: "Polylines turned into one melted skin: a capsule along each segment with the radius attribute (pressed flat across the points' normals, lifted off what they lie on), spheres at a point group, all melted together, attributes carried onto the skin.",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "radius", label: "Radius Attribute", kind: "string", default: "radius" },
      { name: "radiusScale", label: "Radius Scale", kind: "number", default: 1, min: 0, step: 0.05 },
      { name: "flatten", label: "Pressed Flat", kind: "number", default: 1, min: 1, step: 0.1 },
      { name: "lift", label: "Lift", kind: "number", default: 0, step: 0.05 },
      { name: "spheres", label: "Sphere Group", kind: "string", default: "" },
      { name: "voxel", label: "Voxel Size", kind: "number", default: 0.015, min: 0.002, step: 0.001, length: true },
      { name: "carry", label: "Carry Attributes", kind: "string", default: "along" },
      // Its distance field kept on the result (as "field"), as Houdini's VDB from Particles hands its VDB on: what Volume
      // Occlusion reads the surface's folds from (rebuilt from the triangles instead, it took 235 ms in a game's room).
      { name: "keepField", label: "Keep Field", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const curves = str(p, "curves", ""), spheres = str(p, "spheres", "");
      const carry = str(p, "carry", "").split(/[\s,]+/).filter((x) => x && g.get("point", x));
      // No finer than 300 voxels across what it melts: its curves and spheres, not the rest it carries (a room's skin).
      const voxel = Math.max(num(p, "voxel", 0.015), meltedSize(g, curves, spheres) / 300, 1e-3);
      return curvesToSurface(g, { radius: str(p, "radius", "radius") || 0.02, radiusScale: num(p, "radiusScale", 1), flatten: Math.max(1, num(p, "flatten", 1)), lift: num(p, "lift", 0), voxel, carry, ...(bool(p, "keepField") ? { keepField: true } : {}), ...(curves ? { curves } : {}), ...(spheres ? { spheres } : {}) });
    },
  },
  {
    type: "polyWire",
    version: 1,
    label: "PolyWire",
    category: "Surface",
    inputs: ["Curves"],
    houdini: "PolyWire",
    blender: "Curve to Mesh with a circle and a radius",
    summary: "A tube along each polyline (of a group, or all), as thick as a radius attribute at each point (or a fixed radius), its sides turning smoothly along it: strands, twigs, cables, too thin for a melted surface.",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "radius", label: "Radius Attribute", kind: "string", default: "radius" },
      { name: "radiusScale", label: "Radius Scale", kind: "number", default: 1, min: 0, step: 0.05 },
      { name: "minRadius", label: "At Least", kind: "number", default: 0.001, min: 0, step: 0.0005, length: true },
      { name: "sides", label: "Sides", kind: "integer", default: 5, min: 3, max: 24 },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const P = g.get("point", "position")?.data;
      if (!P) return empty();
      const groupName = str(p, "curves", "");
      const group = groupName ? g.get("primitive", groupName) : undefined;
      if (groupName && !group) throw new Error(`there is no primitive group "${groupName}"`);
      const R = g.get("point", str(p, "radius", "radius"));
      const k = num(p, "radiusScale", 1), least = num(p, "minRadius", 0.001), sides = clamp(int(p, "sides", 5), 3, 24);
      const tubes: Geometry[] = [];
      for (let prim = 0; prim < g.primitiveCount; prim++) {
        if (g.kindOf(prim) !== "polyline" || (group && !group.data[prim])) continue;
        const pts = [...g.primitivePoints(prim)];
        if (pts.length < 2) continue;
        const at = pts.map((q) => [P[q * 3]!, P[q * 3 + 1]!, P[q * 3 + 2]!] as V3);
        const radii = pts.map((q) => Math.max(least, (R ? R.data[q * R.size]! : 0.01) * k));
        const t = tube(at, radii, sides, false);
        tubes.push(geometryFromMesh({ positions: t.positions, indices: t.indices, attrs: {} }));
      }
      return tubes.length ? merge(tubes) : empty();
    },
  },
  {
    type: "walkSurface",
    version: 1,
    label: "Walk Surface",
    category: "Surface",
    inputs: ["Starts", "Surface"],
    houdini: "A Solver (or For-Each) whose wrangle steps points over a surface (xyzdist, primuv) and forks them",
    blender: "A Repeat Zone stepping points over a surface (Sample Nearest Surface), forking",
    summary: "Curves walked over a surface's field (Skin from Triangles hands its own on) from each start point (its direction, and its radius, length and age when it has them: Fan Seeds makes them): a step at a time, heading on along the surface, turning a little each step, forking now and then into a finer, shorter walk, thinning to its end; a walk stops where the surface ends. Each point gets the surface's normal, radius, curveu, curvenum, curvelength, depth, fan, walkDistance (metres from the first start, on through forks), walkEnd (its curve's last walkDistance), the age carried on by the distance walked, and its start's other attributes; detail attributes are kept. Only the walked curves come out. open-formats' walkSurface.",
    params: [
      { name: "step", label: "Step", kind: "number", default: 0.008, min: 0.002, step: 0.001, length: true },
      { name: "turn", label: "Turn per Step (rad)", kind: "number", default: 0.4, min: 0, max: 3, step: 0.05 },
      { name: "forks", label: "Fork Chance per Step", kind: "number", default: 0.06, min: 0, max: 0.2, step: 0.01 },
      { name: "depth", label: "Fork Depth", kind: "integer", default: 3, min: 0, max: 6 },
      { name: "thinning", label: "Thinning", kind: "number", default: 0.7, min: 0, max: 1, step: 0.05 },
      { name: "lift", label: "Lift", kind: "number", default: 0.0006, step: 0.0005, length: true },
      { name: "along", label: "Age Attribute", kind: "string", default: "along" },
      { name: "group", label: "Curve Group", kind: "string", default: "walked" },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const surface = inputs[1] ?? null;
      if (!surface || !volumeOf(surface, "field")) throw new Error("walks a surface's field: wire in Skin from Triangles' output (or anything still carrying its field)");
      if (!g.pointCount || !g.get("point", "position")) return empty();
      if (!g.get("point", "direction")) throw new Error("its starts need a direction: Curve Ends and Fan Seeds write one");
      const ageName = str(p, "along", "along");
      if (ageName && WALK_WRITES.includes(ageName) && ageName !== "age") throw new Error(`Age Attribute: "${ageName}" is one the walk writes itself; name another`);
      // The starts' age under the core's name.
      const starts = ageName && ageName !== "age" && g.get("point", ageName) ? renameAttribute(g, "point", ageName, "age") : g;
      // Bounded, whatever a shared scene asks: a step of at least 2 mm, forks on at most a fifth of the steps, and as
      // many walks as keep the points under 500,000 (the longest start's length in steps, each walk at most that).
      const step = clamp(num(p, "step", 0.008), 0.002, 1);
      const L = starts.get("point", "length");
      let longest = 0.27 * 1.4;
      if (L) for (let i = 0; i < starts.pointCount; i++) longest = Math.max(longest, Math.min(5, L.data[i]!));
      const maxWalks = clamp(Math.floor(500_000 / Math.ceil(longest / step + 1)), 1, 5000);
      const walked = walkSurface(starts, surface, {
        volume: "field",
        height: num(p, "lift", 0.0006),
        step,
        turn: clamp(num(p, "turn", 0.4), 0, 3),
        forkChance: clamp(num(p, "forks", 0.06), 0, 0.2),
        maxDepth: clamp(int(p, "depth", 3), 0, 6),
        taper: clamp(num(p, "thinning", 0.7), 0, 1),
        maxWalks,
        seed: int(p, "seed", 1),
      });
      // What the core keeps per curve is on every point too (Attribute Math reads points), the age under its name.
      const out = walked.derive();
      for (const name of ["depth", "fan", "curvenum", "curvelength", "walkEnd"]) {
        const a = walked.get("primitive", name);
        if (!a) continue;
        const t = out.add("point", name);
        for (let prim = 0; prim < walked.primitiveCount; prim++) for (const q of walked.primitivePoints(prim)) t.data[q] = a.data[prim * a.size]!;
      }
      const named = ageName && ageName !== "age" && out.get("point", "age") ? renameAttribute(out, "point", "age", ageName) : out;
      const groupName = str(p, "group", "walked");
      if (groupName) named.add("primitive", groupName, { group: true }).data.fill(1);
      return named;
    },
  },
  {
    type: "sweep",
    version: 1,
    label: "Sweep",
    category: "Surface",
    inputs: ["Curves"],
    houdini: "Sweep",
    blender: "Curve to Mesh with a profile",
    summary: "A profile swept along curves, as wide as a radius attribute at each point and turned so its back faces the up attribute (a surface's normal): round and flattened (a strand pressed to a wall, open underneath), a thread, or round. Every point attribute of the curve rides onto its rings.",
    params: [
      { name: "curves", label: "Curve Group", kind: "string", default: "" },
      { name: "profile", label: "Profile", kind: "choice", default: "round", choices: ["round", "thread"] },
      { name: "height", label: "Height", kind: "number", default: 0.75, min: 0.05, max: 1, step: 0.05 },
      { name: "sides", label: "Sides", kind: "integer", default: 7, min: 3, max: 24 },
      { name: "radius", label: "Radius Attribute", kind: "string", default: "radius" },
      { name: "up", label: "Up Attribute", kind: "string", default: "normal" },
      { name: "taper", label: "Taper", kind: "number", default: 1, min: 0, step: 0.05 },
      { name: "twist", label: "Twist", kind: "number", default: 0, step: 1 },
      { name: "closed", label: "Closed Profile", kind: "boolean", default: false },
      { name: "caps", label: "Cap the Ends", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const curves = str(p, "curves", "");
      return sweep(first(inputs), { profile: str(p, "profile", "round") === "thread" ? "thread" : "round", height: num(p, "height", 0.75), sides: clamp(int(p, "sides", 7), 3, 24), radius: str(p, "radius", "radius") || 0.01, up: str(p, "up", "normal") || "normal", taper: num(p, "taper", 1), twist: num(p, "twist", 0), closed: bool(p, "closed"), caps: bool(p, "caps"), ...(curves ? { curves } : {}) });
    },
  },
  {
    type: "simplify",
    version: 1,
    label: "Simplify",
    category: "Surface",
    inputs: ["Geometry"],
    houdini: "PolyReduce",
    blender: "Decimate (Collapse)",
    summary: "Fewer triangles where they show least (quadric error metrics), every attribute kept: to a share of them or a count.",
    params: [
      { name: "ratio", label: "Keep Share", kind: "number", default: 0.5, min: 0, max: 1, step: 0.05 },
      { name: "triangles", label: "Or Keep (count)", kind: "integer", default: 0, min: 0 },
      { name: "lockBorder", label: "Keep Open Edges", kind: "boolean", default: true },
    ],
    run: (inputs, p) => {
      const tri = int(p, "triangles", 0);
      return simplifyGeometry(first(inputs), { ...(tri > 0 ? { triangles: tri } : { ratio: clamp(num(p, "ratio", 0.5), 0, 1) }), lockBorder: bool(p, "lockBorder", true) });
    },
  },
  {
    type: "volumeFromPoints",
    version: 1,
    label: "Volume from Points",
    category: "Surface",
    inputs: ["Points"],
    houdini: "VDB from Particles",
    blender: "Points to Volume",
    summary: "A field of spheres at points (of a group, or all), as wide as a radius attribute, melted together: handed on as the geometry's volume field (what Project onto Field, Settle onto Field and Walk Surface read), the points unchanged. A heart's lumps as one mass, to set its nodules on top of.",
    params: [
      { name: "group", label: "Point Group", kind: "string", default: "" },
      { name: "radius", label: "Radius Attribute", kind: "string", default: "radius" },
      { name: "voxel", label: "Voxel Size", kind: "number", default: 0.02, min: 0.002, step: 0.001, length: true },
      { name: "melt", label: "Melt", kind: "number", default: 0.02, min: 0, step: 0.005, length: true },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const P = g.get("point", "position")?.data;
      const out = g.derive();
      if (!P) return out;
      const groupName = str(p, "group", "");
      const group = groupName ? g.get("point", groupName) : undefined;
      if (groupName && !group) throw new Error(`there is no point group "${groupName}"`);
      const R = g.get("point", str(p, "radius", "radius") || "radius");
      const shapes = [];
      const lo = [Infinity, Infinity, Infinity],
        hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < g.pointCount; i++) {
        if (group && !group.data[i]) continue;
        const r = R ? R.data[i * R.size]! : 0.02;
        if (!(r > 0)) continue;
        shapes.push(sphere([P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!], r));
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k]!, P[i * 3 + k]! - r);
          hi[k] = Math.max(hi[k]!, P[i * 3 + k]! + r);
        }
      }
      // None to make: an empty field in place of the input's (handed on, a room skin's field had readers drop the nodules
      // onto the wall without a word).
      if (!shapes.length) return withField(g, new SparseField(Math.max(1e-3, num(p, "voxel", 0.02)), 1e3));
      // No finer than 200 voxels across the spheres' span.
      const span = Math.max(1e-3, hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
      const voxel = Math.max(num(p, "voxel", 0.02), span / 200, 1e-3);
      // In place of any field the input carried (a room's skin, from Skin from Triangles): what reads the geometry's
      // field takes the first, so one added beside it went unread (a growth's nodules were dropped onto the wall, not
      // onto the lumps, and sank into it).
      return withField(g, shapesField(shapes, { voxel, band: 2, smooth: Math.max(0, num(p, "melt", 0.02)) }));
    },
  },
  {
    type: "projectOntoField",
    version: 1,
    label: "Project onto Field",
    category: "Surface",
    inputs: ["Points", "Field", "Else Onto"],
    houdini: "Ray onto a volume (a VDB), from above",
    blender: "Raycast along the normal into Set Position",
    summary: "Points (of a group, or all) dropped onto the Field input's field from above: each marched from From out along its direction back toward itself and on to To, stopping where it first meets the field, then moved Offset along it (an attribute times a scale: −0.35 × radius sinks each by a third). A point that meets nothing settles onto the surface the Else Onto input's field measures from (where it reads 0: a room's own walls, where a growth sets a nodule that meets no lump), offset the same. The Field input's own level (its iso) is where a point meets it. A growth's nodules on top of its heart's mass, a bag over marbles.",
    params: [
      { name: "group", label: "Point Group", kind: "string", default: "" },
      { name: "direction", label: "Direction Attribute", kind: "string", default: "normal" },
      { name: "from", label: "From", kind: "number", default: 0.4, step: 0.05, length: true },
      { name: "to", label: "To", kind: "number", default: -0.02, step: 0.01, length: true },
      { name: "step", label: "Step", kind: "number", default: 0.005, min: 0.0005, step: 0.001, length: true },
      { name: "offset", label: "Offset Attribute", kind: "string", default: "" },
      { name: "offsetScale", label: "Offset (or its scale)", kind: "number", default: 0, step: 0.05 },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const field = inputs[1] ? volumeOf(inputs[1], "field") : undefined;
      if (!field) throw new Error("drops points onto a field: wire one into Field (Volume from Points or Skin from Triangles makes one)");
      if (!g.get("point", "position")) return g;
      const groupName = str(p, "group", "");
      const group = groupName ? g.get("point", groupName) : undefined;
      if (groupName && !group) throw new Error(`there is no point group "${groupName}"`);
      const missField = inputs[2] ? volumeOf(inputs[2], "field") : undefined;
      const offsetName = str(p, "offset", "");
      const options = {
        direction: str(p, "direction", "normal") || "normal",
        from: num(p, "from", 0.4),
        to: num(p, "to", -0.02),
        step: Math.max(5e-4, num(p, "step", 0.005)),
        // An attribute named with the scale left at 0 is the attribute as it is, not no offset.
        ...(offsetName ? { offset: offsetName, offsetScale: num(p, "offsetScale", 0) || 1 } : { offset: num(p, "offsetScale", 0) }),
        ...(missField ? { miss: { field: missField } } : {}),
      };
      // The Field input as geometry, so its iso is where a point meets it (a bare field reads as iso 0).
      const source = inputs[1]!;
      if (!group) return projectOntoVolume(g, source, { ...options, volume: "field" });
      // Only the group's points marched, copied out with what the march reads and their results written back (marching
      // every point and putting the rest back took 200 ms for a growth's 21 nodules among 25k skin points).
      const members: number[] = [];
      for (let i = 0; i < g.pointCount; i++) if (group.data[i]) members.push(i);
      const P0 = g.get("point", "position")!.data;
      const few = new Geometry();
      few.addPoints(Float32Array.from(members.flatMap((i) => [P0[i * 3]!, P0[i * 3 + 1]!, P0[i * 3 + 2]!])));
      for (const name of [options.direction, offsetName]) {
        const a = name ? g.get("point", name) : undefined;
        if (!a || few.get("point", name)) continue;
        const b = few.add("point", name, { size: a.size, meaning: a.meaning });
        members.forEach((i, k) => b.data.set(a.data.subarray(i * a.size, (i + 1) * a.size), k * a.size));
      }
      const moved = projectOntoVolume(few, source, { ...options, volume: "field" });
      const out = g.derive();
      const P1 = out.write("point", "position").data;
      const M = moved.get("point", "position")!.data;
      const hitIn = moved.get("point", "hit")?.data;
      const hit = out.add("point", "hit", { group: true }).data;
      // The points not dropped keep whatever `hit` they had.
      const hadHit = g.get("point", "hit");
      if (hadHit?.group) hit.set(hadHit.data);
      members.forEach((i, k) => {
        P1.set(M.subarray(k * 3, k * 3 + 3), i * 3);
        if (hitIn) hit[i] = hitIn[k]!;
      });
      return out;
    },
  },
  {
    type: "filmOnSurface",
    version: 1,
    label: "Film on Surface",
    category: "Surface",
    inputs: ["Surface", "Sources", "Side Guide"],
    houdini: "A decal from a distance field: the surface's triangles cut finer where it reaches, Clip along its contour",
    blender: "Subdivide where a proximity field reaches, then Delete Geometry along its value",
    summary: "A film laid over the Surface input's polygons (a room's own walls and floors, World's output) the way a game lays a decal: the triangles split along their longest edge down to Max Edge only where the film can reach, each point given how far inside it is from discs at the Sources' points (each reaching its Reach attribute, with a Core band the noise never takes away, carrying its Age), cut along that value's contour and lifted off the surface. Its points get normal, age and edge (how far inside, 0 along its line: a tide line). Side: the side each triangle faces, the other, or with a Side Guide wired in, the side where the guide's nearest point (Guide Offset off the surface that way, within Guide Radius) holds a finite Guide Attribute (a growth skin with the distance its growth reached along it, so a thin wall's far face, reached only past the film's reach, gets none). A growth's film, a stain, moss, a scorch. geo's filmOnSurface.",
    params: [
      { name: "reach", label: "Reach Attribute", kind: "string", default: "reach" },
      { name: "core", label: "Core Attribute", kind: "string", default: "core" },
      { name: "age", label: "Age Attribute", kind: "string", default: "age" },
      { name: "maxEdge", label: "Max Edge", kind: "number", default: 0.035, min: 0.002, step: 0.005, length: true },
      { name: "lift", label: "Lift", kind: "number", default: 0.003, min: 0, step: 0.001, length: true },
      { name: "noise", label: "Noise", kind: "number", default: 0, min: 0, step: 0.005, length: true },
      { name: "noiseFrequency", label: "Noise Frequency", kind: "number", default: 14, min: 0, step: 1 },
      { name: "noiseOctaves", label: "Noise Octaves", kind: "integer", default: 2, min: 1, max: 6 },
      { name: "noiseSeed", label: "Noise Seed", kind: "integer", default: 1, min: 0 },
      { name: "side", label: "Side", kind: "choice", default: "normal", choices: ["normal", "flipped"] },
      { name: "guideAttribute", label: "Guide Attribute", kind: "string", default: "" },
      { name: "guideOffset", label: "Guide Offset", kind: "number", default: 0.0375, min: 0, step: 0.005, length: true },
      { name: "guideRadius", label: "Guide Radius", kind: "number", default: 0.05, min: 0, step: 0.005, length: true },
    ],
    run: (inputs, p) => {
      const world = inputs[0];
      const sources = inputs[1];
      if (!world || !sources || !sources.pointCount) return empty();
      const guide = inputs[2];
      const attribute = str(p, "guideAttribute", "");
      if (guide && !attribute) throw new Error("a Side Guide needs the Guide Attribute it holds (finite where the film may lie)");
      const amplitude = Math.max(0, num(p, "noise", 0));
      return filmOnSurface(world, sources, {
        reach: str(p, "reach", "reach") || "reach",
        core: str(p, "core", "core") || "core",
        age: str(p, "age", "age") || "age",
        maxEdge: Math.max(0.002, num(p, "maxEdge", 0.035)),
        lift: Math.max(0, num(p, "lift", 0.003)),
        ...(amplitude > 0 ? { noise: { amplitude, frequency: num(p, "noiseFrequency", 14), octaves: int(p, "noiseOctaves", 2), seed: int(p, "noiseSeed", 1) } } : {}),
        side: guide ? { guide, attribute, offset: Math.max(0, num(p, "guideOffset", 0.0375)), radius: Math.max(0, num(p, "guideRadius", 0.05)) } : str(p, "side", "normal") === "flipped" ? "flipped" : "normal",
      });
    },
  },
  {
    type: "volumeFromMesh",
    version: 1,
    label: "Volume from Mesh",
    category: "Surface",
    inputs: ["Mesh"],
    houdini: "VDB from Polygons (a distance VDB)",
    blender: "Mesh to Volume (as a distance)",
    summary: "A distance field round a mesh's polygons (each point's distance from the nearest triangle, within a band of a few voxels), handed on as the geometry's volume field in place of any it carried, the mesh unchanged: what Volume Occlusion reads a surface's folds from, and Sample Volume reads distances from. Signed, a closed mesh has an inside (its distances are under nought there), so that Combine Volumes can add, cut and cross it and Mesh from Volume give it a skin; an inner shell is a hollow only when its faces are turned inward.",
    // Signed fills the inside too, a volume's work and not a surface's.
    slow: (p) => p.signed === true,
    params: [
      { name: "voxel", label: "Voxel Size", kind: "number", default: 0.015, min: 0.002, step: 0.001, length: true },
      { name: "band", label: "Band (voxels)", kind: "integer", default: 3, min: 1, max: 64 },
      // Off unless asked for: a graph saved before it was here cooks to the same numbers.
      { name: "signed", label: "Signed (a closed mesh)", kind: "boolean", default: false },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const P = g.get("point", "position")?.data;
      if (!P) return g;
      const tris: number[] = [];
      for (let prim = 0; prim < g.primitiveCount; prim++) {
        if (g.kindOf(prim) !== "polygon") continue;
        const pts = [...g.primitivePoints(prim)];
        for (let i = 1; i + 1 < pts.length; i++)
          for (const q of [pts[0]!, pts[i]!, pts[i + 1]!]) tris.push(P[q * 3]!, P[q * 3 + 1]!, P[q * 3 + 2]!);
      }
      if (bool(p, "signed")) return withField(g, signedVolume(tris, voxelOf(p, 0.015), Math.max(1, int(p, "band", 3))));
      if (!tris.length) return withField(g, new SparseField(Math.max(0.002, num(p, "voxel", 0.015)), 1e3));
      const field = markUnsigned(trianglesField(tris, { voxel: Math.max(0.002, num(p, "voxel", 0.015)), band: Math.max(1, int(p, "band", 3)) }));
      // In place of any field the input carried: what reads the geometry's field takes the first.
      return withField(g, field);
    },
  },
  {
    type: "volumeOcclusion",
    version: 1,
    label: "Volume Occlusion",
    category: "Surface",
    inputs: ["Geometry", "Field"],
    houdini: "Ambient occlusion from an SDF (a wrangle reading volumesample along N)",
    blender: "Ambient Occlusion, baked into an attribute",
    summary: "How shut in each point is, from the Field input's distance field (distance-field ambient occlusion): the field read 8, 16 and 30 mm out along the point's normal against how far out that is, 0 on a crest or a flat, more in a fold. Written as a point attribute. A growth may shade its heart by max(0.35, 1 − 1.4 × occlusion), so the creases between nodules darken. geo's volumeOcclusion.",
    params: [{ name: "attribute", label: "Attribute", kind: "string", default: "occlusion" }],
    run: (inputs, p) => {
      const g = first(inputs);
      const field = inputs[1] ? volumeOf(inputs[1], "field") : undefined;
      if (!field) throw new Error("reads a distance field: wire one into Field (Volume from Mesh makes one)");
      if (!g.pointCount) return g;
      return volumeOcclusion(g, field, { attribute: str(p, "attribute", "occlusion") || "occlusion" });
    },
  },
  {
    type: "sampleVolume",
    version: 1,
    label: "Sample Volume",
    category: "Surface",
    inputs: ["Geometry", "Field"],
    houdini: "Volume Sample (volumesample in a wrangle)",
    blender: "Sample Volume",
    summary: "The Field input's distance field read at each point (moved Offset along its normal first, when given), written as a point attribute: how far each point stands from what the field was made of (the room's walls, from Skin from Triangles' field). geo's sampleVolume.",
    params: [
      { name: "attribute", label: "Attribute", kind: "string", default: "field" },
      { name: "offset", label: "Offset", kind: "number", default: 0, step: 0.001, length: true },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const field = inputs[1] ? volumeOf(inputs[1], "field") : undefined;
      if (!field) throw new Error("reads a distance field: wire one into Field (Skin from Triangles or Volume from Mesh makes one)");
      if (!g.pointCount) return g;
      const offset = num(p, "offset", 0);
      return sampleVolume(g, field, { attribute: str(p, "attribute", "field") || "field", ...(offset ? { offset } : {}) });
    },
  },
  {
    type: "projectOntoSurface",
    version: 1,
    label: "Project onto Surface",
    category: "Surface",
    inputs: ["Points", "Surface"],
    houdini: "Ray (minimum distance off, along a direction attribute)",
    blender: "Raycast into Set Position",
    summary: "Points (of a group, or all) cast along a direction attribute onto the Surface input's own polygons, from From out back toward themselves and on to To, landed where they first meet a face and set Offset off it along that face's normal (turned toward where the ray came from, so the faces' winding doesn't matter); a point that meets nothing stays where it was. Up, when named, gets the face's normal, leaned toward the direction by Lean. Lands on the world's real faces what a coarse field can't place: a 5 cm field holds no gap between a wall panel and the wall 2.4 cm behind it, and points settled on it ended behind the panel. Take the direction from something smooth (a skin's normals), not a coarse field's gradient. geo's projectOntoSurface.",
    params: [
      { name: "group", label: "Point Group", kind: "string", default: "" },
      { name: "direction", label: "Direction Attribute", kind: "string", default: "normal" },
      { name: "from", label: "From", kind: "number", default: 0.06, step: 0.01, length: true },
      { name: "to", label: "To", kind: "number", default: -0.02, step: 0.01, length: true },
      { name: "offset", label: "Offset Attribute", kind: "string", default: "" },
      { name: "offsetScale", label: "Offset (or its scale)", kind: "number", default: 0, step: 0.001 },
      { name: "up", label: "Up Attribute (written)", kind: "string", default: "" },
      { name: "lean", label: "Lean", kind: "number", default: 0, min: 0, max: 1, step: 0.05 },
      // A landing further than this from the point (before the offset) counts as a miss (geo 0.3.9's maxMove): at a
      // concave corner the outward direction runs diagonal and the ray takes the other face, 6 cm off. 0: no limit.
      { name: "maxMove", label: "At Most Moved", kind: "number", default: 0, min: 0, step: 0.005, length: true },
    ],
    run: (inputs, p) => {
      const g = first(inputs);
      const surface = inputs[1];
      if (!surface) throw new Error("lands points on a surface's polygons: wire one into Surface (World's output)");
      if (!g.pointCount) return g;
      const groupName = str(p, "group", "");
      const group = groupName ? g.get("point", groupName) : undefined;
      if (groupName && !group) throw new Error(`there is no point group "${groupName}"`);
      const offsetName = str(p, "offset", "");
      const up = str(p, "up", "");
      const options = {
        direction: str(p, "direction", "normal") || "normal",
        from: num(p, "from", 0.06),
        to: num(p, "to", -0.02),
        ...(offsetName ? { offset: offsetName, offsetScale: num(p, "offsetScale", 0) } : { offset: num(p, "offsetScale", 0) }),
        ...(up ? { up, lean: clamp(num(p, "lean", 0), 0, 1) } : {}),
        ...(num(p, "maxMove", 0) > 0 ? { maxMove: num(p, "maxMove", 0) } : {}),
      };
      const moved = projectOntoSurface(g, surface, options);
      if (!group) return moved;
      // Only the group's points move: the others are put back, with their own up.
      const P0 = g.get("point", "position")!.data;
      const P1 = moved.write("point", "position").data;
      const U0 = up ? g.get("point", up) : undefined;
      const U1 = up ? moved.write("point", up).data : undefined;
      for (let i = 0; i < g.pointCount; i++) {
        if (group.data[i]) continue;
        P1.set(P0.subarray(i * 3, i * 3 + 3), i * 3);
        // An up the input didn't have is left empty for a point that wasn't landed, not the face it would have met.
        if (U1) U1.set(U0 ? U0.data.subarray(i * 3, i * 3 + 3) : [0, 0, 0], i * 3);
      }
      return moved;
    },
  },
];
