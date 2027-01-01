// The scene as a .vrscene, the text boa-ray renders (as V-Ray's exporter writes it from 3ds Max): every
// mesh a view draws as a GeomStaticMesh under a Node, its material as a BRDFVRayMtl (colour,
// roughness, metalness, a colour map), the camera as a RenderView, and the light: a dome for the
// studio light the views use and one rectangle key light for shadows, both placed from the scene's
// bounds until the scene has lights of its own. Coordinates are Max's (Z up), as in a file from Max.
import { shiningOf, sunAndSky } from "@3js-studio/renderers/sky";
import type { MeshData } from "@3js-studio/renderers/vrmesh";
import { LAYER } from "@3js-studio/viewport";
import type { BoaRayFile } from "@boxofapps/ray-wasm";
import { directCone, type Params, type RenderFlags, VRAY_DEFAULTS, type VRayObjectProperties } from "@3js-studio/scene";
import { BREAK_UP_FUNCTIONS, codeMapForRay, colorOf, type DrawnMap, type DrawnMaps, drawnMapsOf, isPlaceholder, patchShape, RAMP_TYPES, rampFlags, sceneTime } from "@3js-studio/materials";
import * as THREE from "three";

import { assetOf } from "../materials/assets.ts";
import { meanOffPage, pngOffPage } from "../offPage.ts";
import { originalOf } from "../projectFolder.ts";
import type { DensityMap, FogVolume } from "../lightView.ts";
import type { FileVolume } from "../volumes/fileVolume.ts";
import { realPathOf } from "../project/resolver.ts";
import { turnedByAngle, uvMatrixOf } from "../texturePlace.ts";
import { fogGeometry } from "./fogGeometry.ts";
import { plainMaterialOf } from "./renderMaterial.ts";

/** three's world (Y up) to Max's (Z up). */
const THREE_TO_MAX = new THREE.Matrix4().makeRotationX(Math.PI / 2);

/** A Physical Camera's lens: millimetres, and its shift as Max's (frame widths, + moves the image right and up), which V-Ray's offsets are. */
export interface Lens {
  focalLength: number;
  filmWidth: number;
  shiftX: number;
  shiftY: number;
  /** Depth of field, when the camera has it on: the f-number and the focus distance in scene units. */
  fNumber?: number;
  focusDistance?: number;
}

/** A node's Object Properties: its render flags and V-Ray's own. */
export interface ObjectFlags {
  render: RenderFlags;
  vray: VRayObjectProperties;
}

export interface VrsceneOptions {
  /** Metres in one unit of the scene (its System Unit): V-Ray's meters_scale. Inches when left out, as Max's default. */
  metresPerUnit?: number;
  width: number;
  height: number;
  camera: THREE.PerspectiveCamera;
  /** The lens of a camera rendered through (Max's Physical Camera): written as V-Ray's CameraPhysical. */
  lens?: Lens | null;
  /** Whether a mesh renders (its node's and its layers' Renderable); all do when left out. */
  renders?: (o: THREE.Object3D) => boolean;
  /** A mesh's node's render flags and V-Ray properties (Object Properties); Max's and V-Ray's defaults when left out. */
  properties?: (o: THREE.Object3D) => ObjectFlags | null;
  /**
   * The scene's lights: their kind and settings (`@3js-studio/scene` lights.ts), object space in the world, and their node's
   * Object Properties as `properties` gives a mesh's.
   */
  lights?: { id: string; type: string; params: Params; space: THREE.Matrix4; properties?: ObjectFlags | null }[];
  /**
   * MaterialX graphs left out, each material written plain (its own base colour, roughness and metalness), its name in
   * `Vrscene.plain`: all of them (true: the light bake), or for boa-ray forced onto the GPU ("gpu") only those its kernel
   * doesn't draw, so the rest of the scene can be seen there: a graph that reads an image, and one on another UV channel than
   * the rest of its mesh. The kernel has one UV channel a mesh, so with either, where a mesh's maps read more they all go on
   * channel 1 (`Vrscene.onFirst`).
   */
  withoutMaterialX?: boolean | "gpu";
  /**
   * Code Maps left out, each slot at its own value: for V-Ray, which has no plugin for one, and for boa-ray's light bake,
   * which refuses a scene that holds one. Their materials' names go in `Vrscene.plain`.
   */
  withoutCodeMaps?: boolean;
  /** A map channel to write beside channel 1, as it is (v up), on the meshes that have it: the bake's UVs, 2. */
  bakeChannel?: number;
  /** The materials' pictures smaller, each side divided by this (textureSize.ts); whole when left out. */
  textureSize?: number;
  /** Bounces a path may take (Render Setup's): how often light scatters in fog. */
  maxDepth?: number;
  /** Render Setup's GI caustics, written into SettingsGI; both on when left out, as V-Ray for 3ds Max starts. */
  caustics?: { reflect: boolean; refract: boolean };
  /**
   * Another material for a mesh: its graph as images, for boa-ray's GPU. Its maps read the channel in `userData.mapChannel`
   * as it is.
   */
  standIn?: (o: THREE.Object3D) => THREE.Material | undefined;
  /** A name for a mesh that stays the same from frame to frame (its node's id); counted when left out. */
  nameOf?: (o: THREE.Object3D) => string | undefined;
  /**
   * Volumes from OpenVDB files (Volume Grids), which a renderer reads from disk by their path: left out when this is unset (the page's own
   * renderers can't reach the files); `frame` names the file of the frame shown, `sequence` keeps the path's # for the
   * renderer to fill frame by frame (a range, rendered with boa-ray's `--frames`); `page` is the tab's boa-ray, which is
   * sent each file's bytes under a name of its own (`volumes` in what is written, for the page to read and send).
   */
  volumeFiles?: "frame" | "sequence" | "page";
}

const pnum = (p: Params, name: string, d: number) =>
  typeof p[name] === "number" ? (p[name] as number) : d;
const pcolor = (p: Params) =>
  color(new THREE.Color(typeof p.color === "string" ? p.color : "#ffffff"));

/** A scene light as boa-ray reads it (V-Ray's plugins): area lights as LightRectangle, the rest by kind. */
/** The file a Sun's sky goes to boa-ray as: one name for each image. */
const skyFileName = (key: string) => `sky_${hashOf(key)}.hdr`;
function hashOf(text: string): string {
  let h = 7;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return h.toString(16).replace("-", "n");
}

/** An id as a plugin's name: the same in every frame, so a frame can be told from the next by its plugins. */
const plainName = (id: string) => id.replace(/\W/g, "_");
/** A light's name in the scene; a Sun's sky is this with `_sky`. */
export const lightName = (id: string) => `light_${plainName(id)}`;
/** A name for a light's file in the scene text: its hash keeps two of one name apart, and only plain characters go in. */
const assetFileName = (key: string, name: string) => `${key.slice(0, 12)}_${name.replace(/[^\w.-]/g, "_")}`;

/** Whether the camera and reflections see a node, by its Object Properties (Max's and V-Ray's). */
export const seenOf = (p: ObjectFlags | null | undefined) => ({ camera: p?.render.visibleToCamera ?? true, reflections: (p?.render.visibleToReflections ?? true) && (p?.vray.visibleToReflections ?? true) });

function lightPlugins(l: NonNullable<VrsceneOptions["lights"]>[number], withSky = false): VrPlugin[] {
  const p = l.params;
  const name = lightName(l.id);
  const placed = transform(THREE_TO_MAX.clone().multiply(l.space));
  const light = { transform: placed, color: pcolor(p), intensity: num(pnum(p, "intensity", 1)) };
  const flag = (n: string) => (p[n] === true ? "1" : "0");
  // Hidden from the camera or from reflections by its Object Properties: V-Ray's own switches for a light, which has no MtlRenderStats.
  const seen = seenOf(l.properties);
  const invisible = seen.camera ? flag("invisible") : "1";
  const domeSeen = { invisible: seen.camera ? "0" : "1", ...(!seen.reflections && { affectReflections: "0" }) };
  // Affect Diffuse and Specular: V-Ray's switch, off at 0, with its contribution where the amount isn't whole.
  const affect = (name: string, contribution: string) => {
    const amount = pnum(p, name, 1);
    return amount === 1 ? {} : { [name]: amount > 0 ? "1" : "0", ...(amount > 0 && { [contribution]: num(amount) }) };
  };
  const affects = { ...affect("affectDiffuse", "diffuse_contribution"), ...affect("affectSpecular", "specular_contribution"), ...((p.affectReflections === false || !seen.reflections) && { affectReflections: "0" }) };
  const base = { ...light, ...affects };
  switch (l.type) {
    case "planeLight":
      return [plugin("LightRectangle", name, {
        ...base,
        u_size: num(pnum(p, "width", 0) / 2),
        v_size: num(pnum(p, "length", 0) / 2),
        units: "0",
        directional: num(pnum(p, "directional", 0)),
        directional_strength: num(pnum(p, "directionalStrength", 0.9)),
        doubleSided: flag("doubleSided"),
        invisible,
      })];
    case "discLight":
      return [plugin("LightRectangle", name, {
        ...base,
        is_disc: "1",
        u_size: num(pnum(p, "radius", 0)),
        v_size: num(pnum(p, "radius", 0)),
        units: "0",
        directional: num(pnum(p, "directional", 0)),
        directional_strength: num(pnum(p, "directionalStrength", 0.9)),
        doubleSided: flag("doubleSided"),
        invisible,
      })];
    case "sphereLight":
      return [plugin("LightSphere", name, {
        ...base,
        radius: num(pnum(p, "radius", 0)),
        units: "0",
        invisible,
      })];
    case "domeLight": {
      const image = typeof p.image === "string" ? assetOf(p.image) : undefined;
      // Wrapped round the scene, by the renderer's own environment mapping.
      const sky = image
        ? [
            plugin("BitmapBuffer", `${name}_bitmap`, { file: `"${assetFileName(p.image as string, image.name)}"`, color_space: /\.(hdr|exr)$/i.test(image.name) ? "0" : "2", filter_type: "1" }),
            // V-Ray's spherical layout (what Max writes for VRayHDRI, and what boa-ray reads) turns the other way round Z
            // from three's, which the views use: mirrored back by the transform. Checked in boa-ray.
            plugin("UVWGenEnvironment", `${name}_uvw`, { mapping_type: '"spherical_vray"', uvw_transform: "Transform(Matrix(Vector(1, 0, 0), Vector(0, -1, 0), Vector(0, 0, 1)), Vector(0, 0, 0))" }),
            plugin("TexBitmap", `${name}_tex`, { bitmap: `${name}_bitmap`, uvwgen: `${name}_uvw` }),
          ]
        : [];
      return [
        ...sky,
        plugin("LightDome", name, {
          color: pcolor(p),
          intensity: base.intensity,
          ...domeSeen,
          // The whole sphere, as the views and the GPU tracers wrap an environment (V-Ray's default is the upper half).
          dome_spherical: "1",
          ...(image && { use_dome_tex: "1", dome_tex: `${name}_tex` }),
        }),
      ];
    }
    case "iesLight": {
      const web = typeof p.ies === "string" ? assetOf(p.ies) : undefined;
      if (!web) return [plugin("LightOmni", name, { ...base, units: "0", decay: "2", shadows: "1" })];
      return [plugin("LightIES", name, { transform: placed, color: pcolor(p), photometric_scale: num(pnum(p, "intensity", 1)), ies_file: `"${assetFileName(p.ies as string, web.name)}"` })];
    }
    case "omniLight":
      return [plugin("LightOmni", name, { ...base, units: "0", decay: "2", shadows: "1" })];
    case "spotLight": {
      // Max's Hotspot and Falloff are full angles; V-Ray's cone is the falloff, faded inward to the hotspot.
      const falloff = THREE.MathUtils.degToRad(pnum(p, "falloff", 45));
      const hotspot = Math.min(THREE.MathUtils.degToRad(pnum(p, "hotspot", 43)), falloff);
      return [plugin("LightSpot", name, {
        ...base,
        units: "0",
        decay: "2",
        shadows: "1",
        coneAngle: num(falloff),
        penumbraAngle: num(-(falloff - hotspot) / 2),
        falloffType: "1",
      })];
    }
    case "directLight": {
      const cone = directCone(p);
      if (!cone) return [plugin("LightDirect", name, { ...base, shadows: "1" })];
      // Max's Light Cone, as V-Ray for 3ds Max writes a Direct light: radii in scene units, the rectangle's height its width over the
      // aspect. What it lands is π times its intensity, where a LightDirect's is its intensity.
      return [plugin("LightDirectMax", name, {
        ...base,
        intensity: num(pnum(p, "intensity", 1) / Math.PI),
        shadows: "1",
        overshoot: "0",
        hotspot: num(cone.hot[0]),
        fallsize: num(cone.fall[0]),
        shape_type: cone.shape === "rectangle" ? "1" : "0",
        rect_aspect: num(cone.fall[0] / Math.max(cone.fall[1], 1e-9)),
      })];
    }
    case "sunLight": {
      const made = sunAndSky(p, shiningOf(l.space));
      const sun = plugin("LightDirect", name, { transform: placed, color: color(made.color), intensity: num(made.intensity), shadows: "1" });
      if (!made.texture || !withSky) return [sun];
      // The sky (@3js-studio/renderers/sky) as a dome, from its .hdr, which goes with the scene as a bitmap does.
      return [
        sun,
        plugin("BitmapBuffer", `${name}_sky_bitmap`, { file: `"${skyFileName(made.key)}"`, color_space: "0", filter_type: "1" }),
        // V-Ray's spherical layout; the image is written mirrored into it (sky.ts).
        plugin("UVWGenEnvironment", `${name}_sky_uvw`, { mapping_type: '"spherical_vray"' }),
        plugin("TexBitmap", `${name}_sky_tex`, { bitmap: `${name}_sky_bitmap`, uvwgen: `${name}_sky_uvw` }),
        plugin("LightDome", `${name}_sky`, { color: "Color(1, 1, 1)", intensity: "1", ...domeSeen, dome_spherical: "1", use_dome_tex: "1", dome_tex: `${name}_sky_tex` }),
      ];
    }
  }
  return [];
}

