// Helpers the operators share: reading a node's settings, small geometry builders, bounds. Part of packages/cook's
// procedural graphs (graph.ts re-exports them; docs/graphs.md).
import * as THREE from "three";
import { type Params } from "@3js-studio/scene";
import { Geometry, type V3 } from "@open-formats/geo";

export const num = (p: Params, name: string, fallback = 0) => (typeof p[name] === "number" && Number.isFinite(p[name]) ? (p[name] as number) : fallback);
export const int = (p: Params, name: string, fallback = 0) => Math.round(num(p, name, fallback));
export const str = (p: Params, name: string, fallback = "") => (typeof p[name] === "string" ? (p[name] as string) : fallback);
export const bool = (p: Params, name: string, fallback = false) => (typeof p[name] === "boolean" ? (p[name] as boolean) : fallback);
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A polygon mesh from points (three numbers each) and faces (point numbers each). */
export function polygons(points: number[], faces: number[][]): Geometry {
  const g = new Geometry();
  g.addPoints(points);
  const pointOf: number[] = [];
  const start = [0];
  for (const f of faces) {
    pointOf.push(...f);
    start.push(pointOf.length);
  }
  g.pointOf = Int32Array.from(pointOf);
  g.primStart = Int32Array.from(start);
  g.primKind = new Uint8Array(faces.length);
  g.primClosed = new Uint8Array(faces.length).fill(1);
  return g;
}

/** Column-major 4×4 (m[c * 4 + r]) from a move, a turn in degrees (X, then Y, then Z) and a scale. */
export function matrix(t: V3, rDeg: V3, s: V3): number[] {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...t),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...(rDeg.map((d) => (d * Math.PI) / 180) as V3), "XYZ")),
    new THREE.Vector3(...s),
  );
  return m.elements.slice();
}

export function bounds(g: Geometry): { min: V3; max: V3; size: number } {
  const P = g.get("point", "position")?.data;
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let p = 0; P && p < g.pointCount; p++)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, P[p * 3 + k]!);
      max[k] = Math.max(max[k]!, P[p * 3 + k]!);
    }
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [0, 0, 0], size: 0 };
  return { min, max, size: Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) };
}

/** What Walk Curves (open-formats' fanSeeds and walkSurface) writes itself: no carried attribute or age may take these. */
export const WALK_WRITES = ["position", "normal", "radius", "age", "direction", "up", "side", "length", "fan", "key", "depth", "curveu", "curvenum", "curvelength", "walkDistance", "walkEnd", "endDirection"];

/** An expression list split at its top-level commas (not those inside a function's brackets). */
export function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out.map((t) => t.trim()).filter(Boolean).length ? out.map((t) => t.trim()) : ["0"];
}

/** How far across the points a melt takes: those of its polylines (of a group, or all) and of its sphere group. */
export function meltedSize(g: Geometry, curves: string, spheres: string): number {
  const P = g.get("point", "position")?.data;
  const inCurves = curves ? g.get("primitive", curves)?.data : undefined;
  const inSpheres = spheres ? g.get("point", spheres)?.data : undefined;
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  const take = (q: number) => {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, P![q * 3 + k]!);
      max[k] = Math.max(max[k]!, P![q * 3 + k]!);
    }
  };
  if (!P) return 0;
  for (let prim = 0; prim < g.primitiveCount; prim++) {
    if (g.kindOf(prim) !== "polyline" || (curves && !inCurves?.[prim])) continue;
    for (const q of g.primitivePoints(prim)) take(q);
  }
  for (let q = 0; inSpheres && q < g.pointCount; q++) if (inSpheres[q]) take(q);
  return Number.isFinite(min[0]) ? Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) : 0;
}

export const empty = () => new Geometry();
export const first =(inputs: (Geometry | null)[]) => inputs[0] ?? empty();
