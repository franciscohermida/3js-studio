// What a low mist does to the frame, from what beam_volume.wgsl drew:
//   the lens: each droplet goes soft by its own distance from the focus. Here each pixel is blurred by the circle the mist's mean depth
//     there gives, taken from a stack of blurs (the mist is smooth, so its neighbours lie at much the same depth);
//   the specks: where few droplets fall on a pixel they are spread over as many neighbours as it takes (blurs of 1, 2, 4 and 8, each
//     used where the one before still holds fewer than ENOUGH droplets);
//   the layer: the beam's light under a soft ceiling, in its colour, the fill's in its own, and what it hides.
// Out: light (rgb) and veil (a).

struct Layer {
    size: vec4<u32>,       // width, height, the blur's taps (each side), which blur (0 to 3) for `blur_x` / `blur_y`
    sigma: vec4<f32>,      // the stack's blurs, pixels
    lens: vec4<f32>,       // the lens's radius (m) times focal over film width times width, 1 / focus (m), one droplet's weight at a metre, enough droplets
    look: vec4<f32>,       // amount, veil, shoulder, fill light
    beam: vec4<f32>,       // the beam's colour, and how much brighter its lamp is now than when the mist was drawn
    fill: vec4<f32>,       // the fill's colour, and its own brightening
}

@group(0) @binding(0) var<uniform> L: Layer;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;

fn gauss(k: i32, sigma: f32) -> f32 {
    return exp(-f32(k * k) / (2.0 * sigma * sigma));
}

fn blur(id: vec2<u32>, dir: vec2<i32>) -> vec4<f32> {
    let sigma = L.sigma[L.size.w];
    let n = i32(ceil(sigma * 3.0));
    var s = vec4<f32>(0.0);
    var wsum = 0.0;
    let hi = vec2<i32>(i32(L.size.x) - 1, i32(L.size.y) - 1);
    for (var k = -n; k <= n; k++) {
        let w = gauss(k, sigma);
        s += textureLoad(src, clamp(vec2<i32>(id) + dir * k, vec2<i32>(0), hi), 0) * w;
        wsum += w;
    }
    return s / wsum;
}

@compute @workgroup_size(8, 8)
fn blur_x(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= L.size.x || id.y >= L.size.y) {
        return;
    }
    textureStore(dst, vec2<i32>(id.xy), blur(id.xy, vec2<i32>(1, 0)));
}

@compute @workgroup_size(8, 8)
fn blur_y(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= L.size.x || id.y >= L.size.y) {
        return;
    }
    textureStore(dst, vec2<i32>(id.xy), blur(id.xy, vec2<i32>(0, 1)));
}

@group(0) @binding(3) var b1: texture_2d<f32>;
@group(0) @binding(4) var b2: texture_2d<f32>;
@group(0) @binding(5) var b3: texture_2d<f32>;
@group(0) @binding(6) var b4: texture_2d<f32>;

fn level(i: i32, p: vec2<i32>) -> vec4<f32> {
    switch i {
        case 0: { return textureLoad(src, p, 0); }
        case 1: { return textureLoad(b1, p, 0); }
        case 2: { return textureLoad(b2, p, 0); }
        case 3: { return textureLoad(b3, p, 0); }
        default: { return textureLoad(b4, p, 0); }
    }
}

// the stack at a blur of `sigma` pixels, between its levels
fn at_blur(sigma: f32, p: vec2<i32>) -> vec4<f32> {
    let s = array<f32, 5>(0.0, L.sigma.x, L.sigma.y, L.sigma.z, L.sigma.w);
    if (sigma <= 0.0) {
        return level(0, p);
    }
    for (var i = 0; i < 4; i++) {
        if (sigma <= s[i + 1]) {
            let t = (sigma - s[i]) / (s[i + 1] - s[i]);
            return mix(level(i, p), level(i + 1, p), t);
        }
    }
    return level(4, p);
}

fn coc(m: vec4<f32>) -> f32 {
    if (m.y <= 0.0) {
        return 0.0;
    }
    let z = m.z / m.y;
    return L.lens.x * abs(L.lens.y - 1.0 / max(z, 0.05));
}

@compute @workgroup_size(8, 8)
fn layer(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= L.size.x || id.y >= L.size.y) {
        return;
    }
    let p = vec2<i32>(id.xy);
    // the lens: a disc of radius r is about a blur of r / 2
    let r = max(coc(level(0, p)), coc(level(2, p)));
    var m = at_blur(r * 0.5, p);
    // the specks
    var had = 1.0;
    let radius = array<f32, 4>(1.0, 2.0, 4.0, 8.0);
    for (var i = 0; i < 4; i++) {
        let t = at_blur(max(r * 0.5, L.sigma[i]), p);
        let n = level(min(i + 2, 4), p).y / L.lens.z;
        var k = clamp((1.0 - n * had / L.lens.w) * 1.6, 0.0, 1.0);
        k = k * k * (3.0 - 2.0 * k);
        m = m * (1.0 - k) + t * k;
        had = pow(1.75 * (2.0 * radius[i] + 1.0), 2.0);
    }
    let q0 = max(m.x, 0.0) * L.beam.w;
    let q = q0 / (1.0 + q0 / L.look.z);
    let light = L.look.x * (q * L.beam.xyz + max(m.y, 0.0) * L.fill.w * L.look.w * L.fill.xyz);
    textureStore(dst, p, vec4<f32>(light, exp(-L.look.x * L.look.y * max(m.w, 0.0))));
}
