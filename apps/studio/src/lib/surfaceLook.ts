// One map or one material by itself, for `look`: on a sphere and on a flat square under a light that never changes, or the
// map's plain value with no light at all and the numbers in it. What an agent writing a surface looks at between tries,
// without an object of the scene, its lights or its other maps in the way.
import { codeMapState, codeOf, type MapUse, mapsUnder, materialFor, problemText, sceneTime, swatchMaterial } from "@3js-studio/materials";
import * as THREE from "three";

import { compileInto } from "./lookCompile.ts";
import { assetVersion } from "./materials/assets.ts";
import { openHost } from "./materials/build.ts";
import { missingReport } from "./materials/missing.ts";
import { diskKey } from "./project/disk.ts";
import { folderRead } from "./projectFolder.ts";
import { model, studioEnvironment, viewports } from "./studio.ts";
import { metresPerUnit, wiresProblem } from "@3js-studio/scene";

export interface SurfaceAsk {
  map?: string;
  material?: string;
  /** The plain value, unlit. */
  value: boolean;
  /** What the map is drawn as when it is lit. */
  as: Exclude<MapUse, "value">;
  /** The square stands, as a wall's face or a box's front (its object's X across and Z up); as a floor it is seen from above (X and Y). */
  shape: "both" | "sphere" | "square" | "floor";
  /** The square's side and the sphere's width, in the scene's unit. */
  across?: number;
  /** The values drawn black and white. */
  range: [number, number];
  /** Seconds, for a map that moves; the scene's own time by default. */
  time?: number;
  /** The light almost along the square, which shows its relief; the usual one, from above and the left, without it. */
  low?: boolean;
}

/** The record a name or id stands for, of one kind. */
export function recordOf(kind: "maps" | "materials", ref: string): string {
  const records = model.doc[kind] ?? {};
  if (records[ref]) return ref;
  const named = Object.values(records).filter((r) => r.name === ref);
  if (named.length === 1) return named[0]!.id;
  throw new Error(named.length ? `${named.length} ${kind} are named ${ref}: give one's id (${named.map((r) => r.id).join(", ")}).` : `There is no ${kind === "maps" ? "map" : "material"} ${ref}.`);
}

/** The last map drawn by itself, kept: its shader may still be compiling when it is asked for again, and one let go of is compiled anew. */
let shownMap: { key: string; material: THREE.Material } | null = null;
/** The material that shows a map as asked, or the material itself: neither is the caller's to dispose of. */
export function surfaceMaterial(ask: SurfaceAsk): THREE.Material {
  if (ask.map !== undefined) {
    const states = mapsIn(ask).map((m) => [m, m.type === "code" && codeMapState(codeOf(m))]);
    const key = JSON.stringify([ask.value ? "value" : ask.as, ask.as, ask.range, states, openHost.value, folderRead.value, diskKey(), assetVersion.value]);
    if (shownMap?.key === key) return shownMap.material;
    shownMap?.material.dispose();
    const material = swatchMaterial(model.doc, recordOf("maps", ask.map), ask.value ? "value" : ask.as, ask.range, ask.as);
    shownMap = { key, material };
    return material;
  }
  const made = materialFor(model.doc, recordOf("materials", ask.material!));
  if (!made || Array.isArray(made)) throw new Error("A Multi/Sub-Object is several materials: look at one of them.");
  return made;
}

/** Every map it reads. */
const mapsIn = (ask: SurfaceAsk) => mapsUnder(model.doc, ask.map !== undefined ? { map: recordOf("maps", ask.map) } : (model.doc.materials?.[recordOf("materials", ask.material!)]?.maps ?? {}));
/** The Bitmaps in it without their image, which draw grey. */
export const surfaceImagesMissing = (ask: SurfaceAsk) => missingReport(model.doc, new Set(mapsIn(ask).map((m) => m.id)));

/** The code maps in it whose function doesn't work: what is drawn is an earlier version of theirs, or magenta. */
export function surfaceProblems(ask: SurfaceAsk): string[] {
  return mapsIn(ask).flatMap((map) => {
    if (map.type !== "code") return [];
    const code = codeOf(map);
    const state = codeMapState(code);
    const past = wiresProblem(map);
    return [...(typeof state === "object" ? [`${map.name}: ${problemText(code, state)}`] : []), ...(past ? [`${map.name}: ${past}`] : [])];
  });
}

