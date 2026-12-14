// The Make operators (the editor's category of that name). Part of packages/cook's procedural graphs (graph.ts
// re-exports them; docs/graphs.md).
import { geometryFromMesh, icosphere, type V3 } from "@open-formats/geo";
import { type GraphOperator } from "../types.ts";
import { num, int, clamp, polygons, empty } from "../util.ts";

export const MAKE: GraphOperator[] = [
  {
    type: "grid",
    version: 1,
    label: "Grid",
    category: "Make",
    inputs: [],
    houdini: "Grid",
    blender: "Grid",
    summary: "A flat grid of quads, lying on the ground.",
    params: [
      { name: "width", label: "Width", kind: "number", default: 4, min: 0, step: 0.1, length: true },
      { name: "length", label: "Length", kind: "number", default: 4, min: 0, step: 0.1, length: true },
      { name: "columns", label: "Columns", kind: "integer", default: 20, min: 1, max: 500 },
      { name: "rows", label: "Rows", kind: "integer", default: 20, min: 1, max: 500 },
    ],
    run: (_i, p) => {
      const w = num(p, "width", 4), l = num(p, "length", 4);
      const cols = clamp(int(p, "columns", 20), 1, 500), rows = clamp(int(p, "rows", 20), 1, 500);
      const points: number[] = [];
      for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) points.push((i / cols - 0.5) * w, (j / rows - 0.5) * l, 0);
      const faces: number[][] = [];
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) faces.push([j * (cols + 1) + i, j * (cols + 1) + i + 1, (j + 1) * (cols + 1) + i + 1, (j + 1) * (cols + 1) + i]);
      return polygons(points, faces);
    },
  },
  {
    type: "box",
    version: 1,
    label: "Box",
    category: "Make",
    inputs: [],
    houdini: "Box",
    blender: "Cube",
    summary: "A box standing on the ground, its faces divided.",
    params: [
      { name: "width", label: "Width", kind: "number", default: 1, min: 0, step: 0.05, length: true },
      { name: "length", label: "Length", kind: "number", default: 1, min: 0, step: 0.05, length: true },
      { name: "height", label: "Height", kind: "number", default: 1, min: 0, step: 0.05, length: true },
      { name: "divisions", label: "Divisions", kind: "integer", default: 1, min: 1, max: 100 },
    ],
    run: (_i, p) => {
      const w = num(p, "width", 1), l = num(p, "length", 1), h = num(p, "height", 1);
      const d = clamp(int(p, "divisions", 1), 1, 100);
      // Six divided faces, welded along their edges.
      const index = new Map<string, number>();
      const points: number[] = [];
      const at = (x: number, y: number, z: number) => {
        const k = `${Math.round(x * d * 2)},${Math.round(y * d * 2)},${Math.round(z * d * 2)}`;
        let p = index.get(k);
        if (p === undefined) {
          p = points.length / 3;
          index.set(k, p);
          points.push(x * w, y * l, (z + 0.5) * h);
        }
        return p;
      };
      const faces: number[][] = [];
      // Each face: an origin and two directions, all within the unit box centred on 0.
      const sides: [V3, V3, V3][] = [
        [[-0.5, -0.5, -0.5], [0, 1, 0], [1, 0, 0]],
        [[-0.5, -0.5, 0.5], [1, 0, 0], [0, 1, 0]],
        [[-0.5, -0.5, -0.5], [1, 0, 0], [0, 0, 1]],
        [[0.5, 0.5, -0.5], [-1, 0, 0], [0, 0, 1]],
        [[0.5, -0.5, -0.5], [0, 1, 0], [0, 0, 1]],
        [[-0.5, 0.5, -0.5], [0, -1, 0], [0, 0, 1]],
      ];
      for (const [o, u, v] of sides)
        for (let j = 0; j < d; j++)
          for (let i = 0; i < d; i++) {
            const c = (a: number, b: number) => at(o[0] + (u[0] * a + v[0] * b) / d, o[1] + (u[1] * a + v[1] * b) / d, o[2] + (u[2] * a + v[2] * b) / d);
            faces.push([c(i, j), c(i + 1, j), c(i + 1, j + 1), c(i, j + 1)]);
          }
      return polygons(points, faces);
    },
  },
  {
    type: "sphere",
    version: 1,
    label: "Sphere",
    category: "Make",
    inputs: [],
    houdini: "Sphere (Polygon)",
    blender: "Ico Sphere",
    summary: "A sphere of even triangles, from an icosahedron split again and again.",
    params: [
      { name: "radius", label: "Radius", kind: "number", default: 0.5, min: 0, step: 0.05, length: true },
      { name: "detail", label: "Detail", kind: "integer", default: 3, min: 0, max: 6 },
    ],
    run: (_i, p) => {
      const r = num(p, "radius", 0.5);
      const mesh = icosphere(clamp(int(p, "detail", 3), 0, 6));
      for (let k = 0; k < mesh.positions.length; k++) mesh.positions[k]! *= r;
      return geometryFromMesh({ positions: mesh.positions, indices: mesh.indices, attrs: {} });
    },
  },
  {
    type: "world",
    version: 1,
    label: "World",
    category: "Make",
    inputs: ["Fit To"],
    houdini: "Object Merge of the level (a Houdini Engine world input), bounded by a box",
    blender: "Collection Info",
    summary: "The triangles of what stands around this object, in its own space: the walls, floors and things a growth or a scatter lands on, read in a box: Size across it and Below and Above it about the object, or, with geometry wired into Fit To, the box round that geometry's points grown by Margin (a growth's guides plus its reach, the region it reads). Cooked again when the scene around changes.",
    params: [
      { name: "size", label: "Size", kind: "number", default: 6, min: 0, step: 0.1, length: true },
      { name: "below", label: "Below", kind: "number", default: 1, min: 0, step: 0.1, length: true },
      { name: "above", label: "Above", kind: "number", default: 3, min: 0, step: 0.1, length: true },
      { name: "margin", label: "Margin (with Fit To)", kind: "number", default: 0.5, min: 0, step: 0.05, length: true },
    ],
    run: () => empty(),
  },
  {
    type: "guide",
    version: 1,
    label: "Guide",
    category: "Make",
    inputs: [],
    houdini: "Object Merge of a curve (a Houdini Engine curve input)",
    blender: "Object Info",
    summary: "A Point's place, a Line's knots or a box's corners, in this object's space, by the node's name (in a game, the key the game gives it): what an artist places in the scene to steer the graph (a centre, a path, a patch, bounds). Optional: none there is nothing, not a failure.",
    params: [
      { name: "object", label: "Object", kind: "string", default: "" },
      { name: "optional", label: "Optional", kind: "boolean", default: false },
    ],
    run: () => empty(),
  },
  {
    type: "hostGenerator",
    version: 1,
    label: "Host Generator",
    category: "Make",
    inputs: [],
    houdini: "A digital asset cooked by Houdini Engine",
    blender: "A node group from another file",
    summary: "A host app's generator (a vine, an ivy) cooked with these settings and guides against the world around, its parts in this object's space: the host's tool inside the graph until the core can build it.",
    params: [
      { name: "package", label: "Package", kind: "string", default: "" },
      { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0 },
      { name: "settings", label: "Settings", kind: "json", default: {} },
      { name: "guides", label: "Guides", kind: "json", default: {} },
    ],
    run: () => empty(),
  },
];
