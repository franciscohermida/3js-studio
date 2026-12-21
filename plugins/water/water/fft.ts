// Fast Fourier transforms on the processor, of any length made of 2s and 3s (the film's grid is 2048 × 3072), in double precision:
// the reference the GPU's transforms (gpu.ts) are checked against, and what a check in Node runs. Stockham's form, as the GPU's
// (Govindaraju et al., "High Performance Discrete Fourier Transforms on Graphics Processors", 2008): each pass reads one buffer
// and writes the other, radix 4, 3 or 2.

/** The radices a length is made of, largest first, or throws. */
export function radices(n: number): number[] {
  const out: number[] = [];
  let m = n;
  while (m % 4 === 0) (out.push(4), (m /= 4));
  while (m % 2 === 0) (out.push(2), (m /= 2));
  while (m % 3 === 0) (out.push(3), (m /= 3));
  if (m !== 1) throw new Error(`A transform's length is made of 2s and 3s: ${n} isn't.`);
  return out;
}

const plans = new Map<number, { radices: number[]; cos: Float64Array; sin: Float64Array }>();
function plan(n: number) {
  let p = plans.get(n);
  if (!p) {
    const cos = new Float64Array(n);
    const sin = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      cos[t] = Math.cos((2 * Math.PI * t) / n);
      sin[t] = Math.sin((2 * Math.PI * t) / n);
    }
    plans.set(n, (p = { radices: radices(n), cos, sin }));
  }
  return p;
}

const S3 = Math.sqrt(3) / 2;

/**
 * Transforms `n` complex values in place: `sign` −1 forward (numpy's fft), +1 the inverse sum without the 1/n (numpy's ifft
 * times n). `re`, `im` hold them; `tr`, `ti` are scratch of the same length.
 */
export function fft(re: Float64Array, im: Float64Array, tr: Float64Array, ti: Float64Array, sign: 1 | -1): void {
  const n = re.length;
  const { radices: rs, cos, sin } = plan(n);
  let xr = re;
  let xi = im;
  let yr = tr;
  let yi = ti;
  let ns = 1;
  const vr = [0, 0, 0, 0];
  const vi = [0, 0, 0, 0];
  for (const r of rs) {
    const q = n / r;
    const step = n / (ns * r);
    for (let j = 0; j < q; j++) {
      const k = j % ns;
      for (let a = 0; a < r; a++) {
        const t = (k * a * step) % n;
        const c = cos[t]!;
        const s = sign * sin[t]!;
        const pr = xr[j + a * q]!;
        const pi = xi[j + a * q]!;
        vr[a] = pr * c - pi * s;
        vi[a] = pr * s + pi * c;
      }
      const out = Math.floor(j / ns) * ns * r + k;
      if (r === 2) {
        yr[out] = vr[0]! + vr[1]!;
        yi[out] = vi[0]! + vi[1]!;
        yr[out + ns] = vr[0]! - vr[1]!;
        yi[out + ns] = vi[0]! - vi[1]!;
      } else if (r === 4) {
        const [a0, a1, a2, a3] = vr as [number, number, number, number];
        const [b0, b1, b2, b3] = vi as [number, number, number, number];
        // w = i·sign: y1 = x0 + w x1 − x2 − w x3, y3 = x0 − w x1 − x2 + w x3.
        const sr = a0 + a2;
        const si = b0 + b2;
        const dr = a0 - a2;
        const di = b0 - b2;
        const tr2 = a1 + a3;
        const ti2 = b1 + b3;
        const ur = a1 - a3;
        const ui = b1 - b3;
        yr[out] = sr + tr2;
        yi[out] = si + ti2;
        yr[out + 2 * ns] = sr - tr2;
        yi[out + 2 * ns] = si - ti2;
        // w·u = sign·i·(ur + i ui) = (−sign ui, sign ur)
        yr[out + ns] = dr - sign * ui;
        yi[out + ns] = di + sign * ur;
        yr[out + 3 * ns] = dr + sign * ui;
        yi[out + 3 * ns] = di - sign * ur;
      } else {
        const [a0, a1, a2] = vr as [number, number, number];
        const [b0, b1, b2] = vi as [number, number, number];
        // w = −1/2 + i·sign·√3/2.
        const sr = a1 + a2;
        const si = b1 + b2;
        const dr = a1 - a2;
        const di = b1 - b2;
        yr[out] = a0 + sr;
        yi[out] = b0 + si;
        const mr = a0 - 0.5 * sr;
        const mi = b0 - 0.5 * si;
        yr[out + ns] = mr - sign * S3 * di;
        yi[out + ns] = mi + sign * S3 * dr;
        yr[out + 2 * ns] = mr + sign * S3 * di;
        yi[out + 2 * ns] = mi - sign * S3 * dr;
      }
    }
    ns *= r;
    [xr, yr] = [yr, xr];
    [xi, yi] = [yi, xi];
  }
  if (xr !== re) {
    re.set(xr);
    im.set(xi);
  }
}

