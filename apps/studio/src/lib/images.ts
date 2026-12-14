// Images a browser can't read by itself, for the views: TGA, TIFF, EXR and HDR, through three's own loaders, each
// loaded only when one turns up. All come out as a canvas of 8-bit sRGB, as a Bitmap's PNG would: an EXR's or HDR's
// highlights clip here, which is what a viewport's texture shows; renders that take the file itself read it whole.
import * as THREE from "three";

import { assetOf } from "./materials/assets.ts";

export const NEEDS_DECODER = /\.(tga|tiff?|exr|hdr)$/i;

const srgb = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * Math.max(c, 0) : 1.055 * Math.min(c, 1) ** (1 / 2.4) - 0.055);

interface Parsed {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

/** A TGA, TIFF, EXR or HDR file as a canvas, top row first. Null when it can't be read. */
export async function decodeImage(name: string, bytes: ArrayBuffer): Promise<HTMLCanvasElement | null> {
  const lower = name.toLowerCase();
  let parsed: Parsed | null = null;
  // Linear floats, to go to sRGB; the others are bytes as they are.
  const float = lower.endsWith(".exr") || lower.endsWith(".hdr");
  // An EXR comes bottom row first; the rest top first.
  const bottomUp = lower.endsWith(".exr");
  try {
    if (lower.endsWith(".tga")) {
      const { TGALoader } = await import("three/addons/loaders/TGALoader.js");
      parsed = new TGALoader().parse(new Uint8Array(bytes) as never) as unknown as Parsed;
    } else if (lower.endsWith(".tif") || lower.endsWith(".tiff")) {
      const { TIFFLoader } = await import("three/addons/loaders/TIFFLoader.js");
      parsed = new TIFFLoader().parse(bytes) as unknown as Parsed;
    } else if (lower.endsWith(".exr")) {
      const { EXRLoader } = await import("three/addons/loaders/EXRLoader.js");
      parsed = new EXRLoader().setDataType(THREE.FloatType).parse(bytes) as unknown as Parsed;
    } else if (lower.endsWith(".hdr")) {
      const { HDRLoader } = await import("three/addons/loaders/HDRLoader.js");
      parsed = new HDRLoader().setDataType(THREE.FloatType).parse(bytes) as unknown as Parsed;
    }
  } catch {
    return null;
  }
  if (!parsed?.data || !parsed.width || !parsed.height) return null;
  const { width, height, data } = parsed;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d")!;
  const image = g.createImageData(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const from = 4 * ((bottomUp ? height - 1 - y : y) * width + x);
      const to = 4 * (y * width + x);
      image.data[to] = float ? srgb(data[from]!) : data[from]!;
      image.data[to + 1] = float ? srgb(data[from + 1]!) : data[from + 1]!;
      image.data[to + 2] = float ? srgb(data[from + 2]!) : data[from + 2]!;
      image.data[to + 3] = float ? 255 : data[from + 3]!;
    }
  g.putImageData(image, 0, 0);
  return canvas;
}

const domes = new Map<string, Promise<THREE.Texture | null>>();

/** A Dome light's image as an equirectangular texture: HDR and EXR whole, as floats; the rest as sRGB. */
export function domeTexture(key: string): Promise<THREE.Texture | null> {
  let made = domes.get(key);
  if (!made) {
    domes.set(key, (made = loadDome(key)));
    // Not here yet, in a shared scene: asked for again when it may be.
    void made.then((texture) => texture || domes.delete(key));
  }
  return made;
}

/** The same once it has loaded, for code that polls. */
const loaded = new Map<string, THREE.Texture>();
export const domeTextureNow = (key: string): THREE.Texture | null => {
  void domeTexture(key);
  return loaded.get(key) ?? null;
};

async function loadDome(key: string): Promise<THREE.Texture | null> {
  const asset = assetOf(key);
  if (!asset) return null;
  const lower = asset.name.toLowerCase();
  const bytes = asset.bytes.slice().buffer as ArrayBuffer;
  let texture: THREE.Texture | null = null;
  try {
    if (lower.endsWith(".exr") || lower.endsWith(".hdr")) {
      const parsed = lower.endsWith(".exr")
        ? new (await import("three/addons/loaders/EXRLoader.js")).EXRLoader().setDataType(THREE.FloatType).parse(bytes)
        : new (await import("three/addons/loaders/HDRLoader.js")).HDRLoader().setDataType(THREE.FloatType).parse(bytes);
      const data = parsed as unknown as { data: Float32Array; width: number; height: number };
      texture = new THREE.DataTexture(data.data, data.width, data.height, THREE.RGBAFormat, THREE.FloatType);
      // An HDR comes top row first, an EXR bottom first, and a float texture isn't flipped on the way up.
      if (lower.endsWith(".hdr")) {
        const row = 4 * data.width;
        const flipped = new Float32Array(data.data.length);
        for (let y = 0; y < data.height; y++) flipped.set(data.data.subarray(y * row, (y + 1) * row), (data.height - 1 - y) * row);
        (texture.image as { data: Float32Array }).data = flipped;
      }
      texture.colorSpace = THREE.LinearSRGBColorSpace;
    } else {
      const canvas = NEEDS_DECODER.test(lower) ? await decodeImage(asset.name, bytes) : await createImageBitmap(new Blob([bytes], { type: asset.type }));
      if (!canvas) return null;
      // As linear floats, like an HDR: the path tracers read an environment's pixels, and an image the browser holds
      // gave them nothing (a mirror under a JPEG dome rendered black). At most 2,048 across, an HDR's usual size.
      const width = Math.min(canvas.width, 2048);
      const height = Math.max(1, Math.round((canvas.height * width) / canvas.width));
      const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
      context.drawImage(canvas as CanvasImageSource, 0, 0, width, height);
      const pixels = context.getImageData(0, 0, width, height).data;
      const linear = Float32Array.from({ length: 256 }, (_, v) => (v <= 10 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      const data = new Float32Array(4 * width * height);
      // A canvas's rows come top first; a float texture's bottom first.
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const from = 4 * (y * width + x);
          const to = 4 * ((height - 1 - y) * width + x);
          data[to] = linear[pixels[from]!]!;
          data[to + 1] = linear[pixels[from + 1]!]!;
          data[to + 2] = linear[pixels[from + 2]!]!;
          data[to + 3] = 1;
        }
      texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
      texture.colorSpace = THREE.LinearSRGBColorSpace;
    }
  } catch {
    return null;
  }
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  loaded.set(key, texture);
  return texture;
}
