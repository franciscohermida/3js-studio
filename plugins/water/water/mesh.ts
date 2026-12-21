// The water's mesh, made for the camera: rings and spokes about the point under the lens, as fine as a pixel of the
// film where the camera sees the water closely, coarse elsewhere, out to the horizon. Reflections show the water's slope, so the
// normals are the waves' own (exact), and past 2 to 3 m only the normals carry them. Its layout depends on the camera alone; the
// heights and slopes at its vertices come from a sampler (the processor's Surface, or the GPU's).
import type { WaterParams } from "./params.ts";

/** The camera as the mesh reads it: where it is (x, y, z) and where it aims on the water (x, y), metres in the water's space. */
export type Camera = [x: number, y: number, z: number, aimX: number, aimY: number];

/** A block of rings sharing their spokes. */
export interface Block {
  th: Float64Array;
  R0: Float64Array;
  D0: Float64Array;
  /** Its first vertex. */
  base: number;
}

export interface Layout {
  cx: number;
  cy: number;
  blocks: Block[];
  /** Every vertex but the centre, which is last. */
  vertices: number;
  faces: Uint32Array;
  /** Subsamples along each sight line (`mesh.average`). */
  sub: number;
}

/** numpy's arange for floats: its length from the span, each value start + i × (the first step as stored). */
function arange(start: number, stop: number, step: number): number[] {
  const n = Math.ceil((stop - start) / step);
  if (!(n > 0)) return [];
  const delta = start + step - start;
  const out = [start];
  for (let i = 1; i < n; i++) out.push(i === 1 ? start + step : start + i * delta);
  return out;
}

/** A float modulo with the sign of the divisor. */
const pymod = (a: number, b: number) => a - Math.floor(a / b) * b;

/** Linear between the rows, held at the ends (numpy's interp). */
function interp(x: number, rows: [number, number][]): number {
  if (x <= rows[0]![0]) return rows[0]![1];
  for (let k = 1; k < rows.length; k++) {
    const [x1, y1] = rows[k]!;
    if (x <= x1) {
      const [x0, y0] = rows[k - 1]!;
      return y0 + ((x - x0) * (y1 - y0)) / (x1 - x0);
    }
  }
  return rows.at(-1)![1];
}

/** The original's `_spokes`: directions round the whole circle, even between lo and hi, widening outside. */
function spokes(lo: number, hi: number, step: number): number[] {
  const n = Math.ceil((hi - lo) / step);
  const inner: number[] = [];
  for (let i = 0; i <= n; i++) inner.push(lo + (i * (hi - lo)) / n);
  const rest: number[] = [];
  let a = 0;
  let s = step;
  const gap = 2 * Math.PI - (hi - lo);
  while (a < gap / 2 - 0.02) {
    s = Math.min(s * 1.3, 0.2);
    a += s;
    rest.push(Math.min(a, gap / 2 - 0.01));
  }
  const kept = [...new Set(rest)].sort((x, y) => x - y);
  return [...kept.toReversed().map((r) => lo - r), ...inner, ...kept.map((r) => hi + r)];
}

/** The original's `_zip`: triangles between two closed rings with different spokes (a inside b). */
function zip(a: Float64Array, b: Float64Array, ia: number, ib: number, out: number[]): void {
  const A = a.length;
  const B = b.length;
  let i = 0;
  let j = 0;
  while (i < A || j < B) {
    const na = i < A ? a[(i + 1) % A]! + (i + 1 >= A ? 2 * Math.PI : 0) : Infinity;
    const nb = j < B ? b[(j + 1) % B]! + (j + 1 >= B ? 2 * Math.PI : 0) : Infinity;
    if (na <= nb) {
      out.push(ia + (i % A), ib + (j % B), ia + ((i + 1) % A));
      i++;
    } else {
      out.push(ia + (i % A), ib + (j % B), ib + ((j + 1) % B));
      j++;
    }
  }
}

