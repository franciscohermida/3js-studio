// The look record: a scene's finish, from the render's linear light to the picture, kept in the scene's document and read
// by every output: the frame window for stills and film, and the real-time post. One record, so a change to the finish
// reaches both, and one implementation of each step: the steps below are written once against `LookMath`, an arithmetic
// with no renderer in it (this package stays free of three.js), which @3js-studio/realtime builds as TSL nodes for both the
// frame window and the real-time post. The bloom's blur and the grain's noise are the record's numbers done two ways: the
// frame window at full size, the post at a frame budget.
//
// The layers, in the order they apply: a Clamp on the light as it is read, Exposure, White Balance, Hue / Saturation, Color
// Balance (V-Ray's VFB layers, as the frame window had them), then Bloom, Cool Shadows, Toe, Filmic, Shoulder and Vignette on the linear light, the display's
// encoding, and Grain after it. Each can be switched off and is off by default; switched on, it starts at values
// that suit a dark scene with amber light.

export type Rgb = [number, number, number];
export type Tonemap = "linear" | "hable" | "ampas" | "hejlDawson" | "agx" | "neutral";
export type DisplayProfile = "srgb" | "gamma22" | "none";

export interface LookRecord {
  /** The render's light held under `max` as it is read, before anything else: a glint's few pixels can't outweigh the bloom. */
  clamp: { on: boolean; max: number };
  /** In stops, with Reinhard's highlight burn (1 leaves it linear) and a contrast about middle grey. */
  exposure: { on: boolean; exposure: number; highlightBurn: number; contrast: number };
  /** Kelvin; tint toward green (+) or magenta (−). */
  whiteBalance: { on: boolean; temperature: number; tint: number };
  hueSat: { on: boolean; hue: number; saturation: number; lightness: number };
  colorBalance: { on: boolean; red: number; green: number; blue: number };
  /**
   * The light above a luminance, ramped up to 1.5 times, blurred at each size (a Gaussian's sigma in pixels of a frame 1080
   * wide, scaling with the width) and mixed by its weight, tinted, and `strength` of it added.
   */
  bloom: { on: boolean; threshold: number; strength: number; tint: Rgb; sizes: { sigma: number; weight: number }[] };
  /** Below about `below` (linear luminance) the colour moves up to `strength` toward `color` times its luminance, where it isn't already warm. */
  coolShadows: { on: boolean; strength: number; below: number; color: Rgb };
  /** A lift, then x² / (x + toe): the last of the grey crushed so the void is black. */
  toe: { on: boolean; toe: number; lift: Rgb };
  /** A tone curve on each channel. */
  filmic: {
    on: boolean;
    type: Tonemap;
    highlightBurn: number;
    shoulder: number;
    linear: number;
    angle: number;
    toe: number;
    whitePoint: number;
    gamma: number;
    clamp: boolean;
  };
  /**
   * A shoulder on the brightest channel, the others scaled with it, so amber stays amber where Filmic, working on each channel,
   * would turn it yellow: above `start`, start + range·(1 − e^(−(x − start) / start)). Only from `paleFrom` up does it go pale,
   * toward `paleTint`, at most `paleMost` of the way, reached `paleOver` above it.
   */
  shoulder: { on: boolean; start: number; range: number; paleFrom: number; paleOver: number; paleMost: number; paleTint: Rgb };
  /**
   * d is 0 at the centre and 1 in the corners. "smooth" (V-Ray's): darkens from 1 − size outwards over the feather, by strength.
   * "power": 1 − strength·d^power.
   */
  vignette: { on: boolean; shape: "smooth" | "power"; size: number; feather: number; strength: number; power: number };
  /**
   * After the display's encoding, the same for the three channels: normal noise, blurred by `size` (sigma in pixels of a frame
   * 1080 wide), times amount·(0.35 + √v·(1 − 0.7v)), new each frame. It also keeps the dark areas from banding.
   */
  grain: { on: boolean; amount: number; size: number };
}

