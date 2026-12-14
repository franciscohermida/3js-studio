// The Soft Selection rollout's interactive tools, as Max has them at Editable Poly and Edit Poly levels:
//
// - **Edit Soft Selection Mode**: a vertical drag in a view changes Falloff (up raises it), a click
//   moves on to Pinch, then Bubble, then Falloff again; a right click ends the mode. Max leaves it
//   without a key for Editable Poly (the user assigns one), so it has none here either: the
//   rollout's button and the action `poly.editSoftSelection` reach it.
// - **Paint Soft Selection**: Paint raises the weights under the brush towards Selection Value, Blur
//   evens them with their neighbours, Revert takes them back towards none, each by Brush Size and
//   Brush Strength. Painting turns Lock Soft Selection on; the painted weights then stand in for the
//   procedural ones (picked parts still count fully), and turning the lock off drops them, as in Max.
//
// Both take the views' left button while on (a capture listener on the window, for presses on the
// canvas), so nothing else picks; the middle button and Alt still navigate, as in Max.
import type { PolyMesh } from "@3js-studio/scene";
import * as THREE from "three";
import { reactive, ref, shallowRef } from "vue";

import { softSelection } from "../levelState.ts";
import { trianglesOf, vertexAt, verticesOf, type PolyLevel, topologyOf } from "./editPoly.ts";

export type SoftEditStage = "falloff" | "pinch" | "bubble";
/** Edit Soft Selection Mode's stage, or null when it is off. */
export const softEditStage = ref<SoftEditStage | null>(null);
/** Paint Soft Selection's brush in use, or null. */
export const paintMode = ref<"paint" | "blur" | "revert" | null>(null);
/** Max's defaults: Selection Value 1, Brush Size 20, Brush Strength 1. */
export const paintSettings = reactive({ value: 1, size: 20, strength: 1 });
/** Shaded Face Toggle: the soft selection's colours on the faces, not only the vertices. */
export const shadedFaces = ref(false);
/** Lock Soft Selection: the painted weights stand. */
export const softLocked = ref(false);

/** Painted weights per object row (`<object>/<row>`), one per vertex. */
const painted = new Map<string, Float32Array>();
export const paintedVersion = shallowRef(0);

export function paintedFor(key: string, count: number): Float32Array | null {
  if (!softLocked.value) return null;
  const w = painted.get(key);
  return w && w.length === count ? w : null;
}

export function setSoftLocked(on: boolean): void {
  softLocked.value = on;
  if (!on) painted.clear();
  paintedVersion.value++;
}

/** Where a ray meets the mesh (object space), nearest first; null when it misses. */
export function surfaceAt(mesh: PolyMesh, ray: THREE.Ray): THREE.Vector3 | null {
  let best: THREE.Vector3 | null = null;
  let bestT = Infinity;
  const point = new THREE.Vector3();
  for (const poly of mesh.polygons) {
    for (const [a, b, c] of trianglesOf(mesh, poly)) {
      if (!ray.intersectTriangle(vertexAt(mesh, a), vertexAt(mesh, b), vertexAt(mesh, c), false, point)) continue;
      const d = point.distanceTo(ray.origin);
      if (d < bestT) [best, bestT] = [point.clone(), d];
    }
  }
  return best;
}

/**
 * One dab of the brush at `at` (object space), with distances measured in the world through `space`
 * so Brush Size is in scene units whatever the object's scale. Weights start from the procedural ones
 * the first time, so painting extends the soft selection rather than starting over.
 */
export function dab(key: string, mesh: PolyMesh, space: THREE.Matrix4, at: THREE.Vector3, start: Float32Array | null): void {
  const count = mesh.positions.length / 3;
  let w = painted.get(key);
  if (!w || w.length !== count) painted.set(key, (w = start && start.length === count ? Float32Array.from(start) : new Float32Array(count)));
  const centre = at.clone().applyMatrix4(space);
  const t = topologyOf(mesh);
  const before = Float32Array.from(w);
  const p = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const d = p.copy(vertexAt(mesh, i)).applyMatrix4(space).distanceTo(centre);
    if (d >= paintSettings.size) continue;
    // Max's brush falls off smoothly to its rim.
    const u = 1 - d / paintSettings.size;
    const f = u * u * (3 - 2 * u) * Math.min(1, Math.max(0, paintSettings.strength));
    if (paintMode.value === "paint") w[i] = before[i]! + (Math.max(before[i]!, paintSettings.value) - before[i]!) * f;
    else if (paintMode.value === "revert") w[i] = before[i]! * (1 - f);
    else {
      const near = neighbours(t, count)[i]!;
      if (!near.length) continue;
      const mean = near.reduce((a, n) => a + before[n]!, 0) / near.length;
      w[i] = before[i]! + (mean - before[i]!) * f;
    }
  }
  softLocked.value = true;
  paintedVersion.value++;
}

const neighbourLists = new WeakMap<object, number[][]>();
/** Each vertex's neighbours along edges. */
function neighbours(t: ReturnType<typeof topologyOf>, count: number): number[][] {
  let n = neighbourLists.get(t);
  if (!n) {
    n = Array.from({ length: count }, () => []);
    for (const [a, b] of t.edges) n[a]!.push(b), n[b]!.push(a);
    neighbourLists.set(t, n);
  }
  return n;
}

/** The weights a move uses: painted ones (picked parts at 1) when locked, else null for the procedural ones. */
export function lockedWeights(key: string, mesh: PolyMesh, level: PolyLevel, picked: Set<number>): Float32Array | null {
  const w = paintedFor(key, mesh.positions.length / 3);
  if (!w) return null;
  const out = Float32Array.from(w);
  for (const v of verticesOf(mesh, level, picked)) out[v] = 1;
  return out;
}

/** A vertical drag in Edit Soft Selection Mode: the stage's value from where the drag began. */
export function editSoftValue(stage: SoftEditStage, from: number, dy: number, unitsPerPixel: number): void {
  if (stage === "falloff") softSelection.falloff = Math.max(0, from - dy * unitsPerPixel);
  else softSelection[stage] = from - dy * 0.01;
}
