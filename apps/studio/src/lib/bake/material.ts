// Materials baked into textures: each object drawn in its bake UVs (map channel 2, one atlas
// for the set, as "Unwrap Selection for Baking" lays it), its own material evaluated at the real surface point (so a
// procedural graph in object or world space bakes as it draws), one image per element. Base colour and emission are
// written in sRGB, roughness and metalness linear; the charts' edges are grown outward a few texels so mip levels and
// filtering don't pull in the empty page. The images go into the scene as assets; PageStudio.bakeMaterial makes a
// material of plain bitmaps from them.
import type { Id } from "@3js-studio/scene";
import * as THREE from "three";
import { diffuseColor, float, materialEmissive, metalness, roughness, uv, vec3, vec4 } from "three/tsl";
import { MeshStandardNodeMaterial, type Node, type NodeMaterial } from "three/webgpu";
import { addAsset } from "../materials/assets.ts";
import { viewports } from "../studio.ts";
import { bakeMeshes } from "./light.ts";

export type BakeElement = "baseColor" | "roughness" | "metalness" | "emission";
export const BAKE_ELEMENTS: BakeElement[] = ["baseColor", "roughness", "metalness", "emission"];
/** What a bake makes unless asked: emission only for what glows (BakeMaterialOptions.elements). */
export const DEFAULT_ELEMENTS: BakeElement[] = ["baseColor", "roughness", "metalness"];

export interface BakeMaterialOptions {
  /** The atlas's side in texels (1024). */
  size?: number;
  /** The map channel the bake's UVs are on (2). */
  channel?: number;
  /** Which elements (base colour, roughness and metalness; add "emission" for what glows). */
  elements?: BakeElement[];
  /** Texels the charts grow by (8). */
  dilate?: number;
}

/** A node material for a material that isn't one (the wire colour's): its colour, roughness, metalness and maps. */
function asNodeMaterial(m: THREE.Material): NodeMaterial {
  if ((m as { isNodeMaterial?: boolean }).isNodeMaterial) return (m as NodeMaterial).clone() as NodeMaterial;
  const s = m as THREE.MeshStandardMaterial;
  const out = new MeshStandardNodeMaterial();
  out.color.copy(s.color ?? new THREE.Color(1, 1, 1));
  out.roughness = s.roughness ?? 1;
  out.metalness = s.metalness ?? 0;
  out.map = s.map ?? null;
  out.emissive.copy(s.emissive ?? new THREE.Color(0, 0, 0));
  return out;
}

/** The element as the material computes it at the surface: what its lighting would take. */
function elementNode(element: BakeElement) {
  if (element === "baseColor") return diffuseColor.rgb;
  if (element === "roughness") return vec3(roughness);
  if (element === "metalness") return vec3(metalness);
  // The emission as it shines: its colour times its strength (an OpenPBR's white colour at luminance 0 is none).
  return materialEmissive;
}

/**
 * Bakes these nodes' materials into one image per element, laid out on their bake UVs. Resolves to each element's
 * asset key (PNG). The nodes must be unwrapped together for baking first.
 */
export async function bakeMaterial(ids: Id[], options: BakeMaterialOptions = {}): Promise<Partial<Record<BakeElement, string>>> {
  const channel = Math.round(options.channel ?? 2);
  const size = Math.round(options.size ?? 1024);
  const elements = options.elements?.length ? options.elements : DEFAULT_ELEMENTS;
  const meshes = bakeMeshes(ids, channel);
  const out: Partial<Record<BakeElement, string>> = {};
  for (const element of elements) {
    const pixels = await renderAtlas(meshes, size, channel, () => elementNode(element));
    const png = await encodeAtlas(pixels, size, { srgb: element === "baseColor" || element === "emission", dilate: options.dilate ?? 8 });
    out[element] = await addAsset(`${element}.png`, "image/png", png);
  }
  return out;
}

/**
 * These meshes drawn into one atlas on their bake UVs, each with its own material computing `output` at the real
 * surface point (so a graph in object or world space bakes as it draws): RGBA floats, alpha 1 where a chart covers the
 * texel, rows from the top as WebGPU reads them back. What the material, occlusion and complete bakes share.
 */
