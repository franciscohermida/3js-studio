// The document's materials as three.js materials (the studio's views, an app drawing a scene the studio made, boa-ray's
// .vrscene writer): a Physical Material or a VRayMtl as a MeshPhysicalMaterial, its wired maps as textures or, where a
// map three can't draw as a texture is wired, as shader nodes (nodes.ts) on a MeshPhysicalNodeMaterial with a plain twin
// for the renderers that read three's ordinary materials; a Multi/Sub-Object as an array by material ID. Each record
// keeps one three material, changed in place when the record changes, so what shows it needn't be drawn again; a
// Bitmap's texture fills in when its image arrives, from the images the app gives (`useMaterialImages`). Checker, Noise
// and Gradient are baked to a tile.
import { drawsThroughMaterialX, materialXDocument, materialXHeight, materialXMaterial, setMaxMapImages } from "./materialx.ts";
import { type Id, type MapRecord, type MaterialRecord, type SceneDocument, wiredId } from "@3js-studio/scene";
import * as THREE from "three";
import { MeshBasicNodeMaterial, MeshPhysicalNodeMaterial } from "three/webgpu";
import { dFdx, dFdy, luminance, normalMap, texture, uniform, vec2, vec3, vec4 } from "three/tsl";
import { breaksUp } from "./breakUp.ts";
import { checkCodeMap, codeMapsChecking, codeMapState } from "./codeMapCheck.ts";
import { type DrawnSlot, readDrawnMaps, setDrawnMaps } from "./drawnMaps.ts";
import { isBitmap, type MapPlace, placeRows, placeTexture } from "./mapPlace.ts";
import { bumpNode, type CodeValues, type ColorNode, colorOf, giveCodeValues, heightOf, isTextureMap, leaning, mapNode, mapsUnder, mapWithoutValues, type NodeContext, normalAlong, normalOf, TEXTURE_MAPS } from "./nodes.ts";
import { setting, specOf } from "./specs.ts";

/** Where a Bitmap's image comes from: the app's (the studio's assets and project folder; a game's own files). */
export interface MaterialImages {
  /** What a Bitmap's image depends on besides its settings (whether its file has arrived): a key that changes with it. */
  keyOf(map: MapRecord): string;
  /** Its image, handed to `ready` when it is there (now or later); `failed` with the file's name when it can't be read. */
  load(map: MapRecord, ready: (image: TexImageSource) => void, failed: (name: string) => void, absent: () => void): void;
  /** Its file's type (image/jpeg …): an exporter writes a JPEG or WebP as one, not as a PNG several times its size. */
  mimeOf?(map: MapRecord): string | undefined;
  /**
   * A Bitmap's texture made by the app itself (one compressed on the GPU), in place of one made here from its image: `color` when it
   * holds colour (sRGB) rather than data. Its placing, tiling and colour space are still set here.
   */
  textureOf?(map: MapRecord, color: boolean): THREE.Texture | undefined;
}

/** A node material's plain twin, for the renderers that read three's ordinary materials (MuTracer, V-Ray, glTF). */
const twins = new WeakMap<THREE.Material, THREE.Material>();
export const renderTwinOf = (material: THREE.Material): THREE.Material => twins.get(material) ?? material;

const materials = new Map<
  Id,
  {
    json: string;
    /** Of a node material: the same, its Code Maps' own values left out, and those values' uniforms. While it stays, a change is given to the uniforms and the shader is kept. */
    nodes?: { json: string; values: CodeValues };
    material: THREE.MeshPhysicalMaterial;
    twin?: THREE.MeshPhysicalMaterial;
    fromMaterialX?: boolean;
    /** A MaterialX material still compiling: what the views show meanwhile (its twin, or the version before an edit). */
    shown?: THREE.Material;
    /** Versions replaced while this one compiled, freed once it shows. */
    retired?: THREE.Material[];
  }
>();
const textures = new Map<Id, { json: string; texture: THREE.Texture }>();
let images: MaterialImages = { keyOf: () => "", load: () => {} };
let onReady: () => void = () => {};
let onFailed: (name: string) => void = () => {};

/** Where Bitmaps' images come from, set once by the app that draws (the studio, a game). */
export function useMaterialImages(source: MaterialImages): void {
  images = source;
}

/** The images asked for and not there yet, by texture (one that can't be read, or that no map names any more, leaves too). */
const loadingImages = new Map<string, object>();

/** A Bitmap that draws its plain stand-in, and why. */
export interface MissingImage {
  map: Id;
  /** The map's name. */
  name: string;
  /** The path the map has, or its image's own name where that is known; "" when it has neither. */
  file: string;
  /** No file answers, or one that can't be read as an image; "empty" when none was ever chosen, which isn't a fault by itself. */
  why: "notFound" | "unreadable" | "empty";
}
/** By texture, as `textures`: what its last load came to. */
const missing = new Map<string, MissingImage>();
let onMissing: () => void = () => {};
/** The Bitmaps wired in the document's materials whose image isn't there, each once; one never drawn hasn't been looked for. */
export function missingImages(doc: SceneDocument): MissingImage[] {
  if (!missing.size) return [];
  const wired = new Set(Object.values(doc.materials ?? {}).flatMap((m) => mapsUnder(doc, m.maps).map((map) => map.id)));
  return [...wired].flatMap((id) => missingImage(id) ?? []);
}
/** Why a Bitmap draws its plain stand-in, or null where it has its image, waits for it, or was never drawn. */
export const missingImage = (id: Id): MissingImage | null => missing.get(`${id}:true`) ?? missing.get(`${id}:false`) ?? null;
/** Those of one made material, from the document its maps are in: a placed scene's is its own. */
export function missingImagesOf(material: THREE.Material): MissingImage[] {
  const source = missing.size ? sources.get(material) : undefined;
  return source ? [...new Set(mapsUnder(source.doc, source.record.maps).map((map) => map.id))].flatMap((id) => missingImage(id) ?? []) : [];
}
/** Called when that list changes. */
export function onMissingImages(listener: () => void): void {
  onMissing = listener;
}
/** MaterialX materials whose graphs are still compiling: the views show an earlier version of each meanwhile. */
const compiling = new Set<object>();

/**
 * Waits for the materials to be whole, at most `limit` milliseconds: their images loaded, and MaterialX graphs compiled, which
 * an image arriving starts again. What is still missing: a picture or a render taken before shows those surfaces blank, or
 * as they were.
 */
export async function materialsReady(limit: number): Promise<{ images: number; compiling: number }> {
  const until = performance.now() + limit;
  // Quiet twice over: an image that has just come is drawn, and its material made again, a moment later.
  for (let quiet = 0; quiet < 2 && performance.now() < until; ) {
    quiet = loadingImages.size || compiling.size || codeMapsChecking() ? 0 : quiet + 1;
    if (quiet < 2) await new Promise((r) => setTimeout(r, 40));
  }
  return { images: loadingImages.size, compiling: compiling.size + codeMapsChecking() };
}

/** Called when a bitmap's image has loaded, to draw again. */
export function onTextureReady(listener: () => void): void {
  onReady = listener;
}

/**
 * Compiles a MaterialX material ahead of its first draw (the host's renderer: three's `compileAsync`), so a big graph
 * doesn't stall the views: meanwhile they show its plain twin, or the version before an edit (no flash to plain while
 * a value is dragged), which `compile` is given too, and `ready` is called with the material's id when it can show. Without
 * one, materials show at once and compile on their first draw, as before.
 */
let compileAhead: ((material: THREE.Material, meanwhile: THREE.Material) => Promise<unknown>) | null = null;
let onCompiled: (id: Id) => void = () => {};
export function compileMaterialsAhead(compile: NonNullable<typeof compileAhead>, ready: (id: Id) => void): void {
  compileAhead = compile;
  onCompiled = ready;
}

/** Called when a bitmap's image can't be read (TIFF, TGA, EXR and the like where nothing decodes them), with its file name. */
export function onTextureFailed(listener: (name: string) => void): void {
  onFailed = listener;
}

const num = (v: string | number) => (typeof v === "number" ? v : Number(v) || 0);
const color = (v: string | number) => colorOf(v);

function checkerCanvas(c1: string, c2: string): HTMLCanvasElement {
  // One tile of Max's Checker: 2 × 2 squares.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d")!;
  g.fillStyle = c1;
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = c2;
  g.fillRect(64, 0, 64, 64);
  g.fillRect(0, 64, 64, 64);
  return canvas;
}

