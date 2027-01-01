// A material's relief baked: its normal map, and the height its bump slot reads before it is turned to a normal, with the
// metres its black and white stand for. Drawn as the .glb export draws its pages (forGltf.ts), four samples a texel at the real
// surface, the normals along the page's own tangents.
import { type Relief, reliefOf } from "@3js-studio/materials";
import * as THREE from "three";
import { float, normalView } from "three/tsl";
import { addAsset } from "../materials/assets.ts";
import { drawCameraDepths } from "../cameraMaps.ts";
import { encodeDeepPng } from "../png.ts";
import { withoutCopy } from "../sceneView.ts";
import { yieldToPage } from "../settled.ts";
import { viewports } from "../studio.ts";
import { Artist, type Canvas, uvSet, valuesOf } from "./forGltf.ts";
import { fillPage, tangentsOf } from "./pages.ts";
import { greys, normalValues, rangeOf, unitNormals } from "./texels.ts";

/** What a height map's black and white are, in metres over the surface as it is modelled; straight between them. */
export interface BakedHeight {
  black: number;
  white: number;
  unit: "m";
  /** The share of the surface outside a range that was given, held at its nearer end. */
  clipped?: number;
}

interface Ask {
  /** The image's side, and the page's: larger by a tile's border. */
  size: number;
  side: number;
  /** The map channel the page is laid on. */
  channel: number;
  elements: ("normal" | "height")[];
  bits: 8 | 16;
  range?: [number, number];
  metresPerUnit: number;
  /** Takes a page's border off, once it has been compared: heights are in metres by then, normals of length 1. */
  trimmed: (element: "normal" | "height", pixels: Float32Array, unit: "m" | "degrees", apart: (a: number, b: number) => number) => Float32Array;
  notes: Set<string>;
}

/** To a millionth of a metre, away from what lies between. */
const outward = (v: number, up: boolean) => (up ? Math.ceil(v * 1e6 - 1e-3) : Math.floor(v * 1e6 + 1e-3)) / 1e6;

/** Draws the normal and the height of these meshes' materials on the page they share. An element no material has is left out, and said. */
export async function drawRelief(meshes: THREE.Mesh[], ask: Ask): Promise<{ images: { normal?: string; height?: string }; height?: BakedHeight; depth?: number }> {
  const { size, side, elements, notes } = ask;
  const renderer = viewports.value!.renderer;
  await renderer.init();
  drawCameraDepths(renderer);
  const reliefs = new Map<THREE.Material, Relief>();
  const reliefFor = (m: THREE.Material): Relief => {
    const own = withoutCopy(m);
    if (!reliefs.has(own)) reliefs.set(own, reliefOf(own));
    return reliefs.get(own)!;
  };
  const worn = meshes.map((mesh) => [mesh.material].flat().map(reliefFor));
  const has = { normal: [...reliefs].some(([, r]) => r.normal), height: [...reliefs].some(([, r]) => r.height) };
  for (const [material, relief] of reliefs) {
    // What stands in the way of a height matters where one was asked for, and of a normal where there is none.
    if (relief.height || !relief.normal || elements.includes("height")) relief.notes.forEach((note) => notes.add(note));
    if (!relief.normal && !relief.maps.length) notes.add(`${material.name || "A material"} has nothing in its bump slot: ${has.normal ? "level, beside the others" : `no ${elements.join(" and no ")} to bake`}.`);
  }
  const images: { normal?: string; height?: string } = {};
  let height: BakedHeight | undefined;
  /** From the lowest to the highest there is, in metres, whatever the range. */
  let depth: number | undefined;
  if (!elements.some((e) => has[e])) return { images };

  const page = { width: side, height: side, texelsPerMetre: 0 };
  const canvases: Canvas[] = [];
  const hands = new Set<1 | -1>();
  // The numbers whole: half a float's eleven bits are steps in sixteen.
  const artist = new Artist(renderer, new THREE.Matrix4(), elements.includes("height") || ask.bits === 16);
  try {
    for (const mesh of meshes) canvases.push(laidOut(mesh, ask.channel, artist, hands));
    for (const element of elements) {
      if (!has[element]) continue;
      // A material without one beside those with: level, and as the surface is.
      const none = element === "height" ? float(0) : normalView;
      const drawn = await artist.drawTogether(canvases.map((canvas, k) => ({ canvas, values: worn[k]!.map((r) => r[element] ?? none) })), element, page, [...hands], () => {});
      await yieldToPage();
      if (element === "height") {
        for (let k = 0; k < drawn.length; k += 4) drawn[k]! *= ask.metresPerUnit;
        const found = rangeOf(drawn);
        if (!found) {
          notes.add("No triangle lies on the page, so there is no height to write.");
          continue;
        }
        // Level to a micrometre, or to what a float tells apart so far up. In a range that was given it is a grey like any other.
        if (!ask.range && !(found[1] - found[0] > Math.max(1e-6, 1e-6 * Math.abs(found[0])))) {
          notes.add("The height is level all over: none was written.");
          continue;
        }
        depth = found[1] - found[0];
        const [black, white] = ask.range ?? [outward(found[0], false), outward(found[1], true)];
        const pixels = ask.trimmed("height", drawn, "m", (a, b) => Math.abs(drawn[a]! - drawn[b]!));
        fillPage(pixels, size, size);
        const { values, clipped } = greys(pixels, black, white);
        height = { black, white, unit: "m", ...(clipped && { clipped: Number(clipped.toPrecision(3)) }) };
        if (clipped) notes.add(`${(100 * clipped).toPrecision(2)}% of the surface is outside the range given, held at its ends: its heights run from ${found[0].toPrecision(4)} to ${found[1].toPrecision(4)} m.`);
        const record = { Description: `Height: black is ${black} m, white ${white} m, straight between.`, "black-metres": String(black), "white-metres": String(white) };
        images.height = await addAsset(`height ${black} to ${white} m.png`, "image/png", await encodeDeepPng(size, size, 1, values, record));
      } else {
        unitNormals(drawn);
        const degrees = (a: number, b: number) => (Math.acos(Math.min(1, drawn[a]! * drawn[b]! + drawn[a + 1]! * drawn[b + 1]! + drawn[a + 2]! * drawn[b + 2]!)) * 180) / Math.PI;
        const pixels = ask.trimmed("normal", drawn, "degrees", degrees);
        fillPage(pixels, size, size);
        unitNormals(pixels);
        images.normal = await addAsset("normal.png", "image/png", ask.bits === 16 ? await encodeDeepPng(size, size, 3, normalValues(pixels, new Uint16Array(3 * size * size), 65535)) : await plainPng(normalValues(pixels, new Uint8Array(3 * size * size), 255), size));
      }
      await yieldToPage();
    }
  } finally {
    for (const canvas of canvases) canvas.dispose();
    artist.dispose();
  }
  return { images, ...(height && { height }), depth };
}

