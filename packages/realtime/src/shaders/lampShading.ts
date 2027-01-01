// The lamps of lamps.ts in a shader: their direct light on a surface and what a mirror ray sees of them, both shadowed by the
// table's occluders. WGSL through TSL's wgslFn, a loop over the rows of the lamp table (lamps.ts packLamps).
//
// A lamp sends L·((1 − s) + s(n + 1)cosⁿθ) about its facing (boa-ray's directional spread). Its light at a point:
// - the plain share, (1 − s)·L, exactly: the rectangle's irradiance by Lambert's polygon formula, E = L/2 Σ θᵢ (N·γᵢ);
// - the lobe, s·L: light leaves each point of the lamp within about 1/√n of its facing, so a point P at distance d along the
//   facing is lit by the lamp's points round P's foot on the lamp's plane, a Gaussian of width d/√n there; the share of that
//   Gaussian lying on the rectangle is Φ (a product of erfs), and E = 2π s L Φ (N·−facing), since ∫(n + 1)cosⁿθ dω = 2π;
// A Spot and a Direct light (LAMP_KIND) send theirs from a point or as parallel rays, inside their cone (fl_beam).
// - shadowed by rays from P to points of the lamp (round P's foot for the lobe, across the rectangle for the plain share).
// A mirror ray sees a lamp where it meets its rectangle, softened over the pixel's footprint (the spread of the ray across the
// pixel), at the radiance the lamp sends back along it, unless something visible to reflections stands between.
import { wgslFn } from "three/tsl";

