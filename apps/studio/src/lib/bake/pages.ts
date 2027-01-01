// The page an object's materials are drawn into for a `.glb`: whether the UVs it has will do, the charts of an unwrap laid
// out at a density in texels per metre, the mesh split where its charts part, the tangents its normal map is read by, and
// the empty texels between charts filled. Numbers in, numbers out (no renderer, no page), so Node can test it.
import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import { potpack } from "three/addons/libs/potpack.module.js";
import { unwrapUVs } from "three/addons/utils/unwrapUVs.js";

/** Texels to a metre of surface, unless asked: about a millimetre each. */
export const TEXELS_PER_METRE = 1024;
/** The longest side of a page, unless asked. */
export const LARGEST_PAGE = 2048;
/** And the longest that can be asked for: one of 8192 took 3 GB of the page's memory and held it six seconds at a time. */
export const LARGEST_ALLOWED = 4096;

/** Texels kept clear round each chart, so filtering and the first mip levels stay inside it. */
const GUTTER = 3;
/** The least texels across the largest thing on a page: a screw's head a millimetre wide is still drawn. */
const LEAST = 8;
/** A page's sides are whole blocks of this many texels, as block compression (KTX2) asks. */
const BLOCK = 4;

export interface PageSize {
  width: number;
  height: number;
  /** What it came to: less than asked for where the largest page held it down. */
  texelsPerMetre: number;
}

const block = (texels: number, largest: number) => Math.min(largest, Math.max(BLOCK, Math.ceil(texels / BLOCK) * BLOCK));
/** The largest page as whole blocks. */
const whole = (largest: number) => Math.max(BLOCK, Math.floor(largest / BLOCK) * BLOCK);

/**
 * How many metres the whole of a UV set's square spans along u and along v, when a picture can be drawn into it: every
 * triangle inside the square, none mirrored, none over another, the surface nowhere much more stretched than elsewhere,
 * and enough of the square used to be worth its size. Null when it can't. `positions` (metres) and `uvs` are per corner.
 */
export function usableUvs(positions: ArrayLike<number>, uvs: ArrayLike<number>): { width: number; height: number } | null {
  const triangles = positions.length / 9;
  if (!triangles) return null;
  const across: number[] = [];
  const up: number[] = [];
  const areas: number[] = [];
  let surface = 0;
  let used = 0;
  let width = 0;
  let height = 0;
  for (let t = 0; t < triangles; t++) {
    const at = (k: number, c: number) => positions[9 * t + 3 * k + c]!;
    const e1 = [0, 1, 2].map((c) => at(1, c) - at(0, c));
    const e2 = [0, 1, 2].map((c) => at(2, c) - at(0, c));
    const area = 0.5 * Math.hypot(e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!);
    for (let k = 0; k < 6; k++) {
      const c = uvs[6 * t + k]!;
      if (!(c >= -1e-4 && c <= 1 + 1e-4)) return null;
    }
    // A triangle with no surface draws nothing, whatever its UVs.
    if (area < 1e-14) continue;
    const [u0, v0, u1, v1, u2, v2] = [0, 1, 2, 3, 4, 5].map((k) => uvs[6 * t + k]!) as [number, number, number, number, number, number];
    const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    if (!(det > 1e-12)) return null;
    const du = e1.map((e, c) => (e * (v2 - v0) - e2[c]! * (v1 - v0)) / det);
    const dv = e1.map((e, c) => (e2[c]! * (u1 - u0) - e * (u2 - u0)) / det);
    const a = Math.hypot(...du);
    const b = Math.hypot(...dv);
    // Sheared past 45°, a texel is a sliver of the surface.
    if (Math.abs(du[0]! * dv[0]! + du[1]! * dv[1]! + du[2]! * dv[2]!) > 0.71 * a * b) return null;
    across.push(a);
    up.push(b);
    areas.push(area);
    surface += area;
    used += det / 2;
    width += a * area;
    height += b * area;
  }
  if (!surface || used < 0.3) return null;
  width /= surface;
  height /= surface;
  let stretched = 0;
  for (let k = 0; k < areas.length; k++) if (Math.max(across[k]! / width, width / across[k]!, up[k]! / height, height / up[k]!) > 2) stretched += areas[k]!;
  if (stretched > 0.02 * surface || overlaps(uvs)) return null;
  return { width, height };
}

