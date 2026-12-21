// The motes at a frame as one mesh, for a renderer to trace as real geometry (boa-ray, the views): each plain mote a small sphere of
// its own width, each flake a flat disc facing its turned normal, each thread of lint a thin bent tube along nine points,
// the few large ones by the lens spheres too. Nothing is painted: a mote is as bright as the lamps make it, shadowed by the scene, and
// blurred by the camera's own lens. One mesh, not instances: a renderer traverses it faster at this size, and every exporter takes it.
// Plain TypeScript, numbers only, millimetres in and the caller's units out.
import { type DustMade, stepOf, stepTime, turned, type Walk } from "./motes.ts";
import type { DustSettings } from "./settings.ts";

/** The materials a mote's triangles take: its kind, then its albedo's bin (ALBEDO_BINS from 0.45 to 0.95). */
export const ALBEDO_BINS = 4;
export const KINDS = ["mote", "flake"] as const;
export const materialIndex = (kind: 0 | 1, albedo: number): number => kind * ALBEDO_BINS + Math.min(ALBEDO_BINS - 1, Math.max(0, Math.floor(((albedo - 0.45) / 0.5) * ALBEDO_BINS)));
/** A bin's albedo: its middle. */
export const binAlbedo = (bin: number): number => 0.45 + ((bin + 0.5) / ALBEDO_BINS) * 0.5;

export interface DustMesh {
  positions: Float32Array;
  normals: Float32Array;
  index: Uint32Array;
  /** Runs of triangles by material (`materialIndex`), in index order. */
  groups: { start: number; count: number; material: number }[];
  /** What it holds: motes in all, by kind, and the triangles. */
  counts: { motes: number; spheres: number; flakes: number; fibres: number; triangles: number };
}

type V3 = [number, number, number];

/** An icosahedron's corners and faces, split `times` times, on the unit sphere. */
function icosphere(times: number): { v: V3[]; f: [number, number, number][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  let v: V3[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let f: [number, number, number][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const norm = (p: V3): V3 => {
    const l = Math.hypot(...p);
    return [p[0] / l, p[1] / l, p[2] / l];
  };
  v = v.map(norm);
  for (let k = 0; k < times; k++) {
    const mid = new Map<string, number>();
    const half = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let i = mid.get(key);
      if (i === undefined) {
        i = v.length;
        v.push(norm([(v[a]![0] + v[b]![0]) / 2, (v[a]![1] + v[b]![1]) / 2, (v[a]![2] + v[b]![2]) / 2]));
        mid.set(key, i);
      }
      return i;
    };
    f = f.flatMap(([a, b, c]) => {
      const ab = half(a, b), bc = half(b, c), ca = half(c, a);
      return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]] as [number, number, number][];
    });
  }
  return { v, f };
}
const SMALL = icosphere(0);
const LARGE = icosphere(1);
/** Motes at least this wide (mm) get the finer sphere: under a pixel the coarse one can't be told from it. */
const FINE_FROM = 0.1;
/** A flake's disc and a fibre's tube: sides round. */
const DISC_SIDES = 8;
const TUBE_SIDES = 6;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const crossV = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unitV = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** Two directions square to `n` and each other. */
function across(n: V3): [V3, V3] {
  const other: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unitV(crossV(n, other));
  return [u, crossV(n, u)];
}

/**
 * The motes at a scene frame, at its open shutter's middle (the shutter is open for half the frame; a
 * still mesh takes its middle). `scale` turns millimetres into the caller's units.
 */
