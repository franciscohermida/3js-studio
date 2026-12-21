// Steam drawn from a volume: what each group of lamps gives it, scattered toward the lens, and what it hides. A film's renderer draws its
// millions of droplets as points; here the same droplets, spread over the volume's cells, are summed along each pixel's ray, which is the
// same sum: a droplet's share of a pixel at depth z is 1 / z² of its light over the pixel's area, z² / (foc w)², so a pixel holds
// level x ∫ density x light dz. Its light comes from a cache of the lamps (4 cm cells, past the door, its boards and its frame, toward the
// lens), its image in the water is moved by the ripples, and what stands in front hides it. volume_core.wgsl (prepended) reads the density.
//
// Lamps: 4 vec4 each, the settings' row: [group, x, y, z], [width, height, aim x, aim y], [aim z, level, forward share, stopped by the door],
// [softening, beam, 0, 0]. Boards: [group, y, x0, x1], [z0, z1, 0, 0]. Solids: [centre, cos], [half sizes, sin] (the door's boxes, turned
// about the vertical).

struct Shot {
    eye: vec4<f32>,
    fwd: vec4<f32>,
    right: vec4<f32>,
    up: vec4<f32>,
    cam: vec4<f32>,        // focal over film width, lens shift x, y, step (m)
    size: vec4<u32>,       // width, height, lamps, boards
    look: vec4<f32>,       // forward lobe, how open the door is (0 to 1), time (s), level
    water: vec4<f32>,      // reflection, its blur, its ripple, seed
    light: vec4<u32>,      // light cells along x, y, z; solids
    light_at: vec4<f32>,   // the light cells' corner, and their size
    volume_box: vec4<f32>, // the volume's far corner (its near corner is light_at's? no: box_lo)
    box_lo: vec4<f32>,     // the volume's near corner; w: the frame (for noise)
    near: vec4<f32>,       // what hides near the lens: from, to (m along the axis); behind (y past which the door hides); unused
    split: vec4<u32>,      // the lamps' light worked out in this many frames (a share of its cells each), and which share this frame is
    scene: vec4<f32>,      // lit by a scene's lamps (lamps.ts' table, binding 10): its lamp rows, first occluder row, occluders, phase g; rows 0: the shot's own lamps
    point: vec4<f32>,      // and a point light's place (a sphere light: the fog's), w its shadow mask
    point_i: vec4<f32>,    // its intensity (W/sr, rgb)
}

@group(0) @binding(0) var<uniform> S: Shot;
@group(0) @binding(1) var<uniform> V: VolumeGrid;
@group(0) @binding(2) var<storage, read> volume_data: array<u32>;
@group(0) @binding(3) var<storage, read> lamps: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> boards: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> solids: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> light_a: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> light_b: array<vec4<f32>>;
@group(0) @binding(8) var out_tex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var<storage, read_write> light_raw: array<vec4<f32>>;
@group(0) @binding(10) var tab: texture_2d<f32>;

fn volume_word(i: u32) -> u32 {
    return volume_data[i];
}

