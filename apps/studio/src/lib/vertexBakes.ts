// The cooker's per-vertex bakes in the views (packages/cook vertexBake.ts): `occlusion`, `edge`, `height` and
// `propHeight`, baked onto the views' meshes whose materials read them (a MaterialX geompropvalue, the Attribute map),
// with the whole scene round them as the asset, so a material's grime and wear show in the studio as they will in a game
// (before this, two test models' grime materials read nothing in the views, 2026-12-13). A geometry made again (a modifier
// changed) is baked again; the rest keep theirs. The bake refines as the cooker's does (big faces split where occlusion
// changes across them), so the views show the grime a game will; Vertex snap passes over the vertices it adds.
import { bakeVertexAttributes } from "@3js-studio/cook";
import * as THREE from "three";

/** The attributes the cooker bakes, as a material names them. */
export const VERTEX_BAKES = new Set(["occlusion", "edge", "height", "propHeight"]);
/** Past this many vertices in the scene, occlusion isn't baked in the views (each vertex casts 32 rays). */
const MAX_OCCLUSION_VERTICES = 400_000;

const pending = new Set<THREE.Mesh>();
let baked: () => void = () => {};
/** Called once a bake has written attributes, for the views to draw again. */
export const onVertexBaked = (listener: () => void) => void (baked = listener);
let timer: ReturnType<typeof setTimeout> | null = null;

/** A mesh drawn with `materials`: baked soon when they read a bake its geometry lacks. */
export function wantVertexBakes(mesh: THREE.Mesh, materials: THREE.Material | THREE.Material[]): void {
  const reads = (Array.isArray(materials) ? materials : [materials]).flatMap((m) => (m.userData.attributes as string[] | undefined) ?? []);
  if (!reads.some((name) => VERTEX_BAKES.has(name) && !mesh.geometry.getAttribute(name))) return;
  // A geometry baked once and found lacking still (its bake said no occlusion) isn't tried again.
  if (mesh.geometry.userData.vertexBaked) return;
  pending.add(mesh);
  if (timer === null) timer = setTimeout(flush, 200);
}

function rootOf(object: THREE.Object3D): THREE.Object3D {
  let o = object;
  while (o.parent) o = o.parent;
  return o;
}

function shown(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

function flush(): void {
  timer = null;
  const meshes = [...pending].filter((m) => m.parent);
  pending.clear();
  if (!meshes.length) return;
  const roots = new Set(meshes.map(rootOf));
  for (const root of roots) {
    root.updateMatrixWorld(true);
    const wanted = new Set(meshes.filter((m) => rootOf(m) === root).map((m) => m.geometry));
    // Every surface shown is the asset: what occludes, and what the heights span.
    const all: THREE.Mesh[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m as THREE.InstancedMesh).isInstancedMesh && m.geometry?.getAttribute("position") && (wanted.has(m.geometry) || shown(m))) all.push(m);
    });
    const vertices = all.reduce((s, m) => s + m.geometry.getAttribute("position").count, 0);
    const started = performance.now();
    const report = bakeVertexAttributes(
      { meshes: [], instances: [], pieces: all.map((m) => ({ pivot: m.matrixWorld.clone(), meshes: [{ geometry: m.geometry }] })) },
      { only: (g) => wanted.has(g), occlusion: vertices <= MAX_OCCLUSION_VERTICES },
    );
    for (const g of wanted) g.userData.vertexBaked = true;
    // three builds a node material again for a geometry's new attribute only when the material changes too.
    for (const m of meshes) for (const material of [m.material].flat()) material.needsUpdate = true;
    if (vertices > MAX_OCCLUSION_VERTICES) console.warn(`The views baked edge and heights but not occlusion: the scene has ${vertices} vertices (over ${MAX_OCCLUSION_VERTICES}).`);
    else if (performance.now() - started > 500) console.info(`The views' per-vertex bakes: ${report.vertices} vertices, ${report.rays} rays, ${Math.round(report.ms)} ms.`);
  }
  baked();
}
