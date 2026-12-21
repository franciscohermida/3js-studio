// The air on the GPU. It was a Rust program on the processor first ("the original"): the same step, kernel by kernel, computing what
// the original computes in the order it does (its lerps
// as a + (b − a) t, its sums left to right), so the two differ by single precision's rounding where the transform's order differs.
// Places are the world's (metres, Max's axes): a cell's place is the grid's corner plus its centre turned by the grid's yaw, so the
// noise, the emitters, the solids and the walker are where the scene has them. Speeds are in the grid's own frame.
//
// Every field is read and written through the cell index `o = k * pl + j * nx + i` (and `wrapz` past the floor and the lid): the
// one place a sparse domain of bricks would change.

/** The uniforms every air kernel reads (solver.ts `airUniforms` writes them). */
export const AIR_COMMON = /* wgsl */ `
struct G {
  nx: u32, ny: u32, nz: u32, pl: u32,
  dx: f32, dt: f32, t: f32, seed: i32,
  corner: vec4<f32>,   // the grid's corner in the world; w: the lid's height
  rot: vec4<f32>,      // cos and sin of the grid's yaw; z: where the stilling under the lid starts
  dampX: vec4<f32>,
  dampY: vec4<f32>,
  buoy: f32, conf: f32, drag: f32, gust: f32,
  stir: f32, ssz: f32, decay: f32, smoothing: f32,
  wind: vec4<f32>,     // the drift in the world (x, y); z, w: the steam's and the warmth's grain
  nemit: u32, nsolid: u32, heatLo: u32, heatHi: u32,
  walk: vec4<f32>,     // the walker's place in the world (x, y), how solid now, how wide
  walkv: vec4<f32>,    // the walker's speed in the grid's frame
}
@group(0) @binding(0) var<uniform> g: G;

fn sstep(a: f32, b: f32, x: f32) -> f32 { let t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
fn wrapi(a: i32, n: u32) -> u32 { let m = i32(n); return u32(((a % m) + m) % m); }
// past the floor or the lid: the cell mirrored, and the sign the upright speed takes there
fn wrapz(k: i32) -> vec2<i32> {
  let n = i32(g.nz);
  if (k < 0) { return vec2<i32>(min(-1 - k, n - 1), -1); }
  if (k >= n) { return vec2<i32>(max(2 * n - 1 - k, 0), -1); }
  return vec2<i32>(k, 1);
}
fn lerp(a: f32, b: f32, t: f32) -> f32 { return a + (b - a) * t; }
fn hash(i: i32, j: i32, k: i32, s: i32) -> f32 {
  var h = (bitcast<u32>(i) * 0x8da6b343u) ^ (bitcast<u32>(j) * 0xd8163841u) ^ (bitcast<u32>(k) * 0xcb1ab31fu) ^ (bitcast<u32>(s) * 0x9e3779b1u);
  h ^= h >> 15u; h *= 0x2c1b3c6du; h ^= h >> 12u; h *= 0x297a2d39u; h ^= h >> 15u;
  return f32(h & 0xffffffu) / 16777215.0 * 2.0 - 1.0;
}
fn fade5(x: f32) -> f32 { return x * x * x * (x * (x * 6.0 - 15.0) + 10.0); }
fn vnoise(p: vec3<f32>, s: i32) -> f32 {
  let f = floor(p);
  let i = i32(f.x); let j = i32(f.y); let k = i32(f.z);
  let x = fade5(p.x - f.x); let y = fade5(p.y - f.y); let z = fade5(p.z - f.z);
  return lerp(lerp(lerp(hash(i, j, k, s), hash(i + 1, j, k, s), x), lerp(hash(i, j + 1, k, s), hash(i + 1, j + 1, k, s), x), y),
              lerp(lerp(hash(i, j, k + 1, s), hash(i + 1, j, k + 1, s), x), lerp(hash(i, j + 1, k + 1, s), hash(i + 1, j + 1, k + 1, s), x), y), z);
}
// a cell's centre in the box's own coordinates, and in the world
fn local(i: u32, j: u32, k: u32) -> vec3<f32> { return vec3<f32>((f32(i) + 0.5) * g.dx, (f32(j) + 0.5) * g.dx, (f32(k) + 0.5) * g.dx); }
fn world(l: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(g.corner.x + (g.rot.x * l.x - g.rot.y * l.y), g.corner.y + (g.rot.y * l.x + g.rot.x * l.y), g.corner.z + l.z);
}
// a world direction in the grid's frame
fn toGrid(v: vec3<f32>) -> vec3<f32> { return vec3<f32>(g.rot.x * v.x + g.rot.y * v.y, -g.rot.y * v.x + g.rot.x * v.y, v.z); }
fn cellOf(id: vec3<u32>, n: vec3<u32>) -> u32 { return (id.y * n.x + id.x) * 64u; }
`;

