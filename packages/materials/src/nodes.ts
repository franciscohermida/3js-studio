import { type CodeInput, codeInputs, codeInputValue, codeText, codeWires, wiredId } from "@3js-studio/scene";
// The maps as three.js shader nodes (TSL), for the views: Max's, V-Ray's and MaterialX's, each by its own rules,
// chained as they are wired (a Mix of a Noise and a Falloff), so one material can hold maps of every family. The views'
// WebGPU renderer compiles them; a material whose maps are all images and the three baked ones (Checker, Noise,
// Gradient) keeps three's ordinary textures instead (build.ts), which the V-Ray and MuTracer exports read.
//
// What the views can't do is said where it happens: VRayDirt shows its unoccluded colour (no rays in a raster view).
import type { Id, MapRecord, SceneDocument } from "@3js-studio/scene";
import * as THREE from "three";
import {
  abs,
  attribute,
  clamp,
  cross,
  dFdx,
  dFdy,
  dot,
  faceDirection,
  float,
  floor,
  hue,
  inverseSqrt,
  length,
  luminance,
  max,
  mix,
  mod,
  normalize,
  normalWorld,
  normalWorldGeometry,
  positionView,
  positionWorld,
  select,
  sign,
  uniform,
  vec4,
  normalMap,
  normalView,
  positionLocal,
  positionViewDirection,
  pow,
  sampler,
  saturation,
  texture,
  uv,
  vec2,
  vec3,
  vertexColor,
  wgsl,
  wgslFn,
} from "three/tsl";

import { BREAK_UP_PARTS, BREAK_UP_PICTURE, breaksUp, patchTurn } from "./breakUp.ts";
import type { LibraryFunction } from "./codeLibrary.ts";
import { codeMapForShader, codeMapInputs, codeMapReturnsFloat } from "./codeMap.ts";
import { codeMapState } from "./codeMapCheck.ts";
import { isBitmap, placeRows } from "./mapPlace.ts";
import { aimProjectorDepth, type ProjectorDepth, projectorDepth, seenByProjector } from "./projectorDepth.ts";
import { RAMP_TYPES, rampFlags, setting, specOf } from "./specs.ts";

/** The scene's time in seconds, for code maps: the app sets it from the timeline (frame over rate), so a sequence animates. */
export const sceneTime = uniform(0);

/** A colour node (vec3); scalar slots take its luminance. */
// TSL's node types are generic over their kind; one loose type keeps the chain simple to write.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ColorNode = any;

/** Maps three draws as ordinary textures; any other in a material makes it a node material. */
export const TEXTURE_MAPS = new Set(["bitmap", "checker", "noise", "gradient"]);

/**
 * Whether a map reads space rather than the UVs: a Noise in Object XYZ or World XYZ, a Gradient planar from the object's or
 * the world's X and Y. Drawn by its node, never as an image.
 */
export const throughSpace = (map: { type: string; params: Record<string, unknown> }): boolean =>
  (map.type === "noise" && (map.params.coords === "Object XYZ" || map.params.coords === "World XYZ")) || (map.type === "gradient" && String(map.params.coords ?? "").startsWith("Planar"));
/** Whether three draws a map as an ordinary texture (an image or a baked tile): not a Noise through space, nor a Bitmap with Break Up Tiling. */
export const isTextureMap = (map: { type: string; params: Record<string, unknown> }): boolean => TEXTURE_MAPS.has(map.type) && !throughSpace(map) && !breaksUp(map);

// Max's 3D maps through space and its 2D ones planar, each a port of boa-ray's own GPU code for V-Ray's texture
// (boa-ray-gpu kernel.wgsl), so the views and boa-ray draw the same pattern in the same place.
//
// Noise, as V-Ray's TexNoiseMax (the kernel's `perlin`, the same hash and gradients, scaled by its NOISE_SPREAD 0.75): one level for Regular, Levels of them for Fractal, each twice as fine at half the weight,
// from the middle grey; Turbulence sums the levels' distances from the middle, from nothing. Then Low and High stretch it.
const noiseLattice = wgslFn(`
fn maxNoiseLattice(x: i32, y: i32, z: i32, d: vec3<f32>) -> f32 {
  var h = bitcast<u32>(x) * 0x8DA6B343u + bitcast<u32>(y) * 0xD8163841u + bitcast<u32>(z) * 0xCB1AB31Fu;
  h ^= h >> 15u;
  h *= 0x2C1B3C6Du;
  h ^= h >> 12u;
  var uv: vec2<f32>;
  switch (h & 3u) {
    case 0u: { uv = d.xy; }
    case 1u: { uv = d.yz; }
    case 2u: { uv = d.zx; }
    default: { uv = d.xz; }
  }
  return 0.70710678 * (select(uv.x, -uv.x, (h & 4u) != 0u) + select(uv.y, -uv.y, (h & 8u) != 0u));
}`);
const noisePerlin = wgslFn(
  `
fn maxNoisePerlin(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let d = p - i;
  let x = i32(i.x);
  let y = i32(i.y);
  let z = i32(i.z);
  let f = d * d * d * (d * (d * 6.0 - 15.0) + 10.0);
  let c000 = maxNoiseLattice(x, y, z, d);
  let c100 = maxNoiseLattice(x + 1, y, z, d - vec3<f32>(1.0, 0.0, 0.0));
  let c010 = maxNoiseLattice(x, y + 1, z, d - vec3<f32>(0.0, 1.0, 0.0));
  let c110 = maxNoiseLattice(x + 1, y + 1, z, d - vec3<f32>(1.0, 1.0, 0.0));
  let c001 = maxNoiseLattice(x, y, z + 1, d - vec3<f32>(0.0, 0.0, 1.0));
  let c101 = maxNoiseLattice(x + 1, y, z + 1, d - vec3<f32>(1.0, 0.0, 1.0));
  let c011 = maxNoiseLattice(x, y + 1, z + 1, d - vec3<f32>(0.0, 1.0, 1.0));
  let c111 = maxNoiseLattice(x + 1, y + 1, z + 1, d - vec3<f32>(1.0));
  let a = mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y);
  let b = mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y);
  return mix(a, b, f.z);
}`,
  // The callable stands for its function node (three's proxy), which is what an include is.
  [noiseLattice as never],
);
const maxNoise = wgslFn(
  `
fn maxNoise(p: vec3<f32>, levels: f32, turbulence: f32, low: f32, high: f32) -> f32 {
  var q = p;
  var sum = 0.0;
  var amp = 1.0;
  var left = max(levels, 1.0);
  for (var k = 0; k < 16 && left > 0.0; k++) {
    let n = maxNoisePerlin(q) * 0.75;
    sum += select(n, abs(n), turbulence > 0.5) * amp * min(left, 1.0);
    q *= 2.0;
    amp *= 0.5;
    left -= 1.0;
  }
  let v = select(clamp(0.5 * (sum + 1.0), 0.0, 1.0), clamp(sum, 0.0, 1.0), turbulence > 0.5);
  return clamp((v - low) / max(high - low, 1e-6), 0.0, 1.0);
}`,
  [noisePerlin as never],
);

