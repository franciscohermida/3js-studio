// The steam's droplets on the GPU: the original's step (air.wgsl.ts says which), with its fixed
// pieces made general: the air read from two frames of it the solver keeps on the GPU (not from 16-bit files on disk), the patches
// any emitters, the door's slab and frame any solids, the edges and the ceiling the setup's. Then the splat: each frame's droplets
// spread over their eight nearest voxels, into the leaves a frame holds.
import { SOLID } from "./air.wgsl.ts";

/** The uniforms of the droplets' kernels (solver.ts `dropletUniforms`). */
export const DROP_COMMON = /* wgsl */ `
struct D {
  n: u32, fi: i32, seed: i32, nemit: u32,
  dt: f32, t: f32, mixAir: f32, fine: f32,
  fsz: f32, life: f32, dry: f32, warm: f32,
  spreadSharp: f32, spreadSoft: f32, softShare: f32, leave: f32,
  low: f32, vmax: f32, spotSum: f32, nsolid: u32,
  grain: f32, wgrain: f32, batchSeed: u32, ceiling: f32,
  fade: f32, dx: f32, nx: u32, ny: u32,
  nz: u32, pl: u32, curl: u32, solidAt: u32,
  corner: vec4<f32>,  // the grid's corner in the world
  rot: vec4<f32>,     // cos and sin of its yaw
  kill: vec4<f32>,    // where droplets go past, in the box's own coordinates: low x, high x, low y, high y
  fadeX: vec4<f32>,
  fadeY: vec4<f32>,
  vox: vec4<f32>,     // the voxels' corner in the box's own coordinates, their size
  voxN: vec4<u32>,    // leaves along x, y and z
  unit: vec4<f32>,    // x: what a droplet's whole weight puts into a voxel (per m³)
}
@group(0) @binding(0) var<uniform> P: D;

fn sstep(a: f32, b: f32, x: f32) -> f32 { let t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
// a place in the world in the box's own coordinates
fn boxLocal(p: vec3<f32>) -> vec3<f32> {
  let d = p - P.corner.xyz;
  return vec3<f32>(P.rot.x * d.x + P.rot.y * d.y, -P.rot.y * d.x + P.rot.x * d.y, d.z);
}
fn edgeFactor(p: vec3<f32>) -> f32 {
  let l = boxLocal(p);
  return (P.low + (1.0 - P.low) * sstep(0.0, 0.12, l.z))
    * (sstep(P.fadeX.x, P.fadeX.y, l.x) * sstep(P.fadeX.z, P.fadeX.w, l.x))
    * sstep(P.ceiling, P.fade, l.z)
    * sstep(P.fadeY.x, P.fadeY.y, l.y)
    * sstep(P.fadeY.z, P.fadeY.w, l.y);
}
// how much of a droplet a frame keeps: none just born, fading as it goes
fn keepOf(u: f32) -> f32 { return min(u / 0.06, 1.0) * (1.0 - u) * (1.0 - u * u); }
`;