const FIELD = (name: string, binding: number, access: "read" | "read_write" = "read") => `@group(0) @binding(${binding}) var<storage, ${access}> ${name}: array<f32>;`;

/** Carried along by itself: back along the speed from a midpoint, Catmull-Rom held between its nearest neighbours. */
export const CARRY = /* wgsl */ `${AIR_COMMON}
${FIELD("v0", 1)} ${FIELD("v1", 2)} ${FIELD("v2", 3)} ${FIELD("tt", 4)}
${FIELD("n0", 5, "read_write")} ${FIELD("n1", 6, "read_write")} ${FIELD("n2", 7, "read_write")} ${FIELD("nt", 8, "read_write")}

fn fieldAt(which: u32, o: u32) -> f32 {
  switch (which) { case 0u: { return v0[o]; } case 1u: { return v1[o]; } case 2u: { return v2[o]; } default: { return tt[o]; } }
}
fn tri(which: u32, c: vec3<f32>, odd: bool) -> f32 {
  let fi = floor(c.x); let fj = floor(c.y); let fk = floor(c.z);
  let x = c.x - fi; let y = c.y - fj; let z = c.z - fk;
  let i0 = wrapi(i32(fi), g.nx); let j0 = wrapi(i32(fj), g.ny);
  let i1 = (i0 + 1u) % g.nx; let j1 = (j0 + 1u) % g.ny;
  var r = array<f32, 2>();
  for (var d = 0; d < 2; d++) {
    let q = wrapz(i32(fk) + d);
    let o = u32(q.x) * g.pl;
    var v = (fieldAt(which, o + j0 * g.nx + i0) * (1.0 - x) + fieldAt(which, o + j0 * g.nx + i1) * x) * (1.0 - y) + (fieldAt(which, o + j1 * g.nx + i0) * (1.0 - x) + fieldAt(which, o + j1 * g.nx + i1) * x) * y;
    if (odd) { v = v * f32(q.y); }
    r[d] = v;
  }
  return r[0] * (1.0 - z) + r[1] * z;
}
fn wts(t: f32) -> vec4<f32> {
  return vec4<f32>(-0.5 * t + t * t - 0.5 * t * t * t, 1.0 - 2.5 * t * t + 1.5 * t * t * t, 0.5 * t + 2.0 * t * t - 1.5 * t * t * t, -0.5 * t * t + 0.5 * t * t * t);
}
fn cubic(which: u32, c: vec3<f32>, odd: bool) -> f32 {
  let fl = floor(c);
  let wx = wts(c.x - fl.x); let wy = wts(c.y - fl.y); let wz = wts(c.z - fl.z);
  var ii: array<u32, 4>; var jj: array<u32, 4>;
  for (var a = 0; a < 4; a++) { ii[a] = wrapi(i32(fl.x) + a - 1, g.nx); jj[a] = wrapi(i32(fl.y) + a - 1, g.ny); }
  var s = 0.0; var lo = 0x1.fffffep+127f; var hi = -0x1.fffffep+127f;
  for (var a = 0; a < 4; a++) {
    let q = wrapz(i32(fl.z) + a - 1);
    let gs = select(1.0, f32(q.y), odd);
    var sp = 0.0;
    for (var b = 0; b < 4; b++) {
      let o = u32(q.x) * g.pl + jj[b] * g.nx;
      let va = fieldAt(which, o + ii[0]) * gs; let vb = fieldAt(which, o + ii[1]) * gs;
      let vc = fieldAt(which, o + ii[2]) * gs; let vd = fieldAt(which, o + ii[3]) * gs;
      sp += (va * wx.x + vb * wx.y + vc * wx.z + vd * wx.w) * wy[b];
      if ((a == 1 || a == 2) && (b == 1 || b == 2)) { lo = min(min(lo, vb), vc); hi = max(max(hi, vb), vc); }
    }
    s += sp * wz[a];
  }
  return clamp(s, lo, hi);
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) n: vec3<u32>) {
  let o = cellOf(w, n) + l;
  if (o >= g.nz * g.pl) { return; }
  let k = o / g.pl; let j = (o % g.pl) / g.nx; let i = o % g.nx;
  let c = vec3<f32>(f32(i), f32(j), f32(k));
  let h = g.dt / g.dx;
  let m = c - vec3<f32>(v0[o], v1[o], v2[o]) * (0.5 * h);
  let b = c - vec3<f32>(tri(0u, m, false), tri(1u, m, false), tri(2u, m, true)) * h;
  n0[o] = cubic(0u, b, false);
  n1[o] = cubic(1u, b, false);
  n2[o] = cubic(2u, b, true);
  nt[o] = cubic(3u, b, false);
}
`;