// Smoke, as V-Ray's TexSmoke: the Noise's levels' distances from the middle, times 1.3 (boa-ray's SMOKE_GAIN), raised to
// Exponent.
const maxSmoke = wgslFn(
  `
fn maxSmoke(p: vec3<f32>, iterations: f32, exponent: f32) -> f32 {
  var q = p;
  var sum = 0.0;
  var amp = 1.0;
  var left = max(iterations, 1.0);
  for (var k = 0; k < 16 && left > 0.0; k++) {
    sum += abs(maxNoisePerlin(q) * 0.75) * amp * min(left, 1.0);
    q *= 2.0;
    amp *= 0.5;
    left -= 1.0;
  }
  return pow(clamp(sum * 1.3, 0.0, 1.0), max(exponent, 1e-3));
}`,
  [noisePerlin as never],
);

// Cellular, as V-Ray's TexCellular: two centres at random in each unit cube (boa-ray's `cell_hash`); Circular shades by the
// squared distance to the nearest over (1.519 × Spread)², Chips by 1 − (F2² − F1²) / (1.296 × Spread²). Fractal adds its
// Iterations, each twice as fine, falling by 0.5^(1 − Roughness). Where it stands then picks the colour by the thresholds.
const cellHash = wgslFn(`
fn maxCellHash(x: i32, y: i32, z: i32, k: u32) -> f32 {
  var h = bitcast<u32>(x) * 0x8DA6B343u + bitcast<u32>(y) * 0xD8163841u + bitcast<u32>(z) * 0xCB1AB31Fu + k * 0x9E3779B1u;
  h ^= h >> 15u;
  h *= 0x2C1B3C6Du;
  h ^= h >> 12u;
  h *= 0x297A2D39u;
  h ^= h >> 15u;
  return f32(h) / 4294967295.0;
}`);
const cellOne = wgslFn(
  `
fn maxCellOne(p: vec3<f32>, spread: f32, chips: f32) -> f32 {
  let base = floor(p);
  var f1 = 3.4e38;
  var f2 = 3.4e38;
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let x = i32(base.x) + dx;
        let y = i32(base.y) + dy;
        let z = i32(base.z) + dz;
        for (var k = 0u; k < 2u; k++) {
          let q = vec3<f32>(f32(x), f32(y), f32(z)) + vec3<f32>(maxCellHash(x, y, z, 3u * k), maxCellHash(x, y, z, 3u * k + 1u), maxCellHash(x, y, z, 3u * k + 2u));
          let e = p - q;
          let d = dot(e, e);
          if (d < f1) {
            f2 = f1;
            f1 = d;
          } else if (d < f2) {
            f2 = d;
          }
        }
      }
    }
  }
  let s2 = max(spread * spread, 1e-8);
  return select(f1 / (1.519 * 1.519 * s2), 1.0 - (f2 - f1) / (1.296 * s2), chips > 0.5);
}`,
  [cellHash as never],
);
const maxCellular = wgslFn(
  `
fn maxCellular(p: vec3<f32>, spread: f32, chips: f32, levels: f32, roughness: f32) -> f32 {
  if (levels <= 0.0) {
    return maxCellOne(p, spread, chips);
  }
  var sum = 0.0;
  var amp = 1.0;
  var left = max(levels, 1.0);
  var q = p;
  let fall = pow(0.5, 1.0 - clamp(roughness, 0.0, 1.0));
  for (var k = 0; k < 8 && left > 0.0; k++) {
    sum += maxCellOne(q + vec3<f32>(17.3 * f32(k)), spread, chips) * amp * min(left, 1.0);
    q *= 2.0;
    amp *= fall;
    left -= 1.0;
  }
  return sum;
}`,
  [cellOne as never],
);

// A 2D map's place planar from space, repeating outside 0..1 as V-Ray's planar world mapping wraps (boa-ray's `tile`).
const planarTile = wgslFn(`
fn maxPlanarTile(q: vec2<f32>) -> vec2<f32> {
  var p = q;
  if (p.x < 0.0 || p.x > 1.0) {
    p.x -= floor(p.x);
  }
  if (p.y < 0.0 || p.y > 1.0) {
    p.y -= floor(p.y);
  }
  return p;
}`);

