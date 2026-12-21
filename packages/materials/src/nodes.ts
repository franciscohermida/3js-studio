import { wiredId } from "@3js-studio/scene";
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
  dot,
  float,
  floor,
  hue,
  luminance,
  mix,
  mod,
  normalWorld,
  positionWorld,
  select,
  uniform,
  vec4,
  normalMap,
  normalView,
  positionLocal,
  positionViewDirection,
  pow,
  rotateUV,
  saturation,
  texture,
  uv,
  vec2,
  vec3,
  vertexColor,
  wgslFn,
} from "three/tsl";

import { codeMapProblem, codeMapReturnsFloat } from "./codeMap.ts";
import { RAMP_TYPES, rampFlags, setting, specOf } from "./specs.ts";

/** The scene's time in seconds, for code maps: the app sets it from the timeline (frame over rate), so a sequence animates. */
export const sceneTime = uniform(0);
/** Why each code map that can't be drawn can't, by map id: shown on its node and returned to agents. */
export const codeMapProblems = new Map<Id, string>();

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
/** Whether three draws a map as an ordinary texture (an image or a baked tile): not a Noise through space. */
export const isTextureMap = (map: { type: string; params: Record<string, unknown> }): boolean => TEXTURE_MAPS.has(map.type) && !throughSpace(map);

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

const num = (v: string | number) => (typeof v === "number" ? v : Number(v) || 0);
const hex = (v: string | number) => new THREE.Color(typeof v === "string" ? v : "#808080");
const rgb = (v: string | number) => {
  const c = hex(v);
  return vec3(c.r, c.g, c.b);
};

export interface NodeContext {
  doc: SceneDocument;
  /** A map's image as a texture (build.ts), for Bitmap and VRayBitmap. */
  textureOf(id: Id, colorData: boolean): THREE.Texture | null;
}

/**
 * Each Camera Map Per Pixel's projector, by map id: the camera it names and the uniforms its node reads, which the app
 * keeps current as the camera moves (`updateCameraMaps`), and the texture whose shape is the frame's.
 */
export interface CameraProjector {
  camera: string;
  texture: THREE.Texture;
  viewProjection: ColorNode;
  eye: ColorNode;
  ready: ColorNode;
}
export const cameraProjectors = new Map<Id, CameraProjector>();

/**
 * Each Camera Map Per Pixel's camera into its uniforms: `cameraOf` gives a camera's world matrix (it looks down its −Z,
 * as three's do) and horizontal FOV across its frame (Max's), by the name or id the map holds; the frame takes the
 * texture's shape. Returns whether any changed, for a redraw.
 */
