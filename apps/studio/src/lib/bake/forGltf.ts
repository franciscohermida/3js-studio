// What a `.glb` can't hold of the views' materials (Code Maps, procedurals, MaterialX graphs), drawn into images for the
// file alone: each object's own page, every slot such a map is wired to in an image of its own kind, a height or a normal
// map as a normal map with the tangents it is read by. The scene, its materials and the views aren't touched: this works
// on the export's copy of the tree. `planFor` reads the materials as they are when the export starts, at once; `drawPages`
// then takes its time, in tiles between which the page goes on, and can be stopped.
import { breaksUp, codeMapDrawn, codeMapState, codeOf, isPlaceholder, mapReads, renderTwinOf, sceneTime, type SurfaceSlot, surfaceMapsOf } from "@3js-studio/materials";
import type { MapRecord } from "@3js-studio/scene";
import * as THREE from "three";
import { attribute, cross, dot, float, ivec2, max, modelWorldMatrix, normalize, normalMap, normalView, screenCoordinate, texture as textureValue, textureLoad, uniform, varying, vec2, vec3, vec4 } from "three/tsl";
import { MeshBasicNodeMaterial, QuadMesh, type WebGPURenderer } from "three/webgpu";
import { Unwrapper } from "../offPage.ts";
import { yieldToPage } from "../settled.ts";
import { gltfPlaceOf, turnedByAngle, uvMatrixOf } from "../texturePlace.ts";
import { fillPage, LARGEST_ALLOWED, LARGEST_PAGE, packedPage, type PageSize, splitByPage, tangentsOf, TEXELS_PER_METRE, usableUvs, wholePage } from "./pages.ts";

export interface PageOptions {
  texelsPerMetre?: number;
  largestPage?: number;
  /** Write the pages as JPEG, but for one whose alpha counts. */
  jpeg?: boolean;
  signal?: AbortSignal;
  progress?: (done: number, of: number, doing: string) => void;
}

/** One page made: whose it is, how large, and what is on it. */
export interface BakedPage {
  objects: string[];
  materials: string[];
  width: number;
  height: number;
  texelsPerMetre: number;
  /** The map channel it is laid out on (1 is the first), and whether it was unwrapped for the file. */
  channel: number;
  unwrapped: boolean;
  images: string[];
}

// TSL's node types are generic over their kind; one loose type keeps the chain simple to write (as nodes.ts has it).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Value = any;
type Plain = THREE.MeshPhysicalMaterial;

/** A material as the file will have it but for its baked slots, and those slots. */
interface Surface {
  plain: Plain;
  bake: Partial<Record<SurfaceSlot, Value>>;
  /** How a baked opacity shows: cut out at a half, or blended. */
  opacity: "cut" | "blend";
  /** Reads where the object stands: each object it is on needs a page of its own. */
  alone: boolean;
  /** Its Bitmaps drawn on the page for their Break Up Tiling, by name. */
  broken: string[];
}

/** One object's surface to draw, and the others that come out the same. */
interface Part {
  meshes: THREE.Mesh[];
  names: string[];
  /** By material index (0 for a mesh with one). */
  surfaces: (Surface | null)[];
}

export interface GltfPlan {
  parts: Part[];
  /** What the file won't show as the views do, each a sentence naming its material. */
  notCarried: string[];
}

/** What each slot is called in the answer. */
const SLOTS: Record<SurfaceSlot, string> = { color: "base colour", roughness: "roughness", metalness: "metalness", emission: "emission", normal: "normal", opacity: "opacity", coat: "coat", coatRoughness: "coat roughness", specularColor: "specular colour", sheen: "sheen", transmission: "transmission" };

/** A material's nodes by slot, for one no record made (a host app's own). */
const NODE_SLOTS: Record<SurfaceSlot, string> = { color: "colorNode", roughness: "roughnessNode", metalness: "metalnessNode", emission: "emissiveNode", normal: "normalNode", opacity: "opacityNode", coat: "clearcoatNode", coatRoughness: "clearcoatRoughnessNode", specularColor: "specularColorNode", sheen: "sheenNode", transmission: "transmissionNode" };

const flat = (c: THREE.Color): Value => vec3(c.r, c.g, c.b);
const ONE: Value = float(1);

/** Whether two textures lie on the surface the same way: one image can stand for both. */
const placedAlike = (a: THREE.Texture, b: THREE.Texture) =>
  a.channel === b.channel && a.flipY === b.flipY && a.wrapS === b.wrapS && a.wrapT === b.wrapT && a.rotation === b.rotation && a.repeat.equals(b.repeat) && a.offset.equals(b.offset) && a.center.equals(b.center);

/** Whether glTF can place an image as the views do: not one turned and then tiled unequally. */
const placedInGltf = (texture: THREE.Texture) => !!gltfPlaceOf(uvMatrixOf(texture));

/** A slot's image on a plain material, as the material draws it. */
const PICTURED = {
  color: (image: THREE.Texture, m: Plain): Value => vec3(textureValue(image).rgb).mul(flat(m.color)),
  roughness: (image: THREE.Texture, m: Plain): Value => textureValue(image).g.mul(m.roughness),
  metalness: (image: THREE.Texture, m: Plain): Value => textureValue(image).b.mul(m.metalness),
  emission: (image: THREE.Texture, m: Plain): Value => vec3(textureValue(image).rgb).mul(flat(m.emissive)).mul(m.emissiveIntensity),
  normal: (image: THREE.Texture, m: Plain): Value => normalMap(textureValue(image), vec2(m.normalScale.x, m.normalScale.y)),
};

type Pictured = keyof typeof PICTURED;
/** The images of a plain material that glTF has a slot for. */
const imagesOf = (m: Plain): Record<Pictured, THREE.Texture | null> => ({ color: m.map, roughness: m.roughnessMap, metalness: m.metalnessMap, emission: m.emissiveMap, normal: m.normalMap });

export interface PlanOptions {
  /** The material each mesh has in the views. */
  drawnOn: (mesh: THREE.Mesh) => THREE.Material | THREE.Material[];
  nameOf: (mesh: THREE.Mesh) => string;
  /** Whether the file has the mesh move. */
  moves: (mesh: THREE.Mesh) => boolean;
  /** False to draw nothing, and name what is left out. */
  bakes: boolean;
}

/**
 * Reads what each mesh's materials draw that the file can't hold, and gives the meshes copies of their plain materials: an
 * edit made while the pages are drawn changes the scene's own in place. A cut-out image goes into its colour's alpha here.
 */