// Where a point stands along a Gradient Ramp of a shape, by V-Ray's gradient_type (boa-ray's `ramp_place`): Lighting, Mapped and Normal read as Linear, as boa-ray reads them.
const rampPlace = wgslFn(`
fn maxRampPlace(q: vec2<f32>, shape: f32) -> f32 {
  let u = q.x;
  let v = q.y;
  let dx = u - 0.5;
  let dy = v - 0.5;
  var t = u;
  switch (u32(shape)) {
    case 0u: { t = u * u; }
    case 1u: { t = 2.0 * max(abs(dx), abs(dy)); }
    case 2u: { t = 1.41421356 * abs(u - v); }
    case 7u: { t = min(u / max(v, 1e-6), v / max(u, 1e-6)); }
    case 8u: { t = 2.0 * sqrt(dx * dx + dy * dy); }
    case 9u: { t = fract(atan2(-dx, dy) / 6.28318531 + 1.0); }
    case 10u: { t = atan2(u, v) / 1.57079633; }
    case 11u: { t = 1.0 - 2.0 * min(abs(dx), abs(dy)); }
    default: {}
  }
  return clamp(t, 0.0, 1.0);
}`);

// A Bitmap with Break Up Tiling, in its patches (breakUp.ts).
const brokenPicture = wgslFn(BREAK_UP_PICTURE, BREAK_UP_PARTS.map((part) => wgsl(part)) as never);

/** Three's world and directions (Y up) on Max's axes (Z up). */
const toMax = (v: ColorNode): ColorNode => vec3(v.x, v.z.negate(), v.y);

// Code maps: each function one node however many maps hold it, each of the library's functions one include, so a shader
// has it once (three writes a node once per shader).
const libraryNodes = new Map<string, ColorNode>();
const libraryNode = (f: LibraryFunction): ColorNode => {
  let node = libraryNodes.get(f.name);
  if (!node) libraryNodes.set(f.name, (node = wgsl(f.source)));
  return node;
};
// By the text as written, and by what is left of it for the shader: two that differ in a comment are one function, whose
// names a shader may have only once.
const codeFunctions = new Map<string, ColorNode>();
const codeFunctionsDrawn = new Map<string, ColorNode>();
function codeFunction(code: string): ColorNode {
  let fn = codeFunctions.get(code);
  if (!fn) {
    const drawn = codeMapForShader(code);
    fn = codeFunctionsDrawn.get(drawn.code) ?? wgslFn(drawn.code, [...(drawn.turns ? [wgsl(`var<private> ${drawn.turns}: i32;`)] : []), ...drawn.library.map(libraryNode)] as never);
    // Every keystroke in an editor is another text: the oldest go.
    for (const kept of [codeFunctions, codeFunctionsDrawn]) if (kept.size >= 200) kept.delete(kept.keys().next().value!);
    codeFunctions.set(code, fn);
    codeFunctionsDrawn.set(drawn.code, fn);
  }
  return fn;
}

/** The function each code map last drew with. */
const lastDrawn = new Map<Id, string>();
/** The function a code map draws with now, or undefined for a flat colour (none of its versions worked). */
export const codeMapDrawn = (id: Id): string | undefined => lastDrawn.get(id);
/**
 * What a code map draws with: its function once the compiler has passed it; until then, or when it fails, the last one
 * that worked. With none, a flat colour: grey while it is read, magenta for a mistake (codeMapState says which).
 */
function codeDrawn(id: Id, code: string): string | { flat: [number, number, number] } {
  const state = codeMapState(code);
  if (state === "ready") {
    lastDrawn.set(id, code);
    return code;
  }
  return lastDrawn.get(id) ?? { flat: state === "checking" ? [0.5, 0.5, 0.5] : [1, 0, 1] };
}

const num = (v: string | number) => (typeof v === "number" ? v : Number(v) || 0);
const hex = (v: string | number) => new THREE.Color(typeof v === "string" ? v : "#808080");
const rgb = (v: string | number) => {
  const c = hex(v);
  return vec3(c.r, c.g, c.b);
};

/**
 * A colour setting's value: `#rrggbb`, or its linear numbers `r, g, b` where hex can't hold it (a MaterialX colour
 * above 1, kept as it came, mtlxImport.ts).
 */
export function colorOf(v: unknown, fallback = "#808080"): THREE.Color {
  if (typeof v === "string" && !v.startsWith("#")) {
    const n = v.split(",").map((x) => Number(x.trim()));
    if (n.length === 3 && n.every(Number.isFinite)) return new THREE.Color().setRGB(n[0]!, n[1]!, n[2]!, THREE.LinearSRGBColorSpace);
  }
  return new THREE.Color(typeof v === "string" && v.startsWith("#") ? v : fallback);
}

/** The value one of a Code Map's inputs has now, where no map is wired into it, as every renderer takes it: linear, a number three times. */
export function codeInputLinear(map: MapRecord, input: CodeInput): [number, number, number] {
  const value = codeInputValue(map.params, input);
  return typeof value === "number" ? [value, value, value] : (colorOf(value).toArray() as [number, number, number]);
}
/** The same for a uniform: given to the map's shader from beside it, never written into its text. */
function codeValue(map: MapRecord, input: CodeInput): THREE.Vector3 | number {
  const value = codeInputLinear(map, input);
  return input.kind === "number" ? value[0] : new THREE.Vector3(...value);
}
/**
 * The uniforms a material's Code Maps read their own values from, by map and name. Materials whose code is the same are one shader
 * whatever their values are, and a value changed (`giveCodeValues`) makes none.
 */
