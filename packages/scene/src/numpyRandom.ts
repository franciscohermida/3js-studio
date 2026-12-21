// numpy's random numbers, draw for draw: `np.random.default_rng(seed)` (a SeedSequence seeding a PCG64) and the draws
// techniques ported from Python make of it (`random`, `uniform`, `rayleigh`, `normal`, `poisson`), so a port has the original's
// very waves or motes, not merely ones like them. Plain TypeScript, numbers only: the 128-bit state is eight 16-bit limbs, every
// product exact. The algorithms are numpy's (BSD-3-Clause, Copyright (c) 2005-2025, NumPy Developers).
import { EXP_R, FE, FI, KE, KI, NOR_INV_R, NOR_R, WE, WI } from "./numpyZiggurat.ts";

// ---- SeedSequence (numpy/random/bit_generator.pyx) ------------------------------------------------------------------

const INIT_A = 0x43b0d7e5;
const MULT_A = 0x931e8875;
const INIT_B = 0x8b51f9dd;
const MULT_B = 0x58f38ded;
const MIX_MULT_L = 0xca01f9dd;
const MIX_MULT_R = 0x4973f715;
const mul = (a: number, b: number) => Math.imul(a, b) >>> 0;

/** The four 64-bit words (as [high 32, low 32] pairs) `SeedSequence(seed).generate_state(4, np.uint64)` gives. */
function seedWords(seed: number): [number, number][] {
  const entropy: number[] = [];
  for (let n = seed; ; n = Math.floor(n / 2 ** 32)) {
    if (n === 0) {
      if (!entropy.length) entropy.push(0);
      break;
    }
    entropy.push(n % 2 ** 32);
  }
  let hashConst = INIT_A;
  const hashmix = (value: number) => {
    value = (value ^ hashConst) >>> 0;
    hashConst = mul(hashConst, MULT_A);
    value = mul(value, hashConst);
    return (value ^ (value >>> 16)) >>> 0;
  };
  const mix = (x: number, y: number) => {
    const r = (mul(MIX_MULT_L, x) - mul(MIX_MULT_R, y)) >>> 0;
    return (r ^ (r >>> 16)) >>> 0;
  };
  const pool = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) pool[i] = hashmix(i < entropy.length ? entropy[i]! : 0);
  for (let s = 0; s < 4; s++) for (let d = 0; d < 4; d++) if (s !== d) pool[d] = mix(pool[d]!, hashmix(pool[s]!));
  for (let s = 4; s < entropy.length; s++) for (let d = 0; d < 4; d++) pool[d] = mix(pool[d]!, hashmix(entropy[s]!));
  let h = INIT_B;
  const words: number[] = [];
  for (let i = 0; i < 8; i++) {
    let v = (pool[i % 4]! ^ h) >>> 0;
    h = mul(h, MULT_B);
    v = mul(v, h);
    words.push((v ^ (v >>> 16)) >>> 0);
  }
  // uint32 pairs viewed as little-endian uint64s.
  return [0, 1, 2, 3].map((k) => [words[2 * k + 1]!, words[2 * k]!]);
}

// ---- PCG64 (numpy/random/src/pcg64), 128 bits as eight 16-bit limbs, lowest first -----------------------------------

const limbs = (hi: [number, number], lo: [number, number]) => {
  const out = new Float64Array(8);
  const put = (v: number, at: number) => {
    out[at] = v & 0xffff;
    out[at + 1] = v >>> 16;
  };
  put(lo[1], 0);
  put(lo[0], 2);
  put(hi[1], 4);
  put(hi[0], 6);
  return out;
};
const MULT = limbs([0x2360ed05, 0x1fc65da4], [0x4385df64, 0x9fccf645]);

export class NumpyRandom {
  #state = new Float64Array(8);
  #inc = new Float64Array(8);
  #t = new Float64Array(8);
  /** The last output: its high and low 32 bits. */
  #hi = 0;
  #lo = 0;

  constructor(seed: number) {
    const [s0, s1, i0, i1] = seedWords(seed);
    // inc = (initseq << 1) | 1; state = 0; step; state += initstate; step.
    const seq = limbs(i0!, i1!);
    let carry = 1;
    for (let k = 0; k < 8; k++) {
      const v = seq[k]! * 2 + carry;
      this.#inc[k] = v & 0xffff;
      carry = v >>> 16;
    }
    this.#step();
    const init = limbs(s0!, s1!);
    carry = 0;
    for (let k = 0; k < 8; k++) {
      const v = this.#state[k]! + init[k]! + carry;
      this.#state[k] = v % 65536;
      carry = Math.floor(v / 65536);
    }
    this.#step();
  }

