// A low mist, drawn from a volume: lit by one slanted lamp behind
// four flags (a band with soft straight edges, past the door's boxes, thrown toward the lens) and a dim fill from everywhere, hidden by
// what the render's depth says stands in front, with its image in the water moved by ripples. Out, for
// each pixel: the beam's light, the fill's, the depth the mist lies at (times the fill's weight, for the lens's blur after), and the share
// that hides what is behind. volume_core.wgsl (prepended) reads the density, which already holds its level.

struct Shot {
    eye: vec4<f32>,
    fwd: vec4<f32>,
    right: vec4<f32>,
    up: vec4<f32>,
    cam: vec4<f32>,        // focal over film width, shift x, shift y, step (m)
    size: vec4<u32>,       // width, height, solids, depth map (1 if there is one)
    beam_pos: vec4<f32>,   // the lamp, and what it gives a surface facing it at its distance
    beam_r: vec4<f32>,     // across, and the band's half width at the aim
    beam_u: vec4<f32>,     // along, and the half length
    beam_b: vec4<f32>,     // back (away from where it shines), and its distance to the aim
    beam_more: vec4<f32>,  // the lamp's size, the edges' softness, the forward lobe, its share
    water: vec4<f32>,      // reflection, its blur, its ripple, seed
    lens: vec4<f32>,       // time (s), unused, unused, unused
    box_lo: vec4<f32>,     // the volume's near corner; w: the frame
    box_hi: vec4<f32>,     // the volume's far corner; w: past which y the door's boxes hide
    near: vec4<f32>,       // the fade near the lens: from, to (m along the axis); slack behind the depth (m); unused
}

@group(0) @binding(0) var<uniform> S: Shot;
@group(0) @binding(1) var<uniform> V: VolumeGrid;
@group(0) @binding(2) var<storage, read> volume_data: array<u32>;
@group(0) @binding(3) var<storage, read> solids: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> depth_map: array<f32>;
@group(0) @binding(5) var out_tex: texture_storage_2d<rgba16float, write>;

fn volume_word(i: u32) -> u32 {
    return volume_data[i];
}