export function dustMesh(made: DustMade, walk: Walk, s: DustSettings, frame: number, scale: number): DustMesh {
  const m = made.motes;
  const local = Math.max(0, frame - s.start);
  const step = stepOf(local);
  const P = walk.at(step);
  const n = turned(m, stepTime(s, step));
  const byMaterial = new Map<number, number[]>();
  const pos: number[] = [];
  const nor: number[] = [];
  const counts = { motes: m.n, spheres: 0, flakes: 0, fibres: 0, triangles: 0 };
  const tri = (material: number, a: number, b: number, c: number) => {
    let list = byMaterial.get(material);
    if (!list) byMaterial.set(material, (list = []));
    list.push(a, b, c);
  };
  const vertex = (p: V3, q: V3) => {
    pos.push(p[0] * scale, p[1] * scale, p[2] * scale);
    nor.push(q[0], q[1], q[2]);
    return pos.length / 3 - 1;
  };
  for (let i = 0; i < m.n; i++) {
    const c: V3 = [P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!];
    const w = m.size[i]!;
    const face: V3 = unitV([n[i * 3]!, n[i * 3 + 1]!, n[i * 3 + 2]!]);
    if (m.fibre[i]) {
      // A bent thread of lint, turning: nine points along it, a tube as thick as the mote is wide.
      const d2: V3 = [m.axis[i * 3]!, m.axis[i * 3 + 1]!, m.axis[i * 3 + 2]!];
      const len = m.long[i]!;
      const bend = m.bend[i * 2]!;
      const pts: V3[] = [];
      for (let k = 0; k < 9; k++) {
        const a = k / 8;
        pts.push([0, 1, 2].map((j) => c[j]! + face[j]! * len * (a - 0.5) + d2[j]! * len * bend * (4 * a * (1 - a))) as V3);
      }
      const material = materialIndex(0, m.alb[i]!);
      let ring: number[] = [];
      for (let k = 0; k < 9; k++) {
        const along = unitV(sub(pts[Math.min(k + 1, 8)]!, pts[Math.max(k - 1, 0)]!));
        const [u, v] = across(along);
        const next: number[] = [];
        for (let j = 0; j < TUBE_SIDES; j++) {
          const a = (j / TUBE_SIDES) * 2 * Math.PI;
          const out: V3 = [0, 1, 2].map((q) => u[q]! * Math.cos(a) + v[q]! * Math.sin(a)) as V3;
          next.push(vertex([0, 1, 2].map((q) => pts[k]![q]! + (out[q]! * w) / 2) as V3, out));
        }
        if (ring.length)
          for (let j = 0; j < TUBE_SIDES; j++) {
            const j1 = (j + 1) % TUBE_SIDES;
            tri(material, ring[j]!, ring[j1]!, next[j1]!);
            tri(material, ring[j]!, next[j1]!, next[j]!);
          }
        ring = next;
      }
      counts.fibres++;
    } else if (m.flake[i]) {
      // A flat flake, facing its turned normal: a disc as wide as the mote, seen from either side.
      const material = materialIndex(1, m.alb[i]!);
      const [u, v] = across(face);
      const centre = vertex(c, face);
      const rim: number[] = [];
      for (let j = 0; j < DISC_SIDES; j++) {
        const a = (j / DISC_SIDES) * 2 * Math.PI;
        rim.push(vertex([0, 1, 2].map((q) => c[q]! + ((u[q]! * Math.cos(a) + v[q]! * Math.sin(a)) * w) / 2) as V3, face));
      }
      for (let j = 0; j < DISC_SIDES; j++) tri(material, centre, rim[j]!, rim[(j + 1) % DISC_SIDES]!);
      counts.flakes++;
    } else {
      const sphere = w >= FINE_FROM ? LARGE : SMALL;
      const material = materialIndex(0, m.alb[i]!);
      const first = pos.length / 3;
      for (const q of sphere.v) vertex([c[0] + (q[0] * w) / 2, c[1] + (q[1] * w) / 2, c[2] + (q[2] * w) / 2], q);
      for (const [a, b, d] of sphere.f) tri(material, first + a, first + b, first + d);
      counts.spheres++;
    }
  }
  const index: number[] = [];
  const groups: DustMesh["groups"] = [];
  for (const material of [...byMaterial.keys()].sort((a, b) => a - b)) {
    const list = byMaterial.get(material)!;
    groups.push({ start: index.length, count: list.length, material });
    for (const k of list) index.push(k);
  }
  counts.triangles = index.length / 3;
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), index: new Uint32Array(index), groups, counts };
}
