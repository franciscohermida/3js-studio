// The water cooked on the GPU (WebGPU compute): what the processor's reference (water.ts) does, at the film's density in a
// fraction of a second. Measured first: on the processor a frame of the film took 4.2 s in Node (2.6 s for the fields, 1.6 s to
// sample the mesh), over the 2 s a frame may take; the original takes 3 s with eight threads. So the GPU makes:
//
// 1. the steps' spectrum on the fine grid (2048 × 3072 at the film's 2 mm), every bin summing every pressing pad, its height and
//    both slopes packed two to a complex transform (a Hermitian spectrum's inverse is real, so A + iB comes back as a + ib),
//    as numpy's irfft2 reads the half spectrum (the first and middle columns' imaginary parts left out);
// 2. the inverse transforms, Stockham's form in radix 4, 3 and 2 (fft.ts is the same on the processor);
// 3. the idle water's and the breath's tiles: their spectra at the frame are turned on the processor in double precision, as
//    the original does (the finest breath swings through a thousand radians in ten seconds, too many for single precision),
//    and transformed here;
// 4. every vertex's height and slopes, averaged along its sight line (the original's Surface.sample, line for line).
//
// The mesh's layout (mesh.ts) and the vertices' places stay on the processor, in double precision; the GPU answers each vertex's
// height and slopes. Single precision throughout, as numpy keeps most of the original's arrays.
import { radices } from "./fft.ts";
import { layout as layoutOf, type Camera, finish, type Layout, samplePoints } from "./mesh.ts";
import { FPS } from "./params.ts";
import { discTable, draughtAt, gridOf, NU, omega, riseAt, type Tile, type Water } from "./water.ts";

const f32 = Math.fround;

const COMMON = /* wgsl */ `
const PI = 3.14159265358979;
fn cmul(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
fn conj(a: vec2<f32>) -> vec2<f32> { return vec2(a.x, -a.y); }
fn gid(id: vec3<u32>, n: vec3<u32>) -> u32 { return id.x + id.y * n.x * 64u; }
`;

// ---- The steps' spectrum, as a full Hermitian grid ready for a complex inverse ---------------------------------------
const SPECTRUM = /* wgsl */ `${COMMON}
struct U { nx: u32, ny: u32, half: u32, taps: u32, soft: f32, damping: f32, fade: f32, scale: f32 };
struct Tap { tau: f32, w: f32, l: f32, fx: f32, fy: f32, gain: f32, _a: f32, _b: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> kwb: array<f32>;      // K, W, blur / d², group speed per bin of the half spectrum
@group(0) @binding(2) var<storage, read> kxy: array<f32>;      // kx (half), then ky (ny)
@group(0) @binding(3) var<storage, read> tab: array<f32>;      // 2 J1(q) / q at q = 0, 0.01 … 400
@group(0) @binding(4) var<storage, read> taps: array<Tap>;
@group(0) @binding(5) var<storage, read> phase: array<vec2<f32>>; // per tap: exp(-i kx (x - x0)) (half), then exp(-i ky (y - y0)) (ny)
@group(0) @binding(6) var<storage, read_write> out: array<vec2<f32>>; // two full grids: height + i slope x, slope y
@group(0) @binding(7) var<storage, read> rooms: array<vec2<f32>>;    // per tap: room to the grid's side and the ramp (0: no limit)

fn disc(ka: f32) -> f32 {
  let i = min(ka * 100.0, 39999.0);
  let j = u32(i);
  return tab[j] + (tab[j + 1u] - tab[j]) * (i - f32(j));
}
// sin of a large argument: brought into [-π, π] first (2π as 6.28125 plus the rest, the first exact times any whole turn here).
fn sinr(x: f32) -> f32 {
  let k = round(x * 0.159154943);
  return sin((x - k * 6.28125) - k * 0.0019353071795864769);
}
// The half spectrum's bin (c, r): the steps' height spectrum times blur / d².
fn spec(c: u32, r: u32) -> vec2<f32> {
  let b = (r * u.half + c) * 4u;
  // A wave this grid doesn't keep (the other of a walker's two has it) costs nothing.
  if (kwb[b + 2u] == 0.0) { return vec2(0.0); }
  let K = kwb[b];
  let W = kwb[b + 1u];
  let cg = kwb[b + 3u];
  let kx = kxy[c];
  let ky = kxy[u.half + r];
  var S = vec2<f32>(0.0);
  let stride = u.half + u.ny;
  for (var t = 0u; t < u.taps; t++) {
    let p = taps[t];
    let along = kx * p.fx + ky * p.fy;
    let across = -kx * p.fy + ky * p.fx;
    let q = sqrt((along * p.l) * (along * p.l) + (across * p.w) * (across * p.w));
    // A grid that moves with what it follows keeps each wave only while its group's front, cg × age from the pad, is short of the
    // grid's side: it fades over the ramp, so no wave ever reaches the side and comes back from the other.
    let room = rooms[t];
    let fits = select(1.0, smoothstep(0.0, room.y, room.x - cg * p.tau), room.y > 0.0);
    let s = disc(q) * exp(-0.5 * (u.soft * q) * (u.soft * q)) * K / W * sinr(W * p.tau)
      * exp(-2.0 * ${NU} * u.damping * K * K * p.tau - u.fade * p.tau) * p.gain * fits;
    S += s * cmul(phase[t * stride + c], phase[t * stride + u.half + r]);
  }
  return S * kwb[b + 2u];
}
// Height, slope x and slope y spectra at a bin of the half spectrum.
struct Three { h: vec2<f32>, x: vec2<f32>, y: vec2<f32> };
fn three(c: u32, r: u32) -> Three {
  let S = spec(c, r);
  let kx = kxy[c];
  let ky = kxy[u.half + r];
  return Three(S, vec2(-kx * S.y, kx * S.x), vec2(-ky * S.y, ky * S.x));
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) n: vec3<u32>) {
  let i = w.x * 64u + l + w.y * n.x * 64u;
  let N = u.nx * u.ny;
  if (i >= N) { return; }
  let c = i % u.nx;
  let r = i / u.nx;
  let mr = (u.ny - r) % u.ny;
  var v: Three;
  if (c > 0u && c < u.nx / 2u) {
    v = three(c, r);
  } else if (c > u.nx / 2u) {
    let m = three(u.nx - c, mr);
    v = Three(conj(m.h), conj(m.x), conj(m.y));
  } else {
    // The first and middle columns: numpy's c2r reads only the real part of what the column transform gives.
    let a = three(c, r);
    let b = three(c, mr);
    v = Three(0.5 * (a.h + conj(b.h)), 0.5 * (a.x + conj(b.x)), 0.5 * (a.y + conj(b.y)));
  }
  // height + i slope x, and slope y; numpy's irfft2 divides by the grid's size.
  out[i] = u.scale * vec2(v.h.x - v.x.y, v.h.y + v.x.x);
  out[N + i] = u.scale * v.y;
}
`;

// ---- One pass of a batch of transforms -------------------------------------------------------------------------------
const FFT = /* wgsl */ `${COMMON}
struct U { base: u32, n: u32, radix: u32, ns: u32, batchStride: u32, elemStride: u32, batches: u32, tw: u32, sign: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> src: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> tw: array<vec2<f32>>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let i = w.x * 64u + l + w.y * nw.x * 64u;
  let q = u.n / u.radix;
  if (i >= q * u.batches) { return; }
  let j = i % q;
  let batch = i / q;
  let at = u.base + batch * u.batchStride;
  let k = j % u.ns;
  let step = u.n / (u.ns * u.radix);
  var v: array<vec2<f32>, 4>;
  for (var a = 0u; a < u.radix; a++) {
    let t = tw[u.tw + (k * a * step) % u.n];
    v[a] = cmul(src[at + (j + a * q) * u.elemStride], vec2(t.x, u.sign * t.y));
  }
  let o = (j / u.ns) * u.ns * u.radix + k;
  let s = u.sign;
  if (u.radix == 2u) {
    dst[at + o * u.elemStride] = v[0] + v[1];
    dst[at + (o + u.ns) * u.elemStride] = v[0] - v[1];
  } else if (u.radix == 4u) {
    let sm = v[0] + v[2];
    let df = v[0] - v[2];
    let tt = v[1] + v[3];
    let uu = v[1] - v[3];
    let wu = vec2(-s * uu.y, s * uu.x);
    dst[at + o * u.elemStride] = sm + tt;
    dst[at + (o + 2u * u.ns) * u.elemStride] = sm - tt;
    dst[at + (o + u.ns) * u.elemStride] = df + wu;
    dst[at + (o + 3u * u.ns) * u.elemStride] = df - wu;
  } else {
    let sm = v[1] + v[2];
    let df = v[1] - v[2];
    let m = v[0] - 0.5 * sm;
    let r = s * 0.8660254037844386 * vec2(-df.y, df.x);
    dst[at + o * u.elemStride] = v[0] + sm;
    dst[at + (o + u.ns) * u.elemStride] = m + r;
    dst[at + (o + 2u * u.ns) * u.elemStride] = m - r;
  }
}
`;

