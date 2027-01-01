// Materials baked into textures: each object drawn in its bake UVs (map channel 2, one atlas
// for the set, as "Unwrap Selection for Baking" lays it), its own material evaluated at the real surface point (so a
// procedural graph in object or world space bakes as it draws), one image per element. Base colour and emission are
// written in sRGB, roughness and metalness linear; the charts' edges are grown outward a few texels so mip levels and
// filtering don't pull in the empty page. The normal and the height it comes from (relief.ts) are drawn finer, by the
// .glb export's artist. A material can also be baked with no object, to a square that repeats (`BakeTile`). The images go into
// the scene as assets; PageStudio.bakeMaterial makes a material of plain bitmaps from them.
import { codeMapDrawn, codeMapsRead, codeMapState, codeOf, mapReads, materialFor, materialsReady, problemText, type SurfaceSlot, surfaceMapsOf } from "@3js-studio/materials";
import { type Id, LARGEST_RELIEF, MATERIAL_ELEMENTS, type MaterialElement, metresPerUnit } from "@3js-studio/scene";
import * as THREE from "three";
import { diffuseColor, float, materialEmissive, metalness, roughness, uv, vec3, vec4 } from "three/tsl";
import { MeshStandardNodeMaterial, type Node, type NodeMaterial } from "three/webgpu";
import { addAsset } from "../materials/assets.ts";
import { drawCameraDepths } from "../cameraMaps.ts";
import { withoutCopy } from "../sceneView.ts";
import { materialsSettled } from "../settled.ts";
import { model, viewports } from "../studio.ts";
import { onTarget, UV_SETS, uvSet } from "./forGltf.ts";
import { bakeMeshes } from "./light.ts";
import { type BakedHeight, drawRelief } from "./relief.ts";
import { type EdgeGap, edgesOf, within } from "./texels.ts";

export type BakeElement = MaterialElement;
export const BAKE_ELEMENTS: readonly BakeElement[] = MATERIAL_ELEMENTS;
/** What a bake makes unless asked: emission only for what glows, the normal and the height for a tile alone (BakeMaterialOptions.elements). */
export const DEFAULT_ELEMENTS: BakeElement[] = ["baseColor", "roughness", "metalness"];
const TILE_ELEMENTS: BakeElement[] = [...DEFAULT_ELEMENTS, "normal", "height"];

/** A flat square to bake a material on, with no object: one face of a pattern that repeats. */
export interface BakeTile {
  /** Its side in metres. */
  metres: number;
  /**
   * "wall" (as left out): X across and Z up, facing -Y; "floor": X across and Y up, facing +Z. Either way its lower left corner is the
   * world's origin, and the object's space and the world's are one: a pattern by place runs from 0 to the side.
   */
  shape?: "wall" | "floor";
  /** What the UVs count to across it (1), for a pattern made in them. */
  uvs?: number;
}

export interface BakeMaterialOptions {
  /** The atlas's side in texels (1024). */
  size?: number;
  /** The map channel the bake's UVs are on (2; 1 for the objects' own texturing UVs). */
  channel?: number;
  /** Which elements (base colour, roughness and metalness; a tile's normal and height too). */
  elements?: BakeElement[];
  /** Texels the charts grow by (8). */
  dilate?: number;
  /** The normal map's bits a channel (8): 16 where slopes are slow. A height always has 16. */
  bits?: 8 | 16;
  /** The heights drawn black and white, in metres; found from the surface when left out. */
  range?: [number, number];
  tile?: BakeTile;
}

/** What a bake made. */
export interface MaterialBake {
  /** Each element's image, by its asset key. One the material hasn't got is left out, and `notes` says so. */
  images: Partial<Record<BakeElement, string>>;
  height?: BakedHeight;
  /** A tile: whether every image meets itself at the edges, and how far each is from it. */
  repeats?: boolean;
  edges?: Partial<Record<BakeElement, { across: EdgeGap; up: EdgeGap; unit: "of 255" | "m" | "degrees" }>>;
  /** What isn't as the views draw it, or wasn't made, each a sentence. */
  notes: string[];
}

/** Texels drawn past a tile's edges, to see what the material goes on to. */
const BORDER = 2;
/** The map channel a tile's page is laid on: past the four a map reads, which have its UVs. */
const TILE_CHANNEL = 5;
/** How far apart a tile's edges may be and still meet: about what a picture's own steps are. */
const MEETS = { "of 255": 2, degrees: 2 };