/** The helpers' WGSL, by name: the same source for the material's functions (wgslFn) and a compute pass (planeLight.ts). */
export const FL_SOURCE = {
  fl_row: /* wgsl */ `
fn fl_row(tab: texture_2d<f32>, r: i32, c: i32) -> vec4<f32> { return textureLoad(tab, vec2<i32>(c, r), 0); }
`,
  fl_erf: /* wgsl */ `
fn fl_erf(x: f32) -> f32 {
  let a = 0.147;
  let x2 = x * x;
  return sign(x) * sqrt(max(0.0, 1.0 - exp(-x2 * (1.2732395 + a * x2) / (1.0 + a * x2))));
}
`,
  fl_sbox: /* wgsl */ `
// The share of a footprint w wide, centred at x, that falls on [−h, h]: the lamp's image averaged over the pixel, its energy kept.
fn fl_sbox(x: f32, h: f32, w: f32) -> f32 { let ww = max(w, 1e-5); return max(0.0, min(x + 0.5 * ww, h) - max(x - 0.5 * ww, -h)) / ww; }
`,
  fl_blocked: /* wgsl */ `
// Whether a point of an outline's plane (in shares of its half-axes) lies in it, by the even-odd rule over its edges.
fn fl_inside(tab: texture_2d<f32>, r: i32, q: vec2<f32>) -> bool {
  if (max(abs(q.x), abs(q.y)) > 1.0) { return false; }
  let at = fl_row(tab, r, 4);
  let first = i32(at.x);
  var odd = false;
  for (var k = 0; k < i32(at.y); k++) {
    let s = fl_row(tab, first + k / 8, k % 8);
    if ((s.y > q.y) != (s.w > q.y) && q.x < s.x + (q.y - s.y) / (s.w - s.y) * (s.z - s.x)) { odd = !odd; }
  }
  return odd;
}
// Where along the segment o to o + d (0 to 1) occluder row r first stops it, or 2 for nowhere: a box (centre and three half-axes), a
// flat quad (four corners) or an outline (centre, two half-axes, its normal, its edges).
fn fl_hit(tab: texture_2d<f32>, r: i32, o: vec3<f32>, d: vec3<f32>) -> f32 {
  let a = fl_row(tab, r, 0);
  let b = fl_row(tab, r, 1);
  let c = fl_row(tab, r, 2);
  let e = fl_row(tab, r, 3);
  if (a.w < 1.5) {
    var t0 = 0.0005;
    var t1 = 0.9995;
    let rel = o - a.xyz;
    for (var i = 0; i < 3; i++) {
      var ax = b.xyz;
      if (i == 1) { ax = c.xyz; }
      if (i == 2) { ax = e.xyz; }
      let l2 = max(dot(ax, ax), 1e-12);
      let p = dot(rel, ax) / l2;
      let q = dot(d, ax) / l2;
      if (abs(q) < 1e-9) {
        if (abs(p) > 1.0) { t1 = -1.0; }
      } else {
        let ta = (-1.0 - p) / q;
        let tb = (1.0 - p) / q;
        t0 = max(t0, min(ta, tb));
        t1 = min(t1, max(ta, tb));
      }
    }
    return select(2.0, t0, t0 <= t1);
  }
  if (a.w > 2.5) {
    let down = dot(e.xyz, d);
    if (abs(down) < 1e-12) { return 2.0; }
    let s = dot(e.xyz, a.xyz - o) / down;
    if (s <= 0.0005 || s >= 0.9995) { return 2.0; }
    let rel = o + d * s - a.xyz;
    return select(2.0, s, fl_inside(tab, r, vec2<f32>(dot(rel, b.xyz) / dot(b.xyz, b.xyz), dot(rel, c.xyz) / dot(c.xyz, c.xyz))));
  }
  let n = cross(b.xyz - a.xyz, e.xyz - a.xyz);
  let den = dot(n, d);
  if (abs(den) < 1e-12) { return 2.0; }
  let t = dot(n, a.xyz - o) / den;
  if (t <= 0.0005 || t >= 0.9995) { return 2.0; }
  let x = o + d * t;
  let s0 = dot(cross(b.xyz - a.xyz, x - a.xyz), n);
  let s1 = dot(cross(c.xyz - b.xyz, x - b.xyz), n);
  let s2 = dot(cross(e.xyz - c.xyz, x - c.xyz), n);
  let s3 = dot(cross(a.xyz - e.xyz, x - e.xyz), n);
  if ((s0 >= 0.0 && s1 >= 0.0 && s2 >= 0.0 && s3 >= 0.0) || (s0 <= 0.0 && s1 <= 0.0 && s2 <= 0.0 && s3 <= 0.0)) { return t; }
  return 2.0;
}
// Whether the segment from o to o + d is blocked by an occluder of the table whose mask (shadows, or reflections) has a bit of \`mask\`.
fn fl_blocked(tab: texture_2d<f32>, o: vec3<f32>, d: vec3<f32>, occStart: i32, occCount: i32, mask: u32, reflect: bool) -> f32 {
  for (var k = 0; k < occCount; k++) {
    let r = occStart + k;
    // Its mask first: an occluder that doesn't stop this ray costs one read.
    let m = u32(select(fl_row(tab, r, 1).w, fl_row(tab, r, 2).w, reflect));
    if ((m & mask) == 0u) { continue; }
    if (fl_hit(tab, r, o, d) <= 1.0) { return 1.0; }
  }
  return 0.0;
}
// How far along the segment from o to o + d (0 to 1) the first occluder of the mask stops it; 1 for none.
fn fl_firstHit(tab: texture_2d<f32>, o: vec3<f32>, d: vec3<f32>, occStart: i32, occCount: i32, mask: u32, reflect: bool) -> f32 {
  var best = 1.0;
  for (var k = 0; k < occCount; k++) {
    let r = occStart + k;
    let m = u32(select(fl_row(tab, r, 1).w, fl_row(tab, r, 2).w, reflect));
    if ((m & mask) == 0u) { continue; }
    best = min(best, fl_hit(tab, r, o, d));
  }
  return best;
}
`,
  fl_soft: /* wgsl */ `
fn fl_soft(tab: texture_2d<f32>, o: vec3<f32>, d: vec3<f32>, alpha: f32, occStart: i32, occCount: i32, mask: u32) -> f32 {
  let D = length(d);
  if (D < 1e-4 || mask == 0u) { return 1.0; }
  let dir = d / D;
  var res = 1.0;
  var t = 0.004;
  for (var i = 0; i < 48; i++) {
    if (t >= D - 0.004) { break; }
    let p = o + dir * t;
    var h = 1e9;
    for (var k = 0; k < occCount; k++) {
      let r = occStart + k;
      let b = fl_row(tab, r, 1);
      if ((u32(b.w) & mask) == 0u) { continue; }
      let a = fl_row(tab, r, 0);
      // An outline has no distance to march by: left out of this soft shadow (the plane's bake and the light pictures cast it).
      if (a.w > 2.5) { continue; }
      let c = fl_row(tab, r, 2);
      let e = fl_row(tab, r, 3);
      let hx = max(length(b.xyz), 1e-6);
      let hy = max(length(c.xyz), 1e-6);
      let hz = max(length(e.xyz), 1e-6);
      let rel = p - a.xyz;
      let q = abs(vec3<f32>(dot(rel, b.xyz) / hx, dot(rel, c.xyz) / hy, dot(rel, e.xyz) / hz)) - vec3<f32>(hx, hy, hz);
      h = min(h, length(max(q, vec3<f32>(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0));
    }
    res = min(res, h / max(t * alpha, 1e-5));
    if (res < 0.0) { return 0.0; }
    t += clamp(h, 0.004, 0.6);
  }
  let v = clamp(res, 0.0, 1.0);
  return v * v * (3.0 - 2.0 * v);
}
`,
  fl_beam: /* wgsl */ `
// What a Spot (kind 1) or a Direct light (2 round, 3 a rectangle) sends to P, over its colour: the irradiance on what faces it (w), and
// the way from where its light starts to P (xyz: from a Spot's place, or from P's foot on a Direct light's plane).
fn fl_beam(tab: texture_2d<f32>, r: i32, P: vec3<f32>) -> vec4<f32> {
  let c0 = fl_row(tab, r, 0);
  let F = normalize(fl_row(tab, r, 3).xyz);
  let cone = fl_row(tab, r, 7);
  let v = P - c0.xyz;
  if (c0.w < 1.5) {
    let d2 = max(dot(v, v), 1e-6);
    return vec4<f32>(v, smoothstep(cone.y, cone.x, dot(v, F) * inverseSqrt(d2)) / d2);
  }
  let z = dot(v, F);
  if (z <= 0.0) { return vec4<f32>(0.0); }
  let q = abs(vec2<f32>(dot(v, fl_row(tab, r, 1).xyz), dot(v, fl_row(tab, r, 2).xyz)));
  let edge = max(cone.zw - cone.xy, vec2<f32>(1e-5));
  var share = clamp((cone.z - length(q)) / edge.x, 0.0, 1.0);
  if (c0.w > 2.5) { let ramps = clamp((cone.zw - q) / edge, vec2<f32>(0.0), vec2<f32>(1.0)); share = ramps.x * ramps.y; }
  return vec4<f32>(F * z, smoothstep(0.0, 1.0, share));
}
`,
  fl_sent: /* wgsl */ `
// What lamp row r sends to a small thing at P, over its colour: the irradiance on what faces it (w), unshadowed, and the way it comes
// (xyz, from where its light starts). A rectangle's light leaves its middle, or the point \`on\` of it (−1 to 1 across and along).
fn fl_sent(tab: texture_2d<f32>, r: i32, P: vec3<f32>, on: vec2<f32>) -> vec4<f32> {
  let c0 = fl_row(tab, r, 0);
  if (c0.w > 0.5) { return fl_beam(tab, r, P); }
  let c1 = fl_row(tab, r, 1);
  let c2 = fl_row(tab, r, 2);
  let c3 = fl_row(tab, r, 3);
  let from0 = c0.xyz + c1.xyz * on.x + c2.xyz * on.y;
  let v = P - from0;
  let d2 = max(dot(v, v), 1e-6);
  var ct = dot(v, normalize(c3.xyz)) * inverseSqrt(d2);
  if ((u32(fl_row(tab, r, 4).w) & 8u) != 0u) { ct = abs(ct); }
  if (ct <= 0.0) { return vec4<f32>(v, 0.0); }
  let A = 4.0 * length(c1.xyz) * length(c2.xyz);
  // Near a lamp its light is that of its area, not of a point: d² no less than the area.
  return vec4<f32>(v, A * ct * ((1.0 - c3.w) + c3.w * (c2.w + 1.0) * pow(ct, c2.w)) / max(d2, A));
}
`,
  fl_rectE: /* wgsl */ `
// Lambert's formula: the irradiance a rectangle of unit radiance gives at P on a surface facing N.
fn fl_rectE(P: vec3<f32>, N: vec3<f32>, C: vec3<f32>, U: vec3<f32>, V: vec3<f32>) -> f32 {
  var q = array<vec3<f32>, 4>(normalize(C - U - V - P), normalize(C + U - V - P), normalize(C + U + V - P), normalize(C - U + V - P));
  var s = 0.0;
  for (var i = 0; i < 4; i++) {
    let a = q[i];
    let b = q[(i + 1) % 4];
    let cr = cross(a, b);
    let l = length(cr);
    if (l > 1e-7) { s += acos(clamp(dot(a, b), -1.0, 1.0)) * dot(cr / l, N); }
  }
  return max(0.0, 0.5 * abs(s) * select(1.0, 0.0, dot(C - P, N) <= -0.5 * (length(U) + length(V))));
}
`,
};

