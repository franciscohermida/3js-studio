// FFD's levels: Control Points (picked by a click or a region, moved, rotated and scaled), Lattice
// (Move and Scale the lattice's box, its `extent`; the points keep their place in it, so the
// deformation travels with it) and Set Volume (listed; the modifier keeps its resting lattice regular).
import { LAYER, makeDots } from "@3js-studio/viewport";
import * as THREE from "three";

import { boxLines, type Frame, type LevelHandler, line, middleOf, ORANGE, sizeOf, type Vec3, YELLOW } from "./common.ts";

const lattice = (f: Frame) => (f.params.points as Vec3[] | undefined) ?? [];
const toObject = (f: Frame, p: Vec3) => new THREE.Vector3(...p).multiply(sizeOf(f)).add(f.min);

export const ffd: LevelHandler = {
  types: ["ffd"],
  levels: [
    { id: "points", label: "Control Points", editable: true },
    { id: "lattice", label: "Lattice", editable: true },
    { id: "volume", label: "Set Volume", editable: false, note: "Set Volume reshapes the lattice at rest; the modifier keeps its resting lattice regular for now" },
  ],
  frame: (_params, below) => ({ min: below.min.clone(), max: below.max.clone(), gizmo: new THREE.Matrix4() }),
  draw(f, level, picked, add, toWorld) {
    add(line(boxLines(f.min, f.max).map(toWorld), level === "lattice" ? YELLOW : ORANGE));
    const n = Number(f.params.size ?? 2);
    const pts = lattice(f).map((p) => toWorld(toObject(f, p)));
    // The lattice: neighbours along each axis (x slowest, z fastest).
    const segs: THREE.Vector3[] = [];
    const at = (i: number, j: number, k: number) => pts[i * n * n + j * n + k]!;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (let k = 0; k < n; k++) {
          if (i + 1 < n) segs.push(at(i, j, k), at(i + 1, j, k));
          if (j + 1 < n) segs.push(at(i, j, k), at(i, j + 1, k));
          if (k + 1 < n) segs.push(at(i, j, k), at(i, j, k + 1));
        }
    if (pts.length === n * n * n) add(line(segs, ORANGE));
    const colors = pts.flatMap((_, k) => (picked.has(k) ? [1, 0.25, 0.2] : [0.94, 0.64, 0.24]));
    const dots = makeDots(pts, colors, 7, LAYER.overlay, false);
    dots.renderOrder = 160;
    add(dots);
  },
  gizmo(f, level, mode, picked) {
    // The lattice box moves and scales; it stays square to the object (its extent is a box).
    if (level === "lattice") return { at: middleOf(f), mode: mode === "rotate" ? "translate" : mode };
    if (level !== "points" || !picked.size) return null;
    const points = [...picked].map((k) => toObject(f, lattice(f)[k] ?? [0, 0, 0]));
    return { at: points.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(points.length), mode };
  },
  apply(start, level, change, picked, set) {
    if (level === "lattice") {
      const a = start.min.clone().applyMatrix4(change);
      const b = start.max.clone().applyMatrix4(change);
      const box = [a.clone().min(b).toArray(), a.max(b).toArray()];
      // With a mod context the lattice's box is the context's.
      const context = start.params.context as Record<string, unknown> | null | undefined;
      if (context) set("context", { ...context, box });
      else set("extent", box);
    } else if (level === "points")
      set(
        "points",
        lattice(start).map((pt, k) => (picked.has(k) ? (toObject(start, pt).applyMatrix4(change).sub(start.min).divide(sizeOf(start)).toArray() as Vec3) : pt)),
      );
  },
  points: (f, level) => (level === "points" ? lattice(f).map((p) => toObject(f, p)) : []),
  dragLabel: (level) => (level === "lattice" ? "Transform Lattice" : "Move Control Points"),
};