/**
 * One tile of Max's Noise on the UVs: value noise that wraps, between its two colours. Regular is one level, Fractal its
 * Levels, Turbulence their folded sizes; Low and High stretch it.
 */
function noiseCanvas(c1: string, c2: string, size: number, levels: number, phase: number, type: string, low: number, high: number): HTMLCanvasElement {
  const n = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = n;
  const g = canvas.getContext("2d")!;
  const image = g.createImageData(n, n);
  const [a, b] = [new THREE.Color(c1), new THREE.Color(c2)];
  const hash = (x: number, y: number, seed: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7 + phase * 13.3) * 43758.5453;
    return s - Math.floor(s);
  };
  const smooth = (t: number) => t * t * (3 - 2 * t);
  // Size in Max's units: a cell count for the tile, rounded so it wraps.
  const cells = Math.max(1, Math.round(256 / Math.max(size, 1)));
  // A level whose cells are larger than a pixel has each of their corners worked out once, for all the pixels between:
  // that was most of a map's time (a scene of forty held the page for seconds).
  const corners: (Float64Array | undefined)[] = [];
  const cornersOf = (period: number, seed: number) => {
    let of = corners[seed];
    if (!of) {
      corners[seed] = of = new Float64Array(period * period);
      for (let y = 0; y < period; y++) for (let x = 0; x < period; x++) of[y * period + x] = hash(x, y, seed);
    }
    return of;
  };
  const noise = (u: number, v: number, period: number, seed: number) => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = smooth(x - x0);
    const fy = smooth(y - y0);
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    if (period >= n) return (hash(x0, y0, seed) * (1 - fx) + hash(x1, y0, seed) * fx) * (1 - fy) + (hash(x0, y1, seed) * (1 - fx) + hash(x1, y1, seed) * fx) * fy;
    const of = cornersOf(period, seed);
    return (of[y0 * period + x0]! * (1 - fx) + of[y0 * period + x1]! * fx) * (1 - fy) + (of[y1 * period + x0]! * (1 - fx) + of[y1 * period + x1]! * fx) * fy;
  };
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let weight = 0;
      for (let l = 0; l < (type === "Regular" ? 1 : levels); l++) {
        const w = 1 / 2 ** l;
        const v = noise(i / n, j / n, cells * 2 ** l, l);
        sum += (type === "Turbulence" ? Math.abs(2 * v - 1) : v) * w;
        weight += w;
      }
      const t = Math.min(1, Math.max(0, (sum / weight - low) / Math.max(high - low, 1e-6)));
      const k = 4 * (j * n + i);
      image.data[k] = 255 * (a.r + (b.r - a.r) * t) ** (1 / 2.2);
      image.data[k + 1] = 255 * (a.g + (b.g - a.g) * t) ** (1 / 2.2);
      image.data[k + 2] = 255 * (a.b + (b.b - a.b) * t) ** (1 / 2.2);
      image.data[k + 3] = 255;
    }
  g.putImageData(image, 0, 0);
  return canvas;
}

/** One tile of Max's Gradient: three colours, linear from the bottom up or radial from the middle. */
function gradientCanvas(c1: string, c2: string, c3: string, center: number, radial: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d")!;
  const fill = radial ? g.createRadialGradient(128, 128, 0, 128, 128, 128) : g.createLinearGradient(0, 256, 0, 0);
  fill.addColorStop(0, c1);
  fill.addColorStop(Math.min(Math.max(center, 0), 1), c2);
  fill.addColorStop(1, c3);
  g.fillStyle = fill;
  g.fillRect(0, 0, 256, 256);
  return canvas;
}

/** The attributes a material's maps read (Attribute, VRayUserColor and VRayUserScalar, Vertex Color), for the geometry to keep them (graph objects). */
export function attributesRead(doc: SceneDocument, id: Id | null | undefined, depth = 0, seen = new Set<Id>()): string[] {
  const record = id ? (doc.materials?.[id] ?? doc.maps?.[id]) : undefined;
  if (!record || depth > 16 || seen.has(id!)) return [];
  seen.add(id!);
  const p = record.params;
  const own =
    "type" in record && (record.type === "geompropvalue" || record.type === "mx_geompropvalue") && typeof p.geomprop === "string" && p.geomprop
      ? [p.geomprop]
      : "type" in record && (record.type === "vrayUserColor" || record.type === "vrayUserScalar") && typeof p.attribute_name === "string" && p.attribute_name
        ? [p.attribute_name]
        : "type" in record && record.type === "vertexColor"
          ? ["color"]
          : [];
  return [...new Set([...own, ...Object.values(record.maps).flatMap((m) => attributesRead(doc, wiredId(m).id, depth + 1, seen))])];
}

/**
 * A material's surface in three's physical terms, whichever family it is: where each of three's inputs comes from in
 * the record (its setting and the slot a map is wired into) and how it is read. Physical Material reads one for one;
 * VRayMtl as V-Ray's own docs relate it to a metal-rough surface: roughness one minus glossiness, the reflection
 * colour's brightness the specular strength, the refraction colour's the transmission, fog as attenuation, coat and
 * sheen as three's clearcoat and sheen.
 */
export function surfaceOf(record: MaterialRecord) {
  const spec = specOf(record.type);
  const p = (name: string) => setting(record.params, spec, name);
  if (record.type === "vrayMtl") {
    const reflect = color(p("reflection"));
    const refract = color(p("refraction"));
    const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    return {
      base: "diffuse",
      color: color(p("diffuse")),
      rough: { slot: "reflection_glossiness", value: 1 - num(p("reflection_glossiness")), inverted: true },
      metal: { slot: "reflection_metalness", value: num(p("reflection_metalness")) },
      specular: lum(reflect),
      specularColor: reflect.getHex() ? reflect : new THREE.Color(1, 1, 1),
      ior: num(p("reflection_ior")),
      transmission: lum(refract),
      attenuation: color(p("refraction_fogColor")),
      attenuationDistance: num(p("refraction_fogMult")) > 0 ? 1 / num(p("refraction_fogMult")) : Infinity,
      clearcoat: num(p("coat_amount")),
      clearcoatRoughness: 1 - num(p("coat_glossiness")),
      sheen: lum(color(p("sheen_color"))) > 0 ? 1 : 0,
      sheenColor: color(p("sheen_color")),
      sheenRoughness: 1 - num(p("sheen_glossiness")),
      emit: "selfIllumination",
      emitColor: color(p("selfIllumination")),
      emitIntensity: num(p("selfIllumination_multiplier")),
      bump: { slot: "texmap_bump_multiplier", scale: num(p("texmap_bump_multiplier")) / 100 },
      cutout: "texmap_opacity_multiplier",
    };
  }
  if (record.type === "openPBR") {
    // As three's MaterialX loader maps open_pbr_surface (examples/jsm/loaders/materialx/MaterialXSurfaceMappings.js).
    const coatIor = num(p("coat_ior"));
    const coatF0 = ((coatIor - 1) / (coatIor + 1)) ** 2;
    const fuzz = num(p("fuzz_weight"));
    const depth = num(p("transmission_depth"));
    return {
      base: "base_color",
      color: color(p("base_color")).multiplyScalar(num(p("base_weight"))),
      rough: { slot: "specular_roughness", value: num(p("specular_roughness")), inverted: false },
      metal: { slot: "base_metalness", value: num(p("base_metalness")) },
      specular: num(p("specular_weight")),
      specularColor: color(p("specular_color")),
      ior: num(p("specular_ior")),
      transmission: num(p("transmission_weight")),
      attenuation: color(p("transmission_color")),
      attenuationDistance: depth > 0 ? depth : Infinity,
      // three's clearcoat assumes an F0 of 0.04; the coat's own IOR scales its weight.
      clearcoat: Math.min(Math.max(num(p("coat_weight")) * (coatF0 / 0.04), 0), 1),
      clearcoatRoughness: num(p("coat_roughness")),
      sheen: fuzz > 0 ? 1 : 0,
      sheenColor: color(p("fuzz_color")).multiplyScalar(fuzz),
      sheenRoughness: num(p("fuzz_roughness")) ** 1.5,
      emit: "emission_color",
      emitColor: color(p("emission_color")),
      emitIntensity: num(p("emission_luminance")),
      bump: { slot: "geometry_normal", scale: 1 },
      cutout: "geometry_opacity",
    };
  }
  return {
    base: "baseColor",
    color: color(p("baseColor")).multiplyScalar(num(p("baseWeight"))),
    rough: { slot: "roughness", value: num(p("roughness")), inverted: false },
    metal: { slot: "metalness", value: num(p("metalness")) },
    specular: 1,
    specularColor: new THREE.Color(1, 1, 1),
    ior: num(p("ior")),
    transmission: num(p("transparency")),
    attenuation: new THREE.Color(1, 1, 1),
    attenuationDistance: Infinity,
    clearcoat: 0,
    clearcoatRoughness: 0,
    sheen: 0,
    sheenColor: new THREE.Color(0, 0, 0),
    sheenRoughness: 1,
    emit: "emitColor",
    emitColor: color(p("emitColor")),
    emitIntensity: num(p("emission")),
    bump: { slot: "bump", scale: num(p("bump")) },
    cutout: "cutout",
  };
}