export function planFor(meshes: THREE.Mesh[], { drawnOn, nameOf, moves, bakes }: PlanOptions): GltfPlan {
  const notCarried = new Set<string>();
  const copies = new Map<THREE.Material, THREE.Material>();
  const textures = new Map<THREE.Texture, THREE.Texture>();
  const copyOf = <M extends THREE.Material>(plain: M, make = () => plain.clone()): M => {
    let copy = copies.get(plain) as M | undefined;
    if (!copy) {
      copies.set(plain, (copy = make() as M));
      for (const [key, map] of Object.entries(copy)) {
        if (!(map instanceof THREE.Texture)) continue;
        if (!textures.has(map)) textures.set(map, map.clone());
        (copy as unknown as Record<string, THREE.Texture>)[key] = textures.get(map)!;
      }
    }
    return copy;
  };
  const known = new Map<THREE.Material, Surface | null>();
  const surfaceOf = (drawn: THREE.Material): Surface | null => {
    if (!known.has(drawn)) known.set(drawn, readSurface(drawn, copyOf, notCarried, bakes));
    return known.get(drawn)!;
  };
  const parts = new Map<string, Part>();
  const ids = new Map<object, number>();
  const idOf = (o: object) => ids.get(o) ?? (ids.set(o, ids.size), ids.size - 1);
  for (const mesh of meshes) {
    const drawn = drawnOn(mesh);
    const { geometry } = mesh;
    if (!geometry.getAttribute("position")) continue;
    const used = Array.isArray(drawn) ? new Set(geometry.groups.map((g) => g.materialIndex ?? 0)) : new Set([0]);
    const list = Array.isArray(drawn) ? drawn : [drawn];
    const surfaces = list.map((m, k) => (used.has(k) && m ? surfaceOf(m) : null));
    if (!bakes || !surfaces.some((s) => s && Object.keys(s.bake).length)) continue;
    const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
    if (instanced && instanced.count > 1) {
      list.forEach((m, k) => {
        if (surfaces[k] && readsPlace(m)) notCarried.add(`${m.name}: ${nameOf(mesh)}'s ${instanced.count} packed copies share one page, so each wears the first one's picture of a map that reads where it stands.`);
      });
    }
    if (moves(mesh)) list.forEach((m, k) => surfaces[k] && readsWorld(m) && notCarried.add(`${m.name}: a map of it reads where it stands in the scene, and ${nameOf(mesh)} moves: the file has its picture as it is now, moving along.`));
    // The same picture: one shape, its materials, its size in the scene, and which hand it is.
    const m = matrixOf(mesh);
    const e = m.elements;
    const size = [0, 1, 2].flatMap((a) => [0, 1, 2].filter((b) => b >= a).map((b) => e[4 * a]! * e[4 * b]! + e[4 * a + 1]! * e[4 * b + 1]! + e[4 * a + 2]! * e[4 * b + 2]!));
    const largest = Math.max(...size.map(Math.abs)) || 1;
    const key = [idOf(geometry), ...list.map((x, k) => (surfaces[k] ? idOf(x) : "")), Math.round(1e3 * Math.log(largest)), ...size.map((x) => Math.round((1e3 * x) / largest)), m.determinant() < 0, surfaces.some((s) => s?.alone) ? idOf(mesh) : ""].join();
    const part = parts.get(key);
    if (part) part.meshes.push(mesh), part.names.push(nameOf(mesh));
    else parts.set(key, { meshes: [mesh], names: [nameOf(mesh)], surfaces });
  }
  for (const mesh of meshes) mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => copyOf(m)) : copyOf(mesh.material);
  return { parts: [...parts.values()], notCarried: [...notCarried] };
}

const readsWorld = (drawn: THREE.Material) => Object.values(surfaceMapsOf(drawn)?.maps ?? {}).flat().some((map) => mapReads(map).world);

/** Whether a material reads the point where the object, or this copy of it, is: its own space or the world's. */
function readsPlace(drawn: THREE.Material): boolean {
  const maps = surfaceMapsOf(drawn);
  if (!maps) return (drawn as { isNodeMaterial?: boolean }).isNodeMaterial === true;
  return Object.values(maps.maps)
    .flat()
    .some((map) => mapReads(map).world || mapReads(map).space);
}

/** From the mesh's own space to the world, in metres; a packed mesh's, its first copy's. */
function matrixOf(mesh: THREE.Mesh): THREE.Matrix4 {
  const first = firstCopy(mesh);
  return first ? mesh.matrixWorld.clone().multiply(first) : mesh.matrixWorld.clone();
}
function firstCopy(mesh: THREE.Mesh): THREE.Matrix4 | null {
  const packed = mesh as THREE.InstancedMesh;
  if (!packed.isInstancedMesh) return null;
  const m = new THREE.Matrix4();
  if (packed.count) packed.getMatrixAt(0, m);
  return m;
}

