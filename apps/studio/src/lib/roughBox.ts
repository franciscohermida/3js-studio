// About how large an object is, told from its settings without cooking it: what the views draw as a box while a worker cooks the
// object itself (waiting.ts). Roughly right is enough, so a chamfer or a smooth is passed over; what can't be told cheaply (copies
// along a spline, a loft, a graph) is null, and gets no box.
import { MAX_TO_THREE, objectSpace, operandsOf, recordFor } from "@3js-studio/cook";
import { baseObjectOf, type Id, isShown, metresPerUnit, type ModifierRecord, type Params, type SceneDocument } from "@3js-studio/scene";
import * as THREE from "three";

const num = (p: Record<string, unknown>, name: string): number => (typeof p[name] === "number" ? (p[name] as number) : 0);
const box = (x: number, y: number, z0: number, z1: number) => new THREE.Box3(new THREE.Vector3(-Math.abs(x), -Math.abs(y), Math.min(z0, z1)), new THREE.Vector3(Math.abs(x), Math.abs(y), Math.max(z0, z1)));

function primitiveBox(type: string, p: Params): THREE.Box3 | null {
  const height = num(p, "height");
  const r = num(p, "radius");
  const widest = Math.max(Math.abs(num(p, "radius1")), Math.abs(num(p, "radius2")));
  switch (type) {
    case "box":
      return box(num(p, "width") / 2, num(p, "length") / 2, 0, height);
    case "plane":
      return box(num(p, "width") / 2, num(p, "length") / 2, 0, 0);
    case "pyramid":
      return box(num(p, "width") / 2, num(p, "depth") / 2, 0, height);
    case "cylinder":
      return box(r, r, 0, height);
    case "cone":
    case "tube":
      return box(widest, widest, 0, height);
    case "sphere":
    case "geosphere":
      return p.baseToPivot === true ? box(r, r, 0, 2 * r) : box(r, r, -r, r);
    case "torus": {
      const across = Math.abs(num(p, "radius1")) + Math.abs(num(p, "radius2"));
      return box(across, across, -num(p, "radius2"), num(p, "radius2"));
    }
    case "teapot":
      return box(1.5 * r, r, 0, 1.575 * r);
    default:
      return null;
  }
}

/** A parametric shape's outline, flat but for a helix. */
function shapeBox(type: string, p: Params): THREE.Box3 | null {
  const r = Math.max(Math.abs(num(p, "radius")), Math.abs(num(p, "radius1")), Math.abs(num(p, "radius2")));
  if (type === "helix") return box(r, r, 0, num(p, "height"));
  if (["circle", "arc", "ngon", "donut", "star"].includes(type)) return box(r, r, 0, 0);
  // Text's outlines need its font.
  const [width, length] = [num(p, "width"), num(p, "length")];
  return width && length ? box(width / 2, length / 2, 0, 0) : null;
}

/** The most points read of a mesh: a heavy one is looked at here and there. */
const POINTS = 20_000;

/** Modifiers that leave an object about as large as it was. */
const KEEPS = new Set(["chamfer", "smartbevel", "smooth", "uvwmap", "unwrap", "material", "normal", "vertexweld", "capholes", "turbosmooth", "meshsmooth", "relax", "polyselect", "editpoly", "noise", "wave", "ripple", "twist", "taper", "spherify", "splinechamfer", "normalizespline", "editspline", "sweep"]);
/** Boolean operations that add nothing outside what they are done to. */
const CUTS = new Set(["subtract", "split"]);

