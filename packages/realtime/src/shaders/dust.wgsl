// Dust in a beam, on the GPU: each mote moves by the room's drift, slow shared eddies,
// its own settling and wandering; it gets the beam's light where it is (soft-edged, shadowed by the knob and the door's frame, worked out
// from the lamp's size), flakes flash as they turn, lint is a bent thread; each is drawn as the lens shows it (a disc of the circle of
// confusion, uneven, its core off its middle) and hidden by what stands in front. The finest dust gives the light a faint body (the haze).
// Millimetres, from the keyhole's middle, Z up.

struct Dust {
    eye: vec4<f32>,      // w: focal length (mm)
    right: vec4<f32>,    // w: f-number
    up: vec4<f32>,       // w: focus distance along the axis (mm)
    fwd: vec4<f32>,      // w: pixels per unit of tangent (focal / 36 x width)
    lamp: vec4<f32>,     // w: the lamp's size
    dir: vec4<f32>,      // w: its distance to the aim
    across: vec4<f32>,   // w: the band's half width
    along: vec4<f32>,    // w: the edges' softness
    light: vec4<f32>,    // irradiance at the aim, fill, fill_light, level
    look: vec4<f32>,     // soft_help, glint, glint width (degrees), wander amplitude
    drift: vec4<f32>,    // the room's drift (mm/s); w: walk step (s)
    shapes: vec4<f32>,   // knob x, knob z, casing x0, casing x1
    shapes2: vec4<f32>,  // casing front y, knob depth, profile entries, 0
    size: vec4<u32>,     // width, height, motes, sub-samples a frame
    time: vec4<f32>,     // frame, frame time (s), haze level, 0
    haze: vec4<u32>,     // cells across, down, steps, pixels a cell
    haze2: vec4<f32>,    // near, far (mm), depth fade from, over
}

struct Mote {
    p0: vec4<f32>,       // w: size (mm)
    n: vec4<f32>,        // its face's normal; w: level (the near ones' own)
    axis: vec4<f32>,     // w: spin
    a: vec4<f32>,        // albedo, tilt, long, fall
    ph: vec4<f32>,
    b: vec4<f32>,        // bend x, bend y, oval, top
    kind: vec4<f32>,     // fibre, flake, 0, 0
    freq: array<vec4<f32>, 3>,
    wph: array<vec4<f32>, 3>,
}

struct Instance {
    at: vec4<f32>,       // x, y (pixels), R, depth (mm)
    v: vec4<f32>,        // beam, fill, oval, tilt
    ph: vec4<f32>,
    more: vec4<f32>,     // hidden by depth (1/0), drawn (1/0), 0, 0
}

@group(0) @binding(0) var<uniform> U: Dust;
@group(0) @binding(1) var<storage, read> motes: array<Mote>;
@group(0) @binding(2) var<storage, read> air: array<vec4<f32>>;      // 7 eddies: K (xyz), W; A (xyz), Q
@group(0) @binding(3) var<storage, read> profile: array<f32>;        // the knob's radius against its depth
@group(0) @binding(4) var<storage, read_write> instances: array<Instance>;

fn in_knob(p: vec3<f32>) -> bool {
    if (!(p.y < 0.0 && p.y > -U.shapes2.y)) {
        return false;
    }
    let n = f32(U.shapes2.z);
    let x = clamp(-p.y / U.shapes2.y * (n - 1.0), 0.0, n - 1.0);
    let i = u32(floor(x));
    let r = mix(profile[i], profile[min(i + 1u, u32(n) - 1u)], x - floor(x));
    let dx = p.x - U.shapes.x;
    let dz = p.z - U.shapes.y;
    return dx * dx + dz * dz < r * r;
}

// the beam's light at a place, past the knob and the door's frame
fn lit(p: vec3<f32>) -> f32 {
    let v = p - U.lamp.xyz;
    let s = dot(v, U.dir.xyz);
    let a = dot(v, U.across.xyz) * U.dir.w / s;
    let t = clamp((U.across.w - abs(a)) / U.along.w + 0.5, 0.0, 1.0);
    var e = U.light.x * U.dir.w * U.dir.w / dot(v, v) * t * t * (3.0 - 2.0 * t);
    if (e <= 1e-4) {
        return e;
    }
    var free = 0.0;
    for (var i = 0u; i < 9u; i++) {
        let l = U.lamp.xyz + U.lamp.w * ((f32(i % 3u) + 0.5) / 3.0 - 0.5) * U.across.xyz + U.lamp.w * ((f32(i / 3u) + 0.5) / 3.0 - 0.5) * U.along.xyz;
        let d = normalize(l - p);
        var stop = false;
        let x1 = max((-40.0 - p.x) / d.x, 0.0);
        let x2 = max((40.0 - p.x) / d.x, 0.0);
        let lo = min(x1, x2);
        let hi = max(x1, x2);
        if (hi > lo) {
            for (var g = 0u; g < 60u && !stop; g++) {
                let k = 1.0 - f32(g) / 59.0;
                stop = in_knob(p + (lo + (hi - lo) * k) * d);
            }
        }
        for (var c = 0u; c < 2u && !stop; c++) {
            let X = select(U.shapes.w, U.shapes.z + 1.0, c == 0u);
            let u = (X - p.x) / d.x;
            stop = u > 0.0 && p.y + u * d.y > U.shapes2.x;
        }
        if (!stop) {
            free += 1.0;
        }
    }
    return e * free / 9.0;
}

