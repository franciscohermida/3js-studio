// Two pictures of a flat surface at one scale, a material and a photograph, held against each other in numbers: how strong the
// detail is at each size, the main colours with the share each covers, and which way the grain runs. Plain arrays in and out, so it
// runs in a worker and in Node.
//
// How: both are brought to one light level and a slow change of light (a second-degree surface in log light, worked out together with how light
// each layer is, so a side with more of a dark layer isn't a side in shade) is divided out of each, then they are read in Oklab (Ottosson 2020), where equal steps look about equal. Detail is the spread of each band of a Laplacian pyramid (Burt
// and Adelson 1983), an octave a band; and its median, which is the plain places' own: a few hard edges hold most of a band's spread. Grain is the structure tensor's direction and coherence (Bigün and Granlund 1987) with Farid
// and Simoncelli's derivative filters (2004), whose angles hold on a pixel grid. Colours are the photograph's own clusters; the material's
// pixels go to the nearest, which may then move a little, so a layer of the wrong shade is still that layer.
//
// Everything is counted in 4 × 4 tiles. How much a number varies between tiles says how far it can be trusted, and only a
// difference beyond that is said. Half the photograph against its other half gives what "the same material" scores.

export interface Picture {
  /** Linear light, three a pixel, rows from the top. */
  data: Float32Array;
  width: number;
  height: number;
}

export interface CompareAsk {
  /** How wide both pictures are, in `unit`. */
  across: number;
  /** The unit sizes are said in. */
  unit: string;
  /** Pixels of the photograph itself to one of the pictures compared (over 1 when it was shrunk). */
  photoPixels?: number;
}

export interface DetailRow {
  /** Marks this wide, in the scene's unit. */
  from: number;
  to: number;
  photo: number;
  material: number;
  /** The material's over the photo's. */
  ratio: number;
  /** How far the ratio could be off by chance (1.2: a fifth either way). */
  margin: number;
  /** Too faint to see in both, whatever the ratio. */
  faint: boolean;
}
export interface ColourRow {
  name: string;
  photo: { colour: string; share: number };
  /** No colour where the layer is missing. */
  material: { colour: string | null; share: number };
  /** Percentage points the shares' difference could be off by chance. */
  margin: number;
  /** What to multiply this layer's linear colour by to reach the photo's; null where it is missing. */
  toPhoto: [number, number, number] | null;
}
export interface Grain {
  /** Degrees from the picture's width, turning towards its top: 0 runs across, 90 up. Null without one. */
  angle: number | null;
  /** 0 none, 1 every line parallel. */
  strength: number;
}
export interface Comparison {
  /** What differs, the largest difference first; with nothing sure, what comes nearest to it. */
  says: string[];
  /** What was compared and found alike. */
  alike: string[];
  warnings: string[];
  /** 0 the same, 1 nothing in common; and what the photograph's own halves score against each other. */
  difference: number;
  photoHalves: number;
  compared: { from: number; to: number };
  detail: {
    lightness: DetailRow[];
    /** Lightness where the surface is plain: the median, which a few hard edges don't move. The finest sizes only. */
    plain: DetailRow[];
    colour: DetailRow[];
  };
  colours: ColourRow[];
  /** The lightness (Oklab's, 0 to 1) that a twentieth, a quarter, half, three quarters and all but a twentieth of each lies under. */
  tones: { photo: number[]; material: number[] };
  /** A colour of the material's that the photograph lacks. */
  extra?: { colour: string; share: number };
  grain: { photo: Grain; material: Grain };
  /** The mean light of each, and what the material's was multiplied by to stand level with the photograph's, whose is its camera's choice: it counts for nothing. */
  light: { photo: number; material: number; gain: number };
}

const TILES = 4;
const COUNT = TILES * TILES;
const ALL = Array.from({ length: COUNT }, (_, t) => t);
/** A pyramid's band k holds marks (half a wave) 1.37 to 2.73 pixels wide, times 2^k: where its response crosses its neighbours'. */
const FINEST = 1.37;
/** The least short side compared, in pixels, and the one under which it says so. */
const LEAST = 48;
const FEW = 200;
/** A band weaker than this can't be seen, in Oklab. */
const UNSEEN = 0.004;
/** A shade this far off is seen, one beside the other. */
const SHADE = 0.018;
/** The bands, from the finest compared, in which a surface has plain places: in a coarser one an edge is always near. */
const PLAIN = 3;
/** Two colours this far apart are never taken as one, in Oklab. */
const FAR = 0.07;
/** The darkest light told apart, one step of an 8-bit picture: under it a channel is as dark as any. */
const DARK = 3e-4;

const clamp01 = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
type Three = [number, number, number];

function oklab(r: number, g: number, b: number): Three {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function linearOf([L, a, b]: Three): Three {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
const hexOf = (lab: Three) => `#${linearOf(lab).map((c) => Math.round(255 * clamp01(toSrgb(clamp01(c)))).toString(16).padStart(2, "0")).join("")}`;

/** A picture made smaller, each pixel the mean of what it covers (linear light, so nothing darkens). */
export function shrunk({ data, width, height }: Picture, w: number, h: number): Picture {
  if (w === width && h === height) return { data, width, height };
  const spans = (from: number, to: number) =>
    Array.from({ length: to }, (_, i) => {
      const [a, b] = [(i * from) / to, ((i + 1) * from) / to];
      const out: [number, number][] = [];
      for (let k = Math.floor(a); k < Math.min(from, Math.ceil(b - 1e-9)); k++) out.push([k, (Math.min(b, k + 1) - Math.max(a, k)) / (b - a)]);
      return out;
    });
  const [xs, ys] = [spans(width, w), spans(height, h)];
  const rows = new Float32Array(3 * w * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < w; x++)
      for (const [k, part] of xs[x]!) for (let c = 0; c < 3; c++) rows[3 * (y * w + x) + c]! += part * data[3 * (y * width + k) + c]!;
  const out = new Float32Array(3 * w * h);
  for (let y = 0; y < h; y++) for (const [k, part] of ys[y]!) for (let i = 0; i < 3 * w; i++) out[3 * y * w + i]! += part * rows[3 * k * w + i]!;
  return { data: out, width: w, height: h };
}

/** Solves a small symmetric system (Gauss, with pivots). */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]!]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r]![i]!) > Math.abs(m[p]![i]!)) p = r;
    [m[i], m[p]] = [m[p]!, m[i]!];
    if (Math.abs(m[i]![i]!) < 1e-12) return new Array(n).fill(0);
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = m[r]![i]! / m[i]![i]!;
      for (let c = i; c <= n; c++) m[r]![c]! -= f * m[i]![c]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

interface Place {
  /** Its terms: u, v, u², uv, v². */
  t: number[];
  /** Its light, in logs. */
  value: number;
  hue: number;
}
const along = (f: number[], t: number[]) => t.reduce((s, x, c) => s + f[c]! * x, 0);