export const LOOK_LAYERS = ["clamp", "exposure", "whiteBalance", "hueSat", "colorBalance", "bloom", "coolShadows", "toe", "filmic", "shoulder", "vignette", "grain"] as const;
export type LookLayer = (typeof LOOK_LAYERS)[number];

export const defaultLook = (): LookRecord => ({
  clamp: { on: false, max: 8 },
  exposure: { on: false, exposure: 0, highlightBurn: 1, contrast: 0 },
  whiteBalance: { on: false, temperature: 6500, tint: 0 },
  hueSat: { on: false, hue: 0, saturation: 0, lightness: 0 },
  colorBalance: { on: false, red: 0, green: 0, blue: 0 },
  bloom: { on: false, threshold: 0.3, strength: 0.3, tint: [1, 0.62, 0.3], sizes: [{ sigma: 5, weight: 0.4 }, { sigma: 18, weight: 0.35 }, { sigma: 60, weight: 0.25 }] },
  coolShadows: { on: false, strength: 0.65, below: 0.012, color: [0.62, 1.08, 1.18] },
  toe: { on: false, toe: 0.0006, lift: [0.00036, 0.0006, 0.0006] },
  filmic: { on: false, type: "hable", highlightBurn: 1, shoulder: 0.15, linear: 0.15, angle: 0.1, toe: 0.2, whitePoint: 11.2, gamma: 1, clamp: true },
  shoulder: { on: false, start: 0.6, range: 0.4, paleFrom: 2.5, paleOver: 6, paleMost: 0.5, paleTint: [1, 0.86, 0.62] },
  vignette: { on: false, shape: "smooth", size: 0.3, feather: 0.8, strength: 1, power: 2.4 },
  grain: { on: false, amount: 0.01, size: 0.8 },
});

/** As a document keeps it: each layer's settings, any left out at their defaults. */
export type StoredLook = { [K in LookLayer]?: Partial<LookRecord[K]> };

/** The whole record from what a document keeps (none: every layer off). */
export function lookOf(stored: StoredLook | undefined | null): LookRecord {
  const look = defaultLook();
  if (!stored) return look;
  for (const layer of LOOK_LAYERS) {
    const s = stored[layer];
    if (s && typeof s === "object") Object.assign(look[layer], s);
  }
  return look;
}

const TONEMAPS: readonly Tonemap[] = ["linear", "hable", "ampas", "hejlDawson", "agx", "neutral"];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Far past any setting that means something, so a document can't carry a number that breaks a shader. */
const BIG = 1e6;

/** The first problem with a stored record, or null when it is whole. */
export function lookProblem(stored: unknown): string | null {
  if (!isObject(stored)) return "the look is malformed";
  const defaults = defaultLook() as unknown as Record<string, Record<string, unknown>>;
  for (const [layer, settings] of Object.entries(stored)) {
    const d = defaults[layer];
    if (!d) return `the look has no layer ${layer}`;
    if (!isObject(settings)) return `the look's ${layer} is malformed`;
    for (const [key, v] of Object.entries(settings)) {
      const was = d[key];
      const bad = `the look's ${layer} ${key} is malformed`;
      if (was === undefined) return `the look's ${layer} has no setting ${key}`;
      if (typeof was === "boolean" && typeof v !== "boolean") return bad;
      if (typeof was === "number" && !(typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= BIG)) return bad;
      if (key === "type" && !TONEMAPS.includes(v as Tonemap)) return bad;
      if (key === "shape" && v !== "smooth" && v !== "power") return bad;
      if (Array.isArray(was) && key !== "sizes" && !(Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === "number" && Number.isFinite(c) && Math.abs(c) <= BIG))) return bad;
      if (key === "sizes") {
        if (!Array.isArray(v) || v.length > 6) return bad;
        for (const size of v) if (!isObject(size) || !(Number.isFinite(size.sigma) && (size.sigma as number) > 0 && (size.sigma as number) <= 1000) || !(Number.isFinite(size.weight) && Math.abs(size.weight as number) <= BIG)) return bad;
      }
    }
  }
  return null;
}