/** The spin: the curl of the speed and its size, for the swirl. */
export const SPIN = /* wgsl */ `${AIR_COMMON}
${FIELD("v0", 1)} ${FIELD("v1", 2)} ${FIELD("v2", 3)}
@group(0) @binding(4) var<storage, read_write> cu: array<vec4<f32>>;
${FIELD("cm", 5, "read_write")}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) n: vec3<u32>) {
  let o = cellOf(w, n) + l;
  if (o >= g.nz * g.pl) { return; }
  let k = o / g.pl; let j = (o % g.pl) / g.nx; let i = o % g.nx;
  let ku = u32(wrapz(i32(k) + 1).x) * g.pl; let kd = u32(wrapz(i32(k) - 1).x) * g.pl;
  let ju = (j + 1u) % g.ny * g.nx; let jd = (j + g.ny - 1u) % g.ny * g.nx;
  let iu = (i + 1u) % g.nx; let id = (i + g.nx - 1u) % g.nx;
  let k0 = k * g.pl; let j0 = j * g.nx; let s = 0.5 / g.dx;
  let c = vec3<f32>((v2[k0 + ju + i] - v2[k0 + jd + i] - v1[ku + j0 + i] + v1[kd + j0 + i]) * s,
                    (v0[ku + j0 + i] - v0[kd + j0 + i] - v2[k0 + j0 + iu] + v2[k0 + j0 + id]) * s,
                    (v1[k0 + j0 + iu] - v1[k0 + j0 + id] - v0[k0 + ju + i] + v0[k0 + jd + i]) * s);
  cu[o] = vec4<f32>(c, 0.0);
  cm[o] = sqrt(c.x * c.x + c.y * c.y + c.z * c.z);
}
`;

/** An emitter as the GPU reads it (solver.ts `emitterData`). */
const EMIT = /* wgsl */ `
struct Emit { a: vec4<f32>, b: vec4<f32>, c: vec4<f32>, d: vec4<u32> } // a: x, y, half x, half y; b: steam, warmth, area, variation; c: z, cos, sin, level; d: its map's start, size, whether it has one
`;