/** Whether the compiler is still reading a function in it: it is drawn without, till then. */
export const surfaceUnread = (ask: SurfaceAsk): boolean => mapsIn(ask).some((m) => m.type === "code" && codeMapState(codeOf(m)) === "checking");

/** Compiles what draws it, as `drawSurface` does (4 samples a pixel) or `drawSquare` (one). */
export function compileSurface(ask: SurfaceAsk, samples: 4 | 0): Promise<void> {
  const { scene, camera } = staged(ask, new THREE.Color());
  return compileInto(new THREE.RenderTarget(8, 8, { type: THREE.HalfFloatType, samples }), scene, camera);
}

/** Runs a draw with the code maps' time set, and put back. */
export function atTime<T>(time: number | undefined, draw: () => T): T {
  const was = sceneTime.value;
  if (time !== undefined) sceneTime.value = time;
  try {
    return draw();
  } finally {
    sceneTime.value = was;
  }
}

export interface Pixels {
  /** Linear, as drawn: four a pixel, rows from the top; the fourth 1 where something is. */
  data: Float32Array;
  width: number;
  height: number;
}

let set: { scene: THREE.Scene; sphere: THREE.Mesh; square: THREE.Mesh; floor: THREE.Mesh; camera: THREE.OrthographicCamera; key: THREE.DirectionalLight } | null = null;
function setOf() {
  if (set) return set;
  const scene = new THREE.Scene();
  // Objects stand as the scene's do: their own axes Max's, Z up, turned into three's world.
  const space = new THREE.Group();
  space.rotation.x = -Math.PI / 2;
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.5, 128, 96).rotateX(Math.PI / 2));
  const square = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2));
  // Turned up to face the eye, the light with it: what it reads of the world is then a wall's.
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1));
  floor.rotation.x = Math.PI / 2;
  space.add(sphere, square, floor);
  // What the views bake into an object for a material that reads it (occlusion, edge, height), as an open, flat place has it.
  for (const { geometry } of [sphere, square, floor]) {
    const count = geometry.getAttribute("position").count;
    for (const [name, value] of [["occlusion", 1], ["edge", 0.5], ["height", 0.5], ["propHeight", 0.5]] as const) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count).fill(value), 1));
  }
  // From the upper left (LIGHTS).
  const key = new THREE.DirectionalLight(0xffffff);
  scene.add(space, key, key.target);
  return (set = { scene, sphere, square, floor, camera: new THREE.OrthographicCamera(), key });
}

/**
 * The light: the usual one, or low, 8 degrees over the square and with little light from around, so a slope shows for what it is. It is
 * strong enough for a flat surface to come out nearly as light as in the usual one: a slope towards it is then many times lighter, one away from it black.
 */
const LIGHTS = {
  usual: { from: [-1, 1.1, 0.95], intensity: 1.6, around: 0.4 },
  low: { from: [-1, 1.1, 0.209], intensity: 4.5, around: 0.08 },
};

/** The square alone, `width` by `height` pixels edge to edge and `across` wide, one sample a pixel: as it is read back, for a comparison to work through off the page. */
export async function drawSquare(ask: SurfaceAsk & { across: number }, width: number, height: number, back: THREE.Color): Promise<Uint16Array | Float32Array> {
  const side = ask.across * Math.max(1, height / width);
  const { scene, camera } = staged({ ...ask, across: side, shape: ask.shape === "floor" ? "floor" : "square" }, back);
  Object.assign(camera, { left: -ask.across / 2, right: ask.across / 2, top: (ask.across * height) / width / 2, bottom: (-ask.across * height) / width / 2 });
  camera.updateProjectionMatrix();
  return await readPixels(scene, camera, width, height, ask.time, 0);
}

/** The picture, and the size it was drawn at in the scene's unit. */
export async function drawSurface(ask: SurfaceAsk, longest: number, back: THREE.Color): Promise<Pixels & { across: number }> {
  const { scene, camera, across } = staged(ask, back);
  const width = longest, height = Math.round(ask.shape === "both" ? longest / 2 : longest);
  const raw = await readPixels(scene, camera, width, height, ask.time, 4);
  return { data: raw instanceof Uint16Array ? Float32Array.from(raw, (h) => THREE.DataUtils.fromHalfFloat(h)) : raw, width, height, across };
}