export interface Vrscene {
  plugins: VrPlugin[];
  /** Bitmaps the scene names, by file name; `files` keeps every one made so far, so an edit sends only new ones. */
  files: BoaRayFile[];
  /** The materials written plain, their graphs left out (`withoutMaterialX`, `withoutCodeMaps`). */
  plain?: string[];
  /** The materials written as their MaterialX graphs, their names by plugin. */
  graphs?: Record<string, string>;
  /** The materials whose maps all went on map channel 1, a mesh of theirs reading more than one (`withoutMaterialX`). */
  onFirst?: string[];
  /** The studio's map each `BoaCodeMap` plugin is and its function (whole; `before`: how many characters it was sent with in front), with the material it is on, by the plugin's name: whose mistake a renderer's `problems` tell of. */
  codeMaps?: Record<string, { id: string; source: string; before?: number; material: string }>;
  /** The Bitmaps with Break Up Tiling written repeating, by their names: beside MaterialX maps, and wherever the maps go as plain images. */
  repeating?: string[];
  /** Maps left out beside or under Code Maps and Bitmaps with Break Up Tiling (@3js-studio/materials, `DrawnMaps.without`), by the material's name. */
  without?: { material: string; maps: string[] }[];
  /** Each Node written, with the mesh it is: what a bake names its objects by. */
  nodes: { node: string; mesh: THREE.Object3D }[];
  /**
   * With `volumeFiles` "page": the volume files the scene names, each by the name it gives it (`name`, unique to the file)
   * and the path of the frame shown, which the page reads and sends as a file of that name.
   */
  volumes?: { name: string; path: string }[];
}

/**
 * The name a volume file goes by in the tab's boa-ray, which is sent files by name: the frame's real path as one name
 * (a drive D's `shot/assets/volumes/steam.0224.vdb` as `vol_D_shot_assets_volumes_steam.0224.vdb`), so two files of one name in
 * two folders or projects stay two, and each frame is a file of its own.
 */
export const VOLUME_FILE = "vol_";
export const pageVolumeName = (framePath: string) => `${VOLUME_FILE}${framePath.replaceAll("\\", "/").replace(/^[A-Za-z]:/, (d) => d[0]!).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+/, "")}`;

const num = (n: number) => (Number.isFinite(n) ? String(+n.toPrecision(7)) : "0");
const vec = (x: number, y: number, z: number) => `Vector(${num(x)}, ${num(y)}, ${num(z)})`;