  #step() {
    const s = this.#state;
    const t = this.#t;
    let carry = 0;
    for (let k = 0; k < 8; k++) {
      let sum = carry + this.#inc[k]!;
      for (let i = 0; i <= k; i++) sum += s[i]! * MULT[k - i]!;
      t[k] = sum % 65536;
      carry = Math.floor(sum / 65536);
    }
    s.set(t);
  }

  /** The next 64 bits, kept as `#hi` and `#lo`. */
  #next() {
    this.#step();
    const s = this.#state;
    // XSL RR: the state's high 64 bits xor its low 64, turned right by its top six bits.
    const H = ((s[6]! | (s[7]! << 16)) ^ (s[2]! | (s[3]! << 16))) >>> 0;
    const L = ((s[4]! | (s[5]! << 16)) ^ (s[0]! | (s[1]! << 16))) >>> 0;
    const rot = s[7]! >>> 10;
    if (rot === 0) {
      this.#hi = H;
      this.#lo = L;
    } else if (rot < 32) {
      this.#hi = ((H >>> rot) | (L << (32 - rot))) >>> 0;
      this.#lo = ((L >>> rot) | (H << (32 - rot))) >>> 0;
    } else if (rot === 32) {
      this.#hi = L;
      this.#lo = H;
    } else {
      const r = rot - 32;
      this.#hi = ((L >>> r) | (H << (32 - r))) >>> 0;
      this.#lo = ((H >>> r) | (L << (32 - r))) >>> 0;
    }
  }

  /** The next 64 bits as numpy's `random_raw` gives them, as a bigint (for checks). */
  raw(): bigint {
    this.#next();
    return (BigInt(this.#hi) << 32n) | BigInt(this.#lo);
  }

  /** The top 53 bits of the next draw. */
  #top53(): number {
    this.#next();
    return this.#hi * 2097152 + (this.#lo >>> 11);
  }

  /** `random()`: uniform in [0, 1). */
  double(): number {
    return this.#top53() * (1 / 9007199254740992);
  }

  uniform(low: number, high: number): number {
    return low + (high - low) * this.double();
  }

  standardExponential(): number {
    for (;;) {
      this.#next();
      const idx = (this.#lo >>> 3) & 0xff;
      const ri = this.#hi * 2097152 + (this.#lo >>> 11);
      const x = ri * WE[idx]!;
      if (ri < KE[idx]!) return x;
      if (idx === 0) return EXP_R - Math.log1p(-this.double());
      if ((FE[idx - 1]! - FE[idx]!) * this.double() + FE[idx]! < Math.exp(-x)) return x;
    }
  }

  rayleigh(mode: number): number {
    return mode * Math.sqrt(2 * this.standardExponential());
  }

  standardNormal(): number {
    for (;;) {
      this.#next();
      const idx = this.#lo & 0xff;
      const sign = (this.#lo >>> 8) & 1;
      const rabs = (this.#hi & 0x1fffffff) * 8388608 + (this.#lo >>> 9);
      let x = rabs * WI[idx]!;
      if (sign) x = -x;
      if (rabs < KI[idx]!) return x;
      if (idx === 0) {
        const odd = (this.#lo >>> 17) & 1;
        for (;;) {
          const xx = -NOR_INV_R * Math.log1p(-this.double());
          const yy = -Math.log1p(-this.double());
          if (yy + yy > xx * xx) return odd ? -(NOR_R + xx) : NOR_R + xx;
        }
      }
      if ((FI[idx - 1]! - FI[idx]!) * this.double() + FI[idx]! < Math.exp(-0.5 * x * x)) return x;
    }
  }

  normal(loc: number, scale: number): number {
    return loc + scale * this.standardNormal();
  }

  /** `poisson(lam)`: numpy's transformed rejection (PTRS) from 10 up, its multiplication below. */
  poisson(lam: number): number {
    if (lam < 10) {
      if (lam === 0) return 0;
      const enlam = Math.exp(-lam);
      let k = 0;
      let prod = 1;
      for (;;) {
        prod *= this.double();
        if (prod > enlam) k += 1;
        else return k;
      }
    }
    const slam = Math.sqrt(lam);
    const loglam = Math.log(lam);
    const b = 0.931 + 2.53 * slam;
    const a = -0.059 + 0.02483 * b;
    const invalpha = 1.1239 + 1.1328 / (b - 3.4);
    const vr = 0.9277 - 3.6224 / (b - 2);
    for (;;) {
      const U = this.double() - 0.5;
      const V = this.double();
      const us = 0.5 - Math.abs(U);
      const k = Math.floor(((2 * a) / us + b) * U + lam + 0.43);
      if (us >= 0.07 && V <= vr) return k;
      if (k < 0 || (us < 0.013 && V > us)) continue;
      if (Math.log(V) + Math.log(invalpha) - Math.log(a / (us * us) + b) <= -lam + k * loglam - logGamma(k + 1)) return k;
    }
  }

  /** `n` draws of `random()`. */
  doubles(n: number): Float64Array {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = this.double();
    return out;
  }
  rayleighs(n: number, mode = 1): Float64Array {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = this.rayleigh(mode);
    return out;
  }
  normals(n: number, loc: number, scale: number): Float64Array {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = this.normal(loc, scale);
    return out;
  }
}

const LOGGAM = [8.333333333333333e-2, -2.777777777777778e-3, 7.936507936507937e-4, -5.952380952380952e-4, 8.417508417508418e-4, -1.917526917526918e-3, 6.41025641025641e-3, -2.955065359477124e-2, 1.796443723688307e-1, -1.3924322169059];
/** numpy's `random_loggam`: log Γ(x), as its Poisson draw works it out. */
function logGamma(x: number): number {
  if (x === 1 || x === 2) return 0;
  const n = x < 7 ? Math.trunc(7 - x) : 0;
  let x0 = x + n;
  const x2 = (1 / x0) * (1 / x0);
  let gl0 = LOGGAM[9]!;
  for (let k = 8; k >= 0; k--) gl0 = gl0 * x2 + LOGGAM[k]!;
  let gl = gl0 / x0 + 0.5 * 1.8378770664093453 + (x0 - 0.5) * Math.log(x0) - x0;
  if (x < 7)
    for (let k = 1; k <= n; k++) {
      gl -= Math.log(x0 - 1);
      x0 -= 1;
    }
  return gl;
}