/** What of one material has to be drawn, or null for one the file holds whole. */
function readSurface(drawn: THREE.Material, copyOf: (plain: Plain, make?: () => Plain) => Plain, notCarried: Set<string>, bakes: boolean): Surface | null {
  const say = (what: string) => notCarried.add(`${drawn.name || "A material with no name"}: ${what}`);
  const nodes = (drawn as { isNodeMaterial?: boolean }).isNodeMaterial === true;
  const maps = surfaceMapsOf(drawn);
  const twin = renderTwinOf(drawn) as Plain;
  const plain = twin === drawn && nodes ? plainOf(drawn) : twin;
  const all: Partial<Record<SurfaceSlot, Value>> = maps ? { ...maps.nodes } : {};
  if (!maps && nodes) {
    for (const [slot, node] of Object.entries(NODE_SLOTS) as [SurfaceSlot, string][]) {
      const value = (drawn as unknown as Record<string, Value>)[node];
      if (value) all[slot] = value;
    }
    if ((drawn as unknown as { positionNode?: unknown }).positionNode) say("its shader moves the surface, which the file leaves where it is.");
    if ((drawn as unknown as { fragmentNode?: unknown }).fragmentNode || (drawn as unknown as { outputNode?: unknown }).outputNode) say("its shader draws its own output, which the file has no place for.");
  }
  if (!nodes && typeof drawn.userData.materialX === "string") say("its MaterialX graph hadn't been compiled yet: exported at its plain values, as the views still show it.");
  // three draws an ordinary material by its textures: of its record's slots, only the cut-out isn't glTF's to hold.
  if (!nodes) for (const slot of Object.keys(all) as SurfaceSlot[]) if (slot !== "opacity" && slot !== "color") delete all[slot];
  if (!nodes) {
    if (!plain.alphaMap) delete all.opacity;
    else all.opacity ??= textureValue(plain.alphaMap).g;
  }

  const bake: Surface["bake"] = {};
  const held = imagesOf(plain);
  const taken = held as Partial<Record<SurfaceSlot, THREE.Texture | null>>;
  // An image the file could hold but for its Break Up Tiling, which glTF has no word for: drawn, or left repeating and named.
  const patched = (slot: SurfaceSlot) => (maps?.maps[slot] ?? []).filter(breaksUp);
  const drawnInPatches = (slot: SurfaceSlot) => bakes && patched(slot).length > 0;
  for (const [slot, value] of Object.entries(all) as [SurfaceSlot, Value][]) if (nodes && slot !== "opacity" && (!taken[slot] || drawnInPatches(slot))) bake[slot] = value;
  if (!bakes) {
    const repeating = [...new Set((Object.keys(all) as SurfaceSlot[]).filter((slot) => taken[slot] || slot === "opacity").flatMap(patched).map((map) => map.name))];
    if (repeating.length) say(`${repeating.join(", ")} ${repeating.length === 1 ? "repeats" : "repeat"} in the file: Break Up Tiling has to be drawn into an image, which the export was asked not to do.`);
  }
  const askew = (Object.keys(PICTURED) as Pictured[]).filter((slot) => held[slot] && !isPlaceholder(held[slot].image) && !placedInGltf(held[slot]));
  // glTF keeps roughness and metalness in one image: one of them drawn, the other's image is drawn onto the page with it.
  for (const [one, other] of [["roughness", "metalness"], ["metalness", "roughness"]] as const) if (bake[one] && all[other]) bake[other] = all[other];
  // And a cut-out in the colour's alpha: an image that lies as the colour's does goes straight in, any other is drawn.
  if (all.opacity) {
    const { alphaMap, map } = plain;
    const together = !!alphaMap && !bake.color && !drawnInPatches("opacity") && (!bakes || (!askew.includes("color") && placedInGltf(alphaMap))) && (!map || placedAlike(map, alphaMap)) && !isPlaceholder(alphaMap.image) && !isPlaceholder(map?.image);
    if (together) copyOf(plain, () => withAlpha(plain));
    else {
      // Turned images of an ordinary material by its textures, as three draws it, so the holes stay where their colour is.
      const copy = !nodes && (map?.rotation || alphaMap?.rotation) ? copyOf(plain) : null;
      bake.opacity = copy?.alphaMap ? textureValue(copy.alphaMap).g : all.opacity;
      if (copy?.map) bake.color ??= PICTURED.color(copy.map, copy);
      bake.color ??= all.color ? (nodes ? all.color : vec3(all.color).mul(flat(plain.color))) : map ? vec3(textureValue(map).rgb).mul(flat(plain.color)) : flat(plain.color);
    }
  }

  if (askew.length && bakes) {
    // From the export's own copies, as the material was when it started; a node material's by the node the views draw.
    const copy = copyOf(plain);
    const pictured = (slot: Pictured): Value => (nodes && all[slot]) || PICTURED[slot](imagesOf(copy)[slot]!, copy);
    for (const slot of askew) bake[slot] = pictured(slot);
    for (const [one, other] of [["roughness", "metalness"], ["metalness", "roughness"]] as const) if (bake[one] && held[other]) bake[other] ??= pictured(other);
    // The colour image's own alpha counts where nothing else cuts the surface out.
    if (!nodes && askew.includes("color") && !copy.alphaMap && (copy.transparent || copy.alphaTest > 0)) bake.opacity = textureValue(copy.map!).a.mul(copy.opacity);
  }

  // One with no record may read where it stands, but not when all it draws is its own images, by the UVs.
  let alone = !maps && (nodes || !askew.length);
  for (const slot of Object.keys(bake) as SurfaceSlot[]) {
    const under = maps?.maps[slot] ?? [];
    const named = (map: MapRecord) => `${map.name} in its ${SLOTS[slot]}`;
    const blind = under.filter((map) => mapReads(map).view && map.type !== "falloff");
    if (blind.length && bakes) {
      say(`${blind.map(named).join(", ")} reads where it is seen from, which an image can't hold: the file has the ${SLOTS[slot]}'s plain value.`);
      delete bake[slot];
      continue;
    }
    if (!bakes) continue;
    for (const map of under) {
      const reads = mapReads(map);
      alone ||= reads.world;
      if (map.type === "falloff") say(`${named(map)} changes with the view's direction, which an image can't hold: it is drawn as seen straight on.`);
      if (reads.time) say(`${named(map)} moves with time, which an image can't hold: it is drawn as at ${Number(sceneTime.value.toFixed(3))} s.`);
      if (map.type !== "code") continue;
      const state = codeMapState(codeOf(map));
      if (state === "ready") continue;
      const why = state === "checking" ? "hadn't been compiled yet" : `has a mistake (${state.reason})`;
      say(`${named(map)} ${why}: it is drawn ${codeMapDrawn(map.id) === undefined ? "as the flat colour the views show" : "by its last version that worked"}.`);
    }
  }
  for (const name of maps?.others ?? []) say(`its ${name.replaceAll("_", " ")} has a map, which glTF has no place for: the file has its plain value.`);
  for (const name of maps?.missing ?? []) say(`the image of ${name} isn't here: its plain stand-in was exported.`);
  const slots = Object.keys(bake) as SurfaceSlot[];
  if (!bakes) {
    if (slots.length) say(`its ${slots.map((s) => SLOTS[s]).join(", ")} ${slots.length === 1 ? "has a map" : "have maps"} glTF can't hold: exported at ${slots.length === 1 ? "its" : "their"} plain values, as the export was asked not to draw them into images.`);
    return null;
  }
  return { plain: copyOf(plain), bake, opacity: drawn.alphaTest > 0 ? "cut" : "blend", alone, broken: [...new Set(slots.flatMap(patched).map((map) => map.name))] };
}

/** An ordinary material with a node material's plain settings, for one that has no twin (a host app's own). */
function plainOf(drawn: THREE.Material): Plain {
  const kind = drawn as { isMeshPhysicalNodeMaterial?: boolean; isMeshStandardNodeMaterial?: boolean };
  if (kind.isMeshPhysicalNodeMaterial) return new THREE.MeshPhysicalMaterial().copy(drawn as never);
  if (kind.isMeshStandardNodeMaterial) return new THREE.MeshStandardMaterial().copy(drawn as never) as unknown as Plain;
  const from = drawn as THREE.MeshBasicMaterial;
  const plain = new THREE.MeshBasicMaterial({ name: drawn.name, side: drawn.side, transparent: drawn.transparent, opacity: drawn.opacity, alphaTest: drawn.alphaTest, map: from.map ?? null });
  if (from.color) plain.color.copy(from.color);
  return plain as unknown as Plain;
}