/** The shapes in the material asked for, sized, lit and in the camera's sight. */
function staged(ask: SurfaceAsk, back: THREE.Color): { scene: THREE.Scene; camera: THREE.OrthographicCamera; across: number } {
  const v = viewports.value;
  if (!v) throw new Error("The views aren't ready.");
  const { scene, sphere, square, floor, camera, key } = setOf();
  const across = ask.across ?? 0.5 / metresPerUnit(model.doc);
  const both = ask.shape === "both";
  sphere.visible = both || ask.shape === "sphere";
  square.visible = both || ask.shape === "square";
  floor.visible = ask.shape === "floor";
  // At its true size (a map in the object's space reads it): the geometry itself, not a scale, which `p` would miss.
  const sized = scene.userData.across as number | undefined;
  if (sized !== across) {
    for (const mesh of [sphere, square, floor]) mesh.geometry.scale(across / (sized ?? 1), across / (sized ?? 1), across / (sized ?? 1));
    scene.userData.across = across;
  }
  sphere.position.x = both ? -across * 0.52 : 0;
  square.position.x = both ? across * 0.52 : 0;
  const reach = across * 1.04;
  Object.assign(camera, { left: both ? -reach : -reach / 2, right: both ? reach : reach / 2, top: reach / 2, bottom: -reach / 2, near: 0, far: across * 8 });
  camera.position.set(0, 0, across * 4);
  camera.updateProjectionMatrix();
  scene.environment = studioEnvironment() ?? null;
  const light = LIGHTS[ask.low ? "low" : "usual"];
  scene.environmentIntensity = light.around;
  key.position.fromArray(light.from);
  key.intensity = light.intensity;
  key.visible = !ask.value;
  // Drawn behind it rather than put there afterwards: glass shows what is behind it, and over nothing it was nothing.
  scene.background = ask.value ? null : back;
  sphere.material = square.material = floor.material = surfaceMaterial(ask);
  return { scene, camera, across };
}

/** A scene drawn off screen on nothing, as the GPU gives it back: linear, four a pixel. */
async function readPixels(scene: THREE.Scene, camera: THREE.Camera, width: number, height: number, time: number | undefined, samples: number): Promise<Uint16Array | Float32Array> {
  const { renderer } = viewports.value!;
  const target = new THREE.RenderTarget(width, height, { type: THREE.HalfFloatType, samples });
  const was = { target: renderer.getRenderTarget(), clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
  try {
    renderer.setRenderTarget(target);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, width, height);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    atTime(time, () => renderer.render(scene, camera));
  } finally {
    // Before the pixels are waited for: the views may draw meanwhile.
    renderer.setRenderTarget(was.target);
    renderer.setClearColor(was.clear, was.alpha);
  }
  try {
    return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Uint16Array | Float32Array;
  } finally {
    target.dispose();
  }
}

/** The numbers in a value picture: each channel's least, most and mean over what is drawn, and how many pixels hold no number. */
export function valuesIn({ data }: Pixels, [low, high]: [number, number]): Record<string, unknown> {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], sum = [0, 0, 0];
  let count = 0, broken = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 1) continue;
    const rgb = [0, 1, 2].map((c) => data[i + c]! * (high - low) + low);
    if (!rgb.every(Number.isFinite)) {
      broken++;
      continue;
    }
    count++;
    rgb.forEach((value, c) => {
      min[c] = Math.min(min[c]!, value);
      max[c] = Math.max(max[c]!, value);
      sum[c] = sum[c]! + value;
    });
  }
  const round = (x: number) => Number(x.toPrecision(4));
  const grey = [0, 1, 2].every((c) => Math.abs(max[c]! - max[0]!) < 1e-3 && Math.abs(min[c]! - min[0]!) < 1e-3);
  const each = (values: number[]) => (grey ? round(values[0]!) : values.map(round));
  return { ...(count && { min: each(min), max: each(max), mean: each(sum.map((s) => s / count)) }), ...(broken && { notNumbers: `${broken} pixels are no number (a division by 0, a root or a power of something negative): they draw black` }) };
}
