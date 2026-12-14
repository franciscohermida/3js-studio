// The scene as a .vrscene, the text boa-ray renders (as V-Ray's exporter writes it from 3ds Max): every
// mesh a view draws as a GeomStaticMesh under a Node, its material as a BRDFVRayMtl (colour,
// roughness, metalness, a colour map), the camera as a RenderView, and the light: a dome for the
// studio light the views use and one rectangle key light for shadows, both placed from the scene's
// bounds until the scene has lights of its own. Coordinates are Max's (Z up), as in a file from Max.
import { shiningOf, sunAndSky } from "@3js-studio/renderers/sky";
import { LAYER } from "@3js-studio/viewport";
import type { BoaRayFile } from "@boxofapps/ray-wasm";
import { type Params, type RenderFlags, VRAY_DEFAULTS, type VRayObjectProperties } from "@3js-studio/scene";
import { colorOf } from "@3js-studio/materials";
import * as THREE from "three";

import { assetOf } from "../materials/assets.ts";
import { originalOf } from "../projectFolder.ts";
import { renderMaterialOf } from "./renderMaterial.ts";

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
  properties?: (o: THREE.Object3D) => { render: RenderFlags; vray: VRayObjectProperties } | null;
  /** The scene's lights: their kind and settings (`@3js-studio/scene` lights.ts) and object space in the world. */
  lights?: { id: string; type: string; params: Params; space: THREE.Matrix4 }[];
  /**
   * MaterialX graphs left out, each material written plain (its own base colour, roughness and metalness): for boa-ray
   * forced onto the GPU, whose kernel has no graphs, so the rest of the scene can be seen there. Their names go in
   * `Vrscene.plain`.
   */
  withoutMaterialX?: boolean;
}

const pnum = (p: Params, name: string, d: number) =>
  typeof p[name] === "number" ? (p[name] as number) : d;
const pcolor = (p: Params) =>
  color(new THREE.Color(typeof p.color === "string" ? p.color : "#ffffff"));

/** A scene light as boa-ray reads it (V-Ray's plugins): area lights as LightRectangle, the rest by kind. */
/** The file a Sun's sky goes to boa-ray as: one name for each image. */
const skyFileName = (key: string) => `sky_${[...key].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7).toString(16).replace("-", "n")}.hdr`;

/** A name for a light's file in the scene text: its hash keeps two of one name apart, and only plain characters go in. */
const assetFileName = (key: string, name: string) => `${key.slice(0, 12)}_${name.replace(/[^\w.-]/g, "_")}`;