/** A node material for a material that isn't one (the wire colour's): its colour, roughness, metalness, emission and their maps. */
function asNodeMaterial(m: THREE.Material): NodeMaterial {
  if ((m as { isNodeMaterial?: boolean }).isNodeMaterial) return (m as NodeMaterial).clone() as NodeMaterial;
  const s = m as THREE.MeshStandardMaterial;
  const out = new MeshStandardNodeMaterial();
  out.color.copy(s.color ?? new THREE.Color(1, 1, 1));
  out.roughness = s.roughness ?? 1;
  out.metalness = s.metalness ?? 0;
  out.map = s.map ?? null;
  out.roughnessMap = s.roughnessMap ?? null;
  out.metalnessMap = s.metalnessMap ?? null;
  out.emissive.copy(s.emissive ?? new THREE.Color(0, 0, 0));
  out.emissiveIntensity = s.emissiveIntensity ?? 1;
  out.emissiveMap = s.emissiveMap ?? null;
  return out;
}

/** The element as the material computes it at the surface: what its lighting would take. */
function elementNode(element: BakeElement, m: NodeMaterial) {
  if (element === "baseColor") return diffuseColor.rgb;
  if (element === "roughness") return vec3(roughness);
  if (element === "metalness") return vec3(metalness);
  // The emission as it shines: a map's own node, or the colour times its strength (an OpenPBR's white colour at luminance 0 is none).
  const own = (m as { emissiveNode?: Node | null }).emissiveNode;
  return own ? vec3(own as never) : materialEmissive;
}

/**
 * Bakes materials into one image per element: these nodes', laid out on their bake UVs (they must be unwrapped together for baking
 * first), or one material's by its id, on a square with no object (`tile`). Waits for the materials to be whole.
 */
