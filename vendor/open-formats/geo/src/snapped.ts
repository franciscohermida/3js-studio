// A triangle soup's corners made one where they meet, on a grid of whole numbers: what tells which triangles share an edge,
// and what exact tests are done on. Not part of the package's interface.

import type { V3 } from "./vec.ts";

/**
 * Whole-number steps along the mesh's longest side: a product of two differences stays under 2⁵³, so exact in a number.
 */
const STEPS = 2 ** 26;
/** Corners closer than this many steps are one: about a millionth of the mesh's longest side. */
const WELD = 64;
/** Cells corners are looked up in, in steps. */
const CELL = 4096;

/** A mesh with its corners made one, on whole numbers. */
export interface Snapped {
  min: V3;
  scale: number;
  /** Each corner in whole numbers, and where it is: three numbers each. */
  grid: number[];
  at: number[];
  /** Corner numbers, three a triangle, and the triangle each came from. */
  tris: number[];
  from: number[];
}

export const round = (x: number) => Math.floor(x + 0.5);

/** The mesh's corners made one where they are within a millionth of its size; triangles left with no area are dropped. */
export function snap(soup: ArrayLike<number>): Snapped | null {
  const n = Math.floor(soup.length / 9);
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 9; i++) {
    const k = i % 3;
    if (soup[i]! < min[k]!) min[k] = soup[i]!;
    if (soup[i]! > max[k]!) max[k] = soup[i]!;
  }
  const longest = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(longest > 0 && longest < Infinity)) return null;
  const scale = STEPS / longest;
  const grid: number[] = [], at: number[] = [], tris: number[] = [], from: number[] = [];
  const cells = new Map<number, number[]>();
  const cellOf = (x: number, y: number, z: number) => ((x + 1) * 32768 + (y + 1)) * 32768 + (z + 1);
  const corner = (o: number) => {
    const px = soup[o]!, py = soup[o + 1]!, pz = soup[o + 2]!;
    const x = round((px - min[0]) * scale), y = round((py - min[1]) * scale), z = round((pz - min[2]) * scale);
    // The first corner made that is near enough; only the cells within reach are looked in.
    let found = Infinity;
    for (let c = Math.floor((z - WELD) / CELL); c <= Math.floor((z + WELD) / CELL); c++)
      for (let b = Math.floor((y - WELD) / CELL); b <= Math.floor((y + WELD) / CELL); b++)
        for (let a = Math.floor((x - WELD) / CELL); a <= Math.floor((x + WELD) / CELL); a++) {
          const near = cells.get(cellOf(a, b, c));
          if (!near) continue;
          for (const id of near)
            if (id < found && Math.abs(grid[id * 3]! - x) <= WELD && Math.abs(grid[id * 3 + 1]! - y) <= WELD && Math.abs(grid[id * 3 + 2]! - z) <= WELD) found = id;
        }
    if (found === Infinity) {
      found = grid.length / 3;
      grid.push(x, y, z);
      at.push(px, py, pz);
      const key = cellOf(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
      const own = cells.get(key);
      if (own) own.push(found);
      else cells.set(key, [found]);
    }
    return found;
  };
  for (let t = 0; t < n; t++) {
    const a = corner(t * 9), b = corner(t * 9 + 3), c = corner(t * 9 + 6);
    if (a === b || b === c || c === a) continue;
    tris.push(a, b, c);
    from.push(t);
  }
  return { min, scale, grid, at, tris, from };
}