export const fl_row = wgslFn(FL_SOURCE.fl_row);
const fl_erf = wgslFn(FL_SOURCE.fl_erf);
const fl_sbox = wgslFn(FL_SOURCE.fl_sbox);
export const fl_blocked = wgslFn(FL_SOURCE.fl_blocked, [fl_row as any]);
// How much of a source, seen from o toward o + d and alpha radians across, is unshadowed: a cone marched along the ray
// against every occluder of the mask as a box (its exact distance), each step's nearest miss over its distance and the cone.
const fl_soft = wgslFn(FL_SOURCE.fl_soft, [fl_row as any]);
const fl_rectE = wgslFn(FL_SOURCE.fl_rectE);
export const fl_beam = wgslFn(FL_SOURCE.fl_beam, [fl_row as any]);
export const fl_sent = wgslFn(FL_SOURCE.fl_sent, [fl_row as any, fl_beam as any]);

/** Direct light of a pass's lamps at P (normal N), shadowed: linear RGB irradiance. */
export const lampsDiffuse = wgslFn(
  /* wgsl */ `
fn lampsDiffuse(tab: texture_2d<f32>, P: vec3<f32>, N: vec3<f32>, first: i32, count: i32, occStart: i32, occCount: i32) -> vec3<f32> {
  var E = vec3<f32>(0.0);
  for (var k = 0; k < count; k++) {
    let row = first + k;
    let c0 = fl_row(tab, row, 0);
    let c1 = fl_row(tab, row, 1);
    let c2 = fl_row(tab, row, 2);
    let c3 = fl_row(tab, row, 3);
    let c4 = fl_row(tab, row, 4);
    let c5 = fl_row(tab, row, 5);
    // A lamp off at this moment (its key, or a level of the page's) costs nothing.
    if (c5.z <= 0.0 || max(c4.x, max(c4.y, c4.z)) <= 0.0) { continue; }
    if (c0.w > 0.5) {
      let b = fl_beam(tab, row, P);
      let facing = b.w * max(dot(N, -normalize(b.xyz + vec3<f32>(0.0, 0.0, 1e-9))), 0.0);
      if (facing > 0.0) { E += c4.xyz * c5.z * facing * (1.0 - fl_blocked(tab, P, -b.xyz, occStart, occCount, u32(c5.x), false)); }
      continue;
    }
    let C = c0.xyz;
    let U = c1.xyz;
    let V = c2.xyz;
    let n = c2.w;
    let F = c3.xyz;
    let s = c3.w;
    let mask = u32(c5.x);
    let d = dot(P - C, F);
    if (d <= 1e-4) { continue; }
    let hu = max(length(U), 1e-5);
    let hv = max(length(V), 1e-5);
    let uh = U / hu;
    let vh = V / hv;
    var e = 0.0;
    // The plain share: the rectangle as Lambert's formula has it, its shadow a cone as wide as the lamp seen from P.
    if (s < 1.0) {
      let lam = fl_rectE(P, N, C, U, V);
      if (lam > 1e-7) {
        let vis = fl_soft(tab, P, C - P, max(hu, hv) / max(length(C - P), 1e-3), occStart, occCount, mask);
        e += (1.0 - s) * lam * vis;
      }
    }
    // The lobe: the Gaussian's share on the rectangle, its shadow a cone as wide as the lobe's part of the lamp seen from P.
    if (s > 0.0) {
      let cosP = dot(N, -F);
      if (cosP > 0.0) {
        let foot = P - d * F;
        let qu = dot(foot - C, uh);
        let qv = dot(foot - C, vh);
        let sig = d / sqrt(max(n, 1.0));
        let k2 = 0.70710678 / sig;
        let phi = 0.25 * (fl_erf((hu - qu) * k2) + fl_erf((hu + qu) * k2)) * (fl_erf((hv - qv) * k2) + fl_erf((hv + qv) * k2));
        if (phi > 1e-6) {
          let Q = C + uh * clamp(qu, -hu, hu) + vh * clamp(qv, -hv, hv);
          let reach = min(sig, max(hu, hv));
          let vis = fl_soft(tab, P, Q - P, reach / max(length(Q - P), 1e-3), occStart, occCount, mask);
          e += 6.2831853 * s * phi * cosP * vis;
        }
      }
    }
    E += c4.xyz * e * c5.z;
  }
  return E;
}
`,
  [fl_row, fl_erf, fl_soft, fl_rectE, fl_beam, fl_blocked] as any[],
);

