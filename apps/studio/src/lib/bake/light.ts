// Light baked into lightmaps, the preview baker: three's LightMapper rasterises the
// chosen objects in their lightmap UVs (map channel 2, `uv1`) and gathers, for each texel, the irradiance a
// LightProbeGrid baked over the scene gives at that point; with "all", the scene's lights' direct light too. The
// result is linear irradiance in lux, without base colour or exposure, as `material.lightMap` takes it. The quality baker is
// traced.ts (boa-ray, path traced); this one is what a person or an agent uses while placing lights: in a lit room it is
// close, and a room lit only through an opening floods with light. A bake is written to the nodes (`node.bake`), its image a half-float EXR kept as a scene asset, and the
// views draw it on each node's own copy of its material (sceneView `bakedLightFor`).
import { bakesDirect, metresPerUnit, type Id, type NodeBake, type SceneNode } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import * as THREE from "three";
import { shallowRef, watch } from "vue";
import { drawCameraDepths } from "../cameraMaps.ts";
import { setShadowsAside } from "../castShadows.ts";
import { addAsset, assetOf, assetVersion } from "../materials/assets.ts";
import type { BakedLight, BakeLooks } from "../sceneView.ts";
import { onPlacedLights } from "../placedLights.ts";
import { actions, docVersion, lightIdOf, model, problem, sceneView, selected, studioEnvironment, viewports } from "../studio.ts";

/** Whether the views draw bakes (View > Show Baked Lighting), each person's own. */
export const showBakedLight = useLocalStorage("3js-studio:show-baked-light", true);
/** A bake under way, for the window that shows it; null when none is. */
export const baking = shallowRef<{ samples: number; total: number; /** What it is doing, and how to stop it, where the baker says. */ stage?: string; cancel?: () => void } | null>(null);

export interface BakeLightOptions {
  /** The atlas's side in texels (1024). */
  size?: number;
  /** Samples accumulated, at most 1024 (64): what LightMapper takes where the GPU can't blend floats. */
  samples?: number;
  /** "bounce" (the default): only light off other surfaces is baked, the lights' direct light stays live in the views. */
  light?: "bounce" | "all";
  /** Probes a metre in the grid the bounce is gathered from (2), at most 24 a side. */
  probesPerMetre?: number;
  /** Bounces the probes gather (2). */
  bounces?: number;
  /** The map channel the objects' lightmap UVs are on (2). */
  channel?: number;
  /** Shadows from the scene's lights (true): off, light goes through objects, for a quick look. */
  shadows?: boolean;
}

const textures = new Map<string, THREE.Texture | "loading" | "failed">();
/** The scene's view exposure in stops (Max's Scene Linear Exposure), as the views scale the lights by it. */
const viewExposure = () => (typeof model.doc.viewExposure === "number" ? model.doc.viewExposure : 0);

/** A node's baked light as the views draw it by default (View > Show Baked Lighting): its lightmap, once loaded. */
function bakedLightFor(node: SceneNode): BakedLight | null {
  return showBakedLight.value ? lightOf(node) : null;
}

