// What every modifier family's sub-object levels share (one file per family beside this one): the
// frame a level works in, a handler's shape, Max's matrix rows, and the drawing helpers. subobjects.ts
// finds a row's handler by the modifier's type and runs the levels through it.
import type { Id, PolyMesh } from "@3js-studio/scene";
import type { SplineShape } from "@open-formats/three-modifiers";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";

import type { SubLevel } from "../levelState.ts";

export type Vec3 = [number, number, number];
export type Matrix = [Vec3, Vec3, Vec3, Vec3];
export type Level = { id: SubLevel; label: string; editable: boolean; note?: string };
export type GizmoMode = "translate" | "rotate" | "scale";

/** Max's colours: a modifier's gizmo in orange, the level in use in yellow. */
export const ORANGE = 0xf0a23e;
export const YELLOW = 0xf0d35e;

/** The row a level works on, as subobjects.ts finds it for the one selected node. */
export interface Frame {
  node: Id;
  object: Id;
  modifier: Id | "base";
  /** The modifier's type ("editpoly" for an Edit Poly), or "poly" for an Editable Poly base. */
  type: string;
  params: Record<string, unknown>;
  mesh: PolyMesh | null;
  /** An Editable Spline's or Edit Spline's splines, as the row leaves them. */
  shape?: SplineShape;
  /** The node's object space (Max's, Z up) in the world. */
  space: THREE.Matrix4;
  /** The box the modifier spreads over, in the gizmo's frame. */
  min: THREE.Vector3;
  max: THREE.Vector3;
  /** The gizmo's frame in object space: Bend, Twist and Taper's `gizmo`, UVW Map's placement, XForm's matrix; identity otherwise. */
  gizmo: THREE.Matrix4;
  /**
   * A poly level's mesh as the views show it: with Show End Result on and only modifiers above that
   * keep its vertices and polygons (a Bend, an FFD), the same parts where the end result puts them,
   * so picks, ticks and the gizmo land on what is seen, as in Max. Absent when it is the level's own.
   */
  shown?: PolyMesh;
  /** The box the modifier spreads over, in object space (a stored extent, the selection's box coming up, or the mesh's). */
  extent?: THREE.Box3;
}

/** A modifier family's levels: one of these per family, in its own file. */
export interface LevelHandler {
  /** The modifier types it serves. */
  types: string[];
  levels: Level[];
  /** The gizmo's frame and box from the modifier's settings and the box of what is below it (object space). */
  frame(params: Record<string, unknown>, below: THREE.Box3, fitted: boolean): { min: THREE.Vector3; max: THREE.Vector3; gizmo: THREE.Matrix4 };
  /** What the row draws in the views (in object space; `toWorld` places it), the level in use, if any, in yellow. */
  draw(f: Frame, level: SubLevel | null, picked: Set<number>, add: (o: THREE.Object3D) => void, toWorld: (p: THREE.Vector3) => THREE.Vector3): void;
  /** Where the gizmo goes at a level (object space), the tool it allows and its turn (Max's axes when left out); null for no gizmo. */
  gizmo(f: Frame, level: SubLevel, mode: GizmoMode, picked: Set<number>): { at: THREE.Vector3; mode: GizmoMode; turn?: THREE.Quaternion } | null;
  /** A drag at a level: `change` is the drag in object space, `start` the frame as the drag began; writes go through `set` (a key of the modifier's params). */
  apply(start: Frame, level: SubLevel, change: THREE.Matrix4, picked: Set<number>, set: (key: string, value: unknown) => void, options?: { shift: boolean; ctrl: boolean }): void;
  /**
   * The parts a click or a region picks at a level, in object space (FFD's control points); none for levels
   * without parts. A part's index is its pick's, and the list may have gaps. A region takes fewer (`region`).
   */
  points?(f: Frame, level: SubLevel, picked?: Set<number>, region?: boolean): THREE.Vector3[];
  /** For parts that are lines (a spline's segments): a click takes the nearest line and a region any of its points, by the part's index. */
  lines?(f: Frame, level: SubLevel): THREE.Vector3[][] | null;
  /** The label of a drag's undo step at a level. */
  dragLabel?(level: SubLevel): string;
}

/** A modifier's matrix (rows x, y, z, then the move: a point is a row vector) as a three matrix, and back. */
export const fromRows = (m: Matrix | undefined | null) => (m ? new THREE.Matrix4().makeBasis(new THREE.Vector3(...m[0]), new THREE.Vector3(...m[1]), new THREE.Vector3(...m[2])).setPosition(...m[3]) : new THREE.Matrix4());
export const toRows = (g: THREE.Matrix4): Matrix => {
  const e = g.elements;
  return [
    [e[0]!, e[1]!, e[2]!],
    [e[4]!, e[5]!, e[6]!],
    [e[8]!, e[9]!, e[10]!],
    [e[12]!, e[13]!, e[14]!],
  ];
};

export const sizeOf = (f: Frame) => f.max.clone().sub(f.min);
export const middleOf = (f: Frame) => f.min.clone().add(f.max).multiplyScalar(0.5);

/** A level's lines over the views, never hidden by the surface. */
export function line(points: THREE.Vector3[], color: number) {
  const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color, depthTest: false }));
  l.layers.set(LAYER.overlay);
  l.renderOrder = 150;
  return l;
}

/** A box's twelve edges as line pairs. */
export function boxLines(min: THREE.Vector3, max: THREE.Vector3): THREE.Vector3[] {
  const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z));
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) out.push(c[i]!, c[i | bit]!);
  return out;
}

/** The Gizmo level, as every family with a gizmo has it: at the box's middle, turned with the gizmo. */
export function gizmoLevel(f: Frame, mode: GizmoMode) {
  return {
    at: middleOf(f).applyMatrix4(f.gizmo),
    mode,
    turn: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(f.space.clone().multiply(f.gizmo))),
  };
}