/**
 * What a glossy surface at P with mirror direction R (unit) gives back of a pass's lamps: linear RGB radiance, before Fresnel. Where
 * the mirror ray meets a lamp, the share of a footprint of `fp` radians it covers (sharp edges, energy kept); and round it, the tail
 * of the surface's GGX lobe of roughness `a` (its α, the square of its roughness): the lamp taken at its point nearest the ray, its
 * solid angle weighted by the lobe there (Karis's "representative point", 2013), no more of it than the lobe reaches. Without the
 * tail, waves turned a little away from every lamp mirrored black: stripes of glitter with stripes of nothing between.
 */
export const lampsMirror = wgslFn(
  /* wgsl */ `
fn lampsMirror(tab: texture_2d<f32>, P: vec3<f32>, R: vec3<f32>, fp: f32, a: f32, first: i32, count: i32, occStart: i32, occCount: i32) -> vec3<f32> {
  var S = vec3<f32>(0.0);
  for (var k = 0; k < count; k++) {
    let row = first + k;
    let c4 = fl_row(tab, row, 4);
    let c5 = fl_row(tab, row, 5);
    let flags = u32(c4.w);
    if ((flags & 2u) == 0u || c5.w <= 0.0 || max(c4.x, max(c4.y, c4.z)) <= 0.0) { continue; }
    let c0 = fl_row(tab, row, 0);
    let c1 = fl_row(tab, row, 1);
    let c2 = fl_row(tab, row, 2);
    let c3 = fl_row(tab, row, 3);
    let C = c0.xyz;
    let F = c3.xyz;
    let den = dot(R, F);
    let twoSided = (flags & 8u) != 0u;
    if (!twoSided && den >= -1e-6) { continue; }
    if (abs(den) < 1e-6) { continue; }
    let t = dot(C - P, F) / den;
    if (t <= 1e-4) { continue; }
    let X = P + R * t;
    let U = c1.xyz;
    let V = c2.xyz;
    let hu = max(length(U), 1e-5);
    let hv = max(length(V), 1e-5);
    let w = fp * t + 1e-4;
    let xu = dot(X - C, U / hu);
    let xv = dot(X - C, V / hv);
    let cov = fl_sbox(xu, hu, w) * fl_sbox(xv, hv, w);
    // The lobe's tail: the lamp's nearest point to the ray, the GGX distribution (in the mirror direction's angle, α doubled) there,
    // times the lamp's solid angle, at most the lobe's own (about three of its widths across).
    let Q = C + (U / hu) * clamp(xu, -hu, hu) + (V / hv) * clamp(xv, -hv, hv);
    let toQ = Q - P;
    let dq = max(length(toQ), 1e-4);
    let lq = toQ / dq;
    let cq = clamp(dot(lq, R), -1.0, 1.0);
    let ar = max(2.0 * a, 1e-4);
    let a2 = ar * ar;
    let dd = cq * cq * (a2 - 1.0) + 1.0;
    let lobe = a2 / (3.14159265 * dd * dd);
    // The lamp's solid angle within the lobe's reach: a thin lamp counts by its true width, the rest of it by (π/2)·α (GGX's marginal
    // through its heart is 1/(2α): a strip of width w through it catches w/(2α) of the lobe, as its peak 1/(πα²) times w·(π/2)α).
    // So a 6 mm line spreads over the lobe at its share of the radiance (energy kept), not at all of it.
    let reach = 1.5707963 * ar;
    let omega = min(2.0 * hu / dq, reach) * min(2.0 * hv / dq, reach) * abs(dot(F, lq));
    let tail = min(lobe * omega, 1.0) * select(1.0, 0.0, cq <= 0.0);
    // Core and tail are two estimates of the lobe's share the lamp covers, near its image and away from it: the larger counts.
    let W = max(cov, tail);
    if (W <= 1e-5) { continue; }
    let ce = abs(den);
    let n = c2.w;
    let s = c3.w;
    let spread = (1.0 - s) + s * (n + 1.0) * pow(ce, n);
    let mask = u32(c5.y);
    let blocked = fl_blocked(tab, P, select(Q, X, cov > 0.0) - P, occStart, occCount, mask, true);
    S += c4.xyz * spread * W * (1.0 - blocked) * c5.w;
  }
  return S;
}
`,
  [fl_row, fl_sbox, fl_blocked] as any[],
);
