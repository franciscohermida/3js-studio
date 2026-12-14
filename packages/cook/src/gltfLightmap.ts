// The studio's lightmap in a `.glb` (written by its glTF export): glTF has no lightmap slot, so a baked
// node's material carries `THREEJS_STUDIO_lightmap`: the image (8-bit sRGB, the light divided by `scale`), the UV set
// it reads, and the bake's intensity and exposure. This GLTFLoader plugin gives the material its lightMap back:
//   loader.register((parser) => gltfLightmapPlugin(parser));
// A reader without it draws the model as it would without the bake.
import type * as THREE from "three";

export const LIGHTMAP_EXTENSION = "THREEJS_STUDIO_lightmap";

interface LightmapExtension {
  lightMapTexture: { index: number; texCoord?: number };
  /** What the image's values are times: the brightest texel's irradiance (lux). */
  scale: number;
  intensity?: number;
  /** The view exposure (stops) it was baked at. */
  exposure?: number;
  light?: "bounce" | "all";
}

/** A GLTFLoader plugin that reads the studio's lightmap extension onto the materials that carry it. */
export function gltfLightmapPlugin(parser: { json: { materials?: { extensions?: Record<string, unknown> }[] }; getDependency(type: "texture", index: number): Promise<THREE.Texture> }) {
  return {
    name: LIGHTMAP_EXTENSION,
    async extendMaterialParams(materialIndex: number, params: Record<string, unknown>) {
      const ext = parser.json.materials?.[materialIndex]?.extensions?.[LIGHTMAP_EXTENSION] as LightmapExtension | undefined;
      if (!ext) return;
      const texture = await parser.getDependency("texture", ext.lightMapTexture.index);
      texture.channel = ext.lightMapTexture.texCoord ?? 1;
      params.lightMap = texture;
      params.lightMapIntensity = (ext.scale ?? 1) * (ext.intensity ?? 1);
    },
  };
}