/** The slow surface that fits best when each layer may be as light as it is: everything taken from its layer's own mean. With what is left over. */
function slopeOver(places: Place[], layer: Int32Array, layers: number): { f: number[]; left: number } {
  const total = new Float64Array(layers), sums = Array.from({ length: layers }, () => new Float64Array(6));
  places.forEach((p, i) => {
    const row = sums[layer[i]!]!;
    total[layer[i]!]!++;
    p.t.forEach((t, c) => (row[c]! += t));
    row[5]! += p.value;
  });
  const A = Array.from({ length: 5 }, () => new Array<number>(5).fill(0)), b = new Array<number>(5).fill(0);
  const from = (p: Place, i: number) => {
    const mean = sums[layer[i]!]!, of = total[layer[i]!]!;
    return { t: p.t.map((x, c) => x - mean[c]! / of), value: p.value - mean[5]! / of };
  };
  places.forEach((p, i) => {
    const { t, value } = from(p, i);
    for (let r = 0; r < 5; r++) {
      b[r]! += t[r]! * value;
      for (let c = 0; c < 5; c++) A[r]![c]! += t[r]! * t[c]!;
    }
  });
  const f = solve(A, b);
  return { f, left: places.reduce((s, p, i) => {
    const { t, value } = from(p, i);
    return s + (value - along(f, t)) ** 2;
  }, 0) / places.length };
}

/** The numbers to cut others at where they fall into groups that stand apart, up to four. One even run of them stays whole. */
function cutsOf(of: Float64Array): number[] {
  const n = 96;
  let [low, high] = [Infinity, -Infinity];
  for (const x of of) (low = Math.min(low, x)), (high = Math.max(high, x));
  const step = (high - low) / n;
  if (!(step > 0.003)) return [];
  // Counted in steps, with sums up to each: a run of steps' count, mean and squares about it then cost nothing.
  const [count, sum, square] = [0, 1, 2].map(() => new Float64Array(n + 1)) as [Float64Array, Float64Array, Float64Array];
  for (const x of of) {
    const k = Math.min(n - 1, Math.floor((x - low) / step)) + 1;
    count[k]!++, (sum[k]! += x - low), (square[k]! += (x - low) ** 2);
  }
  for (let k = 1; k <= n; k++) (count[k]! += count[k - 1]!), (sum[k]! += sum[k - 1]!), (square[k]! += square[k - 1]!);
  const group = (a: number, b: number) => {
    const many = count[b]! - count[a]!, mean = many ? (sum[b]! - sum[a]!) / many : 0;
    return { many, mean, within: many ? Math.max(0, square[b]! - square[a]! - many * mean * mean) : 0 };
  };
  // The best cuts into so many groups (Fisher 1958): each the best cut of what is left by the best cuts into one fewer.
  let best = Float64Array.from({ length: n + 1 }, (_, b) => group(0, b).within);
  const back: Int32Array[] = [];
  let kept: number[] = [];
  for (let groups = 2; groups <= 4; groups++) {
    const next = new Float64Array(n + 1), from = new Int32Array(n + 1);
    for (let b = 1; b <= n; b++) {
      next[b] = Infinity;
      for (let a = 0; a < b; a++) {
        const many = count[b]! - count[a]!;
        const left = best[a]! + (many ? square[b]! - square[a]! - (sum[b]! - sum[a]!) ** 2 / many : 0);
        if (left < next[b]!) (next[b] = left), (from[b] = a);
      }
    }
    best = next;
    back.push(from);
    const ends = [n];
    for (let k = back.length - 1; k >= 0; k--) ends.unshift(back[k]![ends[0]!]!);
    const found = ends.map((end, i) => group(i ? ends[i - 1]! : 0, end));
    // An even run has the halves it is cut in 1.7 of their own widths apart; and two layers of one hue differ by a third in light at least.
    const apart = found.every((g, i) => g.many >= 0.03 * of.length && (!i || g.mean - found[i - 1]!.mean > Math.max(0.3, 2.1 * (Math.sqrt(g.within / g.many) + Math.sqrt(found[i - 1]!.within / found[i - 1]!.many)))));
    if (apart) kept = ends.slice(0, -1).map((k) => low + k * step);
  }
  return kept;
}

/** The slow change of light over a picture: what to divide each pixel by (its mean 1), and its brighter parts over its darker. */
function slowLight({ data, width, height }: Picture): { at: (x: number, y: number) => number; range: number } {
  const n = 96;
  const sums = new Float64Array(3 * n * n), count = new Float64Array(n * n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const k = Math.floor((y * n) / height) * n + Math.floor((x * n) / width);
      const i = 3 * (y * width + x);
      for (let c = 0; c < 3; c++) sums[3 * k + c]! += data[i + c]!;
      count[k]!++;
    }
  // Each place's light, and the hue it has (whatever its light).
  const places: Place[] = [];
  const hues = new Map<string, number>();
  for (let k = 0; k < n * n; k++) {
    if (!count[k]) continue;
    const [r, g, b] = [0, 1, 2].map((c) => Math.max(0, sums[3 * k + c]! / count[k]!)) as Three;
    const all = r + g + b + 1e-4;
    const key = `${Math.round((r / all) / 0.03)} ${Math.round((g / all) / 0.03)}`;
    if (!hues.has(key)) hues.set(key, hues.size);
    const [u, v] = [(((k % n) + 0.5) / n) * 2 - 1, ((Math.floor(k / n) + 0.5) / n) * 2 - 1];
    places.push({ t: [u, v, u * u, u * v, v * v], value: Math.log(luminance(r, g, b) + 1e-4), hue: hues.get(key)! });
  }
  // A hue may be there in two shades, a pale and a dark grey: told apart by their light once the slow change is off, which is
  // found once they are told apart. So by turns, from no change at all and from the one the hues alone give; what fits best is kept.
  const byHue = Int32Array.from(places, (p) => p.hue);
  const own = Array.from(hues, () => [] as number[]);
  places.forEach((p, i) => own[p.hue]!.push(i));
  const settled = (f: number[]) => {
    let now = { f, left: Infinity }, before = "";
    for (let turn = 0; turn < 5; turn++) {
      const layer = new Int32Array(places.length);
      const flat = Float64Array.from(places, (p) => p.value - along(now.f, p.t));
      let layers = 0;
      const all: number[] = [];
      for (const of of own) {
        // A hue of a few places moves nothing.
        const cuts = of.length < 0.02 * places.length ? [] : cutsOf(Float64Array.from(of, (i) => flat[i]!));
        for (const i of of) layer[i] = layers + cuts.filter((c) => flat[i]! >= c).length;
        layers += cuts.length + 1;
        all.push(cuts.length, ...cuts.map((c) => Math.round(200 * c)));
      }
      if (before === (before = all.join())) break;
      now = slopeOver(places, layer, layers);
    }
    return now;
  };
  const [still, sloped] = [settled([0, 0, 0, 0, 0]), settled(slopeOver(places, byHue, hues.size).f)];
  const f = (sloped.left < 0.95 * still.left ? sloped : still).f;
  const over = (t: number[]) => Math.exp(along(f, t));
  const values = places.map((p) => over(p.t)).sort((a, b) => a - b);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    at: (x, y) => {
      const [u, v] = [((x + 0.5) / width) * 2 - 1, ((y + 0.5) / height) * 2 - 1];
      return over([u, v, u * u, u * v, v * v]) / mean;
    },
    range: values[Math.floor(0.97 * values.length)]! / values[Math.floor(0.03 * values.length)]!,
  };
}

/** What one picture holds, tile by tile, so half of it can be read as well as the whole. */
interface Measured {
  width: number;
  height: number;
  /** For each band, each tile's sum of squares and its samples, and how many of them are this light or less (`STEPS`), for the median. */
  bands: { light: Float64Array; colour: Float64Array; count: Float64Array; plain: Float64Array[] }[];
  /** For each band, each tile's structure tensor: x², y², xy. */
  tensors: Float64Array[];
  /** Oklab at half the size, for the colours, and the tile of each pixel. */
  small: { lab: Float32Array; tile: Uint8Array };
}