/** Whether a material needs node drawing: a map three can't draw as a texture, or a glossiness map (read inverted). */
export function needsNodes(doc: SceneDocument, record: MaterialRecord): boolean {
  // A normal map of an image in the bump slot is three's own normalMap (update): no node for it. As nodes, its material
  // reached boa-ray and MuTracer without any of its images, and three-gpu-pathtracer compiled a graph for each one.
  const bump = surfaceOf(record).bump.slot;
  const wire = record.maps[bump];
  const normal = wire ? doc.maps?.[wiredId(wire).id] : undefined;
  const image = normal && NORMAL_MAPS[normal.type]?.image;
  const imageMap = image && normal.maps[image] ? doc.maps?.[wiredId(normal.maps[image]).id] : undefined;
  const plain = !!imageMap && isTextureMap(imageMap);
  const maps = plain ? Object.fromEntries(Object.entries(record.maps).filter(([slot]) => slot !== bump)) : record.maps;
  if (mapsUnder(doc, maps).some((m) => !isTextureMap(m))) return true;
  return record.type === "vrayMtl" && !!record.maps.reflection_glossiness;
}

/**
 * What a map shows until its image arrives (an app may release images a few a frame, so a heavy scene's uploads don't hold one
 * frame for most of a second): a plain grey, or for the slots where grey would mislead, what leaves the surface as it is (a flat
 * normal, full opacity, no metal, no glow).
 */
export type Placeholder = "grey" | "normal" | "white" | "black";
const PLACEHOLDERS: Record<Placeholder, [number, number, number]> = { grey: [128, 128, 128], normal: [128, 128, 255], white: [255, 255, 255], black: [0, 0, 0] };
const placeholders = new WeakSet<object>();
const placeholderOf = (kind: Placeholder) => {
  const [r, g, b] = PLACEHOLDERS[kind];
  const image = typeof ImageData === "undefined" ? { data: new Uint8ClampedArray([r, g, b, 255]), width: 1, height: 1 } : new ImageData(new Uint8ClampedArray([r, g, b, 255]), 1, 1);
  placeholders.add(image);
  return image;
};
/** Whether a texture's image is still its placeholder: what reads the map's image (an export, a renderer's file) waits for it. */
export const isPlaceholder = (image: unknown): boolean => !!image && typeof image === "object" && placeholders.has(image);

/** Where a texture map's settings put it: the offset and W Angle are a Bitmap's, the baked tiles have a tiling alone. */
function placeOf(map: MapRecord): MapPlace {
  const p = (name: string) => num(setting(map.params, specOf(map.type), name));
  const bitmap = isBitmap(map);
  return { offset: bitmap ? [p("uOffset"), p("vOffset")] : [0, 0], tiling: [p("uTiling"), p("vTiling")], angle: bitmap ? p("angle") : 0 };
}

function textureOf(doc: SceneDocument, id: Id, colorData: boolean, placeholder: Placeholder = "grey"): THREE.Texture | null {
  const map: MapRecord | undefined = doc.maps?.[id];
  if (!map || !(isTextureMap(map) || isBitmap(map))) return null;
  const spec = specOf(map.type);
  const p = (name: string) => setting(map.params, spec, name);
  // The image is made again only when what it shows changes (the file, the checker's colours);
  // tiling, offset and angle change on the texture as it is, so a spinner drag decodes nothing. A
  // map wired into a colour slot and a data slot keeps a texture for each.
  const key = `${id}:${colorData}`;
  const baked = map.type === "noise" ? ["color1", "color2", "size", "levels", "phase", "noiseType", "low", "high"] : map.type === "gradient" ? ["color1", "color2", "color3", "center", "gradientType"] : map.type === "checker" ? ["color1", "color2"] : ["asset", "uTile", "vTile"];
  // Whether the image is here yet counts: in a shared scene it may arrive after the map does.
  const source = JSON.stringify([map.type, map.params.path ?? null, images.keyOf(map), ...baked.map(p)]);
  let made = textures.get(key);
  if (!made || made.json !== source) {
    made?.texture.dispose();
    loadingImages.delete(key);
    // What was said of the map's other texture goes with a file it no longer names: that one may never be asked for again.
    const other = `${id}:${!colorData}`;
    const stale = textures.get(other)?.json !== source && missing.delete(other);
    if (missing.delete(key) || stale) onMissing();
    let texture: THREE.Texture;
    const own = isBitmap(map) ? images.textureOf?.(map, colorData) : undefined;
    if (own) texture = own;
    else if (map.type === "checker") texture = new THREE.CanvasTexture(checkerCanvas(String(p("color1")), String(p("color2"))));
    else if (map.type === "noise") texture = new THREE.CanvasTexture(noiseCanvas(String(p("color1")), String(p("color2")), num(p("size")), Math.round(num(p("levels"))), num(p("phase")), String(p("noiseType")), num(p("low")), num(p("high"))));
    else if (map.type === "gradient") texture = new THREE.CanvasTexture(gradientCanvas(String(p("color1")), String(p("color2")), String(p("color3")), num(p("center")), p("gradientType") === "Radial"));
    else {
      const fresh = new THREE.Texture();
      texture = fresh;
      fresh.image = placeholderOf(placeholder);
      fresh.needsUpdate = true;
      // GLTFExporter writes an image in the type its texture names (PNG otherwise).
      const mime = images.mimeOf?.(map);
      if (mime === "image/jpeg" || mime === "image/webp") fresh.userData.mimeType = mime;
      const loading = {};
      loadingImages.set(key, loading);
      const settled = () => loadingImages.get(key) === loading && loadingImages.delete(key);
      const without = (why: MissingImage["why"], file: string) => {
        // A later load of the same texture says what it came to itself.
        if (!settled()) return;
        missing.set(key, { map: id, name: map.name, file, why });
        onMissing();
      };
      images.load(
        map,
        (image) => {
          settled();
          // Drawn already, it is on the graphics card at its stand-in's one pixel, and three keeps a texture's first size: given up,
          // the next draw makes it anew at the picture's. Kept, the picture's first pixel covered the whole surface.
          fresh.dispose();
          fresh.image = untiled(image, tiles(map.type, p("uTile")), tiles(map.type, p("vTile")));
          fresh.needsUpdate = true;
          // A MaterialX document that went without this image (it hadn't loaded) is written again with it.
          if (waitingImages.delete(id)) imageArrivals.set(id, (imageArrivals.get(id) ?? 0) + 1);
          onReady();
        },
        (name) => {
          without("unreadable", name);
          onFailed(name);
        },
        () => without(map.params.path || map.params.asset ? "notFound" : "empty", String(map.params.path ?? "")),
      );
    }
    texture.wrapS = tiles(map.type, p("uTile")) ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    texture.wrapT = tiles(map.type, p("vTile")) ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    texture.colorSpace = colorData ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.anisotropy = 8;
    made = { json: source, texture };
    textures.set(key, made);
  }
  const texture = made.texture;
  // The baked tiles (Checker, Noise, Gradient) tile about the middle too: from the corner a Checker sat half a tile off, its
  // colours swapped.
  placeTexture(texture, placeOf(map));
  // Max's Map Channel: the UVs it reads (three's channel 0 is uv, 1 is uv1…).
  if (isBitmap(map)) texture.channel = Math.min(3, Math.max(0, Math.round(num(p("mapChannel")) || 1) - 1));
  return texture;
}

