// The project folder, as in Max: a folder on this computer the studio may read, kept between visits,
// where the maps of a scene from a `.max` file are found by file name (open-formats' MapFinder; a
// file stores paths from the machine that saved it). Chromium only: the File System Access API.
//
// The folder holds the images, so they stay out of `.3js` files and autosave: a saved mesh keeps the
// map's path in its material (`userData.maxColorMap`), and the map comes back from the folder.
//
// The views draw at most LARGEST pixels a side, as Max's viewport texture limit does: a scene's 8K
// maps would otherwise take gigabytes of graphics memory. Renders read the file itself (originalOf).
import type { MaterialInfo } from "@open-formats/max";
import { placeTexture } from "@3js-studio/materials";
import { type MapFile, MapFinder } from "@open-formats/three";
import * as THREE from "three";
import { computed, ref, shallowRef } from "vue";

import { decodeImage, NEEDS_DECODER } from "./images.ts";
import { alsoNamed, diskBlob, diskKey } from "./project/disk.ts";

const LARGEST = 2048;
const IMAGE = /\.(png|jpe?g|webp|gif|avif|bmp|tiff?|tga|exr|hdr|psd|dds)$/i;
const SKIPPED = /^(\.|node_modules$)/;

type ColorMap = NonNullable<MaterialInfo["colorMap"]>;
/** A material's maps but its base colour, as the loader reads them: by OpenPBR's input name. */
type OtherMaps = Record<string, ColorMap & { amount?: number }>;
/** Where each input's map goes on three's material, and whether its numbers are colours (as open-formats' loader places them). */
const OPENPBR_MAPS: Record<string, [string, boolean]> = {
  base_metalness: ["metalnessMap", false],
  specular_roughness: ["roughnessMap", false],
  specular_glossiness: ["roughnessMap", false],
  specular_color: ["specularColorMap", true],
  specular_weight: ["specularIntensityMap", false],
  transmission_weight: ["transmissionMap", false],
  coat_weight: ["clearcoatMap", false],
  coat_roughness: ["clearcoatRoughnessMap", false],
  fuzz_color: ["sheenColorMap", true],
  fuzz_roughness: ["sheenRoughnessMap", false],
  emission_color: ["emissiveMap", true],
  geometry_bump: ["bumpMap", false],
  geometry_normal: ["normalMap", false],
  geometry_opacity: ["alphaMap", false],
};
/** Maps three reads from alpha rather than the image's grey. */
const ALPHA_MAPS = new Set(["specular_weight", "fuzz_roughness"]);
const otherMapsOf = (material: THREE.Material): [string, ColorMap & { amount?: number }][] =>
  Object.entries((material.userData.maxOpenPBR as { maps?: OtherMaps } | undefined)?.maps ?? {}).filter(([input, m]) => OPENPBR_MAPS[input] && m?.path);
type Surface = THREE.Material & { map: THREE.Texture | null; color: THREE.Color };
type Permission = { mode: "read" };
type Folder = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
  queryPermission(options: Permission): Promise<PermissionState>;
  requestPermission(options: Permission): Promise<PermissionState>;
};
const picker = (globalThis as { showDirectoryPicker?: (options: { id: string } & Permission) => Promise<Folder> }).showDirectoryPicker;

export const canPickFolder = !!picker;
/** The folder's name, once it has been read. */
export const folderName = ref("");
/** Grows each time a folder has been read: what named a file it holds looks again. */
export const folderRead = ref(0);
/** A folder from an earlier visit: the browser asks again, and only on a click. */
const remembered = shallowRef<Folder | null>(null);
export const folderToReconnect = computed(() => remembered.value?.name ?? "");
export const readingFolder = ref(false);
/** The maps the scene names that no file answers, and those the browser can't read, by file name. */
export const mapsMissing = shallowRef<string[]>([]);
export const mapsUnreadable = shallowRef<string[]>([]);

let finder = new MapFinder();
const materials = new Set<Surface>();
const images = new Map<Blob | string, Promise<THREE.Texture | null>>();
const made = new Set<THREE.Texture>();
const originals = new WeakMap<object, Blob>();
let onChanged: () => void = () => {};

/** Called when a map has been placed, to draw the views again. */
export function onMapLinked(listener: () => void): void {
  onChanged = listener;
}

/** The file a texture of the folder's came from, at its full size. */
export const originalOf = (texture: THREE.Texture): Blob | undefined => originals.get(texture.source);