/**
 * numpy's `ifft2(F).real` times rows × columns (the inverse sum): F is `rows` rows of `cols` complex values, row by row.
 * Answers the real part as float32, as the original keeps it.
 */
export function inverse2Real(fr: Float64Array, fi: Float64Array, rows: number, cols: number): Float32Array {
  const r = Float64Array.from(fr);
  const i = Float64Array.from(fi);
  // Along each row, then down each column.
  let a = new Float64Array(cols);
  let b = new Float64Array(cols);
  let ta = new Float64Array(cols);
  let tb = new Float64Array(cols);
  for (let y = 0; y < rows; y++) {
    a.set(r.subarray(y * cols, (y + 1) * cols));
    b.set(i.subarray(y * cols, (y + 1) * cols));
    fft(a, b, ta, tb, 1);
    r.set(a, y * cols);
    i.set(b, y * cols);
  }
  a = new Float64Array(rows);
  b = new Float64Array(rows);
  ta = new Float64Array(rows);
  tb = new Float64Array(rows);
  const out = new Float32Array(rows * cols);
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      a[y] = r[y * cols + x]!;
      b[y] = i[y * cols + x]!;
    }
    fft(a, b, ta, tb, 1);
    for (let y = 0; y < rows; y++) out[y * cols + x] = a[y]!;
  }
  return out;
}

/**
 * numpy's `irfft2(F, s=(rows, cols))`: F is `rows` rows of `cols/2 + 1` complex values (the half spectrum along a row), the
 * result `rows` × `cols` real values with numpy's 1/(rows·cols). As numpy: down the columns first, then each row's
 * half spectrum to its real values, the imaginary parts of its first and middle bins left out.
 */
export function inverseReal2(fr: Float64Array, fi: Float64Array, rows: number, cols: number): Float32Array {
  const half = cols / 2 + 1;
  const r = Float64Array.from(fr);
  const i = Float64Array.from(fi);
  let a = new Float64Array(rows);
  let b = new Float64Array(rows);
  let ta = new Float64Array(rows);
  let tb = new Float64Array(rows);
  for (let x = 0; x < half; x++) {
    for (let y = 0; y < rows; y++) {
      a[y] = r[y * half + x]!;
      b[y] = i[y * half + x]!;
    }
    fft(a, b, ta, tb, 1);
    for (let y = 0; y < rows; y++) {
      r[y * half + x] = a[y]!;
      i[y * half + x] = b[y]!;
    }
  }
  a = new Float64Array(cols);
  b = new Float64Array(cols);
  ta = new Float64Array(cols);
  tb = new Float64Array(cols);
  const out = new Float32Array(rows * cols);
  const scale = 1 / (rows * cols);
  for (let y = 0; y < rows; y++) {
    const o = y * half;
    a[0] = r[o]!;
    b[0] = 0;
    a[cols / 2] = r[o + cols / 2]!;
    b[cols / 2] = 0;
    for (let k = 1; k < cols / 2; k++) {
      a[k] = r[o + k]!;
      b[k] = i[o + k]!;
      a[cols - k] = r[o + k]!;
      b[cols - k] = -i[o + k]!;
    }
    fft(a, b, ta, tb, 1);
    for (let x = 0; x < cols; x++) out[y * cols + x] = a[x]! * scale;
  }
  return out;
}
