// Cooks a scene file and bakes its per-vertex attributes (src/vertexBake.ts: occlusion, edge convexity, heights), as an
// app would after cookAsset. Prints the time, and each attribute's range and spread, to judge a bake without a viewer.
//   vpx ./scripts/bake-vertex.ts <scene.json> [rays] [distance in metres]
import { readFileSync } from "node:fs";
import { fieldKernels, loadModifiers } from "@open-formats/three-modifiers";
import { useKernels } from "@open-formats/geo";
import type { SceneDocument } from "@3js-studio/scene";
import { bakeVertexAttributes, cookAsset, type CookHost } from "../src/index.ts";

await loadModifiers();
useKernels(fieldKernels());
const [file, rays, distance] = process.argv.slice(2);
if (!file) throw new Error("Give a scene file: vpx ./scripts/bake-vertex.ts <scene.json> [rays] [distance]");
const doc = JSON.parse(readFileSync(file, "utf8")) as SceneDocument;
const host: CookHost = { guidesOf: () => undefined, cookParts: () => null, graphContext: () => null as never };
let t = performance.now();
const asset = cookAsset(doc, host);
console.log(`cooked in ${Math.round(performance.now() - t)} ms: ${asset.meshes.length} meshes, ${asset.pieces.length} pieces, ${asset.instances.length} instance groups; problems: ${asset.problems.length}`);
t = performance.now();
const report = bakeVertexAttributes(asset, { ...(rays && { rays: Number(rays) }), ...(distance && { distance: Number(distance) }) });
console.log(`baked ${report.vertices} vertices, ${report.rays} rays, in ${Math.round(report.ms)} ms; refining added ${report.added} triangles${report.capped ? `, ${report.capped} geometries stopped at the cap` : ""}`);
const geometries = [...asset.meshes.map((m) => m.geometry), ...asset.pieces.flatMap((p) => p.meshes.map((m) => m.geometry)), ...asset.instances.map((g) => g.geometry)];
for (const name of ["occlusion", "edge", "height", "propHeight"]) {
  const values: number[] = [];
  for (const g of geometries) {
    const a = g.getAttribute(name);
    if (a) for (let i = 0; i < a.count; i++) values.push(a.getX(i));
  }
  if (!values.length) continue;
  values.sort((a, b) => a - b);
  const q = (f: number) => values[Math.min(values.length - 1, Math.floor(f * values.length))]!.toFixed(3);
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  console.log(`${name}: min ${q(0)}, 10% ${q(0.1)}, median ${q(0.5)}, 90% ${q(0.9)}, max ${q(1)}, mean ${mean.toFixed(3)}`);
}