// ---- What a renderer builds: the record's shape (which steps run), and its numbers ---------------------------------------

/** Which steps run, and how: a change here rebuilds the real-time shader and the frame window's loop; numbers don't. */
export interface LookShape {
  clamp: boolean;
  exposure: boolean;
  burn: boolean;
  contrast: boolean;
  hueSat: boolean;
  hue: boolean;
  /** How many sizes the bloom has, 0 with it off. */
  bloom: number;
  cool: boolean;
  toe: boolean;
  filmic: Tonemap | null;
  filmicBurn: boolean;
  shoulder: boolean;
  vignette: "smooth" | "power" | null;
  grain: boolean;
}

export function lookShape(look: LookRecord): LookShape {
  const bloomSizes = look.bloom.sizes.filter((s) => s.sigma > 0).length;
  return {
    clamp: look.clamp.on,
    exposure: look.exposure.on,
    burn: look.exposure.on && look.exposure.highlightBurn < 1,
    contrast: look.exposure.on && look.exposure.contrast !== 0,
    hueSat: look.hueSat.on,
    hue: look.hueSat.on && look.hueSat.hue !== 0,
    bloom: look.bloom.on ? bloomSizes : 0,
    cool: look.coolShadows.on,
    toe: look.toe.on,
    filmic: look.filmic.on ? look.filmic.type : null,
    filmicBurn: look.filmic.on && look.filmic.type === "linear" && look.filmic.highlightBurn < 1,
    shoulder: look.shoulder.on,
    vignette: look.vignette.on ? look.vignette.shape : null,
    grain: look.grain.on,
  };
}

/** A blackbody's colour at `kelvin` (Tanner Helland's fit), linear, normalised to its green. */
function blackbody(kelvin: number): Rgb {
  const t = Math.min(Math.max(kelvin, 1000), 40000) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const lin = (v: number) => (Math.min(Math.max(v, 0), 255) / 255) ** 2.2;
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)];
  return [lr / lg, 1, lb / lg];
}

const HABLE_E = 0.02;
const HABLE_F = 0.3;

/**
 * The record's numbers as the steps read them, each worked out once from the settings (gains, the hue's rotation, the
 * curve's white). `previewStops` is the frame window's Preview Exposure: how an image is looked at, never part of the look.
 */
