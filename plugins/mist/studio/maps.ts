// Emission driven by a map: a Mist Emitter's steam multiplied, at each place of its patch, by the map in its Emission Map slot (a
// slot that feeds a density, as a Fog Volume's Density Map: 3D maps through space). The map is drawn by its own TSL node (the
// materials' `mapNode`, which the views' materials use), on the emitter's patch where it stands at the run's first frame, into a
// small float target; each texel carries its own place, so the values land where they belong whatever way the target is read.
// The solver reads them over the patch, between texels linearly (solver/droplets.wgsl.ts `mapOf`). A map keyed to move is taken as
// it is at that frame.
import { type Id, type Params, type SceneDocument } from "@3js-studio/scene";
import * as THREE from "three";

import type { Emitter } from "../solver/setup.ts";
import { EMITTER_PARAMETERS, emittersOf, framesOf } from "./simulator.ts";
import { TO_THREE, worldAt } from "./space.ts";

const SIZE = 96;
const REACH = Math.sqrt(6);

type Renderer = import("three/webgpu").WebGPURenderer;
let renderer: Promise<Renderer> | null = null;
async function rendererOnce(): Promise<Renderer> {
  renderer ??= (async () => {
    const { WebGPURenderer } = await import("three/webgpu");
    const r = new WebGPURenderer({ antialias: false });
    await r.init();
    return r;
  })();
  return renderer;
}

const num = (p: Params, name: string) => (typeof p[name] === "number" ? (p[name] as number) : (EMITTER_PARAMETERS.find((q) => q.name === name)!.default as number));

/** Each mapped emitter's map over its patch, by the emitter's id. */
export async function emissionMaps(doc: SceneDocument, simParams: Params): Promise<Map<Id, Emitter["map"]>> {
  const out = new Map<Id, Emitter["map"]>();
  const frame = framesOf(simParams).airFrom;
  for (const id of emittersOf(doc, simParams)) {
    const node = doc.nodes[id];
    const base = node?.object ? doc.objects[node.object]?.base : undefined;
    const p = base?.kind === "helper" ? (base.params as Params) : undefined;
    const mapId = typeof p?.emissionMap === "string" ? p.emissionMap : "";
    if (!p || !mapId || !doc.maps?.[mapId]) continue;
    out.set(id, { size: SIZE, frames: await bake(doc, id, mapId, num(p, "length") / 2, num(p, "width") / 2, frame) });
  }
  return out;
}

async function bake(doc: SceneDocument, emitter: Id, mapId: Id, hx: number, hy: number, frame: number): Promise<Float32Array> {
  const [{ MeshBasicNodeMaterial, RenderTarget }, tsl, { mapNode }] = await Promise.all([import("three/webgpu"), import("three/tsl"), import("@3js-studio/materials")]);
  const r = await rendererOnce();
  const node = mapNode({ doc, textureOf: () => null }, mapId, false);
  const a = hx * REACH;
  const b = hy * REACH;
  const material = new MeshBasicNodeMaterial();
  const value = node ? tsl.dot(tsl.vec3(node).xyz, tsl.vec3(1 / 3, 1 / 3, 1 / 3)) : tsl.float(1);
  material.colorNode = tsl.vec4(value, tsl.positionLocal.x, tsl.positionLocal.y, 1);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2 * a, 2 * b), material);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(worldAt(doc, emitter, frame)).multiply(TO_THREE);
  mesh.matrixWorld.copy(mesh.matrix);
  const scene = new THREE.Scene();
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-a, a, b, -b, 0.001, 10);
  camera.matrixAutoUpdate = false;
  camera.matrix.copy(mesh.matrix).multiply(new THREE.Matrix4().makeTranslation(0, 0, 1));
  camera.matrixWorld.copy(camera.matrix);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const target = new RenderTarget(SIZE, SIZE, { type: THREE.FloatType });
  r.setRenderTarget(target);
  r.render(scene, camera);
  r.setRenderTarget(null);
  const pixels = (await r.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
  target.dispose();
  material.dispose();
  mesh.geometry.dispose();
  const values = new Float32Array(SIZE * SIZE).fill(-1);
  for (let k = 0; k < SIZE * SIZE; k++) {
    const i = Math.round((pixels[k * 4 + 1]! / a / 2 + 0.5) * (SIZE - 1));
    const j = Math.round((pixels[k * 4 + 2]! / b / 2 + 0.5) * (SIZE - 1));
    if (i >= 0 && j >= 0 && i < SIZE && j < SIZE) values[j * SIZE + i] = Math.max(0, pixels[k * 4]!);
  }
  // texels no pixel landed on take their neighbour's
  for (let k = 0; k < values.length; k++) if (values[k]! < 0) values[k] = values[k - 1] ?? values[k + 1] ?? 1;
  for (let k = 0; k < values.length; k++) if (values[k]! < 0) values[k] = 1;
  return values;
}
