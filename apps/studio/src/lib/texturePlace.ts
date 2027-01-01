// How a texture lies on a surface's UVs, for what writes the scene to a file: a render's and a .glb.
import * as THREE from "three";

/**
 * A texture's UV matrix as the views draw it. A .glb's own turned texture comes with its matrix worked out by the loader,
 * and `matrixAutoUpdate` off: glTF scales and then turns, where three's settings turn and then scale, so working it out
 * again from those moves the image, in the views too.
 */
export function uvMatrixOf(texture: THREE.Texture): THREE.Matrix3 {
  if (texture.matrixAutoUpdate) texture.updateMatrix();
  return texture.matrix;
}

/**
 * Whether a Bitmap's W Angle turns this texture. A normal map's slopes stay along the surface's own UVs then, as in Max and
 * in the views, where a reader that takes its directions from the turned UVs would turn them along. A .glb's own turned texture
 * isn't one: its slopes are read as its reader reads them.
 */
export const turnedByAngle = (texture: THREE.Texture): boolean => texture.matrixAutoUpdate && texture.rotation !== 0;

/** What glTF says of a texture's place (KHR_texture_transform): scaled, turned about the UVs' corner, then moved. */
export interface GltfPlace {
  offset: [number, number];
  rotation: number;
  scale: [number, number];
}

/**
 * A UV matrix in glTF's terms, null where they have none for it: an image tiled unequally after it is turned lies askew on
 * the UVs, and a turn after the tiling can't say that.
 */
export function gltfPlaceOf(matrix: THREE.Matrix3): GltfPlace | null {
  const [a, c, , b, d, , x, y] = matrix.elements as [number, number, number, number, number, number, number, number, number];
  const [across, up] = [Math.hypot(a, c), Math.hypot(b, d)];
  if (Math.abs(a * b + c * d) > 1e-6 * across * up) return null;
  // The turn from whichever axis the tiling leaves any length to.
  const rotation = across ? Math.atan2(-c, a) : Math.atan2(b, d);
  return { offset: [x, y], rotation, scale: [across, d * Math.cos(rotation) + b * Math.sin(rotation)] };
}