/** One step of a batch of droplets. */
export const STEP = /* wgsl */ `${DROP_COMMON}${SOLID}
struct Emit { a: vec4<f32>, b: vec4<f32>, c: vec4<f32>, d: vec4<u32> }
@group(0) @binding(1) var<storage, read_write> drops_pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> drops_meta: array<vec2<u32>>; // x: f32 bits of rate, y: rng state
@group(0) @binding(3) var<storage, read> airA: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> airB: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> emit: array<Emit>;
@group(0) @binding(6) var<storage, read> aux: array<vec4<f32>>;   // the curl tile (64³) from 0, then the solids
@group(0) @binding(7) var<storage, read> fields: array<f32>;      // the solids' fields, then the emitters' maps
const TN: u32 = 64u;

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
fn solidAt(b: u32) -> Solid {
  let o = P.solidAt + b * 11u;
  let fd = bitcast<vec4<u32>>(aux[o + 10u]);
  return Solid(aux[o], aux[o + 1u], aux[o + 2u], aux[o + 3u], aux[o + 4u], aux[o + 5u], aux[o + 6u], aux[o + 7u], aux[o + 8u], aux[o + 9u], fd);
}

// PCG32 per-droplet RNG
fn rng_next(state: ptr<function, u32>) -> u32 {
  let old = *state;
  *state = old * 747796405u + 2891336453u;
  let word = ((old >> ((old >> 28u) + 4u)) ^ old) * 277803737u;
  return (word >> 22u) ^ word;
}
fn rng_f(state: ptr<function, u32>) -> f32 { return f32(rng_next(state) >> 8u) * (1.0 / 16777216.0); }
fn rng_g(state: ptr<function, u32>) -> f32 { return (rng_f(state) + rng_f(state) + rng_f(state) + rng_f(state) - 2.0) * 1.732; }

fn vhash(i: i32, j: i32, k: i32, s: i32) -> f32 {
  var h = (bitcast<u32>(i) * 0x8da6b343u) ^ (bitcast<u32>(j) * 0xd8163841u) ^ (bitcast<u32>(k) * 0xcb1ab31fu) ^ (bitcast<u32>(s) * 0x9e3779b1u);
  h ^= h >> 15u; h *= 0x2c1b3c6du; h ^= h >> 12u; h *= 0x297a2d39u; h ^= h >> 15u;
  return f32(h & 0x00ffffffu) / 16777215.0 * 2.0 - 1.0;
}
fn vnoise(p: vec3<f32>, s: i32) -> f32 {
  let f = floor(p);
  let i = i32(f.x); let j = i32(f.y); let k = i32(f.z);
  let d = p - f;
  let q = d * d * d * (d * (d * 6.0 - 15.0) + 10.0);
  let a = mix(mix(vhash(i, j, k, s), vhash(i + 1, j, k, s), q.x), mix(vhash(i, j + 1, k, s), vhash(i + 1, j + 1, k, s), q.x), q.y);
  let b = mix(mix(vhash(i, j, k + 1, s), vhash(i + 1, j, k + 1, s), q.x), mix(vhash(i, j + 1, k + 1, s), vhash(i + 1, j + 1, k + 1, s), q.x), q.y);
  return mix(a, b, q.z);
}

// an emitter's map over its patch, from −√6 to √6 half sizes along its own axes, between values linearly
fn mapOf(e: Emit, a: f32, b: f32) -> f32 {
  if (e.d.z == 0u) { return 1.0; }
  let n = f32(e.d.y);
  let x = clamp((a / 2.449489743 * 0.5 + 0.5) * (n - 1.0), 0.0, n - 1.001);
  let y = clamp((b / 2.449489743 * 0.5 + 0.5) * (n - 1.0), 0.0, n - 1.001);
  let i = u32(x); let j = u32(y);
  let o = e.d.x + j * e.d.y + i;
  return mix(mix(fields[o], fields[o + 1u], x - f32(i)), mix(fields[o + e.d.y], fields[o + e.d.y + 1u], x - f32(i)), y - f32(j));
}
fn source_steam(x: f32, y: f32, t: f32) -> f32 {
  var steam = 0.0;
  let g = P.grain;
  let w = P.wgrain;
  for (var i = 0u; i < P.nemit; i++) {
    let e = emit[i];
    let dx = x - e.a.x; let dy = y - e.a.y;
    let a = (dx * e.c.y + dy * e.c.z) / e.a.z;
    let b = (-dx * e.c.z + dy * e.c.y) / e.a.w;
    let r = a * a + b * b;
    if (r > 6.0) { continue; }
    let v = e.b.w;
    let ex = exp(-r * 1.4);
    let pulse = max(0.75 + 0.7 * vnoise(vec3<f32>(t * 0.35 + 7.3 * v, 0.5, 0.5), P.seed + 11), 0.12);
    let n0 = 0.5 + 0.5 * (0.65 * vnoise(vec3<f32>(x / g, y / g, t * 0.5 + v), P.seed + 21)
        + 0.5 * vnoise(vec3<f32>(x / g * 2.7, y / g * 2.7, t * 1.1), P.seed + 22));
    let n = sstep(0.42, 0.85, n0);
    let m = sstep(0.35, 0.8, 0.5 + 0.5 * vnoise(vec3<f32>(x / w + 9.0, y / w, t * 0.4 + v), P.seed + 23) * 1.3);
    steam += ex * (e.b.x * mapOf(e, a, b)) * (0.12 + 1.6 * n) * (0.12 + m) * pulse;
  }
  return steam;
}

// the air at a place, between the two frames kept: the grid's own frame turned to the world's
fn flow(p: vec3<f32>) -> vec4<f32> {
  let l = boxLocal(p);
  let x = clamp(l.x / P.dx - 0.5, 0.0, f32(P.nx) - 1.001);
  let y = clamp(l.y / P.dx - 0.5, 0.0, f32(P.ny) - 1.001);
  let zc = l.z / P.dx - 0.5;
  let z = clamp(zc, 0.0, f32(P.nz) - 1.001);
  let i = u32(x); let j = u32(y); let k = u32(z);
  let fx = x - f32(i); let fy = y - f32(j); let fz = z - f32(k);
  let o = k * P.pl + j * P.nx + i;
  let nyx = P.pl;
  let nx = P.nx;
  let m = P.mixAir;
  let a000 = mix(airA[o], airB[o], m);
  let a100 = mix(airA[o + 1u], airB[o + 1u], m);
  let a010 = mix(airA[o + nx], airB[o + nx], m);
  let a110 = mix(airA[o + nx + 1u], airB[o + nx + 1u], m);
  let a001 = mix(airA[o + nyx], airB[o + nyx], m);
  let a101 = mix(airA[o + nyx + 1u], airB[o + nyx + 1u], m);
  let a011 = mix(airA[o + nyx + nx], airB[o + nyx + nx], m);
  let a111 = mix(airA[o + nyx + nx + 1u], airB[o + nyx + nx + 1u], m);
  let c00 = mix(a000, a100, fx);
  let c10 = mix(a010, a110, fx);
  let c01 = mix(a001, a101, fx);
  let c11 = mix(a011, a111, fx);
  var r = mix(mix(c00, c10, fy), mix(c01, c11, fy), fz);
  if (zc < 0.0) { r.z *= max(l.z / (0.5 * P.dx), 0.0); }
  return vec4<f32>(P.rot.x * r.x - P.rot.y * r.y, P.rot.y * r.x + P.rot.x * r.y, r.z, r.w);
}

fn curl_sample(q: vec3<f32>) -> vec3<f32> {
  let f = floor(q);
  let d = q - f;
  let i0 = u32(i32(f.x)) & 63u; let i1 = (i0 + 1u) & 63u;
  let j0 = u32(i32(f.y)) & 63u; let j1 = (j0 + 1u) & 63u;
  let k0 = u32(i32(f.z)) & 63u; let k1 = (k0 + 1u) & 63u;
  let base = P.curl;
  let v000 = aux[base + (k0 * TN + j0) * TN + i0].xyz;
  let v100 = aux[base + (k0 * TN + j0) * TN + i1].xyz;
  let v010 = aux[base + (k0 * TN + j1) * TN + i0].xyz;
  let v110 = aux[base + (k0 * TN + j1) * TN + i1].xyz;
  let v001 = aux[base + (k1 * TN + j0) * TN + i0].xyz;
  let v101 = aux[base + (k1 * TN + j0) * TN + i1].xyz;
  let v011 = aux[base + (k1 * TN + j1) * TN + i0].xyz;
  let v111 = aux[base + (k1 * TN + j1) * TN + i1].xyz;
  let c00 = mix(v000, v100, d.x);
  let c10 = mix(v010, v110, d.x);
  let c01 = mix(v001, v101, d.x);
  let c11 = mix(v011, v111, d.x);
  return mix(mix(c00, c10, d.y), mix(c01, c11, d.y), d.z);
}
fn go_vel(p: vec3<f32>, v: vec4<f32>) -> vec3<f32> {
  let k = P.fine * min(boxLocal(p).z / 0.05, 1.0) * min(0.2 + length(v.xyz) / 0.15, 1.8);
  let g = f32(TN) / 8.0;
  let a = g / P.fsz;
  let b = g / (P.fsz * 2.3);
  let c1 = curl_sample(vec3<f32>(p.x * a, p.y * a, p.z * a - P.t * 14.0));
  let c2 = curl_sample(vec3<f32>(p.y * b + 17.0, p.x * b - P.t * 5.0, p.z * b - P.t * 6.0));
  return vec3<f32>(v.x + k * (c1.x + 1.5 * c2.y), v.y + k * (c1.y + 1.5 * c2.x), v.z + k * (c1.z - 1.5 * c2.z));
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x + gid.y * 65536u;
  if (idx >= P.n) { return; }
  var pu = drops_pos[idx];
  let dmeta = drops_meta[idx];
  var rate = bitcast<f32>(dmeta.x);
  var rng = dmeta.y;
  let is_soft = f32((idx * 7u) % 100u) / 100.0 < P.softShare;

  if (pu.w >= 1.0) {
    // born again from an emitter, picked by its size and steam
    var pick = rng_f(&rng) * P.spotSum;
    var k = 0u;
    while (k + 1u < P.nemit && pick > emit[k].b.z) {
      pick -= emit[k].b.z;
      k += 1u;
    }
    let e = emit[k];
    let la = e.a.z * rng_g(&rng) * 0.75;
    let lb = e.a.w * rng_g(&rng) * 0.75;
    let x = e.a.x + (e.c.y * la - e.c.z * lb);
    let y = e.a.y + (e.c.z * la + e.c.y * lb);
    if (rng_f(&rng) * P.vmax <= source_steam(x, y, P.t)) {
      let z = rng_f(&rng);
      let p = vec3<f32>(x, y, e.c.x + (0.001 + P.leave * z * z * (0.35 + 1.3 * min(e.b.y, 1.0))));
      var blocked = false;
      for (var s = 0u; s < P.nsolid; s++) {
        let b = solidAt(s);
        if (b.c.w > 0.5 && inside(b, p) && solidDepth(b, p) > 0.0) { blocked = true; break; }
      }
      if (!blocked) {
        let l = rng_f(&rng);
        pu = vec4<f32>(p, rng_f(&rng) * 0.02);
        rate = 1.0 / (P.life * (0.3 + 1.5 * l * l + 0.3 * rng_f(&rng)));
      }
    }
  } else {
    let p0 = pu.xyz;
    let v0 = flow(p0);
    let m = p0 + go_vel(p0, v0) * (0.5 * P.dt);
    let v1 = flow(m);
    let g = go_vel(m, v1);
    let j = select(P.spreadSharp, P.spreadSoft, is_soft);
    var p = p0 + g * P.dt + vec3<f32>(j * rng_g(&rng), j * rng_g(&rng), j * rng_g(&rng));
    p.z = P.corner.z + abs(p.z - P.corner.z);
    var u = pu.w + P.dt * rate * (1.0 + P.dry * clamp(1.0 - v1.w / P.warm, 0.0, 1.0) * min(boxLocal(p).z / 0.12, 1.0));
    let l = boxLocal(p);
    var gone = l.z > P.ceiling || l.x < P.kill.x || l.x > P.kill.y || l.y < P.kill.z || l.y > P.kill.w;
    for (var s = 0u; s < P.nsolid && !gone; s++) {
      let b = solidAt(s);
      if (b.r2.w > 0.5 && inside(b, p) && solidDepth(b, p) > 0.006) { gone = true; }
    }
    if (gone) { u = 2.0; }
    pu = vec4<f32>(p, u);
  }
  drops_pos[idx] = pu;
  drops_meta[idx] = vec2<u32>(bitcast<u32>(rate), rng);
}
`;