/**
 * The mesh's rings and spokes for a camera (the original's `mesh`, before it samples). `wide`: the breath is on, so the far rings
 * keep spokes over the whole frame. `coarse` multiplies the spacing (1 is the film's), for the views.
 */
export function layout(cam: Camera, p: WaterParams, wide: boolean, coarse = 1): Layout {
  const m = { ...p.mesh, wide: wide ? p.breath?.mesh : undefined };
  const [cx, cy, cz, tx, ty] = cam;
  const aim = Math.atan2(ty - cy, tx - cx);
  const px = m.pixel * coarse;
  const cells = m.cell.map(([r, c]) => [r, c * coarse] as [number, number]);
  const first = Math.max(cz * m.foot, m.near);
  let r = m.near;
  const rs: number[] = [];
  let nw = 0;
  while (r < m.far) {
    rs.push(r);
    const seen = ((r * r) / Math.max(cz, 0.05)) * px * m.rows;
    const fine = interp(r, cells);
    if (r < first - 1e-9) r = Math.min(r * 1.2, first);
    else if (r < m.waves_to) r += Math.max(Math.min(seen, fine), cells[0]![1] * 0.8);
    else if (m.wide && r < m.wide.to) r += Math.min(Math.max((seen / m.rows) * m.wide.rows, fine), fine * 1.15 ** (rs.length - nw));
    else r += Math.min(r * 0.15, fine * 1.2 ** (rs.length - nw));
    if (r < m.waves_to) nw = rs.length;
  }
  // numpy's gradient: one-sided at the ends, central within.
  const dr = rs.map((v, k) => (k === 0 ? rs[1]! - rs[0]! : k === rs.length - 1 ? v - rs[k - 1]! : (rs[k + 1]! - rs[k - 1]!) / 2));
  const half = ((m.fov / 2) * Math.PI) / 180;
  const ends = m.path[0].map((x) => Math.atan2(m.path[1] - cy, x - cx));
  const pad = (m.path_margin * Math.PI) / 180;
  const rel = (q: number) => aim + pymod(q - aim + Math.PI, 2 * Math.PI) - Math.PI;
  const [a, b] = ends.map(rel).sort((x, y) => x - y) as [number, number];
  const near = spokes(aim - half, aim + half, px * m.columns);
  let far = spokes(a - pad, b + pad, px * m.columns);
  if (m.wide) {
    const s = px * m.wide.columns;
    const l = arange(a - pad - s, aim - half, -s).toReversed();
    const g = arange(b + pad + s, aim + half, s);
    const rest = far.filter((q) => q > Math.max(g.length ? g.at(-1)! : b + pad, b + pad) + s || q < (l.length ? l[0]! : a - pad) - s);
    far = [...far.filter((q) => a - pad - 1e-9 <= q && q <= b + pad + 1e-9), ...l, ...g, ...rest].sort((x, y) => x - y);
    const last = far.at(-1)!;
    far = far.filter((q) => q > last - 2 * Math.PI + 0.005);
  }
  // numpy's searchsorted (left).
  let split = 0;
  while (split < rs.length && rs[split]! < m.split) split++;
  const faces: number[] = [];
  const blocks: Block[] = [];
  let base = 0;
  let before: Float64Array | null = null;
  let hub: Float64Array | null = null;
  for (const [th, from, to] of [
    [near, 0, split],
    [far, split, rs.length],
  ] as const) {
    if (to <= from) continue;
    const T = Float64Array.from(th);
    const R0 = Float64Array.from(rs.slice(from, to));
    const D0 = Float64Array.from(dr.slice(from, to));
    blocks.push({ th: T, R0, D0, base });
    const nr = R0.length;
    const nt = T.length;
    // All the first triangles of the quads, then all the second, as the original stacks them.
    for (const second of [false, true])
      for (let i = 0; i < nr - 1; i++)
        for (let t = 0; t < nt; t++) {
          const A = base + i * nt + t;
          const D = base + i * nt + ((t + 1) % nt);
          const B = A + nt;
          const C = D + nt;
          if (second) faces.push(A, C, D);
          else faces.push(A, B, C);
        }
    if (base === 0) hub = T;
    else zip(before!, T, base - before!.length, base, faces);
    base += nr * nt;
    before = T;
  }
  for (let k = 0; k < hub!.length; k++) faces.push(base, k, (k + 1) % hub!.length);
  return { cx, cy, blocks, vertices: base, faces: Uint32Array.from(faces), sub: m.average };
}

