// The look's grain noise as a compositing script in numpy draws it (default_rng(frame).normal over the picture, blurred by the grain's
// size with three box blurs, over its own deviation), so a frame graded there and here has the same grain to the bit. numpy's normals come from a sequential generator (PCG64, its ziggurat rejecting some draws), so they can't be drawn
// a pixel at a time on the GPU: they are drawn here, in a worker (lookNoise.worker.ts), and the GPU adds them.
import { boxBlurOf, lookScale, NumpyRandom } from "@3js-studio/scene";

/**
 * A box blur: a box of 2·radius + 1 pixels along one axis (0 down, 1 across), its ends held at the edge values; sums in
 * 64 bits, the result in 32, as numpy's.
 */
function box(a: Float32Array, w: number, h: number, radius: number, axis: 0 | 1): Float32Array {
  const out = new Float32Array(a.length);
  const n = axis === 0 ? h : w;
  const lines = axis === 0 ? w : h;
  const stride = axis === 0 ? w : 1;
  const step = axis === 0 ? 1 : w;
  const width = 2 * radius + 1;
  const sums = new Float64Array(n + 2 * radius + 1);
  for (let line = 0; line < lines; line++) {
    const base = line * step;
    let sum = 0;
    // The padded line: radius + 1 copies of the first value, the line, radius of the last; sums[j + width] − sums[j] is the
    // pixels j − radius to j + radius.
    for (let q = 0; q < n + 2 * radius + 1; q++) sums[q] = sum += a[base + Math.min(Math.max(q - radius - 1, 0), n - 1) * stride]!;
    for (let j = 0; j < n; j++) out[base + j * stride] = (sums[j + width]! - sums[j]!) / width;
  }
  return out;
}

/** The grain's noise for a frame: one value a pixel, rows from the top, mean about 0 and deviation 1. */
export function grainNoise(w: number, h: number, frame: number, size: number): Float32Array {
  const rng = new NumpyRandom(frame);
  let n: Float32Array = new Float32Array(w * h);
  for (let i = 0; i < n.length; i++) n[i] = rng.normal(0, 1);
  const { radius } = boxBlurOf(size * lookScale(w));
  if (radius) for (let k = 0; k < 3; k++) n = box(box(n, w, h, radius, 0), w, h, radius, 1);
  let mean = 0;
  for (const v of n) mean += v;
  mean /= n.length;
  let sq = 0;
  for (const v of n) sq += (v - mean) * (v - mean);
  const std = Math.sqrt(sq / n.length) || 1;
  for (let i = 0; i < n.length; i++) n[i] = n[i]! / std;
  return n;
}