/** A bake's image (`directions`: the three of a light, one above another in it) as a texture on its channel, loaded from its asset the first time (the node drawn again once it is). */
function image(key: string, channel: number, kind: "exr" | "directions" | "png", srgb = false): THREE.Texture | null {
  const known = textures.get(key);
  if (known instanceof THREE.Texture) return known;
  if (known) return null;
  const asset = assetOf(key);
  if (!asset) return null;
  textures.set(key, "loading");
  void (async () => {
    try {
      let texture: THREE.Texture;
      if (kind !== "png") {
        const { EXRLoader } = await import("three/addons/loaders/EXRLoader.js");
        const parsed = new EXRLoader().setDataType(THREE.HalfFloatType).parse(asset.bytes.buffer.slice(asset.bytes.byteOffset, asset.bytes.byteOffset + asset.bytes.byteLength) as ArrayBuffer);
        // The directions as layers: one above another, those of 4096 are higher than a texture may be
        texture = kind === "directions" ? new THREE.DataArrayTexture(parsed.data as never, parsed.width, parsed.height! / 3, 3) : new THREE.DataTexture(parsed.data as never, parsed.width, parsed.height);
        [texture.format, texture.type] = [THREE.RGBAFormat, THREE.HalfFloatType];
        texture.magFilter = texture.minFilter = THREE.LinearFilter;
      } else {
        // The PNG's top row is v = 1 (the atlas was read back from its top, as a Bitmap map reads the material bakes):
        // turned over here, since an ImageBitmap doesn't take three's flipY.
        texture = new THREE.Texture(await createImageBitmap(new Blob([asset.bytes as BlobPart], { type: "image/png" }), { imageOrientation: "flipY" }));
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
      }
      texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
      texture.flipY = false;
      texture.channel = channel - 1;
      texture.needsUpdate = true;
      textures.set(key, texture);
    } catch (error) {
      console.error("A baked image couldn't be read:", error);
      textures.set(key, "failed");
    }
    redrawBaked();
  })();
  return null;
}

/** A node's lightmap with its intensity, relative to the exposure it was baked at so it follows the view exposure as live light does. */
function lightOf(node: SceneNode): BakedLight | null {
  const bake = node.bake;
  if (!bake?.lightMap || baking.value) return null;
  const map = image(bake.lightMap, bake.channel, "exr");
  if (!map) return null;
  // Without its direction until that has loaded: the light is right, and a normal map reads a moment later.
  const direction = bake.direction ? (image(bake.direction, bake.channel, "directions") ?? undefined) : undefined;
  const live = bake.live ? sceneView.threeLightsOf(bake.live) : bake.light === "all" ? [] : null;
  return { map, direction, live, intensity: (bake.intensity ?? 1) * 2 ** (viewExposure() - (bake.exposure ?? 0)) };
}

const vertexValues = new Map<string, Float32Array | null>();
/** Everything baked for a node, for the views' looks (Baked, Baked Light Only, Occlusion, Complete); none while a bake runs. */
function looksFor(node: SceneNode): BakeLooks | null {
  const bake = node.bake;
  if (!bake || baking.value) return null;
  const out: BakeLooks = {};
  const light = lightOf(node);
  if (light) out.light = light;
  if (bake.occlusionMap) out.occlusion = image(bake.occlusionMap, bake.channel, "png") ?? undefined;
  if (bake.completeMap) out.complete = image(bake.completeMap, bake.channel, "png", true) ?? undefined;
  const v = bake.vertexOcclusion;
  if (v) {
    if (!vertexValues.has(v.asset)) {
      const asset = assetOf(v.asset);
      vertexValues.set(v.asset, asset ? new Float32Array(asset.bytes.slice().buffer) : null);
    }
    const values = vertexValues.get(v.asset);
    if (values && values.length === v.count) out.vertexOcclusion = values;
  }
  return Object.keys(out).length ? out : null;
}

/** A baked lightmap as a texture, for a bake that draws with it (a Complete bake): loaded from its asset now. */
export async function lightMapTexture(key: string, channel: number): Promise<THREE.Texture> {
  for (let k = 0; k < 300; k++) {
    const t = image(key, channel, "exr");
    if (t) return t;
    if (textures.get(key) === "failed" || !assetOf(key)) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("The lightmap just baked couldn't be read back.");
}

/** Every baked node drawn again (the display switched, a lightmap loaded). */
export function redrawBaked() {
  sceneView.redraw(Object.values(model.doc.nodes).filter((n) => n.bake).map((n) => n.id));
}

/** The meshes the views draw for these nodes, each with its bake channel's UVs (none asked for: `null`); throws naming the first without. */
export function bakeMeshes(ids: Id[], channel: number | null): THREE.Mesh[] {
  const attribute = channel === null ? null : channel === 1 ? "uv" : `uv${channel - 1}`;
  const meshes: THREE.Mesh[] = [];
  for (const id of ids) {
    const node = model.doc.nodes[id];
    if (!node) continue;
    // Packed copies share one set of UVs, so one page can't hold light for each: they are left out.
    const own = sceneView.partsOf(id).filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && !!o.geometry.getAttribute("position")?.count);
    if (!own.length) continue;
    const without = attribute ? own.find((m) => !m.geometry.getAttribute(attribute)) : undefined;
    if (without) throw new Error(`${node.name} has no UVs on map channel ${channel}: unwrap it for baking first (Rendering > Unwrap Selection for Baking, or studio.unwrap([…], { mode: "lightmap", channel: ${channel} })).`);
    meshes.push(...own);
  }
  if (!meshes.length) throw new Error("Nothing to bake: select objects with surfaces.");
  return meshes;
}