/** A material's cut-out image in the alpha of its colour's (white where it has none), where glTF reads it. */
function withAlpha(plain: Plain): Plain {
  const { map, alphaMap } = plain;
  const image = alphaMap!.image as CanvasImageSource & { width: number; height: number };
  const colour = map?.image as typeof image | undefined;
  const [w, h] = [Math.max(image.width, colour?.width ?? 0), Math.max(image.height, colour?.height ?? 0)];
  const context = () => new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
  const mask = context();
  mask.drawImage(image, 0, 0, w, h);
  const alpha = mask.getImageData(0, 0, w, h).data;
  const out = context();
  out.fillStyle = "#fff";
  out.fillRect(0, 0, w, h);
  if (colour) out.drawImage(colour, 0, 0, w, h);
  const pixels = out.getImageData(0, 0, w, h);
  for (let k = 0; k < alpha.length; k += 4) pixels.data[k + 3] = keptAlpha(alpha[k + 1]! / 255, plain.alphaTest > 0);
  out.putImageData(pixels, 0, 0);
  const texture = (map ?? alphaMap!).clone();
  // A source of its own: a copy shares its texture's, which the views draw.
  texture.source = new THREE.Source(out.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.userData = {};
  const made = plain.clone();
  made.map = texture;
  made.alphaMap = null;
  return made;
}

/** An alpha as a byte. A canvas forgets the colour under none, which filtering then draws as a dark rim: a cut-out keeps a trace, far under its half. */
const keptAlpha = (alpha: number, cut: boolean) => Math.round(255 * Math.min(1, Math.max(cut ? 16 / 255 : 0, alpha)));

/** The slots as they are drawn, one shader each: several patterns in one compile far slower than apart. */
const PASSES: SurfaceSlot[] = ["color", "opacity", "roughness", "metalness", "emission", "normal", "transmission", "coat", "coatRoughness", "specularColor", "sheen"];
/** Slots glTF keeps two to an image: a material with one of them has the other at 1 there, times its own plain value. */
const PARTNER: Partial<Record<SurfaceSlot, SurfaceSlot>> = { roughness: "metalness", metalness: "roughness", coat: "coatRoughness", coatRoughness: "coat", opacity: "color" };
const COLOURS = new Set<SurfaceSlot>(["color", "emission", "specularColor", "sheen"]);
/** What glows is drawn this much darker: a lamp in the scene's light units passes the most a half float holds. */
const GLOW = 1024;
/** Tiles of the page drawn at once, in texels, each at twice that across: short work for the GPU, and a place to stop. */
const TILE = 1024;
/** How many tiles a side of a page takes: a few texels over a whole number of them (a border) are no tile of their own. */
const tilesAlong = (texels: number) => Math.max(1, Math.ceil(texels / TILE - 0.05));

/** Draws every part's page and gives the export's meshes the materials, and the geometry, that show it. */
export async function drawPages(plan: GltfPlan, renderer: WebGPURenderer, root: THREE.Object3D, options: PageOptions = {}): Promise<BakedPage[]> {
  const { signal, progress } = options;
  const density = options.texelsPerMetre && options.texelsPerMetre > 0 ? options.texelsPerMetre : TEXELS_PER_METRE;
  const largest = Math.min(LARGEST_ALLOWED, Math.max(16, options.largestPage && options.largestPage > 0 ? options.largestPage : LARGEST_PAGE));
  const made: BakedPage[] = [];
  if (!plan.parts.length) return made;
  await renderer.init();
  const artist = new Artist(renderer, new THREE.Matrix4().copy(root.matrixWorld).invert());
  const unwrapper = new Unwrapper();
  try {
    for (const [k, part] of plan.parts.entries()) {
      signal?.throwIfAborted();
      progress?.(k, plan.parts.length, part.names[0]!);
      const page = await drawPart(part, artist, unwrapper, density, largest, options, (share) => progress?.(k + share, plan.parts.length, part.names[0]!), plan.notCarried);
      if (page) made.push(page);
      await yieldToPage();
    }
    progress?.(plan.parts.length, plan.parts.length, "");
    return made;
  } finally {
    artist.dispose();
    unwrapper.dispose();
  }
}

/**
 * Gives every mesh with a normal map turned by a W Angle, and no tangents yet, tangents along its own first UVs: the image goes
 * out as it is, and its slopes lie along the surface as in the views. With none, a reader takes their directions from the turned UVs.
 */
export function holdRelief(meshes: THREE.Mesh[]): void {
  const held = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  for (const mesh of meshes) {
    const from = mesh.geometry;
    const turned = [mesh.material].flat().some((m) => (m as Plain | undefined)?.normalMap && turnedByAngle((m as Plain).normalMap!));
    if (!turned || from.hasAttribute("tangent") || !from.hasAttribute("uv") || !from.hasAttribute("position")) continue;
    let geometry = held.get(from);
    if (!geometry) {
      // The same buffers under another geometry: the views draw this one.
      held.set(from, (geometry = new THREE.BufferGeometry()));
      Object.assign(geometry, { name: from.name, userData: from.userData, morphAttributes: from.morphAttributes, morphTargetsRelative: from.morphTargetsRelative });
      for (const [name, attribute] of Object.entries(from.attributes)) geometry.setAttribute(name, attribute);
      for (const g of from.groups) geometry.addGroup(g.start, g.count, g.materialIndex);
      geometry.setIndex(from.getIndex());
      if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
      const index = from.getIndex()?.array ?? Uint32Array.from({ length: from.getAttribute("position").count }, (_, k) => k);
      geometry.setAttribute("tangent", new THREE.BufferAttribute(tangentsOf(valuesOf(geometry.getAttribute("position"), 3), valuesOf(geometry.getAttribute("normal"), 3), valuesOf(geometry.getAttribute("uv"), 2), index), 4));
    }
    mesh.geometry = geometry;
  }
}

/** An index as small as its vertices let it be. */
const indexFrom = (index: Uint32Array, vertices: number) => new THREE.BufferAttribute(vertices <= 0xffff ? Uint16Array.from(index) : index, 1);

/** An attribute's values one after another, whatever it keeps them as. */
export function valuesOf(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, size: number): Float32Array {
  const out = new Float32Array(size * attribute.count);
  for (let i = 0; i < attribute.count; i++) for (let c = 0; c < size; c++) out[size * i + c] = attribute.getComponent(i, c);
  return out;
}

/** An attribute's vertices picked in another order. */
function picked(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, source: Uint32Array): THREE.BufferAttribute {
  const { itemSize, normalized } = attribute;
  const Kind = attribute.array.constructor as new (n: number) => THREE.TypedArray;
  const out = new THREE.BufferAttribute(new Kind(itemSize * source.length), itemSize, normalized);
  // The stored numbers, not the values they stand for (a normalised byte's).
  const interleaved = attribute as THREE.InterleavedBufferAttribute;
  const [stride, offset] = interleaved.isInterleavedBufferAttribute ? [interleaved.data.stride, interleaved.offset] : [itemSize, 0];
  for (let i = 0; i < source.length; i++) for (let c = 0; c < itemSize; c++) out.array[itemSize * i + c] = attribute.array[stride * source[i]! + offset + c]!;
  return out;
}

export const UV_SETS = ["uv", "uv1", "uv2", "uv3"];
/** The UV set a map channel reads, counted from 1. */
export const uvSet = (channel: number) => (channel === 1 ? "uv" : `uv${channel - 1}`);

async function drawPart(part: Part, artist: Artist, unwrapper: Unwrapper, density: number, largest: number, options: PageOptions, share: (done: number) => void, notCarried: string[]): Promise<BakedPage | null> {
  const mesh = part.meshes[0]!;
  const from = mesh.geometry;
  const index = from.getIndex();
  const corners = index?.count ?? from.getAttribute("position").count;
  const cornerOf = Uint32Array.from({ length: corners - (corners % 3) }, (_, k) => (index ? index.getX(k) : k));
  // Which material each triangle has, and the triangles with something to draw.
  const materialOf = new Int32Array(cornerOf.length / 3).fill(Array.isArray(mesh.material) ? -1 : 0);
  if (Array.isArray(mesh.material)) for (const g of from.groups) materialOf.fill(g.materialIndex ?? 0, g.start / 3, Math.min(materialOf.length, (g.start + g.count) / 3));
  // A mesh has one set of tangents: with a normal drawn on the page, its other materials' own normal maps go there too.
  const surfaces = part.surfaces.some((s) => s?.bake.normal)
    ? part.surfaces.map((s) => (s && !s.bake.normal && s.plain.normalMap ? { ...s, bake: { ...s.bake, normal: normalMap(textureValue(s.plain.normalMap), vec2(s.plain.normalScale.x, s.plain.normalScale.y)) } } : s))
    : part.surfaces;
  const surfaceAt = (t: number) => {
    const s = surfaces[materialOf[t]!];
    return s && Object.keys(s.bake).length ? s : null;
  };
  const triangles = Array.from(materialOf.keys()).filter((t) => surfaceAt(t));
  if (!triangles.length) return null;
  // The page is measured and laid out in metres, as the object stands; a mirrored one turned back, so its charts aren't.
  const matrix = matrixOf(mesh);
  const mirrored = matrix.determinant() < 0;
  if (mirrored) matrix.premultiply(new THREE.Matrix4().makeScale(-1, 1, 1));
  const position = from.getAttribute("position");
  const metres = new Float32Array(9 * triangles.length);
  const point = new THREE.Vector3();
  triangles.forEach((t, k) => {
    for (let c = 0; c < 3; c++) point.fromBufferAttribute(position, cornerOf[3 * t + c]!).applyMatrix4(matrix).toArray(metres, 9 * k + 3 * c);
  });

  // The object's own UVs where they will do, else an unwrap on the first channel it has free.
  let page: PageSize | null = null;
  let channel = -1;
  let own: Float32Array | null = null;
  for (const [set, name] of UV_SETS.entries()) {
    const uv = from.getAttribute(name);
    if (!uv) continue;
    const uvs = new Float32Array(6 * triangles.length);
    triangles.forEach((t, k) => {
      for (let c = 0; c < 3; c++) uvs.set([uv.getX(cornerOf[3 * t + c]!), uv.getY(cornerOf[3 * t + c]!)], 6 * k + 2 * c);
    });
    const spans = usableUvs(metres, uvs);
    if (!spans) continue;
    [page, channel] = [wholePage(spans, density, largest), set];
    break;
  }
  const unwraps = !page;
  if (!page) {
    channel = UV_SETS.findIndex((name) => !from.getAttribute(name));
    if (channel < 0) {
      notCarried.push(`${part.names.join(", ")}: all four UV sets three.js has are taken, so there was no room for a page: its materials were exported at their plain values.`);
      return null;
    }
    const charts = await unwrapper.unwrap(metres, options.signal);
    if (!charts) {
      notCarried.push(`${part.names.join(", ")}: its surface couldn't be unwrapped, so its materials were exported at their plain values.`);
      return null;
    }
    const packed = packedPage(charts, density, largest);
    page = packed;
    // The triangles with nothing to draw all at one point of it.
    own = new Float32Array(2 * cornerOf.length);
    triangles.forEach((t, k) => own!.set(packed.uvs.subarray(6 * k, 6 * k + 6), 6 * t));
  }

  // Every texel of the surface is its own there, where a repeated image keeps its detail however wide the floor.
  const broken = [...new Set(surfaces.flatMap((s) => s?.broken ?? []))];
  if (broken.length && page.texelsPerMetre < 0.75 * density)
    notCarried.push(`${part.names.join(", ")}: ${broken.join(", ")} with Break Up Tiling ${broken.length === 1 ? "is" : "are"} drawn as one picture of the whole surface, ${page.width} × ${page.height}, so ${Math.max(1, Math.round(page.texelsPerMetre))} texels a metre: blurred close up. A larger page helps (up to ${LARGEST_ALLOWED}); without Break Up Tiling the file repeats the image at its own detail.`);

  // The mesh the file gets: its own, parted where the page's charts are.
  const geometry = new THREE.BufferGeometry();
  geometry.name = from.name;
  geometry.userData = from.userData;
  geometry.morphTargetsRelative = from.morphTargetsRelative;
  for (const g of from.groups) geometry.addGroup(g.start, g.count, g.materialIndex);
  if (own) {
    const split = splitByPage(cornerOf, own);
    for (const [name, attribute] of Object.entries(from.attributes)) geometry.setAttribute(name, picked(attribute, split.source));
    for (const [name, list] of Object.entries(from.morphAttributes)) geometry.morphAttributes[name as "position"] = list.map((attribute) => picked(attribute, split.source));
    geometry.setAttribute(UV_SETS[channel]!, new THREE.BufferAttribute(split.uv, 2));
    geometry.setIndex(indexFrom(split.index, split.source.length));
  } else {
    for (const [name, attribute] of Object.entries(from.attributes)) geometry.setAttribute(name, attribute);
    geometry.morphAttributes = from.morphAttributes;
    geometry.setIndex(indexFrom(cornerOf, from.getAttribute("position").count));
  }
  if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
  const indices = geometry.getIndex()!.array;
  const tangents = tangentsOf(valuesOf(geometry.getAttribute("position"), 3), valuesOf(geometry.getAttribute("normal"), 3), valuesOf(geometry.getAttribute(UV_SETS[channel]!), 2), indices);

  // Drawn a slot at a time, by every material that has it.
  const passes = PASSES.filter((slot) => surfaces.some((s) => s?.bake[slot]));
  const drawn = new Map<SurfaceSlot, Float32Array>();
  const images: string[] = [];
  const finished: { apply(m: Plain, s: Surface): void }[] = [];
  const canvasOf = (fill: (to: Uint8ClampedArray<ArrayBuffer>) => void) => {
    const pixels = new ImageData(page.width, page.height);
    fill(pixels.data);
    const canvas = new OffscreenCanvas(page.width, page.height);
    canvas.getContext("2d")!.putImageData(pixels, 0, 0);
    return canvas;
  };
  const textureFrom = (canvas: OffscreenCanvas, name: string, colour: boolean, seeThrough = false) => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.name = `${part.names[0]} ${name}`;
    texture.channel = channel;
    texture.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (options.jpeg && !seeThrough) texture.userData.mimeType = "image/jpeg";
    images.push(name);
    return texture;
  };
  const scene = artist.sceneOf(mesh, geometry, channel, tangents, materialOf);
  try {
    const tiles = tilesAlong(page.width) * tilesAlong(page.height) * passes.length;
    let at = 0;
    for (const slot of passes) {
      const values = surfaces.map((s) => s?.bake[slot] ?? (s && PARTNER[slot] && s.bake[PARTNER[slot]] ? ONE : null));
      const pixels = await artist.draw(scene, slot, values, page, () => (share(++at / tiles), options.signal?.throwIfAborted()));
      if (!covers(pixels)) {
        const s = surfaces.find((s) => s?.bake[slot])!;
        notCarried.push(`${s.plain.name}: its ${SLOTS[slot]} on ${part.names.join(", ")} drew nothing: exported at its plain value.`);
        const value = plainValue(slot, s.plain);
        for (let k = 0; k < pixels.length; k += 4) pixels.set(value, k);
      }
      // Between the steps over every texel, the page's turn: at 4096 each is a good part of a second.
      await yieldToPage();
      fillPage(pixels, page.width, page.height);
      await yieldToPage();
      drawn.set(slot, pixels);
      // Finished once what it shares an image with is drawn too: only these are kept, a page of numbers is sixteen bytes a texel.
      const partner = PARTNER[slot] ?? (slot === "color" ? "opacity" : undefined);
      if (partner && passes.indexOf(partner) > passes.indexOf(slot)) continue;
      finished.push(finish(slot, drawn, canvasOf, textureFrom, surfaces.some((s) => s?.bake.opacity && s.opacity === "cut") && !surfaces.some((s) => s?.bake.opacity && s.opacity === "blend")));
      drawn.clear();
    }
  } finally {
    scene.dispose();
  }

  const materials = new Map<Surface, THREE.Material>();
  const relief = images.includes("normal");
  if (relief) geometry.setAttribute("tangent", new THREE.BufferAttribute(tangents, 4));
  for (const s of surfaces) {
    if (!s || !Object.keys(s.bake).length || materials.has(s)) continue;
    const m = s.plain.clone();
    for (const f of finished) f.apply(m, s);
    materials.set(s, m);
  }
  for (const target of part.meshes) {
    const was = target.material;
    target.material = Array.isArray(was) ? was.map((m, k) => materials.get(surfaces[k]!) ?? m) : (materials.get(surfaces[0]!) ?? was);
    // A page all of one value needs no image, and then no place for one.
    if (images.length && (own || relief)) target.geometry = geometry;
  }
  if (!images.length) return null;
  return { objects: part.names, materials: [...new Set([...materials.values()].map((m) => m.name))], width: page.width, height: page.height, texelsPerMetre: Math.round(page.texelsPerMetre), channel: channel + 1, unwrapped: unwraps, images };
}

