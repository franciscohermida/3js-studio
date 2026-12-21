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

const fl_row = wgslFn(FL_SOURCE.fl_row);
const fl_erf = wgslFn(FL_SOURCE.fl_erf);
const fl_sbox = wgslFn(FL_SOURCE.fl_sbox);
const fl_blocked = wgslFn(FL_SOURCE.fl_blocked, [fl_row as any]);
// How much of a source, seen from o toward o + d and alpha radians across, is unshadowed: a cone marched along the ray
// against every occluder of the mask as a box (its exact distance), each step's nearest miss over its distance and the cone.
const fl_soft = wgslFn(FL_SOURCE.fl_soft, [fl_row as any]);
const fl_rectE = wgslFn(FL_SOURCE.fl_rectE);
const fl_beam = wgslFn(FL_SOURCE.fl_beam, [fl_row as any]);
const fl_sent = wgslFn(FL_SOURCE.fl_sent, [fl_row as any, fl_beam as any]);

/** Direct light of a pass's lamps at P (normal N), shadowed: linear RGB irradiance. */
export const filmLampsDiffuse = wgslFn(
  /* wgsl */ `
fn filmLampsDiffuse(tab: texture_2d<f32>, P: vec3<f32>, N: vec3<f32>, first: i32, count: i32, occStart: i32, occCount: i32) -> vec3<f32> {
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
export const filmLampsMirror = wgslFn(
  /* wgsl */ `
fn filmLampsMirror(tab: texture_2d<f32>, P: vec3<f32>, R: vec3<f32>, fp: f32, a: f32, first: i32, count: i32, occStart: i32, occCount: i32) -> vec3<f32> {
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

/**
 * fogPointGlow's point light alone (no lamps of the table): for a surface's mirror rays, where the lamps' narrow shafts would mirror
 * small and broken by the waves, and a step costs every occluder's test twice.
 */
export const fogSphereGlow = wgslFn(
  /* wgsl */ `
fn fogSphereGlow(tab: texture_2d<f32>, o: vec3<f32>, dir: vec3<f32>, tMax: f32, L: vec3<f32>, I: vec3<f32>, sigma: f32, g: f32, occStart: i32, occCount: i32, mask: u32, steps: i32, jitter: f32, seen: u32) -> vec3<f32> {
  var S = vec3<f32>(0.0);
  if (steps <= 0 || tMax <= 0.0) { return S; }
  // The ray's closest approach to the light: along it by a, off it by h.
  let a = dot(L - o, dir);
  let h = max(length(L - o - dir * a), 1e-3);
  // Seen from o (a mirror ray's start, which no depth bounds): only as far as the door's geometry lets it see.
  var tEnd = tMax;
  if (seen == 1u) { tEnd = tMax * fl_firstHit(tab, o, dir * tMax, occStart, occCount, mask, true); }
  let th0 = atan2(-a, h);
  let th1 = atan2(tEnd - a, h);
  let dth = (th1 - th0) / f32(steps);
  for (var k = 0; k < steps; k++) {
    let th = th0 + (f32(k) + jitter) * dth;
    let t = a + h * tan(th);
    let p = o + dir * t;
    let toP = p - L;
    let d = max(length(toP), 1e-3);
    let c = dot(toP / d, -dir);
    let hg = (1.0 - g * g) / (12.566371 * pow(max(1.0 + g * g - 2.0 * g * c, 1e-4), 1.5));
    var vis = 1.0 - fl_blocked(tab, L, p - L, occStart, occCount, mask, false);
    // I/d² over the steps' density along the ray (1/(h·dθ) · h²/d²) is I·dθ/h.
    S += I * (dth / h) * hg * vis * exp(-sigma * (t + d)) * sigma;
  }
  return S;
}
`,
  [fl_row as any, fl_blocked as any],
);

/**
 * The haze at p (litAir.ts LitAir; `bm` from the lamps' space to its volume): x the beam from above's light through its opening, scattered by the
 * haze there, y how thick the haze is, about 1 on average. Even past the volume's sides, and everywhere while `air.y` is 0.
 */
export const fl_haze = wgslFn(/* wgsl */ `
fn fl_haze(haze: texture_3d<f32>, hazeS: sampler, bm: mat4x4<f32>, p: vec3<f32>, air: vec4<f32>) -> vec2<f32> {
  if (air.y <= 0.0) { return vec2<f32>(0.0, 1.0); }
  let q = bm * vec4<f32>(p, 1.0);
  let at = vec3<f32>(q.xy / max(q.w, 1e-3) * 0.5 + 0.5, q.z);
  if (q.w <= 0.0 || any(at < vec3<f32>(0.0)) || any(at > vec3<f32>(1.0))) { return vec2<f32>(0.0, 1.0); }
  let h = textureSampleLevel(haze, hazeS, at, 0.0);
  return vec2<f32>(h.x, mix(1.0, h.y, air.y));
}
`);

/**
 * The share of the dust's motes drawn as specks at a distance (m): all of them within `specks.x`, then as few as keep their number on each patch
 * of the screen even (a patch takes in more of them as the square of the distance), and none from `specks.y`, where even a large one is well
 * under a pixel. The light of the others is the haze's (fogPointGlow).
 */
export const fl_specks = wgslFn(/* wgsl */ `
fn fl_specks(d: f32, specks: vec4<f32>) -> f32 {
  let near = specks.x / max(d, specks.x);
  return near * near * (1.0 - smoothstep(0.4 * specks.y, specks.y, d));
}
`);

/**
 * How much of its lamp a point of the main lamp's light sees (litAir.ts lightVolume; `vm` from the lamps' space to the volume, `air.z` how far
 * from the lamp the volume begins, just past the opening). Before the opening it is what goes on through it: the shape the light has there,
 * straight back up its way, its edges softer the farther up.
 */
export const fl_seen = wgslFn(/* wgsl */ `
fn fl_seen(vol: texture_3d<f32>, volS: sampler, vm: mat4x4<f32>, p: vec3<f32>, air: vec4<f32>) -> f32 {
  let q = vm * vec4<f32>(p, 1.0);
  let at = q.xyz / max(q.w, air.z);
  if (max(abs(at.x), abs(at.y)) >= 1.0) { return 0.0; }
  return textureSampleLevel(vol, volS, vec3<f32>(at.xy * 0.5 + 0.5, min(abs(at.z), 1.0)), 0.0).r;
}
`);

/**
 * A point light's single scattering in even fog along a ray (from o along unit dir, to tMax): the light that reaches each point (I/d²,
 * stopped by the table's occluders of the mask, dimmed by the fog), scattered toward the eye by Henyey-Greenstein's phase of g. Even
 * fog of extinction sigma (1 / its Fog Distance), its albedo 1.
 *
 * Sampled equiangularly (Kulla and Fajardo, "Importance Sampling Techniques for Path Tracing in Participating Media", 2012): the
 * `steps` points are spread evenly in the angle the ray subtends at the light, not along the ray, so they gather where the light's
 * 1/d² is, and the 1/d² cancels against their density. Even steps along a long ray left a light a few centimetres across between
 * steps metres apart: a speckled glow. `jitter` (0 to 1) offsets the steps. With `seen` 1, the ray goes only as far as the first
 * occluder that hides it from o (a mirror ray's start, which no depth bounds), found once. The table's lamps marked to scatter (lamps.ts `scatters`) add their own,
 * in the same fog, while the point light's steps are on: the beam from above as the air's volume has it (`fl_haze`: its light through the
 * opening and the haze's wisps in one read), the main lamp's light as its own volume has it (`fl_seen`), which the dust reads too (lampsAtMote).
 */
export const fogPointGlow = wgslFn(
  /* wgsl */ `
fn fogPointGlow(tab: texture_2d<f32>, o: vec3<f32>, dir: vec3<f32>, tMax: f32, L: vec3<f32>, I: vec3<f32>, sigma: f32, g: f32, occStart: i32, occCount: i32, mask: u32, steps: i32, jitter: f32, seen: u32, vol: texture_3d<f32>, volS: sampler, haze: texture_3d<f32>, bm: mat4x4<f32>, vm: mat4x4<f32>, air: vec4<f32>, specks: vec4<f32>, glow: vec2<f32>) -> vec3<f32> {
  // The point light's own march only while it is on: the lamps' shafts alone (the walk's openings) need none of it.
  var S = vec3<f32>(0.0);
  if (max(I.x, max(I.y, I.z)) > 0.0) { S = fogSphereGlow(tab, o, dir, tMax, L, I, sigma, g, occStart, occCount, mask, steps, jitter, seen); }
  if (steps <= 0 || tMax <= 0.0) { return S; }
  var tEnd = tMax;
  if (seen == 1u) { tEnd = tMax * fl_firstHit(tab, o, dir * tMax, occStart, occCount, mask, true); }
  // The table's lamps marked to scatter (flag 16): each a point at its centre sending L·A·cosθ·((1 − s) + s(n + 1)cosⁿθ) about its
  // facing (a Spot, its cone), sampled equiangularly over the part of the ray inside the cone where its lobe is above 1 % of its peak (a narrow beam is
  // a shaft only where the ray crosses it), stopped by its own shadow mask's occluders. A beam's (a haze depth in row 6) only within its haze layer.
  for (var r = 0; r < occStart; r++) {
    let c4 = fl_row(tab, r, 4);
    let inVolume = (u32(c4.w) & 32u) != 0u;
    if ((u32(c4.w) & 16u) == 0u || max(c4.x, max(c4.y, c4.z)) <= 0.0) { continue; }
    let c0 = fl_row(tab, r, 0);
    let c1 = fl_row(tab, r, 1);
    let c2 = fl_row(tab, r, 2);
    let c3 = fl_row(tab, r, 3);
    let c5 = fl_row(tab, r, 5);
    let C = c0.xyz;
    let F = normalize(c3.xyz);
    if (c0.w > 1.5) {
      // A Direct light's shaft: even steps over the part of the ray inside its cone, its rays all one way.
      let cone = fl_row(tab, r, 7);
      let from0 = o - C;
      let X = vec2<f32>(dot(from0, c1.xyz), dot(from0, c2.xyz));
      let Y = vec2<f32>(dot(dir, c1.xyz), dot(dir, c2.xyz));
      var s0 = 0.0;
      var s1 = tEnd;
      if (c0.w > 2.5) {
        for (var i = 0; i < 2; i++) {
          if (abs(Y[i]) < 1e-7) { if (abs(X[i]) > cone[i + 2]) { s1 = -1.0; } continue; }
          let ta = (-cone[i + 2] - X[i]) / Y[i];
          let tb = (cone[i + 2] - X[i]) / Y[i];
          s0 = max(s0, min(ta, tb));
          s1 = min(s1, max(ta, tb));
        }
      } else {
        let qa = max(dot(Y, Y), 1e-9);
        let qb = dot(X, Y);
        let disc = qb * qb - qa * (dot(X, X) - cone.z * cone.z);
        if (disc <= 0.0) { continue; }
        s0 = max(s0, (-qb - sqrt(disc)) / qa);
        s1 = min(s1, (-qb + sqrt(disc)) / qa);
      }
      let zo = dot(from0, F);
      let zd = dot(dir, F);
      if (abs(zd) > 1e-7) { if (zd > 0.0) { s0 = max(s0, -zo / zd); } else { s1 = min(s1, -zo / zd); } } else if (zo < 0.0) { continue; }
      if (s1 <= s0) { continue; }
      let c = dot(F, -dir);
      let hg = (1.0 - g * g) / (12.566371 * pow(max(1.0 + g * g - 2.0 * g * c, 1e-4), 1.5));
      let ns = max(steps, 4);
      let c6 = fl_row(tab, r, 6);
      for (var k = 0; k < ns; k++) {
        let t = mix(s0, s1, (f32(k) + jitter) / f32(ns));
        let p = o + dir * t;
        let b = fl_beam(tab, r, p);
        if (b.w <= 0.0) { continue; }
        var thick = 1.0;
        if (c6.w > 0.0) { thick = c6.y * smoothstep(c6.z, c6.z + c6.w, dot(p - C, F)); }
        if (inVolume) { thick *= fl_seen(vol, volS, vm, p, air); }
        if (thick <= 0.0) { continue; }
        if (c6.w > 0.0) { thick *= fl_haze(haze, volS, bm, p, air).y; }
        S += thick * c4.xyz * b.w * (s1 - s0) / f32(ns) * hg * exp(-sigma * t) * sigma * (1.0 - fl_blocked(tab, p, -b.xyz, occStart, occCount, select(u32(c5.x), 128u, inVolume), false));
      }
      continue;
    }
    let spot = c0.w > 0.5;
    let n = c2.w;
    let s = c3.w;
    let A = 4.0 * length(c1.xyz) * length(c2.xyz);
    var cosA = select(0.0175, pow(0.01, 1.0 / max(n, 1e-3)), s > 0.0 && n > 1.0);
    let cone = fl_row(tab, r, 7);
    if (spot) { cosA = cone.y; }
    // The ray inside the cone's front half: (p − C)·F ≥ |p − C|·cosα.
    // A rectangle whose light mostly stops at an opening: only where the rest goes (Lamp.through).
    var axis = F;
    // Round the opening the beam from above comes in by, a halo of its light scattered many times in the haze there: its heart the opening's middle, where the shafts begin,
    // (a² / (r² + a²))², thinning smoothly for ever, its sum along the ray exact, so it has no edge, no steps and no grain.
    let c6 = fl_row(tab, r, 6);
    let sky = c6.x > 0.0 && !inVolume;
    var halo = vec3<f32>(0.0);
    if (sky && glow.x > 0.0) {
      let back = c6.w / max(-F.z, 0.1);
      let to = C + F * back - o;
      let mid = dot(to, dir);
      let far2 = dot(to, to) - mid * mid + glow.y * glow.y;
      let b1 = sqrt(far2);
      let e = vec2<f32>(-mid, tEnd - mid);
      let part = e / (2.0 * far2 * (e * e + far2)) + atan(e / b1) / (2.0 * far2 * b1);
      halo = c4.xyz * glow.x * A / (back * back) * sigma * c6.y / 12.566371 * pow(glow.y, 4.0) * (part.y - part.x) * exp(-sigma * max(mid, 0.0));
    }
    if (!spot && cone.w > 0.0) { axis = cone.xyz; cosA = cone.w; }
    let v = o - C;
    let df = dot(dir, axis);
    let vf = dot(v, axis);
    let k2 = cosA * cosA;
    let qa = df * df - k2;
    let qb = 2.0 * (df * vf - dot(dir, v) * k2);
    let qc = vf * vf - dot(v, v) * k2;
    var t0 = -1e9;
    var t1 = 1e9;
    let disc = qb * qb - 4.0 * qa * qc;
    if (abs(qa) > 1e-7) {
      if (disc >= 0.0) {
        let sq = sqrt(disc);
        let ra = min((-qb - sq) / (2.0 * qa), (-qb + sq) / (2.0 * qa));
        let rb = max((-qb - sq) / (2.0 * qa), (-qb + sq) / (2.0 * qa));
        if (qa < 0.0) { t0 = ra; t1 = rb; } else if (df > 0.0) { t0 = rb; } else { t1 = ra; }
      } else if (qa < 0.0) { S += halo; continue; }
    }
    if (abs(df) > 1e-6) {
      let tf = -vf / df;
      if (df > 0.0) { t0 = max(t0, tf); } else { t1 = min(t1, tf); }
    } else if (vf < 0.0) { S += halo; continue; }
    // A beam's light (a haze depth in row 6) scatters only in its haze layer.
    let hz = c6.x;
    var dens = 1.0;
    if (hz > 0.0) {
      dens = c6.y;
      // Up to a glow's reach above the opening: the haze it comes in through.
      let zHi = C.z - c6.w + select(2.0, 0.0, inVolume);
      let zLo = select(C.z - c6.w - hz, 0.0, inVolume && c6.z > 0.0);
      if (abs(dir.z) > 1e-5) {
        let ta = (zLo - o.z) / dir.z;
        let tb = (zHi - o.z) / dir.z;
        t0 = max(t0, min(ta, tb));
        t1 = min(t1, max(ta, tb));
      } else if (o.z < zLo || o.z > zHi) { S += halo; continue; }
    }
    t0 = max(t0, 0.0);
    t1 = min(t1, tEnd);
    if (t1 <= t0) { S += halo; continue; }
    let a = dot(C - o, dir);
    let h = max(length(C - o - dir * a), 1e-3);
    let th0 = atan2(t0 - a, h);
    let th1 = atan2(t1 - a, h);
    // Half the point light's steps: the part of a ray inside a beam's cone is short. The beam from above takes about a step for each texel of its
    // volume the ray crosses: with fewer, what falls between the steps shows as grain.
    let ls = select(select(max(steps / 2, 2), steps * 4, hz > 0.0), max(steps * 2, 6), inVolume);
    let dth = (th1 - th0) / f32(ls);
    // Its own offset of the steps, an integer hash of the ray and the lamp: a ray may lie metres along a beam, where a pattern in the
    // caller's jitter shows as bands.
    var hsh = (bitcast<u32>(dir.x) * 1664525u) ^ (bitcast<u32>(dir.y) * 22695477u) ^ (bitcast<u32>(dir.z) * 1103515245u) ^ (u32(r) * 2654435761u);
    hsh = hsh ^ (hsh >> 16u);
    hsh = hsh * 2246822519u;
    hsh = hsh ^ (hsh >> 13u);
    hsh = hsh * 3266489917u;
    hsh = hsh ^ (hsh >> 16u);
    let jit = fract(jitter + f32(hsh & 0xffffffu) / 16777216.0);
    var B = halo;
    for (var k = 0; k < ls; k++) {
      let t = a + h * tan(th0 + (f32(k) + jit) * dth);
      let p = o + dir * t;
      let toP = p - C;
      let d = max(length(toP), 1e-3);
      let w = toP / d;
      let ct = dot(w, F);
      if (ct <= 0.0) { continue; }
      var sent = smoothstep(cone.y, cone.x, ct);
      if (!spot) { sent = A * ct * ((1.0 - s) + s * (n + 1.0) * pow(ct, n)); }
      let I = c4.xyz * sent;
      let c = dot(w, -dir);
      let hg = (1.0 - g * g) / (12.566371 * pow(max(1.0 + g * g - 2.0 * g * c, 1e-4), 1.5));
      // A lamp nothing shadows (an empty mask) needs no shadow ray.
      var vis = 1.0;
      if (inVolume) { vis = fl_seen(vol, volS, vm, p, air); if (vis <= 0.0) { continue; } }
      if (inVolume || u32(c5.x) != 0u) { vis *= 1.0 - fl_blocked(tab, C, p - C, occStart, occCount, select(u32(c5.x), 128u, inVolume), false); }
      var layer = 1.0;
      if (hz <= 0.0 && c6.w > 0.0) { layer = c6.y * smoothstep(c6.z, c6.z + c6.w, dot(p - C, F)) * fl_haze(haze, volS, bm, p, air).y; }
      if (hz > 0.0 && inVolume) {
        // The strand of the beam that falls through the opening the main lamp shines through: it draws out of the beam's own light on the way down,
        // and goes on down where the lamp's light lands (c6.z: how much of it, 0 to 1), its light falling off as the lamp's does.
        let u = (p.z - (C.z - c6.w - hz)) / hz;
        let q = vm * vec4<f32>(p, 1.0);
        let off = select(1.0, air.z / max(q.w, air.z), air.z > 0.0);
        let thick = fl_haze(haze, volS, bm, p, air).y;
        layer = (1.0 - smoothstep(0.0, 0.6, u)) * pow(off, 1.5) * mix(smoothstep(0.0, 0.65, u), 1.0, c6.z) * thick;
        // The motes too far to be drawn one by one, as the haze they make: the main lamp's light on them, no longer the beam's.
        let far = 1.0 - pow(fl_specks(t, specks), 0.25);
        let dusty = specks.z * off * off * far * thick * (1.0 - smoothstep(0.25 * specks.w, specks.w, p.z));
        S += c4.xyz / max(c4.x, max(c4.y, c4.z)) * dusty * d * d * (dth / h) * hg * 12.566371 * vis;
      } else if (hz > 0.0) {
        layer = fl_haze(haze, volS, bm, p, air).x;
      }
      B += I * (dth / h) * hg * vis * exp(-sigma * (t + d)) * sigma * dens * layer;
    }
    // Haze thick enough to glow so hides what lies behind it: looking up into the beam from above, its light nears a ceiling (4) and never piles up into a white patch.
    S += select(B, B / (1.0 + max(B.x, max(B.y, B.z)) / 4.0), sky);
  }
  return S;
}
`,
  [fl_row as any, fl_blocked as any, fogSphereGlow as any, fl_beam as any, fl_haze as any, fl_specks as any, fl_seen as any],
);


/**
 * The light one mote of dust catches from the table's lamps (rows 0 to count) that the fog shows (lamps.ts `scatters`), on a surface facing
 * each (W/m²), times how much more of it goes toward the eye (`toEye`, unit, from the mote) than if it went every way alike: Henyey and
 * Greenstein's law of `g`. A mote of dust sends most of its light on ahead, so it glows when looked at toward the light. The beams from
 * high above (a haze depth) are left out: their light lands nowhere. The main lamp's light is its volume's (`fl_seen`), the very light the haze
 * shows. Other shadows are soft too: the shadow ray leaves from a point of the lamp's own rectangle (`on`, −1 to 1 along its width and its
 * length) rather than its centre. Each mote keeps its own point, so across many motes a shadow's edge is as soft as the lamp's size makes
 * it, and no mote flickers.
 */
export const lampsAtMote = wgslFn(
  /* wgsl */ `
fn lampsAtMote(tab: texture_2d<f32>, p: vec3<f32>, count: i32, occStart: i32, occCount: i32, on: vec2<f32>, toEye: vec3<f32>, g: f32, vol: texture_3d<f32>, volS: sampler, vm: mat4x4<f32>, air: vec4<f32>) -> vec3<f32> {
  var E = vec3<f32>(0.0);
  for (var r = 0; r < count; r++) {
    let c4 = fl_row(tab, r, 4);
    if (max(c4.x, max(c4.y, c4.z)) <= 0.0) { continue; }
    if (fl_row(tab, r, 6).x > 0.0) { continue; }
    if ((u32(c4.w) & 48u) == 0u) { continue; }
    let b = fl_sent(tab, r, p, on);
    let inVolume = (u32(c4.w) & 32u) != 0u;
    var sent = b.w;
    if (inVolume) { sent *= fl_seen(vol, volS, vm, p, air); }
    if (sent <= 1e-6) { continue; }
    let mask = select(u32(fl_row(tab, r, 5).x), 128u, inVolume);
    if (mask != 0u && fl_blocked(tab, p, -b.xyz, occStart, occCount, mask, false) > 0.0) { continue; }
    let c = dot(normalize(b.xyz), toEye);
    let phase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * c, 1e-4), 1.5);
    E += c4.xyz * sent * phase;
  }
  return E;
}
`,
  [fl_row as any, fl_blocked as any, fl_sent as any, fl_seen as any],
);