/** Warmth, lift, swirl, the room's stir, the drift, the sides and the lid. */
export const FORCES = /* wgsl */ `${AIR_COMMON}${EMIT}
${FIELD("v0", 1, "read_write")} ${FIELD("v1", 2, "read_write")} ${FIELD("v2", 3, "read_write")} ${FIELD("tt", 4, "read_write")}
@group(0) @binding(5) var<storage, read> cu: array<vec4<f32>>;
${FIELD("cm", 6)}
@group(0) @binding(7) var<storage, read> emit: array<Emit>;

fn heatOf(e: Emit, p: vec3<f32>) -> f32 {
  let dx = p.x - e.a.x; let dy = p.y - e.a.y;
  let a = (dx * e.c.y + dy * e.c.z) / e.a.z;
  let b = (-dx * e.c.z + dy * e.c.y) / e.a.w;
  let r = a * a + b * b;
  if (r > 6.0) { return 0.0; }
  let ex = exp(-r * 1.4);
  let v = e.b.w;
  let pulse = max(0.75 + 0.7 * vnoise(vec3<f32>(g.t * 0.35 + 7.3 * v, 0.5, 0.5), g.seed + 11), 0.12);
  let w = g.wind.w;
  let m = sstep(0.35, 0.8, 0.5 + 0.5 * vnoise(vec3<f32>(p.x / w + 9.0, p.y / w, g.t * 0.4 + v), g.seed + 23) * 1.3);
  return ex * e.b.y * (0.08 + 1.8 * m) * pulse;
}

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let o = cellOf(wg, nw) + li;
  if (o >= g.nz * g.pl) { return; }
  let k = o / g.pl; let j = (o % g.pl) / g.nx; let i = o % g.nx;
  let lc = local(i, j, k);
  let p = world(lc);
  let x = p.x; let y = p.y; let z = p.z;
  let top = sstep(g.corner.w, g.rot.z, lc.z);
  let ey = sstep(g.dampY.x, g.dampY.y, lc.y) * sstep(g.dampY.z, g.dampY.w, lc.y);
  let edge = ey * sstep(g.dampX.x, g.dampX.y, lc.x) * sstep(g.dampX.z, g.dampX.w, lc.x);
  var th = tt[o];
  if (k >= g.heatLo && k <= g.heatHi) {
    var s1 = 0.0; var s2 = 0.0; var any1 = false; var any2 = false;
    for (var e = 0u; e < g.nemit; e++) {
      let em = emit[e];
      let lv = u32(em.c.w);
      if (k == lv) { s1 += heatOf(em, p); any1 = true; } else if (k == lv + 1u) { s2 += heatOf(em, p); any2 = true; }
    }
    if (any1) { th += g.dt * s1; }
    if (any2) { th += g.dt * s2 * 0.5; }
  }
  th *= g.decay * (0.9 + 0.1 * top);
  tt[o] = th;
  let lift = th * g.buoy;
  let ku = u32(wrapz(i32(k) + 1).x) * g.pl; let kd = u32(wrapz(i32(k) - 1).x) * g.pl;
  let k0 = k * g.pl;
  let gx = cm[k0 + j * g.nx + (i + 1u) % g.nx] - cm[k0 + j * g.nx + (i + g.nx - 1u) % g.nx];
  let gy = cm[k0 + (j + 1u) % g.ny * g.nx + i] - cm[k0 + (j + g.ny - 1u) % g.ny * g.nx + i];
  let gz = cm[ku + j * g.nx + i] - cm[kd + j * g.nx + i];
  let nn = vec3<f32>(gx, gy, gz) * (1.0 / max(sqrt(gx * gx + gy * gy + gz * gz), 1e-9));
  let wv = cu[o].xyz;
  let f = vec3<f32>(nn.y * wv.z - nn.z * wv.y, nn.z * wv.x - nn.x * wv.z, nn.x * wv.y - nn.y * wv.x);
  let low = sqrt(min(lc.z / 0.5, 1.0));
  let pp = vec3<f32>(x * 0.8, y * 0.8, g.t * 0.17);
  var st: array<f32, 3>;
  for (var c = 0; c < 3; c++) {
    let cf = f32(c);
    st[c] = g.stir * vnoise(vec3<f32>(x / g.ssz + 5.0 * cf, y / g.ssz, (z / g.ssz) - g.t * 0.25 + g.t * 1.1 * cf * 0.3), g.seed + 30 + c)
          + 0.6 * g.stir * vnoise(vec3<f32>(x / g.ssz * 2.2, y / g.ssz * 2.2 + 9.0 * cf, z / g.ssz * 2.2 + g.t * 0.9), g.seed + 34 + c);
  }
  let push = toGrid(vec3<f32>(st[0] * max(low, 0.3), st[1] * max(low, 0.3), 0.6 * st[2] * low));
  let wind = toGrid(vec3<f32>(g.wind.x + g.gust * vnoise(pp, g.seed + 1), g.wind.y + g.gust * vnoise(vec3<f32>(pp.x + 31.0, pp.y, pp.z), g.seed + 2), 0.0));
  let keep = (1.0 - (1.0 - edge) * 0.2) * (1.0 - (1.0 - top) * 0.1);
  var v = vec3<f32>(v0[o], v1[o], v2[o]);
  for (var a = 0; a < 3; a++) {
    var q = v[a];
    q += g.dt * (g.conf * g.dx * f[a] + push[a]);
    if (a < 2) { q += (wind[a] * low - q) * g.dt * 0.35; } else { q += g.dt * lift; }
    q *= keep;
    if (k == 0u) { q *= 1.0 - g.drag * g.dt; }
    v[a] = q;
  }
  v0[o] = v.x; v1[o] = v.y; v2[o] = v.z;
}
`;