const mapOf = (material: THREE.Material) => material.userData.maxColorMap as ColorMap | null | undefined;
const fileNameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Decodes one image at a time, so a scene's maps don't all sit in memory at their full size at once. */
async function decode(file: Blob): Promise<THREE.Texture | null> {
  const name = (file as File).name ?? "";
  const full = NEEDS_DECODER.test(name) ? await decodeImage(name, await file.arrayBuffer()) : await createImageBitmap(file).catch(() => null);
  if (!full) return null;
  const scale = Math.min(1, LARGEST / Math.max(full.width, full.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(full.width * scale);
  canvas.height = Math.round(full.height * scale);
  const g = canvas.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(full, 0, 0, canvas.width, canvas.height);
  if ("close" in full) full.close();
  const texture = new THREE.Texture(canvas);
  originals.set(texture.source, file);
  return texture;
}

/** The image a path names in the project folder, for a map kept in the document. */
export async function folderImage(path: string): Promise<TexImageSource | null> {
  const found = finder.find({ path, resolved: null } as never);
  if (!found) return null;
  let image = images.get(found.file);
  if (!image) images.set(found.file, (image = decode(found.file)));
  return ((await image)?.image as TexImageSource | undefined) ?? null;
}

/** A texture of the image placed as the map says; every map of one image shares its pixels. */
function placed(image: THREE.Texture, map: ColorMap, colors = true): THREE.Texture {
  const texture = image.clone();
  texture.colorSpace = colors ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  // The reader gives the angle in radians.
  placeTexture(texture, { offset: map.offset, tiling: map.tiling, angle: THREE.MathUtils.radToDeg(map.angle) });
  if (map.channel > 1) texture.channel = map.channel - 1;
  texture.needsUpdate = true;
  made.add(texture);
  return texture;
}

const repainted = new WeakMap<THREE.Texture, Map<string, THREE.Texture>>();

/** An image with its numbers changed for an input (a glossiness map turned to roughness, grey into alpha), kept once: its fellows go on sharing the original's pixels. */
function asInput(image: THREE.Texture, input: string): THREE.Texture {
  const glossy = input === "specular_glossiness";
  if (!glossy && !ALPHA_MAPS.has(input)) return image;
  let forImage = repainted.get(image);
  if (!forImage) repainted.set(image, (forImage = new Map()));
  const kind = glossy ? "inverted" : "alpha";
  const held = forImage.get(kind);
  if (held) return held;
  const from = image.image as HTMLCanvasElement;
  const canvas = document.createElement("canvas");
  canvas.width = from.width;
  canvas.height = from.height;
  const g = canvas.getContext("2d")!;
  g.drawImage(from, 0, 0);
  const pixels = g.getImageData(0, 0, canvas.width, canvas.height);
  const d = pixels.data;
  for (let i = 0; i < d.length; i += 4) {
    if (glossy) {
      d[i] = 255 - d[i]!;
      d[i + 1] = 255 - d[i + 1]!;
      d[i + 2] = 255 - d[i + 2]!;
    } else d[i + 3] = d[i]!;
  }
  g.putImageData(pixels, 0, 0);
  const made = new THREE.Texture(canvas);
  forImage.set(kind, made);
  return made;
}

let linking: Promise<void> = Promise.resolve();

async function linkAll() {
  const missing = new Set<string>();
  const unreadable = new Set<string>();
  const imageFor = async (map: ColorMap, by: string) => {
    const found = finder.find(map);
    // Else beside the scene, where that is open from the disk.
    if (!found) alsoNamed(map.path!, by);
    const key = found?.file ?? `${diskKey()}|${map.path}`;
    const file = found?.file ?? (images.has(key) ? null : await diskBlob(map.path!).catch(() => null));
    if (!file && !images.has(key)) {
      missing.add(fileNameOf(map.path!));
      return null;
    }
    let image = images.get(key);
    if (!image) images.set(key, (image = decode(file!)));
    const texture = await image;
    if (!texture) unreadable.add(fileNameOf(map.path!));
    return texture;
  };
  for (const material of [...materials]) {
    const map = mapOf(material);
    if (map?.path && !material.map) {
      const texture = await imageFor(map, material.name);
      // A new scene may have been opened while this one decoded.
      if (!materials.has(material)) continue;
      if (texture) {
        material.map = placed(texture, map);
        material.color.set(0xffffff);
        material.needsUpdate = true;
        onChanged();
      }
    }
    // Bump, roughness, opacity and the rest, each in the place the loader keeps for it.
    const slots = material as unknown as Record<string, unknown>;
    for (const [input, other] of otherMapsOf(material)) {
      const [slot, colors] = OPENPBR_MAPS[input]!;
      if (slots[slot]) continue;
      const texture = await imageFor(other, material.name);
      if (!materials.has(material)) break;
      if (!texture) continue;
      slots[slot] = placed(asInput(texture, input), other, colors);
      // A map multiplies its value: at Max's strength it shows as Max shows it.
      if (input === "emission_color") (material as unknown as THREE.MeshStandardMaterial).emissiveIntensity ||= 1;
      if (input === "specular_roughness" || input === "specular_glossiness") (material as unknown as THREE.MeshStandardMaterial).roughness = 1;
      if (input === "geometry_bump") (material as unknown as THREE.MeshPhysicalMaterial).bumpScale = other.amount ?? 1;
      if (input === "geometry_normal") (material as unknown as THREE.MeshPhysicalMaterial).normalScale.set(other.amount ?? 1, other.amount ?? 1);
      if (input === "base_metalness") (material as unknown as THREE.MeshStandardMaterial).metalness = 1;
      if (input === "geometry_opacity") material.transparent = true;
      material.needsUpdate = true;
      onChanged();
    }
  }
  mapsMissing.value = [...missing];
  mapsUnreadable.value = [...unreadable];
}

/** Looks for the maps again: a folder was read, or the scene's files were looked for anew. */
export const link = (): Promise<void> => (linking = linking.then(linkAll, linkAll));

/** Takes up the materials of what a file brought in, and looks for their maps. */
export function linkMaps(root: THREE.Object3D): Promise<void> {
  root.traverse((o) => {
    if (o instanceof THREE.Mesh)
      for (const material of [o.material].flat() as Surface[]) if (mapOf(material)?.path || otherMapsOf(material).length) materials.add(material);
  });
  return link();
}

/** The scene is going away: its materials and the images it held. */
export function forgetMaps(): void {
  materials.clear();
  for (const texture of made) texture.dispose();
  made.clear();
  images.clear();
  mapsMissing.value = [];
  mapsUnreadable.value = [];
}

/** A material as it is saved: without a map the folder holds, grey as the loader leaves a map not found. */
export function withoutFolderMap<M extends THREE.Material>(material: M, copies: Map<THREE.Material, THREE.Material>): M {
  const surface = material as unknown as Surface;
  const fromFolder = otherMapsOf(material).filter(([input]) => (material as unknown as Record<string, unknown>)[OPENPBR_MAPS[input]![0]]);
  const base = !!surface.map && !!mapOf(material);
  if (!base && !fromFolder.length) return material;
  let copy = copies.get(material) as unknown as Surface | undefined;
  if (!copy) {
    copy = material.clone() as unknown as Surface;
    if (base) {
      copy.map = null;
      copy.color.setRGB(0.6, 0.6, 0.6, THREE.SRGBColorSpace);
    }
    for (const [input] of fromFolder) (copy as unknown as Record<string, unknown>)[OPENPBR_MAPS[input]![0]] = null;
    copies.set(material, copy as unknown as THREE.Material);
  }
  return copy as unknown as M;
}

async function collect(folder: Folder, path: string, into: MapFile[]) {
  for await (const entry of folder.values()) {
    if (entry.kind === "directory") {
      if (!SKIPPED.test(entry.name)) await collect(entry as Folder, `${path}${entry.name}/`, into);
    } else if (IMAGE.test(entry.name))
      into.push({ path: path + entry.name, file: await (entry as FileSystemFileHandle).getFile() });
  }
}

async function read(folder: Folder) {
  readingFolder.value = true;
  try {
    const files: MapFile[] = [];
    await collect(folder, "", files);
    finder = new MapFinder(files);
    folderName.value = folder.name;
    folderRead.value++;
    remembered.value = null;
    await link();
  } finally {
    readingFolder.value = false;
  }
}

// The folder's handle is kept in IndexedDB, the one place a browser can store one.
function handles<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("3js-studio", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("handles");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = run(open.result.transaction("handles", mode).objectStore("handles"));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        open.result.close();
        resolve(request.result);
      };
    };
  });
}

/** Asks for a folder. Rejects as the picker does; closing it is an AbortError. */
export async function chooseFolder(): Promise<void> {
  if (!picker) return;
  const folder = await picker({ id: "project", mode: "read" });
  await read(folder);
  await handles("readwrite", (store) => store.put(folder, "project"));
}

/** Reads the folder of an earlier visit again, after asking the browser (needs a click). */
export async function reconnectFolder(): Promise<void> {
  const folder = remembered.value;
  if (folder && (await folder.requestPermission({ mode: "read" })) === "granted") await read(folder);
}

/** On opening the studio: the folder of the last visit, if the browser still lets us read it. */
export async function restoreFolder(): Promise<void> {
  if (!picker) return;
  const folder = await handles<Folder | undefined>("readonly", (store) => store.get("project")).catch(() => undefined);
  if (!folder) return;
  remembered.value = folder;
  // The folder may have gone: then it asks again, as for a new one.
  if ((await folder.queryPermission({ mode: "read" })) === "granted") await read(folder).catch(() => {});
}
