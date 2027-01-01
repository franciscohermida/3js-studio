// The pixels of a comparison with a photograph (photoNumbers.ts), in the worker: the material's as the GPU gave them back and the
// photograph's as a screen shows it, both turned into linear light at one size; and the two side by side as a picture.
import type { PhotoAsk } from "./offPage.ts";
import { comparePictures, type Comparison, type Picture, shrunk } from "./photoNumbers.ts";

const toLinear = Float32Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
const toScreen = (c: number) => 255 * (c <= 0 ? 0 : c >= 1 ? 1 : c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** The number a half float holds. */
function halfOf(h: number): number {
  const [sign, power, part] = [h & 0x8000 ? -1 : 1, (h >> 10) & 31, h & 1023];
  return sign * (power === 0 ? part * 2 ** -24 : power === 31 ? (part ? NaN : Infinity) : (1 + part / 1024) * 2 ** (power - 15));
}

function materialPicture({ data, width, height }: PhotoAsk["material"]): Picture & { broken: number } {
  const table = data instanceof Uint16Array ? Float32Array.from({ length: 65536 }, (_, h) => halfOf(h)) : null;
  const out = new Float32Array(3 * width * height);
  let broken = 0;
  for (let i = 0, o = 0; i < 4 * width * height; i += 4) {
    let none = false;
    for (let c = 0; c < 3; c++, o++) {
      const v = table ? table[data[i + c]!]! : data[i + c]!;
      // A highlight past what a screen shows is white in a photograph too; a number that is none draws black.
      if (Number.isNaN(v)) none = true;
      else out[o] = Math.min(16, Math.max(0, v));
    }
    if (none) broken++;
  }
  broken /= width * height;
  if (broken > 0.01) throw new Error("The material draws pixels that are no number (a division by 0, a root of something negative): look at its maps with shading value first.");
  return { data: out, width, height, broken };
}

/** The photograph in strips, each pixel of the answer the mean of the light it covers: whole, a large one would take hundreds of megabytes. */
function photoPicture(photo: ImageBitmap, width: number, height: number): Picture {
  const out = new Float32Array(3 * width * height);
  const [across, down] = [photo.width / width, photo.height / height];
  const strip = Math.min(photo.height, 512);
  const canvas = new OffscreenCanvas(photo.width, strip);
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  const row = new Float32Array(3 * width);
  let clear = 0;
  for (let top = 0; top < photo.height; top += strip) {
    const tall = Math.min(strip, photo.height - top);
    g.clearRect(0, 0, photo.width, strip);
    g.drawImage(photo, 0, -top);
    const { data } = g.getImageData(0, 0, photo.width, tall);
    for (let y = 0; y < tall; y++) {
      // One row brought to the answer's width: a pixel over a border counts for each side by how much of it lies there.
      row.fill(0);
      for (let x = 0, k = 4 * y * photo.width; x < photo.width; x++, k += 4) {
        if (data[k + 3]! < 250) clear++;
        const [a, b] = [x / across, (x + 1) / across];
        const o = Math.floor(a);
        const first = Math.min(1, (o + 1 - a) / (b - a));
        for (let c = 0; c < 3; c++) {
          const light = toLinear[data[k + c]!]! / across;
          row[3 * o + c]! += first * light;
          if (first < 1 && o + 1 < width) row[3 * o + 3 + c]! += (1 - first) * light;
        }
      }
      const [a, b] = [(top + y) / down, (top + y + 1) / down];
      const o = Math.floor(a);
      const first = Math.min(1, (o + 1 - a) / (b - a));
      for (let i = 0; i < 3 * width; i++) out[3 * width * o + i]! += (first * row[i]!) / down;
      if (first < 1 && o + 1 < height) for (let i = 0; i < 3 * width; i++) out[3 * width * (o + 1) + i]! += ((1 - first) * row[i]!) / down;
    }
  }
  // A column of nothing reads as a black line, and as a grain.
  if (clear) throw new Error("Part of the crop is transparent: crop where the photograph is whole.");
  return { data: out, width, height };
}

const canvasOf = ({ data, width, height }: Picture, gain: number) => {
  const image = new ImageData(width, height);
  for (let i = 0, k = 0; i < data.length; i += 3, k += 4) {
    for (let c = 0; c < 3; c++) image.data[k + c] = Math.round(toScreen(data[i + c]! * gain));
    image.data[k + 3] = 255;
  }
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(image, 0, 0);
  return canvas;
};

export async function photoCompared({ photo, material, width, height, across, unit, shown }: PhotoAsk): Promise<{ comparison: Comparison; png: string; width: number; height: number }> {
  const drawn = materialPicture(material);
  const theirs = photoPicture(photo, width, height);
  const comparison = comparePictures(shrunk(drawn, width, height), theirs, { across, unit, photoPixels: photo.width / width });
  if (drawn.broken) comparison.warnings.push(`${(100 * drawn.broken).toPrecision(1)} % of the material's pixels are no number (a division by 0, a root of something negative) and count as black here.`);
  // Side by side, the material on the left as the look's `side` has it: at one scale and one light level, the photograph as it came.
  const tall = Math.round((shown * height) / width), gap = 8;
  const canvas = new OffscreenCanvas(2 * shown + gap, tall);
  const g = canvas.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(canvasOf(drawn, comparison.light.gain), 0, 0, shown, tall);
  g.drawImage(photo, shown + gap, 0, shown, tall);
  photo.close();
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { comparison, png: btoa(text), width: canvas.width, height: tall };
}