/** The median's steps: from 0.00005 up, each a tenth more. */
const STEPS = 100;
const stepOf = (x: number) => Math.min(STEPS - 1, Math.max(0, Math.log(x / 5e-5) / Math.log(1.1)));

const BLUR = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];
const SMOOTH = [0.037659, 0.249153, 0.426375, 0.249153, 0.037659];
const SLOPE = [-0.109604, -0.276691, 0, 0.276691, 0.109604];
const mirrored = (i: number, n: number) => (i < 0 ? Math.min(n - 1, -i) : i >= n ? Math.max(0, 2 * n - 2 - i) : i);

/** One channel through a filter across and a filter down. */
function filtered(from: Float32Array, w: number, h: number, across: number[], down: number[]): Float32Array {
  const half = new Float32Array(w * h), out = new Float32Array(w * h);
  const [a0, a1, a2, a3, a4] = across as [number, number, number, number, number];
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      if (x > 1 && x < w - 2) half[r + x] = a0 * from[r + x - 2]! + a1 * from[r + x - 1]! + a2 * from[r + x]! + a3 * from[r + x + 1]! + a4 * from[r + x + 2]!;
      else for (let k = 0; k < 5; k++) half[r + x]! += across[k]! * from[r + mirrored(x + k - 2, w)]!;
    }
  }
  for (let y = 0; y < h; y++)
    for (let k = 0; k < 5; k++) {
      const r = mirrored(y + k - 2, h) * w, part = down[k]!;
      if (part) for (let x = 0; x < w; x++) out[y * w + x]! += part * half[r + x]!;
    }
  return out;
}

/** Every other pixel of every other row. */
function halved(from: Float32Array, w: number, h: number): Float32Array {
  const [sw, sh] = [Math.ceil(w / 2), Math.ceil(h / 2)];
  const out = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) out[y * sw + x] = from[2 * y * w + 2 * x]!;
  return out;
}

/** The picture the colours are read from: half the size, so a grain of noise isn't a colour. */
function smallOf(lab: Float32Array[], width: number, height: number): Measured["small"] {
  const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)];
  const half = lab.map((c) => halved(filtered(c, width, height, BLUR, BLUR), width, height));
  const out = new Float32Array(3 * w * h), tile = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      tile[i] = Math.floor((y * TILES) / h) * TILES + Math.floor((x * TILES) / w);
      for (let c = 0; c < 3; c++) out[3 * i + c] = half[c]![i]!;
    }
  return { lab: out, tile };
}

function measured(lab: Float32Array[], width: number, height: number): Measured {
  const bands: Measured["bands"] = [], tensors: Float64Array[] = [];
  let [now, w, h] = [lab, width, height];
  const tileOf = (x: number, y: number) => Math.floor((y * TILES) / h) * TILES + Math.floor((x * TILES) / w);
  // Up to marks a sixth of the short side wide: of larger ones there are too few to say anything.
  for (let k = 0; FINEST * 2 ** (k + 1) <= Math.min(width, height) / 6 || k < 2; k++) {
    const low = now.map((c) => filtered(c, w, h, BLUR, BLUR));
    const band = { light: new Float64Array(COUNT), colour: new Float64Array(COUNT), count: new Float64Array(COUNT), plain: ALL.map(() => new Float64Array(STEPS)) };
    const diff = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x, t = tileOf(x, y);
        const [L, a, b] = [now[0]![i]! - low[0]![i]!, now[1]![i]! - low[1]![i]!, now[2]![i]! - low[2]![i]!];
        diff[i] = L;
        band.light[t]! += L * L;
        band.plain[t]![Math.floor(stepOf(Math.abs(L)))]!++;
        band.colour[t]! += a * a + b * b;
        band.count[t]!++;
      }
    bands.push(band);
    const tensor = new Float64Array(3 * COUNT);
    // The finest band lies on the pixel grid and would say "across" or "up" of anything.
    if (k > 0) {
      const gx = filtered(diff, w, h, SLOPE, SMOOTH), gy = filtered(diff, w, h, SMOOTH, SLOPE);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = y * w + x, t = 3 * tileOf(x, y);
          tensor[t]! += gx[i]! * gx[i]!;
          tensor[t + 1]! += gy[i]! * gy[i]!;
          tensor[t + 2]! += gx[i]! * gy[i]!;
        }
    }
    tensors.push(tensor);
    const [sw, sh] = [Math.ceil(w / 2), Math.ceil(h / 2)];
    now = low.map((c) => halved(c, w, h));
    [w, h] = [sw, sh];
  }
  return { width, height, bands, tensors, small: smallOf(lab, width, height) };
}

/** The spread of a band over some tiles, and by how much of itself it could be off by chance. */
function spreadOf(sums: Float64Array, count: Float64Array, tiles: number[]): { value: number; off: number } {
  let [sum, n] = [0, 0];
  for (const t of tiles) (sum += sums[t]!), (n += count[t]!);
  const mean = sum / n;
  let apart = 0;
  for (const t of tiles) apart += (sums[t]! / Math.max(1, count[t]!) - mean) ** 2;
  const error = Math.sqrt(apart / Math.max(1, tiles.length - 1) / tiles.length);
  return { value: Math.sqrt(mean), off: mean > 1e-12 ? (0.5 * error) / mean : 0 };
}

/** A band's median over some tiles, as the spread a bell of that median has, and by how much of itself it could be off by chance. */
function plainOf(plain: Float64Array[], tiles: number[]): { value: number; off: number } {
  const middle = (of: number[]) => {
    const all = new Float64Array(STEPS);
    for (const t of of) for (let k = 0; k < STEPS; k++) all[k]! += plain[t]![k]!;
    const half = all.reduce((a, b) => a + b, 0) / 2;
    let sum = 0;
    for (let k = 0; k < STEPS; k++) {
      if (sum + all[k]! >= half) return 5e-5 * 1.1 ** (k + (half - sum) / (all[k]! || 1));
      sum += all[k]!;
    }
    return 0;
  };
  const value = middle(tiles);
  const logs = tiles.map((t) => Math.log(middle([t]) / value));
  const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
  return { value: value / 0.6745, off: Math.sqrt(logs.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, logs.length - 1) / logs.length) };
}

/** The grain over some tiles and bands, as a vector of twice its angle: its length is how strong it is. */
function grainOf(m: Measured, tiles: number[], from: number, to: number): { x: number; y: number; off: number } {
  let [X, Y, W] = [0, 0, 0];
  const each = tiles.map(() => [0, 0] as [number, number]);
  for (let k = Math.max(1, from); k <= to; k++) {
    const weight = spreadOf(m.bands[k]!.light, m.bands[k]!.count, tiles).value;
    if (weight < 1e-6) continue;
    const T = m.tensors[k]!;
    let [xx, yy, xy] = [0, 0, 0];
    for (const t of tiles) (xx += T[3 * t]!), (yy += T[3 * t + 1]!), (xy += T[3 * t + 2]!);
    const all = xx + yy || 1;
    // Lines run across the way it changes most, so the angle is a quarter turn on: twice that, a half turn, is the minus. The picture's rows go down.
    X -= (weight * (xx - yy)) / all;
    Y += (weight * 2 * xy) / all;
    tiles.forEach((t, i) => {
      const own = T[3 * t]! + T[3 * t + 1]! || 1;
      each[i]![0] -= (weight * (T[3 * t]! - T[3 * t + 1]!)) / own;
      each[i]![1] += (weight * 2 * T[3 * t + 2]!) / own;
    });
    W += weight;
  }
  if (!W) return { x: 0, y: 0, off: 0 };
  const [x, y] = [X / W, Y / W];
  const mean = [0, 1].map((c) => each.reduce((s, e) => s + e[c]! / W, 0) / tiles.length);
  const apart = each.reduce((s, e) => s + (e[0] / W - mean[0]!) ** 2 + (e[1] / W - mean[1]!) ** 2, 0) / Math.max(1, tiles.length - 1);
  return { x, y, off: Math.sqrt(apart / tiles.length) };
}

