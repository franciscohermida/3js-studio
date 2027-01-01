// Break Up Tiling: a Bitmap laid in overlapping patches, each moved at random and, if asked, turned, so a photograph repeated
// over a wide floor doesn't show as a grid (stochastic tiling: Heitz and Neyret 2018, Deliot and Heitz 2019, Mikkelsen 2022).
//
// The rule, one text for all that draws it (the views and what is baked from them, boa-ray through the .vrscene):
// - Three layers of square patches the size of the picture, each a third of a patch along from the one before. A patch moves the
//   picture by its own random amount and turns it about the patch's middle.
// - A layer's share is a hill that is 0 on its patches' edges, so no edge shows, and steep, so most of a surface is one patch
//   alone. It hangs on the place, never on what the picture shows: a material's colour, roughness, height and normal maps, placed
//   alike, break up in the same places. Where patches turn, a picture that isn't square has patches of its own shape, so there the
//   maps have to be of one shape.
// - Where patches overlap, what the mix takes from the contrast is given back about the picture's mean, or the overlaps show as
//   soft grey spots.
// - A normal map's slopes turn with their patch, and are mixed as slopes.
//
// The random numbers are those of boa-ray's UVWGenRandomizer (its `tile_random`), which draws the patches there.

/** Whether a Bitmap is laid in patches: its switch, where it repeats both ways (one shown once has nothing to break up). */
export const breaksUp = (map: { type: string; params: Record<string, unknown> }): boolean => {
  const on = (flag: unknown, by: boolean) => (flag === undefined || flag === null ? by : Number(flag) !== 0);
  return map.type === "bitmap" && on(map.params.breakUpTiling, false) && on(map.params.uTile, true) && on(map.params.vTile, true);
};

/** How far a patch may turn either way, in degrees. */
export const patchTurn = (map: { params: Record<string, unknown> }): number => Math.min(180, Math.max(0, Number(map.params.patchTurn) || 0));

/**
 * How many of a picture's short sides it is across and up, which is what its patches are squares of where they turn. To the nearest
 * 32nd: 1024 × 683 and its roughness at 512 × 341 are one shape, or their patches would drift apart over a wide floor.
 */
export const patchShape = (width: number, height: number): [number, number] => {
  const of = (side: number) => Math.floor((32 * side) / Math.min(width, height) + 0.5) / 32;
  return [of(width), of(height)];
};

/** A patch's random number, 0 to 1: `draw` 0 is its turn, 3 and 4 its place. */
export const BREAK_UP_RANDOM = `fn breakUpRandom(x: i32, y: i32, layer: u32, draw: u32) -> f32 {
  var h = bitcast<u32>(x) * 0x8DA6B343u + bitcast<u32>(y) * 0xD8163841u + layer * 0xCB1AB31Fu + draw * 0x9E3779B1u;
  h ^= h >> 15u;
  h *= 0x2C1B3C6Du;
  h ^= h >> 12u;
  h *= 0x297A2D39u;
  h ^= h >> 15u;
  return f32(h) / 4294967295.0;
}`;

/** How far the patch a point is in turns, in radians, `turn` the most it may. */
export const BREAK_UP_ANGLE = `fn breakUpAngle(at: vec2<f32>, layer: u32, turn: f32) -> f32 {
  let patch_at = floor(at + vec2<f32>(f32(layer) / 3.0));
  return turn * (2.0 * breakUpRandom(i32(patch_at.x), i32(patch_at.y), layer, 0u) - 1.0);
}`;

const HILL = `fn breakUpHill(at: vec2<f32>) -> f32 {
  let f = at - floor(at);
  let hill = 16.0 * f.x * (1.0 - f.x) * f.y * (1.0 - f.y);
  let two = hill * hill;
  let four = two * two;
  return four * four;
}`;
const SHARES = `fn breakUpShares(at: vec2<f32>) -> vec3<f32> {
  let hills = vec3<f32>(breakUpHill(at), breakUpHill(at + vec2<f32>(1.0 / 3.0)), breakUpHill(at + vec2<f32>(2.0 / 3.0)));
  let some = max(hills / (hills.x + hills.y + hills.z) - vec3<f32>(0.02), vec3<f32>(0.0));
  return some / (some.x + some.y + some.z);
}`;
/** A normal map's colour as its slopes, turned back from its patch's turn. */
const SLOPES = `fn breakUpSlopes(colour: vec3<f32>, angle: f32) -> vec3<f32> {
  let n = 2.0 * colour - vec3<f32>(1.0);
  let s = n.xy / max(n.z, 0.0078125);
  let c = cos(angle);
  let d = sin(angle);
  return vec3<f32>(c * s.x + d * s.y, c * s.y - d * s.x, 0.0);
}`;
const SLOPES_COLOUR = `fn breakUpNormal(slopes: vec3<f32>, shares: vec3<f32>) -> vec3<f32> {
  return 0.5 * normalize(vec3<f32>(slopes.xy / sqrt(dot(shares, shares)), 1.0)) + vec3<f32>(0.5);
}`;

