// Where a Bitmap lies on its UVs, as 3ds Max places it: the offset is taken off, W Angle
// turns the picture clockwise about the map's middle, then it is tiled about the middle:
//   u' = ((u − U Offset − 0.5) cos − (v − V Offset − 0.5) sin) × U Tiling + 0.5
//   v' = ((u − U Offset − 0.5) sin + (v − V Offset − 0.5) cos) × V Tiling + 0.5
// Everything that places one (a texture, shader nodes, a MaterialX document) reads it from here. A normal map's picture turns and its
// slopes don't: they lean along the surface's own UVs, as in Max; a mirrored tile's alike.
import * as THREE from "three";

/** A Bitmap's Coordinates, in Max's own numbers. */
export interface MapPlace {
  offset: readonly [number, number];
  tiling: readonly [number, number];
  /** W Angle, in degrees. */
  angle: number;
}

/** Whether a map is an image file's, the ones with an offset and a W Angle of their own. */
export const isBitmap = (map: { type: string }): boolean => map.type === "bitmap" || map.type === "vrayBitmap";

/** The turn, and how far the offset moves the tiled picture. Exactly 0 and 1 without an angle, so such a map lies to the last digit as its offset and tiling say. */
function turned({ offset: [u, v], tiling: [tu, tv], angle }: MapPlace) {
  const turn = THREE.MathUtils.degToRad(angle);
  const [sin, cos] = turn ? [Math.sin(turn), Math.cos(turn)] : [0, 1];
  return { turn, sin, cos, across: (cos * u - sin * v) * tu, up: (sin * u + cos * v) * tv };
}

/** The rule as two rows, u' and v': what each takes of u and of v, and what it adds. */
export function placeRows(place: MapPlace): [[number, number, number], [number, number, number]] {
  const [tu, tv] = place.tiling;
  const { sin, cos, across, up } = turned(place);
  return [
    [cos * tu, -sin * tu, 0.5 * (1 - cos * tu + sin * tu) - across],
    [sin * tv, cos * tv, 0.5 * (1 - sin * tv - cos * tv) - up],
  ];
}

/** The same in a texture's settings. three turns anticlockwise about the centre, tiles, and then moves the tiled picture. */
export function placeTexture(texture: THREE.Texture, place: MapPlace): void {
  const { turn, across, up } = turned(place);
  texture.center.set(0.5, 0.5);
  texture.repeat.set(...(place.tiling as [number, number]));
  texture.offset.set(-across, -up);
  texture.rotation = turn ? -turn : 0;
}