const covers = (pixels: Float32Array) => {
  for (let k = 3; k < pixels.length; k += 4) if (pixels[k]! > 0) return true;
  return false;
};

/** What a slot is with no map, as a page's texel. */
function plainValue(slot: SurfaceSlot, m: Plain): [number, number, number, number] {
  const of = (c: THREE.Color, k = 1): [number, number, number, number] => [k * c.r, k * c.g, k * c.b, 1];
  if (slot === "normal") return [0, 0, 1, 1];
  if (slot === "color") return of(m.color);
  if (slot === "emission") return of(m.emissive, m.emissiveIntensity);
  if (slot === "specularColor") return of(m.specularColor);
  if (slot === "sheen") return of(m.sheenColor, m.sheen);
  const v = { opacity: m.opacity, roughness: m.roughness, metalness: m.metalness, transmission: m.transmission, coat: m.clearcoat, coatRoughness: m.clearcoatRoughness }[slot];
  return [v, v, v, 1];
}

type Canvases = (fill: (to: Uint8ClampedArray<ArrayBuffer>) => void) => OffscreenCanvas;
type Textures = (canvas: OffscreenCanvas, name: string, colour: boolean, seeThrough?: boolean) => THREE.Texture;

const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const byte = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v)));

/** The one value a pass has all over what it covers, to under a step of an image's; null for a picture. */
function flatOf(pixels: Float32Array, channels: number, step = 1 / 400): number[] | null {
  let first = -1;
  for (let k = 0; k < pixels.length; k += 4) {
    if (!(pixels[k + 3]! > 0)) continue;
    if (first < 0) first = k;
    for (let c = 0; c < channels; c++) if (Math.abs(pixels[k + c]! - pixels[first + c]!) > step) return null;
  }
  return first < 0 ? Array.from({ length: channels }, () => 0) : [...pixels.subarray(first, first + channels)];
}