export async function bakeMaterial(of: Id[] | Id, options: BakeMaterialOptions = {}): Promise<MaterialBake> {
  const { tile } = options;
  const size = Math.round(options.size ?? 1024);
  const elements = [...new Set(options.elements?.length ? options.elements : tile ? TILE_ELEMENTS : DEFAULT_ELEMENTS)];
  const relief = elements.filter((e): e is "normal" | "height" => e === "normal" || e === "height");
  const unknown = elements.find((e) => !BAKE_ELEMENTS.includes(e));
  if (unknown) throw new Error(`"${unknown}" isn't something a bake makes: ${BAKE_ELEMENTS.join(", ")}.`);
  if (!(size >= 16 && size <= 8192)) throw new Error("A bake's size is 16 to 8192 texels a side.");
  if ((relief.length || tile) && size > LARGEST_RELIEF) throw new Error(`A tile, a normal and a height go up to ${LARGEST_RELIEF} texels a side.`);
  if (options.bits !== undefined && options.bits !== 8 && options.bits !== 16) throw new Error("A normal map has 8 or 16 bits.");
  const { range } = options;
  if (range && !(Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) && range[1] > range[0])) throw new Error("range is the heights drawn black and white in metres, the lower first: [-0.2, 0.2].");
  if (tile && !(Number.isFinite(tile.metres) && tile.metres > 0)) throw new Error("A tile's metres are its side, above 0.");
  if (tile?.shape !== undefined && tile.shape !== "wall" && tile.shape !== "floor") throw new Error('A tile\'s shape is "wall" or "floor".');
  if (tile?.uvs !== undefined && !(Number.isFinite(tile.uvs) && tile.uvs > 0)) throw new Error("A tile's uvs are what its UVs count to across it, above 0.");
  if (!viewports.value) throw new Error("The views aren't up yet.");
  const metres = metresPerUnit(model.doc);
  const notes = new Set<string>();

  let meshes: THREE.Mesh[];
  let channel = Math.round(options.channel ?? 2);
  if (tile) {
    if (typeof of !== "string") throw new Error("A tile is baked from a material, by its name: it needs no object.");
    meshes = [squareOf(await wholeMaterial(of, notes), tile, size, metres)];
    channel = TILE_CHANNEL;
  } else {
    if (typeof of === "string") throw new Error("A material by itself is baked to a tile: give tile, or the objects that wear it.");
    // three's four UV sets.
    if (!(channel >= 1 && channel <= 4)) throw new Error("A bake's channel is 1 to 4.");
    waited(await materialsSettled(60_000), notes);
    meshes = bakeMeshes(of, channel);
  }
  for (const material of new Set(meshes.flatMap((m) => m.material).map(withoutCopy))) if (material) notesOn(material, elements, notes);
  if (!tile) outside(meshes, channel, notes);

  const border = tile ? BORDER : 0;
  const side = size + 2 * border;
  const out: MaterialBake = { images: {}, notes: [] };
  /** From the lowest to the highest of the height itself, whatever range it is written in. */
  let depth = 0;
  /** A tile's page: how its edges meet, then the page without its border. */
  const trimmed = (element: BakeElement, pixels: Float32Array, unit: "of 255" | "m" | "degrees", apart: (a: number, b: number) => number): Float32Array => {
    if (!tile) return pixels;
    (out.edges ??= {})[element] = { ...edgesOf(pixels, side, border, apart), unit };
    return within(pixels, side, border);
  };
  try {
    for (const element of elements) {
      if (element === "normal" || element === "height") continue;
      const srgb = element === "baseColor" || element === "emission";
      const shown = (v: number) => 255 * Math.min(1, srgb ? toSrgb(Math.max(0, v)) : Math.max(0, v));
      const drawn = await renderAtlas(meshes, side, channel, (m) => elementNode(element, m));
      const pixels = trimmed(element, drawn, "of 255", (a, b) => Math.max(...[0, 1, 2].map((c) => Math.abs(shown(drawn[a + c]!) - shown(drawn[b + c]!)))));
      if (element === "emission") {
        let most = 0;
        for (let k = 0; k < pixels.length; k += 4) if (pixels[k + 3]! > 0.5) most = Math.max(most, pixels[k]!, pixels[k + 1]!, pixels[k + 2]!);
        if (most > 1.001) notes.add(`The emission goes up to ${Number(most.toPrecision(3))}, and an image holds 1 at most: what is brighter is held there.`);
      }
      const png = await encodeAtlas(pixels, size, { srgb, dilate: tile ? 0 : (options.dilate ?? 8) });
      out.images[element] = await addAsset(`${element}.png`, "image/png", png);
    }
    if (relief.length) {
      const made = await drawRelief(meshes, { size, side, channel, elements: relief, bits: options.bits ?? 8, range, metresPerUnit: metres, trimmed, notes });
      Object.assign(out.images, made.images);
      if (made.height) out.height = made.height;
      depth = made.depth ?? 0;
    }
  } finally {
    if (tile) meshes[0]!.geometry.dispose();
  }
  if (out.edges) {
    // A height's edges meet within a two-hundredth of its depth.
    const most = { ...MEETS, m: depth / 200 };
    out.repeats = Object.values(out.edges).every(({ across, up, unit }) => Math.max(across.worst, up.worst) <= most[unit]);
    for (const e of Object.values(out.edges)) for (const gap of [e.across, e.up]) (gap.mean = Number(gap.mean.toPrecision(3))), (gap.worst = Number(gap.worst.toPrecision(3)));
  }
  // In the order asked.
  out.images = Object.fromEntries(elements.flatMap((e) => (out.images[e] ? [[e, out.images[e]]] : [])));
  out.notes = [...notes];
  return out;
}

/** Whether a new material of these images has a look to give the objects: a normal or a height alone would only take theirs away. */
export const wearable = ({ images }: MaterialBake) => Object.keys(images).some((e) => e !== "normal" && e !== "height");

/** What was still missing after the wait, said. */
function waited({ images, compiling }: { images: number; compiling: number }, notes: Set<string>): void {
  if (images) notes.add(`${images === 1 ? "An image" : `${images} images`} still loading after a minute: baked as the plain stand-in the views show.`);
  if (compiling) notes.add(`${compiling === 1 ? "A material" : `${compiling} materials`} still being compiled after a minute: baked as the views show ${compiling === 1 ? "it" : "them"} meanwhile.`);
}

