// A drawn mesh's surface where it stands in the world, as the checks read it.
import * as THREE from "three";
import type { Surface } from "./surface.ts";

/**
 * A mesh's corners in the world, as a flat list of 3 numbers each (three.js's axes: the turn to Max's is a rotation, so
 * it changes no sign, area or volume), and its triangles' corner indices into it.
 */
export function worldCorners(mesh: THREE.Mesh): { at: Float64Array; corners: ArrayLike<number>; triangles: number } {
  const g = mesh.geometry, pos = g.getAttribute("position"), e = mesh.matrixWorld.elements;
  const at = new Float64Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    at[3 * i] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
    at[3 * i + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
    at[3 * i + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
  }
  // Unindexed: corner k is vertex k.
  let corners: ArrayLike<number>;
  if (g.index) corners = g.index.array;
  else {
    const own = new Uint32Array(pos.count);
    for (let k = 0; k < own.length; k++) own[k] = k;
    corners = own;
  }
  return { at, corners, triangles: Math.floor((g.index ? g.index.count : pos.count) / 3) };
}

/** The same with the way each corner is shaded, in the world too, for what tells a face wound against it. */
export function worldSurface(mesh: THREE.Mesh): Surface {
  const normal = mesh.geometry.getAttribute("normal");
  let normals: Float64Array | null = null;
  if (normal) {
    const m = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld).elements;
    normals = new Float64Array(3 * normal.count);
    for (let i = 0; i < normal.count; i++) {
      const x = normal.getX(i), y = normal.getY(i), z = normal.getZ(i);
      const nx = m[0]! * x + m[3]! * y + m[6]! * z, ny = m[1]! * x + m[4]! * y + m[7]! * z, nz = m[2]! * x + m[5]! * y + m[8]! * z;
      const l = Math.hypot(nx, ny, nz) || 1;
      normals[3 * i] = nx / l;
      normals[3 * i + 1] = ny / l;
      normals[3 * i + 2] = nz / l;
    }
  }
  return { ...worldCorners(mesh), normals, mirrored: mesh.matrixWorld.determinant() < 0 };
}
