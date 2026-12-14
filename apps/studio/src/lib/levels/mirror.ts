// Symmetry's Mirror and Mirror's Mirror Center: the plane(s) drawn as squares the size of the
// geometry; Move slides Symmetry's plane along its axis (`offset`) and moves Mirror's `center`.
// Turning Mirror Center waits on the modifier keeping a plane orientation (open-formats).
import * as THREE from "three";

import { type Frame, type LevelHandler, line, middleOf, ORANGE, sizeOf, type Vec3, YELLOW } from "./common.ts";

const AXIS_INDEX: Record<string, number> = { x: 0, y: 1, z: 2 };
/** The axes a Symmetry or Mirror reflects across. */
const mirrorAxes = (f: Frame) => [...String(f.params.axis ?? "x")].map((a) => AXIS_INDEX[a]).filter((a): a is number => a !== undefined);

/** A point on the mirror plane(s), in object space: Symmetry's at `offset` along its axis; Mirror's half its offset past its centre. */
function mirrorPoint(f: Frame): THREE.Vector3 {
  const offset = Number(f.params.offset ?? 0);
  if (f.type === "symmetry") return new THREE.Vector3().setComponent(mirrorAxes(f)[0] ?? 0, offset);
  const c = new THREE.Vector3(...((f.params.center as Vec3 | undefined) ?? [0, 0, 0]));
  for (const a of mirrorAxes(f)) c.setComponent(a, c.getComponent(a) + offset / 2);
  return c;
}

export const mirror: LevelHandler = {
  types: ["symmetry"],
  levels: [{ id: "mirror", label: "Mirror", editable: true }],
  frame: (_params, below) => ({ min: below.min.clone(), max: below.max.clone(), gizmo: new THREE.Matrix4() }),
  draw(f, level, _picked, add, toWorld) {
    const at = mirrorPoint(f);
    const extent = sizeOf(f);
    const half = Math.max(extent.x, extent.y, extent.z, 1) * 0.6;
    const mid = middleOf(f);
    for (const a of mirrorAxes(f)) {
      const [u, v] = [0, 1, 2].filter((k) => k !== a) as [number, number];
      const corner = (su: number, sv: number) => {
        const p = mid.clone();
        p.setComponent(a, at.getComponent(a));
        p.setComponent(u, mid.getComponent(u) + su * half);
        p.setComponent(v, mid.getComponent(v) + sv * half);
        return toWorld(p);
      };
      const c = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      add(line([c[0]!, c[1]!, c[1]!, c[2]!, c[2]!, c[3]!, c[3]!, c[0]!, c[0]!, c[2]!, c[1]!, c[3]!], level === "mirror" ? YELLOW : ORANGE));
    }
  },
  gizmo(f, level) {
    if (level !== "mirror") return null;
    // The plane moves; it doesn't turn (Max's Mirror Center also turns: not in the modifier yet).
    let at = mirrorPoint(f);
    if (f.type === "symmetry") {
      const axis = mirrorAxes(f)[0] ?? 0;
      at = middleOf(f).setComponent(axis, at.getComponent(axis));
    }
    return { at, mode: "translate" };
  },
  apply(start, level, change, _picked, set) {
    if (level !== "mirror") return;
    const from = mirrorPoint(start);
    const moved = from.clone().applyMatrix4(change);
    if (start.type === "symmetry") set("offset", moved.getComponent(mirrorAxes(start)[0] ?? 0));
    else set("center", new THREE.Vector3(...((start.params.center as Vec3 | undefined) ?? [0, 0, 0])).add(moved.sub(from)).toArray());
  },
  dragLabel: () => "Move Mirror",
};

/** Mirror's own level is called Mirror Center in Max. */
export const mirrorCenter: LevelHandler = { ...mirror, types: ["mirror"], levels: [{ id: "mirror", label: "Mirror Center", editable: true }] };