/** A solid as the GPU reads it (solver.ts `solidData`). */
export const SOLID = /* wgsl */ `
// r0..r2: its own axes in the world (w: kind 0 box 1 field; moving; stops droplets); c: its centre (w: blocks birth); h: half sizes, or
// its field's corner and cell; spin, pivot and slide: how it moves (a second of air); lo, hi: its bounds in the world; fd: its field's
// start and size
struct Solid { r0: vec4<f32>, r1: vec4<f32>, r2: vec4<f32>, c: vec4<f32>, h: vec4<f32>, w: vec4<f32>, pv: vec4<f32>, u: vec4<f32>, lo: vec4<f32>, hi: vec4<f32>, fd: vec4<u32> }
fn rowDot(r: vec4<f32>, d: vec3<f32>) -> f32 { return r.x * d.x + r.y * d.y + r.z * d.z; }
fn inside(b: Solid, p: vec3<f32>) -> bool { return all(p >= b.lo.xyz) && all(p <= b.hi.xyz); }
fn solidDepth(b: Solid, p: vec3<f32>) -> f32 {
  let d = p - b.c.xyz;
  let q = vec3<f32>(rowDot(b.r0, d), rowDot(b.r1, d), rowDot(b.r2, d));
  if (b.r0.w < 0.5) { return min(min(b.h.x - abs(q.x), b.h.y - abs(q.y)), b.h.z - abs(q.z)); }
  return fieldDepth(b, q);
}
fn solidSpeed(b: Solid, p: vec3<f32>) -> vec3<f32> { return cross(b.w.xyz, p - b.pv.xyz) + b.u.xyz; }
`;

/** How deep a place is in a solid's field: its own space's place over its cells, between them linearly (FIELDS read from `fields`). */
export const FIELD_DEPTH = /* wgsl */ `
fn fieldDepth(b: Solid, q: vec3<f32>) -> f32 {
  let c = (q - b.h.xyz) / b.h.w - 0.5;
  let n = vec3<f32>(f32(b.fd.y), f32(b.fd.z), f32(b.fd.w));
  if (any(c < vec3<f32>(-0.5)) || any(c > n - 0.5)) { return -1.0; }
  let cc = clamp(c, vec3<f32>(0.0), n - 1.001);
  let i = vec3<u32>(cc);
  let t = cc - vec3<f32>(i);
  let sx = b.fd.y; let sxy = b.fd.y * b.fd.z;
  let o = b.fd.x + i.z * sxy + i.y * sx + i.x;
  let a = mix(mix(fields[o], fields[o + 1u], t.x), mix(fields[o + sx], fields[o + sx + 1u], t.x), t.y);
  let bb = mix(mix(fields[o + sxy], fields[o + sxy + 1u], t.x), mix(fields[o + sxy + sx], fields[o + sxy + sx + 1u], t.x), t.y);
  return mix(a, bb, t.z);
}
`;

