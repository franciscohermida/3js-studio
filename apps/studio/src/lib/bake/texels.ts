// A bake's texels as numbers, once they are drawn: the heights' range, the 16-bit values of a height and a normal map, and how a
// tile's edges meet. No page and no GPU, so it runs in Node. Pages are RGBA rows from the top, alpha
// the share of the texel the surface covers.

/** The least and the most of the first channel where the surface is; null where it is nowhere. */
export function rangeOf(pixels: Float32Array): [number, number] | null {
  let [low, high] = [Infinity, -Infinity];
  for (let k = 0; k < pixels.length; k += 4) {
    if (!(pixels[k + 3]! > 0)) continue;
    low = Math.min(low, pixels[k]!);
    high = Math.max(high, pixels[k]!);
  }
  return low <= high ? [low, high] : null;
}

/** Heights as 16-bit greys, `black` at 0 and `white` at 65535, and the share of the surface outside them, which is held at the nearer. */
export function greys(pixels: Float32Array, black: number, white: number): { values: Uint16Array; clipped: number } {
  const values = new Uint16Array(pixels.length / 4);
  let [out, all] = [0, 0];
  // Less than one step over is rounding.
  const step = 1 / 65535;
  for (let k = 0; k < values.length; k++) {
    const v = (pixels[4 * k]! - black) / (white - black);
    values[k] = Math.round(65535 * Math.min(1, Math.max(0, v)));
    if (!(pixels[4 * k + 3]! > 0)) continue;
    all++;
    if (v < -step || v > 1 + step) out++;
  }
  return { values, clipped: all ? out / all : 0 };
}

/** Every normal brought to length 1, in place; one of no length stands straight up. */
export function unitNormals(pixels: Float32Array): void {
  for (let k = 0; k < pixels.length; k += 4) {
    const l = Math.hypot(pixels[k]!, pixels[k + 1]!, pixels[k + 2]!);
    if (l > 1e-6) for (let c = 0; c < 3; c++) pixels[k + c]! /= l;
    else pixels.set([0, 0, 1], k);
  }
}

/** Normals as an image holds them, 0 to `most` a channel for -1 to 1 (65535 or 255). */
export function normalValues<T extends Uint16Array | Uint8Array>(pixels: Float32Array, into: T, most: number): T {
  for (let k = 0; k < pixels.length / 4; k++) for (let c = 0; c < 3; c++) into[3 * k + c] = Math.round(most * Math.min(1, Math.max(0, 0.5 * pixels[4 * k + c]! + 0.5)));
  return into;
}

/** A page without its border of `border` texels a side. */
export function within(pixels: Float32Array, side: number, border: number): Float32Array {
  const inner = side - 2 * border;
  const out = new Float32Array(4 * inner * inner);
  for (let y = 0; y < inner; y++) out.set(pixels.subarray(4 * ((y + border) * side + border), 4 * ((y + border) * side + border + inner)), 4 * y * inner);
  return out;
}

/** How far a tile's opposite edges are from meeting: over the texels along them, the mean difference and what the worst hundredth is over. */
export interface EdgeGap {
  mean: number;
  worst: number;
}

/**
 * How a tile meets itself, left to right and bottom to top: what the material goes on to in the `border` texels past each edge, against
 * the texels it will lie on there, which are one period away. `apart` measures two texels by where they start in `pixels`.
 */
export function edgesOf(pixels: Float32Array, side: number, border: number, apart: (a: number, b: number) => number): { across: EdgeGap; up: EdgeGap } {
  const period = side - 2 * border;
  const gap = (at: (along: number, over: number) => number, step: number): EdgeGap => {
    const found: number[] = [];
    // Only the texels beside the edge: further out is another part of the pattern, not the seam.
    for (let along = border; along < side - border; along++)
      for (const over of [border - 1, side - border]) {
        const k = at(along, over);
        found.push(apart(4 * k, 4 * (k + (over < border ? step * period : -step * period))));
      }
    found.sort((a, b) => a - b);
    return { mean: found.reduce((sum, v) => sum + v, 0) / found.length, worst: found[Math.floor(0.99 * (found.length - 1))]! };
  };
  return { across: gap((along, over) => along * side + over, 1), up: gap((along, over) => over * side + along, side) };
}