/**
 * The same transform a line at a time: a workgroup takes a whole line into its own memory, goes through every radix there, and puts it back, so
 * a line's values cross the GPU's main memory once each way instead of once a radix. The passes above spend nearly all their time there on a GPU
 * that shares the computer's memory: the tiles took 239 ms a frame on a small integrated one (two compute units), and take 58 this way. The
 * radices, their order and the arithmetic are the passes' own.
 */
function lineFft(n: number): string {
  const stages: string[] = [];
  let ns = 1;
  let [from, to] = ["a", "b"];
  for (const R of radices(n)) {
    const q = n / R;
    const step = n / (ns * R);
    const v = (k: number) => (k === 0 ? `${from}[j]` : ns === 1 ? `${from}[j + ${k * q}u]` : `cmul(${from}[j + ${k * q}u], tw[u.tw + (k * ${k * step}u) % ${n}u])`);
    const out =
      R === 2
        ? `${to}[o] = v0 + v1; ${to}[o + ${ns}u] = v0 - v1;`
        : R === 4
          ? `let sm = v0 + v2; let df = v0 - v2; let tt = v1 + v3; let uu = v1 - v3; let wu = vec2(-uu.y, uu.x);
      ${to}[o] = sm + tt; ${to}[o + ${2 * ns}u] = sm - tt; ${to}[o + ${ns}u] = df + wu; ${to}[o + ${3 * ns}u] = df - wu;`
          : `let sm = v1 + v2; let df = v1 - v2; let m = v0 - 0.5 * sm; let r = 0.8660254037844386 * vec2(-df.y, df.x);
      ${to}[o] = v0 + sm; ${to}[o + ${ns}u] = m + r; ${to}[o + ${2 * ns}u] = m - r;`;
    stages.push(`
  for (var j = l; j < ${q}u; j += 256u) {
      let k = j % ${ns}u;
      let o = (j / ${ns}u) * ${ns * R}u + k;
      ${Array.from({ length: R }, (_, k) => `let v${k} = ${v(k)};`).join(" ")}
      ${out}
  }
  workgroupBarrier();`);
    ns *= R;
    [from, to] = [to, from];
  }
  return /* wgsl */ `${COMMON}
struct U { base: u32, lines: u32, lineStride: u32, elemStride: u32, tw: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> data: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> tw: array<vec2<f32>>;
var<workgroup> a: array<vec2<f32>, ${n}>;
var<workgroup> b: array<vec2<f32>, ${n}>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32) {
  let at = u.base + w.x * u.lineStride;
  for (var i = l; i < ${n}u; i += 256u) { a[i] = data[at + i * u.elemStride]; }
  workgroupBarrier();${stages.join("")}
  for (var i = l; i < ${n}u; i += 256u) { data[at + i * u.elemStride] = ${from}[i]; }
}
`;
}

// ---- A tile's height and slopes spectra from its spectrum at the frame ----------------------------------------------
const CHANNELS = /* wgsl */ `${COMMON}
struct U { n: u32, src: u32, dst: u32, channels: u32, L: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> H: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> out: array<vec2<f32>>;
fn k(i: u32) -> f32 {
  let m = select(f32(i) - f32(u.n), f32(i), i < (u.n + 1u) / 2u);
  return 2.0 * PI * m / u.L;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let i = w.x * 64u + l + w.y * nw.x * 64u;
  let N = u.n * u.n;
  if (i >= N) { return; }
  let h = H[u.src + i];
  out[u.dst + i] = h;
  if (u.channels == 3u) {
    let kx = k(i % u.n);
    let ky = k(i / u.n);
    out[u.dst + N + i] = vec2(-kx * h.y, kx * h.x);
    out[u.dst + 2u * N + i] = vec2(-ky * h.y, ky * h.x);
  }
}
`;

// ---- Each vertex's height and slopes, averaged along its sight line (the original's Surface.sample) -------------------------
/** The sampling settings' fields every sampler shares (the idle water's and the breath's tiles, the draught), in order. */
export const SAMPLE_FIELDS = /* wgsl */ `
  vertices: u32, sub: u32, fine: u32, breath: u32,
  nx: u32, ny: u32, x0: f32, y0: f32,
  d: f32, margin: f32, maxSlope: f32, rings: f32,
  ambCell: f32, b0Cell: f32, b1Cell: f32, maskCell: f32,
  b0c: f32, b0s: f32, b1c: f32, b1s: f32,
  cover0: f32, cover1: f32, calm: f32, level: f32,
  bend: f32, bendRadius: f32, bendX: f32, bendY: f32,
  wind: f32, _a: f32, _b: f32, _c: f32,
  draughtX: f32, draughtY: f32, draughtGain: f32, puffs: u32,`;
/**
 * What every sampler shares: Catmull-Rom over a tile, wrapped, and the breath at a place (its patches, two turned tiles, the bend
 * round the door, the draught). Reads the settings' SAMPLE_FIELDS as `u`, the tiles as `tiles`, the draught as `puffs`.
 */