/** Whether triangles of a layout lie over one another, by the points of a grid that fall well inside two of them. */
function overlaps(uvs: ArrayLike<number>, grid = 512): boolean {
  const hits = new Uint8Array(grid * grid);
  let covered = 0;
  let twice = 0;
  for (let t = 0; t < uvs.length / 6; t++) {
    const p = [0, 1, 2, 3, 4, 5].map((k) => uvs[6 * t + k]! * grid - 0.5) as [number, number, number, number, number, number];
    const [ax, ay, bx, by, cx, cy] = p;
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (!(det > 0)) continue;
    const [x0, x1] = [Math.max(0, Math.ceil(Math.min(ax, bx, cx))), Math.min(grid - 1, Math.floor(Math.max(ax, bx, cx)))];
    const [y0, y1] = [Math.max(0, Math.ceil(Math.min(ay, by, cy))), Math.min(grid - 1, Math.floor(Math.max(ay, by, cy)))];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const s = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det;
        const r = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det;
        if (s < 1e-6 || r < 1e-6 || s + r > 1 - 1e-6) continue;
        if (hits[y * grid + x]) twice++;
        else covered += hits[y * grid + x] = 1;
      }
  }
  return twice > 0.001 * covered;
}

/** A page for a surface that takes the whole square: `width` and `height` in metres, as `usableUvs` answers them. */
export function wholePage(metres: { width: number; height: number }, texelsPerMetre: number, largest: number): PageSize {
  const cap = whole(largest);
  const density = Math.min(Math.max(texelsPerMetre, LEAST / Math.max(metres.width, metres.height)), cap / metres.width, cap / metres.height);
  return { width: block(metres.width * density, cap), height: block(metres.height * density, cap), texelsPerMetre: density };
}

export interface Charts {
  /** Per corner, its place in its chart, in metres from the chart's corner. */
  corners: Float32Array;
  /** Per triangle, its chart. */
  chartOf: Int32Array;
  /** Per chart, its width and height in metres. */
  sizes: Float32Array;
}

/** A surface cut into flat charts, all at one scale (three's unwrapper). `positions` in metres, per corner; null when it can't be. */
export function unwrapped(positions: Float32Array): Charts | null {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  const mesh = new Mesh(geometry);
  // Laid out large, so few triangles fall under a texel of the unwrapper's own page; that page is thrown away.
  const resolution = 8192;
  const made = unwrapUVs(mesh, { attribute: "uv", mode: "normal", resolution, padding: 1, respectUVSeams: false });
  if (!made?.charts.length || !(made.texelsPerUnit > 0)) return null;
  const chartOf = Int32Array.from(made.meshes[0]!.faceCharts as ArrayLike<number>);
  const uv = mesh.geometry.getAttribute("uv");
  const index = mesh.geometry.getIndex()!;
  const corners = new Float32Array(2 * index.count);
  const border = 1.5;
  const boxes = made.charts as { x: number; y: number; width: number; height: number }[];
  const sizes = Float32Array.from(boxes.flatMap((b) => [(b.width - 2 * border) / made.texelsPerUnit, (b.height - 2 * border) / made.texelsPerUnit]));
  for (let t = 0; t < chartOf.length; t++) {
    const at = [0, 1, 2].map((k) => index.getX(3 * t + k)).map((v) => [uv.getX(v) * resolution, uv.getY(v) * resolution] as const);
    // A sliver the unwrapper left out sits on a neighbour's corner: in that neighbour's chart.
    if (chartOf[t]! < 0) chartOf[t] = Math.max(0, boxes.findIndex((b) => at[0]![0] >= b.x && at[0]![0] <= b.x + b.width && at[0]![1] >= b.y && at[0]![1] <= b.y + b.height));
    const box = boxes[chartOf[t]!]!;
    at.forEach(([x, y], k) => {
      corners[2 * (3 * t + k)] = Math.max(0, x - box.x - border) / made.texelsPerUnit;
      corners[2 * (3 * t + k) + 1] = Math.max(0, y - box.y - border) / made.texelsPerUnit;
    });
  }
  return { corners, chartOf, sizes };
}