/** Colours counted in small cubes, so a cluster is found the same way each time and in no time: each its mean and its count. */
interface Cubes {
  list: Float64Array[];
  /** The cube of each pixel. */
  of: Uint32Array;
}
function cubesOf({ lab }: Measured["small"]): Cubes {
  const size = 0.02;
  const found = new Map<number, number>();
  const list: Float64Array[] = [];
  const of = new Uint32Array(lab.length / 3);
  for (let i = 0; i < lab.length; i += 3) {
    const key = Math.floor(lab[i]! / size) * 1e6 + (Math.floor(lab[i + 1]! / size) + 500) * 1e3 + Math.floor(lab[i + 2]! / size) + 500;
    let k = found.get(key);
    if (k === undefined) found.set(key, (k = list.length)), list.push(new Float64Array(4));
    const c = list[k]!;
    (c[0]! += lab[i]!), (c[1]! += lab[i + 1]!), (c[2]! += lab[i + 2]!), c[3]!++;
    of[i / 3] = k;
  }
  for (const c of list) for (let k = 0; k < 3; k++) c[k]! /= c[3]!;
  return { list, of };
}
/** How the tones lie: the lightness that shares of the picture are under; how much of it lies in the middle, between its lights and its darks;
 * which way it leans (its third L-moment over its second, Hosking 1990: over 0 a few lights on a darker ground, 1 − 2 × the share for two flat layers). */
function tonesOf({ lab, tile }: Measured["small"]): { at: number[]; middle: number; lean: number; off: { middle: number; lean: number } } {
  const n = 512;
  const counts = ALL.map(() => new Float64Array(n));
  for (let p = 0; p < tile.length; p++) counts[tile[p]!]![Math.min(n - 1, Math.floor(clamp01(lab[3 * p]!) * n))]!++;
  const read = (tiles: number[]) => {
    const all = new Float64Array(n);
    for (const t of tiles) counts[t]!.forEach((c, k) => (all[k]! += c));
    const total = all.reduce((a, b) => a + b, 0);
    const at = [0.05, 0.25, 0.5, 0.75, 0.95].map((share) => {
      let sum = 0;
      for (let k = 0; k < n; k++) {
        if (sum + all[k]! >= share * total) return (k + (share * total - sum) / (all[k]! || 1)) / n;
        sum += all[k]!;
      }
      return 1;
    });
    const [low, wide] = [at[0]! * n, (at[4]! - at[0]!) * n];
    let [sum, middle, b0, b1, b2] = [0, 0, 0, 0, 0];
    for (let k = 0; k < n; k++) {
      const part = all[k]! / total, under = sum;
      if (!part) continue;
      sum += part;
      if (k + 0.5 > low + 0.3 * wide && k + 0.5 < low + 0.7 * wide) middle += part;
      // The means of the rank and of its square over this step.
      b0 += k * part;
      b1 += (k * (sum ** 2 - under ** 2)) / 2;
      b2 += (k * (sum ** 3 - under ** 3)) / 3;
    }
    const second = 2 * b1 - b0;
    return { at, middle, lean: second > 1e-6 ? (6 * b2 - 6 * b1 + b0) / second : 0 };
  };
  const whole = read(ALL);
  const each = ALL.map((t) => read(ALL.filter((u) => u !== t)));
  // Leaving out each tile in turn (the jackknife).
  const off = (of: "middle" | "lean") => Math.sqrt(each.reduce((s, x) => s + (x[of] - whole[of]) ** 2, 0) * ((COUNT - 1) / COUNT));
  return { ...whole, off: { middle: off("middle"), lean: off("lean") } };
}

const apart2 = (a: ArrayLike<number>, b: ArrayLike<number>) => (a[0]! - b[0]!) ** 2 + (a[1]! - b[1]!) ** 2 + (a[2]! - b[2]!) ** 2;
function nearest(at: ArrayLike<number>, centres: Three[]): number {
  let [best, d] = [0, Infinity];
  centres.forEach((c, j) => {
    const e = apart2(at, c);
    if (e < d) [best, d] = [j, e];
  });
  return best;
}

/** The photograph's main colours: up to six, those that run into each other taken as one. */
function mainColours(cubes: Float64Array[]): Three[] {
  const total = cubes.reduce((s, c) => s + c[3]!, 0);
  const seeds = cubes.filter((c) => c[3]! > total * 0.002);
  const pool = seeds.length ? seeds : cubes;
  let centres: Three[] = [[...pool.reduce((a, b) => (b[3]! > a[3]! ? b : a)).slice(0, 3)] as Three];
  while (centres.length < 6) {
    // The farthest, weighed by how much of it there is, so a speck doesn't take a place.
    let [best, score] = [pool[0]!, 0];
    for (const c of pool) {
      const s = apart2(c, centres[nearest(c, centres)]!) * Math.sqrt(c[3]!);
      if (s > score) [best, score] = [c, s];
    }
    if (score === 0) break;
    centres.push([best[0]!, best[1]!, best[2]!]);
  }
  const settle = (turns: number) => {
    let sums: Float64Array[] = [];
    for (let k = 0; k < turns; k++) {
      sums = centres.map(() => new Float64Array(4));
      for (const c of cubes) {
        const s = sums[nearest(c, centres)]!;
        for (let i = 0; i < 3; i++) s[i]! += c[i]! * c[3]!;
        s[3]! += c[3]!;
      }
      const kept = sums.filter((s) => s[3]! > 0);
      sums = kept;
      centres = kept.map((s) => [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!]);
    }
    return sums.map((s) => s[3]! / total);
  };
  let shares = settle(25);
  for (;;) {
    const own = cubes.map((c) => nearest(c, centres));
    let worst: { i: number; j: number; by: number } | null = null;
    for (let j = 0; j < centres.length; j++)
      for (let i = 0; i < j; i++) {
        const [p, q] = [centres[i]!, centres[j]!];
        const d = Math.sqrt(apart2(p, q));
        const along = [0, 1, 2].map((c) => (q[c]! - p[c]!) / d);
        const spread = [i, j].map((k) => {
          let [sum, n] = [0, 0];
          cubes.forEach((c, x) => {
            if (own[x] !== k) return;
            const at = [0, 1, 2].reduce((s, e) => s + (c[e]! - centres[k]![e]!) * along[e]!, 0);
            (sum += at * at * c[3]!), (n += c[3]!);
          });
          return Math.sqrt(sum / Math.max(1, n));
        });
        // One spread of colour cut in two has its halves 1.3 (a bell) to 1.7 (a flat run) of their own widths apart.
        // Two shades far enough apart are two to the eye, even where one runs into the other.
        const by = Math.min(d / 0.06, Math.max(d / FAR, d / (1.75 * (spread[0]! + spread[1]!) + 1e-6)), Math.min(shares[i]!, shares[j]!) / 0.015);
        if (by < 1 && (!worst || by < worst.by)) worst = { i, j, by };
      }
    if (!worst) {
      // A little of a colour halfway between two others is where they meet, not a third.
      const between = centres.findIndex((c, j) =>
        centres.some((p, i) =>
          centres.some((q, k) => {
            if (i === j || k <= i || k === j || shares[j]! > 0.4 * Math.min(shares[i]!, shares[k]!)) return false;
            const t = [0, 1, 2].reduce((s, e) => s + (c[e]! - p[e]!) * (q[e]! - p[e]!), 0) / apart2(p, q);
            return t > 0.15 && t < 0.85 && apart2(c, [0, 1, 2].map((e) => p[e]! + t * (q[e]! - p[e]!))) < 0.04 ** 2;
          }),
        ),
      );
      if (between < 0) break;
      centres.splice(between, 1);
      shares = settle(10);
      continue;
    }
    const { i, j } = worst;
    const [a, b] = [shares[i]!, shares[j]!];
    centres[i] = [0, 1, 2].map((c) => (centres[i]![c]! * a + centres[j]![c]! * b) / (a + b)) as Three;
    centres.splice(j, 1);
    shares = settle(10);
  }
  return centres.map((at, j) => ({ at, share: shares[j]! })).sort((a, b) => b.share - a.share).map((c) => c.at);
}