export const SAMPLE_TILES = /* wgsl */ `
const AMB = AMB_N;
fn cr(f: f32) -> vec4<f32> {
  let f2 = f * f;
  let f3 = f2 * f;
  return vec4(-0.5 * f + f2 - 0.5 * f3, 1.0 - 2.5 * f2 + 1.5 * f3, 0.5 * f + 2.0 * f2 - 1.5 * f3, -0.5 * f2 + 0.5 * f3);
}
fn wrap(a: i32, n: u32) -> u32 { let m = i32(n); return u32(((a % m) + m) % m); }
// Catmull-Rom of a tile's channels (their real parts) at (u, v) cells: 'count' channels of n² from 'base'.
fn tile(base: u32, n: u32, count: u32, uu: f32, vv: f32) -> vec3<f32> {
  let fi = floor(uu);
  let fj = floor(vv);
  let wx = cr(uu - fi);
  let wy = cr(vv - fj);
  let i = i32(fi);
  let j = i32(fj);
  let N = n * n;
  var o = vec3<f32>(0.0);
  for (var b = 0; b < 4; b++) {
    let row = wrap(j + b - 1, n) * n;
    for (var a = 0; a < 4; a++) {
      let w = wx[a] * wy[b];
      let idx = base + row + wrap(i + a - 1, n);
      o.x += w * tiles[idx].x;
      if (count == 3u) {
        o.y += w * tiles[idx + N].x;
        o.z += w * tiles[idx + 2u * N].x;
      }
    }
  }
  return o;
}
fn breathAt(x0: f32, y0: f32) -> vec3<f32> {
  var x = x0;
  var y = y0;
  var J = vec4<f32>(1.0, 0.0, 0.0, 1.0);
  if (u.bend > 0.0) {
    let dx = x - u.bendX;
    let dy = y - u.bendY;
    let r = sqrt(dx * dx + dy * dy) + 1e-6;
    let th = atan2(dy, dx) - u.wind;
    let w = u.bend * exp(-(r / u.bendRadius) * (r / u.bendRadius));
    let t2 = th - 0.5 * w * sin(2.0 * th);
    let tr = w * r / (u.bendRadius * u.bendRadius) * sin(2.0 * th);
    let tt = 1.0 - w * cos(2.0 * th);
    let ux = dx / r;
    let uy = dy / r;
    let c = cos(t2);
    let s = sin(t2);
    let C = cos(u.wind);
    let S = sin(u.wind);
    let along = r * c;
    let across = r * sin(th);
    let ax = c * ux - s * (tr * r * ux - tt * uy);
    let ay = c * uy - s * (tr * r * uy + tt * ux);
    x = u.bendX + along * C - across * S;
    y = u.bendY + along * S + across * C;
    J = vec4(ax * C + S * S, ay * C - C * S, ax * S - S * C, ay * S + C * C);
  }
  let b0 = 3u * AMB * AMB;
  let bn = BREATH_N;
  let b1 = b0 + 3u * bn * bn;
  let mk = b1 + 3u * bn * bn;
  let g = tile(mk, 96u, 1u, x0 / u.maskCell, y0 / u.maskCell).x;
  var q = clamp((g - u.cover0) / (u.cover1 - u.cover0), 0.0, 1.0);
  q = (u.calm + (1.0 - u.calm) * q * q * (3.0 - 2.0 * q)) * u.level;
  // The draught of the opening door (the original's Breath.draught): a swell of the breath passing outward from where it starts.
  if (u.puffs > 0u) {
    let r = length(vec2(x0 - u.draughtX, y0 - u.draughtY));
    var gd = 0.0;
    for (var k = 0u; k < u.puffs; k++) {
      let z = (r - puffs[3u * k + 1u]) / puffs[3u * k + 2u];
      gd += puffs[3u * k] * exp(-z * z);
    }
    q *= 1.0 + u.draughtGain * gd;
  }
  var h = 0.0;
  var sx = 0.0;
  var sy = 0.0;
  let t0 = tile(b0, bn, 3u, (x * u.b0c + y * u.b0s) / u.b0Cell, (y * u.b0c - x * u.b0s) / u.b0Cell);
  h += t0.x; sx += t0.y * u.b0c - t0.z * u.b0s; sy += t0.y * u.b0s + t0.z * u.b0c;
  let t1 = tile(b1, bn, 3u, (x * u.b1c + y * u.b1s) / u.b1Cell, (y * u.b1c - x * u.b1s) / u.b1Cell);
  h += t1.x; sx += t1.y * u.b1c - t1.z * u.b1s; sy += t1.y * u.b1s + t1.z * u.b1c;
  if (u.bend > 0.0) {
    let uu = J.x * sx + J.z * sy;
    let vv = J.y * sx + J.w * sy;
    let k = sqrt((sx * sx + sy * sy) / max(uu * uu + vv * vv, 1e-12));
    sx = uu * k;
    sy = vv * k;
  }
  return vec3(h, sx, sy) * q;
}
`;
const SAMPLE_FINE = /* wgsl */ `
fn fineAt(uu: f32, vv: f32) -> vec3<f32> {
  let fi = floor(uu);
  let fj = floor(vv);
  let wx = cr(uu - fi);
  let wy = cr(vv - fj);
  let i = i32(fi);
  let j = i32(fj);
  let N = u.nx * u.ny;
  var o = vec3<f32>(0.0);
  for (var b = 0; b < 4; b++) {
    let row = wrap(j + b - 1, u.ny) * u.nx;
    for (var a = 0; a < 4; a++) {
      let w = wx[a] * wy[b];
      let idx = row + wrap(i + a - 1, u.nx);
      let hx = fine[idx];
      o += w * vec3(hx.x, hx.y, fine[N + idx].x);
    }
  }
  return o;
}
fn surface(x: f32, y: f32) -> vec3<f32> {
  var o = tile(0u, AMB, 3u, x / u.ambCell, y / u.ambCell);
  var bh = vec3<f32>(0.0);
  var keep = 1.0;
  if (u.breath == 1u) { bh = breathAt(x, y); }
  if (u.fine == 1u) {
    let X1 = u.x0 + f32(u.nx) * u.d;
    let Y1 = u.y0 + f32(u.ny) * u.d;
    let e = min(min(x - u.x0, X1 - x), min(y - u.y0, Y1 - y)) / u.margin;
    if (e > 0.0) {
      var k = clamp(e, 0.0, 1.0);
      k = k * k * (3.0 - 2.0 * k);
      let F = fineAt((x - u.x0) / u.d, (y - u.y0) / u.d);
      let s2 = F.y * F.y + F.z * F.z;
      let ease = k / sqrt(1.0 + s2 / (u.maxSlope * u.maxSlope));
      o += F * ease;
      if (u.breath == 1u) { keep = 1.0 / (1.0 + (s2 + (150.0 * F.x) * (150.0 * F.x)) * k * k / (u.rings * u.rings)); }
    }
  }
  return o + bh * keep;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let v = w.x * 64u + l + w.y * nw.x * 64u;
  if (v >= u.vertices) { return; }
  var s = vec3<f32>(0.0);
  for (var k = 0u; k < u.sub; k++) {
    let p = points[v * u.sub + k];
    s += surface(p.x, p.y) / f32(u.sub);
  }
  out[v * 3u] = s.x;
  out[v * 3u + 1u] = s.y;
  out[v * 3u + 2u] = s.z;
}
`;
const SAMPLE = /* wgsl */ `${COMMON}
struct U {
${SAMPLE_FIELDS}
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> fine: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> tiles: array<vec2<f32>>;   // ambient ×3 (512²), breath tiles ×3 (n²) each, the patches (96²)
@group(0) @binding(3) var<storage, read> points: array<vec2<f32>>;
@group(0) @binding(4) var<storage, read_write> out: array<f32>;
@group(0) @binding(5) var<storage, read> puffs: array<f32>;          // the draught's pushes: amp, reach, width each
${SAMPLE_TILES}
${SAMPLE_FINE}
`;

/** A dispatch over `threads` threads in workgroups of 64, two-dimensional when there are more than 65535 workgroups. */
function groups(threads: number): [number, number] {
  const g = Math.ceil(threads / 64);
  if (g <= 32768) return [g, 1];
  return [32768, Math.ceil(g / 32768)];
}

const STORAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;

// ---- GPU-side tile phase rotation (replaces per-frame CPU loop + 11 MB upload in real-time mode) ---------------------
const TILE_ROTATE = /* wgsl */ `${COMMON}
struct U { count: u32, t: f32, _a: u32, _b: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> baseSpec: array<vec4<f32>>; // (re, im, omegaOrRate, 0)
@group(0) @binding(2) var<storage, read_write> outH: array<vec2<f32>>;
fn reduce2pi(x: f32) -> f32 {
  let k = round(x * 0.159154943);
  return (x - k * 6.28125) - k * 0.0019353071795864769;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let i = w.x * 64u + l + w.y * nw.x * 64u;
  if (i >= u.count) { return; }
  let s = baseSpec[i];
  let ph = reduce2pi(-s.z * u.t);
  let c = cos(ph);
  let n = sin(ph);
  outH[i] = vec2(s.x * c - s.y * n, s.x * n + s.y * c);
}
`;

// ---- Each pad's phase across the grid's columns and rows, exp(-i k d), for the spectrum (real time) ------------------------
const PHASES = /* wgsl */ `${COMMON}
struct U { half: u32, ny: u32, taps: u32, _a: u32 };
struct Tap { tau: f32, w: f32, l: f32, fx: f32, fy: f32, gain: f32, dx: f32, dy: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> kxy: array<f32>;
@group(0) @binding(2) var<storage, read> taps: array<Tap>;
@group(0) @binding(3) var<storage, read_write> phase: array<vec2<f32>>;
fn reduce2pi(x: f32) -> f32 {
  let k = round(x * 0.159154943);
  return (x - k * 6.28125) - k * 0.0019353071795864769;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let i = w.x * 64u + l + w.y * nw.x * 64u;
  let stride = u.half + u.ny;
  if (i >= stride * u.taps) { return; }
  let t = i / stride;
  let j = i % stride;
  let d = select(taps[t].dy, taps[t].dx, j < u.half);
  let a = reduce2pi(kxy[j] * d);
  phase[i] = vec2(cos(a), -sin(a));
}
`;

// ---- A transform's result moved back from the scratch, when its passes are odd in count --------------------------------
const COPY = /* wgsl */ `
struct U { base: u32, count: u32, _a: u32, _b: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> src: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec2<f32>>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let i = w.x * 64u + l + w.y * nw.x * 64u;
  if (i >= u.count) { return; }
  dst[u.base + i] = src[u.base + i];
}
`;

// ---- Pack FFT output buffers directly into rgba16float storage textures (zero CPU readback) --------------------------
const PACK_FINE = /* wgsl */ `
struct U { nx: u32, ny: u32, hasFine: u32, _a: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> fine: array<vec2<f32>>;
@group(0) @binding(2) var outTex: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= u.nx || id.y >= u.ny) { return; }
  if (u.hasFine == 0u) {
    textureStore(outTex, vec2<i32>(id.xy), vec4<f32>(0.0));
    return;
  }
  let idx = id.y * u.nx + id.x;
  let N = u.nx * u.ny;
  let hx = fine[idx];
  let sy = fine[N + idx].x;
  let h = hx.x;
  let sx = hx.y;
  let ringEnergy = sqrt(sx * sx + sy * sy + (150.0 * h) * (150.0 * h));
  textureStore(outTex, vec2<i32>(id.xy), vec4<f32>(h, sx, sy, ringEnergy));
}
`;

