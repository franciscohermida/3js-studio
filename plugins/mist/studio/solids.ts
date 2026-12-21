// Scene objects as the solver's solids, as tyFlow's Zenith takes any geometry as a collider: where each stands at every frame of the
// run and how it moves to the next (a turn about an axis through a point, and a slide), and its shape. A Box primitive is taken as
// the box it is (exact); any other object as a field of how deep each place is inside it,
// made once from its mesh in its own space, so a door, a chimney or a statue stands in the air alike. Its mesh is taken as it is
// at the frame shown: an object that moves rigidly is followed exactly; one that bends (a skin, a modifier keyed) is not, yet.
import type { Id, SceneDocument } from "@3js-studio/scene";
import * as THREE from "three";

import type { DepthField, Pose, Solid } from "../solver/setup.ts";
import { isAnimated, objectToWorld } from "./space.ts";

/** A mesh in a node's object space (Max's axes, the scene's units): positions x, y, z and triangles. */
export interface ObjectMesh {
  positions: Float32Array | number[];
  index: Uint32Array | number[] | null;
}

/** The rigid motion from one pose's matrix to the next's, over `dt` seconds of air: a turn about an axis through a point, and a slide. */
export function motion(a: THREE.Matrix4, b: THREE.Matrix4, dt: number): Pick<Pose, "spin" | "pivot" | "slide"> {
  const ra = new THREE.Matrix4().extractRotation(a);
  const rb = new THREE.Matrix4().extractRotation(b);
  const r = rb.multiply(ra.transpose());
  const ca = new THREE.Vector3().setFromMatrixPosition(a);
  const cb = new THREE.Vector3().setFromMatrixPosition(b);
  // b's origin = R · a's origin + T
  const t = cb.clone().sub(ca.clone().applyMatrix4(r));
  const q = new THREE.Quaternion().setFromRotationMatrix(r);
  const angle = 2 * Math.atan2(Math.hypot(q.x, q.y, q.z), q.w);
  if (angle < 1e-12) return { spin: [0, 0, 0], pivot: [0, 0, 0], slide: [t.x / dt, t.y / dt, t.z / dt] };
  const axis = new THREE.Vector3(q.x, q.y, q.z).normalize();
  const along = t.dot(axis);
  const flat = t.clone().addScaledVector(axis, -along);
  // the point on the axis: T⊥ = (I − R) p, so p = ½ (T⊥ + cot(θ/2) a × T⊥)
  const pivot = flat.clone().add(axis.clone().cross(flat).multiplyScalar(1 / Math.tan(angle / 2))).multiplyScalar(0.5);
  const w = axis.clone().multiplyScalar(angle / dt);
  return { spin: [w.x, w.y, w.z], pivot: [pivot.x, pivot.y, pivot.z], slide: [(axis.x * along) / dt, (axis.y * along) / dt, (axis.z * along) / dt] };
}

/** A pose from an object's matrix (object space to the solver's world) and a point of its own space as its centre. */
function poseOf(m: THREE.Matrix4, centre: THREE.Vector3): { pose: Omit<Pose, "spin" | "pivot" | "slide">; scale: THREE.Vector3 } {
  const e = [0, 1, 2].map((k) => new THREE.Vector3().setFromMatrixColumn(m, k));
  const scale = new THREE.Vector3(e[0]!.length(), e[1]!.length(), e[2]!.length());
  const c = centre.clone().applyMatrix4(m);
  const axes = e.map((v) => v.normalize().toArray()) as Pose["axes"];
  return { pose: { centre: [c.x, c.y, c.z], axes }, scale };
}

export interface SolidOptions {
  airFrom: number;
  last: number;
  dt: number;
  metresPerUnit: number;
  cell: number;
  /** The object's mesh, for any object but a Box primitive. */
  meshOf?: (id: Id) => ObjectMesh | null;
}

/** A scene object as a solid over the run's frames; null where it has no shape the solver can take. */
export function solidOf(doc: SceneDocument, id: Id, o: SolidOptions): Solid | null {
  const node = doc.nodes[id];
  const base = node?.object ? doc.objects[node.object]?.base : undefined;
  if (!node || !base) return null;
  const moving = isAnimated(doc, id);
  const box = base.kind === "primitive" && base.type === "box";
  const p = ("params" in base ? base.params : {}) as Record<string, number>;
  let shape: Solid["shape"];
  let centre = new THREE.Vector3();
  if (box) {
    const [w, l, h] = [p.width ?? 1, p.length ?? 1, p.height ?? 1];
    centre = new THREE.Vector3(0, 0, h / 2);
    const scale = poseOf(objectToWorld(doc, id, o.airFrom, o.metresPerUnit), centre).scale;
    shape = { kind: "box", half: [(Math.abs(w) / 2) * scale.x, (Math.abs(l) / 2) * scale.y, (Math.abs(h) / 2) * scale.z] };
  } else {
    const mesh = o.meshOf?.(id);
    if (!mesh || !mesh.positions.length) return null;
    const m0 = objectToWorld(doc, id, o.airFrom, o.metresPerUnit);
    const { scale } = poseOf(m0, centre);
    shape = { kind: "field", field: depthField(mesh, scale, o.cell / 2) };
  }
  const poses: Pose[] = [];
  const frames = moving ? o.last - o.airFrom + 1 : 1;
  let m = objectToWorld(doc, id, o.airFrom, o.metresPerUnit);
  for (let k = 0; k < frames; k++) {
    const next = moving ? objectToWorld(doc, id, o.airFrom + k + 1, o.metresPerUnit) : m;
    poses.push({ ...poseOf(m, centre).pose, ...motion(m, next, o.dt) });
    m = next;
  }
  return { name: node.name, shape, moving, stopsDroplets: true, blocksBirth: true, poses };
}

