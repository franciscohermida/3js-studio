// three's copy of potpack has no types of its own in @types/three.
declare module "three/addons/libs/potpack.module.js" {
  /** Packs the boxes near a square, writing each one's `x` and `y`; the boxes are left sorted by height. */
  export function potpack(boxes: { w: number; h: number; x?: number; y?: number }[]): { w: number; h: number; fill: number };
}