/** What a view draws that isn't a surface: lines, points, and the icons of lights and cameras. */
const notSurface = (o: THREE.Object3D): boolean => (o instanceof THREE.Mesh && !!o.userData.helper) || o instanceof THREE.Line || o instanceof THREE.Points || o instanceof THREE.Sprite;

/**
 * The scene's light as a bake should see it, for the bake's length: the studio's own aids out (the neutral light and
 * room the views add so any scene reads) where the scene has lights of its own, and every light of the scene casting
 * shadows, every surface casting and receiving them. Without shadows, direct light went through the objects: a teapot
 * left no shadow on its floor. Returns the scene's lights and what puts it all back.
 */
type BakeRenderer = {
  shadowMap: { enabled: boolean };
  getClearColor(target: THREE.Color): THREE.Color;
  getClearAlpha(): number;
  setClearColor(color: THREE.Color, alpha?: number): void;
};
function lightingForBake(scene: THREE.Scene, root: THREE.Object3D, box: THREE.Box3, reach: number, renderer: BakeRenderer, shadows: boolean) {
  const undo: (() => void)[] = [];
  const keep = <T extends object, K extends keyof T>(o: T, key: K, value: T[K]) => {
    const was = o[key];
    o[key] = value;
    undo.push(() => (o[key] = was));
  };
  const aid = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.userData.viewAid) return true;
    return false;
  };
  // Icons and lines are unlit, each in its object's own colour, and the probes took them for light: a closed room with
  // its lamp almost out came out 300,000 times too bright, and green.
  scene.traverse((o) => {
    if (o.visible && !o.children.length && notSurface(o)) keep(o, "visible", false);
  });
  // The views' own shadows are set for looking at, not for a bake: these are the bake's, made from nothing.
  undo.push(setShadowsAside());
  keep(renderer.shadowMap, "enabled", false);
  const own: THREE.Light[] = [];
  scene.traverse((o) => {
    if (o instanceof THREE.Light && !(o as { isLightProbeGrid?: boolean }).isLightProbeGrid && o.visible && !aid(o)) own.push(o);
  });
  if (own.length) {
    scene.traverse((o) => {
      if (o.userData.viewAid && o.visible) keep(o, "visible", false);
    });
    if (scene.environment && scene.environment === studioEnvironment()) keep(scene, "environment", null);
  }
  // What the probes see past everything is the sky: the scene's own (a Dome's image, a Sun's sky, or the studio's room
  // for a scene with no lights, as the views light it), never the views' grey background, which they took for a sky
  // and lit every surface with (0.6 lux on a plane under one lamp, in a scene with no sky at all).
  keep(scene, "background", scene.environment ?? null);
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  renderer.setClearColor(new THREE.Color(0, 0, 0), 1);
  undo.push(() => renderer.setClearColor(clear, alpha));
  if (!shadows) return { lights: own, restore: () => undo.reverse().forEach((f) => f()) };
  keep(renderer.shadowMap, "enabled", true);
  const centre = box.getCenter(new THREE.Vector3());
  for (const light of own) {
    const shadow = (light as THREE.Light & { shadow?: THREE.LightShadow }).shadow;
    if (!shadow) continue;
    keep(light, "castShadow", true);
    keep(shadow, "bias", -0.0005);
    keep(shadow, "normalBias", reach * 0.0005);
    keep(shadow, "autoUpdate", true);
    if (shadow.mapSize.x < 2048) {
      const size = shadow.mapSize.clone();
      shadow.mapSize.set(2048, 2048);
      shadow.map?.dispose();
      shadow.map = null;
      undo.push(() => {
        shadow.mapSize.copy(size);
        shadow.map?.dispose();
        shadow.map = null;
      });
    }
    const camera = shadow.camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    const from = light.getWorldPosition(new THREE.Vector3()).distanceTo(centre);
    keep(camera, "near", Math.max(reach * 1e-3, 1e-4));
    keep(camera, "far", from + reach * 2);
    if (camera instanceof THREE.OrthographicCamera) {
      const half = reach / 2;
      keep(camera, "left", -half);
      keep(camera, "right", half);
      keep(camera, "top", half);
      keep(camera, "bottom", -half);
    }
    camera.updateProjectionMatrix();
    undo.push(() => camera.updateProjectionMatrix());
  }
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      keep(o, "castShadow", true);
      keep(o, "receiveShadow", true);
    }
  });
  return { lights: own, restore: () => undo.reverse().forEach((f) => f()) };
}