/** Charts packed on one page at a density, or at the most that fits the largest page, with each corner's UV. */
export function packedPage(charts: Charts, texelsPerMetre: number, largest: number): PageSize & { uvs: Float32Array } {
  const cap = whole(largest);
  const count = charts.sizes.length / 2;
  const pack = (density: number) => {
    const boxes = Array.from({ length: count }, (_, chart) => {
      const w = Math.max(1, Math.ceil(charts.sizes[2 * chart]! * density)) + 2 * GUTTER;
      const h = Math.max(1, Math.ceil(charts.sizes[2 * chart + 1]! * density)) + 2 * GUTTER;
      // Lying down, tall charts leave less of the page empty (it is packed by rows); a quarter turn, never mirrored.
      const turned = h > w;
      return { chart, turned, w: turned ? h : w, h: turned ? w : h, x: 0, y: 0 };
    });
    const { w, h } = potpack(boxes);
    return { boxes, w, h, density };
  };
  let widest = 0;
  for (const side of charts.sizes) widest = Math.max(widest, side);
  let made = pack(Math.max(texelsPerMetre, LEAST / (widest || 1)));
  if (Math.max(made.w, made.h) > cap) {
    // The gutters take the same texels at any density: halve in on the most that fits. With more charts than the page has
    // room for even so, the last is the smallest there is, and the page grows past the cap rather than losing any.
    let low = 0;
    let high = made.density;
    let best = pack(0);
    for (let k = 0; k < 18; k++) {
      const trial = pack((low + high) / 2);
      if (Math.max(trial.w, trial.h) <= cap) (low = trial.density), (best = trial);
      else high = trial.density;
    }
    made = best;
  }
  const limit = Math.max(cap, whole(Math.max(made.w, made.h) + BLOCK));
  const width = block(made.w, limit);
  const height = block(made.h, limit);
  const uvs = new Float32Array(charts.corners.length);
  const placed = new Map(made.boxes.map((b) => [b.chart, b]));
  for (let corner = 0; corner < uvs.length / 2; corner++) {
    const box = placed.get(charts.chartOf[Math.floor(corner / 3)]!)!;
    const u = charts.corners[2 * corner]! * made.density;
    const v = charts.corners[2 * corner + 1]! * made.density;
    const [x, y] = box.turned ? [box.w - 2 * GUTTER - v, u] : [u, v];
    uvs[2 * corner] = (box.x + GUTTER + x) / width;
    uvs[2 * corner + 1] = (box.y + GUTTER + y) / height;
  }
  return { width, height, texelsPerMetre: made.density, uvs };
}

/**
 * The mesh's vertices once each corner has a UV on the page: a vertex whose corners part there becomes several. `source`
 * says which vertex each new one copies, `index` the triangles, `uv` the page's UVs. `cornerOf` is the old index.
 */
export function splitByPage(cornerOf: ArrayLike<number>, uvs: ArrayLike<number>): { source: Uint32Array; index: Uint32Array; uv: Float32Array } {
  const known = new Map<string, number>();
  const source: number[] = [];
  const uv: number[] = [];
  const index = new Uint32Array(cornerOf.length);
  for (let corner = 0; corner < cornerOf.length; corner++) {
    const [u, v] = [uvs[2 * corner]!, uvs[2 * corner + 1]!];
    const key = `${cornerOf[corner]} ${u} ${v}`;
    let at = known.get(key);
    if (at === undefined) {
      known.set(key, (at = source.length));
      source.push(cornerOf[corner]!);
      uv.push(u, v);
    }
    index[corner] = at;
  }
  return { source: Uint32Array.from(source), index, uv: Float32Array.from(uv) };
}

/**
 * Tangents (glTF's: x, y, z, and w the bitangent's side, B = cross(N, T) × w) along a UV set's u, at each vertex of an
 * indexed mesh, square to its normal. A vertex whose triangles have no place in the set gets one square to its normal.
 */
