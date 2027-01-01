// The table's lamps in air, in a shader: a point light's glow in even fog, the lamps' shafts, the beam from above and its haze (litAir.ts), and
// what a mote of dust catches of them. The lamps' own light and what stops it are lampShading.ts's.
import { wgslFn } from "three/tsl";

import { fl_beam, fl_blocked, fl_row, fl_sent } from "./lampShading.ts";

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
  // Seen from o (a mirror ray's start, which no depth bounds): only as far as the occluders let it see.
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
  // The point light's own march only while it is on: the lamps' shafts alone need none of it.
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