/** What stands in the way, held before each pressure solve: the still solids, then each moving one, then the one who walks. */
export const HOLD = /* wgsl */ `${AIR_COMMON}${SOLID}
${FIELD("v0", 1, "read_write")} ${FIELD("v1", 2, "read_write")} ${FIELD("v2", 3, "read_write")}
@group(0) @binding(4) var<storage, read> solids: array<Solid>;
${FIELD("fields", 5)}
${FIELD_DEPTH}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let o = cellOf(wg, nw) + li;
  if (o >= g.nz * g.pl) { return; }
  let k = o / g.pl; let j = (o % g.pl) / g.nx; let i = o % g.nx;
  let p = world(local(i, j, k));
  var v = vec3<f32>(v0[o], v1[o], v2[o]);
  var s = -0x1.fffffep+127f;
  for (var b = 0u; b < g.nsolid; b++) {
    let sb = solids[b];
    if (sb.r1.w < 0.5 && inside(sb, p)) { s = max(s, solidDepth(sb, p)); }
  }
  let ms = sstep(-0.8 * g.dx, 0.4 * g.dx, s);
  if (ms > 0.0) { v = v + (vec3<f32>(0.0) - v) * ms; }
  for (var b = 0u; b < g.nsolid; b++) {
    let sb = solids[b];
    if (sb.r1.w > 0.5 && inside(sb, p)) {
      let m = sstep(-0.9 * g.dx, 0.3 * g.dx, solidDepth(sb, p));
      if (m > 0.0) { let sv = toGrid(solidSpeed(sb, p)); v = v + (sv - v) * m; }
    }
  }
  if (g.walk.z > 0.0) {
    let r = sqrt((p.x - g.walk.x) * (p.x - g.walk.x) + (p.y - g.walk.y) * (p.y - g.walk.y));
    let m = g.walk.z * sstep(g.walk.w * 1.25, g.walk.w * 0.75, r);
    if (m > 0.0) { v = v + (g.walkv.xyz - v) * m; }
  }
  v0[o] = v.x; v1[o] = v.y; v2[o] = v.z;
}
`;

/** The pressure's first step: the sideways speeds as one complex field, the upright one as another, each with its mirror past the lid. */
export const PACK = /* wgsl */ `${AIR_COMMON}
${FIELD("v0", 1)} ${FIELD("v1", 2)} ${FIELD("v2", 3)}
@group(0) @binding(4) var<storage, read_write> fa: array<vec2<f32>>;
@group(0) @binding(5) var<storage, read_write> fb: array<vec2<f32>>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let o = cellOf(wg, nw) + li;
  let nm = 2u * g.nz;
  if (o >= nm * g.pl) { return; }
  let k = o / g.pl; let r = o % g.pl;
  var q = k; var s = 1.0;
  if (k >= g.nz) { q = nm - 1u - k; s = -1.0; }
  fa[o] = vec2<f32>(v0[q * g.pl + r], v1[q * g.pl + r]);
  fb[o] = vec2<f32>(v2[q * g.pl + r] * s, 0.0);
}
`;