export type CodeValues = Map<string, { map: Id; name: string; code: string; node: ColorNode }>;
/** The document's values into a material's uniforms. */
export function giveCodeValues(doc: SceneDocument, values: CodeValues): void {
  for (const { map, name, code, node } of values.values()) {
    const record = doc.maps?.[map];
    // By the function it is drawn with: an earlier version's, while the one written doesn't work.
    const input = record && codeInputs(record.params, code).find((i) => i.name === name);
    if (input) node.value = codeValue(record, input);
  }
}
/** A map as far as a material's nodes depend on it: of a Code Map's settings, its function alone. */
export function mapWithoutValues(map: MapRecord): MapRecord {
  if (map.type !== "code") return map;
  return { ...map, params: { code: codeText(map.params) } };
}

export interface NodeContext {
  doc: SceneDocument;
  /** Where the uniforms of the Code Maps' own values are kept, for them to be changed in place. */
  values?: CodeValues;
  /** A map's image as a texture (build.ts), for Bitmap and VRayBitmap. */
  textureOf(id: Id, colorData: boolean): THREE.Texture | null;
  /** The maps read a pixel to the right ("x") or below ("y") of the point drawn: how a height's slope is found (`bumpNode`). */
  beside?: "x" | "y";
  /** Every point seen straight on, for a picture kept without an eye (a baked texture): a Falloff at its facing end. */
  facing?: boolean;
}

/**
 * Each Camera Map Per Pixel's projector, by map id: the camera it names and the uniforms its node reads, which the app
 * keeps current as the camera moves (`updateCameraMaps`), and the texture whose shape is the frame's.
 */
export interface CameraProjector {
  camera: string;
  texture: THREE.Texture;
  /** The map it was last built from: the open document's, or a placed scene's. */
  map: MapRecord;
  viewProjection: ColorNode;
  eye: ColorNode;
  ready: ColorNode;
  /**
   * What the camera sees first, which the app draws before the views do (`drawProjectorDepth`); empty, it hides nothing. Made when
   * ZBuffer Mask is first on and kept, since a material made while it was on may come back (an undo) without being made again.
   */
  depth: ProjectorDepth | null;
}
export const cameraProjectors = new Map<Id, CameraProjector>();

/**
 * Each Camera Map Per Pixel's camera into its uniforms: `cameraOf` gives a camera's world matrix (it looks down its −Z,
 * as three's do) and horizontal FOV across its frame (Max's), by the name or id the map holds; the frame takes the
 * texture's shape. `masked` says whether a map's ZBuffer Mask is on, so whether its depth is to be drawn (never, without it).
 * Returns whether any changed, for a redraw.
 */
export function updateCameraMaps(cameraOf: (ref: string) => { matrixWorld: THREE.Matrix4; fov: number } | null, masked: (id: Id, map: MapRecord) => boolean = () => false): boolean {
  let changed = false;
  const camera = new THREE.PerspectiveCamera();
  for (const [id, projector] of cameraProjectors) {
    const found = projector.camera ? cameraOf(projector.camera) : null;
    const image = projector.texture.image as { width?: number; height?: number } | undefined;
    if (!found || !image?.width || !image.height) {
      if (projector.depth) aimProjectorDepth(projector.depth, null);
      if (projector.ready.value !== 0) {
        projector.ready.value = 0;
        changed = true;
      }
      continue;
    }
    const aspect = image.width / image.height;
    found.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale.set(1, 1, 1));
    camera.scale.set(1, 1, 1);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(found.fov) / 2) / aspect));
    camera.aspect = aspect;
    camera.near = 0.01;
    camera.far = 1e6;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    if (projector.depth) aimProjectorDepth(projector.depth, masked(id, projector.map) ? camera : null);
    const next = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!next.equals(projector.viewProjection.value) || projector.ready.value !== 1) {
      projector.viewProjection.value.copy(next);
      projector.eye.value.copy(camera.position);
      projector.ready.value = 1;
      changed = true;
    }
  }
  return changed;
}

/** Each map's node once per material built, however many wires reach it (TSL nodes may be used more than once). */
const built = new WeakMap<NodeContext, Map<string, ColorNode | null>>();

/** A map wired by its id, as a colour node; null for none (or a loop). `slopes`: read as a normal map, whose slopes turn with its picture's patches. */
export function mapNode(ctx: NodeContext, id: Id | undefined, colorData: boolean, depth = 0, slopes = false): ColorNode | null {
  if (!id) return null;
  let made = built.get(ctx);
  if (!made) built.set(ctx, (made = new Map()));
  // A map with no image under it is one node for a colour and a number alike, so a pattern three slots read is worked out once.
  const under = mapsUnder(ctx.doc, { map: id });
  const images = under.some((m) => isTextureMap(m) || isBitmap(m) || m.type === "cameraMap");
  const key = `${id}|${slopes && under.some(breaksUp) ? "n" : images && colorData ? 1 : 0}`;
  if (made.has(key)) return made.get(key)!;
  const node = buildMapNode(ctx, id, colorData, depth, slopes);
  made.set(key, node);
  return node;
}

