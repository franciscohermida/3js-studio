// The code maps' function library: noises, cells, patterns, distances, blends and shapes a code map calls by name. Only
// what a map calls, with what that calls in turn, goes into its shader (codeMap.ts, libraryUsed).
//
// Written so every renderer draws them alike: hashes are of integers (a float one gives an occasional cell another value
// on another compiler), loops have a fixed end, and nothing reads a neighbouring pixel. What repeats or has detail takes
// `w`, how wide a pixel is in the units of the point it is given (a map's `px` times what it scaled `p` by; 0 for full
// detail), and fades to its mean before it would shimmer.
//
// boa-ray knows eight of them by their exact text, with what they call, and runs each as one step: noise3, noise2, hash12, hash13, hash32, hash33, hashU
// and hashV (noiseCorner3 and noiseSlope2 are called by them). Reworded here, they still render right there, but several times slower until its copy
// (crates/boa-ray-code/src/known.wgsl) says the same. Comments and spacing don't count.
//
// The hashes, noises, cells, patterns, distances and colour functions marked (S) are from shader-skills
// (https://github.com/gokayfem/shader-skills), turned from GLSL into WGSL, some with filtering or a third dimension
// added; the techniques' own sources are in its CREDITS.md. Its notice:
//
//   MIT License
//
//   Copyright (c) 2026 gokayfem
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
//   rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
//   persons to whom the Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
//   Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
//   WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
//   COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

export interface LibraryFunction {
  name: string;
  /** The heading it stands under. */
  group: string;
  /** Its parameters and what it returns: `(p: vec3f, octaves: i32, w: f32) -> f32`. */
  signature: string;
  /** One line: what it gives, its range, what it is for. */
  about: string;
  source: string;
  /** The library's functions it calls itself. */
  uses: string[];
  /** Only the others call it: left out of the list a person or an agent chooses from. */
  inner: boolean;
}

