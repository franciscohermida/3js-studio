// Light through a hole in rock, as a mask: an uneven opening, bright and dim in places, and how it softens below the hole. A source of real
// size behind an opening lights each point under it through a patch of the opening as wide as the source looks from there past its
// rim, so the shape is sharp at the hole and blurs with every metre down: its streaks run together into one soft shaft.

/** Texels across the mask, and its slices, from the hole (no blur) to the far end (the whole of `most`). */
export const MASK = 192;
export const MASK_SLICES = 24;

/** A small random sequence (0 to 1), the same for a seed. */
function sequence(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ease = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Gradient noise on the plane, about −1 to 1. */
function noise2(rand: () => number): (x: number, y: number) => number {
  const turn = Float32Array.from({ length: 256 }, () => rand() * 2 * Math.PI);
  const at = (i: number, j: number) => turn[(Math.imul(i, 73) + Math.imul(j, 151) + ((i * j) & 63)) & 255]!;
  return (x, y) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const f = x - i;
    const g = y - j;
    const u = f * f * f * (f * (f * 6 - 15) + 10);
    const v = g * g * g * (g * (g * 6 - 15) + 10);
    const dot = (a: number, b: number) => Math.cos(at(i + a, j + b)) * (f - a) + Math.sin(at(i + a, j + b)) * (g - b);
    return 1.5 * ((dot(0, 0) * (1 - u) + dot(1, 0) * u) * (1 - v) + (dot(0, 1) * (1 - u) + dot(1, 1) * u) * v);
  };
}

/**
 * How open the hole is at each texel of a square `half` metres to a side from its middle: a fallen-in place in the rock about `radius` metres
 * out, wedged with rubble. So it is uneven at every size: a few large lobes, blocks and bars of stone across it with gaps between that
 * are wide in one place and a crack in the next, nicks along every edge, small holes beside it, and light that comes in unevenly. No two gaps
 * are alike, which is what keeps the shafts under it from reading as a comb.
 */
export function openingMask(half: number, radius: number, seed: number): Float32Array {
  const rand = sequence(seed);
  const [rim, chips, warp, veil, block, nick] = [noise2(rand), noise2(rand), noise2(rand), noise2(rand), noise2(rand), noise2(rand)];
  const lean = rand() * Math.PI;
  const [lc, ls] = [Math.cos(lean), Math.sin(lean)];
  const out = new Float32Array(MASK * MASK);
  for (let j = 0; j < MASK; j++)
    for (let i = 0; i < MASK; i++) {
      const x0 = (((i + 0.5) / MASK) * 2 - 1) * (half / radius);
      const y0 = (((j + 0.5) / MASK) * 2 - 1) * (half / radius);
      const x = x0 + 0.14 * warp(x0 * 2.1, y0 * 2.1);
      const y = y0 + 0.14 * warp(x0 * 2.1 + 31, y0 * 2.1 + 17);
      // Longer one way than the other, its rim pushed in and out by a few large lobes, then nicked at two smaller sizes.
      const u = x * lc + y * ls;
      const v = -x * ls + y * lc;
      const r = Math.hypot(u / 1.15, v / 0.85);
      const fine = 0.2 * chips(x * 4.1, y * 4.1 + 9) + 0.12 * nick(x * 9.3 + 4, y * 9.3);
      const inside = 0.95 - r + 0.55 * rim(x * 1.4 + 5, y * 1.4) + fine;
      // The rubble wedged in it: dark where a noise passes through nothing, at two sizes, wider here and thinner there.
      const wide = 0.1 + 0.3 * Math.max(0, 0.45 + rim(x * 1.1 - 7, y * 1.1 + 3));
      const bars = ease(wide * 0.45, wide * 1.35, Math.abs(block(x * 1.9 + 2, y * 1.9 - 6) + 0.35 * fine));
      const bits = ease(0.03, 0.17, Math.abs(block(x * 4.4 - 9, y * 4.4 + 12) + 0.2 * fine) + 0.12 * (1 + veil(x * 1.6 - 4, y * 1.6)));
      // Small holes beside it, fewer farther out.
      const beside = ease(0.52, 0.72, chips(x * 2.6 - 12, y * 2.6 + 21) + 0.3 * nick(x * 6, y * 6 + 5) + 0.35 * (1.25 - r)) * ease(1.75, 1.2, r);
      const open = Math.max(ease(0, 0.13, inside) * bars * bits, 0.7 * beside);
      // The sky seen through it is no even white: brighter toward one part, dimmed by what hangs in it.
      const light = 0.5 + 0.85 * veil(x * 1.5 + 3, y * 1.5 + 8) + 0.4 * veil(x * 3.7, y * 3.7);
      out[j * MASK + i] = open * Math.min(1, Math.max(0.05, light));
    }
  return out;
}

/** The mask blurred, slice by slice, from `least` to `most` metres (a Gaussian's width): the light at each depth below the hole. */
export function openingLight(half: number, radius: number, seed: number, least: number, most: number): Uint8Array<ArrayBuffer> {
  const N = MASK;
  const sharp = openingMask(half, radius, seed);
  const data = new Uint8Array(N * N * MASK_SLICES);
  const across = new Float32Array(N * N);
  for (let k = 0; k < MASK_SLICES; k++) {
    const sigma = Math.hypot(least, (most * k) / (MASK_SLICES - 1)) / ((2 * half) / N);
    const reach = Math.min(N - 1, Math.ceil(sigma * 3));
    const w = Float32Array.from({ length: reach + 1 }, (_, d) => Math.exp((-d * d) / (2 * sigma * sigma)));
    const all = w.reduce((a, b, d) => a + (d ? 2 * b : b), 0);
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        let s = 0;
        for (let d = Math.max(-reach, -i); d <= Math.min(reach, N - 1 - i); d++) s += w[Math.abs(d)]! * sharp[j * N + i + d]!;
        across[j * N + i] = s / all;
      }
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        let s = 0;
        for (let d = Math.max(-reach, -j); d <= Math.min(reach, N - 1 - j); d++) s += w[Math.abs(d)]! * across[(j + d) * N + i]!;
        // Nothing at its sides: what is read outside takes the rim's texel.
        const rim = i === 0 || j === 0 || i === N - 1 || j === N - 1;
        data[(k * N + j) * N + i] = rim ? 0 : Math.round(255 * (s / all));
      }
  }
  return data;
}