/** The cubes of the material's that are a colour of its own: like none of the photograph's, beside a layer that is there without them. */
function strangers(cubes: Float64Array[], photo: Float64Array[], colours: Three[]): Set<number> {
  const [total, all] = [cubes, photo].map((list) => list.reduce((s, c) => s + c[3]!, 0)) as [number, number];
  const known = photo.filter((c) => c[3]! > all * 0.0003);
  const like = cubes.map((c) => known.some((k) => apart2(c, k) < 0.06 ** 2));
  const own = cubes.map((c) => nearest(c, colours));
  const out = new Set<number>();
  colours.forEach((_, j) => {
    const has = cubes.reduce((s, c, k) => (own[k] === j && like[k] ? s + c[3]! / total : s), 0);
    const should = photo.reduce((s, c) => (nearest(c, colours) === j ? s + c[3]! / all : s), 0);
    // Without them hardly any of the layer is left: they are the layer, in another shade.
    if (has > 0.5 * should) cubes.forEach((_, k) => own[k] === j && !like[k] && out.add(k));
  });
  return out;
}

/** The photograph's colours moved to the material's own shades of them: each pulled back to where it was, so an absent one stays put. */
function followed(cubes: Float64Array[], colours: Three[], not: Set<number>): Three[] {
  const total = cubes.reduce((s, c) => s + c[3]!, 0);
  const hold = 0.03 * total;
  let centres = colours;
  for (let k = 0; k < 15; k++) {
    const sums = colours.map((c) => Float64Array.of(c[0] * hold, c[1] * hold, c[2] * hold, hold));
    cubes.forEach((c, at) => {
      if (not.has(at)) return;
      const s = sums[nearest(c, centres)]!;
      for (let i = 0; i < 3; i++) s[i]! += c[i]! * c[3]!;
      s[3]! += c[3]!;
    });
    centres = sums.map((s) => [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!]);
  }
  return centres;
}

/** Each tile's pixels of each colour, with their sums, and last those of none. */
interface Coloured {
  /** For each colour (and none): each tile's count, then its sums. */
  tiles: Float64Array[];
  pixels: Float64Array;
}
function coloured({ lab, tile }: Measured["small"], cubes: Cubes, centres: Three[], not: Set<number>): Coloured {
  const tiles = Array.from({ length: centres.length + 1 }, () => new Float64Array(4 * COUNT));
  const pixels = new Float64Array(COUNT);
  const own = cubes.list.map((c, k) => (not.has(k) ? centres.length : nearest(c, centres)));
  for (let i = 0, p = 0; i < lab.length; i += 3, p++) {
    const row = tiles[own[cubes.of[p]!]!]!;
    const t = 4 * tile[p]!;
    row[t]!++;
    for (let c = 0; c < 3; c++) row[t + 1 + c]! += lab[i + c]!;
    pixels[tile[p]!]!++;
  }
  return { tiles, pixels };
}
function shareOf(c: Coloured, j: number, tiles: number[]): { share: number; off: number; at: Three | null } {
  let [n, all] = [0, 0];
  const sum = [0, 0, 0];
  for (const t of tiles) {
    (n += c.tiles[j]![4 * t]!), (all += c.pixels[t]!);
    for (let k = 0; k < 3; k++) sum[k]! += c.tiles[j]![4 * t + 1 + k]!;
  }
  const share = n / all;
  let apart = 0;
  for (const t of tiles) apart += (c.tiles[j]![4 * t]! / c.pixels[t]! - share) ** 2;
  return { share, off: Math.sqrt(apart / Math.max(1, tiles.length - 1) / tiles.length), at: n ? (sum.map((s) => s / n) as Three) : null };
}

/** How strong one band is over some tiles: in lightness, in colour, or in lightness where the surface is plain. */
const bandOf = (m: Measured, k: number, what: "light" | "colour" | "plain", tiles: number[]) => (what === "plain" ? plainOf(m.bands[k]!.plain, tiles) : spreadOf(m.bands[k]![what], m.bands[k]!.count, tiles));

/** The root of the mean square: one thing far off counts, where a mean would drown it among those that are alike. */
const together = (parts: number[]) => Math.sqrt(parts.reduce((s, x) => s + x * x, 0) / parts.length);

/** How far two pictures, or parts of them, are from each other: 0 alike, 1 nothing in common. Detail, shares, shades and grain count the same. */
function scored(a: Measured, b: Measured, ca: Coloured, cb: Coloured, ta: number[], tb: number[], from: number, to: number): number {
  const detail = (what: "light" | "colour" | "plain") => {
    const off: number[] = [];
    for (let k = from; k <= (what === "plain" ? Math.min(to, from + PLAIN - 1) : to); k++) {
      const [x, y] = [bandOf(a, k, what, ta).value, bandOf(b, k, what, tb).value];
      off.push(Math.min(1, Math.abs(Math.log2((x + UNSEEN / 4) / (y + UNSEEN / 4)))) * Math.min(1, Math.max(x, y) / (2 * UNSEEN)));
    }
    return together(off);
  };
  let [moved, shade] = [0, 0];
  const colours = ca.tiles.length - 1;
  for (let j = 0; j <= colours; j++) {
    const [p, q] = [shareOf(ca, j, ta), shareOf(cb, j, tb)];
    moved += Math.abs(p.share - q.share) / 2;
    if (j < colours && p.at && q.at) shade += Math.min(p.share, q.share) * Math.min(1, Math.sqrt(apart2(p.at, q.at)) / 0.1);
  }
  const [g, h] = [grainOf(a, ta, from, to), grainOf(b, tb, from, to)];
  return together([together([detail("light"), detail("plain"), detail("colour") * 0.7]), Math.min(1, 2 * moved), Math.min(1, shade), Math.min(1, Math.hypot(g.x - h.x, g.y - h.y))]);
}

const short = (x: number, digits = 2) => {
  const s = Number(x.toPrecision(digits));
  return s !== 0 && Math.abs(s) < 1e-4 ? s.toFixed(Math.min(12, digits - 1 - Math.floor(Math.log10(Math.abs(s))))).replace(/0+$/, "") : String(s);
};
const percent = (x: number) => `${Math.round(100 * x)} %`;