/** The boxes of one document's objects, each worked out once. `sceneOf` gives the documents it places, already read. */
export function roughBoxes(doc: SceneDocument, sceneOf: (file: string) => SceneDocument | null = () => null, depth = 0) {
  const known = new Map<Id, THREE.Box3 | null>();

  /** An object's box in its own space (Max's, Z up), where its stack ends; null when that isn't cheap to tell. */
  const of = (object: Id): THREE.Box3 | null => {
    const held = known.get(object);
    if (held !== undefined) return held;
    // What reads itself, however many steps away, has no box.
    known.set(object, null);
    const o = doc.objects[object];
    let b = o ? baseBox(object) : null;
    for (const id of o?.modifiers ?? []) {
      const m = doc.modifiers[id];
      if (b && m?.enabled) b = after(b, recordFor(o, m), object);
    }
    if (b && ![...b.min.toArray(), ...b.max.toArray()].every(Number.isFinite)) b = null;
    known.set(object, b);
    return b;
  };

  const baseBox = (object: Id): THREE.Box3 | null => {
    const { base } = doc.objects[object]!;
    if (base.kind === "primitive") return primitiveBox(base.type, base.params);
    if (base.kind === "shape") return shapeBox(base.type, base.params);
    if (base.kind === "reference") return of(base.object)?.clone() ?? null;
    const b = new THREE.Box3();
    const p = new THREE.Vector3();
    if (base.kind === "poly") {
      const { positions } = base.mesh;
      const step = 3 * Math.ceil(positions.length / 3 / POINTS);
      for (let i = 0; i + 2 < positions.length; i += step) b.expandByPoint(p.set(positions[i]!, positions[i + 1]!, positions[i + 2]!));
    } else if (base.kind === "spline") {
      for (const s of (base.shape as { splines: { knots: { point: number[] }[] }[] }).splines) for (const k of s.knots) b.expandByPoint(p.fromArray(k.point));
    } else if (base.kind === "scene" && depth < 8) {
      const placed = sceneOf(base.file);
      const inside = placed && wholeBox(placed, sceneOf, depth + 1);
      if (!inside) return null;
      // The placed scene stands on three's axes and in its own unit; this box is in the node's Max space.
      const k = metresPerUnit(placed) / metresPerUnit(doc);
      return inside.clone().applyMatrix4(MAX_TO_THREE.clone().invert().scale(new THREE.Vector3(k, k, k)));
    }
    return b.isEmpty() ? null : b;
  };

  /** What a modifier makes of a box, or null. */
  const after = (b: THREE.Box3, m: ModifierRecord, object: Id): THREE.Box3 | null => {
    const p = m.params as Record<string, unknown>;
    if (KEEPS.has(m.type)) return b;
    switch (m.type) {
      case "extrude":
        b.min.z += Math.min(0, num(p, "amount"));
        b.max.z += Math.max(0, num(p, "amount"));
        return b;
      case "bevel": {
        const levels = [1, ...(p.useLevel2 ? [2] : []), ...(p.useLevel3 ? [3] : [])];
        const height = levels.reduce((sum, k) => sum + num(p, `height${k}`), 0);
        b.min.z += Math.min(0, height);
        b.max.z += Math.max(0, height);
        return b;
      }
      case "renderablespline":
        return b.expandByScalar(num(p, "thickness") / 2);
      case "shell":
        return b.expandByScalar(Math.max(0, num(p, "outer")));
      case "push":
        return b.expandByScalar(Math.max(0, num(p, "amount")));
      case "lathe": {
        // Turned about one of its own axes, as far out as the shape reaches from it.
        const about = Array.isArray(p.axis) ? (p.axis as number[]) : [0, 1, 0];
        const along = about.findIndex((v) => Math.abs(v) > 0.999);
        if (along < 0) return null;
        const at = new THREE.Vector3(...(Array.isArray(p.origin) ? (p.origin as [number, number, number]) : ([0, 0, 0] as const)));
        const reach = Math.hypot(...[0, 1, 2].filter((k) => k !== along).map((k) => Math.max(Math.abs(b.min.getComponent(k) - at.getComponent(k)), Math.abs(b.max.getComponent(k) - at.getComponent(k)))));
        for (const k of [0, 1, 2]) {
          if (k === along) continue;
          b.min.setComponent(k, at.getComponent(k) - reach);
          b.max.setComponent(k, at.getComponent(k) + reach);
        }
        return b;
      }
      case "ffd": {
        // Its lattice's points, spread over the box: what is inside stays inside them.
        const points = p.points as [number, number, number][] | undefined;
        if (p.context || !Array.isArray(points) || !points.length) return b;
        const over = Array.isArray(p.extent) ? new THREE.Box3(new THREE.Vector3(...(p.extent as number[][])[0]! as [number, number, number]), new THREE.Vector3(...(p.extent as number[][])[1]! as [number, number, number])) : b;
        const size = over.getSize(new THREE.Vector3());
        return new THREE.Box3().setFromPoints(points.map((at) => new THREE.Vector3(...at).multiply(size).add(over.min)));
      }
      case "xform": {
        const rows = p.matrix as number[][] | undefined;
        if (!Array.isArray(rows)) return b;
        const matrix = rowsMatrix(rows);
        const frame = (p.context as { frame?: number[][] } | undefined)?.frame;
        if (!frame) return b.applyMatrix4(matrix);
        const into = rowsMatrix(frame);
        return b.applyMatrix4(into.clone().invert().multiply(matrix).multiply(into));
      }
      case "boolean": {
        const owner = Object.values(doc.nodes).find((n) => n.object === object);
        if (!owner) return b;
        const into = objectSpace(doc, owner.id).invert();
        for (const operand of operandsOf(m)) {
          const node = doc.nodes[operand.id];
          if (operand.enabled === false || CUTS.has(operand.operation) || !node?.object) continue;
          const other = of(node.object)?.clone().applyMatrix4(into.clone().multiply(objectSpace(doc, node.id)));
          if (!other) continue;
          if (operand.operation !== "intersect") b.union(other);
          else if (b.intersectsBox(other)) b.intersect(other);
        }
        return b;
      }
      default:
        return null;
    }
  };

  return of;
}

/** Four rows, the three axes and the place, as the engine keeps a matrix. */
const rowsMatrix = (rows: number[][]) => new THREE.Matrix4().makeBasis(...([0, 1, 2].map((k) => new THREE.Vector3(...(rows[k] as [number, number, number]))) as [THREE.Vector3, THREE.Vector3, THREE.Vector3])).setPosition(...(rows[3] as [number, number, number]));

const whole = new WeakMap<SceneDocument, THREE.Box3 | null>();
/** Everything a placed scene shows, in its own world (three's axes, its own unit); kept while the document is. */
function wholeBox(doc: SceneDocument, sceneOf: (file: string) => SceneDocument | null, depth: number): THREE.Box3 | null {
  const held = whole.get(doc);
  if (held !== undefined) return held;
  const of = roughBoxes(doc, sceneOf, depth);
  const all = new THREE.Box3();
  for (const node of Object.values(doc.nodes)) {
    if (!node.object || !isShown(doc, node)) continue;
    const kind = baseObjectOf(doc, node.object)?.base.kind;
    if (kind === "light" || kind === "camera" || kind === "helper") continue;
    const b = of(node.object);
    if (b) all.union(b.clone().applyMatrix4(objectSpace(doc, node.id)));
  }
  const out = all.isEmpty() ? null : all;
  whole.set(doc, out);
  return out;
}