/**
 * A Max map's image as a URL for a MaterialX document (materialx.ts, `setMaxMapImages`): the texture the views draw,
 * written out once per image (a PNG data URL, which three's loader and MuTracer both read without a base), placed as
 * the views place it. Null while a bitmap's image hasn't loaded: the material is made again when it does.
 */
const imageUrls = new WeakMap<object, string>();
/** Bitmaps a MaterialX document went without (not loaded yet), and how often each has arrived since: in a material's key. */
const waitingImages = new Set<Id>();
const imageArrivals = new Map<Id, number>();
function imageUrlOf(image: unknown): string | null {
  const source = image as (CanvasImageSource & { width?: number; height?: number }) | null;
  if (!source || !source.width || !source.height || isPlaceholder(source)) return null;
  let url = imageUrls.get(source);
  if (url) return url;
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  canvas.getContext("2d")!.drawImage(source, 0, 0);
  url = canvas.toDataURL("image/png");
  imageUrls.set(source, url);
  return url;
}
setMaxMapImages((doc, id) => {
  const map = doc.maps?.[id];
  const texture = textureOf(doc, id, true);
  if (!map || !texture) return null;
  const url = imageUrlOf(texture.image);
  if (!url) {
    waitingImages.add(id);
    return null;
  }
  return {
    url,
    rows: placeRows(placeOf(map)),
    repeat: [tiles(map.type, map.params.uTile), tiles(map.type, map.params.vTile)],
    ...(breaksUp(map) && { broken: (type: string) => brokenNode(doc, id, type) }),
  };
});

/** A Bitmap with Break Up Tiling as the views draw it, for an input of a MaterialX graph: a number is its red there, a vector3 a normal map's. */
function brokenNode(doc: SceneDocument, id: Id, type: string): ColorNode {
  const node: ColorNode = mapNode({ doc, textureOf: (map, colorData) => textureOf(doc, map, colorData) }, id, type === "color3", 0, type === "vector3");
  return type === "float" ? node.x : node;
}

/** Whether a map repeats along an axis: Max's Tile checkbox, a bitmap's alone (the baked tiles always repeat). */
const tiles = (type: string, flag: unknown) => !isBitmap({ type }) || flag === undefined || flag === null || Number(flag) !== 0;

/**
 * An image that shows once along an axis: its outermost pixels on that axis made black, so clamping the texture there
 * repeats black beyond it (a pixel of the image's edge given up for it), as Max's Tile off shows nothing past the image.
 */
function untiled<T>(image: T, u: boolean, v: boolean): T | OffscreenCanvas {
  const source = image as unknown as CanvasImageSource & { width: number; height: number };
  if ((u && v) || !source?.width || typeof OffscreenCanvas === "undefined") return image;
  const { width: w, height: h } = source;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(source, 0, 0);
  ctx.fillStyle = "#000";
  if (!u) {
    ctx.fillRect(0, 0, 1, h);
    ctx.fillRect(w - 1, 0, 1, h);
  }
  if (!v) {
    ctx.fillRect(0, 0, w, 1);
    ctx.fillRect(0, h - 1, w, 1);
  }
  return canvas;
}

/** What a base colour map is multiplied by: the record's base weight. */
function baseWeightOf(record: MaterialRecord): number {
  if (record.type === "physical") return num(setting(record.params, specOf(record.type), "baseWeight"));
  if (record.type === "openPBR") return num(setting(record.params, specOf(record.type), "base_weight"));
  return 1;
}

/** OpenPBR's snake-case input names to MuTracer's camel-case ones, where they aren't a plain conversion. */
const MUTRACER_NAMES: Record<string, string> = {
  specular_roughness_anisotropy: "specularAnisotropy",
  coat_roughness_anisotropy: "coatAnisotropy",
  subsurface_scatter_anisotropy: "subsurfaceAnisotropy",
  geometry_thin_walled: "thinWalled",
};
/** The inputs three's physical material has no place for, handed to MuTracer whole (its `userData.mutracerOpenPBR`). */
const MUTRACER_ONLY = [
  "base_weight", "base_diffuse_roughness", "specular_weight", "specular_color", "specular_roughness_anisotropy",
  "coat_weight", "coat_color", "coat_roughness", "coat_roughness_anisotropy", "coat_ior", "coat_darkening",
  "fuzz_weight", "fuzz_color", "fuzz_roughness", "thin_film_weight", "thin_film_thickness", "thin_film_ior",
  "geometry_thin_walled", "subsurface_weight", "subsurface_color", "subsurface_radius", "subsurface_radius_scale",
  "subsurface_scatter_anisotropy", "transmission_scatter", "transmission_scatter_anisotropy",
  "transmission_dispersion_scale", "transmission_dispersion_abbe_number",
];
function mutracerOpenPBR(record: MaterialRecord): Record<string, unknown> {
  const spec = specOf(record.type);
  const out: Record<string, unknown> = {};
  for (const name of MUTRACER_ONLY) {
    const value = setting(record.params, spec, name);
    const key = MUTRACER_NAMES[name] ?? name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    const kind = spec?.settings.find((s) => s.name === name)?.kind;
    out[key] = kind === "color" ? color(value).toArray() : kind === "boolean" ? !!num(value) : num(value);
  }
  return out;
}

/** Normal maps a bump slot takes: the input holding the image and the setting that scales it. */
const NORMAL_MAPS: Record<string, { image: string; strength: string }> = {
  normalBump: { image: "normal_map", strength: "mult_spin" },
  vrayNormalMap: { image: "normal_map", strength: "normal_map_multiplier" },
  mx_normalmap: { image: "in", strength: "scale" },
};

/** An ordinary material with a normal of its own for the views (`normalAlong`); a copy made by `clone` has to be given it. */
export type OwnNormal = THREE.Material & { normalNode?: ColorNode };
/** Each one's node, kept while its image and channel stay: another node is another shader to compile, whatever setting was changed. */
const ownNormals = new WeakMap<THREE.Material, { image: THREE.Texture; channel: number; strength: ColorNode; node: ColorNode }>();
function ownNormal(m: THREE.Material, image: THREE.Texture, strength: number): ColorNode {
  let own = ownNormals.get(m);
  if (own?.image !== image || own.channel !== image.channel) {
    const k: ColorNode = uniform(strength);
    ownNormals.set(m, (own = { image, channel: image.channel, strength: k, node: normalAlong(texture(image), k, image.channel) }));
  }
  own.strength.value = strength;
  return own.node;
}