/** Where a droplet's share goes: the voxel below its place on each axis (a voxel's centre at the corner + (i + ½) of its size). */
const VOXEL = /* wgsl */ `
fn voxelOf(p: vec3<f32>) -> vec3<f32> { return (boxLocal(p) - P.vox.xyz) / P.vox.w - 0.5; }
fn leafOf(x: i32, y: i32, z: i32) -> i32 {
  let n = vec3<i32>(P.voxN.xyz) * 8;
  if (x < 0 || y < 0 || x >= n.x || y >= n.y || z >= n.z) { return -1; }
  return ((z / 8) * i32(P.voxN.y) + y / 8) * i32(P.voxN.x) + x / 8;
}
`;

/** The leaves a frame's droplets reach: a flag each. */
export const MARK = /* wgsl */ `${DROP_COMMON}${VOXEL}
@group(0) @binding(1) var<storage, read> drops_pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> flags: array<atomic<u32>>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x + gid.y * 65536u;
  if (idx >= P.n) { return; }
  let pu = drops_pos[idx];
  if (pu.w >= 1.0) { return; }
  let wd = keepOf(pu.w) * edgeFactor(pu.xyz);
  if (wd <= 0.0) { return; }
  let g = voxelOf(pu.xyz);
  let b = vec3<i32>(floor(g));
  for (var dz = 0; dz < 2; dz++) { for (var dy = 0; dy < 2; dy++) { for (var dx = 0; dx < 2; dx++) {
    let leaf = leafOf(b.x + dx, b.y + dy, max(b.z + dz, 0));
    if (leaf >= 0) { atomicStore(&flags[leaf], 1u); }
  } } }
}
`;