fn sstep(a: f32, b: f32, x: f32) -> f32 {
    let t = clamp((x - a) / (b - a), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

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

// whether a solid stands on the segment from o to o + d
fn hid(o: vec3<f32>, d: vec3<f32>) -> bool {
    for (var s = 0u; s < S.size.z; s++) {
        let h = solid_hit(s, o, d);
        if (h.x <= h.y && h.y > 0.0 && h.x < 0.999) {
            return true;
        }
    }
    return false;
}

// the beam's light at a place, as a surface facing the lamp would get it (Beam::at)
fn beam_at(p: vec3<f32>) -> f32 {
    let v = p - S.beam_pos.xyz;
    let dep = -dot(v, S.beam_b.xyz);
    if (dep <= 0.0) {
        return 0.0;
    }
    let k = S.beam_b.w / dep;
    let soft = S.beam_more.y;
    let a = clamp((S.beam_r.w - abs(dot(v, S.beam_r.xyz) * k)) / soft + 0.5, 0.0, 1.0);
    let b = clamp((S.beam_u.w - abs(dot(v, S.beam_u.xyz) * k)) / soft + 0.5, 0.0, 1.0);
    return S.beam_pos.w * S.beam_b.w * S.beam_b.w / dot(v, v) * a * a * (3.0 - 2.0 * a) * b * b * (3.0 - 2.0 * b);
}

fn box_span(o: vec3<f32>, v: vec3<f32>, lo: vec3<f32>, hi: vec3<f32>) -> vec2<f32> {
    let inv = 1.0 / select(v, vec3<f32>(1e-9), abs(v) < vec3<f32>(1e-9));
    let a = (lo - o) * inv;
    let b = (hi - o) * inv;
    let n = min(a, b);
    let f = max(a, b);
    return vec2<f32>(max(max(n.x, n.y), n.z), min(min(f.x, f.y), f.z));
}

struct Sum {
    v: vec4<f32>,
}

// Along p(t) = o + v t: the beam's light, the fill's weight, the depth the image lies at, and the solid share (when `direct`)
fn march(o: vec3<f32>, v: vec3<f32>, t0_in: f32, t1: f32, h: f32, jit: f32, weight: f32, direct: bool, blocked: bool, image_o: vec3<f32>, image_v: vec3<f32>, rng: ptr<function, u32>) -> vec4<f32> {
    var out = vec4<f32>(0.0);
    let og = grid_point(V, o);
    let vg = grid_vector(V, v);
    let inv = 1.0 / select(vg, vec3<f32>(1e-9), abs(vg) < vec3<f32>(1e-9));
    var k = ceil(t0_in / h - jit);
    let g = S.beam_more.z;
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
            let lo = tile * 8.0 + vec3<f32>(0.5);
            let a = (lo - og) * inv;
            let b = (lo + vec3<f32>(8.0) - og) * inv;
            let leave = min(min(max(a.x, b.x), max(a.y, b.y)), max(a.z, b.z));
            k = max(k + 1.0, ceil(leave / h - jit));
            continue;
        }
        let d = grid_density(V, q);
        let p = o + v * t;
        // an image is hidden behind the door when the way down to the water or up from it to its droplet is blocked
        if (!direct && p.y > S.box_hi.w && (blocked || hid(o, p - o))) {
            k += 1.0;
            continue;
        }
        if (d > 0.0) {
            let ray = p - S.eye.xyz;
            let w = d * h * weight * sstep(S.near.x, S.near.y, dot(ray, S.fwd.xyz));
            var e = beam_at(p);
            if (e > 0.0) {
                let a = S.beam_pos.xyz + S.beam_r.xyz * (S.beam_more.x * (rnd(rng) - 0.5)) + S.beam_u.xyz * (S.beam_more.x * (rnd(rng) - 0.5));
                let l = p - a;
                if (p.y > S.box_hi.w && hid(a, l)) {
                    e = 0.0;
                } else {
                    let co = -dot(normalize(l), normalize(ray));
                    let lf = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * co, 1.5);
                    let ls = (1.0 - 0.04) / pow(1.0 + 0.04 - 0.4 * co, 1.5);
                    e *= S.beam_more.w * lf + (1.0 - S.beam_more.w) * ls;
                }
            }
            // the depth the droplet's image lies at, for the lens: the point itself, or where its image is on the ray
            let z = dot(image_o + image_v * t - S.eye.xyz, S.fwd.xyz);
            out += vec4<f32>(e * w / 12.566, w, w * z, select(0.0, w, direct));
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
    let foc = S.cam.x;
    let ax = ((f32(id.x) + 0.5 - w * 0.5) / w - S.cam.y) / foc;
    let ay = ((hgt * 0.5 - f32(id.y) - 0.5) / w - S.cam.z) / foc;
    let dir = S.fwd.xyz + S.right.xyz * ax + S.up.xyz * ay;
    let eye = S.eye.xyz;
    let h = S.cam.w;
    let jit = ign(vec2<f32>(id.xy), S.box_lo.w);
    var rng = id.x * 1973u + id.y * 9277u + u32(S.box_lo.w) * 26699u + 1u;
    let lo = S.box_lo.xyz;
    let hi = S.box_hi.xyz;
    let span = box_span(eye, dir, lo, hi);
    var t_water = 1e9;
    if (dir.z < 0.0) {
        t_water = -eye.z / dir.z;
    }
    // what stands in front: the render's own depth, else the door's boxes
    var stop = 1e9;
    if (S.size.w == 1u) {
        stop = depth_map[id.y * S.size.x + id.x] + S.near.z;
    }
    var total = vec4<f32>(0.0);
    let a0 = max(span.x, 0.2);
    let a1 = min(min(span.y, t_water), stop);
    if (a1 > a0) {
        total = march(eye, dir, a0, a1, h, jit, 1.0, true, false, eye, dir, &rng);
    }
    if (S.water.x > 0.0 && t_water < 1e8) {
        let a = eye + dir * t_water;
        let d = normalize(a - eye);
        let fres = 0.02 + 0.98 * pow(clamp(1.0 + d.z, 0.0, 1.0), 5.0);
        let g = (rnd(&rng) + rnd(&rng) + rnd(&rng) + rnd(&rng) - 2.0) * 1.732;
        let tm = S.lens.x;
        let seed = i32(S.water.w);
        let lean = S.water.z * (vnoise(vec3<f32>(a.x * 22.0, a.y * 30.0 - tm * 1.5, tm * 0.6), seed + 70) + 0.5 * vnoise(vec3<f32>(a.x * 60.0, a.y * 70.0 - tm * 3.0, tm), seed + 71)) + S.water.y * g;
        let flat = length(dir.xy);
        // the image's droplet: up by twice its lean times how far it is, along by 0.3 of that far times its lean
        let v = vec3<f32>(dir.x - 0.3 * flat * lean, dir.y, -dir.z + 2.0 * lean * flat);
        let rs = box_span(a, v, lo, hi);
        let b0 = max(rs.x, 0.0);
        let b1 = rs.y;
        if (b1 > b0) {
            // the image lies on the view ray: its depth is the view ray's at the same distance past the water
            let refl = march(a, v, b0, b1, h * 1.5, jit, fres * S.water.x, false, hid(eye, a - eye), a, dir, &rng);
            total += refl;
        }
    }
    textureStore(out_tex, vec2<i32>(id.xy), total);
}
