// Drawing many nodes that show the same thing as one draw: an InstancedMesh for surfaces, instanced lines for edges,
// a list of matrices either way. Only for the views: the nodes' own meshes stay where they are, for picking, snaps and
// renders, and are hidden just while the views draw (merges.ts `Standins`). three has no instanced lines of its own, so
// these read their matrix from an instanced attribute, as its InstanceNode does for meshes.
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { instancedBufferAttribute, mat4, positionLocal, vec4 } from "three/tsl";
import { LineBasicNodeMaterial } from "three/webgpu";

export interface Batch {
  object: THREE.Object3D;
  setMatrices(matrices: THREE.Matrix4[]): void;
  /** Stops drawing one of its copies, which draws by itself from then on. */
  blank(k: number): void;
  dispose(): void;
}

const noRaycast = () => {};
/** A copy that isn't drawn: every vertex at one point. */
const NOWHERE = new THREE.Matrix4().makeScale(0, 0, 0);

export function surfaceBatch(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], matrices: THREE.Matrix4[], shadows: { castShadow: boolean; receiveShadow: boolean }): Batch {
  const mesh = Object.assign(new THREE.InstancedMesh(geometry, material, matrices.length), shadows);
  mesh.layers.set(LAYER.content);
  mesh.userData.helper = true;
  mesh.raycast = noRaycast;
  const batch: Batch = {
    object: mesh,
    setMatrices(next) {
      next.forEach((m, k) => mesh.setMatrixAt(k, m));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    },
    blank(k) {
      mesh.setMatrixAt(k, NOWHERE);
      mesh.instanceMatrix.needsUpdate = true;
    },
    dispose: () => mesh.dispose(),
  };
  batch.setMatrices(matrices);
  return batch;
}

export function edgesBatch(geometry: THREE.BufferGeometry, source: THREE.LineBasicMaterial, matrices: THREE.Matrix4[]): Batch {
  const array = new Float32Array(16 * matrices.length);
  const buffer = new THREE.InstancedInterleavedBuffer(array, 16, 1);
  const drawn = new THREE.InstancedBufferGeometry();
  drawn.setAttribute("position", geometry.getAttribute("position"));
  const index = geometry.getIndex();
  if (index) drawn.setIndex(index);
  drawn.instanceCount = matrices.length;
  const material = new LineBasicNodeMaterial({ color: source.color });
  const matrix = mat4(instancedBufferAttribute(buffer, "vec4", 16, 0), instancedBufferAttribute(buffer, "vec4", 16, 4), instancedBufferAttribute(buffer, "vec4", 16, 8), instancedBufferAttribute(buffer, "vec4", 16, 12));
  material.positionNode = matrix.mul(vec4(positionLocal, 1)).xyz;
  const lines = new THREE.LineSegments(drawn, material);
  lines.layers.set(LAYER.edges);
  lines.frustumCulled = false;
  lines.userData.helper = true;
  lines.raycast = noRaycast;
  const batch: Batch = {
    object: lines,
    setMatrices(next) {
      next.forEach((m, k) => m.toArray(array, 16 * k));
      buffer.needsUpdate = true;
    },
    blank(k) {
      NOWHERE.toArray(array, 16 * k);
      buffer.needsUpdate = true;
    },
    dispose() {
      drawn.dispose();
      material.dispose();
    },
  };
  batch.setMatrices(matrices);
  return batch;
}