function update(doc: SceneDocument, record: MaterialRecord, m: THREE.MeshPhysicalMaterial | MeshPhysicalNodeMaterial, values?: CodeValues) {
  const s = surfaceOf(record);
  const map = (name: string, colorData: boolean, placeholder?: Placeholder) => (record.maps[name] ? textureOf(doc, record.maps[name], colorData, placeholder) : null);
  m.name = record.name;
  // What the V-Ray export and Back to Max read: the record as it is, its own family's settings.
  m.userData.record = { type: record.type, params: record.params };
  sources.set(m, { doc, record });
  // The geometry's attributes its maps read: the views bake the cooker's per-vertex ones (occlusion, edge, heights) for it.
  m.userData.attributes = attributesRead(doc, record.id);
  // A map wired into a colour takes its place, as in Max (three would multiply the two).
  m.map = map(s.base, true);
  m.color = m.map ? new THREE.Color(1, 1, 1).multiplyScalar(baseWeightOf(record)) : s.color;
  // So does a map wired into roughness or metalness: three multiplies the value by the map, and a Metalness left at its
  // default 0 drew a brass map as plastic. The renderers' exports read these, so they agree.
  m.roughnessMap = s.rough.inverted ? null : map(s.rough.slot, false);
  m.roughness = m.roughnessMap ? 1 : s.rough.value;
  m.metalnessMap = map(s.metal.slot, false, "black");
  m.metalness = m.metalnessMap ? 1 : s.metal.value;
  m.ior = Math.min(Math.max(s.ior, 1), 2.333);
  m.specularIntensity = s.specular;
  m.specularColor = s.specularColor;
  m.transmission = s.transmission;
  m.attenuationColor = s.attenuation;
  m.attenuationDistance = s.attenuationDistance;
  m.clearcoat = s.clearcoat;
  m.clearcoatRoughness = s.clearcoatRoughness;
  m.sheen = s.sheen;
  m.sheenColor = s.sheenColor;
  m.sheenRoughness = s.sheenRoughness;
  m.emissiveMap = map(s.emit, true, "black");
  m.emissive = m.emissiveMap ? new THREE.Color(1, 1, 1) : s.emitColor;
  m.emissiveIntensity = s.emitIntensity;
  m.bumpMap = map(s.bump.slot, false);
  m.bumpScale = s.bump.scale;
  // A normal map in the bump slot (Normal Bump, VRayNormalMap, MaterialX's normalmap): its image as three's normal map,
  // which the renderers and glTF read (it was taken as a height map, and a .glb had no normalTexture).
  const bumpWire = record.maps[s.bump.slot];
  const bumpMap = bumpWire ? doc.maps?.[wiredId(bumpWire).id] : undefined;
  const normalKind = bumpMap ? NORMAL_MAPS[bumpMap.type] : undefined;
  const normalImage = bumpMap && normalKind && bumpMap.maps[normalKind.image];
  m.normalMap = normalImage ? textureOf(doc, wiredId(normalImage).id, false, "normal") : null;
  if (!(m instanceof MeshPhysicalNodeMaterial)) delete (m as OwnNormal).normalNode;
  if (m.normalMap && bumpMap && normalKind) {
    // The normal map's own amount, 0 for none; not the material's Bump, which is a height map's, as the node form has it.
    const k = num(setting(bumpMap.params, specOf(bumpMap.type), normalKind.strength));
    m.normalScale = new THREE.Vector2(k, k);
    m.bumpMap = null;
    // On another channel than the first, its slopes along that channel's own UVs: the views' renderer takes an ordinary material's
    // nodes over with its settings (NodeLibrary fromMaterial), and the renderers that read its images still find this one.
    if (m.normalMap.channel && !(m instanceof MeshPhysicalNodeMaterial)) (m as OwnNormal).normalNode = ownNormal(m, m.normalMap, k);
  }
  m.alphaMap = map(s.cutout, false, "white");
  m.alphaTest = m.alphaMap ? 0.5 : 0;
  // OpenPBR's inputs three's physical material has besides those (thin film, dispersion, anisotropy, a thin wall,
  // opacity), and every input for MuTracer, which takes OpenPBR as it is. Set back for the other types: the same three
  // material is kept when a record changes type.
  const pbr = record.type === "openPBR";
  const q = (name: string) => num(setting(record.params, specOf(record.type), name));
  m.iridescence = pbr ? q("thin_film_weight") : 0;
  m.iridescenceIOR = pbr ? q("thin_film_ior") : 1.3;
  m.iridescenceThicknessMinimum = pbr ? 0 : 100;
  m.iridescenceThicknessMaximum = pbr ? q("thin_film_thickness") * 1000 : 400;
  m.dispersion = pbr && q("transmission_dispersion_scale") > 0 ? (q("transmission_dispersion_scale") * 20) / Math.max(q("transmission_dispersion_abbe_number"), 1) : 0;
  m.anisotropy = pbr ? q("specular_roughness_anisotropy") : 0;
  m.thickness = pbr && s.transmission > 0 ? (q("geometry_thin_walled") ? 0 : q("transmission_depth") || 1) : 0;
  // What tints the light through it: OpenPBR's transmission colour (with no depth; with a depth it is the volume's
  // colour, attenuation above), where three and glTF tint transmission by the base colour. The default base colour (0.8)
  // greyed clear glass.
  if (pbr && s.transmission > 0 && !m.map) {
    const tint = q("transmission_depth") > 0 ? new THREE.Color(1, 1, 1) : s.attenuation.clone();
    m.color = s.color.clone().lerp(tint, Math.min(1, s.transmission));
  }
  const opacity = pbr ? q("geometry_opacity") : 1;
  m.opacity = opacity;
  m.transparent = opacity < 1;
  if (pbr) m.userData.mutracerOpenPBR = mutracerOpenPBR(record);
  else delete m.userData.mutracerOpenPBR;
  scatterOnto(m, pbr ? record : null);
  setDrawnMaps(m, ownMapsOf(doc, record));
  setRepeating(m, doc, record);
  // On a node material, every wired slot is the maps' nodes: any family's, chained as wired.
  if (m instanceof MeshPhysicalNodeMaterial) {
    const n = surfaceNodes(doc, record, false, values);
    m.colorNode = n.color;
    // The map is the colour, times Base Weight as the plain path takes it.
    if (n.color) m.color = new THREE.Color(1, 1, 1).multiplyScalar(baseWeightOf(record));
    m.roughnessNode = n.roughness;
    m.metalnessNode = n.metalness;
    m.emissiveNode = n.emission;
    m.normalNode = n.normal;
    if (m.normalNode) m.normalMap = m.bumpMap = null;
    m.opacityNode = n.opacity;
    m.clearcoatNode = n.coat;
    m.clearcoatRoughnessNode = n.coatRoughness;
    m.specularColorNode = n.specularColor;
    m.sheenNode = n.sheen;
    m.transmissionNode = n.transmission;
    m.alphaTest = n.opacity ? 0.5 : 0;
    // A node slot takes the texture's place: three would otherwise draw both.
    if (n.color) m.map = null;
    if (n.roughness) m.roughnessMap = null;
    if (n.emission) {
      // Kept for what reads a material's maps rather than its nodes (the V-Ray export a boa-ray render goes through): a
      // screen's image in emission went out as its plain colour (a model's screen).
      m.userData.emissiveTexture = m.emissiveMap;
      m.emissiveMap = null;
    }
  }
  m.needsUpdate = true;
}

/** What of a surface a map can be wired to and the views draw, whichever family the material is of. */
export type SurfaceSlot = "color" | "roughness" | "metalness" | "emission" | "normal" | "opacity" | "coat" | "coatRoughness" | "specularColor" | "sheen" | "transmission";

/** The record's inputs behind each slot. The nodes below read the first; a MaterialX document, all of them. */
function slotInputs(record: MaterialRecord): Partial<Record<SurfaceSlot, string[]>> {
  const s = surfaceOf(record);
  const pbr = record.type === "openPBR";
  return {
    color: pbr ? [s.base, "base_weight"] : [s.base],
    roughness: [s.rough.slot],
    metalness: [s.metal.slot],
    emission: pbr ? [s.emit, "emission_luminance"] : [s.emit],
    normal: [s.bump.slot],
    opacity: [s.cutout],
    ...(pbr && { coat: ["coat_weight", "coat_ior"], coatRoughness: ["coat_roughness"], specularColor: ["specular_color"], sheen: ["fuzz_color", "fuzz_weight"], transmission: ["transmission_weight"] }),
  };
}

/** Every wired slot as its maps' nodes: any family's, chained as wired; null for a slot with none. */
function surfaceNodes(doc: SceneDocument, record: MaterialRecord, facing = false, values?: CodeValues): Record<SurfaceSlot, ColorNode | null> {
  const ctx: NodeContext = { doc, textureOf: (id, colorData) => textureOf(doc, id, colorData), ...(facing && { facing }), ...(values && { values }) };
  const s = surfaceOf(record);
  const q = (name: string) => num(setting(record.params, specOf(record.type), name));
  const node = (slot: string, colorData: boolean) => mapNode(ctx, record.maps[slot], colorData);
  const scalar = (slot: string) => {
    const n = node(slot, false);
    return n ? luminance(n) : null;
  };
  const rough = scalar(s.rough.slot);
  const emit = node(s.emit, true);
  // OpenPBR's other inputs with a map: the coat (a varnish worn through, a wet film), the specular's colour, the fuzz.
  const pbr = record.type === "openPBR";
  const pbrScalar = (slot: string) => (pbr ? scalar(slot) : null);
  const coat = pbrScalar("coat_weight");
  const fuzz = pbr ? node("fuzz_color", true) : null;
  return {
    color: node(s.base, true),
    roughness: rough ? (s.rough.inverted ? rough.oneMinus() : rough) : null,
    metalness: scalar(s.metal.slot),
    emission: emit ? emit.mul(s.emitIntensity) : null,
    normal: normalOf(ctx, record.maps[s.bump.slot], 1) ?? bumpNode(ctx, record.maps[s.bump.slot], s.bump.scale),
    opacity: scalar(s.cutout),
    coat: coat ? coat.mul(((q("coat_ior") - 1) / (q("coat_ior") + 1)) ** 2 / 0.04).clamp(0, 1) : null,
    coatRoughness: pbrScalar("coat_roughness"),
    specularColor: pbr ? node("specular_color", true) : null,
    sheen: fuzz ? fuzz.mul(q("fuzz_weight")) : null,
    transmission: pbrScalar("transmission_weight"),
  };
}

