// What `meshQuality`, `ModifierStack.quality` and `ModifierStack.surfaces` give back (crates/geometry/src/quality.rs and
// surface.rs, which say how each is measured).
import type { Vec3 } from "./types.ts";

/** A place to look at, worst first: a point in the mesh's space, and the polygon there when the fault is one's. */
export type QualityPlace<Value extends string> = { at: Vec3; polygon?: number } & Record<Value, number>;

export interface MeshQuality {
  /** The diagonal of its box. */
  size: number;
  vertices: number;
  polygons: number;
  quads: number;
  triangles: number;
  /** Polygons of five corners or more. */
  more: number;
  /** Polygons of no area. */
  empty: number;
  /** Vertices inside the surface where other than four edges meet. Compare it between meshes of about the same count. */
  irregular: { count: number; at: QualityPlace<"edges">[] };
  /** The quads' shape: 1 a square, 0 one with a straight corner, below 0 one folded over. `worst` is what 1 in 100 is worse than; null without quads. */
  quadShape: { worst: number | null; mean: number | null; folded: number; at: QualityPlace<"shape">[] };
  /** Edges with a polygon on one side only. */
  openEdges: { count: number; at: QualityPlace<"length">[] };
  /** Edges with more than two polygons. */
  crowdedEdges: { count: number; at: QualityPlace<"length">[] };
  /**
   * The share of the area whose loops run clean: neither meeting themselves nor turning round more than once. 1 is best.
   * It says nothing of a smooth, organic shape (`note`): near 0 there for good meshes too. Null without quads.
   */
  loops: { simplicity: number; faces: number; edges: number; note: string } | null;
  area: number;
  /** Against the original, when one was given. */
  against?: QualityAgainst;
}

export interface QualityAgainst {
  /** The diagonal of the original's box, which the shares are of. */
  size: number;
  /** The share of the original's sharp edges (over 30 degrees), by length, still there as sharp edges. Null when it has none. */
  edgesKept: number | null;
  edgesLost: QualityPlace<"distance">[];
  /** How far apart the surfaces are, both ways, in the mesh's units: 99 points in 100 are nearer than this. */
  distance: number;
  /** The farthest. */
  distanceMost: number;
  distanceShare: number;
  distanceMostShare: number;
  farthest: QualityPlace<"distance">[];
  /** The mesh's area over the original's. */
  area: number;
}

/**
 * A surface by its size and place, endless. `off`: how far its flat polygons lie off it at most. `polygons`: how many are
 * on it. A cone's `radius` is at `at` and grows by `slope` for each unit along `axis`.
 */
export type ExactSurface = { at: Vec3; polygons: number } & (
  | { kind: "plane"; normal: Vec3 }
  | { kind: "cylinder"; axis: Vec3; radius: number; off: number }
  | { kind: "cone"; axis: Vec3; radius: number; slope: number; off: number }
  | { kind: "sphere"; radius: number; off: number }
  | { kind: "torus"; axis: Vec3; radius: number; tube: number; off: number }
);

export interface MeshSurfaces {
  list: ExactSurface[];
  /** For each polygon, the place of its surface in `list`, from 1; 0 for one on no surface known. */
  polygons: Uint32Array;
  /** The same for each triangle of the level's `geometry()`, in its order. */
  triangles: Uint32Array;
}