const PACK_TILE = /* wgsl */ `
struct U { n: u32, base: u32, channels: u32, _a: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> tiles: array<vec2<f32>>;
@group(0) @binding(2) var outTex: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= u.n || id.y >= u.n) { return; }
  let N = u.n * u.n;
  let idx = u.base + id.y * u.n + id.x;
  let h = tiles[idx].x;
  if (u.channels == 3u) {
    let sx = tiles[idx + N].x;
    let sy = tiles[idx + 2u * N].x;
    textureStore(outTex, vec2<i32>(id.xy), vec4<f32>(h, sx, sy, 0.0));
  } else {
    textureStore(outTex, vec2<i32>(id.xy), vec4<f32>(h, 0.0, 0.0, 0.0));
  }
}
`;

/** What a cook keeps (both default true, and `keep` 1): a grid for the steps alone, or the tiles alone, needs no buffers for the other. */
export interface WaterGpuOptions {
  /** Whether it cooks the steps' fine grid. */
  fine?: boolean;
  /** Whether it cooks the idle water's and the breath's tiles. */
  tiles?: boolean;
  /**
   * A factor on the steps' waves at each wavenumber |k| (radians a metre), applied with the film's own blur: 1 keeps them all.
   * Two grids whose factors add up to 1 everywhere share the waves between them, a fine one the short and a wide one the long.
   */
  keep?: (k: number) => number;
  /**
   * The transforms' scratch, shared by cooks that never run at once (two grids of one surface): at least as large as this one's
   * steps' grid needs (cells × 16 bytes). Left out, its own.
   */
  scratch?: GPUBuffer;
}

/** Where a cook of the steps puts its grid: its first cell and its turn (water.ts's space), each step weighted. */
export interface StepsFrame {
  origin: readonly [number, number];
  rotation: number;
  /** A factor per step (by its index in `water.steps`): 0 leaves it out. Default 1. */
  weights?: ArrayLike<number>;
  /**
   * Per step, the room its waves have before the grid's side (metres from its pads to the nearest side): each wave is kept while
   * its group's front (its group speed × the pad's age) is short of it, fading over `ramp`. Left out, no limit.
   */
  rooms?: ArrayLike<number>;
  ramp?: number;
}

/** Target GPUTextures for zero-readback real-time rendering (`rgba16float`, `STORAGE_BINDING | TEXTURE_BINDING`). */
export interface WaterTextureTargets {
  fine: GPUTexture;
  ambient: GPUTexture;
  breath0?: GPUTexture;
  breath1?: GPUTexture;
  mask?: GPUTexture;
}

export interface CookTexturesOptions {
  /** Where the grid's first cell is, in the water's space (metres): the grid moves with what it follows. Default: the domain's corner. */
  origin?: readonly [number, number];
  /**
   * The grid's turn in the water's space (radians, about Z): its rows run along (cos, sin) from `origin`. The steps are cooked in the
   * grid's own axes, so its slopes come back along them, and a reader turns them back. Default 0.
   */
  rotation?: number;
  /** A factor per step (by its index in `water.steps`) on its waves in this grid: 0 leaves it out, so it costs nothing. Default 1. */
  weights?: ArrayLike<number>;
  /** Whether to cook the tiles too (when this cook has them), or which of them, by their order (ambient, the breath's, its patches). Default true. */
  tiles?: boolean | ((tile: number) => boolean);
  /** Optional external command encoder (caller submits). */
  encoder?: GPUCommandEncoder;
  /** Optional WebGPU timestamp-query writes for the water compute pass. */
  timestampWrites?: GPUComputePassTimestampWrites;
}

/** What a frame's cook took, milliseconds by part. */
export interface CookTimes {
  spectra: number;
  gpu: number;
  finish: number;
  total: number;
}

/** The GPU's cook for one Water (one set of settings and steps). */
export class WaterGpu {
  readonly device: GPUDevice;
  readonly water: Water;
  #grid: ReturnType<typeof gridOf>;
  #pipelines: Record<"spectrum" | "fft" | "channels" | "sample", GPUComputePipeline>;
  #fine: GPUBuffer;
  #scratch: GPUBuffer;
  #tiles: GPUBuffer;
  #tilesScratch: GPUBuffer;
  #hup: GPUBuffer;
  #kwb: GPUBuffer;
  #kxy: GPUBuffer;
  #tab: GPUBuffer;
  #taps: GPUBuffer;
  #rooms: GPUBuffer;
  #phase: GPUBuffer;
  #tw: GPUBuffer;
  #twAt = new Map<number, number>();
  #specU: GPUBuffer;
  #sampleU: GPUBuffer;
  #puffs: GPUBuffer;
  #bn: number;
  #ambN: number;
  #rtPipelines: Record<"tileRotate" | "packFine" | "packTile" | "phases", GPUComputePipeline> | null = null;
  #phaseU: GPUBuffer | null = null;
  #copy: GPUComputePipeline | null = null;
  #baseSpec: GPUBuffer | null = null;
  #totalHCount = 0;
  #rotateU: GPUBuffer | null = null;
  #packFineU: GPUBuffer | null = null;
  #packTileUs: GPUBuffer[] = [];
  #fineWasActive = true;
  #hasTiles: boolean;
  #ownScratch: boolean;
  #rtBinds = new Map<string, GPUBindGroup>();
  #views = new WeakMap<GPUTexture, GPUTextureView>();
  /** The tiles' places in `#tiles` (complex values): ambient's three channels, each breath tile's three, the patches. */
  #slots: { tile: Tile; at: number; channels: number; hAt: number }[] = [];
  points: { buffer: GPUBuffer; out: GPUBuffer; read: GPUBuffer; layout: Layout; key: string } | null = null;
  #fftPasses = new Map<string, { pipeline: GPUComputePipeline; bind: [GPUBindGroup, GPUBindGroup]; threads: number }[]>();