/**
 * Bakes light into these nodes' lightmap, one atlas for them all (unwrap them together first), and writes each node's
 * bake. Resolves to the lightmap's asset key. The views stop drawing bakes while it runs, so the old ones aren't
 * gathered as light.
 */
export async function bakeLight(ids: Id[], options: BakeLightOptions = {}): Promise<string> {
  const v = viewports.value;
  if (!v) throw new Error("The views aren't up yet.");
  if (baking.value) throw new Error("A bake is already running.");
  const channel = Math.round(options.channel ?? 2);
  const size = Math.round(options.size ?? 1024);
  const total = Math.min(1024, Math.max(1, Math.round(options.samples ?? 64)));
  const light = options.light ?? "bounce";
  const meshes = bakeMeshes(ids, channel);
  const renderer = v.renderer;
  const scene = v.scene;
  baking.value = { samples: 0, total };
  redrawBaked();
  const [{ LightProbeGrid }, { LightMapper }, { evaluateGridIrradiance }, { texture3D, uniform, vec3 }] = await Promise.all([
    import("three/addons/lighting/LightProbeGrid.js"),
    import("three/addons/lighting/LightMapper.js"),
    import("three/addons/tsl/lighting/LightProbeGridNode.js"),
    import("three/tsl"),
  ]);
  let grid: InstanceType<typeof LightProbeGrid> | null = null;
  let mapper: InstanceType<typeof LightMapper> | null = null;
  let lighting: ReturnType<typeof lightingForBake> | null = null;
  try {
    await renderer.init();
    drawCameraDepths(renderer);
    // The probes over everything drawn, so light from what isn't baked still bounces onto what is.
    sceneView.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    sceneView.root.traverseVisible((o) => {
      if (o instanceof THREE.Mesh && !notSurface(o)) box.union(new THREE.Box3().setFromObject(o, true));
    });
    if (box.isEmpty()) throw new Error("The scene is empty.");
    const extent = box.getSize(new THREE.Vector3()).max(new THREE.Vector3(1e-3, 1e-3, 1e-3));
    const perUnit = (options.probesPerMetre ?? 2) * metresPerUnit(model.doc);
    // At most 4096 probes: the grid keeps them in one texture a probe a row (24 a side, 13,824 rows, was past the
    // GPU's 8192 on a scene 100 m across, and the bounce failed without a word). A large scene gets fewer a metre.
    const wanted = [extent.x, extent.y, extent.z].map((d) => Math.max(2, d * perUnit));
    const thin = Math.min(1, Math.cbrt(4096 / (wanted[0]! * wanted[1]! * wanted[2]!)));
    const [nx, ny, nz] = wanted.map((n) => Math.min(24, Math.max(2, Math.round(n * thin)))) as [number, number, number];
    grid = new LightProbeGrid(extent.x, extent.y, extent.z, nx, ny, nz);
    box.getCenter(grid.position);
    grid.updateMatrixWorld(true);
    const reach = extent.length();
    lighting = lightingForBake(scene, sceneView.root, box, reach, renderer as unknown as BakeRenderer, options.shadows ?? true);
    // The shadow maps drawn from the whole scene, once: the probes see shadowed surfaces, and the lightmap's own pass
    // (which holds only the baked objects) reads them without drawing them again.
    const settle = () => {
      const target = new THREE.RenderTarget(8, 8);
      const eye = new THREE.PerspectiveCamera(50, 1, reach / 1e4, reach * 4);
      eye.position.copy(box.getCenter(new THREE.Vector3())).add(new THREE.Vector3(0, reach, 0));
      eye.lookAt(box.getCenter(new THREE.Vector3()));
      eye.updateMatrixWorld(true);
      const was = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, eye);
      renderer.setRenderTarget(was);
      target.dispose();
    };
    settle();
    grid.bake(renderer, scene, { cubemapSize: 16, near: reach / 1e4, far: reach * 2, bounces: Math.max(0, Math.round(options.bounces ?? 2)) });
    settle();
    for (const l of lighting.lights) {
      const shadow = (l as THREE.Light & { shadow?: THREE.LightShadow }).shadow;
      if (shadow) shadow.autoUpdate = false;
    }
    // Each light's own Baked Light setting first, then the recipe's.
    const byId = new Map(sceneView.lights().map((l) => [l.id, l]));
    const bakes = (l: THREE.Light) => {
      const params = byId.get(lightIdOf(l) ?? "")?.params;
      return params ? bakesDirect(params, light) : light === "all";
    };
    const lights = lighting.lights.filter(bakes);
    const live = [...byId.values()].filter((l) => l.type !== "domeLight" && !bakesDirect(l.params, light)).map((l) => l.id);
    // The probes' light at a point, as three's own grid light reads it (its LightProbeGridNode.js, MIT): half a probe's spacing off the surface, and no
    // nearer the grid's faces than its outermost probes.
    const probes = texture3D(grid.texture!);
    const min = uniform(grid.boundingBox.min);
    const count = uniform(grid.resolution);
    const range = uniform(grid.boundingBox.max).sub(min);
    const half = vec3(0.5).div(count);
    mapper = new LightMapper(renderer, size, (position, normal) => {
      const at = position.add(normal.mul(range.div(count)).mul(0.5)).sub(min).div(range).clamp(half, half.oneMinus());
      return evaluateGridIrradiance(probes, at, count, normal);
    }, { lights });
    mapper.addObjects(meshes);
    // In steps, so the window shows it going and the page stays alive.
    for (let done = 0; done < total; ) {
      const step = Math.min(8, total - done);
      mapper.update(step);
      done += step;
      baking.value = { samples: done, total };
      await new Promise((r) => requestAnimationFrame(r));
    }
    const { EXRExporter } = await import("three/addons/exporters/EXRExporter.js");
    const target = (mapper as unknown as { _renderTarget: THREE.RenderTarget })._renderTarget;
    const bytes = await new EXRExporter().parse(renderer as never, target as never, { type: THREE.HalfFloatType });
    const key = await addAsset("lightmap.exr", "image/x-exr", bytes);
    const made: Partial<NodeBake> = { lightMap: key, channel, light, live, direction: undefined, size, samples: total, exposure: viewExposure() };
    // Beside what else was baked for each node on the same channel (an occlusion map, a recipe's name); a bake on another channel starts over.
    model.transact("Bake Lighting", () => {
      for (const id of ids) {
        const node = model.doc.nodes[id];
        if (!node) continue;
        const kept = node.bake?.channel === channel ? node.bake : undefined;
        model.set(`node:${id}/bake`, { ...kept, ...made } as never);
      }
    });
    return key;
  } finally {
    lighting?.restore();
    mapper?.dispose();
    grid?.dispose();
    baking.value = null;
    redrawBaked();
  }
}