/**
 * How deep each place is inside a closed mesh (negative outside), on a grid of `cell` in its own space scaled to metres: the distance
 * to its nearest triangle near its surface (out to three cells), inside or out by the crossings of a line along Z.
 */
export function depthField(mesh: ObjectMesh, scale: THREE.Vector3, cell: number): DepthField {
  const pos = Array.from(mesh.positions);
  const n = pos.length / 3;
  for (let i = 0; i < n; i++) {
    pos[i * 3] = pos[i * 3]! * scale.x;
    pos[i * 3 + 1] = pos[i * 3 + 1]! * scale.y;
    pos[i * 3 + 2] = pos[i * 3 + 2]! * scale.z;
  }
  const index = mesh.index ? Array.from(mesh.index) : Array.from({ length: n }, (_, i) => i);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k]!, pos[i * 3 + k]!);
      hi[k] = Math.max(hi[k]!, pos[i * 3 + k]!);
    }
  const band = 3;
  const corner = lo.map((v) => v - band * cell) as [number, number, number];
  const size = [0, 1, 2].map((k) => Math.max(2, Math.ceil((hi[k]! - lo[k]!) / cell) + 2 * band)) as [number, number, number];
  const [sx, sy, sz] = size;
  const far = band * cell;
  const dist = new Float32Array(sx * sy * sz).fill(far);
  const v = (i: number) => new THREE.Vector3(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!);
  const tri = new THREE.Triangle();
  const q = new THREE.Vector3();
  const near = new THREE.Vector3();
  for (let t = 0; t + 2 < index.length; t += 3) {
    tri.set(v(index[t]!), v(index[t + 1]!), v(index[t + 2]!));
    const b = new THREE.Box3().setFromPoints([tri.a, tri.b, tri.c]);
    const i0 = [0, 1, 2].map((k) => Math.max(0, Math.floor((b.min.getComponent(k) - corner[k]!) / cell - 0.5 - band)));
    const i1 = [0, 1, 2].map((k) => Math.min(size[k]! - 1, Math.ceil((b.max.getComponent(k) - corner[k]!) / cell - 0.5 + band)));
    for (let z = i0[2]!; z <= i1[2]!; z++)
      for (let y = i0[1]!; y <= i1[1]!; y++)
        for (let x = i0[0]!; x <= i1[0]!; x++) {
          q.set(corner[0] + (x + 0.5) * cell, corner[1] + (y + 0.5) * cell, corner[2] + (z + 0.5) * cell);
          tri.closestPointToPoint(q, near);
          const d = near.distanceTo(q);
          const o = (z * sy + y) * sx + x;
          if (d < dist[o]!) dist[o] = d;
        }
  }
  // inside: an odd number of the mesh's crossings above a place, along a line up Z through its column
  const depth = new Float32Array(sx * sy * sz);
  for (let y = 0; y < sy; y++)
    for (let x = 0; x < sx; x++) {
      const px = corner[0] + (x + 0.5) * cell + 1.3e-7;
      const py = corner[1] + (y + 0.5) * cell + 2.9e-7;
      const zs: number[] = [];
      for (let t = 0; t + 2 < index.length; t += 3) {
        const [a, b, c] = [index[t]!, index[t + 1]!, index[t + 2]!].map((i) => [pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!]) as [number[], number[], number[]];
        const d = (b[0]! - a[0]!) * (c[1]! - a[1]!) - (c[0]! - a[0]!) * (b[1]! - a[1]!);
        if (Math.abs(d) < 1e-18) continue;
        const u = ((b[0]! - px) * (c[1]! - py) - (c[0]! - px) * (b[1]! - py)) / d;
        const w = ((c[0]! - px) * (a[1]! - py) - (a[0]! - px) * (c[1]! - py)) / d;
        const s = 1 - u - w;
        if (u < 0 || w < 0 || s < 0) continue;
        zs.push(u * a[2]! + w * b[2]! + s * c[2]!);
      }
      zs.sort((p, r) => p - r);
      for (let z = 0; z < sz; z++) {
        const pz = corner[2] + (z + 0.5) * cell;
        let above = 0;
        for (const c of zs) if (c > pz) above++;
        const o = (z * sy + y) * sx + x;
        depth[o] = above % 2 === 1 ? dist[o]! : -dist[o]!;
      }
    }
  return { corner, cell, size, depth };
}