/** A frame's droplets spread over their eight nearest voxels, into the leaves' values (a float added by compare and swap). */
export const SPLAT = /* wgsl */ `${DROP_COMMON}${VOXEL}
@group(0) @binding(1) var<storage, read> drops_pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> slots: array<i32>;
@group(0) @binding(3) var<storage, read_write> values: array<atomic<u32>>;
fn addTo(i: u32, v: f32) {
  var old = atomicLoad(&values[i]);
  loop {
    let r = atomicCompareExchangeWeak(&values[i], old, bitcast<u32>(bitcast<f32>(old) + v));
    if (r.exchanged) { break; }
    old = r.old_value;
  }
}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x + gid.y * 65536u;
  if (idx >= P.n) { return; }
  let pu = drops_pos[idx];
  if (pu.w >= 1.0) { return; }
  let wd = keepOf(pu.w) * edgeFactor(pu.xyz);
  if (wd <= 0.0) { return; }
  let g = voxelOf(pu.xyz);
  let b = floor(g);
  let f = g - b;
  let bi = vec3<i32>(b);
  let m = wd * P.unit.x;
  for (var dz = 0; dz < 2; dz++) { for (var dy = 0; dy < 2; dy++) { for (var dx = 0; dx < 2; dx++) {
    let x = bi.x + dx; let y = bi.y + dy; let z = max(bi.z + dz, 0);
    let leaf = leafOf(x, y, z);
    if (leaf < 0) { continue; }
    let slot = slots[leaf];
    if (slot < i32(P.unit.y) || slot >= i32(P.unit.z)) { continue; }
    let w = m * select(1.0 - f.x, f.x, dx == 1) * select(1.0 - f.y, f.y, dy == 1) * select(1.0 - f.z, f.z, dz == 1);
    if (w == 0.0) { continue; }
    let v = u32(((x % 8) << 6u) | ((y % 8) << 3u) | (z % 8));
    addTo(u32(slot - i32(P.unit.y)) * 512u + v, w);
  } } }
}
`;