/** Takes every bake off these nodes (an image stays while anything else names it). */
export function clearBake(ids: Id[]): void {
  const baked = ids.filter((id) => model.doc.nodes[id]?.bake);
  if (!baked.length) return;
  model.transact("Clear Bakes", () => {
    for (const id of baked) model.set(`node:${id}/bake`, undefined);
  });
}

/** The views' hook, the display switch and the menu's actions; studio.ts calls it once it has loaded. */
export function registerBaking(hook: { bakedLightFor?: (node: SceneNode) => BakedLight | null; bakeFor?: (node: SceneNode) => BakeLooks | null }): void {
  hook.bakedLightFor = bakedLightFor;
  hook.bakeFor = looksFor;
  watch(showBakedLight, redrawBaked);
  // The view exposure changed: bakes drawn again at it.
  let exposure = viewExposure();
  watch(docVersion, () => {
    if (viewExposure() === exposure) return;
    exposure = viewExposure();
    redrawBaked();
  });
  // A lightmap that arrives after the scene (a shared scene's files): its nodes drawn again.
  watch(assetVersion, () => {
    for (const [key, t] of textures) if (t === "failed") textures.delete(key);
    for (const [key, v] of vertexValues) if (!v) vertexValues.delete(key);
    redrawBaked();
  });
  // A light edited: the surfaces it lights live beside their bakes hold it, so they are drawn again with it as it is now.
  model.onChange((changes) => {
    if (!Object.values(model.doc.nodes).some((n) => n.bake?.live?.length)) return;
    const lit = new Set(Object.values(model.doc.nodes).flatMap((n) => (["light", "scene"].includes(model.doc.objects[n.object ?? ""]?.base.kind ?? "") ? [`node:${n.id}`, `object:${n.object}`] : [])));
    if (changes.some((c) => lit.has(c.path.split("/")[0]!))) requestAnimationFrame(redrawBaked);
  });
  onPlacedLights(() => {
    if (Object.values(model.doc.nodes).some((n) => n.bake?.live?.length)) requestAnimationFrame(redrawBaked);
  });
  actions.register("render.bakeLight", () => {
    const ids = [...selected.value];
    if (!ids.length) return void (problem.value = "Select the objects to bake, unwrapped together for baking first.");
    bakeLight(ids).catch((error: unknown) => (problem.value = error instanceof Error ? error.message : String(error)));
  });
  actions.register("render.clearBake", () => clearBake([...selected.value]));
  actions.register("view.showBakedLight", () => (showBakedLight.value = !showBakedLight.value));
}