/** A slot drawn (with the one it shares an image with) as what a material takes: an image, or one value where it is all the same. */
function finish(slot: SurfaceSlot, drawn: Map<SurfaceSlot, Float32Array>, canvasOf: Canvases, textureFrom: Textures, cut: boolean): { apply(m: Plain, s: Surface): void } {
  const get = (name: SurfaceSlot) => drawn.get(name);
  if (slot === "color" || slot === "opacity") {
    const [colour, alpha] = [get("color")!, get("opacity")];
    const one = flatOf(colour, 3);
    const clear = alpha ? flatOf(alpha, 1) : [1];
    const map = one && clear ? null : textureFrom(
      canvasOf((to) => {
        for (let k = 0; k < to.length; k += 4) {
          for (let c = 0; c < 3; c++) to[k + c] = byte(toSrgb(Math.max(0, colour[k + c]!)));
          to[k + 3] = alpha && !clear ? keptAlpha(alpha[k]!, cut) : 255;
        }
      }),
      alpha && !clear ? "base colour and opacity" : "base colour",
      true,
      !!alpha && !clear,
    );
    return {
      apply(m, s) {
        if (!s.bake.color) return;
        m.map = map;
        m.color = map ? new THREE.Color(1, 1, 1) : new THREE.Color(one![0]!, one![1]!, one![2]!);
        if (!s.bake.opacity) return;
        m.alphaMap = null;
        m.opacity = clear ? Math.min(1, Math.max(0, clear[0]!)) : 1;
        m.transparent = s.opacity === "blend" && m.opacity * (clear ? 1 : 0) < 1;
        m.alphaTest = s.opacity === "cut" && !(clear && clear[0]! >= 0.5) ? 0.5 : 0;
        if (s.opacity === "cut" && !m.alphaTest) m.opacity = 1;
      },
    };
  }
  if (slot === "roughness" || slot === "metalness") {
    const [rough, metal] = [get("roughness"), get("metalness")];
    const [r, k] = [rough ? flatOf(rough, 1) : [1], metal ? flatOf(metal, 1) : [1]];
    const map = r && k ? null : textureFrom(
      canvasOf((to) => {
        for (let i = 0; i < to.length; i += 4) {
          to[i] = to[i + 3] = 255;
          to[i + 1] = r ? 255 : byte(rough![i]!);
          to[i + 2] = k ? 255 : byte(metal![i]!);
        }
      }),
      r ? "metalness" : k ? "roughness" : "roughness and metalness",
      false,
    );
    const one = (v: number[] | null) => (v ? Math.min(1, Math.max(0, v[0]!)) : 1);
    return {
      apply(m, s) {
        if (!s.bake.roughness && !s.bake.metalness) return;
        // One image for the two, as the exporter wants them, so it writes this one as it is.
        m.roughnessMap = m.metalnessMap = map;
        if (s.bake.roughness) m.roughness = one(r);
        if (s.bake.metalness) m.metalness = one(k);
      },
    };
  }
  if (slot === "coat" || slot === "coatRoughness") {
    const [coat, rough] = [get("coat"), get("coatRoughness")];
    const [c, r] = [coat ? flatOf(coat, 1) : [1], rough ? flatOf(rough, 1) : [1]];
    const map = c && r ? null : textureFrom(
      canvasOf((to) => {
        for (let i = 0; i < to.length; i += 4) {
          to[i] = c ? 255 : byte(coat![i]!);
          to[i + 1] = r ? 255 : byte(rough![i]!);
          to[i + 3] = 255;
        }
      }),
      r ? "coat" : c ? "coat roughness" : "coat and its roughness",
      false,
    );
    return {
      apply(m, s) {
        if (s.bake.coat) (m.clearcoat = c ? Math.min(1, Math.max(0, c[0]!)) : 1), (m.clearcoatMap = c ? null : map);
        if (s.bake.coatRoughness) (m.clearcoatRoughness = r ? Math.min(1, Math.max(0, r[0]!)) : 1), (m.clearcoatRoughnessMap = r ? null : map);
      },
    };
  }
  const pixels = get(slot)!;
  if (slot === "normal") {
    for (let k = 0; k < pixels.length; k += 4) {
      const l = Math.hypot(pixels[k]!, pixels[k + 1]!, pixels[k + 2]!);
      if (l > 1e-6) for (let c = 0; c < 3; c++) pixels[k + c]! /= l;
      else pixels.set([0, 0, 1], k);
    }
    let level = true;
    for (let k = 0; k < pixels.length && level; k += 4) level = !(pixels[k + 3]! > 0) || (Math.abs(pixels[k]!) < 1 / 200 && Math.abs(pixels[k + 1]!) < 1 / 200 && pixels[k + 2]! > 0);
    const map = level ? null : textureFrom(
      canvasOf((to) => {
        for (let k = 0; k < to.length; k += 4) {
          for (let c = 0; c < 3; c++) to[k + c] = byte(0.5 * pixels[k + c]! + 0.5);
          to[k + 3] = 255;
        }
      }),
      "normal",
      false,
    );
    return {
      apply(m, s) {
        if (!s.bake.normal) return;
        m.normalMap = map;
        m.normalScale = new THREE.Vector2(1, 1);
        m.bumpMap = null;
        m.bumpScale = 1;
      },
    };
  }
  const colour = COLOURS.has(slot);
  // What shines may be over 1: an image of its shape, and how bright its brightest is.
  let most = 1;
  if (slot === "emission") {
    most = 0;
    for (let k = 0; k < pixels.length; k += 4) if (pixels[k + 3]! > 0) most = Math.max(most, pixels[k]!, pixels[k + 1]!, pixels[k + 2]!);
  }
  const one = flatOf(pixels, colour ? 3 : 1, most > 1 ? most / 400 : undefined);
  const map = one ? null : textureFrom(
    canvasOf((to) => {
      for (let k = 0; k < to.length; k += 4) {
        for (let c = 0; c < 3; c++) to[k + c] = colour ? byte(toSrgb(Math.max(0, pixels[k + c]! / most))) : byte(pixels[k]!);
        to[k + 3] = 255;
      }
    }),
    SLOTS[slot],
    colour,
  );
  const tint = one && colour ? new THREE.Color(one[0]!, one[1]!, one[2]!) : new THREE.Color(1, 1, 1);
  return {
    apply(m, s) {
      if (!s.bake[slot]) return;
      if (slot === "transmission") (m.transmission = one ? Math.min(1, Math.max(0, one[0]!)) : 1), (m.transmissionMap = map);
      else if (slot === "specularColor") (m.specularColor = tint), (m.specularColorMap = map);
      else if (slot === "sheen") {
        [m.sheenColor, m.sheenColorMap] = [tint, map];
        m.sheen = one && !(one[0]! + one[1]! + one[2]! > 0) ? 0 : 1;
      } else {
        // glTF's factor goes to 1: brighter is its strength.
        m.emissive = one ? (most > 1 ? tint.multiplyScalar(1 / most) : tint) : new THREE.Color(1, 1, 1).multiplyScalar(Math.min(1, most));
        m.emissiveIntensity = Math.max(1, most);
        m.emissiveMap = map;
      }
    },
  };
}

