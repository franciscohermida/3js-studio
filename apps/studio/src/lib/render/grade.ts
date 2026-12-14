// The frame window's colour corrections, after V-Ray's VFB layers (read from V-Ray 7.3's own
// layer classes and defaults through the 3ds Max MCP, 2026-10-31): Exposure, White Balance,
// Hue / Saturation, Color Balance, Filmic tonemap and Vignette, applied in that order to the
// linear render (denoised or raw), then the Display Correction (sRGB, Gamma 2.2 or none, with its
// own exposure). Each layer can be switched off and is off by default, as V-Ray adds them; what
// the window shows is what Save Image writes. Curves, LUT, OCIO/ICC and the Power curve tonemap
// are later. The formulas are the standard ones each control is named for (Reinhard's burn,
// Hable's Uncharted 2 curve, Narkowicz's ACES fit, Hejl-Dawson); V-Ray's own may differ in detail.
// AgX is ours to add: V-Ray has none, but it is Blender's default view since 4.0 and what three.js
// offers, so a scene from either looks as it did there.
import { useLocalStorage } from "@vueuse/core";
import { toRaw } from "vue";

export type Tonemap = "linear" | "hable" | "ampas" | "hejlDawson" | "agx" | "neutral";

export interface Grade {
  exposure: { on: boolean; exposure: number; highlightBurn: number; contrast: number };
  whiteBalance: { on: boolean; temperature: number; tint: number };
  hueSat: { on: boolean; hue: number; saturation: number; lightness: number };
  colorBalance: { on: boolean; red: number; green: number; blue: number };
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
  vignette: { on: boolean; size: number; feather: number; strength: number };
  /** `exposure` is the window's Preview Exposure: how the image is looked at, never what is saved. */
  display: { profile: "srgb" | "gamma22" | "none"; exposure: number };
}

export const defaultGrade = (): Grade => ({
  exposure: { on: false, exposure: 0, highlightBurn: 1, contrast: 0 },
  whiteBalance: { on: false, temperature: 6500, tint: 0 },
  hueSat: { on: false, hue: 0, saturation: 0, lightness: 0 },
  colorBalance: { on: false, red: 0, green: 0, blue: 0 },
  filmic: {
    on: false,
    type: "hable",
    highlightBurn: 1,
    shoulder: 0.15,
    linear: 0.15,
    angle: 0.1,
    toe: 0.2,
    whitePoint: 11.2,
    gamma: 1,
    clamp: true,
  },
  vignette: { on: false, size: 0.3, feather: 0.8, strength: 1 },
  display: { profile: "srgb", exposure: 0 },
});

/** The corrections, kept in this browser (V-Ray keeps them with the scene; ours will move there). */
export const grade = useLocalStorage<Grade>("3js-studio:render-grade", defaultGrade(), {
  mergeDefaults: (stored, defaults) =>
    ({
      ...defaults,
      ...Object.fromEntries(
        Object.entries(stored).map(([k, v]) => [
          k,
          { ...(defaults as unknown as Record<string, object>)[k], ...(v as object) },
        ]),
      ),
    }) as Grade,
});

/** A blackbody's colour at `kelvin` (Tanner Helland's fit), linear, normalised to its green. */
function blackbody(kelvin: number): [number, number, number] {
  const t = Math.min(Math.max(kelvin, 1000), 40000) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g =
    t <= 66
      ? 99.4708025861 * Math.log(t) - 161.1195681661
      : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const lin = (v: number) => (Math.min(Math.max(v, 0), 255) / 255) ** 2.2;
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)];
  return [lr / lg, 1, lb / lg];
}

/** Reinhard's burn, as V-Ray's: 1 leaves the image linear, 0 is fully exponential. */
const burn = (c: number, k: number) => (k >= 1 ? c : k * c + (1 - k) * (1 - Math.exp(-c)));

function hable(x: number, g: Grade["filmic"]): number {
  // A toe of 0 made black 0 / 0.
  const [A, B, C, D, E, F] = [g.shoulder, g.linear, g.angle, Math.max(g.toe, 1e-4), 0.02, 0.3];
  const f = (v: number) => (v * (A * v + C * B) + D * E) / (v * (A * v + B) + D * F) - E / F;
  return f(x) / f(g.whitePoint);
}