function buildMapNode(ctx: NodeContext, id: Id | undefined, colorData: boolean, depth: number, slopes: boolean): ColorNode | null {
  const map: MapRecord | undefined = id ? ctx.doc.maps?.[id] : undefined;
  if (!map || depth > 24) return null;
  const spec = specOf(map.type);
  const p = (name: string) => setting(map.params, spec, name);
  /** A setting with a slot: the map wired into it, else its own colour (or number, as a grey). */
  const input = (name: string): ColorNode => {
    const wired = mapNode(ctx, map.maps[name], colorData, depth + 1, slopes);
    if (wired) return wired;
    const value = p(name);
    return typeof value === "string" && value.startsWith("#") ? rgb(value) : vec3(num(value));
  };
  // What the surface gives a map at the point drawn, or a pixel beside it (NodeContext.beside).
  const here = (value: ColorNode): ColorNode => (ctx.beside ? value.add(ctx.beside === "x" ? dFdx(value) : dFdy(value)) : value);
  const uvs = (channel = 0): ColorNode => here(uv(channel));
  const local = (): ColorNode => here(positionLocal);
  const world = (): ColorNode => here(positionWorld);
  const scalarInput = (name: string, scale = 1): ColorNode => {
    const wired = mapNode(ctx, map.maps[name], false, depth + 1);
    return wired ? luminance(wired) : float(num(p(name)) * scale);
  };
  /** One of a Code Map's own inputs: the map wired into it, else its uniform, one for each material however many slots read it. */
  const codeInput = (code: string, input: CodeInput, isWired: boolean): ColorNode => {
    const { name, kind } = input;
    if (isWired) {
      const wired = mapNode(ctx, map.maps[name], kind === "color" && colorData, depth + 1, kind === "color" && slopes);
      if (wired) return kind === "color" ? wired : luminance(wired);
    }
    const key = `${map.id}|${name}`;
    const own = ctx.values?.get(key) ?? { map: map.id, name, code, node: uniform(codeValue(map, input) as never) as ColorNode };
    ctx.values?.set(key, own);
    return own.node;
  };
  // As Max places a map, tiled about the middle (mapPlace.ts); a bitmap's W Angle turns it, by the rule's own rows.
  // A bitmap's Map Channel (1 to 4 reach three: uv, uv1, uv2, uv3); every other map reads channel 1.
  const ownUvs = () => uvs(isBitmap(map) ? channelOf(map) : 0);
  const rows = (angle: number) => placeRows({ offset: [num(p("uOffset")), num(p("vOffset"))], tiling: [num(p("uTiling")) || 1, num(p("vTiling")) || 1], angle });
  const brokenAt = () => {
    const at = vec3(ownUvs(), 1);
    const [across, up] = rows(num(p("angle")));
    return vec2(dot(at, uniform(new THREE.Vector3(...across))), dot(at, uniform(new THREE.Vector3(...up))));
  };
  const tiled = () => {
    const half = vec2(0.5, 0.5);
    const at = ownUvs();
    const angle = isBitmap(map) ? num(p("angle")) : 0;
    if (angle) {
      const [across, up] = rows(angle);
      return vec2(dot(at, vec2(across[0], across[1])).add(across[2]), dot(at, vec2(up[0], up[1])).add(up[2]));
    }
    return at
      .sub(vec2(num(p("uOffset")), num(p("vOffset"))))
      .sub(half)
      .mul(vec2(num(p("uTiling")) || 1, num(p("vTiling")) || 1))
      .add(half);
  };
  // Space on Max's axes (Z up; three's world is Y up), in the scene's unit: World XYZ the world's, Object XYZ the object's
  // own; the offsets added before a size divides, as boa-ray reads V-Ray's UVW transform. On the UVs, a 3D map reads them.
  const maxWorld = (): ColorNode => toMax(world());
  const inSpace = (): ColorNode => {
    const coords = String(p("coords"));
    const at = coords === "World XYZ" ? maxWorld() : coords === "Object XYZ" ? local() : vec3(uvs().x, uvs().y, 0);
    return at.add(vec3(num(p("offsetX")), num(p("offsetY")), num(p("offsetZ"))));
  };
  // A 2D map's place: on the UVs, or planar from the object's or the world's X and Y, offset and tiled about the middle
  // as Max places a map, repeating.
  const planar = (): ColorNode => {
    const coords = String(p("coords"));
    if (!coords.startsWith("Planar")) return tiled();
    const at: ColorNode = coords === "Planar from World XYZ" ? maxWorld().xy : local().xy;
    const half = vec2(0.5, 0.5);
    return planarTile({ q: at.sub(vec2(num(p("uOffset")), num(p("vOffset")))).sub(half).mul(vec2(num(p("uTiling")), num(p("vTiling")))).add(half) });
  };
  switch (map.type) {
    case "bitmap":
    case "vrayBitmap": {
      const t = ctx.textureOf(map.id, colorData);
      if (!t) return vec3(0.5);
      if (!breaksUp(map)) return texture(t, tiled()).rgb;
      // Its numbers as uniforms, so a spinner's drag draws with the shader there is.
      const at = brokenAt();
      const picture = texture(t);
      return brokenPicture({ picture, picture_sampler: sampler(picture), at, dx: dFdx(at), dy: dFdy(at), turn: uniform(THREE.MathUtils.degToRad(patchTurn(map))), slopes: float(slopes ? 1 : 0) });
    }
    case "cameraMap": {
      const outside = input("outside");
      const t = map.maps.texture ? ctx.textureOf(map.maps.texture, colorData) : null;
      if (!t) return outside;
      let projector = cameraProjectors.get(map.id);
      if (!projector) cameraProjectors.set(map.id, (projector = { camera: "", texture: t, map, viewProjection: uniform(new THREE.Matrix4()), eye: uniform(new THREE.Vector3()), ready: uniform(0), depth: null }));
      projector.camera = String(p("camera") ?? "");
      projector.texture = t;
      projector.map = map;
      // Where this point falls in the camera's frame: through its view and lens, then 0 to 1 across the image.
      const clip = projector.viewProjection.mul(vec4(positionWorld, 1));
      const at = clip.xy.div(clip.w).mul(0.5).add(0.5);
      const inFrame = at.x.greaterThanEqual(0).and(at.x.lessThanEqual(1)).and(at.y.greaterThanEqual(0)).and(at.y.lessThanEqual(1)).and(clip.w.greaterThan(0));
      const toEye = projector.eye.sub(positionWorld).normalize();
      const facing = dot(normalWorld, toEye).greaterThanEqual(Math.cos(THREE.MathUtils.degToRad(Math.min(90, Math.max(0, num(p("angleThreshold")))))));
      const taken = inFrame.and(facing).and(projector.ready.greaterThan(0.5));
      if (!num(p("useZBuffer"))) {
        // A masked Camera Map under Outside is worked out for every point too, for its slopes (below).
        const chained = mapsUnder(ctx.doc, map.maps).some((m) => m.type === "cameraMap" && !!Number(m.params.useZBuffer));
        return chained ? mix(outside, texture(t, at).rgb, select(taken, float(1), float(0))) : select(taken, texture(t, at).rgb, outside);
      }
      projector.depth ??= projectorDepth();
      // Worked out for every point, not under the condition: its slopes mean nothing where a neighbouring pixel skips them.
      const seen: ColorNode = seenByProjector(projector.depth, Math.max(1e-3, num(p("zFudge"))));
      return mix(outside, texture(t, at).rgb, seen.mul(select(taken, float(1), float(0))));
    }
    case "code": {
      const code = codeDrawn(map.id, String(p("code") ?? ""));
      if (typeof code !== "string") return vec3(...code.flat);
      const inputs = codeInputs(map.params, code);
      const wires = codeWires(map.maps, inputs).read;
      const values: Record<string, () => ColorNode> = {
        uv: uvs,
        p: local,
        wp: maxWorld,
        n: () => here(toMax(normalWorldGeometry)),
        px: () => max(length(dFdx(positionLocal)), length(dFdy(positionLocal))),
        time: () => sceneTime,
        ...Object.fromEntries(inputs.map((input) => [input.name, () => codeInput(code, input, wires.includes(input))])),
      };
      const result: ColorNode = codeFunction(code)(Object.fromEntries(codeMapInputs(code).map((name) => [name, values[name]!()])));
      return codeMapReturnsFloat(code) ? vec3(result) : result;
    }
    case "checker": {
      const c = mod(floor(uvs().x.mul(2 * (num(p("uTiling")) || 1))).add(floor(uvs().y.mul(2 * (num(p("vTiling")) || 1)))), 2);
      return mix(input("color1"), input("color2"), c);
    }
    case "noise": {
      // On the UVs: the tile build.ts bakes, placed as a texture is.
      if (!throughSpace(map)) {
        const t = ctx.textureOf(map.id, colorData);
        return t ? texture(t, tiled()).rgb : mix(input("color1"), input("color2"), 0.5);
      }
      // Through space, its size in the scene's unit: Object XYZ in the object's own space, World XYZ in the world's, both
      // on Max's axes (Z up; three's world is Y up), the offset added before the size divides, as boa-ray reads V-Ray's.
      const at = map.params.coords === "World XYZ" ? maxWorld() : local();
      const q = at.add(vec3(num(p("offsetX")), num(p("offsetY")), num(p("offsetZ")))).div(Math.max(num(p("size")), 1e-6)).add(vec3(num(p("phase"))));
      const type = String(p("noiseType"));
      const n: ColorNode = maxNoise({ p: q, levels: float(type === "Regular" ? 1 : Math.max(1, num(p("levels")))), turbulence: float(type === "Turbulence" ? 1 : 0), low: float(num(p("low"))), high: float(num(p("high"))) });
      return mix(input("color1"), input("color2"), n);
    }
    case "gradient": {
      // Planar, as boa-ray draws V-Ray's TexGradient: Color #3 at v = 0, #2 at its position, #1 at 1; radial outward.
      if (throughSpace(map)) {
        const q = planar();
        const t = clamp(p("gradientType") === "Radial" ? float(1).sub(q.sub(vec2(0.5, 0.5)).length().mul(2)) : q.y, 0, 1);
        const m = Math.min(1 - 1e-4, Math.max(1e-4, num(p("center"))));
        return select(t.lessThan(m), mix(input("color3"), input("color2"), t.div(m)), mix(input("color2"), input("color1"), t.sub(m).div(1 - m)));
      }
      const t = map.params.gradientType === "Radial" ? clamp(uvs().sub(0.5).length().mul(2), 0, 1) : uvs().y;
      const c = Math.min(0.999, Math.max(0.001, num(p("center"))));
      const low = mix(input("color1"), input("color2"), clamp(t.div(c), 0, 1));
      const high = mix(input("color2"), input("color3"), clamp(t.sub(c).div(1 - c), 0, 1));
      return mix(low, high, clamp(t.sub(c).mul(1e4), 0, 1));
    }
    case "falloff": {
      const signed: ColorNode = ctx.facing ? float(1) : dot(normalView, positionViewDirection);
      const facing = abs(signed);
      const type = String(p("type"));
      let t: ColorNode;
      // Towards / Away: the front colour facing the eye, the side colour facing away, half way at grazing.
      if (type === "Towards / Away") t = signed.oneMinus().mul(0.5);
      else if (type === "Fresnel") {
        const ior = Math.max(1, num(p("ior")));
        const r0 = ((ior - 1) / (ior + 1)) ** 2;
        t = float(r0).add(float(1 - r0).mul(pow(facing.oneMinus(), 5)));
      } else t = facing.oneMinus();
      return mix(input("color1"), input("color2"), clamp(t, 0, 1));
    }
    case "mix":
      return mix(input("color1"), input("color2"), clamp(map.maps.mixAmount ? scalarInput("mixAmount") : float(num(p("mixAmount")) / 100), 0, 1));
    case "colorCorrection": {
      let c: ColorNode = input("color");
      if (num(p("hueShift"))) c = hue(c, (num(p("hueShift")) * Math.PI) / 180);
      if (num(p("saturation"))) c = saturation(c, 1 + num(p("saturation")) / 100);
      c = c.add(num(p("brightness")) / 100);
      const k = 1 + num(p("contrast")) / 100;
      return c.sub(0.5).mul(k).add(0.5);
    }
    case "output": {
      let c: ColorNode = mapNode(ctx, map.maps.map1, colorData, depth + 1, slopes) ?? vec3(0);
      if (map.params.invert === true || map.params.invert === 1) c = c.oneMinus();
      return c.mul(num(p("rgbLevel"))).add(num(p("rgbOffset"))).mul(num(p("outputAmount")));
    }
    case "rgbTint": {
      const c: ColorNode = mapNode(ctx, map.maps.map1, colorData, depth + 1, slopes) ?? vec3(0.5);
      return rgb(p("red")).mul(c.x).add(rgb(p("green")).mul(c.y)).add(rgb(p("blue")).mul(c.z));
    }
    case "cellular": {
      // The cell's colour up to Low, the first division colour at Mid, the second from High (V-Ray's centre, edge and
      // background).
      const c: ColorNode = maxCellular({
        p: inSpace().div(Math.max(num(p("size")), 1e-6)),
        spread: float(num(p("spread"))),
        chips: float(p("type") === "Chips" ? 1 : 0),
        levels: float(num(p("fractal")) ? num(p("iterations")) : 0),
        roughness: float(num(p("roughness"))),
      });
      const low = num(p("low")), mid = num(p("mid")), high = num(p("high"));
      const [x, y, z] = [input("cellColor"), input("divColor1"), input("divColor2")];
      const toEdge = mix(x, y, clamp(c.sub(low).div(Math.max(mid - low, 1e-6)), 0, 1));
      const toBack = mix(y, z, clamp(c.sub(mid).div(Math.max(high - mid, 1e-6)), 0, 1));
      return select(c.lessThanEqual(low), x, select(c.lessThanEqual(mid), toEdge, select(c.lessThanEqual(high), toBack, z)));
    }
    case "smoke": {
      const q = inSpace().div(Math.max(num(p("size")), 1e-6)).add(vec3(num(p("phase"))));
      const t: ColorNode = maxSmoke({ p: q, iterations: float(num(p("iterations"))), exponent: float(num(p("exponent"))) });
      return mix(input("color1"), input("color2"), t);
    }
    case "gradientRamp": {
      // The flags by place; from each to the next as the Interpolation goes (Solid holds, Ease In Out eases, the rest
      // straight, as boa-ray reads V-Ray's), the first's colour before it and the last's after.
      const flags = Array.from({ length: rampFlags(map.params) }, (_, k) => ({ at: num(p(`flag${k + 1}Pos`)) / 100, colour: input(`flag${k + 1}Color`) })).sort((a, b) => a.at - b.at);
      const shape = RAMP_TYPES.indexOf(String(p("gradientType")) as (typeof RAMP_TYPES)[number]);
      const t: ColorNode = rampPlace({ q: planar(), shape: float(shape < 0 ? 4 : shape) });
      const way = String(p("interpolation"));
      let out: ColorNode = flags[0]!.colour;
      flags.forEach((flag, k) => {
        const next = flags[k + 1];
        let along: ColorNode = flag.colour;
        if (next) {
          let f: ColorNode = clamp(t.sub(flag.at).div(Math.max(next.at - flag.at, 1e-6)), 0, 1);
          if (way === "Solid") f = float(0);
          else if (way === "Ease In Out") f = f.mul(f).mul(f.mul(-2).add(3));
          along = mix(flag.colour, next.colour, f);
        }
        out = select(t.greaterThanEqual(flag.at), along, out);
      });
      return out;
    }
    case "normalBump":
    case "vrayNormalMap":
      // As a colour, its normal map's (a material's bump slot reads it as a normal: `normalOf`).
      return mapNode(ctx, map.maps.normal_map, false, depth + 1, true) ?? vec3(0.5, 0.5, 1);
    case "vertexColor":
      return vertexColor();
    case "vrayColor":
      return rgb(p("color")).mul(num(p("rgb_multiplier")));
    case "vrayDirt":
      // The views trace no occlusion: what is unoccluded.
      return input("unoccluded_color");
    case "vrayUserColor":
      return String(p("attribute_name")) ? attribute(String(p("attribute_name")), "vec3") : rgb(p("default_color"));
    case "vrayUserScalar":
      return String(p("attribute_name")) ? vec3(attribute(String(p("attribute_name")), "float")) : vec3(num(p("default_value")));
    case "geompropvalue": {
      const low = num(p("low")), high = num(p("high"));
      const t = clamp(here(attribute(String(p("geomprop")) || "color", "float")).sub(low).div(high - low || 1), 0, 1);
      return mix(rgb(p("color1")), rgb(p("color2")), t);
    }
  }
  return null;
}