export function lookParams(look: LookRecord, previewStops = 0) {
  const e = look.exposure;
  const gain = (e.on ? 2 ** e.exposure : 1) * 2 ** previewStops;
  // Below about 1900 K the blackbody has no blue at all: a floor keeps the gain finite.
  const kelvin = look.whiteBalance.on ? blackbody(look.whiteBalance.temperature) : ([1, 1, 1] as Rgb);
  const wb: Rgb = look.whiteBalance.on ? (blackbody(6500).map((n, k) => n / Math.max(kelvin[k]!, 1e-3)) as Rgb) : [1, 1, 1];
  if (look.whiteBalance.on) wb[1] *= 1 + 0.3 * look.whiteBalance.tint;
  const cb = look.colorBalance;
  const balance: Rgb = cb.on ? [1 + 0.5 * cb.red, 1 + 0.5 * cb.green, 1 + 0.5 * cb.blue] : [1, 1, 1];
  // White Balance and Color Balance are per-channel gains; with Hue / Saturation off they are one.
  const hs = look.hueSat;
  const g1: Rgb = hs.on ? wb : [wb[0] * balance[0], wb[1] * balance[1], wb[2] * balance[2]];
  const g2: Rgb = hs.on ? balance : [1, 1, 1];
  // Hue turns about the grey axis (a rotation matrix in RGB), as Photoshop's does.
  const h = hs.on ? (hs.hue * Math.PI) / 180 : 0;
  const [cosH, sinH] = [Math.cos(h), Math.sin(h)];
  const third = 1 / 3;
  const sq = Math.sqrt(third);
  const f = look.filmic;
  const [A, B, C, D] = [f.shoulder, f.linear, f.angle, Math.max(f.toe, 1e-4)];
  const hable = (v: number) => (v * (A * v + C * B) + D * HABLE_E) / (v * (A * v + B) + D * HABLE_F) - HABLE_E / HABLE_F;
  const bl = look.bloom;
  const v = look.vignette;
  const s = look.shoulder;
  return {
    clampMax: Math.max(look.clamp.max, 0),
    gain,
    burn: e.highlightBurn,
    contrast: e.contrast,
    g1r: g1[0], g1g: g1[1], g1b: g1[2],
    g2r: g2[0], g2g: g2[1], g2b: g2[2],
    h0: cosH + (1 - cosH) * third,
    h1: third * (1 - cosH) - sq * sinH,
    h2: third * (1 - cosH) + sq * sinH,
    saturation: 1 + hs.saturation,
    lightUp: Math.max(hs.lightness, 0),
    lightDown: Math.min(hs.lightness, 0),
    bloomThreshold: bl.threshold,
    bloomSpan: Math.max(1 - bl.threshold, 1e-4),
    bloomR: bl.strength * bl.tint[0], bloomG: bl.strength * bl.tint[1], bloomB: bl.strength * bl.tint[2],
    coolStrength: look.coolShadows.strength,
    coolBelow: Math.max(look.coolShadows.below, 1e-6),
    coolR: look.coolShadows.color[0], coolG: look.coolShadows.color[1], coolB: look.coolShadows.color[2],
    toe: Math.max(look.toe.toe, 0),
    liftR: look.toe.lift[0], liftG: look.toe.lift[1], liftB: look.toe.lift[2],
    filmicBurn: f.highlightBurn,
    hableA: A, hableB: B, hableCB: C * B, hableDE: D * HABLE_E, hableDF: D * HABLE_F,
    hableWhite: 1 / hable(Math.max(f.whitePoint, 1e-3)),
    filmicPower: 1 / Math.max(f.gamma, 1e-3),
    shoulderStart: Math.max(s.start, 1e-4),
    shoulderRange: s.range,
    paleFrom: s.paleFrom,
    paleOver: Math.max(s.paleOver, 1e-4),
    paleMost: s.paleMost,
    paleR: s.paleTint[0], paleG: s.paleTint[1], paleB: s.paleTint[2],
    vignetteStart: 1 - v.size,
    vignetteFeather: Math.max(v.feather, 1e-3),
    vignetteStrength: v.strength,
    vignettePower: v.power,
    grain: look.grain.amount,
  };
}
export type LookParams = ReturnType<typeof lookParams>;
export type LookParam = keyof LookParams;

// ---- Sizes: how each output blurs to the same result ---------------------------------------------------------------------

/** Rounds halves to even, for a box's radius. */
const roundHalfEven = (x: number) => {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
};

/**
 * A blur of `sigma` pixels as the frame window does it: three box blurs of radius `radius` across and
 * down (0: no blur at all, below half a pixel). Their sum is a Gaussian of variance radius·(radius + 1), what the real-time
 * post blurs by (`sigma` returned), so both blur alike.
 */
export function boxBlurOf(sigma: number): { radius: number; sigma: number } {
  const r = (Math.sqrt(4 * sigma * sigma + 1) - 1) / 2;
  if (r < 0.5) return { radius: 0, sigma: 0 };
  const radius = Math.max(1, roundHalfEven(r));
  return { radius, sigma: Math.sqrt(radius * (radius + 1)) };
}

/** Pixel sizes in the record are for a frame 1080 wide. */
export const lookScale = (width: number) => width / 1080;

// ---- The steps, written once ------------------------------------------------------------------------------------------

/**
 * The arithmetic the steps are written in: `T` a TSL node in @3js-studio/realtime (LookUniforms). `gt` gives a condition for
 * `sel`; `v` keeps a value to use more than once.
 */