/** The record each made material draws, with the document its maps are in (a placed scene's materials are its own document's). */
const sources = new WeakMap<THREE.Material, { doc: SceneDocument; record: MaterialRecord }>();

/** What a made material's wired slots draw, to be drawn into images (a `.glb`'s textures): `surfaceMapsOf`. */
export interface SurfaceMaps {
  /** Each wired slot's node: colours linear, the normal in the view's space, the rest a number. Every point seen straight on. */
  nodes: Partial<Record<SurfaceSlot, ColorNode>>;
  /** The maps under each of those slots. */
  maps: Partial<Record<SurfaceSlot, MapRecord[]>>;
  /** Wired inputs the views draw that are none of the slots (a MaterialX graph on the coat's colour), by their names. */
  others: string[];
  /** Bitmaps whose image isn't here, by name: they draw as their plain stand-in. */
  missing: string[];
}

/** A made material's wired slots, or null for a material no record made. */
export function surfaceMapsOf(material: THREE.Material): SurfaceMaps | null {
  const source = sources.get(material);
  if (!source) return null;
  const { doc, record } = source;
  const graph = typeof material.userData.materialX === "string";
  const inputs = slotInputs(record);
  const drawn = material as unknown as Record<string, ColorNode | null | undefined>;
  // three's loader made a graph's nodes, every input one whether wired or not: which are maps, the record says.
  const made: Partial<Record<SurfaceSlot, ColorNode | null>> = graph
    ? { color: drawn.colorNode, roughness: drawn.roughnessNode, metalness: drawn.metalnessNode, emission: drawn.emissiveNode, normal: drawn.normalNode, opacity: drawn.opacityNode, coat: drawn.clearcoatNode, coatRoughness: drawn.clearcoatRoughnessNode, specularColor: drawn.specularColorNode, sheen: drawn.sheenNode, transmission: drawn.transmissionNode }
    : surfaceNodes(doc, record, true);
  const out: SurfaceMaps = { nodes: {}, maps: {}, others: [], missing: [] };
  const known = new Set<string>();
  for (const [slot, names] of Object.entries(inputs) as [SurfaceSlot, string[]][]) {
    const wired = names.filter((name) => (known.add(name), record.maps[name] && doc.maps?.[wiredId(record.maps[name]).id]));
    const node = made[slot];
    if (!wired.length || !node) continue;
    out.nodes[slot] = node;
    out.maps[slot] = mapsUnder(doc, Object.fromEntries(wired.map((name) => [name, record.maps[name]!])));
  }
  if (graph) out.others = Object.keys(record.maps).filter((name) => record.maps[name] && !known.has(name));
  for (const map of new Set(Object.values(out.maps).flat())) {
    if (!isBitmap(map) || out.missing.includes(map.name)) continue;
    // The textures the nodes above have, as colour or as data: asked for in the other way, one is made, and is empty yet.
    if ([true, false].some((colour) => isPlaceholder(textures.get(`${map.id}:${colour}`)?.texture.image))) out.missing.push(map.name);
  }
  return out;
}

/** A made material's relief, to be written out: `reliefOf`. */
export interface Relief {
  /** What its bump slot reads, in the scene's unit, before it is a normal; null where nothing there is a height. */
  height: ColorNode | null;
  /** The normal it draws, in the view's space, its height and its normal map together; null where the surface keeps its own. */
  normal: ColorNode | null;
  /** The maps under the slot. */
  maps: MapRecord[];
  /** What was read otherwise than the views draw it, or has no height, each a sentence. */
  notes: string[];
}

/** The height and the normal of a made material's bump slot, or of one no record made (a file's own). Every point seen straight on. */
export function reliefOf(material: THREE.Material): Relief {
  const source = sources.get(material);
  if (!source) return plainRelief(material as THREE.MeshPhysicalMaterial & OwnNormal);
  const { doc, record } = source;
  const { slot, scale } = surfaceOf(record).bump;
  const wire = record.maps[slot];
  const map = wire ? doc.maps?.[wiredId(wire).id] : undefined;
  if (!map) return { height: null, normal: null, maps: [], notes: [] };
  const maps = mapsUnder(doc, { bump: wire! });
  const notes: string[] = [];
  if (typeof material.userData.materialX === "string") {
    const { height, others } = materialXHeight(material, doc, wire);
    const code = maps.filter((m) => m.type === "code").map((m) => m.name);
    if (code.length) notes.push(`${code.join(", ")}: a Code Map isn't drawn beside MaterialX maps, so its part of the relief is level.`);
    if (map.type === "code") return { height: null, normal: null, maps, notes };
    if (!height) notes.push(`${map.name} is a normal, not a height: wire a height through a MaterialX Bump to have one.`);
    else if (others.length) notes.push(`${others.join(", ")}: a normal under the bump whose height can't be told, so the height is the bump's alone.`);
    return { height, normal: (material as { normalNode?: ColorNode }).normalNode ?? null, maps, notes };
  }
  const ctx: NodeContext = { doc, textureOf: (id, colorData) => textureOf(doc, id, colorData), facing: true };
  const normal = normalOf(ctx, map.id, 1);
  if (normal) return { height: null, normal, maps, notes: [`${map.name} is a normal map, not a height.`] };
  const made = heightOf(ctx, map.id, scale);
  if (!made) return { height: null, normal: null, maps, notes: [`${map.name} draws nothing to read a height from.`] };
  if (!maps.some((m) => m.type === "code")) notes.push(isTextureMap(map) || breaksUp(map) ? pictureNote(map.name, scale) : `${map.name} isn't drawn as relief in the views: its values are taken as heights in the scene's unit, times ${Number(scale.toPrecision(4))}.`);
  return { ...made, maps, notes };
}

/** The relief of a material no record made, from three's own slots. */
function plainRelief(m: THREE.MeshPhysicalMaterial & OwnNormal): Relief {
  if (m.normalNode) return { height: null, normal: m.normalNode, maps: [], notes: [`${m.name || "A material"} draws its normal with a shader of its own, with no height.`] };
  if (m.normalMap) {
    const { x, y } = m.normalScale;
    const colour = texture(m.normalMap);
    return { height: null, normal: m.normalMap.channel && x === y ? normalAlong(colour, x, m.normalMap.channel) : normalMap(colour, vec2(x, y)), maps: [], notes: [`${m.name || "A material"} has a normal map, not a height.`] };
  }
  if (!m.bumpMap) return { height: null, normal: null, maps: [], notes: [] };
  const height: ColorNode = texture(m.bumpMap).r.mul(m.bumpScale);
  return { height, normal: leaning(dFdx(height), dFdy(height)), maps: [], notes: [pictureNote(m.bumpMap.name || "Its bump image", m.bumpScale)] };
}
const pictureNote = (name: string, scale: number) => `${name} is a picture, whose relief the views draw by the pixel, however near: here its white is ${Number(scale.toPrecision(4))} of the scene's units over its black.`;

/** A material's Bitmaps with Break Up Tiling, by name: what a renderer reading its images alone draws repeating (`userData.brokenUp`). */
function setRepeating(m: THREE.Material, doc: SceneDocument, record: MaterialRecord): void {
  const names = [...new Set(mapsUnder(doc, record.maps).filter(breaksUp).map((map) => map.name))];
  if (names.length) m.userData.brokenUp = names;
  else delete m.userData.brokenUp;
}