/** A bump slot's map as a normal (Normal Bump, VRayNormalMap), or null when it is a height map. */
export function normalOf(ctx: NodeContext, id: Id | undefined, scale: number): ColorNode | null {
  const map = id ? ctx.doc.maps?.[id] : undefined;
  if (!map || (map.type !== "normalBump" && map.type !== "vrayNormalMap")) return null;
  const colour = mapNode(ctx, id, false);
  const k = num(setting(map.params, specOf(map.type), map.type === "normalBump" ? "mult_spin" : "normal_map_multiplier")) * scale;
  const picture = map.maps.normal_map ? ctx.doc.maps?.[map.maps.normal_map] : undefined;
  const channel = picture && isBitmap(picture) ? channelOf(picture) : 0;
  // three's normal map node: tangent space, its strength a vec2.
  return channel ? normalAlong(colour, k, channel) : normalMap(colour, vec2(k, k));
}

/** The UV set a Bitmap reads, counted from 0: its Map Channel, 1 to 4 (three has uv, uv1, uv2, uv3). */
export const channelOf = (map: MapRecord): number => Math.min(4, Math.max(1, Math.round(num(setting(map.params, specOf(map.type), "mapChannel")) || 1))) - 1;

/**
 * A normal map on another UV set than the first. three takes a normal map's directions from the first set's UVs (or the geometry's
 * tangents, made along them) whatever set the image lies on, so a map baked on channel 2 leaned the way channel 1 runs. Here they are
 * its own set's, worked out as three.js does without tangents (its TangentUtils.js, MIT).
 */