// where a mote is at walk step i: the room's drift and the eddies integrated step by step from the start, plus its own
// wandering at that moment
fn walk(m: Mote, i: u32) -> vec3<f32> {
    var p = m.p0.xyz;
    let dt = U.drift.w;
    for (var k = 0u; k < i; k++) {
        let t = f32(k) * dt;
        var v = U.drift.xyz;
        for (var e = 0u; e < 7u; e++) {
            let ka = air[e * 2u];
            let aa = air[e * 2u + 1u];
            v += cos(dot(p, ka.xyz) + ka.w * t + aa.w) * aa.xyz;
        }
        v.z -= m.a.w;
        p += v * dt;
    }
    let t = f32(i) * dt;
    var off = vec3<f32>(0.0);
    for (var r = 0u; r < 3u; r++) {
        let f = m.freq[r].xyz;
        let w = m.wph[r].xyz;
        off += U.look.w / f * (sin(f * t + w) - sin(w));
    }
    return p + off;
}

fn turned(m: Mote, t: f32) -> vec3<f32> {
    let a = m.axis.w * t + 0.4 * sin(0.9 * t + m.ph.x);
    let x = m.axis.xyz;
    let n = m.n.xyz;
    return n * cos(a) + cross(x, n) * sin(a) + x * dot(x, n) * (1.0 - cos(a));
}

fn project(p: vec3<f32>) -> vec3<f32> {
    let v = p - U.eye.xyz;
    let z = dot(v, U.fwd.xyz);
    let w = f32(U.size.x);
    let h = f32(U.size.y);
    return vec3<f32>(w * 0.5 + U.fwd.w * dot(v, U.right.xyz) / z, h * 0.5 - U.fwd.w * dot(v, U.up.xyz) / z, z);
}

// One thread a mote and a moment of the shutter: up to nine instances (a thread of lint is nine soft spots)
@compute @workgroup_size(64)
fn motes_at(@builtin(global_invocation_id) id: vec3<u32>) {
    let sub = U.size.w;
    if (id.x >= U.size.z * sub) {
        return;
    }
    let mi = id.x / sub;
    let j = id.x % sub;
    let m = motes[mi];
    let i = u32(U.time.x) * 2u * sub + j;
    let t = f32(i) * U.drift.w;
    let p = walk(m, i);
    let base = id.x * 9u;
    for (var k = 0u; k < 9u; k++) {
        instances[base + k].more = vec4<f32>(0.0);
    }
    let pr = project(p);
    let z = pr.z;
    let w = f32(U.size.x);
    let h = f32(U.size.y);
    let f = U.fwd.w;
    var ok = z > 120.0 && (p.y < -0.4 || p.x > U.shapes.w + 1.0) && !(p.x > U.shapes.z && p.x < U.shapes.w && p.y > U.shapes2.x && p.y < 120.0) && !in_knob(p);
    let A = U.eye.w / U.right.w;
    let D = U.up.w;
    let blur = A * abs(z - D) / z * f / (D - U.eye.w) / 2.0;
    ok = ok && pr.x > -blur - 9.0 && pr.x < w + blur + 9.0 && pr.y > -blur - 9.0 && pr.y < h + blur + 9.0;
    if (!ok) {
        return;
    }
    let E = lit(p);
    let n = turned(m, t);
    let l = normalize(U.lamp.xyz - p);
    let e = normalize(U.eye.xyz - p);
    let hv = normalize(l + e);
    let flat = abs(dot(n, l));
    let ang = degrees(acos(clamp(abs(dot(n, hv)), 0.0, 1.0)));
    let flake = m.kind.y > 0.5;
    let shine = select(1.0 + 0.25 * sin(m.axis.w * t * 0.7 + m.ph.w), 0.30 + 0.9 * flat, flake);
    let flash = select(0.0, U.look.y * exp(-pow(ang / U.look.z, 2.0)), flake);
    let dp = m.p0.w * f / z;
    let R = sqrt(blur * blur + dp * dp / 4.0 + 0.62 * 0.62);
    let flux = m.a.x / 3.14159265 * 3.14159265 / 4.0 * dp * dp * U.light.w;
    let area = 3.14159265 * R * R;
    let spread = pow(area, U.look.x - 1.0);
    var b = flux * E * spread;
    var g = flux * shine * U.light.y * U.light.z * spread;
    let b0 = b * shine;
    let b1 = b * flash;
    b = b0 / (1.0 + b0 / m.b.w) + b1 / (1.0 + b1 / 0.5);
    if (m.n.w > 0.0) {
        b = 0.0;
        g = m.n.w;
    }
    if (b < 1.5e-4 && g < 1.5e-4) {
        return;
    }
    let hide = select(0.0, 1.0, z >= D - 140.0);
    let val = vec2<f32>(b, g) / f32(sub);
    if (m.kind.x > 0.5) {
        let ln = m.a.z;
        for (var k = 0u; k < 9u; k++) {
            let a = f32(k) / 8.0;
            let q = p + n * ln * (a - 0.5) + m.axis.xyz * ln * m.b.x * (4.0 * a * (1.0 - a));
            let qp = project(q);
            instances[base + k] = Instance(vec4<f32>(qp.xy, R, z), vec4<f32>(val / 4.5, 1.0, 0.0), m.ph, vec4<f32>(hide, 1.0, 0.0, 0.0));
        }
    } else {
        instances[base] = Instance(vec4<f32>(pr.xy, R, z), vec4<f32>(val, m.b.z, m.a.y + m.axis.w * t * 0.3), m.ph, vec4<f32>(hide, 1.0, 0.0, 0.0));
    }
}

