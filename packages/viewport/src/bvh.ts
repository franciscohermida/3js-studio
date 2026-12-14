// Picking through three-mesh-bvh: a bounds tree per geometry turns a click on a million-triangle
// scene from a walk over every triangle into a few dozen box tests. Trees are built the first time
// a mesh is picked, not on load, so editing a stack (new geometry on every spinner drag) costs
// nothing until the next click.
import { BufferGeometry, Mesh, type Object3D } from "three";
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";

let installed = false;

export function installBvh(): void {
  if (installed) return;
  installed = true;
  BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
  BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
  Mesh.prototype.raycast = acceleratedRaycast;
}

/** Gives every mesh under `root` a bounds tree if it has none yet. */
export function ensureBoundsTrees(root: Object3D): void {
  root.traverseVisible((o) => {
    if (o instanceof Mesh && !o.geometry.boundsTree && o.geometry.getAttribute("position")) o.geometry.computeBoundsTree();
  });
}