/**
 * A node's lightmap for a `.glb` (files.ts glbFile): glTF has no lightmap slot and its images are 8-bit, so it goes as
 * an sRGB image of the light divided by `scale` (the brightest texel), rows top first as glTF reads them (v = 0 at the
 * top), in a material extension of the studio's own. Null when the bake's image isn't in the scene.
 */
export async function lightMapForGltf(key: string): Promise<{ texture: THREE.Texture; scale: number } | null> {
  const asset = assetOf(key);
  if (!asset) return null;
  const { EXRLoader } = await import("three/addons/loaders/EXRLoader.js");
  const parsed = new EXRLoader().setDataType(THREE.FloatType).parse(asset.bytes.buffer.slice(asset.bytes.byteOffset, asset.bytes.byteOffset + asset.bytes.byteLength) as ArrayBuffer);
  const width = parsed.width ?? 0;
  const height = parsed.height ?? 0;
  const data = parsed.data as unknown as Float32Array;
  let scale = 0;
  for (let k = 0; k < width * height; k++) for (let c = 0; c < 3; c++) scale = Math.max(scale, data[4 * k + c]!);
  scale = scale || 1;
  const srgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const bytes = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      // The lightmap's v = 0 row (the EXR's first) goes to the bottom: glTF's UVs are turned over on export.
      const from = 4 * ((height - 1 - y) * width + x);
      const to = 4 * (y * width + x);
      for (let c = 0; c < 3; c++) bytes[to + c] = Math.round(255 * srgb(Math.max(0, data[from + c]!) / scale));
      bytes[to + 3] = 255;
    }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.putImageData(new ImageData(bytes, width, height), 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, scale };
}