/** A part's surface as the artist draws it: its triangles laid flat on the page, evaluated where the object stands. */
export interface Canvas {
  scene: THREE.Scene;
  mesh: THREE.Mesh;
  dispose(): void;
}

/**
 * What a page is drawn with: laid flat by the clip position alone. A `vertexNode` would do that too, but with one three
 * works the view position back out of the clip's, and a height's slope is taken along the surface where it stands.
 */
class PageMaterial extends MeshBasicNodeMaterial {
  override readonly type = "PageMaterial";
  readonly placeNode: Value;
  constructor(place: Value, value: Value) {
    super({ depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    this.placeNode = place;
    this.fragmentNode = value;
  }
  override setupModelViewProjection() {
    return this.placeNode;
  }
}

/** The views' renderer set to draw on a target of a bake's own, over nothing, and put back as it was: the views draw between. */
export function onTarget<T>(r: WebGPURenderer, target: THREE.RenderTarget | null, draw: () => T, time: number = sceneTime.value): T {
  const was = { target: r.getRenderTarget(), clear: r.getClearColor(new THREE.Color() as never) as unknown as THREE.Color, alpha: r.getClearAlpha(), auto: r.autoClear, time: sceneTime.value };
  try {
    r.setRenderTarget(target);
    r.setClearColor(0x000000, 0);
    r.autoClear = true;
    sceneTime.value = time;
    return draw();
  } finally {
    r.setRenderTarget(was.target);
    r.setClearColor(was.clear, was.alpha);
    r.autoClear = was.auto;
    sceneTime.value = was.time;
  }
}

/**
 * Draws pages on the views' own GPU renderer, whose textures are there already, leaving it as it was after each draw: the
 * views draw between them. A page goes a tile at a time at twice its size, brought down four texels to one.
 */
export class Artist {
  readonly #renderer: WebGPURenderer;
  readonly #fine: boolean;
  readonly #toScene: THREE.Matrix4;
  /** At the origin looking down −Z: the view's space is the world's. */
  readonly #camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly #materials = new Map<object, MeshBasicNodeMaterial>();
  readonly #none = new MeshBasicNodeMaterial({ visible: false });
  /** The tile drawn: where its corner is on the page and the page's size, over the tile's, and 1 or −1 across. */
  readonly #corner = uniform(new THREE.Vector2());
  readonly #span = uniform(new THREE.Vector2());
  readonly #across = uniform(1);
  readonly #time = sceneTime.value;
  #large: THREE.RenderTarget | null = null;
  #small: THREE.RenderTarget | null = null;
  #down: QuadMesh | null = null;

  /**
   * `toScene`: from the export's world, in metres, to the scene's, in its own unit, where the maps are drawn. `fine`: for images of 16
   * bits, which a half float's eleven leave steps in.
   */
  constructor(renderer: WebGPURenderer, toScene: THREE.Matrix4, fine = false) {
    this.#renderer = renderer;
    this.#fine = fine;
    this.#toScene = toScene;
  }

  sceneOf(mesh: THREE.Mesh, geometry: THREE.BufferGeometry, channel: number, tangents: Float32Array, materialOf: Int32Array): Canvas {
    const drawn = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) drawn.setAttribute(name, attribute);
    drawn.setIndex(geometry.getIndex());
    let tangent = tangents;
    const first = firstCopy(mesh);
    if (first) {
      for (const name of ["position", "normal", "tangent"]) if (drawn.getAttribute(name)) drawn.setAttribute(name, drawn.getAttribute(name).clone() as THREE.BufferAttribute);
      drawn.applyMatrix4(first);
      const t = new THREE.Vector3();
      tangent = tangents.slice();
      for (let k = 0; k < tangent.length; k += 4) t.fromArray(tangent, k).transformDirection(first).toArray(tangent, k);
    }
    drawn.setAttribute("pageUv", geometry.getAttribute(uvSet(channel + 1)));
    drawn.setAttribute("pageTangent", new THREE.BufferAttribute(tangent, 4));
    // One run of triangles a group: every material by its index, whatever the mesh had.
    for (let from = 0, t = 1; t <= materialOf.length; t++) if (t === materialOf.length || materialOf[t] !== materialOf[from]) drawn.addGroup(3 * from, 3 * (t - from), Math.max(0, materialOf[from]!)), (from = t);
    const copy = new THREE.Mesh(drawn);
    copy.matrixAutoUpdate = copy.matrixWorldAutoUpdate = false;
    copy.matrixWorld.multiplyMatrices(this.#toScene, mesh.matrixWorld);
    copy.matrix.copy(copy.matrixWorld);
    copy.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = false;
    scene.add(copy);
    return { scene, mesh: copy, dispose: () => drawn.dispose() };
  }

  /** One slot over the whole page: RGBA numbers, rows from the top, alpha the share of the texel the surface covers. */
  async draw({ scene, mesh }: Canvas, slot: SurfaceSlot, values: (Value | null)[], page: PageSize, tile: () => void): Promise<Float32Array> {
    this.#wear(mesh, slot, values);
    // A mirrored object's triangles turn away: its page is drawn mirrored too, and read back so.
    return this.#page(scene, slot, page, [mesh.matrixWorld.determinant() < 0 ? -1 : 1], tile);
  }

  /**
   * Several objects on one page they share, with charts of either hand: those laid out mirrored turn away from the page, so the page
   * is drawn once for each of the `hands` there are (1 for charts as the surface is, -1 for mirrored ones), which faces that hand's.
   */
  async drawTogether(canvases: { canvas: Canvas; values: (Value | null)[] }[], slot: SurfaceSlot | "height", page: PageSize, hands: (1 | -1)[], tile: () => void): Promise<Float32Array> {
    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = false;
    for (const { canvas, values } of canvases) this.#wear(canvas.mesh, slot, values), scene.add(canvas.mesh);
    return this.#page(scene, slot, page, hands, tile);
  }

  #wear(mesh: THREE.Mesh, slot: SurfaceSlot | "height", values: (Value | null)[]): void {
    mesh.material = values.length ? values.map((v) => (v ? this.#materialOf(v, slot) : this.#none)) : [this.#none];
  }

  async #page(scene: THREE.Scene, slot: SurfaceSlot | "height", page: PageSize, hands: (1 | -1)[], tile: () => void): Promise<Float32Array> {
    const [width, height] = [Math.ceil(page.width / tilesAlong(page.width)), Math.ceil(page.height / tilesAlong(page.height))];
    this.#size(width, height);
    await this.#with(this.#large, () => this.#renderer.compileAsync(scene, this.#camera));
    const out = new Float32Array(4 * page.width * page.height);
    for (let y = 0; y < page.height; y += height)
      for (let x = 0; x < page.width; x += width) {
        this.#corner.value.set(x / width, y / height);
        this.#span.value.set(page.width / width, page.height / height);
        for (const hand of hands) {
          this.#across.value = hand;
          await this.#with(this.#large, () => this.#renderer.render(scene, this.#camera));
          await this.#with(this.#small, () => this.#down!.render(this.#renderer));
          const pixels = (await this.#renderer.readRenderTargetPixelsAsync(this.#small!, 0, 0, width, height)) as Float32Array;
          for (let row = 0; row < height; row++) {
            const to = page.height - y - height + row;
            if (to < 0) continue;
            for (let column = 0; column < width && x + column < page.width; column++) {
              const from = 4 * (row * width + (hand < 0 ? width - 1 - column : column));
              const k = 4 * (to * page.width + x + column);
              // Where the other hand's charts end in the same texel, each counts by what it covers.
              const [had, has] = [out[k + 3]!, pixels[from + 3]!];
              if (had && !has) continue;
              // A map that gives no number there draws none.
              for (let c = 0; c < 3; c++) {
                const value = Number.isFinite(pixels[from + c]!) ? pixels[from + c]! * (slot === "emission" ? GLOW : 1) : 0;
                out[k + c] = had ? (had * out[k + c]! + has * value) / (had + has) : value;
              }
              out[k + 3] = Number.isFinite(has) ? Math.min(1, had + has) : 0;
            }
          }
        }
        tile();
        await yieldToPage();
      }
    return out;
  }

  /** The renderer set for one draw of ours, at the page's own moment. */
  #with<T>(target: THREE.RenderTarget | null, draw: () => T): T {
    return onTarget(this.#renderer, target, draw, this.#time);
  }

  #size(width: number, height: number): void {
    if (this.#small?.width === width && this.#small.height === height) return;
    this.#free();
    const plain = { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false } as const;
    this.#large = new THREE.RenderTarget(2 * width, 2 * height, { ...plain, type: this.#fine ? THREE.FloatType : THREE.HalfFloatType });
    this.#small = new THREE.RenderTarget(width, height, { ...plain, type: THREE.FloatType });
    const at: Value = ivec2(screenCoordinate.xy).mul(2);
    const texel = (x: number, y: number): Value => textureLoad(this.#large!.texture, at.add(ivec2(x, y)));
    const four = [texel(0, 0), texel(1, 0), texel(0, 1), texel(1, 1)];
    const sum = four.map((t) => vec3(t.rgb).mul(t.a)).reduce((a: Value, b: Value) => a.add(b));
    const covered = four.map((t) => t.a).reduce((a: Value, b: Value) => a.add(b));
    const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    material.fragmentNode = vec4(sum.div(max(covered, 1e-6)), covered.mul(0.25));
    this.#down = new QuadMesh(material);
  }

  #materialOf(value: Value, slot: SurfaceSlot | "height"): MeshBasicNodeMaterial {
    let m = this.#materials.get(value);
    if (m) return m;
    const at: Value = (attribute("pageUv", "vec2") as Value).mul(this.#span).sub(this.#corner).mul(2).sub(1);
    m = new PageMaterial(vec4(at.x.mul(this.#across), at.y, 0, 1), vec4(slot === "normal" ? onTangents(value) : slot === "emission" ? vec3(value).div(GLOW) : vec3(value), 1));
    this.#materials.set(value, m);
    return m;
  }

  #free(): void {
    this.#large?.dispose();
    this.#small?.dispose();
    (this.#down?.material as THREE.Material | undefined)?.dispose();
  }
  dispose(): void {
    this.#free();
    this.#none.dispose();
    for (const m of this.#materials.values()) m.dispose();
  }
}

/**
 * A normal of the view's space by the page's tangent, bitangent and normal: what a reader of the file puts together again
 * from its normal map, its tangents and its normals, whichever way they lean (they aren't square to one another between
 * vertices, so it is solved, not projected).
 */
function onTangents(normal: Value): Value {
  const own: Value = attribute("pageTangent", "vec4");
  const n: Value = normalize(normal);
  const t: Value = normalize(varying(modelWorldMatrix.mul(vec4(own.xyz, 0)).xyz));
  const b: Value = normalize(cross(normalView, t).mul(varying(own.w)));
  const across: Value = cross(b, normalView);
  const volume: Value = dot(t, across);
  return vec3(dot(n, across), dot(n, cross(normalView, t)), dot(n, cross(t, b))).div(volume);
}