// ---- the fine haze: the beam's light along each ray through a coarse grid of the frame, worked out once (the camera and lamp hold),
// then its uneven slow body each frame
@group(0) @binding(5) var<storage, read> depth_mm: array<f32>;
@group(0) @binding(6) var<storage, read> haze_jitter: array<f32>;
@group(0) @binding(7) var<storage, read_write> haze_e: array<f32>;
@group(0) @binding(8) var<storage, read> haze_air: array<vec4<f32>>;  // 12 waves: [K, Q], [W, 0, 0, 0]
@group(0) @binding(9) var haze_out: texture_storage_2d<rgba16float, write>;

fn haze_ray(i: u32, j: u32) -> vec3<f32> {
    let gw = f32(U.haze.x);
    let gh = f32(U.haze.y);
    let k = 36.0 / U.eye.w;
    let x = ((f32(i) + 0.5) / gw - 0.5) * k;
    let y = (0.5 - (f32(j) + 0.5) / gh) * k * f32(U.size.y) / f32(U.size.x);
    return U.fwd.xyz + x * U.right.xyz + y * U.up.xyz;
}

fn haze_far(i: u32, j: u32) -> f32 {
    let n = U.haze.w;
    let px = min(n / 2u + i * n, U.size.x - 1u);
    let py = min(n / 2u + j * n, U.size.y - 1u);
    return min(depth_mm[py * U.size.x + px], U.haze2.y);
}

@compute @workgroup_size(64)
fn haze_light(@builtin(global_invocation_id) id: vec3<u32>) {
    let cells = U.haze.x * U.haze.y;
    if (id.x >= cells * U.haze.z) {
        return;
    }
    let c = id.x / U.haze.z;
    let s = id.x % U.haze.z;
    let i = c % U.haze.x;
    let j = c / U.haze.x;
    let z0 = U.haze2.x;
    let z1 = haze_far(i, j);
    let q = (f32(s) + haze_jitter[c]) / f32(U.haze.z);
    let z = z0 + (z1 - z0) * q;
    let p = U.eye.xyz + z * haze_ray(i, j);
    haze_e[id.x] = lit(p) * (z1 - z0) / f32(U.haze.z);
}

@compute @workgroup_size(8, 8)
fn haze_at(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= U.haze.x || id.y >= U.haze.y) {
        return;
    }
    let c = id.y * U.haze.x + id.x;
    let z0 = U.haze2.x;
    let z1 = haze_far(id.x, id.y);
    let ray = haze_ray(id.x, id.y);
    let t = U.time.y;
    var g = 0.0;
    for (var s = 0u; s < U.haze.z; s++) {
        let q = (f32(s) + haze_jitter[c]) / f32(U.haze.z);
        let p = U.eye.xyz + (z0 + (z1 - z0) * q) * ray;
        var n = 0.0;
        for (var k = 0u; k < 12u; k++) {
            let a = haze_air[k * 2u];
            let b = haze_air[k * 2u + 1u];
            n += sin(dot(p - U.drift.xyz * t, a.xyz) + a.w + b.x * t);
        }
        n /= sqrt(12.0);
        g += haze_e[c * U.haze.z + s] * max(0.55 + 0.45 * n, 0.05);
    }
    textureStore(haze_out, vec2<i32>(id.xy), vec4<f32>(g * U.time.z * 1e-6, 0.0, 0.0, 0.0));
}