fn sstep(a: f32, b: f32, x: f32) -> f32 {
    let t = clamp((x - a) / (b - a), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

// smooth value noise from a hash
fn fhash(i: i32, j: i32, k: i32, s: i32) -> f32 {
    var h = (bitcast<u32>(i) * 0x8da6b343u) ^ (bitcast<u32>(j) * 0xd8163841u) ^ (bitcast<u32>(k) * 0xcb1ab31fu) ^ (bitcast<u32>(s) * 0x9e3779b1u);
    h ^= h >> 15u;
    h *= 0x2c1b3c6du;
    h ^= h >> 12u;
    h *= 0x297a2d39u;
    h ^= h >> 15u;
    return f32(h & 0xffffffu) / 16777215.0 * 2.0 - 1.0;
}

fn vnoise(p: vec3<f32>, s: i32) -> f32 {
    let f = floor(p);
    let i = vec3<i32>(f);
    let w = p - f;
    let q = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
    let a = mix(mix(fhash(i.x, i.y, i.z, s), fhash(i.x + 1, i.y, i.z, s), q.x), mix(fhash(i.x, i.y + 1, i.z, s), fhash(i.x + 1, i.y + 1, i.z, s), q.x), q.y);
    let b = mix(mix(fhash(i.x, i.y, i.z + 1, s), fhash(i.x + 1, i.y, i.z + 1, s), q.x), mix(fhash(i.x, i.y + 1, i.z + 1, s), fhash(i.x + 1, i.y + 1, i.z + 1, s), q.x), q.y);
    return mix(a, b, q.z);
}

fn rnd(state: ptr<function, u32>) -> f32 {
    *state = *state * 747796405u + 2891336453u;
    var w = ((*state >> ((*state >> 28u) + 4u)) ^ *state) * 277803737u;
    w = (w >> 22u) ^ w;
    return f32(w >> 8u) / 16777216.0;
}

// where along o + t d a solid starts and ends
fn solid_hit(s: u32, o_in: vec3<f32>, d_in: vec3<f32>) -> vec2<f32> {
    let a = solids[s * 2u];
    let b = solids[s * 2u + 1u];
    let cs = a.w;
    let sn = b.w;
    let od = o_in - a.xyz;
    let o = vec3<f32>(od.x * cs + od.y * sn, -od.x * sn + od.y * cs, od.z);
    let d = vec3<f32>(d_in.x * cs + d_in.y * sn, -d_in.x * sn + d_in.y * cs, d_in.z);
    var t0 = -1e30;
    var t1 = 1e30;
    for (var k = 0; k < 3; k++) {
        let dk = select(d[k], 1e-9, abs(d[k]) < 1e-9);
        let i = 1.0 / dk;
        let u = (-b[k] - o[k]) * i;
        let v = (b[k] - o[k]) * i;
        t0 = max(t0, min(u, v));
        t1 = min(t1, max(u, v));
    }
    return vec2<f32>(t0, t1);
}

// ---- the light, a cell a thread
fn light_index(i: u32, j: u32, k: u32) -> u32 {
    return (k * S.light.y + j) * S.light.x + i;
}

@compute @workgroup_size(4, 4, 4)
fn light_cache(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id >= S.light.xyz) || (id.z % max(S.split.x, 1u)) != S.split.y) {
        return;
    }
    let p = S.light_at.xyz + vec3<f32>(id) * S.light_at.w;
    var e = vec3<f32>(0.0);
    var rng = (id.x * 73856093u) ^ (id.y * 19349663u) ^ (id.z * 83492791u) ^ 0x9e3779b9u;
    let to_eye = normalize(S.eye.xyz - p);
    for (var l = 0u; l < S.size.z; l++) {
        let r0 = lamps[l * 4u];
        let r1 = lamps[l * 4u + 1u];
        let r2 = lamps[l * 4u + 2u];
        let r3 = lamps[l * 4u + 3u];
        let group = r0.x;
        let c = r0.yzw;
        let d = normalize(vec3<f32>(r1.z, r1.w, r2.x) - c);
        let side = normalize(vec3<f32>(d.y, -d.x, 1e-6));
        let n = 12u;
        var s = 0.0;
        for (var q = 0u; q < n; q++) {
            let u0 = (f32((q * 5u) % n) + rnd(&rng)) / f32(n) - 0.5;
            let a = c + side * (r1.x * u0) + vec3<f32>(0.0, 0.0, r1.y * ((f32(q) + rnd(&rng)) / f32(n) - 0.5));
            let v = p - a;
            let r = max(length(v), 1e-4);
            let u = v / r;
            var blocked = false;
            if (r2.w > 0.0) {
                for (var b = 0u; b < S.light.w; b++) {
                    let h = solid_hit(b, a, u);
                    if (h.x <= h.y && h.y > 0.01 && h.x < r - 0.02) {
                        blocked = true;
                        break;
                    }
                }
            }
            if (blocked) {
                continue;
            }
            for (var f = 0u; f < S.size.w; f++) {
                let b0 = boards[f * 2u];
                let b1 = boards[f * 2u + 1u];
                if (b0.x != group || (a.y - b0.y) * (p.y - b0.y) >= 0.0) {
                    continue;
                }
                let t = (b0.y - a.y) / (p.y - a.y);
                let x = a.x + (p.x - a.x) * t;
                let z = a.z + (p.z - a.z) * t;
                if (x > b0.z && x < b0.w && z > b1.x && z < b1.y) {
                    blocked = true;
                    break;
                }
            }
            if (blocked) {
                continue;
            }
            let co = dot(u, to_eye);
            let g = S.look.x;
            let lobe_f = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * co, 1.5);
            let lobe_s = (1.0 - 0.04) / pow(1.0 + 0.04 - 0.4 * co, 1.5);
            let ph = r2.z * lobe_f + (1.0 - r2.z) * lobe_s;
            var beam = 1.0;
            if (r3.y > 0.0) {
                beam = pow(max(dot(u, d), 0.0), r3.y);
            }
            s += beam / (r * r + r3.x * r3.x) * ph;
        }
        // behind the door the lamps show only in the beam that goes out through the opening, and as far as the door is open
        var past = 1.0;
        if (group == 0.0 && c.y > 0.5 && p.y > 0.0) {
            let t = c.y / max(c.y - p.y, 0.05);
            let x = c.x + (p.x - c.x) * t;
            let z = c.z + (p.z - c.z) * t;
            let inside = sstep(0.46, 0.38, abs(x)) * sstep(2.1, 1.95, z);
            let w = sstep(0.02, 0.12, p.y);
            past = (1.0 - w) + w * inside * S.look.y;
        }
        let add = past * r2.y * s / f32(n);
        if (group == 0.0) {
            e.x += add;
        } else if (group == 1.0) {
            e.y += add;
        } else {
            e.z += add;
        }
    }
    light_raw[light_index(id.x, id.y, id.z)] = vec4<f32>(e, 0.0);
}