export interface LookMath<T> {
  n(value: number): T;
  p(name: LookParam): T;
  add(a: T, b: T): T;
  sub(a: T, b: T): T;
  mul(a: T, b: T): T;
  div(a: T, b: T): T;
  min(a: T, b: T): T;
  max(a: T, b: T): T;
  exp(a: T): T;
  log2(a: T): T;
  pow(a: T, b: T): T;
  sqrt(a: T): T;
  gt(a: T, b: T): T;
  sel(cond: T, whenTrue: T, whenFalse: T): T;
  v(a: T): T;
}
export type Rgb3<T> = [T, T, T];

const clamp = <T>(o: LookMath<T>, x: T, lo: number, hi: number) => o.min(o.max(x, o.n(lo)), o.n(hi));
const luma = <T>(o: LookMath<T>, [r, g, b]: Rgb3<T>) => o.v(o.add(o.add(o.mul(r, o.n(0.2126)), o.mul(g, o.n(0.7152))), o.mul(b, o.n(0.0722))));
const each = <T>(c: Rgb3<T>, f: (x: T, k: 0 | 1 | 2) => T): Rgb3<T> => [f(c[0], 0), f(c[1], 1), f(c[2], 2)];
const RGB = ["R", "G", "B"] as const;
/** Reinhard's burn, as V-Ray's: 1 leaves the image linear, 0 is fully exponential. */
const burn = <T>(o: LookMath<T>, x: T, k: T) => o.add(o.mul(k, x), o.mul(o.sub(o.n(1), k), o.sub(o.n(1), o.exp(o.sub(o.n(0), x)))));

/** Clamp, Exposure, White Balance, Hue / Saturation and Color Balance: what the bloom then sees. */
export function lookBefore<T>(o: LookMath<T>, s: LookShape, color: Rgb3<T>): Rgb3<T> {
  let c = each(color, (x) => {
    const y = o.max(x, o.n(0));
    return o.v(o.mul(s.clamp ? o.min(y, o.p("clampMax")) : y, o.p("gain")));
  });
  if (s.exposure) {
    c = each(c, (x) => {
      let y = s.burn ? o.v(burn(o, x, o.p("burn"))) : x;
      // Contrast about middle grey, in log space.
      if (s.contrast) y = o.v(o.sel(o.gt(y, o.n(0)), o.mul(o.n(0.18), o.pow(o.div(o.max(y, o.n(1e-20)), o.n(0.18)), o.add(o.n(1), o.p("contrast")))), o.n(0)));
      return y;
    });
  }
  const g1 = [o.p("g1r"), o.p("g1g"), o.p("g1b")] as const;
  c = each(c, (x, k) => o.v(o.mul(x, g1[k])));
  if (s.hueSat) {
    if (s.hue) {
      const [h0, h1, h2] = [o.p("h0"), o.p("h1"), o.p("h2")];
      const dot = (a: T, b: T, d: T) => o.v(o.max(o.add(o.add(o.mul(a, c[0]), o.mul(b, c[1])), o.mul(d, c[2])), o.n(0)));
      c = [dot(h0, h1, h2), dot(h2, h0, h1), dot(h1, h2, h0)];
    }
    const l = luma(o, c);
    const g2 = [o.p("g2r"), o.p("g2g"), o.p("g2b")] as const;
    c = each(c, (x, k) => {
      const sat = o.v(o.add(l, o.mul(o.sub(x, l), o.p("saturation"))));
      const lit = o.mul(o.add(sat, o.mul(o.sub(o.n(1), o.min(sat, o.n(1))), o.p("lightUp"))), o.add(o.n(1), o.p("lightDown")));
      return o.v(o.mul(o.max(lit, o.n(0)), g2[k]));
    });
  }
  return c;
}

/** The light the bloom spreads: above the threshold, ramped up to 1.5 times, each channel held under 2.5. */
export function lookBloomSource<T>(o: LookMath<T>, c: Rgb3<T>): Rgb3<T> {
  const ramp = o.v(clamp(o, o.div(o.sub(luma(o, c), o.p("bloomThreshold")), o.p("bloomSpan")), 0, 1.5));
  return each(c, (x) => o.mul(o.min(x, o.n(2.5)), ramp));
}

