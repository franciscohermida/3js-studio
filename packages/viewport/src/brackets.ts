// Selection brackets: the corners of each selected object's box, as Max draws them.
import { Box3, BufferGeometry, Float32BufferAttribute, LineBasicMaterial, LineSegments, Vector3, type InstancedMesh, type Object3D } from "three";

/** A box around `parts` in world space, or null when none of them has geometry. */
export function boxOf(parts: Object3D[]): Box3 | null {
  const box = new Box3();
  for (const part of parts) box.expandByObject(part);
  return box.isEmpty() ? null : box;
}

/** As `boxOf`, of what `counts` only: an object it refuses is left out with everything under it. */
export function boxOfShown(parts: Object3D[], counts: (o: Object3D) => boolean): Box3 | null {
  const box = new Box3();
  const own = new Box3();
  const add = (o: Object3D) => {
    if (!counts(o)) return;
    // Box3.expandByObject for the object alone, which three only does with its children.
    const { geometry, boundingBox } = o as InstancedMesh;
    if (geometry) {
      o.updateWorldMatrix(false, false);
      // An object with a box of its own (instances, a skinned mesh) reaches past its geometry's.
      if (boundingBox === null) (o as InstancedMesh).computeBoundingBox();
      else if (boundingBox === undefined && !geometry.boundingBox) geometry.computeBoundingBox();
      box.union(own.copy((o as InstancedMesh).boundingBox ?? geometry.boundingBox!).applyMatrix4(o.matrixWorld));
    }
    for (const child of o.children) add(child);
  };
  for (const part of parts) {
    let above = part.parent;
    while (above && counts(above)) above = above.parent;
    if (!above) add(part);
  }
  return box.isEmpty() ? null : box;
}

/**
 * Brackets for each box: at every corner, three strokes `along` the way along its edges (a quarter;
 * a half closes them into the whole box, as Max draws an open group). The
 * box is grown a little first, as Max draws them: on a box-shaped object the brackets would
 * otherwise lie on its own edges and fight its surface for depth, showing in broken pieces.
 */
export function makeBrackets(boxes: Box3[], material: LineBasicMaterial, layer: number, along = 0.25): LineSegments {
  const points: number[] = [];
  for (const tight of boxes) {
    const box = tight.clone().expandByScalar(Math.max(tight.getSize(new Vector3()).length() * 0.015, 1e-4));
    const size = box.getSize(new Vector3());
    const reach = size.clone().multiplyScalar(along);
    for (const x of [0, 1])
      for (const y of [0, 1])
        for (const z of [0, 1]) {
          const corner = new Vector3(x ? box.max.x : box.min.x, y ? box.max.y : box.min.y, z ? box.max.z : box.min.z);
          const toward = new Vector3(x ? -1 : 1, y ? -1 : 1, z ? -1 : 1);
          points.push(...corner.toArray(), corner.x + toward.x * reach.x, corner.y, corner.z);
          points.push(...corner.toArray(), corner.x, corner.y + toward.y * reach.y, corner.z);
          points.push(...corner.toArray(), corner.x, corner.y, corner.z + toward.z * reach.z);
        }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
  const lines = new LineSegments(geometry, material);
  lines.name = "selection brackets";
  lines.renderOrder = 100;
  lines.frustumCulled = false;
  lines.layers.set(layer);
  return lines;
}
