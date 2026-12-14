// Dots a fixed number of pixels wide: sub-object vertices, lattice points, the snap cursor. WebGPU's
// point primitives are always one pixel, so `Points` can't draw them; three's answer is a Sprite
// drawn once per dot with a PointsNodeMaterial.
import { Color, InstancedBufferAttribute, Sprite, type Texture, type Vector3 } from "three";
import { instancedBufferAttribute, vec3 } from "three/tsl";
import { PointsNodeMaterial } from "three/webgpu";

/** One dot per point, each with its colour (three numbers a dot). */
export function makeDots(points: Vector3[], colors: ArrayLike<number>, size: number, layer: number, depthTest = true): Sprite {
  const positions = new Float32Array(points.length * 3);
  points.forEach((p, k) => p.toArray(positions, k * 3));
  const material = new PointsNodeMaterial({
    size,
    sizeAttenuation: false,
    depthTest,
    positionNode: instancedBufferAttribute(new InstancedBufferAttribute(positions, 3)),
    colorNode: instancedBufferAttribute(new InstancedBufferAttribute(Float32Array.from(colors), 3)) as never,
  });
  const dots = new Sprite(material as never);
  dots.count = points.length;
  // Its points are in the position attribute: three's bounds would be the sprite's own origin.
  dots.frustumCulled = false;
  dots.layers.set(layer);
  return dots;
}

/** One dot at the object's own place, showing an image: move it by its position, as any object. */
export function makeMarker(size: number, layer: number): { marker: Sprite; show(map: Texture, color: number): void } {
  const material = new PointsNodeMaterial({ size, sizeAttenuation: false, depthTest: false, transparent: true, positionNode: vec3(0, 0, 0) });
  const marker = new Sprite(material as never);
  marker.frustumCulled = false;
  marker.layers.set(layer);
  return {
    marker,
    show(map, color) {
      if (material.map !== map) {
        material.map = map;
        material.needsUpdate = true;
      }
      (material.color as Color).set(color);
    },
  };
}