// ---- the light from a scene's lamps (lamps.ts' table, as the water reads them), a cell a thread: what each lamp sends to the cell
// (L·A·cosθ·((1 − s) + s(n + 1)cosⁿθ) over d², stopped by the table's occluders for its shadow mask, as on the water), scattered
// toward the eye by Henyey-Greenstein's phase. Lamps that light no diffuse (Affect Diffuse 0) don't light the steam.
@compute @workgroup_size(4, 4, 4)
fn light_scene(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id >= S.light.xyz) || (id.z % max(S.split.x, 1u)) != S.split.y) {
        return;
    }
    let p = S.light_at.xyz + vec3<f32>(id) * S.light_at.w;
    let to_eye = normalize(S.eye.xyz - p);
    let g = S.scene.w;
    var e = vec3<f32>(0.0);
    let rows = i32(S.scene.x);
    for (var r = 0; r < rows; r++) {
        let c4 = fl_row(tab, r, 4);
        let c5 = fl_row(tab, r, 5);
        if (c5.z <= 0.0 || max(c4.x, max(c4.y, c4.z)) <= 0.0) { continue; }
        let b = fl_sent(tab, r, p, vec2<f32>(0.0));
        if (b.w <= 0.0) { continue; }
        let vis = 1.0 - fl_blocked(tab, p - b.xyz, b.xyz, i32(S.scene.y), i32(S.scene.z), u32(c5.x), false);
        if (vis <= 0.0) { continue; }
        let co = dot(normalize(b.xyz), to_eye);
        let hg = (1.0 - g * g) / (12.566371 * pow(max(1.0 + g * g - 2.0 * g * co, 1e-4), 1.5));
        e += c4.xyz * (b.w * vis * hg);
    }
    if (max(S.point_i.x, max(S.point_i.y, S.point_i.z)) > 0.0) {
        let v = p - S.point.xyz;
        let d2 = max(dot(v, v), 1e-4);
        let vis = 1.0 - fl_blocked(tab, S.point.xyz, v, i32(S.scene.y), i32(S.scene.z), u32(S.point.w), false);
        let co = dot(v * inverseSqrt(d2), to_eye);
        let hg = (1.0 - g * g) / (12.566371 * pow(max(1.0 + g * g - 2.0 * g * co, 1e-4), 1.5));
        e += S.point_i.xyz * vis * hg / d2;
    }
    light_raw[light_index(id.x, id.y, id.z)] = vec4<f32>(e, 0.0);
}

// the few rays each place got, smoothed over its neighbours (twice: what was worked out to b, b to a, which the drawing reads)
fn smooth_from(src: u32, i: u32, j: u32, k: u32) -> vec3<f32> {
    let n = S.light.xyz;
    let at = vec3<u32>(i, j, k);
    var sum = vec3<f32>(0.0);
    for (var a = 0u; a < 3u; a++) {
        var hi = at;
        hi[a] = min(at[a] + 1u, n[a] - 1u);
        var lo = at;
        lo[a] = select(at[a] - 1u, 0u, at[a] == 0u);
        if (src == 0u) {
            sum += light_raw[light_index(hi.x, hi.y, hi.z)].xyz + light_raw[light_index(lo.x, lo.y, lo.z)].xyz;
        } else {
            sum += light_b[light_index(hi.x, hi.y, hi.z)].xyz + light_b[light_index(lo.x, lo.y, lo.z)].xyz;
        }
    }
    let c = select(light_b[light_index(i, j, k)].xyz, light_raw[light_index(i, j, k)].xyz, src == 0u);
    return 0.28 * c + 0.12 * sum;
}