/**
 * Meshes as V-Ray's own binary lists (`ListVectorHex`, `ListIntHex`: a little-endian dump in hex), which V-Ray and
 * boa-ray both read: written and read without turning every number into text and back. A 2-million-triangle scene spent
 * most of boa-ray's 37 s start reading `ListVector(Vector(…), …)` (2026-12-12).
 */
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0").toUpperCase());
function hexOf(bytes: Uint8Array): string {
  const out = new Array<string>(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = HEX[bytes[i]!]!;
  return out.join("");
}
const vectorsHex = (values: Float32Array) => `ListVectorHex("${hexOf(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))}")`;
const intsHex = (values: Int32Array | Uint32Array) => `ListIntHex("${hexOf(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))}")`;
const color = (c: THREE.Color, k = 1) => `Color(${num(c.r * k)}, ${num(c.g * k)}, ${num(c.b * k)})`;
/**
 * The material wrapped as V-Ray's exporter wraps it for an object's properties: MtlWrapper for V-Ray's
 * GI and matte settings, then MtlRenderStats for which rays see it (Max's Visible to Camera, to
 * Reflection/Refraction and Cast Shadows, and V-Ray's own visibility). Unwrapped at the defaults.
 */
/**
 * What a mesh tells its renderer by name, as Max's User Defined properties reach V-Ray: `userData.userAttributes`, V-Ray's
 * `name=value;` list, on the mesh's Node (a plugin's mesh sets it: Dust's motes ask boa-ray to join them to the lens).
 */
function userAttributesOf(mesh: THREE.Object3D): { user_attributes?: string } {
  const a = mesh.userData.userAttributes;
  return typeof a === "string" && a && !/["\\]/.test(a) ? { user_attributes: `"${a}"` } : {};
}

function wrapForProperties(out: VrPlugin[], name: string, mtl: string, p: ObjectFlags | null): string {
  if (!p) return mtl;
  const v = p.vray;
  const flag = (on: boolean) => (on ? "1" : "0");
  const wrapper = v.matte || v.generateGI !== VRAY_DEFAULTS.generateGI || v.receiveGI !== VRAY_DEFAULTS.receiveGI;
  if (wrapper) {
    const c = new THREE.Color(v.shadowColor);
    out.push(
      plugin("MtlWrapper", `${name}_wrapper`, {
        base_material: mtl,
        generate_gi: num(v.generateGI),
        receive_gi: num(v.receiveGI),
        matte_surface: flag(v.matte),
        alpha_contribution: num(v.alphaContribution),
        shadows: flag(v.shadows),
        affect_alpha: flag(v.affectAlpha),
        shadow_tint_color: `Color(${num(c.r)}, ${num(c.g)}, ${num(c.b)})`,
        shadow_brightness: num(v.shadowBrightness),
        reflection_amount: num(v.reflectionAmount),
        refraction_amount: num(v.refractionAmount),
        gi_amount: num(v.giAmount),
        no_gi_on_other_mattes: flag(v.noGIOnOtherMattes),
      }),
    );
    mtl = `${name}_wrapper`;
  }
  const seen = { ...seenOf(p), refractions: p.render.visibleToReflections && v.visibleToRefractions, gi: v.visibleToGI, shadows: p.render.castShadows };
  // Only when some ray is kept from it (Renderable is decided before; Receive Shadows has no setting here).
  if (Object.values(seen).some((on) => !on)) {
    out.push(
      plugin("MtlRenderStats", `${name}_stats`, {
        base_mtl: mtl,
        camera_visibility: flag(seen.camera),
        reflections_visibility: flag(seen.reflections),
        refractions_visibility: flag(seen.refractions),
        gi_visibility: flag(seen.gi),
        shadows_visibility: flag(seen.shadows),
      }),
    );
    mtl = `${name}_stats`;
  }
  return mtl;
}

/** A matrix as a .vrscene Transform: its X, Y and Z columns, then the offset. */
function transform(m: THREE.Matrix4): string {
  const e = m.elements;
  return `Transform(Matrix(${vec(e[0]!, e[1]!, e[2]!)}, ${vec(e[4]!, e[5]!, e[6]!)}, ${vec(e[8]!, e[9]!, e[10]!)}), ${vec(e[12]!, e[13]!, e[14]!)})`;
}
const STILL = `Transform(Matrix(${vec(0, 0, 0)}, ${vec(0, 0, 0)}, ${vec(0, 0, 0)}), ${vec(0, 0, 0)})`;
/** An InstancedMesh's copies as V-Ray's instancer lists them, kept while they stand still: a tree's leaves are tens of thousands. */
const placesKept = new WeakMap<THREE.InstancedMesh, { of: THREE.InstancedBufferAttribute; version: number; count: number; shape: string; text: string }>();
/** Each copy of `shape` (a Node) at its place: a time, then number, place, speed and node of each. "" where none is drawn. */
function placesOf(mesh: THREE.InstancedMesh, shape: string): string {
  const { instanceMatrix: of, count } = mesh;
  const had = placesKept.get(mesh);
  if (had && had.of === of && had.version === of.version && had.count === count && had.shape === shape) return had.text;
  const list: string[] = [];
  const place = new THREE.Matrix4();
  for (let k = 0; k < count; k++) {
    mesh.getMatrixAt(k, place);
    // One shrunk to nothing isn't drawn.
    if (place.determinant()) list.push(`List(${k}, ${transform(place)}, ${STILL}, ${shape})`);
  }
  const text = list.length ? `List(0, ${list.join(", ")})` : "";
  placesKept.set(mesh, { of, version: of.version, count, shape, text });
  return text;
}
/** What reads an attribute handed over as coordinates (`meshDataOf`): from one colour at `x` to another `y` further on. */
const attributeSource = (axis: "x" | "y") => `fn carried(uv: vec2f, a: vec3f, b: vec3f, x: f32, y: f32) -> vec3f {
  return mix(a, b, clamp((uv.${axis} - x) / y, 0.0, 1.0));
}`;

/** One plugin of the scene: V-Ray's word for each thing in a .vrscene. */
export interface VrPlugin {
  type: string;
  name: string;
  params: Record<string, string>;
  /** A mesh's numbers (GeomStaticMesh), written into the text only when the text is made. */
  mesh?: MeshData;
}
const plugin = (type: string, name: string, params: Record<string, string>, mesh?: MeshData): VrPlugin => ({ type, name, params, ...(mesh && { mesh }) });

const meshTexts = new WeakMap<MeshData, Record<string, string>>();
function meshParams(mesh: MeshData): Record<string, string> {
  let made = meshTexts.get(mesh);
  if (!made) {
    made = { vertices: vectorsHex(mesh.positions), faces: intsHex(mesh.faces) };
    if (mesh.normals) Object.assign(made, { normals: vectorsHex(mesh.normals), faceNormals: made.faces! });
    if (mesh.channels?.length) made.map_channels = `List(${mesh.channels.map((c) => `List(${c.id}, ${vectorsHex(c.uvw)}, ${c.faces ? intsHex(c.faces) : made!.faces!})`).join(", ")})`;
    if (mesh.ids) made.face_mtlIDs = intsHex(mesh.ids);
    meshTexts.set(mesh, made);
  }
  return made;
}

/** Plugins as a .vrscene's text. */
export const vrsceneText = (plugins: readonly VrPlugin[]): string =>
  plugins
    .map((p) => `${p.type} ${p.name} {\n${Object.entries({ ...(p.mesh && meshParams(p.mesh)), ...p.params })
      .map(([k, v]) => `  ${k}=${v};`)
      .join("\n")}\n}\n`)
    .join("\n");

/**
 * Whether a view would draw it: shown along its whole chain and on the content layer. A mesh made for the views alone
 * (`userData.viewsOnly`: a plugin's lighter mesh whose vertices live on the GPU) doesn't render; what renders in its place is
 * made before the render (settled.ts `beforeRender`).
 */
export function drawn(o: THREE.Object3D): boolean {
  if (o.userData.viewsOnly) return false;
  // An object shown as its box (Display as Box) renders as itself.
  if (!o.layers.isEnabled(LAYER.content) && !o.layers.isEnabled(LAYER.renderOnly)) return false;
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

// Bitmaps made from three's textures, kept by image and size so a later write and other maps of it reuse them.
const bitmaps = new WeakMap<object, Map<number, Promise<BoaRayFile | null>>>();
/** A picture's longer side isn't made smaller than this: a small one takes little, and has little to lose. */
const SMALL_PICTURE = 1024;

async function encode(texture: THREE.Texture, size: number): Promise<BoaRayFile | null> {
  // An image not here yet (its placeholder grey): nothing yet, and the next write tries again.
  if (isPlaceholder(texture.image)) return null;
  // A project folder's map renders from its file: the views' copy is smaller.
  const original = originalOf(texture);
  const full = original && (await createImageBitmap(original).catch(() => null));
  const image = (full ?? texture.image) as
    | (ImageBitmapSource & { width: number; height: number })
    | { data: ArrayLike<number>; width: number; height: number }
    | null;
  if (!image?.width || !image.height) return null;
  // Drawn and encoded in a worker (offPage.ts): a heavy scene's maps stalled the views as they were written for boa-ray.
  // A DataTexture goes as its RGBA bytes, rows from the bottom as three uploads them; an image as a bitmap of its own.
  const longest = Math.max(image.width, image.height);
  const by = Math.min(size, Math.max(1, longest / SMALL_PICTURE));
  if ("data" in image || by === 1) {
    const bytes = "data" in image ? await pngOffPage(image) : await pngOffPage(full ?? (await createImageBitmap(image)));
    return { name: `t_${texture.uuid}.png`, bytes };
  }
  const smaller = { resizeWidth: Math.max(1, Math.round(image.width / by)), resizeHeight: Math.max(1, Math.round(image.height / by)), resizeQuality: "high" } as const;
  const bytes = await pngOffPage(await createImageBitmap(image, smaller));
  full?.close();
  return { name: `t_${texture.uuid}_${size}.png`, bytes };
}

function bitmapOf(texture: THREE.Texture, size: number): Promise<BoaRayFile | null> {
  const sizes = bitmaps.get(texture.source) ?? bitmaps.set(texture.source, new Map()).get(texture.source)!;
  let made = sizes.get(size);
  if (!made) {
    made = encode(texture, size).catch(() => null);
    sizes.set(size, made);
    // An image still decoding gives nothing yet: the next write tries again.
    void made.then((file) => file ?? sizes.delete(size));
  }
  return made;
}

const means = new WeakMap<object, Map<string, Promise<readonly [number, number, number] | null>>>();
/** An image's mean colour, linear, as its smallest level holds it on the GPU: what Break Up Tiling gives contrast back about. One image read as a colour and as data has two. */
function meanOf(texture: THREE.Texture): Promise<readonly [number, number, number] | null> {
  const image = texture.image as (ImageBitmapSource & { width?: number }) | null;
  if (!image?.width || "data" in image) return Promise.resolve(null);
  const of = means.get(image) ?? means.set(image, new Map()).get(image)!;
  let made = of.get(texture.colorSpace);
  if (!made) of.set(texture.colorSpace, (made = createImageBitmap(image).then((bitmap) => meanOffPage(bitmap, texture.colorSpace === THREE.SRGBColorSpace)).catch(() => (of.delete(texture.colorSpace), null))));
  return made;
}

type Surface = THREE.Material & {
  color?: THREE.Color;
  roughnessMap?: THREE.Texture | null;
  metalnessMap?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  normalScale?: THREE.Vector2;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
  emissiveMap?: THREE.Texture | null;
  map?: THREE.Texture | null;
  roughness?: number;
  metalness?: number;
  opacity: number;
  alphaMap?: THREE.Texture | null;
  ior?: number;
  transmission?: number;
  thickness?: number;
  attenuationColor?: THREE.Color;
  attenuationDistance?: number;
  dispersion?: number;
};

/**
 * Fog Volumes as V-Ray's exporter writes Environment Fog from Max: one fog for each, in a gizmo that is a mesh of its own
 * (no Node: the gizmo is never seen), all of them in the environment's volumes. The transparency is Max's default, at which
 * light through one Fog Distance keeps 1/e, so the distance is 1 over the extinction; light_mode 2 is
 * every light of the scene.
 */
function fogPlugins(root: THREE.Object3D, options: VrsceneOptions): VrPlugin[] {
  const out: VrPlugin[] = [];
  const fogs: string[] = [];
  root.traverse((o) => {
    const fog = o.userData.fogVolume as FogVolume | undefined;
    if (!fog || !(fog.extinction > 0) || !drawn(o) || !(options.renders?.(o) ?? true)) return;
    const id = plainName(options.nameOf?.(o) ?? "");
    const name = `fog_${id || fogs.length}`;
    const key = `${fog.shape}/${fog.width}/${fog.length}/${fog.height}/${fog.radius}`;
    let mesh = fogMeshes.get(key);
    if (!mesh) {
      const geometry = fogGeometry(fog);
      mesh = { positions: new Float32Array(geometry.getAttribute("position").array), faces: Int32Array.from(geometry.getIndex()!.array) };
      geometry.dispose();
      fogMeshes.set(key, mesh);
    }
    out.push(
      plugin("GeomStaticMesh", `${name}_mesh`, {}, mesh),
      plugin("EnvFogMeshGizmo", `${name}_gizmo`, { transform: transform(THREE_TO_MAX.clone().multiply(o.matrixWorld)), geometry: `${name}_mesh`, fade_out_radius: "0" }),
      plugin("EnvironmentFog", name, {
        enabled: "1",
        gizmos: `List(${name}_gizmo)`,
        color: color(new THREE.Color(fog.color)),
        distance: num(1 / fog.extinction),
        transparency: "Color(0.375, 0.375, 0.375)",
        ...(fog.density && { density_tex: `${name}_density` }),
        phase_function: num(fog.anisotropy),
        light_mode: "2",
        ...(fog.scatterGI && { scatter_gi: "1", scatter_bounces: String(options.maxDepth ?? 8) }),
      }),
    );
    fogs.push(name);
    // The Density Map as Max writes it, through V-Ray's colour-to-float converter: each map as its V-Ray texture, the maps
    // wired into its colours as textures of their own. World XYZ reads the world's place; Object XYZ the fog's own (its
    // node's transform undone first), so the pattern moves with the gizmo.
    if (fog.density) {
      const fogSpace = THREE_TO_MAX.clone().multiply(o.matrixWorld).invert();
      out.push(plugin("ColorTextureToMono", `${name}_density`, { value: "1", color_texture: densityTexture(out, `${name}_map`, fog.density, fogSpace) }));
    }
  });
  if (fogs.length) out.push(plugin("SettingsEnvironment", "renderEnvironment", { environment_volume: `List(${fogs.join(", ")})` }));
  return out;
}
const fogMeshes = new Map<string, MeshData>();

/** Max's Gradient Ramp Interpolation as V-Ray's per-key `interpolation`: Solid holds (0), Ease In Out eases (4), the rest go straight. */
const RAMP_WAYS: Record<string, number> = { Custom: 1, "Ease In": 2, "Ease In Out": 4, "Ease Out": 3, Linear: 1, Solid: 0 };

/**
 * One map of a density, and the maps wired below it, as the V-Ray textures boa-ray reads (TexNoiseMax, TexSmoke, TexCellular,
 * TexGradient, TexGradRamp), each with its UVWGenPlanarWorld: a 3D map's offsets, a 2D map's offset and tiling about the
 * middle (u' = (u − U Offset − 0.5) × U Tiling + 0.5, as Max writes planar world mapping), after the fog's own space undone
 * for Object XYZ. Returns the texture's name.
 */
function densityTexture(out: VrPlugin[], name: string, map: DensityMap, fogSpace: THREE.Matrix4): string {
  const p = (key: string) => Number(map.params[key] ?? 0);
  const colourOf = (slot: string) => {
    const wired = map.inputs[slot];
    if (wired) return densityTexture(out, `${name}_${slot}`, wired, fogSpace);
    const c = new THREE.Color(typeof map.params[slot] === "string" ? (map.params[slot] as string) : "#000000");
    return `AColor(${num(c.r)}, ${num(c.g)}, ${num(c.b)}, 1)`;
  };
  const space = map.space === "object" ? fogSpace.clone() : new THREE.Matrix4();
  const flat = map.type === "gradient" || map.type === "gradientRamp";
  const place = flat
    ? new THREE.Matrix4().makeTranslation(0.5 - (p("uOffset") + 0.5) * p("uTiling"), 0.5 - (p("vOffset") + 0.5) * p("vTiling"), 0).multiply(new THREE.Matrix4().makeScale(p("uTiling"), p("vTiling"), 1)).multiply(space)
    : new THREE.Matrix4().makeTranslation(p("offsetX"), p("offsetY"), p("offsetZ")).multiply(space);
  const uvwgen = `${name}_uvw`;
  out.push(plugin("UVWGenPlanarWorld", uvwgen, { uvw_transform: transform(place), ...(flat && { wrap_u: "1", wrap_v: "1" }), duvw_scale: "1" }));
  switch (map.type) {
    case "noise":
      out.push(
        plugin("TexNoiseMax", name, {
          uvwgen,
          color1: colourOf("color1"),
          color2: colourOf("color2"),
          size: num(Math.max(p("size"), 1e-6)),
          phase: num(p("phase")),
          iterations: num(p("levels")),
          low: num(p("low")),
          high: num(p("high")),
          // A Noise that leaves its type out is Fractal (packages/materials specs.ts).
          type: String(Math.max(0, ["Regular", "Fractal", "Turbulence"].indexOf(String(map.params.noiseType)))),
        }),
      );
      break;
    case "smoke":
      out.push(plugin("TexSmoke", name, { uvwgen, color1: colourOf("color1"), color2: colourOf("color2"), size: num(Math.max(p("size"), 1e-6)), iterations: num(p("iterations")), phase: num(p("phase")), exponent: num(p("exponent")) }));
      break;
    case "cellular":
      out.push(
        plugin("TexCellular", name, {
          uvwgen,
          center_color: colourOf("cellColor"),
          edge_color: colourOf("divColor1"),
          bg_color: colourOf("divColor2"),
          size: num(Math.max(p("size"), 1e-6)),
          spread: num(p("spread")),
          density: "4",
          type: map.params.type === "Chips" ? "1" : "0",
          low: num(p("low")),
          middle: num(p("mid")),
          high: num(p("high")),
          fractal: p("fractal") ? "1" : "0",
          fractal_iterations: num(p("iterations")),
          fractal_roughness: num(p("roughness")),
        }),
      );
      break;
    case "gradient":
      out.push(plugin("TexGradient", name, { uvwgen, color1: colourOf("color1"), color2: colourOf("color2"), color3: colourOf("color3"), middle: num(p("center")), type: map.params.gradientType === "Radial" ? "1" : "0" }));
      break;
    case "gradientRamp": {
      const flags = Array.from({ length: rampFlags(map.params) }, (_, k) => k + 1);
      const way = RAMP_WAYS[String(map.params.interpolation)] ?? 1;
      out.push(
        plugin("TexGradRamp", name, {
          uvwgen,
          positions: `ListFloat(${flags.map((k) => num(p(`flag${k}Pos`) / 100)).join(", ")})`,
          colors: `List(${flags.map((k) => colourOf(`flag${k}Color`)).join(", ")})`,
          interpolation: `ListInt(${flags.map(() => way).join(", ")})`,
          gradient_type: String(Math.max(0, RAMP_TYPES.indexOf(String(map.params.gradientType) as (typeof RAMP_TYPES)[number]))),
        }),
      );
      break;
    }
  }
  return name;
}

/**
 * Volume Grids (and other volumes from OpenVDB files) as 3ds Max exports V-Ray's Volume Grid: a PhxShaderCache naming the file (`usrchmap` "2,…":
 * channel 2, the smoke, is the density grid) and a PhxShaderSim placing it by its node, after the file's own index-to-world
 * transform. `smoketransp` is the opacity of one scene unit at density 1, so 1 − e^−k for an
 * extinction of k a unit; past 4 a unit the rest goes in `basedensityscale`, which multiplies it, so the opacity keeps its
 * digits. The colour is the smoke's albedo (`simple_color` with V-Ray's default `darg` 5). Scatter GI off writes `noscatter` 0, light scattering once (V-Ray's Scatter GI off); on, 3, V-Ray's default, which scatters on (boa-ray: up to 8 bounces), softer and slower.
 */
function volumePlugins(root: THREE.Object3D, options: VrsceneOptions, files: { name: string; path: string }[]): VrPlugin[] {
  const out: VrPlugin[] = [];
  if (!options.volumeFiles) return out;
  root.traverse((o) => {
    const volume = o.userData.fileVolume as FileVolume | undefined;
    if (!volume?.path || !(volume.extinction > 0) || !drawn(o) || !(options.renders?.(o) ?? true)) return;
    const name = `volume_${plainName(options.nameOf?.(o) ?? "") || out.length}`;
    // The file's real path, for a renderer outside the page: a project path is joined to the tab's project's root.
    const typed = options.volumeFiles === "sequence" ? volume.path : volume.framePath;
    let path = realPathOf(typed) ?? typed;
    // The tab's boa-ray: the file under a name of its own, its bytes read by the page (render.ts withVolumeFiles).
    if (options.volumeFiles === "page") {
      const named = pageVolumeName(path);
      if (!files.some((f) => f.name === named)) files.push({ name: named, path: typed });
      path = named;
    }
    const k = Math.min(volume.extinction, 4);
    const albedo = new THREE.Color(volume.color);
    out.push(
      plugin("PhxShaderCache", `${name}_cache`, { cache_path: `"${path.replaceAll("\\", "/").replaceAll('"', "")}"`, usrchmap: `"2,${volume.grid.replace(/[;,"]/g, "")};"` }),
      plugin("PhxShaderSim", name, {
        cache: `${name}_cache`,
        node_transform: transform(THREE_TO_MAX.clone().multiply(o.matrixWorld)),
        render: "1",
        renderAsVolumetric: "1",
        smoketransp: num(1 - Math.exp(-k)),
        basedensityscale: num(volume.extinction / k),
        simple_color: `AColor(${num(albedo.r)}, ${num(albedo.g)}, ${num(albedo.b)}, 1)`,
        phase_function: num(volume.anisotropy),
        noscatter: volume.scatterGI ? "3" : "0",
      }),
    );
  });
  // As Max writes it beside every grid: the global volume the grids render through in V-Ray.
  if (out.length) out.push(plugin("PhxShaderSimVol", "__PhxShaderGlobalVolume__", {}));
  return out;
}

// A geometry's numbers, kept while it and the maps its UVs go out through stay as they are: a frame of a sequence copies
// only what moved, and an unchanged mesh is the same object from one frame to the next.
const meshData = new WeakMap<THREE.BufferGeometry, { key: string; data: MeshData }>();
const attributeIds = new WeakMap<object, number>();
let attributeCount = 0;
function keyOf(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null | undefined): string {
  if (!a) return "-";
  if (!attributeIds.has(a)) attributeIds.set(a, ++attributeCount);
  return `${attributeIds.get(a)}:${a instanceof THREE.InterleavedBufferAttribute ? a.data.version : a.version}:${a.count}`;
}

/** A material's image maps, in the order the first of them on channel 1 is taken for the mesh's UVs (`placedOf`). */
const mapsOf = (m: Surface) => [m.map, m.roughnessMap, m.metalnessMap, m.emissiveMap, m.normalMap, m.alphaMap].filter((t) => !!t);
/** The map whose tiling and offset go out in the mesh's channel 1 UVs: the first that reads them (`all`: every map does, whatever its channel). */
const placedOf = (m: Surface, all = false) => mapsOf(m).find((t) => all || !t.channel);
/**
 * What channel 1's UVs go out through: that map's matrix. Under a normal map, one turned by a W Angle leaves them as they are: a
 * renderer leans the relief along them, and turned they would turn it. Each map then has its own turn in its UVWGenChannel.
 */
const channelMatrixOf = (m: Surface, placed: THREE.Texture) => (m.normalMap && turnedByAngle(placed) ? new THREE.Matrix3() : uvMatrixOf(placed));
/** The MaterialX document a material goes out as, if it has one: in Max's world where there is that. */
const materialXOf = (m: THREE.Material): string | undefined => [m.userData.materialXForMax, m.userData.materialXForTracers, m.userData.materialX].find((t) => typeof t === "string");
/** The map channels a MaterialX document reads (Max's numbers, from 1). */
const channelsOfGraph = (text: string): number[] => Array.from(text.matchAll(/<texcoord\b[^>]*?(?:\/>|>([\s\S]*?)<\/texcoord>)/g), (r) => Number(/<input name="index"[^>]* value="(\d+)"/.exec(r[1] ?? "")?.[1] ?? 0) + 1);
/** Whether a MaterialX document reads an image, which boa-ray's GPU has no graph for (2026-12-26). */
const readsImage = (text: string): boolean => /<\w*image\b/.test(text);
/** The map channels past the first a material reads (Max's numbers, from 2): its images', and its MaterialX document's `texcoord` indices. */
function furtherChannels(m: Surface, coded: DrawnMaps | undefined): number[] {
  if (coded) return coded.channels;
  const read = (materialXOf(m) ?? "").matchAll(/<texcoord\b[^>]*>\s*<input name="index"[^>]* value="(\d+)"/g);
  const glow = m.userData.emissiveTexture as THREE.Texture | null | undefined;
  return [...mapsOf(m).map((t) => t.channel + 1), (glow?.channel ?? 0) + 1, ...Array.from(read, (r) => Number(r[1]) + 1)].filter((c) => c > 1);
}
/** The map channels a material needs of a mesh on boa-ray's GPU, by its MaterialX document (`graph`) where that goes. A normal map's frame is channel 1's. */
function channelsOnGpu(m: Surface, coded: DrawnMaps | undefined, graph?: string): number[] {
  if (graph !== undefined) return channelsOfGraph(graph);
  if (coded) return [...(coded.uv || coded.attributes.length ? [1] : []), ...coded.channels];
  if (typeof m.userData.mapChannel === "number") return [m.userData.mapChannel];
  return [...mapsOf(m).map((t) => t.channel + 1), ...(m.normalMap ? [1] : [])];
}

function meshDataOf(geometry: THREE.BufferGeometry, triangles: number, at: (k: number) => number, list: Surface[], slot: Int32Array, coded: (DrawnMaps | undefined)[], read: Set<number>, bakeChannel: number | undefined, onFirst: Set<Surface>): MeshData {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  // A MaterialX graph may read texcoord, so its meshes carry their UVs as they are.
  const uv = list.some((m, k) => (coded[k] ? coded[k]!.uv : mapsOf(m).length || typeof m.userData.materialX === "string")) ? geometry.getAttribute("uv") : undefined;
  // Two values the geometry carries by name, in place of the UVs on the faces whose material reads those and not the UVs.
  const attributes = coded.map((c) => c?.attributes.map((name) => geometry.getAttribute(name)));
  // The other channels go as they are: each map on one has its tiling and offset in its own UVWGenChannel.
  // One a map reads and the geometry hasn't is 0 all over, as the views read it.
  const others = [...new Set([...read, ...(bakeChannel ? [bakeChannel] : [])])]
    .sort((a, b) => a - b)
    .map((id) => ({ id, uvs: geometry.getAttribute(`uv${id - 1}`) }))
    .filter(({ id, uvs }) => uvs || read.has(id));
  // Through the texture its maps share (glTF's metallic-roughness alone on a chrome, as often as with a colour map).
  const placed = list.map((m, k) => {
    if (coded[k]) return null;
    const map = placedOf(m, onFirst.has(m));
    if (map) return { matrix: channelMatrixOf(m, map), flipY: map.flipY };
    // A normal map on another channel takes its frame from these UVs: v is turned to Max's as its own image's is.
    return m.normalMap && !materialXOf(m) ? { matrix: new THREE.Matrix3(), flipY: m.normalMap.flipY } : undefined;
  });
  const key = [
    keyOf(position), keyOf(normal), keyOf(geometry.getIndex()), keyOf(uv), ...others.map((o) => `${o.id}=${keyOf(o.uvs)}`), triangles, list.length,
    ...(uv ? placed.map((m) => (m ? `${m.matrix.elements.join()}${m.flipY}` : "")) : []),
    ...attributes.map((of) => (of?.length ? of.map(keyOf).join() : "")),
    ...(list.length > 1 ? geometry.groups.map((g) => `${g.start},${g.count},${g.materialIndex}`) : []),
  ].join("|");
  const held = meshData.get(geometry);
  if (held?.key === key) return held.data;
  const xyz = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    const out = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) {
      out[3 * i] = a.getX(i);
      out[3 * i + 1] = a.getY(i);
      if (a.itemSize > 2) out[3 * i + 2] = a.getZ(i);
    }
    return out;
  };
  const faces = new Int32Array(triangles * 3);
  for (let k = 0; k < triangles * 3; k++) faces[k] = at(k);
  const channels: MeshData["channels"] = [];
  // UVs per triangle corner, through each face's map: its repeat and offset baked in, and its v
  // turned to Max's (v up) when the image wasn't flipped on upload (glTF's convention).
  if (uv || attributes.some((of) => of?.length)) {
    const uvw = new Float32Array(triangles * 9);
    const p = new THREE.Vector2();
    for (let t = 0; t < triangles; t++) {
      const map = placed[slot[t]!];
      const values = attributes[slot[t]!];
      for (let c = 0; c < 3; c++) {
        if (values?.length) p.set(values[0]?.getX(at(3 * t + c)) ?? 0, values[1]?.getX(at(3 * t + c)) ?? 0);
        else if (uv) p.set(uv.getX(at(3 * t + c)), uv.getY(at(3 * t + c)));
        if (map) {
          p.applyMatrix3(map.matrix);
          if (!map.flipY) p.y = 1 - p.y;
        }
        uvw[(3 * t + c) * 3] = p.x;
        uvw[(3 * t + c) * 3 + 1] = p.y;
      }
    }
    channels.push({ id: 1, uvw, faces: Int32Array.from({ length: triangles * 3 }, (_, k) => k) });
  }
  for (const { id, uvs } of others) channels.push(uvs ? { id, uvw: xyz(uvs) } : { id, uvw: new Float32Array(3), faces: new Int32Array(triangles * 3) });
  const data: MeshData = { positions: xyz(position), faces, ...(normal && { normals: xyz(normal) }), ...(channels.length && { channels }), ...(list.length > 1 && { ids: slot }) };
  meshData.set(geometry, { key, data });
  return data;
}

/** Writes the scene drawn under `root` as seen by `options.camera`. */
export async function writeVrscene(
  root: THREE.Object3D,
  options: VrsceneOptions,
): Promise<Vrscene> {
  root.updateMatrixWorld(true);
  const out: VrPlugin[] = [];
  const files = new Map<string, BoaRayFile>();
  const materials = new Map<THREE.Material, string>();
  const plain: string[] = [];
  const graphs: Record<string, string> = {};
  const graphsLeft = new Set<Surface>();
  /** The MaterialX document a material goes out as in this file: none where it is left out (`withoutMaterialX`). */
  const graphOf = (m: Surface): string | undefined => {
    const text = options.withoutMaterialX === true || graphsLeft.has(m) ? undefined : materialXOf(m);
    return text !== undefined && options.withoutMaterialX === "gpu" && readsImage(text) ? undefined : text;
  };
  /** The materials whose maps all go on channel 1 (`Vrscene.onFirst`), found before any is written. */
  const onFirst = new Set<Surface>();
  const codeMaps: NonNullable<Vrscene["codeMaps"]> = {};
  /** The materials' names by their plugins'. */
  const named = new Map<string, string>();
  const without: NonNullable<Vrscene["without"]> = [];
  const repeating = new Set<string>();
  const bounds = new THREE.Box3();

  out.push(
    plugin("SettingsOutput", "settingsOutput", {
      img_width: String(options.width),
      img_height: String(options.height),
    }),
  );
  // The scene's unit, as Max's System Unit.
  out.push(
    plugin("SettingsUnitsInfo", "settingsUnitsInfo", {
      meters_scale: String(options.metresPerUnit ?? 0.0254),
      photometric_scale: "0.002094395",
    }),
  );
  // A box over the pixel, as the GPU tracers sample. Lanczos' negative lobes rang round a very bright point (a sun
  // in a chrome ball: 2,200 in linear) into black pixels; clamping before the filter, V-Ray's fix, would also cut sunlit
  // surfaces, since exposure is the frame window's and boa-ray works in scene-linear values.
  out.push(plugin("FilterBox", "filter", { size: "1" }));
  // Global illumination as V-Ray's default in Max: brute force first bounces, the light cache for
  // the rest (boa-ray builds it across its workers after the first coarse pass; a camera move keeps it). The caustics
  // are written either way, as Max's exporter does: a SettingsGI without them reads as the App SDK plugin's defaults
  // (reflective off), not as V-Ray for 3ds Max's (both on).
  const caustics = options.caustics ?? { reflect: true, refract: true };
  out.push(
    plugin("SettingsGI", "settingsGI", {
      on: "1",
      primary_engine: "2",
      secondary_engine: "3",
      reflect_caustics: caustics.reflect ? "1" : "0",
      refract_caustics: caustics.refract ? "1" : "0",
    }),
  );
  out.push(plugin("SettingsLightCache", "settingsLightCache", {}));

  // The camera: three's cameras look down their −Z with +Y up, as a RenderView does.
  const camera = options.camera;
  camera.updateMatrixWorld(true);
  const lens = options.lens;
  // A camera's lens sets the horizontal field of view; a plain perspective view gives its own (Max's FOV is horizontal, kept for renders).
  const fov = lens
    ? 2 * Math.atan(lens.filmWidth / (2 * lens.focalLength))
    : 2 *
      Math.atan(
        Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect,
      );
  out.push(
    plugin("RenderView", "renderView", {
      transform: transform(THREE_TO_MAX.clone().multiply(camera.matrixWorld)),
      fov: num(fov),
    }),
  );
  // Exposure and vignetting stay off: boa-ray doesn't calibrate them yet. Depth of field as V-Ray's CameraPhysical takes it
  // (boa-ray reads use_dof, f_number and specify_focus / focus_distance),
  // the focus in scene units.
  if (lens)
    out.push(
      plugin("CameraPhysical", "physicalCamera", {
        film_width: num(lens.filmWidth),
        focal_length: num(lens.focalLength),
        zoom_factor: "1",
        specify_fov: "0",
        horizontal_offset: num(lens.shiftX),
        vertical_offset: num(lens.shiftY),
        exposure: "0",
        vignetting: "0",
        use_dof: lens.fNumber ? "1" : "0",
        ...(lens.fNumber && lens.focusDistance ? { f_number: num(lens.fNumber), specify_focus: "1", focus_distance: num(lens.focusDistance) } : {}),
      }),
    );

  // One whose maps can't all go as they are (`onFirst`) goes plain: its attributes are the mesh's channel 1 where it reads them.
  const codedOf = (m: Surface) => (options.withoutCodeMaps || onFirst.has(m) ? undefined : drawnMapsOf(m));
  /** A function as a file beside the scene, named by what it says: one that changes is another file, so an edit sends it. */
  const codeFile = (source: string) => {
    const file = `code_${hashOf(source)}.wgsl`;
    files.set(file, { name: file, bytes: new TextEncoder().encode(source) });
    return file;
  };
  const buffers = new Set<string>();
  /**
   * A texture's picture as a BitmapBuffer, one for every map that reads it alike: boa-ray holds each buffer's pixels apart, so a picture
   * written once a material took that many times the GPU's memory. Null while the image isn't here yet.
   */
  const bufferOf = async (texture: THREE.Texture, colour = texture.colorSpace === THREE.SRGBColorSpace, blur?: string): Promise<string | null> => {
    const file = await bitmapOf(texture, options.textureSize ?? 1);
    if (!file) return null;
    files.set(file.name, file);
    const name = `picture_${plainName(file.name)}${colour ? "_colour" : ""}${blur ? `_${plainName(blur)}` : ""}`;
    if (!buffers.has(name)) out.push(plugin("BitmapBuffer", name, { file: `"${file.name}"`, color_space: colour ? "2" : "0", filter_type: "1", ...(blur && { filter_blur: blur }) }));
    buffers.add(name);
    return name;
  };
  /**
   * A material's maps as plugins of their own, each named by its material and its record: a value as text, a Code Map as
   * boa-ray's `BoaCodeMap` with its function beside the scene, an image as a TexBitmap on the mesh's own UVs, one with Break Up
   * Tiling as three of them, each on patches placed at random (V-Ray's UVWGenRandomizer), mixed by the functions of breakUp.ts. `number` is
   * for a slot or an input that takes one, where a value is written so.
   */
  async function mapText(owner: string, maps: DrawnMaps, map: DrawnMap, number: boolean): Promise<string> {
    if (map.kind === "value") {
      const [r, g, b] = map.value;
      return number ? num(0.2126 * r + 0.7152 * g + 0.0722 * b) : `AColor(${num(r)}, ${num(g)}, ${num(b)}, 1)`;
    }
    const name = `${owner}_${plainName(map.key)}`;
    if (out.some((p) => p.name === name)) return name;
    const code = (source: string, params: Record<string, string>) => {
      out.push(plugin("BoaCodeMap", name, { file: `"${codeFile(source)}"`, ...params }));
      return name;
    };
    // boa-ray reads an image's red in a slot that takes a number; a code map's luminance, as the views read any map there.
    if (map.kind === "image" && number) {
      const image = await mapText(owner, maps, map, false);
      if (image.startsWith("AColor")) return "0.5";
      const grey = `${name}_grey`;
      if (!out.some((p) => p.name === grey)) out.push(plugin("BoaCodeMap", grey, { file: `"${codeFile("fn grey(a: vec3f) -> vec3f { return a; }")}"`, a: image }));
      return grey;
    }
    if (map.kind === "image") {
      const bitmap = await bufferOf(map.texture);
      if (!bitmap) return "AColor(0.5, 0.5, 0.5, 1)";
      const e = uvMatrixOf(map.texture).elements;
      out.push(plugin("UVWGenChannel", `${name}_uvw`, { uvw_channel: String(map.texture.channel + 1), wrap_u: "1", wrap_v: "1", uvw_transform: `Transform(Matrix(${vec(e[0]!, e[1]!, 0)}, ${vec(e[3]!, e[4]!, 0)}, ${vec(0, 0, 1)}), ${vec(e[6]!, e[7]!, 0)})` }));
      out.push(plugin("TexBitmap", name, { bitmap, uvwgen: `${name}_uvw` }));
      return name;
    }
    if (map.kind === "broken") {
      // Turned, a picture that isn't square goes in square patches of its short side (breakUp.ts): the UVs are scaled to those, and the
      // picture back. Its levels of detail are read on the scaled UVs, half way between the two sides'.
      const { width, height } = map.texture.image as { width: number; height: number };
      const [across, up] = map.turn ? patchShape(width, height) : [1, 1];
      const bitmap = await bufferOf(map.texture, undefined, across !== up ? num(1 / Math.sqrt(across * up)) : undefined);
      if (!bitmap) return "AColor(0.5, 0.5, 0.5, 1)";
      const e = uvMatrixOf(map.texture).elements;
      const layers = [0, 1, 2].map((k) => {
        const [uvwgen, patches, layer] = [`${name}_uvw${k}`, `${name}_patches${k}`, `${name}_layer${k}`];
        out.push(plugin("UVWGenChannel", uvwgen, { uvw_channel: String(map.texture.channel + 1), wrap_u: "1", wrap_v: "1", uvw_transform: `Transform(Matrix(${vec(e[0]! * across, e[1]! * up, 0)}, ${vec(e[3]! * across, e[4]! * up, 0)}, ${vec(0, 0, 1)}), ${vec(e[6]! * across + k / 3, e[7]! * up + k / 3, 0)})` }));
        out.push(plugin("UVWGenRandomizer", patches, { input: uvwgen, mode: "256", seed: String(k), tile_blend: "0", variance_u_min: "0", variance_u_max: "1", variance_v_min: "0", variance_v_max: "1", variance_rot_min: num(-map.turn), variance_rot_max: num(map.turn), variance_uscale_min: num(100 * across), variance_uscale_max: num(100 * across), variance_vscale_unlocked: "1", variance_vscale_min: num(100 * up), variance_vscale_max: num(100 * up) }));
        out.push(plugin("TexBitmap", layer, { bitmap, uvwgen: patches }));
        return layer;
      });
      // The mean goes as a value and not in the function's text, so every picture shares the functions the GPU's kernel holds.
      const mean = map.slopes ? null : await meanOf(map.texture);
      const mix = BREAK_UP_FUNCTIONS[map.slopes ? "slopes" : "colour"];
      const common = { uvwgen: `${name}_uvw0`, ...(map.slopes && { x: num(THREE.MathUtils.degToRad(map.turn)) }) };
      out.push(plugin("BoaCodeMap", `${name}_two`, { file: `"${codeFile(mix.two)}"`, a: layers[0]!, b: layers[1]!, ...common }));
      const all = { file: `"${codeFile(mix.all)}"`, a: `${name}_two`, b: layers[2]!, ...common };
      if (!mean) return out.push(plugin("BoaCodeMap", name, all)), name;
      out.push(plugin("BoaCodeMap", `${name}_all`, all));
      return code(BREAK_UP_FUNCTIONS.lift, { a: `${name}_all`, b: `AColor(${mean.map(num).join(", ")}, 1)`, ...common });
    }
    const uvw = () => {
      if (!out.some((p) => p.name === "code_uvw")) out.push(plugin("UVWGenChannel", "code_uvw", { uvw_channel: "1", wrap_u: "1", wrap_v: "1" }));
      return { uvwgen: "code_uvw" };
    };
    if (map.kind === "attribute") {
      return code(attributeSource(maps.attributes.indexOf(map.name) ? "y" : "x"), { a: `AColor(${map.from.map(num).join(", ")}, 1)`, b: `AColor(${map.to.map(num).join(", ")}, 1)`, x: num(map.low), y: num(map.high - map.low || 1), ...uvw() });
    }
    // Never null: a map that can't be given as it is wired is left out before (`readDrawnMaps`, rayRefuses).
    const given = codeMapForRay(map.code, map.inputs.map(({ name, kind, of }) => ({ name, kind, ...(of.kind === "value" && { value: of.value }) })))!;
    codeMaps[name] = { id: map.id, source: map.source, before: given.before, material: named.get(owner) ?? owner };
    const inputs: Record<string, string> = {};
    for (const [setting, input] of given.settings) {
      const { of, kind } = map.inputs.find((i) => i.name === input)!;
      inputs[setting] = await mapText(owner, maps, of, kind === "number");
    }
    return code(given.source, { ...inputs, ...(map.time && { time: num(sceneTime.value) }), ...(map.uv && uvw()) });
  }

  /** The slots the views draw a material's maps in, onto its VRayMtl. */
  async function mapsOnto(brdf: Record<string, string>, owner: string, m: Surface, maps: DrawnMaps, type: string | undefined): Promise<void> {
    const record = (m.userData as { record?: { params: Record<string, unknown> } }).record;
    const setting = (n: string, d: number) => (typeof record?.params[n] === "number" ? (record.params[n] as number) : d);
    /** A slot's map times a colour or a number, as V-Ray's multiplying texture. */
    const times = (text: string, by: string, called: string) => {
      const name = `${owner}_${called}`;
      out.push(plugin("TexRGBMultiplyMax", name, { color_a: text, color_b: by }));
      return name;
    };
    named.set(owner, m.name || owner);
    const slot = (name: keyof DrawnMaps["slots"], number = true) => {
      const map = maps.slots[name];
      return map ? mapText(owner, maps, map, number) : null;
    };
    const grey = (k: number) => `AColor(${num(k)}, ${num(k)}, ${num(k)}, 1)`;
    const base = await slot("base", false);
    // A map replaces the colour and not its weight, as in the views. V-Ray's own material has none.
    const weight = type === "vrayMtl" ? 1 : setting(type === "openPBR" ? "base_weight" : "baseWeight", 1);
    if (base) brdf.diffuse = weight === 1 ? base : times(base, grey(weight), "base_weight");
    // The colour was a metal's edge tint above (`reflect`), which the map has replaced.
    if (base && type !== "vrayMtl" && type !== "openPBR") brdf.reflect = "Color(1, 1, 1)";
    const rough = await slot("rough");
    if (rough) {
      brdf.reflect_glossiness = rough;
      if (type !== "vrayMtl") Object.assign(brdf, { option_use_roughness: "1", ...(brdf.refract && { refract_glossiness: rough }) });
    }
    const metal = await slot("metal");
    if (metal) {
      brdf.metalness = metal;
      if (type !== "vrayMtl" && type !== "openPBR") brdf.reflect = "Color(1, 1, 1)";
    }
    const emit = await slot("emit", false);
    const light = m.emissiveIntensity ?? 1;
    if (emit) brdf.self_illumination = light === 1 ? emit : times(emit, grey(light), "emission");
    const cutout = await slot("cutout");
    if (cutout) brdf.opacity = cutout;
    const height = await slot("height");
    if (height) Object.assign(brdf, { bump_map: height, bump_type: "0", bump_amount: num(maps.bump) });
    const normal = await slot("normal", false);
    if (normal) Object.assign(brdf, { bump_map: normal, bump_type: "1", bump_amount: num(maps.bump) });
    const coat = await slot("coat");
    if (coat) brdf.coat_amount = coat;
    const coatRough = await slot("coatRough");
    if (coatRough) brdf.coat_glossiness = coatRough;
    const specular = await slot("specular", false);
    if (specular) brdf.reflect = specular;
    const fuzz = await slot("fuzz", false);
    // A map there is taken as it is, where a colour is scaled by the amount.
    if (fuzz) brdf.sheen_color = times(fuzz, grey(setting("fuzz_weight", 0)), "fuzz_weight");
    const transmission = await slot("transmission");
    if (transmission) {
      // How much, a grey of the map's luminance, in the colour the light through it takes.
      const amount = `${owner}_transmission_weight`;
      out.push(plugin("TexCombineFloat", amount, { value: "0", texture: transmission, texture_multiplier: "1" }));
      const tint = colorOf(record?.params.transmission_color, "#ffffff");
      const deep = setting("transmission_depth", 0) > 0;
      brdf.refract = times(amount, deep ? grey(1) : `AColor(${num(tint.r)}, ${num(tint.g)}, ${num(tint.b)}, 1)`, "transmission");
      brdf.refract_affect_shadows = "1";
    }
  }

  async function material(m: Surface): Promise<string> {
    const known = materials.get(m);
    if (known) return known;
    const name = `mtl_${plainName(m.uuid)}`;
    materials.set(m, name);
    // A material drawn from a MaterialX document (OpenPBR with MaterialX maps) goes as that document, beside the scene,
    // read by V-Ray's material-file loader as 3ds Max exports one; boa-ray evaluates its graph as MuTracer does.
    // As the tracers read it (boa-ray reads a geompropvalue or a bump as 0), in Max's world, which is boa-ray's and V-Ray's
    // (materialx.ts, MaterialXOptions).
    const materialX = materialXOf(m);
    // The views draw one there as its slot's own value too: a graph has no node for a function.
    if (Array.isArray(m.userData.codeMapsLeftOut)) without.push({ material: m.name || name, maps: (m.userData.codeMapsLeftOut as string[]).map((n) => `${n} (Code Map wired beside MaterialX maps)`) });
    if (materialX !== undefined && graphOf(m) === undefined) plain.push(m.name || name);
    else if (materialX !== undefined) {
      // Named by what it says: a graph that changes is another file, not the old one under its name.
      const file = `${name}_${hashOf(materialX)}.mtlx`;
      // A Max map in the document is its baked image as a data URL (materialx.ts): written out as a file beside the
      // document, which boa-ray reads as V-Ray reads a .mtlx's images, and named there instead.
      let k = 0;
      const text = materialX.replace(/value="data:image\/png;base64,([^"]+)"/g, (_all, data: string) => {
        const image = `${name}_${hashOf(materialX)}_image${k++}.png`;
        files.set(image, { name: image, bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) });
        return `value="${image}"`;
      });
      files.set(file, { name: file, bytes: new TextEncoder().encode(text) });
      graphs[name] = m.name || name;
      out.push(plugin("MtlVRmat", name, { filename: `"${file}"`, mtlname: `"material"` }));
      // A graph's image nodes have no patches where a renderer reads them itself.
      for (const map of (m.userData.brokenUp as string[] | undefined) ?? []) repeating.add(map);
      return name;
    }
    const drawn = codedOf(m);
    if (!drawn && drawnMapsOf(m)?.codes.length) plain.push(m.name || name);
    if (!drawn) for (const map of drawnMapsOf(m)?.broken ?? []) repeating.add(map);
    const brdf: Record<string, string> = {};
    const base = m.color ?? new THREE.Color(0.5, 0.5, 0.5);
    brdf.diffuse = color(base);
    const metal = m.metalness ?? 0;
    // A metal reflects its colour; a dielectric reflects white, weighted by Fresnel.
    brdf.reflect = metal > 0.5 ? color(base) : "Color(1, 1, 1)";
    brdf.reflect_glossiness = num(1 - (m.roughness ?? 0.7));
    brdf.fresnel = "1";
    brdf.fresnel_ior = num(m.ior ?? 1.5);
    brdf.metalness = num(metal);
    brdf.gtr_energy_compensation = "2";
    // What the surface gives off: three's emissive times its intensity, as V-Ray's self-illumination (a lamp's shade).
    const glow = m.emissive && (m.emissiveIntensity ?? 1) > 0 && m.emissive.getHex() !== 0 ? m.emissive.clone().multiplyScalar(m.emissiveIntensity ?? 1) : null;
    // A node material draws its emission map as a node and leaves the slot empty; packages/materials keeps the texture.
    const emissiveMap = m.emissiveMap ?? (m.userData.emissiveTexture as THREE.Texture | null | undefined) ?? null;
    if (glow) brdf.self_illumination = color(glow);
    // A textured glow (a screen, a patterned shade): its image times that colour, where it was taken as even.
    let glowMap: string | undefined;
    // The mesh's channel 1 UVs go out through its first map's tiling (below, where the mesh is written); every other map of the
    // material on them is turned from there to its own, so a normal map tiled four times over plain paint stays so. A map on
    // another channel has its own from the UVs as they are.
    const placed = placedOf(m, onFirst.has(m));
    const uvwOf = (texture: THREE.Texture): Record<string, string> => {
      const uvw: Record<string, string> = { uvw_channel: "1", wrap_u: "1", wrap_v: "1" };
      if (typeof m.userData.mapChannel === "number") return { ...uvw, uvw_channel: String(m.userData.mapChannel) };
      const channel = onFirst.has(m) ? 0 : texture.channel;
      const from = channel ? null : placed;
      const through = from && channelMatrixOf(m, from);
      if (!channel && (!from || (from === texture && through === texture.matrix))) return uvw;
      uvMatrixOf(texture);
      if (through && (through.equals(texture.matrix) || Math.abs(through.determinant()) < 1e-9)) return uvw;
      // An image not turned over on upload (glTF's) has its v turned to Max's, before and after.
      const flip = (t: THREE.Texture) => (t.flipY ? new THREE.Matrix3() : new THREE.Matrix3().set(1, 0, 0, 0, -1, 1, 0, 0, 1));
      const to = flip(texture).multiply(texture.matrix);
      const e = (from ? to.multiply(flip(from).multiply(through!).invert()) : to).elements;
      return { ...uvw, uvw_channel: String(channel + 1), uvw_transform: `Transform(Matrix(${vec(e[0]!, e[1]!, 0)}, ${vec(e[3]!, e[4]!, 0)}, ${vec(0, 0, 1)}), ${vec(e[6]!, e[7]!, 0)})` };
    };
    if (glow && emissiveMap && !drawn) {
      const bitmap = await bufferOf(emissiveMap);
      if (bitmap) {
        const tex = `${name}_glow`;
        out.push(plugin("UVWGenChannel", `${tex}_uvw`, uvwOf(emissiveMap)));
        out.push(plugin("TexBitmap", tex, { bitmap, uvwgen: `${tex}_uvw`, color_mult: `AColor(${num(glow.r)}, ${num(glow.g)}, ${num(glow.b)}, 1)` }));
        brdf.self_illumination = glowMap = tex;
      }
    }
    // A VRayMtl goes as V-Ray's own material, its settings as they are (@3js-studio/materials, specs.ts, its MAXScript names).
    const record = (m.userData as { record?: { type: string; params: Record<string, unknown> } }).record;
    if (record?.type === "openPBR") {
      // OpenPBR Surface as V-Ray 7 takes it: VRayMtl in its OpenPBR shading model, which boa-ray reads (option_shading_model 1),
      // roughness as roughness. Transmission's colour is a tint at the surface, or the colour light takes after Depth
      // (V-Ray's fog) when a depth is given.
      const q = (n: string, d: number) => (typeof record.params[n] === "number" ? (record.params[n] as number) : d);
      const qc = (n: string, d: string) => colorOf(record.params[n], d);
      const transmission = q("transmission_weight", 0);
      const depth = q("transmission_depth", 0);
      const tint = qc("transmission_color", "#ffffff");
      Object.assign(brdf, {
        option_shading_model: "1",
        option_use_roughness: "1",
        diffuse: color(qc("base_color", "#cccccc").multiplyScalar(q("base_weight", 1))),
        roughness: num(q("base_diffuse_roughness", 0)),
        reflect: color(qc("specular_color", "#ffffff")),
        reflect_weight: num(q("specular_weight", 1)),
        reflect_glossiness: num(q("specular_roughness", 0.3)),
        fresnel: "1",
        fresnel_ior: num(q("specular_ior", 1.5)),
        metalness: num(q("base_metalness", 0)),
        anisotropy: num(q("specular_roughness_anisotropy", 0)),
        refract: color(depth > 0 ? new THREE.Color(1, 1, 1) : tint, transmission),
        refract_ior: num(q("specular_ior", 1.5)),
        refract_glossiness: num(q("specular_roughness", 0.3)),
        refract_thin_walled: record.params.geometry_thin_walled ? "1" : "0",
        // Light shines through glass, tinted: without it a window's pane shut the sun out.
        ...(transmission > 0 && { refract_affect_shadows: "1" }),
        ...(depth > 0 && { fog_color: color(tint), fog_depth: num(depth), fog_mult: "1", fog_unit_scale_on: "0" }),
        coat_amount: num(q("coat_weight", 0)),
        coat_color: color(qc("coat_color", "#ffffff")),
        coat_glossiness: num(q("coat_roughness", 0)),
        coat_ior: num(q("coat_ior", 1.6)),
        coat_darkening: num(q("coat_darkening", 1)),
        sheen_amount: num(q("fuzz_weight", 0)),
        sheen_color: color(qc("fuzz_color", "#ffffff")),
        sheen_glossiness: num(q("fuzz_roughness", 0.5)),
        thin_film_on: q("thin_film_weight", 0) > 0 ? "1" : "0",
        thin_film_thickness: "1",
        thin_film_thickness_min: "0",
        thin_film_thickness_max: num(q("thin_film_thickness", 0.5) * 1000),
        thin_film_ior: num(q("thin_film_ior", 1.4)),
        opacity: num(q("geometry_opacity", 1)),
        // A map wired into the emission colour was written above as a texture times the luminance: kept. The constant
        // went over it, and a screen's image reached boa-ray as one flat colour.
        self_illumination: glowMap ?? color(qc("emission_color", "#ffffff"), q("emission_luminance", 0)),
      });
    } else if (record?.type === "vrayMtl") {
      const v = (name: string, fallback: number) => (typeof record.params[name] === "number" ? (record.params[name] as number) : fallback);
      const c = (name: string, fallback: string) => color(new THREE.Color(typeof record.params[name] === "string" ? (record.params[name] as string) : fallback));
      Object.assign(brdf, {
        diffuse: c("diffuse", "#808080"),
        roughness: num(v("diffuse_roughness", 0)),
        reflect: c("reflection", "#000000"),
        reflect_glossiness: num(v("reflection_glossiness", 1)),
        fresnel: "1",
        fresnel_ior: num(v("reflection_ior", 1.6)),
        metalness: num(v("reflection_metalness", 0)),
        refract: c("refraction", "#000000"),
        refract_glossiness: num(v("refraction_glossiness", 1)),
        refract_ior: num(v("refraction_ior", 1.6)),
        fog_color: c("refraction_fogColor", "#ffffff"),
        fog_mult: num(v("refraction_fogMult", 1)),
        coat_amount: num(v("coat_amount", 0)),
        coat_color: c("coat_color", "#ffffff"),
        coat_glossiness: num(v("coat_glossiness", 1)),
        coat_ior: num(v("coat_ior", 1.6)),
        sheen_color: c("sheen_color", "#000000"),
        sheen_glossiness: num(v("sheen_glossiness", 0.8)),
        self_illumination: glowMap ?? color(new THREE.Color(typeof record.params.selfIllumination === "string" ? (record.params.selfIllumination as string) : "#000000"), v("selfIllumination_multiplier", 1)),
      });
    } else {
      // Every other material (Physical, Standard, glTF's) as three draws it: its transmission is V-Ray's refraction, as
      // @boxofapps/ray-three writes it. Until 2026-12-12 it went out opaque, and a window's glass rendered as a white sheet in
      // boa-ray. Thickness 0 is three's thin surface; otherwise its attenuation is V-Ray's fog.
      const t = m.transmission ?? 0;
      if (t > 0) {
        brdf.refract = color(new THREE.Color(1, 1, 1), t);
        brdf.refract_ior = num(m.ior ?? 1.5);
        brdf.refract_glossiness = num(1 - (m.roughness ?? 0));
        brdf.refract_affect_shadows = "1";
        if ((m.dispersion ?? 0) > 0) Object.assign(brdf, { dispersion_on: "1", dispersion: num(20 / m.dispersion!) });
        if ((m.thickness ?? 0) <= 0) brdf.refract_thin_walled = "1";
        else if (m.attenuationColor && Number.isFinite(m.attenuationDistance)) Object.assign(brdf, { fog_color: color(m.attenuationColor), fog_depth: num(m.attenuationDistance!), fog_unit_scale_on: "0" });
      }
      if (m.transparent && m.opacity < 1) brdf.opacity = num(m.opacity);
    }
    // With a Code Map or Break Up Tiling under it, every slot the views draw comes from the maps' own tree, its images too.
    if (drawn) {
      await mapsOnto(brdf, name, m, drawn, record?.type);
      if (drawn.without.length) without.push({ material: m.name || name, maps: drawn.without });
      out.push(plugin("BRDFVRayMtl", `${name}_brdf`, brdf));
      out.push(plugin("MtlSingleBRDF", name, { brdf: `${name}_brdf` }));
      return name;
    }
    if (m.map) {
      const bitmap = await bufferOf(m.map);
      if (bitmap) {
        const tex = `${name}_map`;
        out.push(
          plugin("UVWGenChannel", `${tex}_uvw`, uvwOf(m.map)),
        );
        out.push(
          plugin("TexBitmap", tex, {
            bitmap,
            uvwgen: `${tex}_uvw`,
            color_mult: `AColor(${num(base.r)}, ${num(base.g)}, ${num(base.b)}, 1)`,
          }),
        );
        brdf.diffuse = tex;
        // A cutout kept in the colour image's alpha, as glTF has a leaf's.
        if ((m.alphaTest > 0 || m.transparent) && !m.alphaMap) brdf.opacity = `${tex}::out_alpha`;
      }
    }
    // A cutout (leaves, a perforated screen) from its own image. Left out, the surface rendered whole.
    if (m.alphaMap) {
      const bitmap = await bufferOf(m.alphaMap, false);
      if (bitmap) {
        const tex = `${name}_opacity`;
        out.push(plugin("UVWGenChannel", `${tex}_uvw`, uvwOf(m.alphaMap)));
        out.push(plugin("TexBitmap", tex, { bitmap, uvwgen: `${tex}_uvw`, color_mult: `AColor(${num(m.opacity)}, ${num(m.opacity)}, ${num(m.opacity)}, 1)` }));
        brdf.opacity = tex;
      }
    }
    // glTF's metallic-roughness texture (three gives it as both maps): roughness in green, metalness in blue, each
    // scaling its factor. Read as constants, Classroom 2's chrome came out matte: its factors are 1 and the texture
    // says how smooth and how metal each part is (2026-11-20).
    for (const [slot, texture, channel] of [["reflect_glossiness", m.roughnessMap, "green"], ["metalness", m.metalnessMap, "blue"]] as const) {
      if (!texture) continue;
      const bitmap = await bufferOf(texture, false);
      if (!bitmap) continue;
      const tex = `${name}_${slot}`;
      const factor = slot === "metalness" ? (m.metalness ?? 1) : (m.roughness ?? 1);
      out.push(plugin("UVWGenChannel", `${tex}_uvw`, uvwOf(texture)));
      out.push(plugin("TexBitmap", tex, { bitmap, uvwgen: `${tex}_uvw`, color_mult: `AColor(${num(factor)}, ${num(factor)}, ${num(factor)}, 1)` }));
      if (slot === "reflect_glossiness") {
        // The texture is roughness: V-Ray reads the slot as roughness with option_use_roughness.
        brdf.option_use_roughness = "1";
        brdf.reflect_glossiness = `${tex}::${channel}`;
      } else {
        // Metalness tints the reflection by the base colour itself: the reflection stays white.
        brdf.metalness = `${tex}::${channel}`;
        // A VRayMtl's own Reflection stands (black is no reflection, whatever its metalness).
        if (record?.type !== "vrayMtl") brdf.reflect = "Color(1, 1, 1)";
      }
    }
    // A tangent-space normal map, as VRayMtl's own bump slot takes one (type 1), which boa-ray reads on its GPU too. It was
    // left out without a word, so a relief reached boa-ray only through a MaterialX graph, which its GPU can't run.
    if (m.normalMap) {
      const bitmap = await bufferOf(m.normalMap, false);
      if (bitmap) {
        const tex = `${name}_normal`;
        out.push(plugin("UVWGenChannel", `${tex}_uvw`, uvwOf(m.normalMap)));
        out.push(plugin("TexBitmap", tex, { bitmap, uvwgen: `${tex}_uvw` }));
        Object.assign(brdf, { bump_map: tex, bump_type: "1", bump_amount: num(m.normalScale?.x ?? 1) });
      }
    }
    out.push(plugin("BRDFVRayMtl", `${name}_brdf`, brdf));
    out.push(plugin("MtlSingleBRDF", name, { brdf: `${name}_brdf` }));
    return name;
  }

  // Read once a material: a document's images are inside its text, and a Multi/Sub-Object's list is long.
  const channels = new Map<Surface, number[]>();
  const channelsRead = (m: Surface, coded: DrawnMaps | undefined) => {
    const read = channels.get(m) ?? (onFirst.has(m) ? [] : furtherChannels(m, coded));
    channels.set(m, read);
    return read;
  };
  const taken = new Map<string, number>();
  const nodes: Vrscene["nodes"] = [];
  const found: THREE.Mesh[] = [];
  root.traverse((o) => {
    // Light icons' pick shapes are the views' helpers, not geometry.
    if (
      o instanceof THREE.Mesh &&
      !o.userData.helper &&
      drawn(o) &&
      (options.renders?.(o) ?? true)
    )
      found.push(o);
  });
  const surfacesOf = (mesh: THREE.Mesh) => options.standIn?.(mesh) ?? plainMaterialOf(mesh);
  // Again until none is added: a material moved to channel 1 may leave another object's reading two.
  for (let more = !!options.withoutMaterialX; more; ) {
    more = false;
    for (const mesh of found) {
      const list = [surfacesOf(mesh)].flat() as Surface[];
      const reads = list.map((m) => (onFirst.has(m) ? [1] : channelsOnGpu(m, codedOf(m), graphOf(m))));
      if (new Set(reads.flat()).size < 2) continue;
      list.forEach((m, k) => {
        if (onFirst.has(m) || !reads[k]!.some((c) => c > 1) || typeof m.userData.mapChannel === "number") return;
        // A graph says its channel itself, so it goes plain in place of moving; its maps are then asked about as any others.
        if (graphOf(m) !== undefined) graphsLeft.add(m);
        else onFirst.add(m);
        more = true;
      });
    }
  }
  for (const mesh of found) {
    const geometry = mesh.geometry as THREE.BufferGeometry;
    const position = geometry.getAttribute("position");
    if (!position?.count) continue;
    const index = geometry.getIndex();
    const corners = index ? index.count : position.count;
    const triangles = Math.floor(corners / 3);
    if (!triangles) continue;
    const at = (k: number) => (index ? index.getX(k) : k);
    const id = plainName(options.nameOf?.(mesh) ?? "");
    const nth = taken.get(id) ?? 0;
    taken.set(id, nth + 1);
    const name = id ? `mesh_${id}${nth ? `_${nth}` : ""}` : `mesh_${nth}`;
    const own = surfacesOf(mesh);
    const list = Array.isArray(own) ? (own as Surface[]) : [own as Surface];
    // Each triangle's material: its group's, or the one material.
    const slot = new Int32Array(triangles);
    if (Array.isArray(own))
      for (const group of geometry.groups)
        for (
          let t = Math.floor(group.start / 3);
          t < Math.min(triangles, Math.floor((group.start + group.count) / 3));
          t++
        )
          slot[t] = group.materialIndex ?? 0;

    const params: Record<string, string> = {};
    const coded = list.map(codedOf);
    const further = new Set(list.flatMap((m, k) => channelsRead(m, coded[k])));
    const data = meshDataOf(geometry, triangles, at, list, slot, coded, further, options.bakeChannel, onFirst);
    let mtl: string;
    if (list.length > 1) {
      const names = await Promise.all(list.map((m) => material(m)));
      mtl = `${name}_multi`;
      out.push(
        plugin("MtlMulti", mtl, {
          mtls_list: `List(${names.join(",")})`,
          ids_list: `ListInt(${names.map((_, k) => k).join(",")})`,
        }),
      );
    } else mtl = await material(list[0]!);
    mtl = wrapForProperties(out, name, mtl, options.properties?.(mesh) ?? null);
    out.push(plugin("GeomStaticMesh", name, params, data));
    nodes.push({ node: `${name}_node`, mesh });
    const place = transform(THREE_TO_MAX.clone().multiply(mesh.matrixWorld));
    const copies = mesh instanceof THREE.InstancedMesh ? placesOf(mesh, `${name}_node`) : null;
    if (copies === "") {
      nodes.pop();
      continue;
    }
    // A mesh of many copies is V-Ray's instancer: the shape once, as a node hidden where it stands, and a node that shows it at each place.
    out.push(
      plugin("Node", `${name}_node`, {
        transform: copies ? transform(new THREE.Matrix4()) : place,
        geometry: name,
        material: mtl,
        visible: copies ? "0" : "1",
        ...userAttributesOf(mesh),
      }),
    );
    if (copies) {
      out.push(plugin("Instancer2", `${name}_places`, { instances: copies }));
      out.push(plugin("Node", `${name}_copies`, { transform: place, geometry: `${name}_places`, material: mtl, visible: "1" }));
    }
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (mesh instanceof THREE.InstancedMesh) mesh.computeBoundingBox();
    const box = mesh instanceof THREE.InstancedMesh ? mesh.boundingBox! : geometry.boundingBox!;
    bounds.union(box.clone().applyMatrix4(mesh.matrixWorld));
  }

  out.push(...fogPlugins(root, options));
  const volumes: { name: string; path: string }[] = [];
  out.push(...volumePlugins(root, options, volumes));

  // The scene's lights; until it has some, a stand-in: a soft dome and a key light above and to
  // the front left of the camera, sized and placed from the scene's bounds.
  const lights = (options.lights ?? []).filter((l) => l.params.enabled !== false);
  if (lights.length) {
    // One sky, as the views and the GPU tracers have: the first Sun with Sky on, and only where no Dome lights the scene.
    const skyFrom = lights.some((l) => l.type === "domeLight") ? undefined : lights.find((l) => l.type === "sunLight" && l.params.sky !== false);
    lights.forEach((l) => {
      // A Sun's sky goes as an .hdr made here.
      if (l === skyFrom) {
        const made = sunAndSky(l.params, shiningOf(l.space));
        if (made.texture) files.set(skyFileName(made.key), { name: skyFileName(made.key), bytes: made.hdr() });
      }
      // A Dome's image and a Free Light's web go with the scene, as bitmaps do.
      for (const key of [l.params.image, l.params.ies]) {
        const asset = typeof key === "string" ? assetOf(key) : undefined;
        if (asset) {
          const name = assetFileName(key as string, asset.name);
          files.set(name, { name, bytes: asset.bytes });
        }
      }
      out.push(...lightPlugins(l, l === skyFrom));
    });
    return { plugins: out, files: [...files.values()], plain, graphs, onFirst: [...onFirst].filter((m) => !drawnMapsOf(m)).map((m) => m.name || plainName(m.uuid)), codeMaps, without, repeating: [...repeating], nodes, ...(options.volumeFiles === "page" && { volumes }) };
  }
  out.push(
    plugin("LightDome", "studioDome", {
      color: "Color(1, 1, 1)",
      intensity: "0.5",
      invisible: "0",
    }),
  );
  if (!bounds.isEmpty()) {
    const centre = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 1);
    const toCamera = camera.getWorldPosition(new THREE.Vector3()).sub(centre).setY(0).normalize();
    if (!toCamera.lengthSq()) toCamera.set(0, 0, 1);
    const side = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), toCamera).normalize();
    const at = centre
      .clone()
      .addScaledVector(toCamera, radius * 1.6)
      .addScaledVector(side, -radius * 1.4)
      .add(new THREE.Vector3(0, radius * 2.2, 0));
    // A light faces down its −Z: placed like a camera looking at the centre.
    const key = new THREE.Matrix4().lookAt(at, centre, new THREE.Vector3(0, 1, 0)).setPosition(at);
    const half = radius * 0.5;
    out.push(
      plugin("LightRectangle", "studioKey", {
        transform: transform(THREE_TO_MAX.clone().multiply(key)),
        u_size: num(half),
        v_size: num(half),
        color: "Color(1, 0.97, 0.92)",
        intensity: "9",
        units: "0",
        invisible: "1",
      }),
    );
  }
  return { plugins: out, files: [...files.values()], plain, graphs, onFirst: [...onFirst].filter((m) => !drawnMapsOf(m)).map((m) => m.name || plainName(m.uuid)), codeMaps, without, repeating: [...repeating], nodes, ...(options.volumeFiles === "page" && { volumes }) };
}
