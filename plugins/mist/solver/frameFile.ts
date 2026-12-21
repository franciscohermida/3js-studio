// A frame as an OpenVDB file (which the studio's volume from a file reads): a `density` fog volume of the
// droplets' extinction (m⁻¹) in leaves of 8³ voxels, the bottom layer copied a leaf below the water (a lookup clamps
// to the first cell's centre there), and the air's speed as `vel` where the steam is (metres a second of film, the box's own axes),
// for retiming and motion blur. Half floats, uncompressed. Plain TypeScript and @open-formats/vdb:
// the page's worker (frameWorker.ts) uses it, and Node can.
import type { VdbGridIn } from "@open-formats/vdb";

import type { FrameOut } from "./solver.ts";

export interface FrameGrids {
  grids: VdbGridIn[];
  leaves: number;
  max: number;
  mass: number;
}

export function frameGrids(out: Pick<FrameOut, "origins" | "values" | "voxelCorner" | "voxelSize" | "air">, withAir = true): FrameGrids {
  const origins: number[] = [];
  const kept: Float32Array[] = [];
  let max = 0;
  let mass = 0;
  const n = out.origins.length / 3;
  for (let l = 0; l < n; l++) {
    const v = out.values.subarray(l * 512, l * 512 + 512);
    let any = false;
    for (let k = 0; k < 512; k++)
      if (v[k]! > 0) {
        any = true;
        mass += v[k]!;
        if (v[k]! > max) max = v[k]!;
      }
    if (!any) continue;
    const [ox, oy, oz] = [out.origins[l * 3]!, out.origins[l * 3 + 1]!, out.origins[l * 3 + 2]!];
    origins.push(ox, oy, oz);
    kept.push(v);
    if (oz === 0) {
      const u = new Float32Array(512);
      let some = false;
      for (let x = 0; x < 8; x++)
        for (let y = 0; y < 8; y++) {
          const g = v[(x << 6) | (y << 3)]!;
          if (g > 0) {
            u[(x << 6) | (y << 3) | 7] = g;
            some = true;
          }
        }
      if (some) {
        origins.push(ox, oy, -8);
        kept.push(u);
      }
    }
  }
  const values = new Float32Array(kept.length * 512);
  kept.forEach((v, i) => values.set(v, i * 512));
  const s = out.voxelSize;
  const c = out.voxelCorner.map((x) => x + 0.5 * s);
  const grids: VdbGridIn[] = [{ name: "density", class: "fog volume", matrix: [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, c[0]!, c[1]!, c[2]!, 1], background: 0, half: true, origins: Int32Array.from(origins), values }];
  if (withAir && out.air) grids.push(airGrid(out, origins));
  return { grids, leaves: kept.length, max, mass: mass * s ** 3 };
}

/** The air's speed in the air's leaves (8³ of its cells) that reach any voxel of steam. */
function airGrid(out: Pick<FrameOut, "voxelCorner" | "voxelSize" | "air">, origins: number[]): VdbGridIn {
  const a = out.air;
  const s = out.voxelSize;
  const leaf = 8 * a.cell;
  const [bx, by, bz] = [Math.ceil(a.nx / 8), Math.ceil(a.ny / 8), Math.ceil(a.nz / 8)];
  const want = new Uint8Array(bx * by * bz);
  for (let l = 0; l < origins.length; l += 3) {
    if (origins[l + 2]! < 0) continue;
    const lo = [0, 1, 2].map((k) => out.voxelCorner[k]! + origins[l + k]! * s - a.corner[k]!);
    const i0 = Math.max(0, Math.floor(lo[0]! / leaf));
    const j0 = Math.max(0, Math.floor(lo[1]! / leaf));
    const k0 = Math.max(0, Math.floor(lo[2]! / leaf));
    const i1 = Math.min(bx - 1, Math.floor((lo[0]! + 8 * s) / leaf));
    const j1 = Math.min(by - 1, Math.floor((lo[1]! + 8 * s) / leaf));
    const k1 = Math.min(bz - 1, Math.floor((lo[2]! + 8 * s) / leaf));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) want[(k * by + j) * bx + i] = 1;
  }
  const o: number[] = [];
  const leaves: Float32Array[] = [];
  for (let k = 0; k < bz; k++)
    for (let j = 0; j < by; j++)
      for (let i = 0; i < bx; i++) {
        if (!want[(k * by + j) * bx + i]) continue;
        const v = new Float32Array(512 * 3);
        for (let x = 0; x < 8; x++)
          for (let y = 0; y < 8; y++)
            for (let z = 0; z < 8; z++) {
              const [ci, cj, ck] = [i * 8 + x, j * 8 + y, k * 8 + z];
              if (ci >= a.nx || cj >= a.ny || ck >= a.nz) continue;
              const src = ((ck * a.ny + cj) * a.nx + ci) * 4;
              const dst = ((x << 6) | (y << 3) | z) * 3;
              v[dst] = a.values[src]!;
              v[dst + 1] = a.values[src + 1]!;
              v[dst + 2] = a.values[src + 2]!;
            }
        o.push(i * 8, j * 8, k * 8);
        leaves.push(v);
      }
  const values = new Float32Array(leaves.length * 512 * 3);
  leaves.forEach((v, n) => values.set(v, n * 512 * 3));
  const c = a.corner.map((x) => x + 0.5 * a.cell);
  return { name: "vel", valueType: "vec3f", matrix: [a.cell, 0, 0, 0, 0, a.cell, 0, 0, 0, 0, a.cell, 0, c[0]!, c[1]!, c[2]!, 1], background: [0, 0, 0], half: true, origins: Int32Array.from(o), values, masks: fullMasks(leaves.length) };
}

const fullMasks = (n: number) => new Uint8Array(n * 64).fill(255);
