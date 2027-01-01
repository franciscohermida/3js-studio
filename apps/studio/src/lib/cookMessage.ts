// An object's cooked geometry as a worker sends it to the page (sceneView.ts `cookOnly`, `cookOffPage`): its surface's attributes,
// index, groups and the engine's notes on it (`userData`), or, for what is still a shape, its lines. The arrays go across as they
// are, so the page draws exactly what the worker's stack made.
import * as THREE from "three";

export interface CookedGeometry {
  attributes: [name: string, array: THREE.TypedArray, itemSize: number, normalized: boolean][];
  index: THREE.TypedArray | null;
  groups: { start: number; count: number; materialIndex?: number }[];
  userData: Record<string, unknown>;
  /** Its bounds (centre and radius), when the worker worked them out. */
  sphere?: [number, number, number, number];
}

export interface CookedObject {
  /** What the page's Evaluated keeps as its base (`own`, or the Reference's source and version). */
  base: string;
  /** A surface (whose edges the page makes from its polygon edges, as sceneView does), or a shape's lines. */
  surface?: CookedGeometry;
  lines?: CookedGeometry;
  /**
   * What the engine said of each modifier row (an error, or a note on one that works) and the sub-object selection leaving it
   * (its level, the parts picked, the more vertices soft selection reaches), for the Modify panel; `base` is the base's.
   * A Boolean's row also has its operands' notes (`operandNotes`: one applied that did nothing useful), by the operand's id.
   */
  rows: { error: string | null; note: string | null; selection: PassedSelection | null; operandNotes?: OperandNote[] }[];
  base_selection?: PassedSelection | null;
}

/** A Boolean operand the engine applied that did nothing useful (a cut that missed), by the operand's id. */
export interface OperandNote {
  id: string;
  note: string;
}

/** A sub-object selection on its way up a stack, as the Modify panel marks its rows (stacks.ts `selectionAt`). */
export interface PassedSelection {
  level: string;
  count: number;
  soft: number;
}

/** A stack's selection at a row (`stack.selection(index)`), in brief. */
export function passedSelection(s: { level: string; indices: ArrayLike<number>; weights: ArrayLike<number> } | null | undefined): PassedSelection | null {
  if (!s) return null;
  const weights = Array.from(s.weights);
  const picked = weights.filter((w) => w >= 1).length;
  return { level: s.level, count: s.indices.length, soft: weights.filter((w) => w > 0).length - picked };
}

/** A geometry as a message: its arrays as they are (the caller copies it to send it). */
export function toCooked(geometry: THREE.BufferGeometry): CookedGeometry {
  const attributes: CookedGeometry["attributes"] = [];
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const plain = (attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (attribute as THREE.InterleavedBufferAttribute).clone() : (attribute as THREE.BufferAttribute);
    attributes.push([name, plain.array, plain.itemSize, plain.normalized]);
  }
  return { attributes, index: geometry.index?.array ?? null, groups: geometry.groups.map((g) => ({ ...g })), userData: geometry.userData };
}

/** Every buffer a message holds (its attributes, its index, the arrays in its notes), to give away with it. */
export function buffersOf(cooked: Pick<CookedObject, "surface" | "lines">): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  const take = (v: unknown, depth: number) => {
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer) out.add(v.buffer);
    } else if (v && typeof v === "object" && depth < 4) for (const x of Array.isArray(v) ? v : Object.values(v)) take(x, depth + 1);
  };
  for (const g of [cooked.surface, cooked.lines]) if (g) take([g.attributes.map((a) => a[1]), g.index, g.userData], 0);
  return [...out];
}

/** The message as a geometry again. */
export function fromCooked(c: CookedGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  for (const [name, array, itemSize, normalized] of c.attributes) geometry.setAttribute(name, new THREE.BufferAttribute(array, itemSize, normalized));
  if (c.index) geometry.setIndex(new THREE.BufferAttribute(c.index, 1));
  for (const g of c.groups) geometry.addGroup(g.start, g.count, g.materialIndex);
  geometry.userData = c.userData;
  if (c.sphere) geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(c.sphere[0], c.sphere[1], c.sphere[2]), c.sphere[3]);
  return geometry;
}
