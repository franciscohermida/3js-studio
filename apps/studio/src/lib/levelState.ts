// The sub-object level's state, shared by the modules that act at a level (subobjects.ts, the poly
// operations, soft selection, named sets): which row and level is on, what is picked there, and the
// Selection and Soft Selection rollouts' switches. A leaf: it imports nothing of the app, so the
// modules that read it don't import each other for it.
import type { PolyLevel } from "@3js-studio/poly";
import type { Id, PolyMesh } from "@3js-studio/scene";
import type { SplineShape } from "@open-formats/three-modifiers";
import { reactive, ref, shallowRef } from "vue";

export type SubLevel = "gizmo" | "center" | "points" | "lattice" | "volume" | "mirror" | "knot" | "segment" | "spline" | PolyLevel;

/** The level in use: which node's which row (a modifier's id, or "base"), at which level; null for the object. */
export const subObject = shallowRef<{ node: Id; modifier: Id | "base"; level: SubLevel } | null>(null);
/** What is picked at the level: control points, or a poly's vertices, edges or polygons, by index. */
export const pickedPoints = ref<Set<number>>(new Set());

/**
 * An edit run live (liveEdit.ts: a caddy, a live spinner, a drag mode), drawn outside the document until it is kept: an
 * Editable Poly's mesh or an Editable Spline's shape in place of the base's, or an Edit Poly's or Edit Spline's steps with
 * the edit at the end. The drawing and the level read it.
 */
export interface EditPreview {
  object: Id;
  modifier: Id | "base";
  mesh?: PolyMesh;
  shape?: SplineShape;
  steps?: readonly unknown[];
}
export const editPreview = shallowRef<EditPreview | null>(null);

/** Editable Poly's Selection rollout switches. */
export const polyOptions = reactive({ ignoreBackfacing: false, byVertex: false });
/** Max's Soft Selection rollout: off by default; Falloff 20, Pinch 0, Bubble 0, Edge Distance off at 1. */
/**
 * Edit Spline's amounts (in the scene's unit: lib/units.ts). Weld's threshold and Divide's count are kept between uses, as
 * Max keeps them; Fillet's, Chamfer's and Outline's are live spinners that go back to 0 once used, as Max's do (splines.ts).
 */
export const splineAmounts = reactive({ weld: 0.1, fillet: 0, chamfer: 0, outline: 0, divide: 1 });
export const softSelection = reactive({ on: false, falloff: 20, pinch: 0, bubble: 0, edgeDistance: false, edges: 1 });