function tonemap<T>(o: LookMath<T>, type: Tonemap, burnOn: boolean, x0: T): T {
  const x = o.v(o.max(x0, o.n(0)));
  switch (type) {
    case "linear":
      return burnOn ? burn(o, x, o.p("filmicBurn")) : x;
    case "hable": {
      const A = o.p("hableA");
      const top = o.add(o.mul(x, o.add(o.mul(A, x), o.p("hableCB"))), o.p("hableDE"));
      const bottom = o.add(o.mul(x, o.add(o.mul(A, x), o.p("hableB"))), o.p("hableDF"));
      return o.mul(o.sub(o.div(top, bottom), o.n(HABLE_E / HABLE_F)), o.p("hableWhite"));
    }
    case "ampas": {
      // Narkowicz's fit of the ACES film curve, its usual 0.6 input scale.
      const v = o.v(o.mul(x, o.n(0.6)));
      return o.div(o.mul(v, o.add(o.mul(o.n(2.51), v), o.n(0.03))), o.add(o.mul(v, o.add(o.mul(o.n(2.43), v), o.n(0.59))), o.n(0.14)));
    }
    case "hejlDawson": {
      // The curve has the display's gamma built in; taken back to linear for the display step.
      const v = o.v(o.max(o.sub(x, o.n(0.004)), o.n(0)));
      const y = o.div(o.mul(v, o.add(o.mul(o.n(6.2), v), o.n(0.5))), o.add(o.mul(v, o.add(o.mul(o.n(6.2), v), o.n(1.7))), o.n(0.06)));
      return o.pow(o.max(y, o.n(0)), o.n(2.2));
    }
    default:
      return x;
  }
}

// AgX (Troy Sobotka's, as Blender 4 and three.js have it, on Rec. 2020 primaries; three's AgXToneMapping, by rows), linear
// sRGB to AgX's working space in one step.
const SRGB_TO_REC2020 = [0.6274, 0.3293, 0.0433, 0.0691, 0.9195, 0.0113, 0.0164, 0.088, 0.8956];
const AGX_INSET = [0.856627153315983, 0.0951212405381588, 0.0482516061458583, 0.137318972929847, 0.761241990602591, 0.101439036467562, 0.11189821299995, 0.0767994186031903, 0.811302368396859];
const times = (a: number[], b: number[]) => [0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => a[3 * row]! * b[col]! + a[3 * row + 1]! * b[3 + col]! + a[3 * row + 2]! * b[6 + col]!));
const AGX_IN = times(AGX_INSET, SRGB_TO_REC2020);
const AGX_OUT = [1.1271005818144368, -0.11060664309660323, -0.016493938717834573, -0.1413297634984383, 1.157823702216272, -0.016493938717834257, -0.14132976349843826, -0.11060664309660294, 1.2519364065950405];
const REC2020_TO_SRGB = [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187];
const AGX_MIN_EV = -12.47393;
const AGX_MAX_EV = 4.026069;
const mat = <T>(o: LookMath<T>, m: number[], c: Rgb3<T>): Rgb3<T> =>
  [0, 1, 2].map((row) => o.v(o.add(o.add(o.mul(o.n(m[3 * row]!), c[0]), o.mul(o.n(m[3 * row + 1]!), c[1])), o.mul(o.n(m[3 * row + 2]!), c[2])))) as Rgb3<T>;