/** A colour in plain words. */
function named([L, a, b]: Three): string {
  const chroma = Math.hypot(a, b);
  const turn = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  if (chroma < 0.02) return L > 0.93 ? "white" : L < 0.22 ? "black" : `${L > 0.75 ? "pale " : L < 0.42 ? "dark " : ""}grey`;
  const brownish = L < 0.66 && turn > 35 && turn < 95;
  const hue = brownish ? "brown" : turn < 12 || turn >= 345 ? "pink" : turn < 45 ? "red" : turn < 75 ? "orange" : turn < 115 ? "yellow" : turn < 165 ? "green" : turn < 215 ? "blue green" : turn < 285 ? "blue" : "purple";
  return `${L > 0.78 ? "pale " : L < 0.42 ? "dark " : ""}${chroma < 0.05 ? `greyish ${hue}` : hue}`;
}
/** How one colour differs from another, in words: `is` the material's. */
function shadeWords(is: Three, should: Three): string {
  const [l, a, b] = [is[0] - should[0], is[1] - should[1], is[2] - should[2]];
  const words: [number, string][] = [
    [Math.abs(l), l > 0 ? "lighter" : "darker"],
    [Math.abs(a), a > 0 ? "redder" : "greener"],
    [Math.abs(b), b > 0 ? "yellower" : "bluer"],
  ];
  const [most] = words.sort((p, q) => q[0] - p[0]);
  return words.filter(([by]) => by > 0.015 && by > 0.4 * most![0]).map(([, w]) => w).join(" and ") || "slightly another shade";
}

function flattened(p: Picture): { lab: Float32Array[]; level: (gain: number) => void; mean: number; range: number } {
  const slow = slowLight(p);
  const flat = new Float32Array(p.data.length);
  let mean = 0;
  for (let y = 0; y < p.height; y++)
    for (let x = 0; x < p.width; x++) {
      const i = 3 * (y * p.width + x), by = 1 / slow.at(x, y);
      for (let c = 0; c < 3; c++) flat[i + c] = Math.max(0, p.data[i + c]!) * by;
      mean += luminance(flat[i]!, flat[i + 1]!, flat[i + 2]!);
    }
  const n = p.width * p.height;
  const lab = [0, 1, 2].map(() => new Float32Array(n));
  const level = (gain: number) => {
    for (let i = 0; i < n; i++) {
      const [L, a, b] = oklab(clamp01(flat[3 * i]! * gain), clamp01(flat[3 * i + 1]! * gain), clamp01(flat[3 * i + 2]! * gain));
      (lab[0]![i] = L), (lab[1]![i] = a), (lab[2]![i] = b);
    }
  };
  return { lab, level, mean: mean / n, range: slow.range };
}