export function normalAlong(colour: ColorNode, strength: number | ColorNode, channel: number): ColorNode {
  const at: ColorNode = uv(channel);
  const [q0, q1]: ColorNode[] = [dFdx(positionView), dFdy(positionView)];
  const [st0, st1]: ColorNode[] = [dFdx(at), dFdy(at)];
  const [a, b]: ColorNode[] = [cross(q1, normalView), cross(normalView, q0)];
  const t = a.mul(st0.x).add(b.mul(st1.x));
  const up = a.mul(st0.y).add(b.mul(st1.y));
  const size = max(dot(t, t), dot(up, up));
  const k = select(size.greaterThan(0), inverseSqrt(size), 0).mul(faceDirection).mul(strength);
  const n: ColorNode = colour.mul(2).sub(1);
  return normalize(t.mul(k).mul(n.x).add(up.mul(k).mul(n.y)).add(normalView.mul(n.z)));
}

/**
 * A height in the bump slot as a normal: a code map, or maps with one under them (in the scene's unit, times `scale`), by
 * the surface gradient (Mikkelsen's), which needs no UVs. The height is worked out at the point and a pixel to each side of
 * it: the screen's own derivatives of a height step in squares of two pixels. A Bitmap with Break Up Tiling there is as strong as
 * the same one without, which three.js draws as its own bump map (its BumpMapNode.js, MIT): its red, along the surface's directions at unit length.
 */