/** AgX: bright saturated colours go pale rather than clipping a channel at a time. */
function agx<T>(o: LookMath<T>, c: Rgb3<T>): Rgb3<T> {
  const encoded = mat(o, AGX_IN, c).map((x) => {
    const t = o.v(clamp(o, o.div(o.sub(o.log2(o.max(x, o.n(1e-10))), o.n(AGX_MIN_EV)), o.n(AGX_MAX_EV - AGX_MIN_EV)), 0, 1));
    // AgX's sigmoid on the log-encoded value (three's fit of the default contrast).
    const t2 = o.v(o.mul(t, t));
    const t4 = o.v(o.mul(t2, t2));
    const terms: [number, T][] = [[15.5, o.mul(t4, t2)], [-40.14, o.mul(t4, t)], [31.96, t4], [-6.868, o.mul(t2, t)], [0.4298, t2], [0.1191, t]];
    return o.v(terms.reduce((sum, [k, term]) => o.add(sum, o.mul(o.n(k), term)), o.n(-0.00232)));
  }) as Rgb3<T>;
  // The outset, back to linear light (the curve's output is display-encoded, gamma 2.2), then to linear sRGB.
  const back = mat(o, AGX_OUT, encoded).map((x) => o.v(o.pow(o.max(x, o.n(0)), o.n(2.2)))) as Rgb3<T>;
  return mat(o, REC2020_TO_SRGB, back).map((x) => clamp(o, x, 0, 1)) as Rgb3<T>;
}

/**
 * Khronos PBR Neutral (2024): colours below 0.76 pass as they are, and highlights roll off toward white, desaturating as they
 * go. What glTF viewers and Blender's "Khronos PBR Neutral" view use.
 */
function neutral<T>(o: LookMath<T>, c: Rgb3<T>): Rgb3<T> {
  const start = 0.8 - 0.04;
  const low = o.v(o.min(o.min(c[0], c[1]), c[2]));
  const offset = o.v(o.sel(o.gt(o.n(0.08), low), o.sub(low, o.mul(o.n(6.25), o.mul(low, low))), o.n(0.04)));
  const d = each(c, (x) => o.v(o.sub(x, offset)));
  const peak = o.v(o.max(o.max(d[0], d[1]), d[2]));
  const span = 1 - start;
  const top = o.v(o.sub(o.n(1), o.div(o.n(span * span), o.add(peak, o.n(span - start)))));
  const k = o.v(o.div(top, o.max(peak, o.n(1e-6))));
  const mix = o.v(o.sub(o.n(1), o.div(o.n(1), o.add(o.mul(o.n(0.15), o.sub(peak, top)), o.n(1)))));
  const under = o.v(o.gt(o.n(start), peak));
  return each(d, (x) => o.sel(under, x, o.add(o.mul(o.mul(x, k), o.sub(o.n(1), mix)), o.mul(top, mix))));
}

/**
 * Bloom (its blurred light, mixed by size, given by the output), Cool Shadows, Toe, Filmic, Shoulder and Vignette: the linear
 * light the display then encodes. `uv` is the pixel's place, 0 to 1 across and down from the top left corner of its first pixel.
 */