/** A mesh as the artist draws it on the page, and which hands its charts are: a mirrored chart, or a mirrored object, turns away. */
function laidOut(mesh: THREE.Mesh, channel: number, artist: Artist, hands: Set<1 | -1>): Canvas {
  mesh.updateWorldMatrix(true, false);
  let { geometry } = mesh;
  if (!geometry.getAttribute("normal")) (geometry = geometry.clone()).computeVertexNormals();
  const uvs = valuesOf(geometry.getAttribute(uvSet(channel)), 2);
  const index = geometry.getIndex()?.array ?? Uint32Array.from({ length: uvs.length / 2 }, (_, k) => k);
  const tangents = tangentsOf(valuesOf(geometry.getAttribute("position"), 3), valuesOf(geometry.getAttribute("normal"), 3), uvs, index);
  // Up the page is up the page on a mirrored object too, where the cross product of its normal and tangent turns over.
  const mirrored = mesh.matrixWorld.determinant() < 0;
  if (mirrored) for (let k = 3; k < tangents.length; k += 4) tangents[k] = -tangents[k]!;
  const many = Array.isArray(mesh.material);
  const triangles = Math.floor(index.length / 3);
  const materialOf = new Int32Array(triangles).fill(many ? -1 : 0);
  if (many) for (const g of geometry.groups) materialOf.fill(g.materialIndex ?? 0, g.start / 3, Math.min(triangles, (g.start + g.count) / 3));
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = [2 * index[3 * t]!, 2 * index[3 * t + 1]!, 2 * index[3 * t + 2]!];
    const turn = (uvs[b]! - uvs[a]!) * (uvs[c + 1]! - uvs[a + 1]!) - (uvs[c]! - uvs[a]!) * (uvs[b + 1]! - uvs[a + 1]!);
    if (turn) hands.add(turn < 0 === mirrored ? 1 : -1);
  }
  return artist.sceneOf(mesh, geometry, channel - 1, tangents, materialOf);
}

/** An opaque image of 8 bits a channel. */
async function plainPng(rgb: Uint8Array, size: number): Promise<Uint8Array> {
  const image = new ImageData(size, size);
  for (let k = 0; k < size * size; k++) image.data.set([rgb[3 * k]!, rgb[3 * k + 1]!, rgb[3 * k + 2]!, 255], 4 * k);
  const canvas = new OffscreenCanvas(size, size);
  canvas.getContext("2d")!.putImageData(image, 0, 0);
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}
