// Light baked into a lightmap path traced, by boa-ray on the page's GPU (@boxofapps/ray-wasm, bakeLight): the quality
// baker, where light.ts's probe grid is the preview. The scene goes to it as a render's does, the objects' bake UVs with
// it; back come the light on each texel and the direction it comes from, kept as two half-float EXRs: the light alone
// works as three's lightMap, and with the direction normal maps read under it (bakedLight.ts). The light is linear, in
// the scene's own units, without base colour or exposure, so `node.bake` says it was baked at exposure 0.
import { bakesDirect, type Id, type NodeBake } from "@3js-studio/scene";
import * as THREE from "three";
import { addAsset, assetOf } from "../materials/assets.ts";
import { plainMaterialOf } from "../render/renderMaterial.ts";
import { materialsSettled } from "../settled.ts";
import { vrsceneForBake } from "../render/render.ts";
import { lightName } from "../render/vrscene.ts";
import { model, nodeIdOf, sceneView } from "../studio.ts";
import { baking, bakeMeshes, redrawBaked } from "./light.ts";
import { bakeMaterial } from "./material.ts";

export interface TracedOptions {
  /** The atlas's side in texels (1024). */
  size?: number;
  /** "all" (the default): every light baked. "bounce": the lights' direct light stays live. A light's own setting goes first. */
  light?: "bounce" | "all";
  /** How clean each part is before denoising, as a share of its own light (0.1), and the most passes it may take (4096). */
  noise?: number;
  passes?: number;
  /** The map channel the objects' lightmap UVs are on (2). */
  channel?: number;
}

/** RGB floats as an image three and other programs read: half-float EXR, rows from the bottom as a DataTexture has them. */
async function exr(rgb: Float32Array, width: number, height: number): Promise<Uint8Array> {
  const rgba = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!, 1], 4 * i);
  const { EXRExporter } = await import("three/addons/exporters/EXRExporter.js");
  return new EXRExporter().parse(new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.FloatType), { type: THREE.HalfFloatType });
}

/** Whether a mesh draws a MaterialX graph, which boa-ray's GPU doesn't take. */
const drawsGraph = (mesh: THREE.Mesh) => [plainMaterialOf(mesh)].flat().some((m) => typeof m.userData.materialX === "string");

/**
 * The graphs on these nodes as images on their bake UVs (colour, roughness, metalness: what the light bouncing off them
 * depends on), in one material that reads them: what the bake gives those meshes in the graph's place.
 */
async function graphsAsImages(ids: Id[], channel: number, size: number): Promise<{ material: THREE.Material; ids: Set<Id> } | null> {
  const graphs = ids.filter((id) => bakeMeshes([id], channel).some(drawsGraph));
  if (!graphs.length) return null;
  const keys = await bakeMaterial(graphs, { size: Math.min(size, 2048), elements: ["baseColor", "roughness", "metalness"], channel });
  const material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 1 });
  material.userData.mapChannel = channel;
  for (const [element, slot] of [["baseColor", "map"], ["roughness", "roughnessMap"], ["metalness", "metalnessMap"]] as const) {
    const asset = assetOf(keys[element] ?? "");
    if (!asset) continue;
    const image = new THREE.Texture(await createImageBitmap(new Blob([asset.bytes as BlobPart], { type: "image/png" })));
    image.colorSpace = element === "baseColor" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    material[slot] = image;
  }
  return { material, ids: new Set(graphs) };
}

/** Bakes light into these nodes' lightmap, one atlas for them all, and writes each node's bake. Resolves to the lightmap's asset key and what was said on the way. */
export async function bakeTraced(ids: Id[], options: TracedOptions = {}): Promise<{ key: string; passes: number; warnings: string[] }> {
  if (baking.value) throw new Error("A bake is already running.");
  const channel = Math.round(options.channel ?? 2);
  const size = Math.round(options.size ?? 1024);
  const light = options.light ?? "all";
  bakeMeshes(ids, channel);
  // Copies share one object's UVs, so in one atlas they'd lie on each other's texels.
  const twice = new Map<string, string>();
  for (const id of ids) {
    const node = model.doc.nodes[id];
    if (!node?.object) continue;
    const first = twice.get(node.object);
    if (first) throw new Error(`${first} and ${node.name} are instances of one object, so they share their bake UVs: make one unique, or bake them apart.`);
    twice.set(node.object, node.name);
  }
  const cancel = new AbortController();
  const passes = options.passes ?? 4096;
  const wanted = options.noise ?? 0.1;
  baking.value = { samples: 0, total: passes, stage: "Loading the scene", cancel: () => cancel.abort(new Error("The bake was stopped.")) };
  redrawBaked();
  try {
    await materialsSettled(15_000);
    const images = await graphsAsImages(ids, channel, size);
    const [{ bakeLight }, written] = await Promise.all([import("@boxofapps/ray-wasm"), vrsceneForBake(channel, (o) => (images?.ids.has(nodeIdOf(o) ?? "") ? images.material : undefined))]);
    const wants = new Set(ids);
    const lights = sceneView.lights();
    const live = lights.filter((l) => l.type !== "domeLight" && !bakesDirect(l.params, light)).map((l) => l.id);
    const made = await bakeLight(
      written.text,
      written.files,
      { atlases: [{ width: size, height: size }], nodes: written.nodes.filter((n) => wants.has(n.id)).map((n) => ({ name: n.node, atlas: 0, channel })), live: live.map(lightName) },
      {
        passes,
        noise: wanted,
        signal: cancel.signal,
        onProgress: (p) => {
          // It ends when every part is clean: noise falls with the square root of the passes, so that says how far along it is.
          const along = p.noise && wanted ? Math.min(1, (wanted / p.noise) ** 2) : 0;
          const done = p.stage === "loading" ? 0 : p.stage === "tracing" ? Math.max(along, p.passes / p.of) * 0.95 : 0.97;
          const stage = { loading: "Loading the scene", tracing: p.noise ? `Tracing, ${Math.round(p.noise * 100)}% noise` : "Tracing", denoising: "Denoising", finishing: "Finishing", done: "Saving" }[p.stage];
          baking.value = { samples: Math.round(done * 1000), total: 1000, stage, cancel: () => cancel.abort(new Error("The bake was stopped.")) };
        },
      },
    );
    const atlas = made.atlases[0]!;
    const stacked = new Float32Array(size * size * 9);
    atlas.direction.forEach((d, k) => stacked.set(d, k * size * size * 3));
    const [key, direction] = await Promise.all([
      exr(atlas.irradiance, size, size).then((bytes) => addAsset("lightmap.exr", "image/x-exr", bytes)),
      exr(stacked, size, size * 3).then((bytes) => addAsset("lightmap-direction.exr", "image/x-exr", bytes)),
    ]);
    const bake: Partial<NodeBake> = { lightMap: key, direction, channel, light, live, size, samples: made.passes, exposure: 0 };
    model.transact("Bake Lighting", () => {
      for (const id of ids) {
        const node = model.doc.nodes[id];
        if (!node) continue;
        const kept = node.bake?.channel === channel ? node.bake : undefined;
        model.set(`node:${id}/bake`, { ...kept, ...bake } as never);
      }
    });
    const plain = written.plain?.length ? [`Procedural materials on what isn't baked lit the bake by their plain colour: ${[...new Set(written.plain)].slice(0, 6).join(", ")}.`] : [];
    return { key, passes: made.passes, warnings: [...made.warnings, ...plain] };
  } finally {
    baking.value = null;
    redrawBaked();
  }
}
