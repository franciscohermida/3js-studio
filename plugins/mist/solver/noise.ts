// The droplets' fine curls: a 64³ tile of the curl of wrapped value noise, made once per seed in
// single precision, each operation rounded as a Rust f32 is, so the tile is the original's (air.wgsl.ts) to the bit.
const f = Math.fround;

function hash(i: number, j: number, k: number, s: number): number {
  let h = (Math.imul(i, 0x8da6b343) ^ Math.imul(j, 0xd8163841) ^ Math.imul(k, 0xcb1ab31f) ^ Math.imul(s, 0x9e3779b1)) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h = (h ^ (h >>> 12)) >>> 0;
  h = Math.imul(h, 0x297a2d39) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return f(f(f((h & 0xffffff) / 16777215) * 2) - 1);
}

/** Smooth value noise, −1 to 1, in single precision; `wrap` the period in cells (0 for none). */
export function vnoise(x: number, y: number, z: number, s: number, wrap: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const fz = Math.floor(z);
  const q = (t: number) => f(f(f(f(t * t) * t)) * f(f(t * f(f(t * 6) - 15)) + 10));
  const tx = q(f(x - fx));
  const ty = q(f(y - fy));
  const tz = q(f(z - fz));
  const m = (a: number) => (wrap > 0 ? ((a % wrap) + wrap) % wrap : a);
  const l = (a: number, b: number, t: number) => f(a + f(f(b - a) * t));
  const h = (a: number, b: number, c: number) => hash(m(fx + a), m(fy + b), m(fz + c), s);
  return l(l(l(h(0, 0, 0), h(1, 0, 0), tx), l(h(0, 1, 0), h(1, 1, 0), tx), ty), l(l(h(0, 0, 1), h(1, 0, 1), tx), l(h(0, 1, 1), h(1, 1, 1), tx), ty), tz);
}

export const TN = 64;

/** The curl tile for a seed: TN³ vectors, x fastest, as vec4s (w unused) ready for the GPU. */
export function curls(seed: number): Float32Array {
  const per = 8;
  const s = f(per / TN);
  const out = new Float32Array(TN * TN * TN * 4);
  const e = f(0.2);
  for (let k = 0; k < TN; k++)
    for (let j = 0; j < TN; j++)
      for (let i = 0; i < TN; i++) {
        const q = [f(i * s), f(j * s), f(k * s)];
        const d = (c: number, ax: number) => {
          const u = q.slice();
          const v = q.slice();
          u[ax] = f(u[ax]! + e);
          v[ax] = f(v[ax]! - e);
          return f(f(vnoise(u[0]!, u[1]!, u[2]!, seed + 40 + c, per) - vnoise(v[0]!, v[1]!, v[2]!, seed + 40 + c, per)) / f(2 * e));
        };
        const o = ((k * TN + j) * TN + i) * 4;
        out[o] = f(d(2, 1) - d(1, 2));
        out[o + 1] = f(d(0, 2) - d(2, 0));
        out[o + 2] = f(d(1, 0) - d(0, 1));
      }
  return out;
}
