// XForm's Gizmo: Move, Rotate and Scale write its matrix, which moves every point of what is below.
import { boxLines, fromRows, gizmoLevel, type LevelHandler, line, type Matrix, ORANGE, toRows, YELLOW } from "./common.ts";

export const xform: LevelHandler = {
  types: ["xform"],
  levels: [{ id: "gizmo", label: "Gizmo", editable: true }],
  frame: (params, below) => ({ min: below.min.clone(), max: below.max.clone(), gizmo: fromRows(params.matrix as Matrix | undefined) }),
  draw(f, level, _picked, add, toWorld) {
    add(line(boxLines(f.min, f.max).map((p) => toWorld(p.applyMatrix4(f.gizmo))), level === "gizmo" ? YELLOW : ORANGE));
  },
  gizmo: (f, level, mode) => (level === "gizmo" ? gizmoLevel(f, mode) : null),
  apply(start, level, change, _picked, set) {
    if (level === "gizmo") set("matrix", toRows(change.clone().multiply(start.gizmo)));
  },
  dragLabel: () => "Transform Gizmo",
};