export function lookAfter<T>(o: LookMath<T>, s: LookShape, color: Rgb3<T>, bloom: Rgb3<T> | null, uv: [T, T]): Rgb3<T> {
  let c = color;
  if (s.bloom && bloom) {
    const k = [o.p("bloomR"), o.p("bloomG"), o.p("bloomB")] as const;
    c = each(c, (x, i) => o.v(o.add(x, o.mul(k[i], bloom[i]))));
  }
  if (s.cool) {
    // The cold world in the shadows: the darkest tones lean, gently, and leave the warm light alone.
    const g = luma(o, c);
    const warmth = o.div(o.sub(c[0], c[2]), o.max(o.add(c[0], c[2]), o.n(1e-6)));
    const warm = clamp(o, o.div(o.sub(warmth, o.n(0.45)), o.n(0.3)), 0, 1);
    const k = o.v(o.mul(o.mul(o.p("coolStrength"), o.exp(o.sub(o.n(0), o.div(g, o.p("coolBelow"))))), o.sub(o.n(1), warm)));
    c = each(c, (x, i) => o.v(o.add(o.mul(x, o.sub(o.n(1), k)), o.mul(o.mul(g, o.p(`cool${RGB[i]}`)), k))));
  }
  if (s.toe) {
    c = each(c, (x, i) => {
      const y = o.v(o.add(o.max(x, o.n(0)), o.p(`lift${RGB[i]}`)));
      return o.v(o.div(o.mul(y, y), o.add(y, o.p("toe"))));
    });
  }
  if (s.filmic) {
    if (s.filmic === "agx") c = agx(o, c);
    else if (s.filmic === "neutral") c = neutral(o, c);
    else {
      const type = s.filmic;
      c = each(c, (x) => tonemap(o, type, s.filmicBurn, x));
    }
    c = each(c, (x) => o.v(o.pow(o.max(x, o.n(0)), o.p("filmicPower"))));
  }
  if (s.shoulder) {
    // On the brightest channel, so amber stays amber; only far over does it go pale.
    const top = o.v(o.max(o.max(c[0], c[1]), c[2]));
    const start = o.p("shoulderStart");
    const rolled = o.add(start, o.mul(o.p("shoulderRange"), o.sub(o.n(1), o.exp(o.sub(o.n(0), o.div(o.sub(top, start), start))))));
    const s1 = o.v(o.sel(o.gt(top, start), rolled, top));
    const pale = o.v(o.mul(o.pow(clamp(o, o.div(o.sub(top, o.p("paleFrom")), o.p("paleOver")), 0, 1), o.n(0.7)), o.p("paleMost")));
    const scale = o.v(o.div(s1, o.max(top, o.n(1e-6))));
    c = each(c, (x, i) => {
      const y = o.v(o.mul(x, scale));
      return o.v(o.add(y, o.mul(o.sub(o.mul(s1, o.p(`pale${RGB[i]}`)), y), pale)));
    });
  }
  if (s.vignette) {
    const dx = o.mul(o.sub(uv[0], o.n(0.5)), o.n(2));
    const dy = o.mul(o.sub(uv[1], o.n(0.5)), o.n(2));
    const d = o.v(o.div(o.sqrt(o.add(o.mul(dx, dx), o.mul(dy, dy))), o.n(Math.SQRT2)));
    let keep: T;
    if (s.vignette === "power") keep = o.sub(o.n(1), o.mul(o.p("vignetteStrength"), o.pow(d, o.p("vignettePower"))));
    else {
      const t = o.v(clamp(o, o.div(o.sub(d, o.p("vignetteStart")), o.p("vignetteFeather")), 0, 1));
      keep = o.sub(o.n(1), o.mul(o.mul(o.mul(t, t), o.sub(o.n(3), o.mul(o.n(2), t))), o.p("vignetteStrength")));
    }
    const k = o.v(keep);
    c = each(c, (x) => o.v(o.mul(x, k)));
  }
  return c;
}

/** The display's encoding of linear light (not clamped: values over 1 stay over until the grain is added and the bytes cut). */
export function lookEncode<T>(o: LookMath<T>, profile: DisplayProfile, c: Rgb3<T>): Rgb3<T> {
  return each(c, (x0) => {
    const x = o.v(o.max(x0, o.n(0)));
    if (profile === "srgb") return o.v(o.sel(o.gt(x, o.n(0.0031308)), o.sub(o.mul(o.n(1.055), o.pow(x, o.n(1 / 2.4))), o.n(0.055)), o.mul(x, o.n(12.92))));
    if (profile === "gamma22") return o.v(o.pow(x, o.n(1 / 2.2)));
    return x;
  });
}

/** Grain on the encoded picture: `noise` the pixel's normal noise (mean 0, deviation 1), the same for its three channels. */
export function lookGrain<T>(o: LookMath<T>, c: Rgb3<T>, noise: T): Rgb3<T> {
  const amount = o.v(o.mul(noise, o.p("grain")));
  return each(c, (x) => {
    const v = o.v(clamp(o, x, 0, 1));
    return o.add(x, o.mul(amount, o.add(o.n(0.35), o.mul(o.sqrt(v), o.sub(o.n(1), o.mul(o.n(0.7), v))))));
  });
}