@compute @workgroup_size(4, 4, 4)
fn smooth_ab(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id >= S.light.xyz)) {
        return;
    }
    light_b[light_index(id.x, id.y, id.z)] = vec4<f32>(smooth_from(0u, id.x, id.y, id.z), 0.0);
}

@compute @workgroup_size(4, 4, 4)
fn smooth_ba(@builtin(global_invocation_id) id: vec3<u32>) {
    if (any(id >= S.light.xyz)) {
        return;
    }
    light_a[light_index(id.x, id.y, id.z)] = vec4<f32>(smooth_from(1u, id.x, id.y, id.z), 0.0);
}

fn lit(p: vec3<f32>) -> vec3<f32> {
    let n = vec3<f32>(S.light.xyz);
    let c = clamp((p - S.light_at.xyz) / S.light_at.w, vec3<f32>(0.0), n - vec3<f32>(1.001));
    let i = vec3<u32>(c);
    let f = c - vec3<f32>(i);
    let a = mix(mix(light_a[light_index(i.x, i.y, i.z)].xyz, light_a[light_index(i.x + 1u, i.y, i.z)].xyz, f.x),
        mix(light_a[light_index(i.x, i.y + 1u, i.z)].xyz, light_a[light_index(i.x + 1u, i.y + 1u, i.z)].xyz, f.x), f.y);
    let b = mix(mix(light_a[light_index(i.x, i.y, i.z + 1u)].xyz, light_a[light_index(i.x + 1u, i.y, i.z + 1u)].xyz, f.x),
        mix(light_a[light_index(i.x, i.y + 1u, i.z + 1u)].xyz, light_a[light_index(i.x + 1u, i.y + 1u, i.z + 1u)].xyz, f.x), f.y);
    return mix(a, b, f.z);
}

// ---- the march
// The first place along o + t v (t from t0 to t1) where a solid starts, or t1
fn solids_along(o: vec3<f32>, v: vec3<f32>, t1: f32) -> f32 {
    var best = t1;
    for (var b = 0u; b < S.light.w; b++) {
        let h = solid_hit(b, o, v);
        if (h.x <= h.y && h.y > 0.0) {
            best = min(best, max(h.x, 0.0));
        }
    }
    return best;
}

// The box a ray crosses
fn box_span(o: vec3<f32>, v: vec3<f32>, lo: vec3<f32>, hi: vec3<f32>) -> vec2<f32> {
    let inv = 1.0 / select(v, vec3<f32>(1e-9), abs(v) < vec3<f32>(1e-9));
    let a = (lo - o) * inv;
    let b = (hi - o) * inv;
    let n = min(a, b);
    let f = max(a, b);
    return vec2<f32>(max(max(n.x, n.y), n.z), min(min(f.x, f.y), f.z));
}

struct Sum {
    e: vec3<f32>,
    s: f32,
}

