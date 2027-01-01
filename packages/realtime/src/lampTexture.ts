// The lamp table (lamps.ts packLamps) as the texture every shader that lights by it reads: the fog of the picture (postProcess.ts), the water, the
// dust. The water keeps one of its own (RealtimeWater.lampTexture); a scene without water makes one here.
import * as THREE from "three";

import { type LampTable, RECORD_TEXELS } from "./lamps.ts";

/** Room for every lamp and occluder a scene has; a texture keeps its size. */
export const LAMP_ROWS = 256;

export class LampTexture {
  readonly texture = new THREE.DataTexture(new Float32Array(RECORD_TEXELS * 4 * LAMP_ROWS), RECORD_TEXELS, LAMP_ROWS, THREE.RGBAFormat, THREE.FloatType);

  constructor() {
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.needsUpdate = true;
  }

  set(table: LampTable): void {
    if (table.rows > LAMP_ROWS) throw new Error(`A scene of ${table.rows} lamps and occluders: the table holds ${LAMP_ROWS}.`);
    (this.texture.image.data as Float32Array).set(table.data.subarray(0, Math.max(1, table.rows) * RECORD_TEXELS * 4));
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