/** A material by itself, once its functions are read, its images here and its graph compiled, whether or not an object wears it. */
async function wholeMaterial(id: Id, notes: Set<string>): Promise<THREE.Material> {
  const until = performance.now() + 60_000;
  for (;;) {
    const made = materialFor(model.doc, id);
    if (!made) throw new Error(`There is no material ${id}.`);
    if (Array.isArray(made)) throw new Error("A Multi/Sub-Object is several materials: bake one of them.");
    await codeMapsRead([made]);
    const left = await materialsReady(Math.max(100, until - performance.now()));
    // An image that came, or a graph that compiled, may have put another in its place.
    if (materialFor(model.doc, id) !== made && performance.now() < until) continue;
    waited(left, notes);
    return made;
  }
}

/** What of a material an image can't hold, or isn't drawn as it was written, for the elements asked. */
function notesOn(material: THREE.Material, elements: BakeElement[], notes: Set<string>): void {
  const maps = surfaceMapsOf(material);
  if (!maps) return;
  const slots: Partial<Record<BakeElement, SurfaceSlot>> = { baseColor: "color", roughness: "roughness", metalness: "metalness", emission: "emission", normal: "normal", height: "normal" };
  for (const map of new Set(elements.flatMap((e) => maps.maps[slots[e]!] ?? []))) {
    const reads = mapReads(map);
    if (reads.view) notes.add(`${map.name} changes with where it is seen from, which an image can't hold.`);
    if (reads.time) notes.add(`${map.name} moves with time, which an image can't hold: it is baked as it is now.`);
    if (maps.missing.includes(map.name)) notes.add(`The image of ${map.name} isn't here: its plain stand-in was baked.`);
    const state = map.type === "code" ? codeMapState(codeOf(map)) : "ready";
    if (typeof state === "object") notes.add(`${map.name}: ${problemText(codeOf(map), state)}. It is baked ${codeMapDrawn(map.id) === undefined ? "as the flat colour the views show" : "by its last version that worked"}.`);
  }
}

/** Says when UVs run off the page: what is there isn't in the images. */
function outside(meshes: THREE.Mesh[], channel: number, notes: Set<string>): void {
  let off = 0;
  for (const { geometry } of meshes) {
    const at = geometry.getAttribute(channel === 1 ? "uv" : `uv${channel - 1}`);
    for (let i = 0; i < at.count; i++) if (Math.max(Math.abs(at.getX(i) - 0.5), Math.abs(at.getY(i) - 0.5)) > 0.5 + 1e-5) off++;
  }
  if (off) notes.add(`${off} UV corners on channel ${channel} lie outside 0 to 1: that part of the surface isn't in the images.`);
}

/** A tile's square, a little larger than it by the border, wearing the material; its page is on `TILE_CHANNEL`. */
function squareOf(material: THREE.Material, tile: BakeTile, size: number, metres: number): THREE.Mesh {
  const [side, over, uvs, floor] = [tile.metres / metres, BORDER / size, tile.uvs ?? 1, tile.shape === "floor"];
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
  const out = (k: number) => (k ? 1 + over : -over);
  const geometry = new THREE.BufferGeometry();
  const give = (name: string, each: (u: number, v: number, page: readonly [number, number]) => number[]) => {
    const values = corners.map((page) => each(out(page[0]), out(page[1]), page));
    geometry.setAttribute(name, new THREE.BufferAttribute(Float32Array.from(values.flat()), values[0]!.length));
  };
  give("position", (u, v) => (floor ? [u * side, v * side, 0] : [u * side, 0, v * side]));
  give("normal", () => (floor ? [0, 0, 1] : [0, -1, 0]));
  give("tangent", () => [1, 0, 0, 1]);
  for (const name of UV_SETS) give(name, (u, v) => [u * uvs, v * uvs]);
  give(uvSet(TILE_CHANNEL), (_u, _v, page) => [...page]);
  // What the views bake into an object for a material that reads it, as an open, flat place has it.
  for (const [name, value] of [["occlusion", 1], ["edge", 0.5], ["height", 0.5], ["propHeight", 0.5]] as const) give(name, () => [value]);
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new THREE.Mesh(geometry, material);
  // Max's Z up, in three's world.
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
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
  drawCameraDepths(renderer);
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
    // Compiled off the page's thread: a big graph's shader held every frame back while it was made.
    await onTarget(renderer, target, () => renderer.compileAsync(scene, camera));
    onTarget(renderer, target, () => renderer.render(scene, camera));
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