function tonemap(c: number, g: Grade["filmic"]): number {
  const x = Math.max(c, 0);
  switch (g.type) {
    case "linear":
      return burn(x, g.highlightBurn);
    case "hable":
      return hable(x, g);
    case "ampas": {
      // Narkowicz's fit of the ACES film curve, its usual 0.6 input scale.
      const v = x * 0.6;
      return (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
    }
    case "hejlDawson": {
      // The curve has the display's gamma built in; taken back to linear for the display step.
      const v = Math.max(0, x - 0.004);
      return ((v * (6.2 * v + 0.5)) / (v * (6.2 * v + 1.7) + 0.06)) ** 2.2;
    }
    case "agx":
    case "neutral":
      // AgX and Neutral mix the channels: gradeImage runs them on the three together (agx, neutral, below).
      return x;
  }
}

// AgX (Troy Sobotka's, as Blender 4 and three.js have it, on Rec. 2020 primaries; the numbers are three r186's
// AgXToneMapping, its matrices written here by rows).
const SRGB_TO_REC2020 = [0.6274, 0.3293, 0.0433, 0.0691, 0.9195, 0.0113, 0.0164, 0.088, 0.8956];
const AGX_INSET = [0.856627153315983, 0.0951212405381588, 0.0482516061458583, 0.137318972929847, 0.761241990602591, 0.101439036467562, 0.11189821299995, 0.0767994186031903, 0.811302368396859];
/** a · b, both 3 × 3 by rows. */
const times = (a: number[], b: number[]) => [0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => a[3 * row]! * b[col]! + a[3 * row + 1]! * b[3 + col]! + a[3 * row + 2]! * b[6 + col]!));
/** Linear sRGB to AgX's working space in one step. */
const AGX_IN = times(AGX_INSET, SRGB_TO_REC2020);
const AGX_MIN_EV = -12.47393;
const AGX_MAX_EV = 4.026069;
/** AgX's sigmoid, on a log-encoded value in 0 to 1 (three's fit of the default contrast). */
function agxCurve(x: number): number {
  const x2 = x * x;
  const x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
const agxEncode = (c: number) => agxCurve(Math.min(Math.max((Math.log2(Math.max(c, 1e-10)) - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV), 0), 1));
/** AgX on one linear colour, written into `out`: bright saturated colours go pale rather than clipping a channel at a time. */
function agx(r: number, g: number, b: number, out: Float32Array): void {
  const i = AGX_IN;
  const er = agxEncode(i[0]! * r + i[1]! * g + i[2]! * b);
  const eg = agxEncode(i[3]! * r + i[4]! * g + i[5]! * b);
  const eb = agxEncode(i[6]! * r + i[7]! * g + i[8]! * b);
  // The outset, back to linear light (the curve's output is display-encoded, gamma 2.2), then to linear sRGB.
  const lr = Math.max(1.1271005818144368 * er - 0.11060664309660323 * eg - 0.016493938717834573 * eb, 0) ** 2.2;
  const lg = Math.max(-0.1413297634984383 * er + 1.157823702216272 * eg - 0.016493938717834257 * eb, 0) ** 2.2;
  const lb = Math.max(-0.14132976349843826 * er - 0.11060664309660294 * eg + 1.2519364065950405 * eb, 0) ** 2.2;
  out[0] = Math.min(Math.max(1.6605 * lr - 0.5876 * lg - 0.0728 * lb, 0), 1);
  out[1] = Math.min(Math.max(-0.1246 * lr + 1.1329 * lg - 0.0083 * lb, 0), 1);
  out[2] = Math.min(Math.max(-0.0182 * lr - 0.1006 * lg + 1.1187 * lb, 0), 1);
}

/**
 * Khronos PBR Neutral (2024): colours below 0.76 pass as they are, so a base colour shows as it is, and highlights roll
 * off toward white, desaturating as they go. What glTF viewers and Blender's "Khronos PBR Neutral" view use, and the
 * research scenes' Cycles references were rendered with.
 */
function neutral(r: number, g: number, b: number, out: Float32Array): void {
  const start = 0.8 - 0.04;
  const desaturation = 0.15;
  const low = Math.min(r, g, b);
  const offset = low < 0.08 ? low - 6.25 * low * low : 0.04;
  r -= offset;
  g -= offset;
  b -= offset;
  const peak = Math.max(r, g, b);
  if (peak < start) {
    out[0] = r;
    out[1] = g;
    out[2] = b;
    return;
  }
  const d = 1 - start;
  const top = 1 - (d * d) / (peak + d - start);
  const k = top / peak;
  const mix = 1 - 1 / (desaturation * (peak - top) + 1);
  out[0] = r * k * (1 - mix) + top * mix;
  out[1] = g * k * (1 - mix) + top * mix;
  out[2] = b * k * (1 - mix) + top * mix;
}

const srgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/**
 * The display encoding as a table, indexed by the square root of the value: gamma curves are steep
 * near black, and steps even in the root keep every 8-bit level there (within one of the exact curve).
 */
const ENCODE_STEPS = 4096;
const encodeTables = new Map<Grade["display"]["profile"], Uint8ClampedArray>();
function encodeTable(profile: Grade["display"]["profile"]): Uint8ClampedArray {
  let table = encodeTables.get(profile);
  if (!table) {
    const encode =
      profile === "srgb" ? srgb : profile === "gamma22" ? (c: number) => c ** (1 / 2.2) : (c: number) => c;
    table = new Uint8ClampedArray(ENCODE_STEPS + 1);
    for (let k = 0; k <= ENCODE_STEPS; k++) table[k] = Math.round(encode((k / ENCODE_STEPS) ** 2) * 255);
    encodeTables.set(profile, table);
  }
  return table;
}

/**
 * The render, linear RGB with alpha, through the corrections to 8-bit display colour. It runs on
 * every ActiveShade frame, so the settings are read once into locals (the reactive `grade` costs a
 * proxy read per access) and the display curve is a table.
 */
export function gradeImage(
  width: number,
  height: number,
  color: Float32Array,
  alpha: Float32Array,
  reactiveGrade: Grade,
  /** For the window: every pixel shown, whatever its alpha. A dome is background, alpha 0 as V-Ray gives it, and drawn with its alpha the sky came out black. */
  opaque = false,
): ImageData {
  const g = toRaw(reactiveGrade);
  const out = new ImageData(width, height);
  const data = out.data;
  const exposureOn = g.exposure.on;
  // Preview Exposure acts on the scene's linear light with the image's own Exposure, before anything bends it, as Max's
  // Scene Linear Exposure does: after a tonemap, lowering it turned a bright white grey instead of showing what was in it.
  const exposure = (exposureOn ? 2 ** g.exposure.exposure : 1) * 2 ** g.display.exposure;
  const highlightBurn = g.exposure.highlightBurn;
  const contrast = g.exposure.contrast;
  // Below about 1900 K the blackbody has no blue at all: a floor keeps the gain finite (it was Infinity, and NaN on black).
  const kelvin = g.whiteBalance.on ? blackbody(g.whiteBalance.temperature) : [1, 1, 1];
  const wb = g.whiteBalance.on ? blackbody(6500).map((n, k) => n / Math.max(kelvin[k]!, 1e-3)) : [1, 1, 1];
  if (g.whiteBalance.on) wb[1] = wb[1]! * (1 + 0.3 * g.whiteBalance.tint);
  const balance = g.colorBalance.on
    ? [1 + 0.5 * g.colorBalance.red, 1 + 0.5 * g.colorBalance.green, 1 + 0.5 * g.colorBalance.blue]
    : [1, 1, 1];
  // White Balance and Color Balance are per-channel gains; with Hue / Saturation off they are one.
  const hueSatOn = g.hueSat.on;
  const [wr, wg, wbl] = hueSatOn ? (wb as [number, number, number]) : [wb[0]! * balance[0]!, wb[1]! * balance[1]!, wb[2]! * balance[2]!];
  const [br, bg, bb] = hueSatOn ? (balance as [number, number, number]) : [1, 1, 1];
  // Hue turns about the grey axis (a rotation matrix in RGB), as Photoshop's does.
  const h = hueSatOn ? (g.hueSat.hue * Math.PI) / 180 : 0;
  const [cosH, sinH] = [Math.cos(h), Math.sin(h)];
  const k = 1 / 3;
  const sq = Math.sqrt(k);
  const [h0, h1, h2] = [cosH + (1 - cosH) * k, k * (1 - cosH) - sq * sinH, k * (1 - cosH) + sq * sinH];
  const saturation = 1 + g.hueSat.saturation;
  const lightness = g.hueSat.lightness;
  const filmic = g.filmic;
  const filmicOn = filmic.on;
  const filmicGamma = 1 / filmic.gamma;
  const isAgx = filmic.type === "agx";
  const isNeutral = filmic.type === "neutral";
  const mixed = new Float32Array(3);
  const v = g.vignette;
  const vignetteOn = v.on;
  const vStart = 1 - v.size;
  const vFeather = Math.max(v.feather, 1e-3);
  const table = encodeTable(g.display.profile);
  const toByte = (c: number) => table[Math.round(Math.sqrt(Math.min(Math.max(c, 0), 1)) * ENCODE_STEPS)]!;
  const exposed = (c: number) => {
    let value = burn(c, highlightBurn);
    // Contrast about middle grey, in log space.
    if (contrast) value = value > 0 ? 0.18 * (value / 0.18) ** (1 + contrast) : 0;
    return value;
  };
  const light = (c: number) => {
    const value = lightness >= 0 ? c + (1 - Math.min(c, 1)) * lightness : c * (1 + lightness);
    return Math.max(value, 0);
  };

  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let r = Math.max(color[3 * i]!, 0) * exposure;
      let gg = Math.max(color[3 * i + 1]!, 0) * exposure;
      let b = Math.max(color[3 * i + 2]!, 0) * exposure;
      if (exposureOn) {
        r = exposed(r);
        gg = exposed(gg);
        b = exposed(b);
      }
      // In the header's order: White Balance after Exposure, Color Balance after Hue / Saturation.
      r *= wr;
      gg *= wg;
      b *= wbl;
      if (hueSatOn) {
        if (h) {
          const [r0, g0, b0] = [r, gg, b];
          r = Math.max(h0 * r0 + h1 * g0 + h2 * b0, 0);
          gg = Math.max(h2 * r0 + h0 * g0 + h1 * b0, 0);
          b = Math.max(h1 * r0 + h2 * g0 + h0 * b0, 0);
        }
        const luma = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
        r = light(luma + (r - luma) * saturation) * br;
        gg = light(luma + (gg - luma) * saturation) * bg;
        b = light(luma + (b - luma) * saturation) * bb;
      }
      if (filmicOn && isNeutral) {
        neutral(r, gg, b, mixed);
        r = Math.max(mixed[0]!, 0) ** filmicGamma;
        gg = Math.max(mixed[1]!, 0) ** filmicGamma;
        b = Math.max(mixed[2]!, 0) ** filmicGamma;
      } else if (filmicOn && isAgx) {
        agx(r, gg, b, mixed);
        r = Math.max(mixed[0]!, 0) ** filmicGamma;
        gg = Math.max(mixed[1]!, 0) ** filmicGamma;
        b = Math.max(mixed[2]!, 0) ** filmicGamma;
      } else if (filmicOn) {
        r = Math.max(tonemap(r, filmic), 0) ** filmicGamma;
        gg = Math.max(tonemap(gg, filmic), 0) ** filmicGamma;
        b = Math.max(tonemap(b, filmic), 0) ** filmicGamma;
      }
      if (vignetteOn) {
        // Distance from the centre, 1 at the corners; darkens from 1 − size outwards over the feather.
        const dx = (x / width - 0.5) * 2;
        const dy = (y / height - 0.5) * 2;
        const t = Math.min(Math.max((Math.hypot(dx, dy) / Math.SQRT2 - vStart) / vFeather, 0), 1);
        const keep = 1 - t * t * (3 - 2 * t) * v.strength;
        r *= keep;
        gg *= keep;
        b *= keep;
      }
      // Eight bits a channel clamp anyway; the filmic layer's Clamp matters once HDR images are saved.
      data[4 * i] = toByte(r);
      data[4 * i + 1] = toByte(gg);
      data[4 * i + 2] = toByte(b);
      data[4 * i + 3] = opaque ? 255 : Math.round(Math.min(Math.max(alpha[i]!, 0), 1) * 255);
    }
  return out;
}