/** The points each vertex is sampled at, `sub` per vertex along its sight line: x then y, vertex by vertex. */
export function samplePoints(lay: Layout): Float64Array {
  const { sub, cx, cy } = lay;
  const out = new Float64Array(lay.vertices * sub * 2);
  const qs = sub > 1 ? Array.from({ length: sub }, (_, k) => (k + 0.5) / sub - 0.5) : [0];
  for (const { th, R0, D0, base } of lay.blocks) {
    const nt = th.length;
    for (let i = 0; i < R0.length; i++)
      for (let t = 0; t < nt; t++) {
        const v = base + i * nt + t;
        for (let k = 0; k < sub; k++) {
          const R = R0[i]! + qs[k]! * D0[i]!;
          out[(v * sub + k) * 2] = cx + R * Math.cos(th[t]!);
          out[(v * sub + k) * 2 + 1] = cy + R * Math.sin(th[t]!);
        }
      }
  }
  return out;
}

/** The mesh at last: positions and normals (float32, the water's space, metres; the centre last) from each vertex's averaged height and slopes. */
export function finish(lay: Layout, p: WaterParams, hss: Float32Array): { positions: Float32Array; normals: Float32Array } {
  const n = lay.vertices + 1;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const f32 = Math.fround;
  const [f0, f1] = p.mesh.flat;
  for (const { th, R0, base } of lay.blocks) {
    const nt = th.length;
    for (let i = 0; i < R0.length; i++) {
      const calm = f32(1 - Math.min(Math.max((R0[i]! - 8) / 12, 0), 1));
      const flat = f32(1 - Math.min(Math.max((R0[i]! - f0) / (f1 - f0), 0), 1));
      for (let t = 0; t < nt; t++) {
        const v = base + i * nt + t;
        const h = f32(f32(hss[v * 3]! * calm) * flat);
        const sx = f32(hss[v * 3 + 1]! * calm);
        const sy = f32(hss[v * 3 + 2]! * calm);
        positions[v * 3] = lay.cx + R0[i]! * Math.cos(th[t]!);
        positions[v * 3 + 1] = lay.cy + R0[i]! * Math.sin(th[t]!);
        positions[v * 3 + 2] = h;
        const len = f32(Math.sqrt(sx * sx + sy * sy + 1));
        normals[v * 3] = -sx / len;
        normals[v * 3 + 1] = -sy / len;
        normals[v * 3 + 2] = 1 / len;
      }
    }
  }
  positions.set([lay.cx, lay.cy, 0], lay.vertices * 3);
  normals.set([0, 0, 1], lay.vertices * 3);
  return { positions, normals };
}

/** The whole mesh on the processor, from a sampler of height and slopes. */
export function meshOf(cam: Camera, p: WaterParams, wide: boolean, sample: (x: number, y: number, out: number[]) => void, coarse = 1) {
  const lay = layout(cam, p, wide, coarse);
  const pts = samplePoints(lay);
  const hss = new Float32Array(lay.vertices * 3);
  const o = [0, 0, 0];
  for (let v = 0; v < lay.vertices; v++) {
    let h = 0;
    let sx = 0;
    let sy = 0;
    for (let k = 0; k < lay.sub; k++) {
      sample(pts[(v * lay.sub + k) * 2]!, pts[(v * lay.sub + k) * 2 + 1]!, o);
      h += o[0]! / lay.sub;
      sx += o[1]! / lay.sub;
      sy += o[2]! / lay.sub;
    }
    hss.set([h, sx, sy], v * 3);
  }
  return { ...finish(lay, p, hss), faces: lay.faces, layout: lay };
}
