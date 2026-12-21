// The frame window's finish of one frame (pure: no studio state): the scene's look on the
// GPU through the real-time post's own steps (LookImage, @3js-studio/realtime), with box blurs at full size for the bloom and
// numpy's draws for the grain (lookNoise.ts, in a worker), then the display's curve and the bytes, exact as boa-ray's command
// line writes them. grade.ts holds the look and the display it is given.
import type { DisplayProfile, LookRecord } from "@3js-studio/scene";
import { LookImage } from "@3js-studio/realtime";


/** How the window shows the picture: `exposure` is the Preview Exposure, never what is saved. */
export interface Display {
  profile: DisplayProfile;
  exposure: number;
}

const srgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/**
 * The display encoding as a table, indexed by the square root of the value: gamma curves are steep
 * near black, and steps even in the root keep every 8-bit level there (within one of the exact curve).
 */
const ENCODE_STEPS = 4096;
const encodeTables = new Map<DisplayProfile, Uint8ClampedArray>();
function encodeTable(profile: DisplayProfile): Uint8ClampedArray {
  let table = encodeTables.get(profile);
  if (!table) {
    const encode = profile === "srgb" ? srgb : profile === "gamma22" ? (c: number) => c ** (1 / 2.2) : (c: number) => c;
    table = new Uint8ClampedArray(ENCODE_STEPS + 1);
    for (let k = 0; k <= ENCODE_STEPS; k++) table[k] = Math.round(encode((k / ENCODE_STEPS) ** 2) * 255);
    encodeTables.set(profile, table);
  }
  return table;
}

// A saved image's bytes, exactly as boa-ray's command line writes its PNG (boa-ray-cli: clamp to 0..1, the display curve,
// then v × 255 + 0.5 cut to a byte, all in 32-bit floats), so a file saved here and the command line's agree to the byte
// for the same linear frame. The window's table above is within one of these, which is fine on screen, not in a file.
const f32 = Math.fround;
const F_LINEAR_END = f32(0.0031308);
const F_12_92 = f32(12.92);
const F_1_055 = f32(1.055);
const F_0_055 = f32(0.055);
const F_SRGB_POWER = f32(1 / 2.4);
const F_GAMMA22_POWER = f32(1 / 2.2);
/** A value in 0..1 as the command line's byte. */
const exactByte = (v: number) => Math.trunc(f32(f32(Math.min(Math.max(v, 0), 1) * 255) + 0.5));
function exactEncoder(profile: DisplayProfile): (c: number) => number {
  if (profile === "srgb")
    return (c) => {
      const v = f32(Math.min(Math.max(c, 0), 1));
      return exactByte(v <= F_LINEAR_END ? f32(F_12_92 * v) : f32(f32(F_1_055 * f32(v ** F_SRGB_POWER)) - F_0_055));
    };
  if (profile === "gamma22") return (c) => exactByte(f32(f32(Math.min(Math.max(c, 0), 1)) ** F_GAMMA22_POWER));
  return (c) => exactByte(f32(c));
}

// ---- The finish on the GPU ----------------------------------------------------------------------------------------------

let image: LookImage | null = null;
let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, (n: Float32Array) => void>();
/** The last noise drawn, by its frame and size: ActiveShade finishes the same frame again and again. */
let lastNoise: { key: string; noise: Promise<Float32Array> } | null = null;

function noiseFor(w: number, h: number, frame: number, size: number): Promise<Float32Array> {
  const key = `${w} ${h} ${frame} ${size}`;
  if (lastNoise?.key === key) return lastNoise.noise;
  if (!worker) {
    worker = new Worker(new URL("./lookNoise.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; noise: Float32Array }>) => {
      waiting.get(e.data.id)?.(e.data.noise);
      waiting.delete(e.data.id);
    };
  }
  const id = nextId++;
  const noise = new Promise<Float32Array>((done) => waiting.set(id, done));
  worker.postMessage({ id, w, h, frame, size });
  lastNoise = { key, noise };
  return noise;
}

/**
 * The render, linear RGB with alpha, through the look to 8-bit display colour: the look on the GPU (LookImage), then the display
 * curve and the bytes here. It runs on every ActiveShade frame; a call made while one is under way waits its turn.
 */
export async function gradeImage(
  width: number,
  height: number,
  color: Float32Array,
  alpha: Float32Array,
  record: LookRecord,
  shown: Display,
  /** For the window: every pixel shown, whatever its alpha. A dome is background, alpha 0 as V-Ray gives it, and drawn with its alpha the sky came out black. */
  opaque = false,
  /** For a file: each byte as boa-ray's command line writes it (exactEncoder), not the window's table. */
  exact = false,
  /** The frame, which seeds the grain. */
  frame = 0,
): Promise<ImageData> {
  image ??= new LookImage();
  const noise = record.grain.on ? await noiseFor(width, height, frame, record.grain.size) : null;
  // Preview Exposure acts on the scene's linear light with the image's own Exposure, before anything bends it, as Max's
  // Scene Linear Exposure does: after a tonemap, lowering it turned a bright white grey instead of showing what was in it.
  const job = queue.then(() => image!.finish(width, height, color, record, shown.profile, noise, shown.exposure, frame));
  queue = job.catch(() => undefined);
  const finished = await job;
  const out = new ImageData(width, height);
  const data = out.data;
  const c = finished.color;
  const table = encodeTable(shown.profile);
  // With grain the picture is encoded already, the grain added after: cut to bytes.
  const toByte = finished.encoded
    ? (v: number) => (exact ? exactByte(v) : Math.trunc(Math.min(Math.max(v, 0), 1) * 255 + 0.5))
    : exact
      ? exactEncoder(shown.profile)
      : (v: number) => table[Math.round(Math.sqrt(Math.min(Math.max(v, 0), 1)) * ENCODE_STEPS)]!;
  const n = width * height;
  for (let i = 0; i < n; i++) {
    data[4 * i] = toByte(c[4 * i]!);
    data[4 * i + 1] = toByte(c[4 * i + 1]!);
    data[4 * i + 2] = toByte(c[4 * i + 2]!);
    data[4 * i + 3] = opaque ? 255 : exact ? exactByte(f32(alpha[i]!)) : Math.round(Math.min(Math.max(alpha[i]!, 0), 1) * 255);
  }
  return out;
}
/** One finish on the GPU at a time: its targets and textures are shared. */
let queue: Promise<unknown> = Promise.resolve();