export function tangentsOf(positions: ArrayLike<number>, normals: ArrayLike<number>, uvs: ArrayLike<number>, index: ArrayLike<number>): Float32Array {
  const count = positions.length / 3;
  const along = new Float64Array(3 * count);
  const up = new Float64Array(3 * count);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t]!, index[t + 1]!, index[t + 2]!];
    const [u1, v1] = [uvs[2 * b]! - uvs[2 * a]!, uvs[2 * b + 1]! - uvs[2 * a + 1]!];
    const [u2, v2] = [uvs[2 * c]! - uvs[2 * a]!, uvs[2 * c + 1]! - uvs[2 * a + 1]!];
    // The sign alone: each triangle weighs by its surface, not by how much of the page it has.
    const side = Math.sign(u1 * v2 - u2 * v1);
    if (!side) continue;
    for (let k = 0; k < 3; k++) {
      const e1 = positions[3 * b + k]! - positions[3 * a + k]!;
      const e2 = positions[3 * c + k]! - positions[3 * a + k]!;
      const du = side * (e1 * v2 - e2 * v1);
      const dv = side * (e2 * u1 - e1 * u2);
      for (const vertex of [a, b, c]) {
        along[3 * vertex + k]! += du;
        up[3 * vertex + k]! += dv;
      }
    }
  }
  const out = new Float32Array(4 * count);
  for (let i = 0; i < count; i++) {
    const n = [normals[3 * i]!, normals[3 * i + 1]!, normals[3 * i + 2]!];
    const length = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) n[k]! /= length;
    let t = [along[3 * i]!, along[3 * i + 1]!, along[3 * i + 2]!];
    const size = Math.hypot(...t);
    const inward = (t[0]! * n[0]! + t[1]! * n[1]! + t[2]! * n[2]!) / (size || 1);
    if (!size || Math.abs(inward) > 0.9999) t = Math.abs(n[0]!) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    const d = t[0]! * n[0]! + t[1]! * n[1]! + t[2]! * n[2]!;
    t = t.map((x, k) => x - d * n[k]!);
    const l = Math.hypot(...t) || 1;
    t = t.map((x) => x / l);
    const b = [n[1]! * t[2]! - n[2]! * t[1]!, n[2]! * t[0]! - n[0]! * t[2]!, n[0]! * t[1]! - n[1]! * t[0]!];
    const w = b[0]! * up[3 * i]! + b[1]! * up[3 * i + 1]! + b[2]! * up[3 * i + 2]! < 0 ? -1 : 1;
    out.set([t[0]!, t[1]!, t[2]!, w], 4 * i);
  }
  return out;
}

/**
 * The texels no triangle covers (alpha 0) given their surroundings' colour, near ones first and further ones broader, so
 * no mip level of the page pulls in a colour that isn't the material's. RGBA rows, changed in place; the alpha is left.
 */
export function fillPage(pixels: Float32Array, width: number, height: number): void {
  const levels: { data: Float32Array; width: number; height: number }[] = [];
  let from = { data: pixels, width, height };
  while (from.width > 1 || from.height > 1) {
    const to = { data: new Float32Array(0), width: Math.ceil(from.width / 2), height: Math.ceil(from.height / 2) };
    to.data = new Float32Array(4 * to.width * to.height);
    let empty = false;
    for (let y = 0; y < to.height; y++)
      for (let x = 0; x < to.width; x++) {
        let [r, g, b, a] = [0, 0, 0, 0];
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            if (2 * x + dx >= from.width || 2 * y + dy >= from.height) continue;
            const k = 4 * ((2 * y + dy) * from.width + 2 * x + dx);
            const w = from.data[k + 3]!;
            r += w * from.data[k]!;
            g += w * from.data[k + 1]!;
            b += w * from.data[k + 2]!;
            a += w;
          }
        if (!a) empty = true;
        else to.data.set([r / a, g / a, b / a, 1], 4 * (y * to.width + x));
      }
    levels.push(to);
    from = to;
    if (!empty) break;
  }
  for (let l = levels.length - 1; l >= 0; l--) {
    const coarse = levels[l]!;
    const fine = l ? levels[l - 1]! : { data: pixels, width, height };
    for (let y = 0; y < fine.height; y++)
      for (let x = 0; x < fine.width; x++) {
        const k = 4 * (y * fine.width + x);
        if (fine.data[k + 3]! > 0) continue;
        const c = 4 * ((y >> 1) * coarse.width + (x >> 1));
        fine.data[k] = coarse.data[c]!;
        fine.data[k + 1] = coarse.data[c + 1]!;
        fine.data[k + 2] = coarse.data[c + 2]!;
        // A level's own texels count once filled; the page keeps what was covered.
        if (l) fine.data[k + 3] = 1;
      }
  }
}