export function updateCameraMaps(cameraOf: (ref: string) => { matrixWorld: THREE.Matrix4; fov: number } | null): boolean {
  let changed = false;
  const camera = new THREE.PerspectiveCamera();
  for (const projector of cameraProjectors.values()) {
    const found = projector.camera ? cameraOf(projector.camera) : null;
    const image = projector.texture.image as { width?: number; height?: number } | undefined;
    if (!found || !image?.width || !image.height) {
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

/** A map wired by its id, as a colour node; null for none (or a loop). */
export function mapNode(ctx: NodeContext, id: Id | undefined, colorData: boolean, depth = 0): ColorNode | null {
  if (!id) return null;
  let made = built.get(ctx);
  if (!made) built.set(ctx, (made = new Map()));
  const key = `${id}|${colorData ? 1 : 0}`;
  if (made.has(key)) return made.get(key)!;
  const node = buildMapNode(ctx, id, colorData, depth);
  made.set(key, node);
  return node;
}

function buildMapNode(ctx: NodeContext, id: Id | undefined, colorData: boolean, depth: number): ColorNode | null {
  const map: MapRecord | undefined = id ? ctx.doc.maps?.[id] : undefined;
  if (!map || depth > 24) return null;
  const spec = specOf(map.type);
  const p = (name: string) => setting(map.params, spec, name);
  /** A setting with a slot: the map wired into it, else its own colour (or number, as a grey). */
  const input = (name: string): ColorNode => {
    const wired = mapNode(ctx, map.maps[name], colorData, depth + 1);
    if (wired) return wired;
    const value = p(name);
    return typeof value === "string" && value.startsWith("#") ? rgb(value) : vec3(num(value));
  };
  const scalarInput = (name: string, scale = 1): ColorNode => {
    const wired = mapNode(ctx, map.maps[name], false, depth + 1);
    return wired ? luminance(wired) : float(num(p(name)) * scale);
  };
  // As Max places a map (measured in Max 2027, 2026-11-15): W Angle turns a bitmap about its middle, then
  // u' = (u − U Offset − 0.5) × U Tiling + 0.5, tiled about the middle.
  const tiled = (turned = false) => {
    const turn = turned ? THREE.MathUtils.degToRad(num(p("angle"))) : 0;
    const half = vec2(0.5, 0.5);
    // A bitmap's Map Channel (1 to 4 reach three: uv, uv1, uv2, uv3); every other map reads channel 1.
    const channel = map.type === "bitmap" || map.type === "vrayBitmap" ? Math.min(4, Math.max(1, Math.round(num(p("mapChannel")) || 1))) : 1;
    const at = uv(channel - 1);
    return (turn ? rotateUV(at, float(turn), half) : at)
      .sub(vec2(num(p("uOffset")), num(p("vOffset"))))
      .sub(half)
      .mul(vec2(num(p("uTiling")) || 1, num(p("vTiling")) || 1))
      .add(half);
  };
  // Space on Max's axes (Z up; three's world is Y up), in the scene's unit: World XYZ the world's, Object XYZ the object's
  // own; the offsets added before a size divides, as boa-ray reads V-Ray's UVW transform. On the UVs, a 3D map reads them.
  const maxWorld = (): ColorNode => vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
  const inSpace = (): ColorNode => {
    const coords = String(p("coords"));
    const at = coords === "World XYZ" ? maxWorld() : coords === "Object XYZ" ? positionLocal : vec3(uv().x, uv().y, 0);
    return at.add(vec3(num(p("offsetX")), num(p("offsetY")), num(p("offsetZ"))));
  };
  // A 2D map's place: on the UVs, or planar from the object's or the world's X and Y, offset and tiled about the middle
  // as Max places a map, repeating.
  const planar = (): ColorNode => {
    const coords = String(p("coords"));
    if (!coords.startsWith("Planar")) return tiled();
    const at: ColorNode = coords === "Planar from World XYZ" ? maxWorld().xy : positionLocal.xy;
    const half = vec2(0.5, 0.5);
    return planarTile({ q: at.sub(vec2(num(p("uOffset")), num(p("vOffset")))).sub(half).mul(vec2(num(p("uTiling")), num(p("vTiling")))).add(half) });
  };
  switch (map.type) {
    case "bitmap":
    case "vrayBitmap": {
      const t = ctx.textureOf(map.id, colorData);
      return t ? texture(t, tiled(true)).rgb : vec3(0.5);
    }
    case "cameraMap": {
      const outside = input("outside");
      const t = map.maps.texture ? ctx.textureOf(map.maps.texture, colorData) : null;
      if (!t) return outside;
      let projector = cameraProjectors.get(map.id);
      if (!projector) cameraProjectors.set(map.id, (projector = { camera: "", texture: t, viewProjection: uniform(new THREE.Matrix4()), eye: uniform(new THREE.Vector3()), ready: uniform(0) }));
      projector.camera = String(p("camera") ?? "");
      projector.texture = t;
      // Where this point falls in the camera's frame: through its view and lens, then 0 to 1 across the image.
      const clip = projector.viewProjection.mul(vec4(positionWorld, 1));
      const at = clip.xy.div(clip.w).mul(0.5).add(0.5);
      const inFrame = at.x.greaterThanEqual(0).and(at.x.lessThanEqual(1)).and(at.y.greaterThanEqual(0)).and(at.y.lessThanEqual(1)).and(clip.w.greaterThan(0));
      const toEye = projector.eye.sub(positionWorld).normalize();
      const facing = dot(normalWorld, toEye).greaterThanEqual(Math.cos(THREE.MathUtils.degToRad(Math.min(90, Math.max(0, num(p("angleThreshold")))))));
      return select(inFrame.and(facing).and(projector.ready.greaterThan(0.5)), texture(t, at).rgb, outside);
    }
    case "code": {
      // A function that can't be drawn draws magenta and says why (codeMapProblems), rather than failing the material.
      const code = String(p("code") ?? "");
      const problem = codeMapProblem(code);
      if (problem) {
        codeMapProblems.set(map.id, problem);
        return vec3(1, 0, 1);
      }
      codeMapProblems.delete(map.id);
      const result: ColorNode = wgslFn(code)({ uv: uv(), p: positionLocal, wp: positionWorld, n: normalWorld, time: sceneTime, a: input("a"), b: input("b"), x: scalarInput("x"), y: scalarInput("y") });
      return codeMapReturnsFloat(code) ? vec3(result) : result;
    }
    case "checker": {
      const c = mod(floor(uv().x.mul(2 * (num(p("uTiling")) || 1))).add(floor(uv().y.mul(2 * (num(p("vTiling")) || 1)))), 2);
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
      const world = map.params.coords === "World XYZ";
      const at = world ? vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y) : positionLocal;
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
      const t = map.params.gradientType === "Radial" ? clamp(uv().sub(0.5).length().mul(2), 0, 1) : uv().y;
      const c = Math.min(0.999, Math.max(0.001, num(p("center"))));
      const low = mix(input("color1"), input("color2"), clamp(t.div(c), 0, 1));
      const high = mix(input("color2"), input("color3"), clamp(t.sub(c).div(1 - c), 0, 1));
      return mix(low, high, clamp(t.sub(c).mul(1e4), 0, 1));
    }
    case "falloff": {
      const signed = dot(normalView, positionViewDirection);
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
      let c: ColorNode = mapNode(ctx, map.maps.map1, colorData, depth + 1) ?? vec3(0);
      if (map.params.invert === true || map.params.invert === 1) c = c.oneMinus();
      return c.mul(num(p("rgbLevel"))).add(num(p("rgbOffset"))).mul(num(p("outputAmount")));
    }
    case "rgbTint": {
      const c: ColorNode = mapNode(ctx, map.maps.map1, colorData, depth + 1) ?? vec3(0.5);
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
      return mapNode(ctx, map.maps.normal_map, false, depth + 1) ?? vec3(0.5, 0.5, 1);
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
      const t = clamp(attribute(String(p("geomprop")) || "color", "float").sub(low).div(high - low || 1), 0, 1);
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
  // three's normal map node: tangent space, its strength a vec2.
  return normalMap(colour, vec2(k, k));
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
    return [m, ...mapsUnder(doc, m.maps, depth + 1, seen)];
  });
}