export async function renderAtlas(meshes: THREE.Mesh[], size: number, channel: number, output: (m: NodeMaterial) => Node): Promise<Float32Array> {
  const v = viewports.value;
  if (!v) throw new Error("The views aren't up yet.");
  const renderer = v.renderer;
  await renderer.init();
  const target = new THREE.RenderTarget(size, size, { type: THREE.FloatType, depthBuffer: false });
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const at = uv(channel - 1);
  const made: NodeMaterial[] = [];
  try {
    const scene = new THREE.Scene();
    for (const mesh of meshes) {
      mesh.updateWorldMatrix(true, false);
      const sources = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const materials = sources.map((source) => {
        const m = asNodeMaterial(source);
        // Drawn at its place in the atlas: the UVs as the screen, 0 to 1 across it; the surface point stays where the
        // object stands, so world- and object-space graphs bake as they draw.
        m.vertexNode = vec4(at.x.mul(2).sub(1), at.y.mul(2).sub(1), float(0), float(1));
        m.outputNode = vec4(output(m) as never, float(1));
        m.side = THREE.DoubleSide;
        m.depthTest = false;
        m.depthWrite = false;
        m.transparent = false;
        (m as unknown as { lightMap: THREE.Texture | null }).lightMap = null;
        made.push(m);
        return m;
      });
      const copy = new THREE.Mesh(mesh.geometry, Array.isArray(mesh.material) ? materials : materials[0]!);
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(mesh.matrixWorld);
      copy.matrixWorld.copy(mesh.matrixWorld);
      copy.frustumCulled = false;
      scene.add(copy);
    }
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Float32Array;
  } finally {
    for (const m of made) m.dispose();
    target.dispose();
  }
}

const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/**
 * A bake as a PNG: covered texels (alpha 1) kept, the charts grown outward `dilate` texels by their neighbours'
 * average, the rest filled with the covered average. WebGPU reads the target from its top row, as a PNG stores it.
 */
export async function encodeAtlas(pixels: Float32Array, size: number, { srgb, dilate }: { srgb: boolean; dilate: number }): Promise<Uint8Array> {
  const rgb = new Float32Array(size * size * 3);
  const covered = new Uint8Array(size * size);
  let sum = [0, 0, 0];
  let count = 0;
  for (let k = 0; k < size * size; k++) {
    if (pixels[4 * k + 3]! > 0.5) {
      covered[k] = 1;
      for (let c = 0; c < 3; c++) {
        rgb[3 * k + c] = pixels[4 * k + c]!;
        sum[c]! += pixels[4 * k + c]!;
      }
      count++;
    }
  }
  for (let pass = 0; pass < dilate; pass++) {
    const grown: number[] = [];
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const k = y * size + x;
        if (covered[k]) continue;
        let n = 0;
        const acc = [0, 0, 0];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
          const j = ny * size + nx;
          if (covered[j] !== 1) continue;
          for (let c = 0; c < 3; c++) acc[c]! += rgb[3 * j + c]!;
          n++;
        }
        if (n) {
          for (let c = 0; c < 3; c++) rgb[3 * k + c] = acc[c]! / n;
          grown.push(k);
        }
      }
    for (const k of grown) covered[k] = 2;
    for (const k of grown) covered[k] = 1;
  }
  const average = sum.map((s) => (count ? s / count : 0));
  const bytes = new Uint8ClampedArray(size * size * 4);
  for (let k = 0; k < size * size; k++) {
    for (let c = 0; c < 3; c++) {
      const value = covered[k] ? rgb[3 * k + c]! : average[c]!;
      bytes[4 * k + c] = Math.round(255 * (srgb ? toSrgb(Math.max(0, value)) : Math.max(0, Math.min(1, value))));
    }
    bytes[4 * k + 3] = 255;
  }
  const canvas = new OffscreenCanvas(size, size);
  canvas.getContext("2d")!.putImageData(new ImageData(bytes, size, size), 0, 0);
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}