/** The slots the views draw, for a renderer that runs their maps' own functions: null for a material with no Code Map and no Break Up Tiling under it. */
function ownMapsOf(doc: SceneDocument, record: MaterialRecord) {
  const under = mapsUnder(doc, record.maps);
  if (!under.some((m) => m.type === "code" || breaksUp(m))) return null;
  const s = surfaceOf(record);
  const wire = (slot: DrawnSlot, name: string, color = false) => ({ slot, wire: record.maps[name] as string | undefined, color });
  const wires = [wire("base", s.base, true), wire("rough", s.rough.slot), wire("metal", s.metal.slot), wire("emit", s.emit, true), wire("cutout", s.cutout)];
  if (record.type === "openPBR") wires.push(wire("coat", "coat_weight"), wire("coatRough", "coat_roughness"), wire("specular", "specular_color", true), wire("fuzz", "fuzz_color", true), wire("transmission", "transmission_weight"));
  const bump = record.maps[s.bump.slot];
  const map = bump ? doc.maps?.[wiredId(bump).id] : undefined;
  // As the views read it: a normal map's image, a height in the scene's unit where a Code Map is under it.
  const normal = map ? NORMAL_MAPS[map.type] : undefined;
  let scale = s.bump.scale;
  const missing: string[] = [];
  if (map && normal) {
    scale = num(setting(map.params, specOf(map.type), normal.strength));
    wires.push({ slot: "normal", wire: map.maps[normal.image], color: false });
  } else if (map && bump && mapsUnder(doc, { bump }).some((m) => m.type === "code")) wires.push({ slot: "height", wire: bump, color: false });
  else if (map) missing.push(`${map.name} (${specOf(map.type)?.label ?? map.type}, as a height)`);
  const drawn = readDrawnMaps(doc, wires, scale, (id, colorData) => textureOf(doc, id, colorData), (v) => colorOf(v));
  drawn.without.push(...missing);
  return drawn;
}

type Scattering = { scatterStrength?: number; multiscatterColor?: THREE.Color; scatterAnisotropy?: number };

/**
 * OpenPBR's volume scattering, for the tracers that read the proposed KHR_materials_scatter fields on a physical
 * material (three-gpu-pathtracer): `scatterStrength`, `multiscatterColor`, `scatterAnisotropy`, inside a transmissive
 * volume whose extinction is its attenuation. Raster ignores them.
 * - Transmission scatter (glass, liquids with a cloud in them): the scatter colour inside the transmission's volume.
 * - Subsurface (wax, skin, marble): OpenPBR draws it as a volume under a dielectric surface, its mean free path the
 *   radius times each channel's scale. Making the material transmit would turn the views glassy, so it goes in
 *   `userData.subsurface` (weight, colour, mean free path per channel, anisotropy) and the tracer makes its own
 *   transmissive copy (threeGpuPathtracer.ts).
 */
function scatterOnto(m: THREE.MeshPhysicalMaterial | MeshPhysicalNodeMaterial, record: MaterialRecord | null) {
  const target = m as typeof m & Scattering;
  const spec = record ? specOf(record.type) : undefined;
  const q = (name: string) => (record ? num(setting(record.params, spec, name)) : 0);
  const c = (name: string) => color(record ? setting(record.params, spec, name) : "#000000");
  const scatter = c("transmission_scatter");
  const scatters = !!record && q("transmission_weight") > 0 && q("transmission_depth") > 0 && scatter.r + scatter.g + scatter.b > 0;
  target.scatterStrength = scatters ? 1 : 0;
  target.multiscatterColor = scatters ? scatter : new THREE.Color(1, 1, 1);
  target.scatterAnisotropy = scatters ? q("transmission_scatter_anisotropy") : 0;
  const weight = q("subsurface_weight");
  if (record && weight > 0) {
    const scale = c("subsurface_radius_scale");
    const radius = Math.max(q("subsurface_radius"), 1e-4);
    m.userData.subsurface = {
      weight,
      color: c("subsurface_color").toArray(),
      meanFreePath: [scale.r, scale.g, scale.b].map((k) => Math.max(radius * k, 1e-4)),
      anisotropy: q("subsurface_scatter_anisotropy"),
    };
  } else delete m.userData.subsurface;
}

/** A code map's function. */
export const codeOf = (map: MapRecord): string => String(setting(map.params, specOf(map.type), "code") ?? "");

/** What a record says, with what it wires and what those wire, as a file's material is compared to what was read. */
export function materialState(doc: SceneDocument, id: Id, depth = 0): string {
  const record = doc.materials?.[id] ?? doc.maps?.[id];
  if (!record || depth > 16) return "";
  return JSON.stringify([record.type, record.params, Object.entries(record.maps).map(([slot, m]) => [slot, materialState(doc, m, depth + 1)])]);
}

const MATERIAL_IDS = 128;
const noMaterial = new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 0.7, side: THREE.DoubleSide });

/**
 * A Multi/Sub-Object as three takes it: an array by the geometry's material id, which counts from 0 where Max's panel
 * says ID 1. An id with no slot wraps round the slots there are, by their place in the list, as Max's does.
 */
function multiFor(doc: SceneDocument, record: MaterialRecord, depth: number): THREE.Material[] {
  const count = Math.max(1, Math.round(Number(record.params.count ?? 4)));
  // A file's IDs may have gaps; one made here has them all.
  const ids = Array.isArray(record.params.slotIds) ? (record.params.slotIds as number[]) : Array.from({ length: count }, (_, k) => k + 1);
  const shown = (id: number, geometryId: number) => {
    const slot = record.maps[`slot${id}`];
    const m = slot && depth < 8 ? materialFor(doc, slot, { depth: depth + 1 }) : null;
    return Array.isArray(m) ? (m[geometryId] ?? noMaterial) : (m ?? noMaterial);
  };
  return Array.from({ length: MATERIAL_IDS }, (_, k) => shown(ids.includes(k + 1) ? k + 1 : ids[k % ids.length]!, k));
}

/**
 * The three material for a node's material, made or brought up to date. With `keepFile`, null for a file's material
 * still as it was read: the loader's own shows.
 */