function lightPlugin(l: NonNullable<VrsceneOptions["lights"]>[number], k: number, withSky = false): string {
  const p = l.params;
  const name = `light_${k}`;
  const placed = transform(THREE_TO_MAX.clone().multiply(l.space));
  const base = { transform: placed, color: pcolor(p), intensity: num(pnum(p, "intensity", 1)) };
  const flag = (n: string) => (p[n] === true ? "1" : "0");
  switch (l.type) {
    case "planeLight":
      return plugin("LightRectangle", name, {
        ...base,
        u_size: num(pnum(p, "width", 0) / 2),
        v_size: num(pnum(p, "length", 0) / 2),
        units: "0",
        doubleSided: flag("doubleSided"),
        invisible: flag("invisible"),
      });
    case "discLight":
      return plugin("LightRectangle", name, {
        ...base,
        is_disc: "1",
        u_size: num(pnum(p, "radius", 0)),
        v_size: num(pnum(p, "radius", 0)),
        units: "0",
        doubleSided: flag("doubleSided"),
        invisible: flag("invisible"),
      });
    case "sphereLight":
      return plugin("LightSphere", name, {
        ...base,
        radius: num(pnum(p, "radius", 0)),
        units: "0",
        invisible: flag("invisible"),
      });
    case "domeLight": {
      const image = typeof p.image === "string" ? assetOf(p.image) : undefined;
      // Wrapped round the scene, by the renderer's own environment mapping.
      const sky = image
        ? [
            plugin("BitmapBuffer", `${name}_bitmap`, { file: `"${assetFileName(p.image as string, image.name)}"`, color_space: /\.(hdr|exr)$/i.test(image.name) ? "0" : "2", filter_type: "1" }),
            // V-Ray's spherical layout (what Max writes for VRayHDRI, and what boa-ray reads) turns the other way round Z
            // from three's, which the views use: mirrored back by the transform. Checked in boa-ray; in V-Ray, unmeasured.
            plugin("UVWGenEnvironment", `${name}_uvw`, { mapping_type: '"spherical_vray"', uvw_transform: "Transform(Matrix(Vector(1, 0, 0), Vector(0, -1, 0), Vector(0, 0, 1)), Vector(0, 0, 0))" }),
            plugin("TexBitmap", `${name}_tex`, { bitmap: `${name}_bitmap`, uvwgen: `${name}_uvw` }),
          ].join("\n") + "\n"
        : "";
      return (
        sky +
        plugin("LightDome", name, {
          color: pcolor(p),
          intensity: base.intensity,
          invisible: "0",
          // The whole sphere, as the views and the GPU tracers wrap an environment (V-Ray's default is the upper half).
          dome_spherical: "1",
          ...(image && { use_dome_tex: "1", dome_tex: `${name}_tex` }),
        })
      );
    }
    case "iesLight": {
      const web = typeof p.ies === "string" ? assetOf(p.ies) : undefined;
      if (!web) return plugin("LightOmni", name, { ...base, units: "0", decay: "2", shadows: "1" });
      return plugin("LightIES", name, { transform: placed, color: pcolor(p), photometric_scale: num(pnum(p, "intensity", 1)), ies_file: `"${assetFileName(p.ies as string, web.name)}"` });
    }
    case "omniLight":
      return plugin("LightOmni", name, { ...base, units: "0", decay: "2", shadows: "1" });
    case "spotLight": {
      // Max's Hotspot and Falloff are full angles; V-Ray's cone is the falloff, faded inward to the hotspot.
      const falloff = THREE.MathUtils.degToRad(pnum(p, "falloff", 45));
      const hotspot = Math.min(THREE.MathUtils.degToRad(pnum(p, "hotspot", 43)), falloff);
      return plugin("LightSpot", name, {
        ...base,
        units: "0",
        decay: "2",
        shadows: "1",
        coneAngle: num(falloff),
        penumbraAngle: num(-(falloff - hotspot) / 2),
        falloffType: "1",
      });
    }
    case "directLight":
      return plugin("LightDirect", name, { ...base, shadows: "1" });
    case "sunLight": {
      const made = sunAndSky(p, shiningOf(l.space));
      const sun = plugin("LightDirect", name, { transform: placed, color: color(made.color), intensity: num(made.intensity), shadows: "1" });
      if (!made.texture || !withSky) return sun;
      // The sky (@3js-studio/renderers/sky) as a dome, from its .hdr, which goes with the scene as a bitmap does.
      return (
        sun +
        "\n" +
        [
          plugin("BitmapBuffer", `${name}_sky_bitmap`, { file: `"${skyFileName(made.key)}"`, color_space: "0", filter_type: "1" }),
          // V-Ray's spherical layout; the image is written mirrored into it (sky.ts).
          plugin("UVWGenEnvironment", `${name}_sky_uvw`, { mapping_type: '"spherical_vray"' }),
          plugin("TexBitmap", `${name}_sky_tex`, { bitmap: `${name}_sky_bitmap`, uvwgen: `${name}_sky_uvw` }),
          plugin("LightDome", `${name}_sky`, { color: "Color(1, 1, 1)", intensity: "1", invisible: "0", dome_spherical: "1", use_dome_tex: "1", dome_tex: `${name}_sky_tex` }),
        ].join("\n")
      );
    }
  }
  return "";
}

export interface Vrscene {
  text: string;
  /** Bitmaps the text names, by file name; `files` keeps every one made so far, so an edit sends only new ones. */
  files: BoaRayFile[];
  /** The materials written plain, their graphs left out (`withoutMaterialX`). */
  plain?: string[];
}

const num = (n: number) => (Number.isFinite(n) ? String(+n.toPrecision(7)) : "0");
const vec = (x: number, y: number, z: number) => `Vector(${num(x)}, ${num(y)}, ${num(z)})`;

