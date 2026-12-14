// A generator's guides: what a person places and drags to drive it (a point, a line), kept in the document as nodes
// of their own and handed to the host's code as shapes in three's world (metres, y up).
import type { Id, SceneDocument } from "@3js-studio/scene";
import * as THREE from "three";

import { nodeWorld, objectSpace, type Pivot, type V3 } from "./space.ts";

export type Guide =
  | { kind: "point"; at: V3; facing?: V3 }
  | { kind: "line"; points: V3[] }
  | { kind: "spline"; knots: { kind: "smooth" | "corner"; point: V3 }[]; closed?: boolean }
  | { kind: "rect"; a: V3; b: V3 }
  | { kind: "box"; min: V3; max: V3 };

/** A package's guide, as its host declares it: its key and kind (the studio's spec adds a label and a snap). */
export interface GuideSpec {
  key: string;
  kind: Guide["kind"];
}

/**
 * A point read back from the scene, to the micrometre: going through the views' matrices turns -1 into
 * -0.9999999999999993, and a saved set piece would show that as a change.
 */
export const tidy = (p: THREE.Vector3): V3 => [p.x, p.y, p.z].map((c) => Math.round(c * 1e6) / 1e6 + 0) as V3;

/**
 * A guide as the document holds it, in three's world: a Point helper's place, or a Line's knots (a rect or box its two
 * corners). Null when the node is gone or isn't the kind the spec wants.
 */
export function guideFromDoc(doc: SceneDocument, id: Id | undefined, kind: Guide["kind"]): Guide | null {
  const node = id ? doc.nodes[id] : undefined;
  const object = node?.object ? doc.objects[node.object] : undefined;
  if (!id || !node || !object) return null;
  if (kind === "point") return { kind: "point", at: tidy(new THREE.Vector3().setFromMatrixPosition(nodeWorld(doc, id))) };
  if (object.base.kind !== "spline") return null;
  const space = objectSpace(doc, id);
  const knots = (object.base.shape.splines[0]?.knots ?? []).map((k) => ({ point: tidy(new THREE.Vector3(...k.point).applyMatrix4(space)), smooth: k.kind !== "corner" }));
  if (!knots.length) return null;
  if (kind === "line") return { kind: "line", points: knots.map((k) => k.point) };
  if (kind === "spline") return { kind: "spline", knots: knots.map((k) => ({ kind: k.smooth ? "smooth" : "corner", point: k.point })), closed: !!object.base.shape.splines[0]?.closed };
  const a = knots[0]!.point;
  const b = knots.at(-1)!.point;
  return kind === "rect" ? { kind: "rect", a, b } : { kind: "box", min: a, max: b };
}

/**
 * Where a recipe without a `pivot` works, the same in a host app: the first guide in the package's order that it has (a
 * point's `at`, a line's first point, a spline's first knot, a rect's `a`, a box's `min`), unturned.
 */
export function pivotOf(guides: Record<string, Guide>, specs: readonly GuideSpec[]): Pivot {
  for (const spec of specs) {
    const g = guides[spec.key];
    if (!g) continue;
    const at = g.kind === "point" ? g.at : g.kind === "line" ? g.points[0] : g.kind === "spline" ? g.knots[0]?.point : g.kind === "rect" ? g.a : g.min;
    if (at) return { at: [...at] };
  }
  return { at: [0, 0, 0] };
}