// Along p(t) = o + v t from t0 to t1, steps of h from a lattice offset by `jit`: the density times the light, and the density. Empty tiles
// are crossed in one go. `stop`: past it (and behind the door's plane) the door hides the steam
fn march(o: vec3<f32>, v: vec3<f32>, t0_in: f32, t1: f32, h: f32, jit: f32, stop: f32, weight: f32) -> Sum {
    var out = Sum(vec3<f32>(0.0), 0.0);
    let og = grid_point(V, o);
    let vg = grid_vector(V, v);
    let inv = 1.0 / select(vg, vec3<f32>(1e-9), abs(vg) < vec3<f32>(1e-9));
    var k = ceil(t0_in / h - jit);
    for (var guard = 0u; guard < 6000u; guard++) {
        let t = (k + jit) * h;
        if (t >= t1) {
            break;
        }
        let q = og + vg * t;
        let tile = floor((q - vec3<f32>(0.5)) / 8.0);
        var bound = 0.0;
        if (all(tile >= vec3<f32>(0.0))) {
            bound = grid_bound(V, vec3<u32>(tile));
        }
        if (bound <= 0.0) {
            // to the tile's far side, then the next step of the lattice
            let lo = tile * 8.0 + vec3<f32>(0.5);
            let a = (lo - og) * inv;
            let b = (lo + vec3<f32>(8.0) - og) * inv;
            let leave = min(min(max(a.x, b.x), max(a.y, b.y)), max(a.z, b.z));
            k = max(k + 1.0, ceil(leave / h - jit));
            continue;
        }
        let p = o + v * t;
        let hidden = t > stop && p.y > S.near.z;
        if (!hidden) {
            let d = grid_density(V, q);
            if (d > 0.0) {
                let w = d * h * weight * sstep(S.near.x, S.near.y, dot(p - S.eye.xyz, S.fwd.xyz));
                // Lit by a scene's lamps, the light scattered here is dimmed by the steam before it on the ray (with the shot's own lamps it is summed
                // whole, as its droplets drawn as points are).
                let seen = select(1.0, exp(-out.s), S.scene.x > 0.0);
                out.e += lit(p) * w * seen;
                out.s += w;
            }
        }
        k += 1.0;
    }
    return out;
}

fn ign(px: vec2<f32>, frame: f32) -> f32 {
    let p = px + 5.588238 * (frame % 64.0);
    return fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y));
}

@compute @workgroup_size(8, 8)
fn draw(@builtin(global_invocation_id) id: vec3<u32>) {
    let w = f32(S.size.x);
    let hgt = f32(S.size.y);
    if (id.x >= S.size.x || id.y >= S.size.y) {
        return;
    }
    // the projection, undone: a ray per pixel whose t is the depth along the lens's axis
    let foc = S.cam.x;
    let ax = ((f32(id.x) + 0.5 - w * 0.5) / w - S.cam.y) / foc;
    let ay = ((hgt * 0.5 - f32(id.y) - 0.5) / w - S.cam.z) / foc;
    let dir = S.fwd.xyz + S.right.xyz * ax + S.up.xyz * ay;
    let eye = S.eye.xyz;
    let h = S.cam.w;
    let jit = ign(vec2<f32>(id.xy), S.box_lo.w);
    let lo = S.box_lo.xyz;
    let hi = S.volume_box.xyz;
    var total = Sum(vec3<f32>(0.0), 0.0);
    let span = box_span(eye, dir, lo, hi);
    let stop = solids_along(eye, dir, 1e9);
    // to the water, or out of the box
    var t_water = 1e9;
    if (dir.z < 0.0) {
        t_water = -eye.z / dir.z;
    }
    let a0 = max(span.x, 0.3);
    let a1 = min(span.y, t_water);
    if (a1 > a0) {
        total = march(eye, dir, a0, a1, h, jit, stop, S.look.w);
    }
    // its image in the water: each droplet moved (up by twice its lean times how far it is, along by 0.3 of its
    // height times its lean), which keeps the image on a straight line from where the ray meets the water
    if (S.water.x > 0.0 && t_water < 1e8 && t_water < stop) {
        let a = eye + dir * t_water;
        let d = normalize(a - eye);
        let fres = 0.02 + 0.98 * pow(clamp(1.0 + d.z, 0.0, 1.0), 5.0);
        var rng = id.x * 1973u + id.y * 9277u + u32(S.box_lo.w) * 26699u;
        let g = (rnd(&rng) + rnd(&rng) + rnd(&rng) + rnd(&rng) - 2.0) * 1.732;
        let tm = S.look.z;
        let lean = S.water.z * vnoise(vec3<f32>(a.x * 14.0, a.y * 22.0 - tm * 2.0, tm * 0.8), i32(S.water.w) + 70) + S.water.y * g;
        let flat = length(dir.xy);
        let v = vec3<f32>(dir.x + 0.3 * dir.z * lean, dir.y, -dir.z + 2.0 * lean * flat);
        let rs = box_span(a, v, lo, hi);
        let rstop = solids_along(a, v, 1e9);
        let b0 = max(rs.x, 0.0);
        let b1 = rs.y;
        if (b1 > b0) {
            let refl = march(a, v, b0, b1, h * 1.5, jit, rstop, S.look.w * fres * S.water.x);
            total.e += refl.e;
        }
    }
    textureStore(out_tex, vec2<i32>(id.xy), vec4<f32>(total.e, total.s));
}
