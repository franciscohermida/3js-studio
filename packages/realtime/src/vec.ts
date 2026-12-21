// Small helpers for the shots' numbers, read from JSON.
export type V2 = [number, number];
export type V3 = [number, number, number];
export type V4 = [number, number, number, number];

/** The value at i, 0 past the end */
export const at = (a: ArrayLike<number>, i: number): number => a[i] ?? 0;

/** Three values from o on */
export const v3 = (a: ArrayLike<number>, o = 0): V3 => [at(a, o), at(a, o + 1), at(a, o + 2)];

/** An upright box from x0 x1 y0 y1 z0 z1, as the shaders' solids take it: centre and cos, half sizes and sin (not turned) */
export function boxSolid(b: ArrayLike<number>): number[] {
  const [x0, x1, y0, y1, z0, z1] = [at(b, 0), at(b, 1), at(b, 2), at(b, 3), at(b, 4), at(b, 5)];
  return [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, 1, (x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2, 0];
}

/** A streamed volume's box: its near and far corners */
export function volumeBox(index: { corner: V3; leaves: V3; cell: number }): { lo: V3; hi: V3 } {
  const [cx, cy, cz] = index.corner, [lx, ly, lz] = index.leaves, k = 8 * index.cell;
  return { lo: [cx, cy, cz], hi: [cx + lx * k, cy + ly * k, cz + lz * k] };
}