/** What the function below calls, each written once in a shader. */
export const BREAK_UP_PARTS = [BREAK_UP_RANDOM, BREAK_UP_ANGLE, HILL, SHARES, SLOPES, SLOPES_COLOUR];

/**
 * The picture at `at`, its UVs as placed (mapPlace.ts), `dx` and `dy` how those change to the next pixel: the level of detail is
 * the unbroken picture's, so a patch's edge doesn't jump to the smallest. `turn` in radians. A picture that isn't square is turned in
 * its own pixels, in square patches of its short side (`patchShape`), so it keeps its shape. The mean is its smallest level.
 */
export const BREAK_UP_PICTURE = `fn breakUpPicture(picture: texture_2d<f32>, picture_sampler: sampler, at: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, turn: f32, slopes: f32) -> vec3<f32> {
  let size = vec2<f32>(textureDimensions(picture));
  let shape = select(vec2<f32>(1.0), floor(32.0 * size / min(size.x, size.y) + 0.5) / 32.0, turn > 0.0);
  let place = at * shape;
  let shares = breakUpShares(place);
  var sum = vec3<f32>(0.0);
  var most = vec3<f32>(1.0);
  for (var k = 0u; k < 3u; k++) {
    let share = shares[k];
    if (share <= 0.0) { continue; }
    let q = place + vec2<f32>(f32(k) / 3.0);
    let patch_at = floor(q);
    let angle = breakUpAngle(place, k, turn);
    let way = mat2x2<f32>(cos(angle), sin(angle), -sin(angle), cos(angle));
    let moved = vec2<f32>(breakUpRandom(i32(patch_at.x), i32(patch_at.y), k, 3u), breakUpRandom(i32(patch_at.x), i32(patch_at.y), k, 4u));
    let colour = textureSampleGrad(picture, picture_sampler, way * (q - patch_at - vec2<f32>(0.5)) / shape + moved + vec2<f32>(0.5), way * (dx * shape) / shape, way * (dy * shape) / shape).rgb;
    if (slopes > 0.5) {
      sum += share * breakUpSlopes(colour, angle);
    } else {
      sum += share * colour;
      most = max(most, colour);
    }
  }
  if (slopes > 0.5) { return breakUpNormal(sum, shares); }
  let levels = textureNumLevels(picture);
  if (levels > 1u) {
    let mean = textureSampleLevel(picture, picture_sampler, vec2<f32>(0.5), f32(levels - 1u)).rgb;
    sum = clamp(mean + (sum - mean) / sqrt(dot(shares, shares)), vec3<f32>(0.0), most);
  }
  return sum;
}`;

const mixed = (slopes: boolean) => {
  const parts = slopes ? BREAK_UP_PARTS : [HILL, SHARES];
  const read = (map: string, layer: number) => (slopes ? `breakUpSlopes(${map}, breakUpAngle(uv, ${layer}u, x))` : map);
  const takes = `uv: vec2<f32>, a: vec3<f32>, b: vec3<f32>${slopes ? ", x: f32" : ""}`;
  return {
    two: [`fn breakUpTwo(${takes}) -> vec3<f32> {
  let shares = breakUpShares(uv);
  return shares.x * ${read("a", 0)} + shares.y * ${read("b", 1)};
}`, ...parts].join("\n"),
    all: [`fn breakUpAll(${takes}) -> vec3<f32> {
  let shares = breakUpShares(uv);
  let sum = a + shares.z * ${read("b", 2)};
  return ${slopes ? "breakUpNormal(sum, shares)" : "sum"};
}`, ...parts].join("\n"),
  };
};
/**
 * The same mix for a renderer that reads the patches itself (boa-ray), as functions of the placed UVs, since one takes two maps:
 * `two` mixes layers 0 and 1, `all` takes that and layer 2, and a colour's `lift` takes that and the picture's mean (linear). `x` is
 * how far a patch turns, in radians, for a normal map. The same texts for every picture.
 */
export const BREAK_UP_FUNCTIONS = {
  colour: mixed(false),
  slopes: mixed(true),
  lift: [`fn breakUpLift(uv: vec2<f32>, a: vec3<f32>, b: vec3<f32>) -> vec3<f32> {
  let shares = breakUpShares(uv);
  return clamp(b + (a - b) / sqrt(dot(shares, shares)), vec3<f32>(0.0), vec3<f32>(1.0));
}`, HILL, SHARES].join("\n"),
};
