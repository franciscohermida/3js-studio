// UVW Map's Gizmo: Move and Rotate place it; Scale changes its Length, Width and Height, the stored
// gizmo staying a turn and a move. A planar gizmo is drawn as the rectangle it projects from, with
// its U and V directions, as Max draws it.
import * as THREE from "three";

import { boxLines, fromRows, gizmoLevel, type LevelHandler, line, type Matrix, ORANGE, toRows, type Vec3, YELLOW } from "./common.ts";

export const uvwmap: LevelHandler = {
  types: ["uvwmap"],
  levels: [{ id: "gizmo", label: "Gizmo", editable: true }],
  frame(params, below) {
    // The box is Length, Width and Height about the gizmo's centre; with no gizmo stored, centred on
    // the geometry's box and square to its axes (open-formats' fit).
    const size = (params.size as Vec3 | null | undefined) ?? (below.getSize(new THREE.Vector3()).toArray().map((v) => Math.max(v, 1e-6)) as Vec3);
    const half = new THREE.Vector3(...size).multiplyScalar(0.5);
    const gizmo = params.gizmo ? fromRows(params.gizmo as Matrix).invert() : new THREE.Matrix4().makeTranslation(below.getCenter(new THREE.Vector3()));
    return { min: half.clone().negate(), max: half, gizmo };
  },
  draw(f, level, _picked, add, toWorld) {
    const flat = (f.params.mapping ?? "planar") === "planar";
    add(line(boxLines(f.min, f.max).map((p) => toWorld((flat ? p.setZ(0) : p).applyMatrix4(f.gizmo))), level === "gizmo" ? YELLOW : ORANGE));
    const g = (x: number, y: number) => toWorld(new THREE.Vector3(x, y, 0).applyMatrix4(f.gizmo));
    add(line([g(0, 0), g(f.max.x, 0)], 0xe0e05a));
    add(line([g(0, 0), g(0, f.max.y)], 0x6ad070));
  },
  gizmo: (f, level, mode) => (level === "gizmo" ? gizmoLevel(f, mode) : null),
  apply(start, level, change, _picked, set) {
    if (level !== "gizmo") return;
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    change.clone().multiply(start.gizmo).decompose(position, rotation, scale);
    const sized = start.max.clone().sub(start.min).multiply(scale);
    set("size", [Math.abs(sized.x), Math.abs(sized.y), Math.abs(sized.z)]);
    set("gizmo", toRows(new THREE.Matrix4().compose(position, rotation, new THREE.Vector3(1, 1, 1)).invert()));
  },
  dragLabel: () => "Transform Gizmo",
};