/** The pressure: what piles air up or thins it taken out exactly, in Fourier space, and the finest smoothed away. */
export const PROJECT = /* wgsl */ `${AIR_COMMON}
@group(0) @binding(1) var<storage, read> fa: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> fb: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read_write> oa: array<vec2<f32>>;
@group(0) @binding(4) var<storage, read_write> ob: array<vec2<f32>>;
fn kn(i: u32, n: u32) -> f32 {
  if (i == n / 2u) { return 0.0; }
  if (i < n / 2u) { return f32(i) / f32(n); }
  return f32(i) / f32(n) - 1.0;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let o = cellOf(wg, nw) + li;
  let nm = 2u * g.nz;
  if (o >= nm * g.pl) { return; }
  let k = o / g.pl; let j = (o % g.pl) / g.nx; let i = o % g.nx;
  let kz = kn(k, nm); let mk = (nm - k) % nm;
  let ky = kn(j, g.ny); let mj = (g.ny - j) % g.ny;
  let kx = kn(i, g.nx); let mi = (g.nx - i) % g.nx;
  let p = fa[o]; let q = fa[mk * g.pl + mj * g.nx + mi];
  var u = vec2<f32>((p.x + q.x) * 0.5, (p.y - q.y) * 0.5);
  var v = vec2<f32>((p.y + q.y) * 0.5, (q.x - p.x) * 0.5);
  var w = fb[o];
  let k2 = kx * kx + ky * ky + kz * kz;
  if (k2 > 0.0) {
    for (var c = 0; c < 2; c++) {
      let d = (kx * u[c] + ky * v[c] + kz * w[c]) / k2;
      u[c] -= kx * d; v[c] -= ky * d; w[c] -= kz * d;
    }
  }
  let s = 1.0 / f32(nm * g.pl);
  let gg = s * exp(-g.smoothing * k2 * k2 * 16.0);
  oa[o] = vec2<f32>((u.x - v.y) * gg, (u.y + v.x) * gg);
  ob[o] = vec2<f32>(w.x * gg, w.y * gg);
}
`;

/** The speeds back from the transforms: the field's own half, under the lid. */
export const UNPACK = /* wgsl */ `${AIR_COMMON}
${FIELD("v0", 1, "read_write")} ${FIELD("v1", 2, "read_write")} ${FIELD("v2", 3, "read_write")}
@group(0) @binding(4) var<storage, read> oa: array<vec2<f32>>;
@group(0) @binding(5) var<storage, read> ob: array<vec2<f32>>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let o = cellOf(wg, nw) + li;
  if (o >= g.nz * g.pl) { return; }
  v0[o] = oa[o].x; v1[o] = oa[o].y; v2[o] = ob[o].x;
}
`;

/** The air kept for the droplets at a frame: speed and warmth together, a cell a vec4. */
export const SNAPSHOT = /* wgsl */ `${AIR_COMMON}
${FIELD("v0", 1)} ${FIELD("v1", 2)} ${FIELD("v2", 3)} ${FIELD("tt", 4)}
@group(0) @binding(5) var<storage, read_write> snap: array<vec4<f32>>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let o = cellOf(wg, nw) + li;
  if (o >= g.nz * g.pl) { return; }
  snap[o] = vec4<f32>(v0[o], v1[o], v2[o], tt[o]);
}
`;

/**
 * A batch of lines transformed in the workgroup's memory, Stockham's form in radix 4, 2, 3 and 5 (lines up to 1024). The twiddles
 * are computed in double precision and rounded; unscaled either way.
 */
