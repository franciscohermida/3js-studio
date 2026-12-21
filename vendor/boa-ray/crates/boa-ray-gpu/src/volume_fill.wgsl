// A volume's bricks made on the GPU from its leaves (OpenVDB's 8³ cells, x * 64 + y * 8 + z; boa_ray_scene::LeafFill), for
// volume_core.wgsl's layout: each invocation one word of a brick, its four bytes over 255 of the brick's scale, as LeafFill::brick
// makes them on the CPU. A leaf's values are f32, f16, or a code of a byte, (code / levels)² x top, as a streamed sequence may store
// them.
//
// Brick b's cell (x, y, z), 0 to 8 on each axis, comes from leaf sources[b * 8 + c], where c has bit 0 for x = 8, bit 1 for y = 8 and
// bit 2 for z = 8 (the leaf after along that axis, its first cells), at (x & 7, y & 7, z & 7).

struct FillParams {
    cells_at: u32,
    scale_at: u32,
    bricks: u32,
    // 0: f32 values, 1: f16 values (two a word), 2: byte codes (four a word)
    kind: u32,
    // Invocations a row of workgroups covers, when the dispatch needs two dimensions
    row: u32,
    levels: f32,
    top: f32,
    _c: u32,
}

@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@group(0) @binding(1) var<storage, read> values: array<u32>;
@group(0) @binding(2) var<storage, read> sources: array<u32>;
@group(0) @binding(3) var<uniform> p: FillParams;

const STORED: u32 = 9u;
const WORDS: u32 = 183u;
const EMPTY: u32 = 0xffffffffu;

fn value(leaf: u32, i: u32) -> f32 {
    let at = leaf * 512u + i;
    var v: f32;
    if (p.kind == 1u) {
        let pair = unpack2x16float(values[at / 2u]);
        v = select(pair.x, pair.y, (at & 1u) == 1u);
    } else if (p.kind == 2u) {
        let c = f32((values[at / 4u] >> ((at & 3u) * 8u)) & 0xffu) / p.levels;
        v = c * c * p.top;
    } else {
        v = bitcast<f32>(values[at]);
    }
    return max(v, 0.0);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    let w = id.x + id.y * p.row;
    if (w >= p.bricks * WORDS) {
        return;
    }
    let b = w / WORDS;
    let k = 255.0 / max(bitcast<f32>(data[p.scale_at + b]), 1e-30);
    var word = 0u;
    for (var n = 0u; n < 4u; n++) {
        let i = (w % WORDS) * 4u + n;
        if (i >= STORED * STORED * STORED) {
            break;
        }
        let x = i % STORED;
        let y = i / STORED % STORED;
        let z = i / (STORED * STORED);
        let c = select(0u, 1u, x == 8u) | select(0u, 2u, y == 8u) | select(0u, 4u, z == 8u);
        let leaf = sources[b * 8u + c];
        if (leaf == EMPTY) {
            continue;
        }
        let v = value(leaf, ((x & 7u) << 6u) | ((y & 7u) << 3u) | (z & 7u));
        word |= min(u32(v * k + 0.5), 255u) << (n * 8u);
    }
    data[p.cells_at + w] = word;
}
