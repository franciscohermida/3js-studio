// A cooked mesh's numbers made small for a link, and back. Places are rounded to one grid for the whole scene (1/65,536 m, 15 thousandths of a
// millimetre), so faces that touch across two objects still do; normals to two 16-bit numbers (an octahedron unfolded); a map's coordinates to
// 1/65,536 of it. Each number is told as its difference from the vertex before, its bytes gathered place by place, which deflate takes well.
import * as THREE from "three";
import type { BundleWriter, Part } from "./bundle.ts";

const STEP = 65536;

interface BakedAttribute {
  /** Numbers a vertex in the file, and how they are read: on the grid, a normal, or as they are (32-bit floats). */
  size: number;
  as: "grid" | "normal" | "float";
  part: Part;
}
export interface BakedGeometry {
  vertices: number;
  attributes: Record<string, BakedAttribute>;
  index: { count: number; part: Part } | null;
}

/** Whole numbers as differences from the vertex before, their four bytes apart. */
function told(values: Int32Array, size: number): Uint8Array {
  const n = values.length;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const d = (values[i]! - (i >= size ? values[i - size]! : 0)) | 0;
    const z = ((d << 1) ^ (d >> 31)) >>> 0;
    for (let b = 0; b < 4; b++) out[b * n + i] = (z >>> (8 * b)) & 255;
  }
  return out;
}
function heard(bytes: Uint8Array, size: number): Int32Array {
  const n = bytes.length / 4;
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const z = (bytes[i]! | (bytes[n + i]! << 8) | (bytes[2 * n + i]! << 16) | (bytes[3 * n + i]! << 24)) >>> 0;
    out[i] = ((z >>> 1) ^ -(z & 1)) + (i >= size ? out[i - size]! : 0);
  }
  return out;
}

export function bakeGeometry(g: THREE.BufferGeometry, to: BundleWriter): BakedGeometry {
  const attributes: BakedGeometry["attributes"] = {};
  const vertices = g.getAttribute("position").count;
  for (const [name, a] of Object.entries(g.attributes)) {
    const size = a.itemSize;
    if (name === "normal") {
      const v = new Int32Array(vertices * 2);
      for (let i = 0; i < vertices; i++) {
        const [x, y, z] = [a.getX(i), a.getY(i), a.getZ(i)];
        const l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
        let [p, q] = [x / l, y / l];
        if (z < 0) [p, q] = [(1 - Math.abs(q)) * (p < 0 ? -1 : 1), (1 - Math.abs(p)) * (q < 0 ? -1 : 1)];
        v[2 * i] = Math.round(p * 32767);
        v[2 * i + 1] = Math.round(q * 32767);
      }
      attributes[name] = { size: 2, as: "normal", part: to.add(told(v, 2)) };
      continue;
    }
    const flat = new Float32Array(vertices * size);
    for (let i = 0; i < vertices; i++) for (let k = 0; k < size; k++) flat[i * size + k] = a.getComponent(i, k);
    const grid = name === "position" || /^uv\d*$/.test(name);
    attributes[name] = grid ? { size, as: "grid", part: to.add(told(Int32Array.from(flat, (x) => Math.round(x * STEP)), size)) } : { size, as: "float", part: to.add(flat) };
  }
  return { vertices, attributes, index: g.index ? { count: g.index.count, part: to.add(told(Int32Array.from(g.index.array), 1)) } : null };
}

export function bakedGeometry(baked: BakedGeometry, part: (p: Part) => Uint8Array<ArrayBuffer>): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const n = baked.vertices;
  for (const [name, a] of Object.entries(baked.attributes)) {
    const bytes = part(a.part);
    if (a.as === "float") {
      g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(bytes.slice().buffer), a.size));
    } else if (a.as === "grid") {
      g.setAttribute(name, new THREE.BufferAttribute(Float32Array.from(heard(bytes, a.size), (x) => x / STEP), a.size));
    } else {
      const v = heard(bytes, 2);
      const out = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        let [x, y] = [v[2 * i]! / 32767, v[2 * i + 1]! / 32767];
        const z = 1 - Math.abs(x) - Math.abs(y);
        if (z < 0) [x, y] = [(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1)];
        const l = Math.hypot(x, y, z) || 1;
        out.set([x / l, y / l, z / l], i * 3);
      }
      g.setAttribute(name, new THREE.BufferAttribute(out, 3));
    }
  }
  if (baked.index) {
    const v = heard(part(baked.index.part), 1);
    g.setIndex(new THREE.BufferAttribute(n > 65535 ? Uint32Array.from(v) : Uint16Array.from(v), 1));
  }
  return g;
}