  static async device(): Promise<GPUDevice> {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("The water's cook needs WebGPU, and this browser gave no GPU adapter.");
    const want = 268435456;
    return adapter.requestDevice({
      label: "water",
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(want, adapter.limits.maxStorageBufferBindingSize),
        maxBufferSize: Math.min(want, adapter.limits.maxBufferSize),
      },
    });
  }

  constructor(device: GPUDevice, water: Water, options: WaterGpuOptions = {}) {
    this.device = device;
    this.water = water;
    const withFine = options.fine ?? true;
    const withTiles = options.tiles ?? true;
    this.#hasTiles = withTiles;
    const g = (this.#grid = gridOf(water.p));
    const { nx, ny } = g;
    const half = nx / 2 + 1;
    const make = (label: string, code: string) =>
      device.createComputePipeline({ label, layout: "auto", compute: { module: device.createShaderModule({ label, code }), entryPoint: "main" } });
    this.#bn = water.breath?.tiles[0]?.n ?? 768;
    this.#ambN = water.ambient.n;
    this.#pipelines = {
      spectrum: make("water spectrum", SPECTRUM),
      fft: make("water fft", FFT),
      channels: make("water channels", CHANNELS),
      sample: make("water sample", SAMPLE.replace("BREATH_N", `${this.#bn}u`).replace("AMB_N", `${this.#ambN}u`)),
    };
    const buffer = (label: string, size: number, usage = STORAGE) => device.createBuffer({ label, size: Math.max(16, Math.ceil(size / 16) * 16), usage });
    const N = withFine ? nx * ny : 0;
    this.#fine = buffer("water fine", N * 2 * 8);
    this.#ownScratch = !options.scratch;
    this.#scratch = options.scratch ?? buffer("water fine scratch", N * 2 * 8);
    if (this.#scratch.size < N * 2 * 8) throw new Error("The shared scratch is smaller than this grid needs.");
    // K, W and blur / d² per bin of the half spectrum, in single precision as the original keeps them.
    const kwb = new Float32Array(withFine ? ny * half * 4 : 4);
    const shutter = water.p.shutter / FPS;
    const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
    for (let r = 0; r < (withFine ? ny : 0); r++)
      for (let c = 0; c < half; c++) {
        const i = r * half + c;
        const K = i === 0 ? f32(1e-6) : f32(Math.sqrt(f32(f32(g.kx[c]! ** 2) + f32(g.ky[r]! ** 2))));
        const W = f32(omega(K, water.p.depth));
        const blur = f32(f32(sinc((W * shutter) / 2 / Math.PI)) * f32(Math.exp(-0.5 * (K * water.p.edge) ** 2 - 0.5 * (W * water.p.press) ** 2)));
        // The group speed dω/dk: how fast a ring's waves of this length spread.
        const cg = (omega(K * 1.001, water.p.depth) - omega(K * 0.999, water.p.depth)) / (K * 0.002);
        kwb.set([K, W, (blur / g.d ** 2) * (options.keep ? options.keep(K) : 1), cg], i * 4);
      }
    this.#kwb = buffer("water kwb", kwb.byteLength);
    device.queue.writeBuffer(this.#kwb, 0, kwb);
    const kxy = new Float32Array(half + ny);
    kxy.set(g.kx, 0);
    kxy.set(g.ky, half);
    this.#kxy = buffer("water kxy", kxy.byteLength);
    device.queue.writeBuffer(this.#kxy, 0, kxy);
    const tab = discTable();
    this.#tab = buffer("water disc", tab.byteLength);
    device.queue.writeBuffer(this.#tab, 0, tab);
    this.#taps = buffer("water taps", 64 * 32);
    this.#rooms = buffer("water rooms", 64 * 8);
    this.#phase = buffer("water phases", 64 * (half + ny) * 8);
    // Twiddles for every length used.
    const tiles = [water.ambient, ...(water.breath?.tiles ?? [])];
    const lengths = [...new Set([nx, ny, ...tiles.map((t) => t.n), ...(water.breath ? [water.breath.mask.m] : [])])];
    const tw: number[] = [];
    for (const n of lengths) {
      this.#twAt.set(n, tw.length / 2);
      for (let t = 0; t < n; t++) tw.push(Math.cos((2 * Math.PI * t) / n), Math.sin((2 * Math.PI * t) / n));
    }
    this.#tw = buffer("water twiddles", tw.length * 4);
    device.queue.writeBuffer(this.#tw, 0, new Float32Array(tw));
    // The tiles' slots.
    let at = 0;
    let hAt = 0;
    for (const tile of tiles) {
      this.#slots.push({ tile, at, channels: 3, hAt });
      at += 3 * tile.n * tile.n;
      hAt += tile.n * tile.n;
    }
    if (water.breath) {
      const m = water.breath.mask;
      this.#slots.push({ tile: { n: m.m, L: m.L } as Tile, at, channels: 1, hAt });
      at += m.m * m.m;
      hAt += m.m * m.m;
    }
    if (!withTiles) {
      at = 0;
      hAt = 0;
      this.#slots = [];
    }
    this.#tiles = buffer("water tiles", at * 8);
    this.#tilesScratch = buffer("water tiles scratch", at * 8);
    this.#hup = buffer("water tiles' spectra", hAt * 8);
    this.#totalHCount = hAt;
    this.#specU = buffer("water spectrum settings", 32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.#sampleU = buffer("water sample settings", 144, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.#puffs = buffer("water draught", 64 * 12);
  }

  /** Lazily uploads static tile spectra (re, im, omegaOrRate) once for GPU-only real-time phase rotation. */
  #ensureRealtime(): Record<"tileRotate" | "packFine" | "packTile" | "phases", GPUComputePipeline> {
    if (this.#rtPipelines) return this.#rtPipelines;
    const { device } = this;
    const make = (label: string, code: string) =>
      device.createComputePipeline({ label, layout: "auto", compute: { module: device.createShaderModule({ label, code }), entryPoint: "main" } });
    this.#rtPipelines = {
      tileRotate: make("water tile rotate", TILE_ROTATE),
      packFine: make("water pack fine", PACK_FINE),
      packTile: make("water pack tile", PACK_TILE),
      phases: make("water tap phases", PHASES),
    };
    this.#phaseU = device.createBuffer({ label: "water phases u", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const baseData = new Float32Array(this.#totalHCount * 4);
    for (const s of this.#slots) {
      const o = s.hAt * 4;
      if (s.channels === 3) {
        const { re, im, w } = s.tile;
        for (let i = 0; i < re.length; i++) {
          baseData[o + i * 4] = re[i]!;
          baseData[o + i * 4 + 1] = im[i]!;
          baseData[o + i * 4 + 2] = w[i]!;
        }
      } else {
        const m = this.water.breath!.mask;
        const b = this.water.p.breath!;
        for (let i = 0; i < m.re.length; i++) {
          baseData[o + i * 4] = m.re[i]!;
          baseData[o + i * 4 + 1] = m.im[i]!;
          baseData[o + i * 4 + 2] = m.along[i]! * b.drift + m.drift[i]!;
        }
      }
    }
    this.#baseSpec = device.createBuffer({ label: "water static spectra", size: Math.max(16, baseData.byteLength), usage: STORAGE });
    device.queue.writeBuffer(this.#baseSpec, 0, baseData);
    this.#rotateU = device.createBuffer({ label: "water rotate u", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#packFineU = device.createBuffer({ label: "water pack fine u", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#packTileUs = this.#slots.map((s) => {
      const u = device.createBuffer({ label: "water pack tile u", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(u, 0, new Uint32Array([s.tile.n, s.at, s.channels, 0]));
      return u;
    });
    return this.#rtPipelines;
  }

  /** Room for `n` pads pressing at once (the buffers grown to twice that when short), each one's room written as `rooms` or none. */
  #growTaps(n: number, rooms?: Float32Array): void {
    const { device } = this;
    const half = this.#grid.nx / 2 + 1;
    if (n * 32 > this.#taps.size) {
      this.#taps.destroy();
      this.#phase.destroy();
      this.#rooms.destroy();
      this.#taps = device.createBuffer({ label: "water taps", size: n * 2 * 32, usage: STORAGE });
      this.#phase = device.createBuffer({ label: "water phases", size: n * 2 * (half + this.#grid.ny) * 8, usage: STORAGE });
      this.#rooms = device.createBuffer({ label: "water rooms", size: n * 2 * 8, usage: STORAGE });
      this.#rtBinds.clear();
    }
    if (n) device.queue.writeBuffer(this.#rooms, 0, rooms ?? new Float32Array(n * 2));
  }

  /**
   * The real-time cook, nothing read back: the tiles' spectra turned on the GPU, the transforms of the pressing steps and of the
   * tiles, and the fields packed into the caller's `rgba16float` storage textures (fine: height, slopes along the grid's rows and
   * columns, ring energy; tiles: height and both slopes). The grid may move and turn (`origin`, `rotation`), each step may be
   * weighted (`weights`), and a grid made with `keep` holds only its share of the waves. Returns whether any step was pressing.
   */
  cookTextures(t: number, targets: WaterTextureTargets, options: CookTexturesOptions = {}): boolean {
    const rt = this.#ensureRealtime();
    const { device } = this;
    const water = this.water;
    const p = water.p;
    const g = this.#grid;
    const { nx, ny } = g;
    const half = nx / 2 + 1;
    const x0 = options.origin ? options.origin[0] : g.x0;
    const y0 = options.origin ? options.origin[1] : g.y0;
    const cr = Math.cos(options.rotation ?? 0);
    const sr = Math.sin(options.rotation ?? 0);
    const weights = options.weights;
    const which = options.tiles ?? true;
    const withTiles = this.#hasTiles && which !== false;

    // The pads pressing now, each weighted by its step; a weight of 0 costs nothing.
    const taps = water.taps;
    const live: number[] = [];
    for (let k = 0; k < taps.length; k++) {
      const age = t - taps[k]![0];
      if (!(age > 0 && age <= p.forget)) continue;
      const w = weights ? (weights[water.tapStep[k] ?? 0] ?? 1) : 1;
      if (w > 0) live.push(k);
    }
    this.#growTaps(live.length);
    if (live.length) {
      const data = new Float32Array(live.length * 8);
      live.forEach((k, j) => {
        const [t0_, x, y, w, l, fx, fy, gain] = taps[k]!;
        const weight = weights ? (weights[water.tapStep[k] ?? 0] ?? 1) : 1;
        const dx = x - x0;
        const dy = y - y0;
        // In the grid's own axes: where the pad is from the grid's corner, and which way it points.
        data.set([t - t0_, w, l, fx * cr + fy * sr, -fx * sr + fy * cr, f32(gain * p.strength * weight), dx * cr + dy * sr, -dx * sr + dy * cr], j * 8);
      });
      device.queue.writeBuffer(this.#taps, 0, data);
      const u = new ArrayBuffer(32);
      new Uint32Array(u).set([nx, ny, half, live.length]);
      new Float32Array(u).set([p.soft, p.damping, p.fade, 1 / (nx * ny)], 4);
      device.queue.writeBuffer(this.#specU, 0, u);
      const pu = new Uint32Array([half, ny, live.length, 0]);
      device.queue.writeBuffer(this.#phaseU!, 0, pu);
    }

    if (withTiles) {
      const ru = new ArrayBuffer(16);
      new Uint32Array(ru)[0] = this.#totalHCount;
      new Float32Array(ru)[1] = t;
      device.queue.writeBuffer(this.#rotateU!, 0, ru);
    }
    const needPackFine = targets.fine && (live.length > 0 || this.#fineWasActive);
    if (needPackFine) device.queue.writeBuffer(this.#packFineU!, 0, new Uint32Array([nx, ny, live.length > 0 ? 1 : 0, 0]));
    this.#fineWasActive = live.length > 0;

    const ownEncoder = !options.encoder;
    const encoder = options.encoder ?? device.createCommandEncoder({ label: "water rt cook" });
    const pass = encoder.beginComputePass({ label: "water rt", timestampWrites: options.timestampWrites });

    if (live.length) {
      // Each pad's phase across the grid's columns and rows, here rather than on the processor.
      this.#run(pass, rt.phases, this.#bind("phases", rt.phases, [this.#phaseU!, this.#kxy, this.#taps, this.#phase]), live.length * (half + ny));
      this.#run(pass, this.#pipelines.spectrum, this.#bind("spectrum", this.#pipelines.spectrum, [this.#specU, this.#kwb, this.#kxy, this.#tab, this.#taps, this.#phase, this.#fine, this.#rooms]), nx * ny);
      for (const [key, base] of [
        ["fine h", 0],
        ["fine y", nx * ny],
      ] as const)
        this.#transform(pass, key, this.#fine, this.#scratch, base, ny, nx);
    }
    if (needPackFine && targets.fine) {
      pass.setPipeline(rt.packFine);
      pass.setBindGroup(0, this.#bind("packFine", rt.packFine, [this.#packFineU!, this.#fine, this.#view(targets.fine)], targets.fine));
      pass.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(ny / 8));
    }

    if (withTiles) {
      this.#run(pass, rt.tileRotate, this.#bind("rotate", rt.tileRotate, [this.#rotateU!, this.#baseSpec!, this.#hup]), this.#totalHCount);
      const binds = this.#channels();
      const targetList: (GPUTexture | undefined)[] = [targets.ambient, targets.breath0, targets.breath1, targets.mask];
      this.#slots.forEach((s, k) => {
        if (typeof which === "function" && !which(k)) return;
        this.#run(pass, this.#pipelines.channels, binds[k]!, s.tile.n * s.tile.n);
        for (let c = 0; c < s.channels; c++) {
          const base = s.at + c * s.tile.n * s.tile.n;
          this.#transform(pass, `tile ${base}`, this.#tiles, this.#tilesScratch, base, s.tile.n, s.tile.n);
        }
        const tex = targetList[k];
        if (tex) {
          pass.setPipeline(rt.packTile);
          pass.setBindGroup(0, this.#bind(`packTile ${k}`, rt.packTile, [this.#packTileUs[k]!, this.#tiles, this.#view(tex)], tex));
          pass.dispatchWorkgroups(Math.ceil(s.tile.n / 8), Math.ceil(s.tile.n / 8));
        }
      });
    }

    pass.end();
    if (ownEncoder) device.queue.submit([encoder.finish()]);
    return live.length > 0;
  }

  /**
   * A grid's 2D transform for the real-time cook, in place: its rows then its columns, each line whole in a workgroup's memory (lineFft), where
   * this device gives a workgroup room for the longest; pass by pass where it doesn't.
   */
  #transform(pass: GPUComputePassEncoder, key: string, a: GPUBuffer, b: GPUBuffer, base: number, rows: number, cols: number): void {
    if (Math.max(rows, cols) * 16 > this.device.limits.maxComputeWorkgroupStorageSize) {
      for (const step of this.#fft2(key, a, b, base, rows, cols)) this.#run(pass, step.pipeline, step.bind[0], step.threads);
      return;
    }
    let made = this.#lines.get(key);
    if (!made) {
      made = [
        { n: cols, lines: rows, lineStride: cols, elemStride: 1 },
        { n: rows, lines: cols, lineStride: 1, elemStride: cols },
      ].map(({ n, lines, lineStride, elemStride }) => {
        let pipeline = this.#linePipelines.get(n);
        if (!pipeline) {
          pipeline = this.device.createComputePipeline({ label: `water lines ${n}`, layout: "auto", compute: { module: this.device.createShaderModule({ label: `water lines ${n}`, code: lineFft(n) }), entryPoint: "main" } });
          this.#linePipelines.set(n, pipeline);
        }
        const u = this.device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        this.device.queue.writeBuffer(u, 0, new Uint32Array([base, lines, lineStride, elemStride, this.#twAt.get(n)!, 0, 0, 0]));
        return { pipeline, lines, bind: this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [u, a, this.#tw].map((buffer, binding) => ({ binding, resource: { buffer } })) }) };
      });
      this.#lines.set(key, made);
    }
    for (const { pipeline, lines, bind } of made) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(lines);
    }
  }
  readonly #lines = new Map<string, { pipeline: GPUComputePipeline; lines: number; bind: GPUBindGroup }[]>();
  readonly #linePipelines = new Map<number, GPUComputePipeline>();

  /** A bind group for the real-time cook, made once for its buffers (and target texture, when it has one). */
  #bind(key: string, pipeline: GPUComputePipeline, resources: (GPUBuffer | GPUTextureView)[], texture?: GPUTexture): GPUBindGroup {
    const k = texture ? `${key} ${this.#textureId(texture)}` : key;
    let bind = this.#rtBinds.get(k);
    if (!bind) {
      bind = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: resources.map((r, binding) => ({ binding, resource: r instanceof GPUBuffer ? { buffer: r } : r })),
      });
      this.#rtBinds.set(k, bind);
    }
    return bind;
  }
  #textureIds = new WeakMap<GPUTexture, number>();
  #nextTextureId = 0;
  #textureId(t: GPUTexture): number {
    let id = this.#textureIds.get(t);
    if (id === undefined) this.#textureIds.set(t, (id = this.#nextTextureId++));
    return id;
  }
  #view(t: GPUTexture): GPUTextureView {
    let v = this.#views.get(t);
    if (!v) this.#views.set(t, (v = t.createView()));
    return v;
  }

  /** The passes of a 2D inverse transform of `rows` × `cols` complex values at `base` in a buffer and its scratch. */
  #fft2(key: string, a: GPUBuffer, b: GPUBuffer, base: number, rows: number, cols: number) {
    let passes = this.#fftPasses.get(key);
    if (passes) return passes;
    passes = [];
    const fft = this.#pipelines.fft;
    const dims = [
      { n: cols, batches: rows, batchStride: cols, elemStride: 1 },
      { n: rows, batches: cols, batchStride: 1, elemStride: cols },
    ];
    let from = a;
    let to = b;
    for (const d of dims) {
      let ns = 1;
      for (const r of radices(d.n)) {
        const u = this.device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        const data = new ArrayBuffer(48);
        const v = new Uint32Array(data);
        v.set([base, d.n, r, ns, d.batchStride, d.elemStride, d.batches, this.#twAt.get(d.n)!]);
        new Float32Array(data)[8] = 1;
        this.device.queue.writeBuffer(u, 0, data);
        const layout = fft.getBindGroupLayout(0);
        const group = (src: GPUBuffer, dst: GPUBuffer) =>
          this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: src } }, { binding: 2, resource: { buffer: dst } }, { binding: 3, resource: { buffer: this.#tw } }] });
        passes.push({ pipeline: fft, bind: [group(from, to), group(to, from)], threads: (d.n / r) * d.batches });
        [from, to] = [to, from];
        ns *= r;
      }
    }
    // An odd count of passes leaves the result in the scratch: it is copied back, so it always ends where it began.
    if (passes.length % 2) {
      this.#copy ??= this.device.createComputePipeline({ label: "water copy", layout: "auto", compute: { module: this.device.createShaderModule({ label: "water copy", code: COPY }), entryPoint: "main" } });
      const u = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(u, 0, new Uint32Array([base, rows * cols, 0, 0]));
      const layout = this.#copy.getBindGroupLayout(0);
      const group = this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: from } }, { binding: 2, resource: { buffer: to } }] });
      passes.push({ pipeline: this.#copy, bind: [group, group], threads: rows * cols });
    }
    this.#fftPasses.set(key, passes);
    return passes;
  }

  #run(pass: GPUComputePassEncoder, pipeline: GPUComputePipeline, bind: GPUBindGroup, threads: number) {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    const [x, y] = groups(threads);
    pass.dispatchWorkgroups(x, y);
  }

  /** The tiles' spectra at time t, turned in double precision and kept as single (the original's ambient and Breath.at). */
  #tileSpectra(t: number): Float32Array {
    const out = new Float32Array(this.#hup.size / 4);
    for (const s of this.#slots) {
      const o = s.hAt * 2;
      if (s.channels === 3) {
        const { re, im, w } = s.tile;
        for (let i = 0; i < re.length; i++) {
          const c = Math.cos(w[i]! * t);
          const n = -Math.sin(w[i]! * t);
          out[o + 2 * i] = re[i]! * c - im[i]! * n;
          out[o + 2 * i + 1] = re[i]! * n + im[i]! * c;
        }
      } else {
        const m = this.water.breath!.mask;
        const b = this.water.p.breath!;
        for (let i = 0; i < m.re.length; i++) {
          const ph = -(m.along[i]! * b.drift + m.drift[i]!) * t;
          const c = Math.cos(ph);
          const n = Math.sin(ph);
          out[o + 2 * i] = m.re[i]! * c - m.im[i]! * n;
          out[o + 2 * i + 1] = m.re[i]! * n + m.im[i]! * c;
        }
      }
    }
    return out;
  }

  /** The points each vertex is sampled at, for a camera: kept while the camera holds. */
  #layout(cam: Camera, coarse: number) {
    const key = JSON.stringify([cam.map((v) => Math.round(v * 1e6)), coarse]);
    if (this.points?.key === key) return this.points;
    this.points?.buffer.destroy();
    this.points?.out.destroy();
    this.points?.read.destroy();
    const lay = layoutOf(cam, this.water.p, !!this.water.breath, coarse);
    const pts = Float32Array.from(samplePoints(lay));
    const buffer = this.device.createBuffer({ label: "water points", size: pts.byteLength, usage: STORAGE });
    this.device.queue.writeBuffer(buffer, 0, pts);
    const size = Math.ceil((lay.vertices * 12) / 16) * 16;
    const out = this.device.createBuffer({ label: "water heights", size, usage: STORAGE });
    const read = this.device.createBuffer({ label: "water heights read", size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.points = { buffer, out, read, layout: lay, key };
    return this.points;
  }

  /** The steps' grid as the GPU holds it: height + i slope along its rows, then the slope along its columns (complex, real parts). */
  get fineBuffer(): GPUBuffer {
    return this.#fine;
  }
  /** The idle water's and the breath's tiles (SAMPLE_TILES reads them as `tiles`). */
  get tilesBuffer(): GPUBuffer {
    return this.#tiles;
  }
  /** The draught's pushes for the last settings written (SAMPLE_TILES's `puffs`). */
  get puffsBuffer(): GPUBuffer {
    return this.#puffs;
  }
  /** SAMPLE_TILES with this cook's tile sizes put in. */
  get tilesWgsl(): string {
    return SAMPLE_TILES.replace("BREATH_N", `${this.#bn}u`).replace("AMB_N", `${this.#ambN}u`);
  }

  /**
   * The sampling settings for time t (SAMPLE_FIELDS, 144 bytes), the draught's pushes written to `puffsBuffer` on the way: the
   * settings the original's Surface.sample reads, for `vertices` vertices of `sub` points each, with the fine grid or without.
   */
  settings(t: number, vertices: number, sub: number, fine: boolean): ArrayBuffer {
    const { device } = this;
    const water = this.water;
    const p = water.p;
    const g = this.#grid;
    const b = p.breath;
    const B = water.breath;
    const draught = b ? draughtAt(b, water.door, t) : null;
    if (draught?.puffs.length) {
      if (draught.puffs.byteLength > this.#puffs.size) {
        this.#puffs.destroy();
        this.#puffs = device.createBuffer({ label: "water draught", size: Math.ceil((draught.puffs.byteLength * 2) / 16) * 16, usage: STORAGE });
      }
      device.queue.writeBuffer(this.#puffs, 0, draught.puffs);
    }
    const u = new ArrayBuffer(144);
    const U = new Uint32Array(u);
    const F = new Float32Array(u);
    U.set([vertices, sub, fine ? 1 : 0, B ? 1 : 0, g.nx, g.ny]);
    F.set([g.x0, g.y0, g.d, p.margin, f32(p.max_slope), b ? f32(b.rings) : 1, water.ambient.L / water.ambient.n], 6);
    if (B && b) {
      const [t0_, t1] = B.tiles as [Tile & { turn: number }, Tile & { turn: number }];
      F.set([t0_.L / t0_.n, t1.L / t1.n, B.mask.L / B.mask.m, Math.cos(t0_.turn), Math.sin(t0_.turn), Math.cos(t1.turn), Math.sin(t1.turn)], 13);
      F.set([b.cover[0], b.cover[1], b.calm, f32(riseAt(b, t)), b.bend ?? 0, b.bend_radius, b.bend_centre[0], b.bend_centre[1], b.wind * (Math.PI / 180)], 20);
    }
    if (draught?.puffs.length) {
      F.set([draught.centre[0], draught.centre[1], draught.gain], 32);
      U[35] = draught.puffs.length / 3;
    }
    return u;
  }

  /**
   * The idle water's and the breath's tiles at time t into `tilesBuffer`, in a pass of the caller's. `precise`: their spectra turned
   * on the processor in double precision, as the original does (tens of milliseconds); else on the GPU in single precision, the phase
   * brought into [−π, π] first (about 1e-4 radians off at the finest breath after ten seconds).
   */
  cookTiles(pass: GPUComputePassEncoder, t: number, precise: boolean): void {
    if (!this.#hasTiles) return;
    if (precise) this.device.queue.writeBuffer(this.#hup, 0, this.#tileSpectra(t));
    else {
      const rt = this.#ensureRealtime();
      const ru = new ArrayBuffer(16);
      new Uint32Array(ru)[0] = this.#totalHCount;
      new Float32Array(ru)[1] = t;
      this.device.queue.writeBuffer(this.#rotateU!, 0, ru);
      this.#run(pass, rt.tileRotate, this.#bind("rotate", rt.tileRotate, [this.#rotateU!, this.#baseSpec!, this.#hup]), this.#totalHCount);
    }
    const binds = this.#channels();
    this.#slots.forEach((s, k) => {
      this.#run(pass, this.#pipelines.channels, binds[k]!, s.tile.n * s.tile.n);
      for (let c = 0; c < s.channels; c++) {
        const base = s.at + c * s.tile.n * s.tile.n;
        for (const step of this.#fft2(`tile ${base}`, this.#tiles, this.#tilesScratch, base, s.tile.n, s.tile.n)) this.#run(pass, step.pipeline, step.bind[0], step.threads);
      }
    });
  }

  /**
   * The steps' waves at time t into `fineBuffer`, in a pass of the caller's, for a grid lying at `frame` (its corner and turn in
   * the water's space; its slopes come back along its own rows and columns). Each pad's phase across the grid in double precision.
   * Answers whether any step was pressing: when none, the buffer holds what it held before.
   */
  cookSteps(pass: GPUComputePassEncoder, t: number, frame: StepsFrame): boolean {
    const { device } = this;
    const water = this.water;
    const p = water.p;
    const g = this.#grid;
    const { nx, ny } = g;
    const half = nx / 2 + 1;
    const cr = Math.cos(frame.rotation);
    const sr = Math.sin(frame.rotation);
    const live: number[] = [];
    for (let k = 0; k < water.taps.length; k++) {
      const age = t - water.taps[k]![0];
      if (!(age > 0 && age <= p.forget)) continue;
      if ((frame.weights?.[water.tapStep[k] ?? 0] ?? 1) > 0) live.push(k);
    }
    if (!live.length) return false;
    const rooms = frame.rooms && frame.ramp ? new Float32Array(live.length * 2) : undefined;
    if (rooms) live.forEach((k, j) => rooms.set([frame.rooms![water.tapStep[k] ?? 0] ?? 0, frame.ramp!], j * 2));
    this.#growTaps(live.length, rooms);
    const taps = new Float32Array(live.length * 8);
    const phase = new Float32Array(live.length * (half + ny) * 2);
    live.forEach((k, j) => {
      const [t0_, x, y, w, l, fx, fy, gain] = water.taps[k]!;
      const weight = frame.weights?.[water.tapStep[k] ?? 0] ?? 1;
      const dx = x - frame.origin[0];
      const dy = y - frame.origin[1];
      // In the grid's own axes: where the pad is from the grid's corner, and which way it points.
      const u = dx * cr + dy * sr;
      const v = -dx * sr + dy * cr;
      taps.set([t - t0_, w, l, fx * cr + fy * sr, -fx * sr + fy * cr, f32(gain * p.strength * weight), 0, 0], j * 8);
      const o = j * (half + ny) * 2;
      for (let c = 0; c < half; c++) {
        phase[o + 2 * c] = Math.cos(g.kx[c]! * u);
        phase[o + 2 * c + 1] = -Math.sin(g.kx[c]! * u);
      }
      for (let r = 0; r < ny; r++) {
        phase[o + 2 * (half + r)] = Math.cos(g.ky[r]! * v);
        phase[o + 2 * (half + r) + 1] = -Math.sin(g.ky[r]! * v);
      }
    });
    device.queue.writeBuffer(this.#taps, 0, taps);
    device.queue.writeBuffer(this.#phase, 0, phase);
    const su = new ArrayBuffer(32);
    new Uint32Array(su).set([nx, ny, half, live.length]);
    new Float32Array(su).set([p.soft, p.damping, p.fade, 1 / (nx * ny)], 4);
    device.queue.writeBuffer(this.#specU, 0, su);
    this.#run(pass, this.#pipelines.spectrum, this.#bind("spectrum", this.#pipelines.spectrum, [this.#specU, this.#kwb, this.#kxy, this.#tab, this.#taps, this.#phase, this.#fine, this.#rooms]), nx * ny);
    for (const [key, base] of [
      ["fine h", 0],
      ["fine y", nx * ny],
    ] as const)
      for (const step of this.#fft2(key, this.#fine, this.#scratch, base, ny, nx)) this.#run(pass, step.pipeline, step.bind[0], step.threads);
    return true;
  }

  /** Each slot's channels pass: its settings and bindings, made once. */
  #channelBinds: GPUBindGroup[] | null = null;
  #channels(): GPUBindGroup[] {
    if (this.#channelBinds) return this.#channelBinds;
    this.#channelBinds = this.#slots.map((s) => {
      const u = this.device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const data = new ArrayBuffer(32);
      new Uint32Array(data).set([s.tile.n, s.hAt, s.at, s.channels]);
      new Float32Array(data)[4] = s.tile.L;
      this.device.queue.writeBuffer(u, 0, data);
      return this.device.createBindGroup({ layout: this.#pipelines.channels.getBindGroupLayout(0), entries: [u, this.#hup, this.#tiles].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    });
    return this.#channelBinds;
  }

  /** Every point's height and slopes at frame time t (seconds), averaged `sub` to a vertex, as the GPU samples them. */
  async #cook(t: number, points: NonNullable<WaterGpu["points"]>): Promise<{ hss: Float32Array; spectra: number; gpu: number }> {
    const t0 = performance.now();
    const { device } = this;
    const water = this.water;
    const p = water.p;
    const g = this.#grid;
    const { nx, ny } = g;
    const half = nx / 2 + 1;
    // The pads pressing now, and their phases, in double precision.
    const live = water.live(t);
    // Room for every pad pressing now (a buffer grown as more press at once).
    this.#growTaps(live.length);
    if (live.length) {
      const taps = new Float32Array(live.length * 8);
      const phase = new Float32Array(live.length * (half + ny) * 2);
      live.forEach(([t0_, x, y, w, l, fx, fy, gain], k) => {
        taps.set([t - t0_, w, l, fx, fy, f32(gain * p.strength), 0, 0], k * 8);
        const o = k * (half + ny) * 2;
        for (let c = 0; c < half; c++) {
          phase[o + 2 * c] = Math.cos(g.kx[c]! * (x - g.x0));
          phase[o + 2 * c + 1] = -Math.sin(g.kx[c]! * (x - g.x0));
        }
        for (let r = 0; r < ny; r++) {
          phase[o + 2 * (half + r)] = Math.cos(g.ky[r]! * (y - g.y0));
          phase[o + 2 * (half + r) + 1] = -Math.sin(g.ky[r]! * (y - g.y0));
        }
      });
      device.queue.writeBuffer(this.#taps, 0, taps);
      device.queue.writeBuffer(this.#phase, 0, phase);
      const u = new ArrayBuffer(32);
      new Uint32Array(u).set([nx, ny, half, live.length]);
      new Float32Array(u).set([p.soft, p.damping, p.fade, 1 / (nx * ny)], 4);
      device.queue.writeBuffer(this.#specU, 0, u);
    }
    device.queue.writeBuffer(this.#hup, 0, this.#tileSpectra(t));
    const lay = points.layout;
    device.queue.writeBuffer(this.#sampleU, 0, this.settings(t, lay.vertices, lay.sub, live.length > 0));
    const t1 = performance.now();
    const encoder = device.createCommandEncoder({ label: "water cook" });
    const pass = encoder.beginComputePass({ label: "water" });
    if (live.length) {
      const bind = device.createBindGroup({
        layout: this.#pipelines.spectrum.getBindGroupLayout(0),
        entries: [this.#specU, this.#kwb, this.#kxy, this.#tab, this.#taps, this.#phase, this.#fine, this.#rooms].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
      this.#run(pass, this.#pipelines.spectrum, bind, nx * ny);
      for (const [key, base] of [
        ["fine h", 0],
        ["fine y", nx * ny],
      ] as const)
        for (const step of this.#fft2(key, this.#fine, this.#scratch, base, ny, nx)) this.#run(pass, step.pipeline, step.bind[0], step.threads);
    }
    // The tiles: their channels from their spectra, then each channel's transform.
    const binds = this.#channels();
    this.#slots.forEach((s, k) => {
      this.#run(pass, this.#pipelines.channels, binds[k]!, s.tile.n * s.tile.n);
      for (let c = 0; c < s.channels; c++) {
        const base = s.at + c * s.tile.n * s.tile.n;
        for (const step of this.#fft2(`tile ${base}`, this.#tiles, this.#tilesScratch, base, s.tile.n, s.tile.n)) this.#run(pass, step.pipeline, step.bind[0], step.threads);
      }
    });
    this.#run(
      pass,
      this.#pipelines.sample,
      device.createBindGroup({
        layout: this.#pipelines.sample.getBindGroupLayout(0),
        entries: [this.#sampleU, this.#fine, this.#tiles, points.buffer, points.out, this.#puffs].map((buffer, binding) => ({ binding, resource: { buffer } })),
      }),
      lay.vertices,
    );
    pass.end();
    encoder.copyBufferToBuffer(points.out, 0, points.read, 0, points.out.size);
    device.queue.submit([encoder.finish()]);
    await points.read.mapAsync(GPUMapMode.READ);
    const hss = new Float32Array(points.read.getMappedRange().slice(0, lay.vertices * 12));
    points.read.unmap();
    return { hss, spectra: t1 - t0, gpu: performance.now() - t1 };
  }

  /**
   * The surface at frame time t (seconds) as a mesh for the camera: positions, normals (the water's space, metres, Max's axes;
   * the centre last) and faces. `coarse` above 1 spaces the vertices wider (the views').
   */
  async mesh(t: number, cam: Camera, coarse = 1): Promise<{ positions: Float32Array; normals: Float32Array; faces: Uint32Array; times: CookTimes }> {
    const t0 = performance.now();
    const points = this.#layout(cam, coarse);
    const { hss, spectra, gpu } = await this.#cook(t, points);
    const t2 = performance.now();
    const made = finish(points.layout, this.water.p, hss);
    const t3 = performance.now();
    return { ...made, faces: points.layout.faces, times: { spectra, gpu, finish: t3 - t2, total: t3 - t0 } };
  }

  /** Height and slopes the GPU samples at given points (x, y pairs, metres), for checks. */
  async sample(t: number, xy: Float64Array): Promise<Float32Array> {
    const vertices = xy.length / 2;
    const pts = Float32Array.from(xy);
    const buffer = this.device.createBuffer({ size: pts.byteLength, usage: STORAGE });
    this.device.queue.writeBuffer(buffer, 0, pts);
    const size = Math.ceil((vertices * 12) / 16) * 16;
    const out = this.device.createBuffer({ size, usage: STORAGE });
    const read = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const layout: Layout = { cx: 0, cy: 0, blocks: [], vertices, faces: new Uint32Array(0), sub: 1 };
      return (await this.#cook(t, { buffer, out, read, layout, key: "" })).hss;
    } finally {
      buffer.destroy();
      out.destroy();
      read.destroy();
    }
  }

  destroy(): void {
    if (this.#ownScratch) this.#scratch.destroy();
    for (const b of [this.#fine, this.#tiles, this.#tilesScratch, this.#hup, this.#kwb, this.#kxy, this.#tab, this.#taps, this.#phase, this.#rooms, this.#tw, this.#specU, this.#sampleU, this.#puffs]) b.destroy();
    this.#baseSpec?.destroy();
    this.#rotateU?.destroy();
    this.#packFineU?.destroy();
    this.#phaseU?.destroy();
    for (const u of this.#packTileUs) u.destroy();
    this.points?.buffer.destroy();
    this.points?.out.destroy();
    this.points?.read.destroy();
  }
}
