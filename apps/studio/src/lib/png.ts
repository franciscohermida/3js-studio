// A PNG written from 8-bit RGBA as it is: no canvas. A canvas keeps its pixels premultiplied by alpha, so colour under a
// low alpha (thin fog, alpha near 0.04) came back rounded, each browser its own way: Chrome's saved steam darker than the
// render, Firefox's brighter. Here every byte given is the byte written. Compressed with fflate's zlib (the studio has it
// through three's addons), each row filtered by Sub.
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
  const parts = [Uint8Array.from(SIGNATURE), chunk("IHDR", header), chunk("IDAT", zlibSync(rows, { level: 6 })), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