export function materialFor(doc: SceneDocument, id: Id, options: { keepFile?: boolean; depth?: number } = {}): THREE.Material | THREE.Material[] | null {
  const record = doc.materials?.[id];
  if (!record) return null;
  if (options.keepFile && record.file && record.file.state === materialState(doc, id)) return null;
  if (record.type === "multi") return multiFor(doc, record, options.depth ?? 0);
  // The maps' settings count too: a map edited changes the material.
  // And its own images arriving late, in a shared scene. Its own alone: remade for any image that came, a scene's materials lost
  // the shaders compiled for them, and the next frame compiled them all over again.
  // And a code map's function passing the compiler, or not.
  const under = mapsUnder(doc, record.maps);
  const jsonWith = (maps: MapRecord[]) => JSON.stringify([under.filter(isBitmap).map((m) => images.keyOf(m)), record, maps, under.map((m) => imageArrivals.get(m.id) ?? 0), under.map((m) => (m.type === "code" ? codeMapState(codeOf(m)) : 0))]);
  const json = jsonWith(under);
  // An OpenPBR material wiring MaterialX maps: its MaterialX document, compiled by three's loader (materialx.ts).
  if (drawsThroughMaterialX(doc, record)) {
    let held = materials.get(id);
    if (!held || held.json !== json || !held.fromMaterialX) {
      // The version before (and any replaced while it compiled) stays, still showing, until the new one has compiled;
      // then all of it is freed together. Without a compiler, it goes now, as before.
      const before = held ? (held.shown ?? held.material) : null;
      const old = held ? [...(held.retired ?? []), held.material, ...(held.twin ? [held.twin] : [])] : [];
      // Each keeps its twin while it may still show: a render taken meanwhile reads it.
      if (!compileAhead) for (const m of old) { twins.delete(m); m.dispose(); }
      // The renderers that read three's ordinary materials take the record's constants until they read MaterialX;
      // MuTracer and boa-ray read the graph from the document itself, on whichever they are handed.
      const twin = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide });
      update(doc, record, twin);
      // A graph has no node for a Code Map: the views draw it as its input's constant, and a render does and names it.
      setDrawnMaps(twin, null);
      const codeMapsLeftOut = under.filter((m) => m.type === "code").map((m) => m.name);
      if (codeMapsLeftOut.length) twin.userData.codeMapsLeftOut = codeMapsLeftOut;
      const build = () => {
        const { material, problems, text } = materialXMaterial(doc, record);
        const drawn = (material ?? new MeshPhysicalNodeMaterial()) as unknown as THREE.MeshPhysicalMaterial;
        Object.assign(drawn, { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, name: record.name });
        drawn.userData.record = { type: record.type, params: record.params };
        sources.set(drawn, { doc, record });
        drawn.userData.mutracerOpenPBR = mutracerOpenPBR(record);
        drawn.userData.materialX = text;
        // The document as the tracers read it (materialx.ts, MaterialXOptions.tracers): MuTracer, boa-ray's .vrscene.
        drawn.userData.materialXForTracers = materialXDocument(doc, record, "material", { tracers: true });
        // And for boa-ray and V-Ray, whose world is Max's (the .vrscene).
        drawn.userData.materialXForMax = materialXDocument(doc, record, "material", { tracers: true, maxAxes: true });
        // The plain colours under the graph (its nodes take their place in the views): what a reader that drops the
        // graph, or a renderer reading three's ordinary inputs, falls back to (a test model traced white without them, 2026-12-13).
        drawn.color.copy(twin.color);
        drawn.roughness = twin.roughness;
        drawn.metalness = twin.metalness;
        drawn.userData.attributes = attributesRead(doc, record.id);
        if (codeMapsLeftOut.length) drawn.userData.codeMapsLeftOut = codeMapsLeftOut;
        setRepeating(drawn, doc, record);
        // Its images are data URLs (Max maps baked as the views draw them): MuTracer fetches an image only given a base.
        // One no path can be read from, so a file the scene names isn't looked for on the page's site.
        if (text.includes("data:image")) drawn.userData.materialXBase = "data:,";
        // A normal map, tangent or bitangent node reads the geometry's tangents, which a mesh lacking them gets (sceneView).
        drawn.userData.needsTangents = /<(normalmap|tangent|bitangent|bump)\b/.test(text);
        if (problems.length) drawn.userData.materialXProblems = problems;
        twins.set(drawn, twin);
        return drawn;
      };
      if (!compileAhead) {
        const drawn = build();
        twin.userData.materialX = drawn.userData.materialX;
        twin.userData.materialXForTracers = drawn.userData.materialXForTracers;
        twin.userData.materialXForMax = drawn.userData.materialXForMax;
        twin.userData.materialXBase = drawn.userData.materialXBase;
        held = { json, material: drawn, twin, fromMaterialX: true };
        materials.set(id, held);
      } else {
        // Compiled in the background: it shows its twin, or the version before an edit, until it is ready.
        twin.userData.materialX = materialXDocument(doc, record, "material");
        twin.userData.materialXForTracers = materialXDocument(doc, record, "material", { tracers: true });
        twin.userData.materialXForMax = materialXDocument(doc, record, "material", { tracers: true, maxAxes: true });
        if (twin.userData.materialX.includes("data:image")) twin.userData.materialXBase = "data:,";
        const made: NonNullable<typeof held> = { json, material: twin, twin, fromMaterialX: true, shown: before ?? twin, retired: old };
        held = made;
        materials.set(id, made);
        const show = () => {
          // A later edit replaced this version before it compiled: that one shows when its own compile ends.
          if (materials.get(id) !== made) return;
          for (const m of made.retired ?? []) {
            twins.delete(m);
            m.dispose();
          }
          delete made.shown;
          delete made.retired;
          onCompiled(id);
        };
        made.material = build();
        compiling.add(made);
        void compileAhead(made.material, made.shown!)
          .then(show, show)
          .finally(() => compiling.delete(made));
      }
    }
    return held.shown ?? held.material;
  }
  // A material reading the geometry's attributes is a node material (the views' WebGPU renderer draws both).
  const nodes = needsNodes(doc, record);
  let made = materials.get(id);
  if (made?.fromMaterialX) {
    for (const m of made.retired ?? []) m.dispose();
    made.material.dispose();
    made.twin?.dispose();
    twins.delete(made.material);
    materials.delete(id);
    made = undefined;
  }
  if (made && nodes !== made.material instanceof MeshPhysicalNodeMaterial) {
    made.material.dispose();
    made.twin?.dispose();
    twins.delete(made.material);
    made = undefined;
  }
  if (!made) {
    const options = { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
    made = {
      json: "",
      material: nodes ? (new MeshPhysicalNodeMaterial(options) as unknown as THREE.MeshPhysicalMaterial) : new THREE.MeshPhysicalMaterial({
        // Back faces are drawn, as Max's views draw them unless an object asks for Backface Cull.
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    };
    materials.set(id, made);
  }
  if (made.json !== json) {
    const without = nodes ? jsonWith(under.map(mapWithoutValues)) : "";
    if (made.nodes && made.nodes.json === without) {
      giveCodeValues(doc, made.nodes.values);
      sources.set(made.material, { doc, record });
      setDrawnMaps(made.material, ownMapsOf(doc, record));
      // For what looks at the version (cast shadows, a look's own copy); three finds the nodes the same and keeps the shader.
      made.material.needsUpdate = true;
    } else {
      const values: CodeValues = new Map();
      update(doc, record, made.material, values);
      if (nodes) made.nodes = { json: without, values };
      else delete made.nodes;
    }
    // A node material's plain twin for the renderers that read three's ordinary materials.
    if (made.material instanceof MeshPhysicalNodeMaterial) {
      made.twin ??= new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide });
      update(doc, record, made.twin);
      twins.set(made.material, made.twin);
    }
    made.json = json;
  }
  return made.material;
}

/** What a map alone is drawn as: its plain value with no light, or a plain grey surface with it in one place. */
export type MapUse = "value" | "colour" | "roughness" | "metalness" | "height" | "emission";
/**
 * A material that shows one map by itself, made afresh for one picture (its maker disposes it). `range`: the values a
 * plain value draws black and white, and `reads` what slot it is read for (an image's numbers aren't its colours). A height is in the scene's unit, as in a bump slot of amount 1.
 */
export function swatchMaterial(doc: SceneDocument, id: Id, as: MapUse, range: [number, number] = [0, 1], reads: Exclude<MapUse, "value"> = "colour"): THREE.Material {
  const ctx: NodeContext = { doc, textureOf: (map, colorData) => textureOf(doc, map, colorData) };
  const slot = as === "value" ? reads : as;
  const node = mapNode(ctx, id, slot === "colour" || slot === "emission") ?? vec3(0.5);
  if (as === "value") {
    const flat = new MeshBasicNodeMaterial({ side: THREE.DoubleSide });
    // The whole fragment: a material's own output holds what is under 0 at 0, and what is no number.
    flat.fragmentNode = vec4(vec3(node).sub(range[0]).div(range[1] - range[0] || 1), 1);
    return flat;
  }
  const m = new MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, color: as === "emission" ? 0x000000 : as === "metalness" ? 0xd0b080 : 0x9a9a9a, roughness: 0.5 });
  if (as === "colour") m.colorNode = node;
  else if (as === "roughness") m.roughnessNode = luminance(node);
  else if (as === "metalness") m.metalnessNode = luminance(node);
  else if (as === "emission") m.emissiveNode = node;
  else m.normalNode = normalOf(ctx, id, 1) ?? bumpNode(ctx, id, 1);
  return m;
}

/**
 * Once the compiler has read every function under these materials, each brought up to date with what it found; null when it has
 * already. Until then they draw a flat colour, and shaders compiled ahead for that are not those they are drawn with.
 */
export function codeMapsRead(worn: readonly THREE.Material[]): Promise<void> | null {
  const waits = worn.flatMap((material) => {
    const { doc, record } = sources.get(material) ?? {};
    const code = doc && record ? mapsUnder(doc, record.maps).filter((m) => m.type === "code").map(codeOf).filter((c) => codeMapState(c) === "checking") : [];
    return code.length ? [{ material, code }] : [];
  });
  if (!waits.length) return null;
  return Promise.all([...new Set(waits.flatMap((w) => w.code))].map(checkCodeMap)).then(() => {
    for (const { material } of waits) {
      // As it is now: it may have been edited, or freed.
      const { doc, record } = sources.get(material)!;
      if (materials.get(record.id)?.material === material && doc.materials?.[record.id]) materialFor(doc, record.id);
    }
  });
}

/** Brings every made material up to date with the document (records edited in place). */
export function syncMaterials(doc: SceneDocument): void {
  for (const id of materials.keys()) if (doc.materials?.[id]?.type !== "multi" && doc.materials?.[id]) materialFor(doc, id);
}