// Each function: one `///` line for whoever chooses it (`//-` for one only the others call), then its text. A `//!` line
// starts a group.
const TEXT = /* wgsl */ `
//! Random
/// Random 0..1 for a whole number. (S)
fn hash11(p: f32) -> f32 { return f32(hashU(bitcast<u32>(i32(floor(p)))) >> 8u) / 16777216.0; }
/// Random 0..1 for a cell of a 2D grid (a brick's or tile's id): a value of its own for each. (S)
fn hash12(p: vec2f) -> f32 {
  let q = bitcast<vec2u>(vec2i(floor(p)));
  return f32(hashU(q.x + hashU(q.y)) >> 8u) / 16777216.0;
}
/// Random 0..1 for a cell of a 3D grid. (S)
fn hash13(p: vec3f) -> f32 {
  let q = bitcast<vec3u>(vec3i(floor(p)));
  return f32(hashU(q.x + hashU(q.y + hashU(q.z))) >> 8u) / 16777216.0;
}
/// Three random numbers 0..1 for a cell of a 2D grid (an offset, a turn, a shade). (S)
fn hash32(p: vec2f) -> vec3f {
  let q = bitcast<vec2u>(vec2i(floor(p)));
  return vec3f(hashV(vec3u(q, 0x9E37u)) >> vec3u(8u)) / 16777216.0;
}
/// Three random numbers 0..1 for a cell of a 3D grid. (S)
fn hash33(p: vec3f) -> vec3f { return vec3f(hashV(bitcast<vec3u>(vec3i(floor(p)))) >> vec3u(8u)) / 16777216.0; }
//- The whole-number hash under the others: a scrambled u32. (S)
fn hashU(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
//- Three scrambled u32 from three. (S)
fn hashV(seed: vec3u) -> vec3u {
  var v = seed * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> vec3u(16u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v;
}

//! Noise
/// Smooth noise over a plane, about -1..1, one lump a unit. (S)
fn noise2(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = dot(noiseSlope2(i), f);
  let b = dot(noiseSlope2(i + vec2f(1.0, 0.0)), f - vec2f(1.0, 0.0));
  let c = dot(noiseSlope2(i + vec2f(0.0, 1.0)), f - vec2f(0.0, 1.0));
  let d = dot(noiseSlope2(i + vec2f(1.0, 1.0)), f - vec2f(1.0, 1.0));
  return 1.4 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
//- The unit slope noise2 has at a corner of its grid. (S)
fn noiseSlope2(cell: vec2f) -> vec2f {
  let a = 6.2831853 * hash12(cell);
  return vec2f(cos(a), sin(a));
}
/// Smooth noise through space, about -1..1, one lump a unit: agrees on every side of an object. (S)
fn noise3(p: vec3f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let x00 = mix(noiseCorner3(i, vec3f(0.0, 0.0, 0.0), f), noiseCorner3(i, vec3f(1.0, 0.0, 0.0), f), u.x);
  let x10 = mix(noiseCorner3(i, vec3f(0.0, 1.0, 0.0), f), noiseCorner3(i, vec3f(1.0, 1.0, 0.0), f), u.x);
  let x01 = mix(noiseCorner3(i, vec3f(0.0, 0.0, 1.0), f), noiseCorner3(i, vec3f(1.0, 0.0, 1.0), f), u.x);
  let x11 = mix(noiseCorner3(i, vec3f(0.0, 1.0, 1.0), f), noiseCorner3(i, vec3f(1.0, 1.0, 1.0), f), u.x);
  return 1.4 * mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}
//- One corner's share of noise3. (S)
fn noiseCorner3(cell: vec3f, corner: vec3f, f: vec3f) -> f32 { return dot(hash33(cell + corner) * 2.0 - 1.0, f - corner); }
/// Noise in octaves over a plane, about -1..1, each twice as fine at half the weight (up to 10): dirt, stains, uneven gloss. (S)
fn fbm2(p: vec2f, octaves: i32, w: f32) -> f32 {
  var q = p;
  var sum = 0.0;
  var amp = 1.0;
  var norm = 0.0;
  var width = w;
  for (var i = 0; i < 10; i++) {
    if (i >= octaves) { break; }
    sum += amp * noise2(q) * fadeOut(width);
    norm += amp * amp;
    amp *= 0.5;
    width *= 2.01;
    q = 2.01 * vec2f(0.8 * q.x - 0.6 * q.y, 0.6 * q.x + 0.8 * q.y) + vec2f(17.13, -3.71);
  }
  return sum / max(sqrt(norm), 1e-6);
}
/// Noise in octaves through space, about -1..1 (up to 10): the one to begin with for anything with no UVs. (S)
fn fbm3(p: vec3f, octaves: i32, w: f32) -> f32 {
  var q = p;
  var sum = 0.0;
  var amp = 1.0;
  var norm = 0.0;
  var width = w;
  for (var i = 0; i < 10; i++) {
    if (i >= octaves) { break; }
    sum += amp * noise3(q) * fadeOut(width);
    norm += amp * amp;
    amp *= 0.5;
    width *= 2.02;
    q = 2.02 * turnOctave(q) + vec3f(17.13, -3.71, 5.29);
  }
  return sum / max(sqrt(norm), 1e-6);
}
//- Turns a point between octaves, so their grids don't line up. (S)
fn turnOctave(p: vec3f) -> vec3f { return vec3f(-0.8 * p.y - 0.6 * p.z, 0.8 * p.x + 0.36 * p.y - 0.48 * p.z, 0.6 * p.x - 0.48 * p.y + 0.64 * p.z); }
/// 1 where detail one unit across is wider than two pixels, fading to 0 before it would shimmer: times any detail of your own. (S)
fn fadeOut(w: f32) -> f32 { return 1.0 - smoothstep(0.25, 0.5, w); }
/// Sharp crests through space, 0..1, 1 on the crests: veins, cracks, scuffs, ridges in rock. (S)
fn ridged3(p: vec3f, octaves: i32, w: f32) -> f32 {
  var q = p;
  var sum = 0.0;
  var amp = 0.5;
  var weight = 1.0;
  var norm = 0.0;
  var width = w;
  for (var i = 0; i < 10; i++) {
    if (i >= octaves) { break; }
    let r = 1.0 - min(abs(noise3(q)), 1.0);
    let n = mix(0.45, r * r, fadeOut(width));
    sum += amp * n * weight;
    norm += amp;
    weight = clamp(n * 2.0, 0.0, 1.0);
    amp *= 0.5;
    width *= 2.02;
    q = 2.02 * turnOctave(q) + vec3f(17.13, -3.71, 5.29);
  }
  return sum / max(norm, 1e-6);
}
/// Puffy lumps split by creases through space, 0..1: cauliflower, cumulus, rust blisters, foam. (S)
fn billow3(p: vec3f, octaves: i32, w: f32) -> f32 {
  var q = p;
  var sum = 0.0;
  var amp = 0.5;
  var norm = 0.0;
  var width = w;
  for (var i = 0; i < 10; i++) {
    if (i >= octaves) { break; }
    let n = min(abs(noise3(q)), 1.0);
    sum += amp * mix(0.5, n * (2.0 - n), fadeOut(width));
    norm += amp;
    amp *= 0.5;
    width *= 2.02;
    q = 2.02 * turnOctave(q) + vec3f(17.13, -3.71, 5.29);
  }
  return sum / max(norm, 1e-6);
}
/// fbm3 bent by itself, about -1..1 ('bend' 0 to 4): marble, smoke, agate, flowing stains. Costs four fbm3. (S)
fn warped3(p: vec3f, bend: f32, octaves: i32, w: f32) -> f32 {
  let q = vec3f(fbm3(p, octaves, w), fbm3(p + vec3f(5.2, 1.3, 8.1), octaves, w), fbm3(p + vec3f(1.7, 9.2, 3.4), octaves, w));
  return fbm3(p + bend * q, octaves, w * (1.0 + bend));
}
/// Noise that churns in place through space, about -1..1; 'turn' in radians and every 6.2831853 it is back where it began: a clean loop.
fn flow3(p: vec3f, turn: f32) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let cs = vec2f(cos(turn), sin(turn));
  let x00 = mix(flowCorner3(i, vec3f(0.0, 0.0, 0.0), f, cs), flowCorner3(i, vec3f(1.0, 0.0, 0.0), f, cs), u.x);
  let x10 = mix(flowCorner3(i, vec3f(0.0, 1.0, 0.0), f, cs), flowCorner3(i, vec3f(1.0, 1.0, 0.0), f, cs), u.x);
  let x01 = mix(flowCorner3(i, vec3f(0.0, 0.0, 1.0), f, cs), flowCorner3(i, vec3f(1.0, 0.0, 1.0), f, cs), u.x);
  let x11 = mix(flowCorner3(i, vec3f(0.0, 1.0, 1.0), f, cs), flowCorner3(i, vec3f(1.0, 1.0, 1.0), f, cs), u.x);
  return 1.4 * mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}
//- One corner's share of flow3: a slope turned towards a second one of its own.
fn flowCorner3(cell: vec3f, corner: vec3f, f: vec3f, cs: vec2f) -> f32 {
  let g = (hash33(cell + corner) * 2.0 - 1.0) * cs.x + (hash33(cell + corner + 71.0) * 2.0 - 1.0) * cs.y;
  return dot(g, f - corner);
}
/// flow3 in octaves, about -1..1, looping as 'turn' goes round once: flames, lava, slow water, plasma.
fn flowFbm3(p: vec3f, turn: f32, octaves: i32, w: f32) -> f32 {
  var q = p;
  var sum = 0.0;
  var amp = 1.0;
  var norm = 0.0;
  var width = w;
  for (var i = 0; i < 10; i++) {
    if (i >= octaves) { break; }
    sum += amp * flow3(q, turn * select(1.0, -1.0, (i & 1) == 1) + f32(i)) * fadeOut(width);
    norm += amp * amp;
    amp *= 0.5;
    width *= 2.02;
    q = 2.02 * turnOctave(q) + vec3f(17.13, -3.71, 5.29);
  }
  return sum / max(sqrt(norm), 1e-6);
}

//! Cells
/// Cells round random points on a plane: x the distance to the nearest point, y to the second, zw the cell's id for hash12. 'jitter' 0 a square grid, 1 random. (S)
fn cells2(p: vec2f, jitter: f32) -> vec4f {
  let ip = floor(p);
  let fp = p - ip;
  var f1 = 8.0;
  var f2 = 8.0;
  var id = vec2f(0.0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let g = vec2f(f32(i), f32(j));
      let r = g + 0.5 + jitter * (hash32(ip + g).xy - 0.5) - fp;
      let d = dot(r, r);
      if (d < f1) { f2 = f1; f1 = d; id = ip + g; } else if (d < f2) { f2 = d; }
    }
  }
  return vec4f(sqrt(f1), sqrt(f2), id);
}
/// How far to the nearest wall between cells on a plane (x), even all along, and the cell's id (yz): cracks, crazing, leading, scales. (S)
fn cellWalls2(p: vec2f, jitter: f32) -> vec3f {
  let ip = floor(p);
  let fp = p - ip;
  var near = vec2f(0.0);
  var at = vec2f(0.0);
  var f1 = 8.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let g = vec2f(f32(i), f32(j));
      let r = g + 0.5 + jitter * (hash32(ip + g).xy - 0.5) - fp;
      let d = dot(r, r);
      if (d < f1) { f1 = d; near = r; at = g; }
    }
  }
  var wall = 8.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let g = at + vec2f(f32(i), f32(j));
      let r = g + 0.5 + jitter * (hash32(ip + g).xy - 0.5) - fp;
      let e = r - near;
      if (dot(e, e) > 1e-5) { wall = min(wall, dot(0.5 * (near + r), normalize(e))); }
    }
  }
  return vec3f(wall, ip + at);
}
/// Cells through space: x the distance to the nearest point, y to the second (y - x is 0 on a wall), z random 0..1 for the cell: pebbles, grains, chips. (S)
fn cells3(p: vec3f, jitter: f32) -> vec3f {
  let ip = floor(p);
  let fp = p - ip;
  var f1 = 8.0;
  var f2 = 8.0;
  var id = vec3f(0.0);
  for (var k = -1; k <= 1; k++) {
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let g = vec3f(f32(i), f32(j), f32(k));
        let r = g + 0.5 + jitter * (hash33(ip + g) - 0.5) - fp;
        let d = dot(r, r);
        if (d < f1) { f2 = f1; f1 = d; id = ip + g; } else if (d < f2) { f2 = d; }
      }
    }
  }
  return vec3f(sqrt(f1), sqrt(f2), hash13(id + 19.0));
}

//! Patterns
/// Stripes along x, 0 or 1, one pair a unit. (S)
fn stripes(x: f32, w: f32) -> f32 {
  let v = max(w, 1e-4);
  let a = x + 0.5 * v;
  let b = x - 0.5 * v;
  return (floor(a) * 0.5 + max(fract(a) - 0.5, 0.0) - floor(b) * 0.5 - max(fract(b) - 0.5, 0.0)) / v;
}
/// Checks of one unit, 0 or 1. (S)
fn checks(p: vec2f, w: f32) -> f32 {
  let v = max(w, 1e-4);
  let a = 1.0 - 2.0 * abs(fract((p + 0.5 * v) * 0.5) - 0.5);
  let b = 1.0 - 2.0 * abs(fract((p - 0.5 * v) * 0.5) - 0.5);
  let i = (a - b) / v;
  return 0.5 - 0.5 * i.x * i.y;
}
/// 1 on the lines of a grid of units, 'line' wide (a part of a unit), else 0. (S)
fn gridLines(p: vec2f, line: f32, w: f32) -> f32 {
  let v = max(w, 1e-4);
  let q = p + 0.5 * line;
  let a = q + 0.5 * v;
  let b = q - 0.5 * v;
  let i = (floor(a) * line + min(fract(a), vec2f(line)) - floor(b) * line - min(fract(b), vec2f(line))) / v;
  return 1.0 - (1.0 - i.x) * (1.0 - i.y);
}
/// Bricks or planks of 'size' in rows, each row moved on by 'shift' of a brick: x how far inside the nearest edge (in p's unit), yz the brick's id for hash12, w which row.
fn bricks(p: vec2f, size: vec2f, shift: f32) -> vec4f {
  let row = floor(p.y / size.y);
  let along = p.x / size.x + fract(row * shift);
  let f = (vec2f(fract(along), fract(p.y / size.y)) - 0.5) * size;
  let d = 0.5 * size - abs(f);
  return vec4f(min(d.x, d.y), floor(along), row, row);
}
/// Hexagons one unit across: x how far inside the edge (0.5 at the middle), yz the hexagon's id. (S)
fn hexagons(p: vec2f) -> vec3f {
  let s = vec2f(1.0, 1.7320508);
  let a = p - s * floor(p / s) - 0.5 * s;
  let q = p - 0.5 * s;
  let b = q - s * floor(q / s) - 0.5 * s;
  let local = select(b, a, dot(a, a) < dot(b, b));
  let c = p - local;
  let e = abs(local);
  return vec3f(0.5 - max(e.x, dot(e, vec2f(0.5, 0.8660254))), floor(vec2f(c.x * 2.0, c.y * 1.1547005) + 0.5));
}
/// Plain-woven cloth, one thread a unit each way: x the height 0..1, y 1 where the thread along x is on top, z how far across the top thread (-1..1), w that thread's number.
fn weave(p: vec2f, w: f32) -> vec4f {
  let cell = floor(p);
  let f = (p - cell) * 2.0 - 1.0;
  let over = fract((cell.x + cell.y) * 0.5) < 0.25;
  let across = select(f.x, f.y, over);
  let along = select(f.y, f.x, over);
  let h = sqrt(max(1.0 - across * across, 0.0)) * (0.55 + 0.45 * cos(along * 1.5707963));
  return vec4f(mix(0.6, h, fadeOut(w)), select(0.0, 1.0, over), across, select(cell.x, cell.y, over));
}
/// Fine scratches over a plane, 0..1, about one across each unit, every one straight at an angle of its own; 'thin' is their half width in p's unit.
fn scratches(p: vec2f, thin: f32, w: f32) -> f32 {
  var most = 0.0;
  for (var k = 0; k < 4; k++) {
    let a = 0.6 + f32(k) * 2.4;
    let q = vec2f(cos(a) * p.x + sin(a) * p.y, cos(a) * p.y - sin(a) * p.x) + f32(k) * 13.7;
    let cell = floor(q);
    let r = hash32(cell + f32(k) * 31.0);
    let f = q - cell - 0.5;
    let d = abs(f.y - (r.x - 0.5) * 0.6 - f.x * (r.y - 0.5) * 0.7);
    let half = thin * (0.4 + r.z);
    let line = 1.0 - smoothstep(half, half + max(w, half), d);
    most = max(most, line * smoothstep(0.5, 0.3, abs(f.x)) * step(0.35, fract(r.z * 7.0)) * clamp(half * 2.0 / max(w, half * 2.0), 0.0, 1.0));
  }
  return most;
}

//! Distances
/// How far outside a rectangle of these half sizes, corners rounded by r; negative inside. (S)
fn boxDistance2(p: vec2f, half: vec2f, r: f32) -> f32 {
  let d = abs(p) - half + r;
  return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0) - r;
}
/// The same for a box in space. (S)
fn boxDistance3(p: vec3f, half: vec3f, r: f32) -> f32 {
  let d = abs(p) - half + r;
  return length(max(d, vec3f(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0) - r;
}
/// How far from the straight line between two points: take away half a width for a stroke. (S)
fn lineDistance2(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let d = b - a;
  return length(p - a - d * clamp(dot(p - a, d) / max(dot(d, d), 1e-12), 0.0, 1.0));
}
/// How far from a regular shape of n sides, r from its middle to a corner; negative inside. (S)
fn polygonDistance2(p: vec2f, r: f32, n: f32) -> f32 {
  let an = 3.14159265 / n;
  let a = atan2(p.x, p.y);
  let b = a - 2.0 * an * floor(a / (2.0 * an)) - an;
  let q = length(p) * vec2f(cos(b), abs(sin(b))) - r * vec2f(cos(an), sin(an));
  return length(vec2f(q.x, q.y + clamp(-q.y, 0.0, r * sin(an)))) * sign(q.x);
}
/// The smaller of two, blended over k where they meet: shapes that melt together. (S)
fn smoothMin(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
/// The larger of two, blended over k. (S)
fn smoothMax(a: f32, b: f32, k: f32) -> f32 { return -smoothMin(-a, -b, k); }
/// 1 inside a distance (negative), 0 outside, its edge a pixel wide: an edge that stays sharp close up and clean far away.
fn inside(d: f32, w: f32) -> f32 { return clamp(0.5 - d / max(w, 1e-6), 0.0, 1.0); }

//! Shaping and blending
/// 0 at a to 1 at b, straight, held at the ends. (S)
fn ramp(a: f32, b: f32, x: f32) -> f32 { return clamp((x - a) / (b - a), 0.0, 1.0); }
/// 1 at the middle, easing to 0 a width away: a band, a ring, a pulse. (S)
fn band(middle: f32, width: f32, x: f32) -> f32 {
  let t = min(abs(x - middle) / width, 1.0);
  return 1.0 - t * t * (3.0 - 2.0 * t);
}
/// Contrast on 0..1 about the half: k over 1 more, under 1 less. (S)
fn contrast(x: f32, k: f32) -> f32 {
  let t = clamp(x, 0.0, 1.0);
  let a = 0.5 * pow(2.0 * min(t, 1.0 - t), k);
  return select(1.0 - a, a, t < 0.5);
}
/// How much of B shows over A where each has a height: as 'amount' goes 0 to 1 B fills A's hollows first. 'soft' about 0.1.
fn heightBlend(heightA: f32, heightB: f32, amount: f32, soft: f32) -> f32 {
  return smoothstep(-soft, soft, heightB - heightA + (amount * 2.0 - 1.0) * (1.0 + soft));
}
/// Turns a point on a plane, counter-clockwise, in radians. (S)
fn turn2(p: vec2f, angle: f32) -> vec2f {
  let c = cos(angle);
  let s = sin(angle);
  return vec2f(c * p.x - s * p.y, s * p.x + c * p.y);
}

//! Colour (a map's colours are linear light)
/// A colour picked on screen (#rrggbb, each part over 255) as the linear light a map returns. (S)
fn screenColour(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
/// Mixes two colours as the eye steps between them, with no muddy middle. (S)
fn mixColour(a: vec3f, b: vec3f, t: f32) -> vec3f { return fromOklab(mix(toOklab(a), toOklab(b), t)); }
/// A linear colour as Oklab: lightness, then two hue axes. (S)
fn toOklab(c: vec3f) -> vec3f {
  let l = pow(max(vec3f(dot(c, vec3f(0.4122214708, 0.5363325363, 0.0514459929)), dot(c, vec3f(0.2119034982, 0.6806995451, 0.1073969566)), dot(c, vec3f(0.0883024619, 0.2817188376, 0.6299787005))), vec3f(0.0)), vec3f(1.0 / 3.0));
  return vec3f(dot(l, vec3f(0.2104542553, 0.7936177850, -0.0040720468)), dot(l, vec3f(1.9779984951, -2.4285922050, 0.4505937099)), dot(l, vec3f(0.0259040371, 0.7827717662, -0.8086757660)));
}
/// Oklab back to a linear colour. (S)
fn fromOklab(c: vec3f) -> vec3f {
  let r = vec3f(dot(c, vec3f(1.0, 0.3963377774, 0.2158037573)), dot(c, vec3f(1.0, -0.1055613458, -0.0638541728)), dot(c, vec3f(1.0, -0.0894841775, -1.2914855480)));
  let l = r * r * r;
  return max(vec3f(dot(l, vec3f(4.0767416621, -3.3077115913, 0.2309699292)), dot(l, vec3f(-1.2684380046, 2.6097574011, -0.3413193965)), dot(l, vec3f(-0.0041960863, -0.7034186147, 1.7076147010))), vec3f(0.0));
}
/// The colour of something glowing at a heat in kelvin (1000 to 15000), its strongest part 1: embers, lava, lamps, fire. (S)
fn glow(kelvin: f32) -> vec3f {
  let t = clamp(kelvin, 1000.0, 15000.0);
  let u = (0.860117757 + 1.54118254e-4 * t + 1.28641212e-7 * t * t) / (1.0 + 8.42420235e-4 * t + 7.08145163e-7 * t * t);
  let v = (0.317398726 + 4.22806245e-5 * t + 4.20481691e-8 * t * t) / (1.0 - 2.89741816e-5 * t + 1.61456053e-7 * t * t);
  let x = 3.0 * u / (2.0 * u - 8.0 * v + 4.0);
  let y = 2.0 * v / (2.0 * u - 8.0 * v + 4.0);
  let c = vec3f(x / y, 1.0, (1.0 - x - y) / y);
  let rgb = max(vec3f(dot(c, vec3f(3.2406, -1.5372, -0.4986)), dot(c, vec3f(-0.9689, 1.8758, 0.0415)), dot(c, vec3f(0.0557, -0.2040, 1.0570))), vec3f(0.0));
  return rgb / max(max(rgb.r, rgb.g), max(rgb.b, 1e-6));
}
/// A smooth run of colours as t goes round once: middle + reach * cos(2 pi (times * t + start)); whole 'times' loop. (S)
fn palette(t: f32, middle: vec3f, reach: vec3f, times: vec3f, start: vec3f) -> vec3f {
  return middle + reach * cos(6.2831853 * (times * t + start));
}
/// A colour's brightness as the eye weighs it. (S)
fn brightness(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`;

function read(text: string): LibraryFunction[] {
  const out: LibraryFunction[] = [];
  let group = "";
  for (const part of text.split(/\n(?=\/\/[!/-] )/)) {
    const [first = "", ...rest] = part.trim().split("\n");
    if (first.startsWith("//! ")) group = first.slice(4);
    const found = /^fn (\w+)(\([^{]*?\) -> [\w<>]+)/.exec(rest.join("\n"));
    if (/^\/\/[/-] /.test(first) && found) out.push({ name: found[1]!, group, signature: found[2]!, about: first.slice(4).replace(/ \(S\)$/, ""), source: rest.join("\n"), uses: [], inner: first.startsWith("//- ") });
  }
  const names = new Set(out.map((f) => f.name));
  for (const f of out) f.uses = [...new Set(f.source.match(/[A-Za-z_]\w*/g))].filter((w) => w !== f.name && names.has(w));
  return out;
}

/** Every function of the library, by group. */
export const LIBRARY: LibraryFunction[] = read(TEXT);
