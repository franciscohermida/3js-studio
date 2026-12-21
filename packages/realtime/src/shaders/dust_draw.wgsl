// The motes as the lens shows them: a spot when in focus, else a soft uneven disc, longer than wide, a wandering outline,
// a core off its middle; hidden where the render's depth stands in front. Added up in a float target: beam's light (r), fill's (g). Then
// the layer: with the fine haze, coloured; the dust hides nothing (veil 1).

struct Draw {
    size: vec4<u32>,      // width, height, haze cells across, down
    beam: vec4<f32>,      // the beam's colour, amount
    fill: vec4<f32>,      // the fill's colour, haze depth fade from
    fade: vec4<f32>,      // haze depth fade over, beam brightening, fill brightening, 0
}

struct Instance {
    at: vec4<f32>,
    v: vec4<f32>,
    ph: vec4<f32>,
    more: vec4<f32>,
}

@group(0) @binding(0) var<uniform> U: Draw;
@group(0) @binding(1) var<storage, read> instances: array<Instance>;
@group(0) @binding(2) var<storage, read> depth_mm: array<f32>;

struct Out {
    @builtin(position) pos: vec4<f32>,
    @location(0) @interpolate(flat) i: u32,
}

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Out {
    let q = instances[i];
    var o: Out;
    o.i = i;
    if (q.more.y < 0.5) {
        o.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        return o;
    }
    let m = floor(q.at.z * 3.2 + 2.0);
    let x0 = floor(q.at.x) - m;
    let x1 = floor(q.at.x) + m + 2.0;
    let y0 = floor(q.at.y) - m;
    let y1 = floor(q.at.y) + m + 2.0;
    let c = array<vec2<f32>, 6>(vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0), vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0))[v];
    let px = vec2<f32>(mix(x0, x1, c.x), mix(y0, y1, c.y));
    let w = f32(U.size.x);
    let h = f32(U.size.y);
    o.pos = vec4<f32>(px.x / w * 2.0 - 1.0, 1.0 - px.y / h * 2.0, 0.0, 1.0);
    return o;
}

@fragment
fn fs(o: Out) -> @location(0) vec4<f32> {
    let q = instances[o.i];
    let R = q.at.z;
    let dx = o.pos.x - q.at.x;
    let dy = o.pos.y - q.at.y;
    var p: f32;
    if (R < 1.2) {
        p = exp(-(dx * dx + dy * dy) / (R * R * 0.9));
    } else {
        let own = clamp(14.0 / R, 0.3, 1.0);
        let ov = 1.0 - (1.0 - q.v.z) * own;
        let tilt = q.v.w;
        let u = dx * cos(tilt) + dy * sin(tilt);
        let v = dy * cos(tilt) - dx * sin(tilt);
        let a = atan2(v, u);
        let edge = 1.0 + own * (0.15 * sin(2.0 * a + q.ph.x) + 0.13 * sin(3.0 * a + q.ph.y) + 0.07 * sin(5.0 * a + q.ph.z));
        let so = sqrt(ov);
        let qq = length(vec2<f32>(u * so, v / so)) / (R * edge);
        let core = length(vec2<f32>(u * so / R - 0.3 * cos(q.ph.w), v / so / R - 0.3 * sin(q.ph.w)));
        p = 1.5 * (0.6 * exp(-2.0 * qq * qq) + 0.4 * exp(-3.2 * core * core)) * clamp((1.75 - qq) / 0.6, 0.0, 1.0);
    }
    if (q.more.x > 0.5) {
        let ix = u32(clamp(o.pos.x, 0.0, f32(U.size.x) - 1.0));
        let iy = u32(clamp(o.pos.y, 0.0, f32(U.size.y) - 1.0));
        let z = depth_mm[iy * U.size.x + ix];
        p *= clamp((z - q.at.w) / 1.5 + 0.5, 0.0, 1.0);
    }
    return vec4<f32>(p * q.v.x, p * q.v.y, 0.0, 0.0);
}

// ---- the layer
@group(0) @binding(3) var motes_tex: texture_2d<f32>;
@group(0) @binding(4) var haze_tex: texture_2d<f32>;
@group(0) @binding(5) var out_tex: texture_storage_2d<rgba16float, write>;

fn cubic(x: f32) -> vec4<f32> {
    // Catmull-Rom weights (a = -0.5), as PIL's bicubic
    let a = -0.5;
    let t = x;
    let w0 = ((a * (t + 1.0) - 5.0 * a) * (t + 1.0) + 8.0 * a) * (t + 1.0) - 4.0 * a;
    let w1 = ((a + 2.0) * t - (a + 3.0)) * t * t + 1.0;
    let w2 = ((a + 2.0) * (1.0 - t) - (a + 3.0)) * (1.0 - t) * (1.0 - t) + 1.0;
    let w3 = 1.0 - w0 - w1 - w2;
    return vec4<f32>(w0, w1, w2, w3);
}

fn haze_up(px: vec2<f32>) -> f32 {
    let gw = f32(U.size.z);
    let gh = f32(U.size.w);
    let s = vec2<f32>((px.x + 0.5) * gw / f32(U.size.x) - 0.5, (px.y + 0.5) * gh / f32(U.size.y) - 0.5);
    let b = floor(s);
    let f = s - b;
    let wx = cubic(f.x);
    let wy = cubic(f.y);
    var sum = 0.0;
    for (var j = 0; j < 4; j++) {
        for (var i = 0; i < 4; i++) {
            let c = clamp(vec2<i32>(b) + vec2<i32>(i - 1, j - 1), vec2<i32>(0), vec2<i32>(i32(gw) - 1, i32(gh) - 1));
            sum += textureLoad(haze_tex, c, 0).x * wx[i] * wy[j];
        }
    }
    return max(sum, 0.0);
}

@compute @workgroup_size(8, 8)
fn layer(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= U.size.x || id.y >= U.size.y) {
        return;
    }
    let m = textureLoad(motes_tex, vec2<i32>(id.xy), 0);
    let z = depth_mm[id.y * U.size.x + id.x];
    let beam = m.x + haze_up(vec2<f32>(id.xy)) * clamp((z - U.fill.w) / U.fade.x, 0.0, 1.0);
    let light = U.beam.w * (beam * U.fade.y * U.beam.xyz + m.y * U.fade.z * U.fill.xyz);
    textureStore(out_tex, vec2<i32>(id.xy), vec4<f32>(light, 1.0));
}
