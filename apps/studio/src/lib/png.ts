// A PNG written from 8-bit RGBA as it is: no canvas. A canvas keeps its pixels premultiplied by alpha, so colour under a
// low alpha (thin fog, alpha near 0.04) came back rounded, each browser its own way: Chrome's saved steam darker than the
// render, Firefox's brighter. Here every byte given is the byte written. Compressed with fflate's zlib (the studio has it
// through three's addons), each row filtered by Sub. A bake's maps have 16 bits a channel (`encodeDeepPng`), which a canvas can't hold.
import { zlibSync } from "three/addons/libs/fflate.module.js";

import { crc32 } from "./crc32.ts";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** An RGBA image (straight alpha, rows top to bottom) as a PNG file, 8 bits a channel. */
export function encodePng(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  if (rgba.length !== width * height * 4) throw new Error(`encodePng: ${rgba.length} bytes for ${width} × ${height} RGBA`);
  const header = new Uint8Array(13);
  const h = new DataView(header.buffer);
  h.setUint32(0, width);
  h.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, adaptive filtering, not interlaced
  const stride = width * 4;
  const rows = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const from = y * stride;
    rows[at] = 1; // Sub: each byte less the one a pixel to its left
    for (let x = 0; x < stride; x++) rows[at + 1 + x] = (rgba[from + x]! - (x >= 4 ? rgba[from + x - 4]! : 0)) & 0xff;
  }
  return joined([Uint8Array.from(SIGNATURE), chunk("IHDR", header), chunk("IDAT", zlibSync(rows, { level: 6 })), chunk("IEND", new Uint8Array(0))]);
}

/**
 * An image of numbers as a PNG of 16 bits a channel, one channel (a height) or three (a normal): `values` 0 to 65535, rows top to
 * bottom. `text` goes in with it by keyword (PNG's tEXt, Latin-1), for a reader that asks what the numbers are. Compressed by the
 * browser off the page's thread, which a large page would hold for seconds.
 */
export async function encodeDeepPng(width: number, height: number, channels: 1 | 3, values: Uint16Array, text: Record<string, string> = {}): Promise<Uint8Array> {
  if (values.length !== width * height * channels) throw new Error(`encodeDeepPng: ${values.length} values for ${width} × ${height} of ${channels}`);
  const header = new Uint8Array(13);
  const h = new DataView(header.buffer);
  h.setUint32(0, width);
  h.setUint32(4, height);
  header.set([16, channels === 1 ? 0 : 2, 0, 0, 0], 8); // 16 bits, grey or RGB, deflate, adaptive filtering, not interlaced
  const pixel = 2 * channels;
  const stride = width * pixel;
  const rows = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    rows[at] = 1; // Sub, as above, by whole pixels
    for (let x = 0; x < width * channels; x++) {
      const v = values[y * width * channels + x]!;
      const left = x >= channels ? values[y * width * channels + x - channels]! : 0;
      rows[at + 1 + 2 * x] = ((v >> 8) - (left >> 8)) & 0xff;
      rows[at + 2 + 2 * x] = ((v & 0xff) - (left & 0xff)) & 0xff;
    }
  }
  const packed = new Uint8Array(await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const told = Object.entries(text).map(([keyword, value]) => chunk("tEXt", Uint8Array.from(`${keyword}\0${value}`, (c) => c.charCodeAt(0) & 0xff)));
  return joined([Uint8Array.from(SIGNATURE), chunk("IHDR", header), ...told, chunk("IDAT", packed), chunk("IEND", new Uint8Array(0))]);
}

function joined(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A picture file no longer than so on its longest side, made smaller where it is. */
export async function noLonger(png: Uint8Array, longest: number): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: "image/png" }));
  const scale = longest / Math.max(bitmap.width, bitmap.height);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  if (scale < 1) {
    const on = canvas.getContext("2d")!;
    on.imageSmoothingQuality = "high";
    on.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  }
  bitmap.close();
  return scale < 1 ? new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer()) : png;
}
