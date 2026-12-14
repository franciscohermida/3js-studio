// A material's or map's swatch as CSS, for Slate's nodes, its browser and its Parameter Editor: a
// material shows its base colour shaded as a sphere (or the map wired into it), a Checker its
// checks, a Bitmap its image.
import { type MapRecord, type MaterialRecord, wiredId } from "@3js-studio/scene";

import { model } from "../studio.ts";
import { assetOf, assetVersion } from "./assets.ts";
import { setting, specOf } from "@3js-studio/materials";

const thumbnails = new Map<string, string>();

function imageUrl(key: string): string | null {
  void assetVersion.value;
  if (thumbnails.has(key)) return thumbnails.get(key)!;
  const asset = assetOf(key);
  if (!asset) return null;
  const url = URL.createObjectURL(
    new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: asset.type }),
  );
  thumbnails.set(key, url);
  return url;
}

const spheres = new Map<string, string>();
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encode = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.min(c, 1) ** (1 / 2.4) - 0.055);
const parts = (hex: string) => [1, 3, 5].map((k) => linear(parseInt(hex.slice(k, k + 2), 16) / 255) || 0);

/** A material shaded on a sphere under a key light and a soft sky, as Max's sample slots show it: small, in plain code, once per look. */
function sphere(hex: string, roughness: number, metalness: number, transparency: number, emitHex: string, emission: number): string {
  const key = [hex, roughness, metalness, transparency, emitHex, emission].join();
  const held = spheres.get(key);
  if (held) return held;
  const SIZE = 48;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext("2d")!;
  const image = g.createImageData(SIZE, SIZE);
  const albedo = parts(hex);
  const emit = parts(emitHex);
  const a = Math.max(roughness * roughness, 0.02);
  const L = [-0.45, 0.65, 0.61];
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const [u, v] = [((x + 0.5) / SIZE) * 2 - 1, 1 - ((y + 0.5) / SIZE) * 2];
      const r2 = u * u + v * v;
      if (r2 > 1) continue;
      const n = [u, v, Math.sqrt(1 - r2)];
      const dotL = Math.max(n[0]! * L[0]! + n[1]! * L[1]! + n[2]! * L[2]!, 0);
      const h = [L[0]!, L[1]!, L[2]! + 1];
      const lh = Math.hypot(h[0]!, h[1]!, h[2]!);
      const dotH = Math.max((n[0]! * h[0]! + n[1]! * h[1]! + n[2]! * h[2]!) / lh, 0);
      const denominator = dotH * dotH * (a * a - 1) + 1;
      const highlight = Math.min((a * a) / (Math.PI * denominator * denominator), 12) * dotL * 0.25;
      const fresnel = 0.04 + 0.96 * (1 - n[2]!) ** 5;
      const sky = 0.3 + 0.25 * v;
      const k = 4 * (y * SIZE + x);
      for (let c = 0; c < 3; c++) {
        const base = albedo[c]!;
        const diffuse = (1 - metalness) * base * (dotL * 0.85 + sky);
        const spec = (metalness * base + (1 - metalness) * 0.04) * highlight * 4 + (metalness ? base * sky * 0.8 : 0) + fresnel * sky * (1 - roughness) * 0.5;
        image.data[k + c] = encode(diffuse + spec + emit[c]! * emission);
      }
      image.data[k + 3] = 255 * (1 - 0.7 * transparency) * Math.min(1, (1 - Math.sqrt(r2)) * SIZE * 0.5);
    }
  g.putImageData(image, 0, 0);
  const url = canvas.toDataURL();
  spheres.set(key, url);
  return url;
}

export function swatch(record: MaterialRecord | MapRecord, depth = 0): Record<string, string> {
  const spec = specOf(record.type);
  const p = (name: string) => String(setting(record.params, spec, name));
  if (record.type === "checker") {
    const [a, b] = [p("color1"), p("color2")];
    return { background: `conic-gradient(${a} 25%, ${b} 0 50%, ${a} 0 75%, ${b} 0) 0 0 / 50% 50%` };
  }
  if (record.type === "noise") {
    const [a, b] = [p("color1"), p("color2")];
    return { background: `radial-gradient(circle at 25% 30%, ${b}, transparent 35%), radial-gradient(circle at 70% 65%, ${b}, transparent 40%), radial-gradient(circle at 80% 15%, ${a}, transparent 30%), linear-gradient(${a}, ${a})` };
  }
  if (record.type === "gradient") {
    const stops = `${p("color1")}, ${p("color2")} ${Number(p("center")) * 100}%, ${p("color3")}`;
    return { background: p("gradientType") === "Radial" ? `radial-gradient(circle, ${stops})` : `linear-gradient(to top, ${stops})` };
  }
  if (record.type === "multi") {
    const slots = Object.values(record.maps).flatMap((m) => {
      const c = model.doc.materials?.[wiredId(m).id]?.params.baseColor;
      return typeof c === "string" ? [c] : [];
    });
    if (!slots.length) return { background: "#808080" };
    return { background: `conic-gradient(${slots.map((c, k) => `${c} ${(k / slots.length) * 100}% ${((k + 1) / slots.length) * 100}%`).join(", ")})` };
  }
  if (record.type === "bitmap") {
    const url = imageUrl(p("asset"));
    return url
      ? { background: `url(${url}) center / cover` }
      : { background: "repeating-linear-gradient(45deg, #2a2e33 0 4px, #34393f 4px 8px)" };
  }
  const map = record.maps.baseColor && model.doc.maps?.[wiredId(record.maps.baseColor).id];
  if (map && depth < 4) return swatch(map, depth + 1);
  const c = p("baseColor");
  if (record.type === "physical") return { background: `url(${sphere(c, Number(p("roughness")), Number(p("metalness")), Number(p("transparency")), p("emitColor"), Number(p("emission")))}) center / cover, #2a2e33` };
  return {
    background: `radial-gradient(circle at 35% 30%, color-mix(in srgb, ${c} 55%, white), ${c} 45%, color-mix(in srgb, ${c} 50%, black))`,
  };
}
