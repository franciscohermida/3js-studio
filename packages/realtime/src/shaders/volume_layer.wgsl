// What a drawn volume does to the frame: where few droplets fall
// on a pixel they are spread over its neighbours (three running means of 2, 2 and 3 pixels each way, used where the volume's solid
// share is thin), then each group of lamps' light gets a soft ceiling, its colour and level, and the solid share becomes what it lets
// through. Out: light (rgb) and veil (a): I = plate x veil + light.

struct Layer {
    size: vec4<u32>,        // width, height, kernel taps, 0
    levels: vec4<f32>,      // each group's level now (three), amount
    shoulder: vec4<f32>,    // each group's ceiling, veil
    color0: vec4<f32>,
    color1: vec4<f32>,
    color2: vec4<f32>,
    thin: vec4<f32>,        // how thin is thin , 0 for no spreading
    kernel: array<vec4<f32>, 4>, // the spread's weights, 0 to 15 from the middle out
}

@group(0) @binding(0) var<uniform> L: Layer;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var mid: texture_storage_2d<rgba16float, write>;

fn weight(i: u32) -> f32 {
    return L.kernel[i / 4u][i % 4u];
}

@compute @workgroup_size(8, 8)
fn spread_x(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= L.size.x || id.y >= L.size.y) {
        return;
    }
    let n = i32(L.size.z);
    var s = textureLoad(src, vec2<i32>(id.xy), 0) * weight(0u);
    for (var k = 1; k < n; k++) {
        let a = textureLoad(src, vec2<i32>(max(i32(id.x) - k, 0), i32(id.y)), 0);
        let b = textureLoad(src, vec2<i32>(min(i32(id.x) + k, i32(L.size.x) - 1), i32(id.y)), 0);
        s += (a + b) * weight(u32(k));
    }
    textureStore(mid, vec2<i32>(id.xy), s);
}

@group(0) @binding(3) var spread: texture_2d<f32>;
@group(0) @binding(4) var out_tex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn spread_y_and_layer(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= L.size.x || id.y >= L.size.y) {
        return;
    }
    let m = textureLoad(src, vec2<i32>(id.xy), 0);
    var v = m;
    if (L.thin.x > 0.0) {
        let n = i32(L.size.z);
        var t = textureLoad(spread, vec2<i32>(id.xy), 0) * weight(0u);
        for (var k = 1; k < n; k++) {
            let a = textureLoad(spread, vec2<i32>(i32(id.x), max(i32(id.y) - k, 0)), 0);
            let b = textureLoad(spread, vec2<i32>(i32(id.x), min(i32(id.y) + k, i32(L.size.y) - 1)), 0);
            t += (a + b) * weight(u32(k));
        }
        let k = t.w / (t.w + L.thin.x);
        v = t * (1.0 - k) + m * k;
    }
    var light = vec3<f32>(0.0);
    let colors = array<vec3<f32>, 3>(L.color0.xyz, L.color1.xyz, L.color2.xyz);
    for (var c = 0; c < 3; c++) {
        let q = max(L.levels[c] * v[c], 0.0);
        light += q / (1.0 + q / L.shoulder[c]) * colors[c];
    }
    let amount = L.levels.w;
    textureStore(out_tex, vec2<i32>(id.xy), vec4<f32>(light * amount, exp(-amount * L.shoulder.w * max(v.w, 0.0))));
}
