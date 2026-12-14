// Bend, Twist and Taper's levels: Gizmo (Move, Rotate, Scale place the modifier's `gizmo`; the centre
// travels with it) and Center (Move). The gizmo is drawn as Max draws it: the box deformed by the
// modifier itself.
import { toBytes, fromBytes } from "@3js-studio/poly";
import { type Modifier, ModifierStack } from "@open-formats/three-modifiers";
import * as THREE from "three";

import { boxLines, type Frame, fromRows, gizmoLevel, type LevelHandler, line, type Matrix, ORANGE, sizeOf, toRows, type Vec3, YELLOW } from "./common.ts";

/** The centre in object space: a modifier keeps it in its gizmo's frame. */
const centerOf = (f: Frame) => new THREE.Vector3(...((f.params.center as Vec3 | undefined) ?? [0, 0, 0])).applyMatrix4(f.gizmo);

/**
 * The gizmo deformed: each face of the box is a grid run through the same modifier (its box is the
 * gizmo's, so the modifier spreads over it as over the object); the faces' rims are the lines. Null
 * when the engine refuses.
 */
function deformedBox(f: Frame): THREE.Vector3[] | null {
  const N = 12;
  const positions: number[] = [];
  const polygons: number[][] = [];
  const rims: number[][] = [];
  const span = sizeOf(f);
  for (let a = 0; a < 3; a++)
    for (const side of [0, 1]) {
      const [b, c] = [0, 1, 2].filter((k) => k !== a) as [number, number];
      const first = positions.length / 3;
      const at = (i: number, j: number) => first + i * (N + 1) + j;
      for (let i = 0; i <= N; i++)
        for (let j = 0; j <= N; j++) {
          const p = f.min.clone();
          p.setComponent(a, p.getComponent(a) + side * span.getComponent(a));
          p.setComponent(b, p.getComponent(b) + (i / N) * span.getComponent(b));
          p.setComponent(c, p.getComponent(c) + (j / N) * span.getComponent(c));
          positions.push(...p.applyMatrix4(f.gizmo).toArray());
        }
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) polygons.push([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
      rims.push([...Array.from({ length: N + 1 }, (_, i) => at(i, 0)), ...Array.from({ length: N }, (_, j) => at(N, j + 1)), ...Array.from({ length: N }, (_, i) => at(N - 1 - i, N)), ...Array.from({ length: N }, (_, j) => at(0, N - 1 - j))]);
    }
  let stack: ModifierStack | null = null;
  try {
    stack = ModifierStack.fromMesh(toBytes({ positions, polygons }));
    // The gizmo and box the real modifier uses (a fitted one included), so the drawing bends as the object does.
    // The grid is already in the modifier's frame (a mod context's, when it has one), so the context is left off.
    const { context, ...params } = f.params;
    const extent = f.extent ? [f.extent.min.toArray(), f.extent.max.toArray()] : undefined;
    stack.push({ type: f.type, ...params, gizmo: toRows(f.gizmo), ...((params.extent && !context) || !extent ? {} : { extent }) } as Modifier);
    if (stack.error(0)) return null;
    const bent = fromBytes(stack.toBytes()).positions;
    const p = (i: number) => new THREE.Vector3(bent[3 * i], bent[3 * i + 1], bent[3 * i + 2]);
    return rims.flatMap((rim) => rim.flatMap((v, k) => [p(v), p(rim[(k + 1) % rim.length]!)]));
  } catch {
    return null;
  } finally {
    stack?.dispose();
  }
}

export const deformers: LevelHandler = {
  types: ["bend", "twist", "taper"],
  levels: [
    { id: "gizmo", label: "Gizmo", editable: true },
    { id: "center", label: "Center", editable: true },
  ],
  frame(params, below, fitted) {
    // Fitted to a sub-object selection coming up, with no gizmo of its own yet: the gizmo centres on
    // the selection's box, as the engine does and as Max places a deformer added over a selection.
    const gizmo = fromRows(params.gizmo as Matrix | undefined);
    if (fitted && gizmo.equals(new THREE.Matrix4())) {
      const c = below.getCenter(new THREE.Vector3());
      return { min: below.min.clone().sub(c), max: below.max.clone().sub(c), gizmo: new THREE.Matrix4().makeTranslation(c) };
    }
    return { min: below.min.clone(), max: below.max.clone(), gizmo };
  },
  draw(f, level, _picked, add, toWorld) {
    const box = deformedBox(f) ?? boxLines(f.min, f.max).map((p) => p.applyMatrix4(f.gizmo));
    add(line(box.map(toWorld), level === "gizmo" ? YELLOW : ORANGE));
    if (!f.params.center) return;
    const c = centerOf(f);
    const r = sizeOf(f).length() * 0.04;
    const cross = [new THREE.Vector3(r, 0, 0), new THREE.Vector3(0, r, 0), new THREE.Vector3(0, 0, r)].flatMap((d) => [c.clone().sub(d), c.clone().add(d)]);
    add(line(cross.map(toWorld), level === "center" ? YELLOW : ORANGE));
  },
  gizmo(f, level, mode) {
    if (level === "center") return { at: centerOf(f), mode: "translate" };
    return level === "gizmo" ? gizmoLevel(f, mode) : null;
  },
  apply(start, level, change, _picked, set) {
    if (level === "center") set("center", centerOf(start).applyMatrix4(change).applyMatrix4(start.gizmo.clone().invert()).toArray());
    else if (level === "gizmo") set("gizmo", toRows(change.clone().multiply(start.gizmo)));
  },
  dragLabel: (level) => (level === "center" ? "Move Center" : "Transform Gizmo"),
};