export const FFT = /* wgsl */ `
struct F { n: u32, stride: u32, c1: u32, s1: u32, s2: u32, lines: u32, nst: u32, tw: u32, sign: f32, _a: u32, _b: u32, _c: u32, rad: array<vec4<u32>, 3> }
@group(0) @binding(0) var<uniform> u: F;
@group(0) @binding(1) var<storage, read_write> data: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> tw: array<vec2<f32>>;
var<workgroup> s0: array<vec2<f32>, 1024>;
var<workgroup> s1: array<vec2<f32>, 1024>;
const WG = 128u;
fn cm(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> { return vec2<f32>(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
// i times a, or minus i times a: the turn by a quarter in the transform's direction
fn quarter(a: vec2<f32>) -> vec2<f32> { return select(vec2<f32>(-a.y, a.x), vec2<f32>(a.y, -a.x), u.sign < 0.0); }
fn twiddle(q: u32) -> vec2<f32> { let w = tw[u.tw + q % u.n]; return vec2<f32>(w.x, w.y * select(1.0, -1.0, u.sign > 0.0)); }
// a stage from one workgroup buffer into the other, written out for each way (pointers to workgroup memory as arguments are an
// extension Firefox's WebGPU lacks)
fn stage01(r: u32, ns: u32, lid: u32) {
  let m = u.n / r;
  let step = u.n / (ns * r);
  for (var j = lid; j < m; j += WG) {
    let k = j % ns;
    var x: array<vec2<f32>, 5>;
    for (var q = 0u; q < r; q++) { x[q] = s0[j + q * m]; if (q > 0u && k > 0u) { x[q] = cm(x[q], twiddle(q * k * step)); } }
    var y: array<vec2<f32>, 5>;
    if (r == 2u) {
      y[0] = x[0] + x[1]; y[1] = x[0] - x[1];
    } else if (r == 4u) {
      let t0 = x[0] + x[2]; let t1 = x[0] - x[2]; let t2 = x[1] + x[3]; let t3 = quarter(x[1] - x[3]);
      y[0] = t0 + t2; y[1] = t1 + t3; y[2] = t0 - t2; y[3] = t1 - t3;
    } else if (r == 3u) {
      let t = x[0] - 0.5 * (x[1] + x[2]);
      let d = quarter(x[1] - x[2]) * 0.8660254037844386;
      y[0] = x[0] + x[1] + x[2]; y[1] = t + d; y[2] = t - d;
    } else {
      for (var a = 0u; a < 5u; a++) {
        var acc = x[0];
        for (var b = 1u; b < 5u; b++) { acc += cm(x[b], twiddle(((a * b) % 5u) * (u.n / 5u))); }
        y[a] = acc;
      }
    }
    let base = (j / ns) * ns * r + k;
    for (var q = 0u; q < r; q++) { s1[base + q * ns] = y[q]; }
  }
}
fn stage10(r: u32, ns: u32, lid: u32) {
  let m = u.n / r;
  let step = u.n / (ns * r);
  for (var j = lid; j < m; j += WG) {
    let k = j % ns;
    var x: array<vec2<f32>, 5>;
    for (var q = 0u; q < r; q++) { x[q] = s1[j + q * m]; if (q > 0u && k > 0u) { x[q] = cm(x[q], twiddle(q * k * step)); } }
    var y: array<vec2<f32>, 5>;
    if (r == 2u) {
      y[0] = x[0] + x[1]; y[1] = x[0] - x[1];
    } else if (r == 4u) {
      let t0 = x[0] + x[2]; let t1 = x[0] - x[2]; let t2 = x[1] + x[3]; let t3 = quarter(x[1] - x[3]);
      y[0] = t0 + t2; y[1] = t1 + t3; y[2] = t0 - t2; y[3] = t1 - t3;
    } else if (r == 3u) {
      let t = x[0] - 0.5 * (x[1] + x[2]);
      let d = quarter(x[1] - x[2]) * 0.8660254037844386;
      y[0] = x[0] + x[1] + x[2]; y[1] = t + d; y[2] = t - d;
    } else {
      for (var a = 0u; a < 5u; a++) {
        var acc = x[0];
        for (var b = 1u; b < 5u; b++) { acc += cm(x[b], twiddle(((a * b) % 5u) * (u.n / 5u))); }
        y[a] = acc;
      }
    }
    let base = (j / ns) * ns * r + k;
    for (var q = 0u; q < r; q++) { s0[base + q * ns] = y[q]; }
  }
}
@compute @workgroup_size(128)
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) lid: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let line = wg.y * nw.x + wg.x;
  if (line >= u.lines) { return; }
  let base = (line % u.c1) * u.s1 + (line / u.c1) * u.s2;
  for (var e = lid; e < u.n; e += WG) { s0[e] = data[base + e * u.stride]; }
  workgroupBarrier();
  var ns = 1u;
  for (var st = 0u; st < u.nst; st++) {
    let r = u.rad[st / 4u][st % 4u];
    if (st % 2u == 0u) { stage01(r, ns, lid); } else { stage10(r, ns, lid); }
    ns *= r;
    workgroupBarrier();
  }
  for (var e = lid; e < u.n; e += WG) { data[base + e * u.stride] = select(s0[e], s1[e], u.nst % 2u == 1u); }
}
`;
