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
  mx_fractal_noise_float,
  normalWorld,
  positionWorld,
  select,
  uniform,
  vec4,
  mx_worley_noise_float,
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
} from "three/tsl";

import { setting, specOf } from "./specs.ts";

/** A colour node (vec3); scalar slots take its luminance. */
// TSL's node types are generic over their kind; one loose type keeps the chain simple to write.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ColorNode = any;

/** Maps three draws as ordinary textures; any other in a material makes it a node material. */
export const TEXTURE_MAPS = new Set(["bitmap", "checker", "noise", "gradient"]);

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
    case "checker": {
      const c = mod(floor(uv().x.mul(2 * (num(p("uTiling")) || 1))).add(floor(uv().y.mul(2 * (num(p("vTiling")) || 1)))), 2);
      return mix(input("color1"), input("color2"), c);
    }
    case "noise": {
      // Max's Noise reads the object's coordinates (XYZ), its size in the scene's unit.
      const n = mx_fractal_noise_float(positionLocal.mul(1 / Math.max(num(p("size")), 1e-4)).add(vec3(num(p("phase")))), Math.max(1, Math.round(num(p("levels")))), 2, 0.5);
      return mix(input("color1"), input("color2"), clamp(n.mul(0.5).add(0.5), 0, 1));
    }
    case "gradient": {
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
      const d = mx_worley_noise_float(positionLocal.mul(1 / Math.max(num(p("size")), 1e-4)), 1, 1);
      const spread = Math.max(0.01, num(p("spread")));
      const edge = clamp(d.div(spread), 0, 1);
      return mix(input("cellColor"), mix(input("divColor1"), input("divColor2"), edge), edge);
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