/**
 * Meshes as V-Ray's own binary lists (`ListVectorHex`, `ListIntHex`: a little-endian dump in hex), which V-Ray and
 * boa-ray both read: written and read without turning every number into text and back. A 2-million-triangle scene spent
 * most of boa-ray's 37 s start reading `ListVector(Vector(…), …)` (the renderer bench, 2026-12-12).
 */
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0").toUpperCase());
function hexOf(bytes: Uint8Array): string {
  const out = new Array<string>(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = HEX[bytes[i]!]!;
  return out.join("");
}
const vectorsHex = (values: Float32Array) => `ListVectorHex("${hexOf(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))}")`;
const intsHex = (values: Int32Array) => `ListIntHex("${hexOf(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))}")`;
const color = (c: THREE.Color, k = 1) => `Color(${num(c.r * k)}, ${num(c.g * k)}, ${num(c.b * k)})`;
/**
 * The material wrapped as V-Ray's exporter wraps it for an object's properties: MtlWrapper for V-Ray's
 * GI and matte settings, then MtlRenderStats for which rays see it (Max's Visible to Camera, to
 * Reflection/Refraction and Cast Shadows, and V-Ray's own visibility). Unwrapped at the defaults.
 */
function wrapForProperties(out: string[], name: string, mtl: string, p: { render: RenderFlags; vray: VRayObjectProperties } | null): string {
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
  const seen = { camera: p.render.visibleToCamera, reflections: p.render.visibleToReflections && v.visibleToReflections, refractions: p.render.visibleToReflections && v.visibleToRefractions, gi: v.visibleToGI, shadows: p.render.castShadows };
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
const plugin = (type: string, name: string, params: Record<string, string>) =>
  `${type} ${name} {\n${Object.entries(params)
    .map(([k, v]) => `  ${k}=${v};`)
    .join("\n")}\n}\n`;

/** Whether a view would draw it: shown along its whole chain and on the content layer. */
export function drawn(o: THREE.Object3D): boolean {
  // An object shown as its box (Display as Box) renders as itself.
  if (!o.layers.isEnabled(LAYER.content) && !o.layers.isEnabled(LAYER.renderOnly)) return false;
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

// Bitmaps made from three's textures, kept by image so a later write and other maps of it reuse them.
const bitmaps = new WeakMap<object, Promise<BoaRayFile | null>>();

async function encode(texture: THREE.Texture): Promise<BoaRayFile | null> {
  // A project folder's map renders from its file: the views' copy is smaller.
  const original = originalOf(texture);
  const full = original && (await createImageBitmap(original).catch(() => null));
  const image = (full ?? texture.image) as
    | (CanvasImageSource & { width: number; height: number })
    | { data: ArrayLike<number>; width: number; height: number }
    | null;
  if (!image?.width || !image.height) return null;
  const canvas = new OffscreenCanvas(image.width, image.height);
  const g = canvas.getContext("2d");
  if (!g) return null;
  if ("data" in image) {
    // A DataTexture: RGBA bytes, rows from the bottom as three uploads them.
    const pixels = new ImageData(
      new Uint8ClampedArray(image.data as ArrayLike<number>),
      image.width,
      image.height,
    );
    g.putImageData(pixels, 0, 0);
  } else g.drawImage(image, 0, 0);
  full?.close();
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return { name: `t_${texture.uuid}.png`, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

function bitmapOf(texture: THREE.Texture): Promise<BoaRayFile | null> {
  let made = bitmaps.get(texture.source);
  if (!made) {
    made = encode(texture).catch(() => null);
    bitmaps.set(texture.source, made);
    // An image still decoding gives nothing yet: the next write tries again.
    void made.then((file) => file ?? bitmaps.delete(texture.source));
  }
  return made;
}

type Surface = THREE.Material & {
  color?: THREE.Color;
  roughnessMap?: THREE.Texture | null;
  metalnessMap?: THREE.Texture | null;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
  emissiveMap?: THREE.Texture | null;
  map?: THREE.Texture | null;
  roughness?: number;
  metalness?: number;
  opacity: number;
  ior?: number;
  transmission?: number;
  thickness?: number;
  attenuationColor?: THREE.Color;
  attenuationDistance?: number;
  dispersion?: number;
};

/** Writes the scene drawn under `root` as seen by `options.camera`. */
export async function writeVrscene(
  root: THREE.Object3D,
  options: VrsceneOptions,
): Promise<Vrscene> {
  root.updateMatrixWorld(true);
  const out: string[] = [];
  const files = new Map<string, BoaRayFile>();
  const materials = new Map<THREE.Material, string>();
  const plain: string[] = [];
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
  // the rest (boa-ray builds it across its workers after the first coarse pass; a camera move keeps it).
  out.push(plugin("SettingsGI", "settingsGI", { on: "1", primary_engine: "2", secondary_engine: "3" }));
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
  // (boa-ray reads use_dof, f_number and specify_focus / focus_distance, within 0.2% of V-Ray),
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

  async function material(m: Surface): Promise<string> {
    const known = materials.get(m);
    if (known) return known;
    const name = `mtl_${materials.size}`;
    materials.set(m, name);
    // A material drawn from a MaterialX document (OpenPBR with MaterialX maps) goes as that document, beside the scene,
    // read by V-Ray's material-file loader as 3ds Max exports one; boa-ray evaluates its graph as MuTracer does.
    // As the tracers read it (boa-ray reads a geompropvalue or a bump as 0), in Max's world, which is boa-ray's and V-Ray's
    // (materialx.ts, MaterialXOptions).
    const data = m.userData as { materialX?: unknown; materialXForTracers?: unknown; materialXForMax?: unknown };
    const materialX = typeof data.materialXForMax === "string" ? data.materialXForMax : typeof data.materialXForTracers === "string" ? data.materialXForTracers : data.materialX;
    if (typeof materialX === "string" && options.withoutMaterialX) plain.push(m.name || name);
    else if (typeof materialX === "string") {
      const file = `${name}.mtlx`;
      // A Max map in the document is its baked image as a data URL (materialx.ts): written out as a file beside the
      // document, which boa-ray reads as V-Ray reads a .mtlx's images, and named there instead.
      let k = 0;
      const text = materialX.replace(/value="data:image\/png;base64,([^"]+)"/g, (_all, data: string) => {
        const image = `${name}_image${k++}.png`;
        files.set(image, { name: image, bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) });
        return `value="${image}"`;
      });
      files.set(file, { name: file, bytes: new TextEncoder().encode(text) });
      out.push(plugin("MtlVRmat", name, { filename: `"${file}"`, mtlname: `"material"` }));
      return name;
    }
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
    if (glow && emissiveMap) {
      const file = await bitmapOf(emissiveMap);
      if (file) {
        files.set(file.name, file);
        const tex = `${name}_glow`;
        out.push(plugin("BitmapBuffer", `${tex}_bitmap`, { file: `"${file.name}"`, color_space: emissiveMap.colorSpace === THREE.SRGBColorSpace ? "2" : "0", filter_type: "1" }));
        out.push(plugin("UVWGenChannel", `${tex}_uvw`, { uvw_channel: "1", wrap_u: "1", wrap_v: "1" }));
        out.push(plugin("TexBitmap", tex, { bitmap: `${tex}_bitmap`, uvwgen: `${tex}_uvw`, color_mult: `AColor(${num(glow.r)}, ${num(glow.g)}, ${num(glow.b)}, 1)` }));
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
    if (m.map) {
      const file = await bitmapOf(m.map);
      if (file) {
        files.set(file.name, file);
        const tex = `${name}_map`;
        out.push(
          plugin("BitmapBuffer", `${tex}_bitmap`, {
            file: `"${file.name}"`,
            color_space: m.map.colorSpace === THREE.SRGBColorSpace ? "2" : "0",
            filter_type: "1",
          }),
        );
        out.push(
          plugin("UVWGenChannel", `${tex}_uvw`, { uvw_channel: "1", wrap_u: "1", wrap_v: "1" }),
        );
        out.push(
          plugin("TexBitmap", tex, {
            bitmap: `${tex}_bitmap`,
            uvwgen: `${tex}_uvw`,
            color_mult: `AColor(${num(base.r)}, ${num(base.g)}, ${num(base.b)}, 1)`,
          }),
        );
        brdf.diffuse = tex;
      }
    }
    // glTF's metallic-roughness texture (three gives it as both maps): roughness in green, metalness in blue, each
    // scaling its factor. Read as constants, Classroom 2's chrome came out matte: its factors are 1 and the texture
    // says how smooth and how metal each part is (2026-11-20).
    for (const [slot, texture, channel] of [["reflect_glossiness", m.roughnessMap, "green"], ["metalness", m.metalnessMap, "blue"]] as const) {
      if (!texture) continue;
      const file = await bitmapOf(texture);
      if (!file) continue;
      files.set(file.name, file);
      const tex = `${name}_${slot}`;
      const factor = slot === "metalness" ? (m.metalness ?? 1) : (m.roughness ?? 1);
      out.push(plugin("BitmapBuffer", `${tex}_bitmap`, { file: `"${file.name}"`, color_space: "0", filter_type: "1" }));
      out.push(plugin("UVWGenChannel", `${tex}_uvw`, { uvw_channel: "1", wrap_u: "1", wrap_v: "1" }));
      out.push(plugin("TexBitmap", tex, { bitmap: `${tex}_bitmap`, uvwgen: `${tex}_uvw`, color_mult: `AColor(${num(factor)}, ${num(factor)}, ${num(factor)}, 1)` }));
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
    out.push(plugin("BRDFVRayMtl", `${name}_brdf`, brdf));
    out.push(plugin("MtlSingleBRDF", name, { brdf: `${name}_brdf` }));
    return name;
  }

  let meshes = 0;
  const found: THREE.Mesh[] = [];
  root.traverse((o) => {
    // Light icons' pick shapes are the views' helpers, not geometry.
    if (
      o instanceof THREE.Mesh &&
      !(o instanceof THREE.InstancedMesh) &&
      !o.userData.helper &&
      drawn(o) &&
      (options.renders?.(o) ?? true)
    )
      found.push(o);
  });
  for (const mesh of found) {
    const geometry = mesh.geometry as THREE.BufferGeometry;
    const position = geometry.getAttribute("position");
    if (!position?.count) continue;
    const index = geometry.getIndex();
    const corners = index ? index.count : position.count;
    const triangles = Math.floor(corners / 3);
    if (!triangles) continue;
    const at = (k: number) => (index ? index.getX(k) : k);
    const name = `mesh_${meshes++}`;
    const own = renderMaterialOf(mesh);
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

    const vertices = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) vertices.set([position.getX(i), position.getY(i), position.getZ(i)], i * 3);
    const faces = new Int32Array(triangles * 3);
    for (let k = 0; k < triangles * 3; k++) faces[k] = at(k);
    const params: Record<string, string> = {
      vertices: vectorsHex(vertices),
      faces: intsHex(faces),
    };
    const normal = geometry.getAttribute("normal");
    if (normal) {
      const normals = new Float32Array(normal.count * 3);
      for (let i = 0; i < normal.count; i++) normals.set([normal.getX(i), normal.getY(i), normal.getZ(i)], i * 3);
      params.normals = vectorsHex(normals);
      params.faceNormals = params.faces!;
    }
    // UVs per triangle corner, through each face's map: its repeat and offset baked in, and its v
    // turned to Max's (v up) when the image wasn't flipped on upload (glTF's convention).
    const uv = geometry.getAttribute("uv");
    // A MaterialX graph may read texcoord, so its meshes carry their UVs as they are.
    if (uv && list.some((m) => m.map || m.roughnessMap || m.metalnessMap || m.emissiveMap || typeof m.userData.materialX === "string")) {
      const uvw = new Float32Array(triangles * 9);
      const p = new THREE.Vector2();
      for (let t = 0; t < triangles; t++) {
        // Through the texture its maps share (glTF's metallic-roughness alone on a chrome, as often as with a colour map).
        const surface = list[slot[t]!];
        const map = surface?.map ?? surface?.roughnessMap ?? surface?.metalnessMap ?? surface?.emissiveMap;
        for (let c = 0; c < 3; c++) {
          p.set(uv.getX(at(3 * t + c)), uv.getY(at(3 * t + c)));
          if (map) {
            map.updateMatrix();
            p.applyMatrix3(map.matrix);
            if (!map.flipY) p.y = 1 - p.y;
          }
          uvw.set([p.x, p.y, 0], (3 * t + c) * 3);
        }
      }
      params.map_channels = `List(List(1, ${vectorsHex(uvw)}, ${intsHex(Int32Array.from({ length: triangles * 3 }, (_, k) => k))}))`;
    }
    let mtl: string;
    if (list.length > 1) {
      params.face_mtlIDs = intsHex(slot);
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
    out.push(plugin("GeomStaticMesh", name, params));
    out.push(
      plugin("Node", `${name}_node`, {
        transform: transform(THREE_TO_MAX.clone().multiply(mesh.matrixWorld)),
        geometry: name,
        material: mtl,
        visible: "1",
      }),
    );
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    bounds.union(geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld));
  }

  // The scene's lights; until it has some, a stand-in: a soft dome and a key light above and to
  // the front left of the camera, sized and placed from the scene's bounds.
  const lights = (options.lights ?? []).filter((l) => l.params.enabled !== false);
  if (lights.length) {
    // One sky, as the views and the GPU tracers have: the first Sun with Sky on, and only where no Dome lights the scene.
    const skyFrom = lights.some((l) => l.type === "domeLight") ? undefined : lights.find((l) => l.type === "sunLight" && l.params.sky !== false);
    lights.forEach((l, k) => {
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
      out.push(lightPlugin(l, k, l === skyFrom));
    });
    return { text: out.join("\n"), files: [...files.values()], plain };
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
  return { text: out.join("\n"), files: [...files.values()], plain };
}
