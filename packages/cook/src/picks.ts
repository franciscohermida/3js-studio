// Splines picked for a modifier's setting (Path Deform's path, Array's spline: Max's Pick Path and Pick Spline). The
// document keeps the pick as `{ node }`, the picked node's id, never a copy of its shape: the result follows the spline
// as it is edited or moved, as a Boolean follows its operands. sceneView hands the engine the spline's evaluated shape
// in the space the modifier takes it in, each time it runs the stack. A leaf: sceneView reads it, so it imports no
// studio.ts (docs/embedding.md).
import type { Id, ModifierRecord, Value } from "@3js-studio/scene";
import type { SplineShape } from "@open-formats/three-modifiers";
import * as THREE from "three";

/** The node a setting picked, or null when it holds none (or an inline shape, as a file may). */
export function pickedNode(value: unknown): Id | null {
  return value && typeof value === "object" && !Array.isArray(value) && typeof (value as { node?: unknown }).node === "string" && Object.keys(value).length === 1 ? (value as { node: Id }).node : null;
}

/**
 * Shapes picked into a list (Loft's Get Shape: `shapes: [{ at, node }]`, each at a level of the path): kept by node too,
 * the shape filled in each time the stack runs. An entry holding a shape of its own (from a file) is left as it is.
 */
const PICK_LISTS = new Set(["shapes"]);
const listPick = (item: unknown): Id | null =>
  item && typeof item === "object" && !Array.isArray(item) && typeof (item as { node?: unknown }).node === "string" && !(item as { shape?: unknown }).shape ? (item as { node: Id }).node : null;

/** The nodes a modifier's settings picked, by setting (a list's entries each under the list's name). */
export function picksOf(record: ModifierRecord): { name: string; node: Id }[] {
  return Object.entries(record.params).flatMap(([name, value]) => {
    if (PICK_LISTS.has(name) && Array.isArray(value)) return value.flatMap((item) => (listPick(item) ? [{ name, node: listPick(item)! }] : []));
    const node = pickedNode(value);
    return node ? [{ name, node }] : [];
  });
}

/**
 * The space each modifier takes its picked shape in (open-formats' parameter notes): Path Deform's path in its own
 * space, laid at the pivot, as Max's Path Deform modifier moves its path there; Array's spline where it stands, in the
 * stack's space.
 */
const IN_STACK_SPACE = new Set(["array.referenceSpline"]);
export const inStackSpace = (type: string, name: string) => IN_STACK_SPACE.has(`${type}.${name}`);

/** A shape's knots and handles taken through a matrix. */
export function transformShape(shape: SplineShape, m: THREE.Matrix4): SplineShape {
  const v = new THREE.Vector3();
  const at = (p: unknown) => (Array.isArray(p) && p.length === 3 ? (v.set(p[0] as number, p[1] as number, p[2] as number).applyMatrix4(m).toArray() as [number, number, number]) : p);
  const s = structuredClone(shape) as unknown as { splines: { knots: Record<string, unknown>[] }[] };
  for (const spline of s.splines) for (const knot of spline.knots) for (const key of ["point", "in", "out"]) if (key in knot) knot[key] = at(knot[key]);
  return s as unknown as SplineShape;
}

/** A modifier record with each pick replaced by what `shapeOf` gives for it (null when the spline is gone). */
export function withPickedShapes(record: ModifierRecord, shapeOf: (node: Id, name: string) => SplineShape | null): ModifierRecord {
  const picks = picksOf(record);
  if (!picks.length) return record;
  const params = { ...record.params };
  for (const { name, node } of picks) if (!PICK_LISTS.has(name)) params[name] = (shapeOf(node, name) ?? null) as unknown as Value;
  // A list's entries with their shapes; one whose spline is gone is left out, as Max drops a deleted shape.
  for (const name of PICK_LISTS) {
    const list = params[name];
    if (!Array.isArray(list)) continue;
    params[name] = list.flatMap((item) => {
      const node = listPick(item);
      if (!node) return [item];
      const shape = shapeOf(node, name);
      return shape ? [{ ...(item as object), shape } as unknown as Value] : [];
    }) as unknown as Value;
  }
  return { ...record, params };
}