export function bumpNode(ctx: NodeContext, id: Id | undefined, scale: number): ColorNode | null {
  const own = id ? ctx.doc.maps?.[id] : undefined;
  const picture = !!own && breaksUp(own);
  if (!id || normalOf(ctx, id, 1) || !(picture || mapsUnder(ctx.doc, { bump: id }).some((m) => m.type === "code"))) return null;
  return slopeOf(ctx, id, scale, picture);
}

/**
 * A bump slot's height itself, in the scene's unit times `scale`, and the normal of a surface that deep: what a bake writes out. A
 * picture is read as deep as its numbers say here, where the views draw it by the pixel (`bumpNode`). Null for a normal map, or none.
 */
export function heightOf(ctx: NodeContext, id: Id | undefined, scale: number): { height: ColorNode; normal: ColorNode } | null {
  if (!id || !ctx.doc.maps?.[id] || normalOf(ctx, id, 1) || !mapNode(ctx, id, false)) return null;
  return { height: heightIn(ctx, id, scale), normal: slopeOf(ctx, id, scale, false) };
}

/** A map read as a height: its brightness, or a picture's red, as three reads a bump map. */
function heightIn(ctx: NodeContext, id: Id, scale: number): ColorNode {
  const colour = mapNode(ctx, id, false) ?? vec3(0);
  return (isPicture(ctx.doc.maps![id]!) ? colour.x : luminance(colour)).mul(scale);
}
const isPicture = (map: MapRecord) => breaksUp(map) || (isTextureMap(map) && !Object.keys(map.maps).length);

/** The normal a height gives the surface; `byPixel`: as three's own bump map has it, along the surface's directions at unit length. */
function slopeOf(ctx: NodeContext, id: Id, scale: number, byPixel: boolean): ColorNode {
  const height = heightIn(ctx, id, scale);
  return leaning(heightIn({ ...ctx, beside: "x" }, id, scale).sub(height), heightIn({ ...ctx, beside: "y" }, id, scale).sub(height), byPixel);
}

/** The surface's normal where its height grows by `across` a pixel to the right and `down` a pixel below, in the scene's unit. */
export function leaning(across: ColorNode, down: ColorNode, byPixel = false): ColorNode {
  const sx = byPixel ? normalize(dFdx(positionView)) : dFdx(positionView);
  const sy = byPixel ? normalize(dFdy(positionView)) : dFdy(positionView);
  const r1 = cross(sy, normalView);
  const r2 = cross(normalView, sx);
  const det: ColorNode = byPixel ? dot(sx, r1).mul(faceDirection) : dot(sx, r1);
  return normalize(abs(det).mul(normalView).sub(sign(det).mul(r1.mul(across).add(r2.mul(down)))));
}

/** The wires a map reads: of a Code Map's, those of the inputs its function takes (it keeps others, `wiresKept`), the function being the one it draws with. */
function wiresRead(m: MapRecord): Record<string, Id> {
  if (m.type !== "code") return m.maps;
  const code = codeText(m.params), drawn = codeMapState(code) === "ready" ? code : (lastDrawn.get(m.id) ?? code);
  return Object.fromEntries(codeWires(m.maps, codeInputs(m.params, drawn)).read.map(({ name }) => [name, m.maps[name]!]));
}
/** Every map a material uses, through what they wire. */
export function mapsUnder(doc: SceneDocument, maps: Record<string, Id>, depth = 0, seen = new Set<Id>()): MapRecord[] {
  if (depth > 24) return [];
  // Each map once, however many wires reach it (a Mix wiring one child into both colours, many deep).
  return Object.values(maps).flatMap((wire) => {
    const id = wiredId(wire).id;
    const m = doc.maps?.[id];
    if (!m || seen.has(id)) return [];
    seen.add(id);
    return [m, ...mapsUnder(doc, wiresRead(m), depth + 1, seen)];
  });
}
