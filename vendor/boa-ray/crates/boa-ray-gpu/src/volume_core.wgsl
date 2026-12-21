// A volume's density on the GPU, for every renderer that reads boa-ray-scene's `VolumeGrid`: boa-ray's kernel, and any other
// renderer that includes this file (a real-time one, say). One layout, one set of lookups:
//
//   cells: cell (i, j, k) of the grid's space is the unit cube from (i, j, k); its value stands at its middle. Cell 0 on each axis is
//          always empty, so the first half cell a lookup reads holds nothing.
//   tiles: tile t holds what a lookup from 8t + ½ to 8t + 8½ reads: cells 8t to 8t + 8, a brick of 9³ bytes (183 words), each byte over
//          255 of the brick's scale, which is also the most any lookup in the tile can give (the bound for empty-space skipping and
//          ratio tracking).
//   blocks: 16³ tiles; a table for each block that holds any brick (4096 words, x fastest: each tile's brick or EMPTY), and a table of
//          the blocks (EMPTY where a block holds none).
//
// Everything is words of one buffer, read through `volume_word(i)`, which the includer gives (boa-ray's kernel: its `data_word`). A
// grid's header says where each part starts. It stands alone, so a change to how a volume is read is made here, for every renderer.

const VOLUME_EMPTY: u32 = 0xffffffffu;
const VOLUME_BRICK_WORDS: u32 = 183u;

struct VolumeGrid {
    // From the volume's space into the grid's (rows of an affine map)
    to_grid_x: vec4<f32>,
    to_grid_y: vec4<f32>,
    to_grid_z: vec4<f32>,
    // Tiles along x, y and z; w: where the blocks' table starts
    tiles: vec4<u32>,
    // x: where the blocks' tile tables start, y: the bricks' bytes, z: the bricks' scales, w: the blocks' bounds (one f32 a block,
    // the most any of its tiles gives; 0 for an empty block)
    places: vec4<u32>,
}

fn grid_point(g: VolumeGrid, p: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(dot(g.to_grid_x.xyz, p) + g.to_grid_x.w, dot(g.to_grid_y.xyz, p) + g.to_grid_y.w, dot(g.to_grid_z.xyz, p) + g.to_grid_z.w);
}

fn grid_vector(g: VolumeGrid, d: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(dot(g.to_grid_x.xyz, d), dot(g.to_grid_y.xyz, d), dot(g.to_grid_z.xyz, d));
}

// A tile's brick, or VOLUME_EMPTY
fn grid_brick(g: VolumeGrid, t: vec3<u32>) -> u32 {
    if (any(t >= g.tiles.xyz)) {
        return VOLUME_EMPTY;
    }
    let blocks = (g.tiles.xyz + vec3<u32>(15u)) / 16u;
    let b = t / 16u;
    let table = volume_word(g.tiles.w + (b.z * blocks.y + b.y) * blocks.x + b.x);
    if (table == VOLUME_EMPTY) {
        return VOLUME_EMPTY;
    }
    let l = t % 16u;
    return volume_word(g.places.x + table * 4096u + (l.z * 16u + l.y) * 16u + l.x);
}

// The most a lookup in a tile can give (0 for an empty tile)
fn grid_bound(g: VolumeGrid, t: vec3<u32>) -> f32 {
    let brick = grid_brick(g, t);
    if (brick == VOLUME_EMPTY) {
        return 0.0;
    }
    return bitcast<f32>(volume_word(g.places.z + brick));
}

// The most a lookup in a block of 16³ tiles can give (0 for an empty block): b counts blocks as the blocks' table does
fn grid_block_bound(g: VolumeGrid, b: vec3<u32>) -> f32 {
    let blocks = (g.tiles.xyz + vec3<u32>(15u)) / 16u;
    return bitcast<f32>(volume_word(g.places.w + (b.z * blocks.y + b.y) * blocks.x + b.x));
}

fn grid_byte(cells_at: u32, brick: u32, c: vec3<u32>) -> f32 {
    let k = (c.z * 9u + c.y) * 9u + c.x;
    return f32((volume_word(cells_at + brick * VOLUME_BRICK_WORDS + (k >> 2u)) >> ((k & 3u) * 8u)) & 0xffu);
}

// The density at a point of the grid's space, trilinear between the cells' middles
fn grid_density(g: VolumeGrid, q: vec3<f32>) -> f32 {
    let h = q - vec3<f32>(0.5);
    if (min(min(h.x, h.y), h.z) < 0.0) {
        return 0.0;
    }
    let c = vec3<u32>(floor(h));
    let brick = grid_brick(g, c / 8u);
    if (brick == VOLUME_EMPTY) {
        return 0.0;
    }
    let f = h - floor(h);
    let l = c % 8u;
    let x = vec3<u32>(1u, 0u, 0u);
    let y = vec3<u32>(0u, 1u, 0u);
    let z = vec3<u32>(0u, 0u, 1u);
    let at = g.places.y;
    let c0 = mix(mix(grid_byte(at, brick, l), grid_byte(at, brick, l + x), f.x),
        mix(grid_byte(at, brick, l + y), grid_byte(at, brick, l + x + y), f.x), f.y);
    let c1 = mix(mix(grid_byte(at, brick, l + z), grid_byte(at, brick, l + x + z), f.x),
        mix(grid_byte(at, brick, l + y + z), grid_byte(at, brick, l + x + y + z), f.x), f.y);
    return mix(c0, c1, f.z) * (bitcast<f32>(volume_word(g.places.z + brick)) / 255.0);
}

// The density at a point of the volume's own space
fn volume_density(g: VolumeGrid, p: vec3<f32>) -> f32 {
    return grid_density(g, grid_point(g, p));
}
