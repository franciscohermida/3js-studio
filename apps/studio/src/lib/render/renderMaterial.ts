// What a mesh renders with when the views draw it otherwise (frozen grey, See-Through, Backface
// Cull). Kept here, not in `userData`: three's clone() and GLTFExporter write `userData` through
// JSON, which leaves a clone or a saved mesh with a plain object in place of the material.
import * as THREE from "three";
import { renderTwinOf } from "@3js-studio/materials";

type Materials = THREE.Material | THREE.Material[];

const rendered = new WeakMap<THREE.Object3D, Materials>();

export function setRenderMaterial(mesh: THREE.Object3D, material: Materials | null): void {
  if (material) rendered.set(mesh, material);
  else rendered.delete(mesh);
}

export const renderMaterialOf = (mesh: THREE.Mesh): Materials => rendered.get(mesh) ?? mesh.material;

/**
 * A node material's plain twin (@3js-studio/materials' renderTwinOf): what a renderer that reads three's ordinary
 * materials takes in its place (MuTracer, the V-Ray export), the same record's constants and image maps, the node-only
 * maps left at their value.
 */
const twinOf = (m: Materials): Materials => (Array.isArray(m) ? m.map(renderTwinOf) : renderTwinOf(m));

/**
 * What a renderer that can't run three's nodes takes (boa-ray's scene, MuTracer): a node material's plain twin, which
 * holds its images and constants. A MaterialX one stays itself: both read its document.
 */
export const plainMaterialOf = (mesh: THREE.Mesh): Materials => {
  const plain = (m: THREE.Material) => (typeof m.userData.materialX === "string" ? m : renderTwinOf(m));
  const own = renderMaterialOf(mesh);
  return Array.isArray(own) ? own.map(plain) : plain(own);
};

/**
 * A copy of a tree, each mesh with the plain material it renders with rather than the one the views draw. `drawn` is told
 * each copy's own material, its nodes with it, for what draws those into images.
 */
export function cloneAsRendered<T extends THREE.Object3D>(source: T, drawn?: (copy: THREE.Mesh, material: Materials) => void): T {
  const copy = source.clone(true) as T;
  const from: THREE.Object3D[] = [];
  source.traverse((o) => from.push(o));
  let k = 0;
  // clone() keeps the children's order, so the two walks meet the same objects.
  copy.traverse((o) => {
    const original = from[k++];
    if (!(o instanceof THREE.Mesh) || !(original instanceof THREE.Mesh)) return;
    const own = renderMaterialOf(original);
    drawn?.(o, own);
    o.material = twinOf(own);
  });
  return copy;
}