/** The two pictures, of one size and one scale, held against each other. */
export function comparePictures(material: Picture, photo: Picture, { across, unit, photoPixels = 1 }: CompareAsk): Comparison {
  const { width, height } = photo;
  if (material.width !== width || material.height !== height) throw new Error("The two pictures have to be of one size.");
  if (Math.min(width, height) < LEAST) throw new Error(`The photograph's crop is ${width} × ${height} pixels: too few to compare (at least ${LEAST} on its short side, better ${FEW * 2} or more).`);
  const pixel = across / width;
  const warnings: string[] = [];
  const size = (x: number) => `${short(x)} ${unit}`;

  const [p, m] = [flattened(photo), flattened(material)];
  for (const [which, of] of [["photograph", p], ["material", m]] as const) if (of.mean < 1e-5) throw new Error(`The ${which} is black throughout: there is nothing to compare.`);
  p.level(1);
  const mp = measured(p.lab, width, height);
  const cubes = cubesOf(mp.small);
  const colours = mainColours(cubes.list);
  // Level by the mean first, then by the layers both have (the middle one, by how much they cover): more of a dark layer makes a
  // surface darker, and its pale layer no lighter.
  let gain = p.mean / m.mean;
  const matched = (small: Measured["small"]) => {
    const mine = cubesOf(small);
    const odds = strangers(mine.list, cubes.list, colours);
    return coloured(small, mine, followed(mine.list, colours, odds), odds);
  };
  const cp = coloured(mp.small, cubes, colours, new Set());
  for (let turn = 0; turn < 3; turn++) {
    m.level(gain);
    const now = matched(smallOf(m.lab, width, height));
    const layers = colours.flatMap((_, j) => {
      const [a, b] = [shareOf(cp, j, ALL), shareOf(now, j, ALL)];
      return a.at && b.at ? [{ by: luminance(...linearOf(a.at)) / Math.max(1e-5, luminance(...linearOf(b.at))), weight: Math.min(a.share, b.share) }] : [];
    });
    layers.sort((a, b) => a.by - b.by);
    const half = layers.reduce((s, l) => s + l.weight, 0) / 2;
    let sum = 0;
    const by = layers.find((l) => (sum += l.weight) >= half)?.by ?? 1;
    if (half < 0.1 || Math.abs(by - 1) < 0.02) break;
    gain *= by;
    if (turn === 2) m.level(gain);
  }
  if (gain > 4 || gain < 0.25) warnings.push(`The material is ${short(Math.max(gain, 1 / gain))} times ${gain > 1 ? "darker" : "lighter"} than the photograph. That is taken for the photograph's exposure and counted in nothing below: see that it is.`);
  const mm = measured(m.lab, width, height);
  const cm = matched(mm.small);

  // The sizes both can show. A photograph's own pixels are soft (its lens, its sensor's pattern, its compression), so a
  // mark has to be over two of them wide.
  const to = mp.bands.length - 1;
  let from = photoPixels >= 2 ? 0 : 1;
  const light = (of: Measured, k: number) => spreadOf(of.bands[k]!.light, of.bands[k]!.count, ALL);
  // In a sharp photograph each size is at least three quarters as strong as the one twice as wide (measured on fourteen surfaces); in a
  // blurred or an enlarged one the finest falls to under half.
  let blurred = false;
  while (from < to - 1 && light(mp, from + 1).value > UNSEEN && light(mp, from).value < 0.5 * light(mp, from + 1).value) from++, (blurred = true);
  const edge = (k: number) => FINEST * 2 ** k * pixel;
  const compared = { from: edge(from), to: edge(to + 1) };

  if (Math.min(width, height) < FEW) warnings.push(`The crop is only ${width} × ${height} pixels: nothing finer than ${size(compared.from)} can be compared, and the rest is rough. A larger crop tells more.`);
  if (blurred) warnings.push(`The photograph shows almost nothing finer than ${size(compared.from)}: it is blurred or enlarged there, or the surface is that smooth. Those sizes aren't compared, so nothing is known of them.`);
  if (p.range > 1.6) warnings.push(`The photograph is unevenly lit: its slow change of light, ${p.range.toFixed(1)} times from its darkest side to its brightest, was divided out. If that is the surface's own colour changing, crop a part without it; a sharp shadow isn't taken out at all.`);
  let clipped = 0;
  for (let i = 0; i < photo.data.length; i += 3) if (Math.min(photo.data[i]!, photo.data[i + 1]!, photo.data[i + 2]!) > 0.98 || Math.max(photo.data[i]!, photo.data[i + 1]!, photo.data[i + 2]!) < 0.0008) clipped++;
  if ((3 * clipped) / photo.data.length > 0.05) warnings.push(`${percent((3 * clipped) / photo.data.length)} of the photograph is pure white or black: what was there is lost, and its detail and colours read too low.`);

  const found: { by: number; says: string }[] = [];
  const alike: string[] = [];

  // Detail.
  const rows = (what: "light" | "colour" | "plain") => {
    const out: (DetailRow & { sure: boolean })[] = [];
    for (let k = from; k <= (what === "plain" ? Math.min(to, from + PLAIN - 1) : to); k++) {
      const [a, b] = [bandOf(mp, k, what, ALL), bandOf(mm, k, what, ALL)];
      // Two spreads too faint to see are alike, whatever their ratio.
      const ratio = (b.value + UNSEEN / 20) / (a.value + UNSEEN / 20);
      const off = 2 * Math.hypot(a.off, b.off);
      out.push({ from: edge(k), to: edge(k + 1), photo: a.value, material: b.value, ratio, margin: Math.max(1.25, Math.exp(off)), faint: Math.max(a.value, b.value) <= UNSEEN, sure: Math.max(a.value, b.value) > UNSEEN && Math.abs(Math.log(ratio)) > Math.max(Math.log(1.25), off) });
    }
    return out;
  };
  const detail = { lightness: rows("light"), plain: rows("plain"), colour: rows("colour") };
  // The plain places are said by themselves only where the whole doesn't say it already.
  detail.plain.forEach((plain, i) => {
    const row = detail.lightness[i]!;
    const [whole, own] = [Math.log2(row.ratio), Math.log2(plain.ratio)];
    if (row.sure && Math.sign(whole) === Math.sign(own) && Math.abs(own) < Math.abs(whole) + 0.6) plain.sure = false;
  });
  const times = (r: number) => (r < 0.05 ? "almost absent beside the photo's" : r < 0.44 ? `${short(r)} of the photo's` : r < 0.57 ? "about half the photo's" : r < 1 ? `${short(r)} of the photo's` : r < 1.8 ? `${short(r)} times the photo's` : r < 2.25 ? "about twice the photo's" : `${short(r)} times the photo's`);
  for (const [what, list] of [["detail", detail.lightness], ["detail between the edges", detail.plain], ["colour variation", detail.colour]] as const) {
    // Neighbouring sizes that are off the same way are one thing to say.
    for (let i = 0; i < list.length; ) {
      if (!list[i]!.sure) {
        i++;
        continue;
      }
      const way = Math.sign(Math.log(list[i]!.ratio));
      let j = i;
      while (j + 1 < list.length && list[j + 1]!.sure && Math.sign(Math.log(list[j + 1]!.ratio)) === way && Math.abs(Math.log2(list[j + 1]!.ratio / list[i]!.ratio)) < 1) j++;
      const run = list.slice(i, j + 1);
      const ratio = Math.exp(run.reduce((s, r) => s + Math.log(r.ratio), 0) / run.length);
      const place = i === 0 ? `finer than ${size(run.at(-1)!.to)}` : j === detail.lightness.length - 1 ? `coarser than ${size(run[0]!.from)}` : `from ${size(run[0]!.from)} to ${size(run.at(-1)!.to)}`;
      const seen = Math.min(1, Math.max(...run.map((r) => Math.max(r.photo, r.material))) / (4 * UNSEEN));
      const whole = run.length === detail.lightness.length;
      found.push({ by: Math.min(2, Math.abs(Math.log2(ratio))) * seen * (what === "colour variation" ? 0.7 : 1), says: `The ${what}${whole ? ", at every size," : ` ${place}`} is ${times(ratio)}: ${what === "detail between the edges" ? (ratio < 1 ? "the plain places are too smooth" : "the plain places are too busy") : ratio < 1 ? "too weak" : "too strong"}.` });
      i = j + 1;
    }
    if (what !== "detail between the edges" && list.every((r) => r.faint || Math.abs(Math.log(r.ratio)) <= Math.log(r.margin))) alike.push(`the ${what} at every size`);
  }

  // Colours: how much each covers, and its shade.
  const table: ColourRow[] = [];
  // Layers of one name, but for how light it says they are, are told apart by which is the darker.
  const names = colours.map(named);
  const bare = (name: string) => name.replace(/^(pale|dark) /, "");
  const called = names.map((name, j) => {
    const alikes = colours.filter((_, k) => bare(names[k]!) === bare(name)).sort((a, b) => a[0] - b[0]);
    if (alikes.length < 2) return name;
    const [at, last] = [alikes.indexOf(colours[j]!), alikes.length - 1];
    const rank = last === 1 ? ["darker", "lighter"][at]! : at === 0 ? "darkest" : at === last ? "lightest" : last === 2 ? "middle" : at === 1 ? "2nd darkest" : at === 2 ? "3rd darkest" : `${at + 1}th darkest`;
    return `${rank} ${bare(name)}`;
  });
  const many = colours.length > 1;
  let [shares, shades] = [false, false];
  colours.forEach((_, j) => {
    const [a, b] = [shareOf(cp, j, ALL), shareOf(cm, j, ALL)];
    // Hardly a pixel of it: missing, with no shade to speak of.
    const missing = b.share <= 0.005 || b.share < 0.1 * a.share;
    const should = a.at ?? colours[j]!, is = missing ? null : b.at;
    const name = `${called[j]!} (${hexOf(should)})`;
    const off = 2 * Math.hypot(a.off, b.off);
    const [ls, li] = [linearOf(should), is && linearOf(is)];
    table.push({ name: called[j]!, photo: { colour: hexOf(should), share: a.share }, material: { colour: is && hexOf(is), share: b.share }, margin: 100 * off, toPhoto: li && ([0, 1, 2].map((c) => Math.min(20, Math.max(DARK, ls[c]!) / Math.max(DARK, li[c]!))) as Three) });
    const by = b.share - a.share;
    // A layer that is there and here isn't is a difference however little it covers, as a colour too many is.
    if (many && missing && a.share > Math.max(0.02, off)) (shares = true), found.push({ by: 0.5 + a.share / 0.2, says: `The photo's ${name}, ${percent(a.share)} of it, is missing.` });
    else if (many && Math.abs(by) > Math.max(0.05, off)) (shares = true), found.push({ by: Math.abs(by) / 0.2, says: `The ${name} covers ${percent(b.share)}, the photo's ${percent(a.share)}: ${by < 0 ? "too little" : "too much"}.` });
    const shade = is ? Math.sqrt(apart2(should, is)) : 0;
    if (is && shade > SHADE) (shades = true), found.push({ by: (shade / 0.08) * Math.sqrt(Math.min(1, 2 * Math.max(a.share, b.share))), says: `${many ? `The photo's ${name}` : `The colour, ${name} in the photo,`} is ${hexOf(is)} here: ${shadeWords(is, should)}.` });
  });
  if (many && !shares) alike.push("how much each colour covers");
  if (!shades) alike.push(many ? "the colours' shades" : "the colour");
  const [none, odd] = [shareOf(cp, colours.length, ALL), shareOf(cm, colours.length, ALL)];
  const extra = odd.at && odd.share - none.share > 0.02 ? { colour: hexOf(odd.at), share: odd.share } : undefined;
  if (extra) found.push({ by: 0.3 + (odd.share - none.share) / 0.2, says: `${percent(odd.share)} of it is a colour the photo doesn't have, mostly ${named(odd.at!)} (${extra.colour}).` });

  // Tones: how they lie between the darkest and the lightest, whatever those are. Of flat layers the lean says no more than their shares do.
  const [tp, tm] = [tonesOf(mp.small), tonesOf(mm.small)];
  if (tp.at[4]! - tp.at[0]! > 6 * UNSEEN && tm.at[4]! - tm.at[0]! > 6 * UNSEEN) {
    const [middle, lean] = [tm.middle - tp.middle, tm.lean - tp.lean];
    if (Math.abs(middle) > Math.max(0.12, 2.5 * Math.hypot(tp.off.middle, tm.off.middle))) {
      const [here, there] = [`${percent(tm.middle)} of it`, `${percent(tp.middle)} of the photo`];
      found.push({ by: 0.4 + 2 * Math.abs(middle), says: middle < 0 ? `The tones fall more into two, a light and a dark: ${here} lies in the middle between them, ${there}.` : `The middle tones are too many: ${here} lies between its lights and darks, ${there}.` });
    }
    if (!(shares && Math.max(tm.middle, tp.middle) < 0.12) && Math.abs(lean) > Math.max(0.2, 2.5 * Math.hypot(tp.off.lean, tm.off.lean))) {
      const marks = (l: number) => (l > 0 ? "light marks on a darker ground" : "dark marks on a lighter ground");
      const apart = Math.min(Math.abs(tm.lean), Math.abs(tp.lean)) > 0.05 && Math.sign(tm.lean) !== Math.sign(tp.lean);
      found.push({ by: 0.4 + Math.abs(lean), says: apart ? `It is ${marks(tm.lean)}, the photo ${marks(tp.lean)}.` : Math.abs(tm.lean) > Math.abs(tp.lean) ? `It is more ${marks(tm.lean)} than the photo is: they are fewer or stand out further.` : `The photo is more ${marks(tp.lean)} than this is: there they are fewer or stand out further.` });
    }
  }

  // Grain.
  const [gp, gm] = [grainOf(mp, ALL, from, to), grainOf(mm, ALL, from, to)];
  const read = (g: { x: number; y: number; off: number }): Grain & { sure: number } => {
    const strength = Math.hypot(g.x, g.y);
    const has = strength > Math.max(0.15, 3 * g.off);
    return { angle: has ? (((Math.atan2(g.y, g.x) * 90) / Math.PI) % 180 + 180) % 180 : null, strength, sure: has ? ((2 * g.off) / strength / 2) * (180 / Math.PI) : 90 };
  };
  const [rp, rm] = [read(gp), read(gm)];
  const direction = (a: number) => {
    const r = Math.round(a) % 180;
    return r === 0 ? "across" : r === 90 ? "up and down" : `${r}° from across, rising to the ${r < 90 ? "right" : "left"}`;
  };
  if (rp.angle !== null && rm.angle !== null) {
    const turn = ((rm.angle - rp.angle + 270) % 180) - 90;
    const off = Math.abs(turn);
    if (off > Math.max(5, Math.hypot(rp.sure, rm.sure))) found.push({ by: 0.2 + off / 30, says: `The grain runs ${Math.round(off)}° off the photo's: turn it ${turn > 0 ? "clockwise" : "anticlockwise"} (the photo's runs ${direction(rp.angle)}).` });
    else {
      const by = rm.strength - rp.strength;
      if (Math.abs(by) > Math.max(0.15, 2 * Math.hypot(gp.off, gm.off))) found.push({ by: Math.abs(by) * 2, says: `The grain runs the photo's way but is ${by < 0 ? "weaker" : "stronger"} (${short(rm.strength)}, the photo's ${short(rp.strength)}; 1 is every line parallel).` });
      else alike.push("the grain's direction and strength");
    }
  } else if (Math.hypot(gp.x - gm.x, gp.y - gm.y) < Math.max(0.15, 3 * Math.hypot(gp.off, gm.off))) alike.push(rp.angle === null && rm.angle === null ? "no grain in either" : "hardly a grain in either");
  else if (rp.angle !== null) found.push({ by: 0.4 + 2 * rp.strength, says: `The photo has a grain, running ${direction(rp.angle)} (strength ${short(rp.strength)}); this has none.` });
  else if (rm.angle !== null) found.push({ by: 0.4 + 2 * rm.strength, says: `This has a grain, running ${direction(rm.angle)} (strength ${short(rm.strength)}); the photo has none.` });

  // What the same material scores: the photograph's halves, side by side and one over the other.
  const half = (test: (t: number) => boolean) => [ALL.filter(test), ALL.filter((t) => !test(t))] as const;
  const halves = [half((t) => t % TILES < TILES / 2), half((t) => t < COUNT / 2)].map(([a, b]) => scored(mp, mp, cp, cp, a, b, from, to));
  const photoHalves = (halves[0]! + halves[1]!) / 2;
  if (photoHalves > 0.2) warnings.push("The photograph's own halves differ much from each other: the crop holds too few of its largest marks, or two materials. The shares and the coarse sizes are rough; a wider crop, or one of a single material, tells more.");

  const difference = scored(mm, mp, cm, cp, ALL, ALL, from, to);
  if (!found.length && difference > 1.5 * photoHalves && difference > 0.03) {
    const [size, row] = (["lightness", "plain", "colour"] as const)
      .flatMap((what) => detail[what].filter((r) => Math.max(r.photo, r.material) > UNSEEN).map((r) => [what, r] as const))
      .reduce((a, b) => (Math.abs(Math.log(b[1].ratio)) > Math.abs(Math.log(a[1].ratio)) ? b : a), ["lightness", detail.lightness[0]!] as const);
    found.push({ by: 0, says: `Nothing is off beyond chance by itself, but together it is further from the photo than the photo's halves are from each other. Furthest: the ${size === "colour" ? "colour variation" : size === "plain" ? "detail between the edges" : "detail"} from ${short(row.from)} to ${short(row.to)} ${unit}, ${short(row.ratio)} of the photo's.` });
  }

  const tidy = (row: DetailRow): DetailRow => ({ from: Number(short(row.from, 3)), to: Number(short(row.to, 3)), photo: Number(row.photo.toFixed(4)), material: Number(row.material.toFixed(4)), ratio: Number(row.ratio.toFixed(2)), margin: Number(row.margin.toFixed(2)), faint: row.faint });
  const grain = ({ angle, strength }: Grain): Grain => ({ angle: angle === null ? null : Math.round(angle) % 180, strength: Number(strength.toFixed(2)) });
  return {
    says: found.sort((a, b) => b.by - a.by).map((f) => f.says),
    alike,
    warnings,
    difference: Number(difference.toFixed(3)),
    photoHalves: Number(photoHalves.toFixed(3)),
    compared: { from: Number(short(compared.from, 3)), to: Number(short(compared.to, 3)) },
    detail: { lightness: detail.lightness.map(tidy).reverse(), plain: detail.plain.map(tidy).reverse(), colour: detail.colour.map(tidy).reverse() },
    colours: table.map((r) => ({ ...r, photo: { ...r.photo, share: Number(r.photo.share.toFixed(3)) }, material: { ...r.material, share: Number(r.material.share.toFixed(3)) }, margin: Number(r.margin.toFixed(1)), toPhoto: r.toPhoto && (r.toPhoto.map((x) => Number(x.toFixed(2))) as Three) })),
    ...(extra && { extra: { ...extra, share: Number(extra.share.toFixed(3)) } }),
    tones: { photo: tp.at.map((x) => Number(x.toFixed(3))), material: tm.at.map((x) => Number(x.toFixed(3))) },
    grain: { photo: grain(rp), material: grain(rm) },
    light: { photo: Number(p.mean.toPrecision(3)), material: Number(m.mean.toPrecision(3)), gain: Number(gain.toPrecision(4)) },
  };
}
