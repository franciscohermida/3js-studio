// The studio's files. A `.3js` file is a zip:
//   manifest.json   what is inside, and which mesh file holds each file object's drawing
//   scene.json      the scene document
//   meshes/<n>.glb  the drawing of each object that came from a file (a .max scene's meshes and
//                   materials), once however many nodes show it; primitives need none, they are
//                   rebuilt from their parameters
//   textures/<n>.<ext>  the images Bitmap maps show, once each, by the hash the map names
// A .max scene's own maps stay out: its materials keep their paths, and the project folder holds them.
// Save writes one (back to the same file where the browser can, else a download), Open reads
// `.3js` or `.max`, New empties the scene, Export writes `.glb` with stacks baked. Autosave keeps
// the scene in the browser's own storage and the next visit opens it again.
import { baseObjectOf, documentProblem, emptyDocument, mergeWrites, metresPerUnit, migrateDocument, newId, type NodeBake, NOTES_LAYER, placedFilesOf, playedAt, rescaled, type SceneDocument, unitsOf } from "@3js-studio/scene";
import { type BakedPage, drawPages, holdRelief, planFor } from "./bake/forGltf.ts";
import { lightMapForGltf } from "./bake/light.ts";
import { LIGHTMAP_EXTENSION } from "@3js-studio/cook";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";
import { LAYER, type Viewports, type ViewSnapshot } from "@3js-studio/viewport";
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { strFromU8, strToU8, unzipSync } from "three/addons/libs/fflate.module.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { loadModifiers, ModifierStack } from "@open-formats/three-modifiers";
import { until } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";

import { addAsset, assetOf, keepOnly } from "./materials/assets.ts";
import { contents, described, type Edit, type Ground, holdsWork, KEEP_MS, keepIn, letGo, listed, newSessionId, NO_STORAGE, noteChanges, type NoteLine, NotKept, offered, SAVE_IT, type SceneLine, type SessionInfo, STAND_ASIDE_MS, whyNotKept } from "./keeping.ts";
import { backedScenes, backUp, backUpOnly, folderProject, hereAgain, inFolder, letGoInFolders, onlyThere, readBack, readOnlyThere, sayOfBack, within } from "./autoback.ts";
import type { Project } from "./project/state.ts";
import { INSTALLED, inWindow } from "./program/installed.ts";
import { programIn, programSettled } from "./program/program.ts";
import { rewriteJson } from "./jsonText.ts";
import { arriving, belongsTo, carryFiles, choosePlace, type DiskPlace, type DiskScene, diskScene, markOf, neverCame, readScene, sceneMark, sceneNamed, writeScene } from "./project/disk.ts";
import { placedScenes } from "./generatorTypes.ts";
import { putOffPage, zipOffPage } from "./offPage.ts";
import { opening, whileOpening } from "./opening.ts";
import { onlyElsewhere } from "./sceneAddresses.ts";
import { materialsSettled, sceneArriving, wholeScene } from "./settled.ts";
import { glbWindowOpen } from "./glbExport.ts";
import { beforeReload } from "./reloadOnChange.ts";
import { addMaterialX } from "./materials/editor.ts";
import { canPickFolder, chooseFolder, folderToReconnect, linkMaps, reconnectFolder, withoutFolderMap } from "./projectFolder.ts";
import { baseIn, glbHasSurface, glbWithoutFolders, hasSurface, noteGroups, wholeDrawing } from "./fileDrawings.ts";
import { cloneAsRendered } from "./render/renderMaterial.ts";
import {
  actions,
  onClear,
  clear,
  editVersion,
  fileName,
  importedBaseOf,
  importedBases,
  importKey,
  loading,
  meshLibrary,
  model,
  nodeIdOf,
  open as openMax,
  problem,
  readMaxForMerge,
  parseGltfFile,
  readGltfFile,
  gltfSources,
  selection,
  sourceInUse,
  sceneView,
  onViewsMoved,
  viewCameras,
  viewports,
} from "./studio.ts";
import { gltfPlaceOf, uvMatrixOf } from "./texturePlace.ts";
import { askNewer, askReplace, NewerFile, nowIs, wasThen } from "./newerFile.ts";

export type { SessionInfo } from "./keeping.ts";

const FORMAT = "3js-studio";
const VERSION = 1;

/** The views as left: each one's camera, which is active, a maximized one, and how each draws (shading, edges, a bake's look). */
interface ViewsState {
  snapshots: ViewSnapshot[];
  active: number;
  maximized?: boolean;
  looks?: { shading: "shaded" | "wireframe"; edgedFaces: boolean; look: string | null; shadows?: boolean }[];
  /** The camera each view looks through, by node id. */
  cameras?: (string | null)[];
}

/** The views as they stand now, for a save, the autosave and a reload. */
function viewsState(): ViewsState | null {
  const v = viewports.value;
  if (!v) return null;
  return { snapshots: v.views.map((view) => view.snapshot()), active: v.active, maximized: v.maximized, looks: v.views.map((view) => ({ shading: view.shading, edgedFaces: view.edgedFaces, look: view.surfaceLook, shadows: view.shadows })), cameras: viewCameras.get() };
}

interface Manifest {
  format: typeof FORMAT;
  version: number;
  /** Mesh files by import key (`source#index`). */
  meshes: Record<string, string>;
  /** What stands under each file object's modifiers, by the same key: its geometry and its material places. */
  bases?: Record<string, { path: string; materials: [number, number][] }>;
  /** The scene's name when saved (shown again after autosave brings it back). */
  name?: string;
  /** Bitmap images by the hash maps name them by: where each is, and the file it came from. */
  textures?: Record<string, { path: string; name: string; type: string }>;
  /** The views as they were, as Max keeps its viewports in the file: each one's camera, and the active one. */
  views?: ViewsState;
  /** glTF files the scene's objects come from, by source name: each kept once and read again, its meshes with it. */
  gltf?: Record<string, string>;
  /** In the autosave only: what the studio keeps with this scene (which host's asset or set piece it is), by keeper. */
  kept?: Record<string, unknown>;
  /** In the autosave only: when the scene was read for it, so a note of edits from before then isn't applied over it. */
  takenAt?: number;
}

/**
 * What the studio keeps with the scene in its autosave (assets.ts, generators.ts: which host file is open), so a reload
 * brings both back together: one autosave serves every tab, and anything kept beside it could come back with another
 * tab's scene.
 */
const keepers = new Map<string, { get(): unknown; restore(value: unknown): void }>([
  [
    "disk",
    {
      get: () => diskScene.value,
      // The program says whether it still knows the scene by that id: a copy from another computer has one it doesn't.
      restore: (value) => {
        const v = value as DiskScene | null;
        const { doc } = model;
        const still = () => model.doc === doc;
        if (INSTALLED && typeof v?.id === "string")
          void programSettled()
            .then(async () => {
              const scene = await sceneNamed(v.id);
              if (still() && (await belongsTo(scene, doc, still))) fileName.value = scene.name;
            })
            .catch(() => {});
      },
    },
  ],
]);
export function keepWithAutosave(key: string, keeper: { get(): unknown; restore(value: unknown): void }): void {
  keepers.set(key, keeper);
}

/** Something to tell the user about files (restored, saved), shown in the status bar. */
export const fileNotice = ref("");
/** Where Save writes, when the browser lets the page keep a file (Chromium); kept with the tab's session (keepHandle). */
let handle: FileSystemFileHandle | null = null;

// The file a tab's scene is saved to, kept across a reload (IndexedDB, by session id: a file handle can be stored there
// and nowhere else), so Save after a reload writes back to it rather than asking again. The browser asks once for
// permission to write to it again, on that Save.
const HANDLES = "3js-studio-files";
function handleStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(HANDLES, 1);
    } catch {
      return resolve(undefined);
    }
    request.onupgradeneeded = () => request.result.createObjectStore("handles");
    request.onerror = () => resolve(undefined);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const r = run(db.transaction("handles", mode).objectStore("handles"));
        r.onsuccess = () => (resolve(r.result), db.close());
        r.onerror = () => (resolve(undefined), db.close());
      } catch {
        resolve(undefined);
        db.close();
      }
    };
  });
}
async function keepHandle(): Promise<void> {
  if (!sessionId) return;
  await handleStore<unknown>("readwrite", (store) => (handle ? store.put(handle, sessionId) : store.delete(sessionId)) as IDBRequest<unknown>);
}
async function keptHandle(id: string): Promise<FileSystemFileHandle | null> {
  return ((await handleStore("readonly", (store) => store.get(id))) as FileSystemFileHandle | undefined) ?? null;
}

/** Objects that came from files and are shown in the scene: their import keys. */
export function importKeysInUse(doc: SceneDocument): string[] {
  const keys = new Set<string>();
  for (const o of Object.values(doc.objects))
    if (o.base.kind === "import") keys.add(importKey(o.base.source, o.base.index));
  return [...keys].filter((k) => meshLibrary.has(k));
}

// A file's meshes change only when a stack on them is edited, so each is encoded once until then and
// autosave reuses the bytes: it runs three seconds after every change.
const encoded = new WeakMap<THREE.Object3D[], { version: string; bytes: Promise<Uint8Array> }>();

function glb(objects: THREE.Object3D[]): Promise<Uint8Array> {
  const ids: string[] = [];
  for (const o of objects) o.traverse((p) => p instanceof THREE.Mesh && ids.push(p.geometry.uuid));
  const version = ids.join();
  const held = encoded.get(objects);
  if (held?.version === version) return held.bytes;
  const bytes = encodeGlb(objects);
  encoded.set(objects, { version, bytes });
  bytes.catch(() => encoded.delete(objects));
  return bytes;
}

/** A file object's surface didn't make it into its glTF file (`bytes`). */
class SurfaceLeftOut extends Error {
  constructor(readonly bytes: Uint8Array) {
    super("a surface was left out");
  }
}

/**
 * A material as three's exporter can write it: it joins the roughness and the metalness map on a canvas, which takes no bare pixels, and
 * threw. Ours are that where a map's image isn't found (a grey pixel stands in for it), so a scene with one couldn't be saved.
 */
function withDrawableMaps<M extends THREE.Material>(material: M, copies: Map<THREE.Material, THREE.Material>): M {
  const slots = (["roughnessMap", "metalnessMap"] as const).flatMap((slot) => {
    const map = (material as unknown as THREE.MeshStandardMaterial)[slot];
    const image = map?.image as { data?: ArrayLike<number>; width: number; height: number } | null | undefined;
    const bytes = image?.data instanceof Uint8Array || image?.data instanceof Uint8ClampedArray ? image.data : null;
    return map && image && bytes?.length === 4 * image.width * image.height ? [{ slot, map, bytes, width: image.width, height: image.height }] : [];
  });
  if (!slots.length) return material;
  let copy = copies.get(material) as M | undefined;
  if (!copy) {
    copy = material.clone();
    for (const { slot, map, bytes, width, height } of slots) {
      const canvas = document.createElement("canvas");
      Object.assign(canvas, { width, height });
      canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(bytes), width, height), 0, 0);
      // As the map lies, but its pixels: clone() shares the source.
      const drawn = new THREE.Texture<unknown>(canvas).copy(map);
      drawn.source = new THREE.Source(canvas);
      (copy as unknown as THREE.MeshStandardMaterial)[slot] = drawn;
    }
    copies.set(material, copy);
  }
  return copy;
}

async function encodeGlb(objects: THREE.Object3D[]): Promise<Uint8Array> {
  // A Scene: the exporter puts its children in the file as they are, where a Group came back one level deeper from each save.
  const root = new THREE.Scene();
  for (const o of objects) root.add(cloneAsRendered(o));
  noteGroups(root);
  const copies = new Map<THREE.Material, THREE.Material>();
  const drawable = new Map<THREE.Material, THREE.Material>();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh)
      o.material = Array.isArray(o.material) ? o.material.map((m) => withDrawableMaps(withoutFolderMap(m, copies), drawable)) : withDrawableMaps(withoutFolderMap(o.material, copies), drawable);
  });
  // The polygon edges (lines, LineBasicMaterial) are kept on purpose: they are the wireframe after
  // a reload. glTF writes them as unlit lines and the exporter warns once per material, which with
  // a .max scene is hundreds of times; only that warning is held back, and only while we export.
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].includes("Use MeshStandardMaterial or MeshBasicMaterial")) return;
    warn(...args);
  };
  try {
    const bytes = new Uint8Array((await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer);
    if (hasSurface(objects) && !glbHasSurface(bytes)) throw new SurfaceLeftOut(bytes);
    return bytes;
  } finally {
    console.warn = warn;
  }
}

/** The images the scene names. A new place for one goes in `namesImage` (sync/edits.ts) too, or the others in a shared scene don't get it. */
export function assetsInUse(doc: SceneDocument): Set<string> {
  const keys = new Set<string>();
  // A Bitmap's and a VRayBitmap's: `asset` is an image in any map that has it.
  for (const m of Object.values(doc.maps ?? {}))
    if (typeof m.params.asset === "string" && m.params.asset)
      keys.add(m.params.asset);
  // What was baked for a node: its lightmap, occlusion, Complete image, per-vertex occlusion.
  for (const n of Object.values(doc.nodes)) for (const key of [n.bake?.lightMap, n.bake?.direction, n.bake?.occlusionMap, n.bake?.completeMap, n.bake?.vertexOcclusion?.asset]) if (key) keys.add(key);
  // A camera's background.
  for (const n of Object.values(doc.nodes)) if (n.background?.image) keys.add(n.background.image);
  // A Dome's image and a Free Light's web.
  for (const o of Object.values(doc.objects))
    if (o.base.kind === "light") for (const key of [o.base.params.image, o.base.params.ies]) if (typeof key === "string" && key) keys.add(key);
  return keys;
}

/**
 * The scene as a `.3js` file; with `only`, carrying just those objects' files (a shared scene's pack). All of it is read
 * in this call, before the first wait: an edit or a New made while it is packed isn't half in it. It fails rather than leave an
 * object's surface out: the file or the autosave from before still has it.
 */
export async function sceneFile(options: { only?: Set<string>; kept?: Record<string, unknown>; takenAt?: number; doc?: SceneDocument } = {}): Promise<Uint8Array> {
  // Another document (the clipboard's copy of a selection) goes without this tab's views.
  const open = options.doc ?? model.doc;
  const from = open.placesFrom ? undefined : placedScenes.from(open);
  const doc = from ? { ...open, placesFrom: from } : open;
  // Stored, not deflated (`level: 0`): what is compressed already, a glTF file's images and the scene's own. Deflating a
  // Classroom-sized .glb stalled every autosave for seconds and saved nothing.
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  const manifest: Manifest = {
    format: FORMAT,
    version: VERSION,
    meshes: {},
    name: fileName.value || undefined,
    ...(options.kept && Object.keys(options.kept).length ? { kept: options.kept } : {}),
    ...(options.takenAt && { takenAt: options.takenAt }),
    // Not in a shared scene's pack: each person keeps their own views.
    ...(!options.only && !options.doc && viewports.value ? { views: viewsState()! } : {}),
  };
  manifest.bases = {};
  const used = importKeysInUse(doc).filter((key) => !options.only || options.only.has(key));
  const sourceOf = (key: string) => key.slice(0, key.lastIndexOf("#"));
  // A glTF file's objects go as the file itself, once (gltfSources); the rest as a mesh each.
  const keys = used.filter((key) => !gltfSources.has(sourceOf(key)));
  manifest.gltf = {};
  for (const source of new Set(used.map(sourceOf).filter((s) => gltfSources.has(s)))) {
    const path = `sources/${Object.keys(manifest.gltf).length}.glb`;
    files[path] = [gltfSources.get(source)!, { level: 0 }];
    manifest.gltf[source] = path;
  }
  // The clones are made in this call: what is saved is each object's end result, whichever row the views show.
  const meshes = sceneView.atEndResult(() => keys.map((key) => glb(meshLibrary.get(key)!)));
  for (const mesh of meshes) mesh.catch(() => {});
  for (const [k, key] of keys.entries()) {
    manifest.meshes[key] = `meshes/${k}.glb`;
    const hash = key.lastIndexOf("#");
    const base = importedBaseOf(key.slice(0, hash), Number(key.slice(hash + 1)));
    if (base) {
      const basePath = `meshes/${k}.base`;
      files[basePath] = base.base;
      manifest.bases[key] = { path: basePath, materials: base.materials };
    }
  }
  manifest.textures = {};
  let n = 0;
  // A pack holds meshes only: its room has the document, and each image goes up by itself.
  for (const key of options.only ? [] : assetsInUse(doc)) {
    const asset = assetOf(key);
    if (!asset) continue;
    const path = `textures/${n++}${asset.name.match(/.[a-z0-9]+$/i)?.[0] ?? ""}`;
    files[path] = /.(png|jpe?g|webp|avif|gif|ktx2|exr)$/i.test(asset.name) ? [asset.bytes, { level: 0 }] : asset.bytes;
    manifest.textures[key] = { path, name: asset.name, type: asset.type };
  }
  if (!options.only) files["scene.json"] = strToU8(JSON.stringify(doc));
  files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  const leftOut = new Map<string, string[]>();
  // A pack goes to whoever may only look too, and its room can't open it to take somebody's folders out. Who edits still finds each texture in their
  // project folder, which goes by the file's name.
  const written = options.only ? glbWithoutFolders : (bytes: Uint8Array) => bytes;
  for (const [k, mesh] of meshes.entries())
    try {
      files[`meshes/${k}.glb`] = written(await mesh);
    } catch (error) {
      if (!(error instanceof SurfaceLeftOut)) throw error;
      const names = nodesDrawing(doc, new Set([keys[k]!]));
      if (names.length) leftOut.set(keys[k]!, names);
      // No node shows it, so nobody could collapse or delete it.
      else files[`meshes/${k}.glb`] = written(error.bytes);
    }
  if (leftOut.size) throw new SurfacesLeftOut(leftOut);
  // Meshes are already compressed by nothing but are binary: deflate everything, lightly.
  // Zipped in a worker: on a heavy scene (65 MB) deflating it stalled the views for seconds after every change.
  return zipOffPage(files, 6);
}

/** The scene isn't packed, as these objects' surfaces wouldn't be in it: by key, the names of the nodes that show each. */
export class SurfacesLeftOut extends NotKept {
  constructor(readonly objects: ReadonlyMap<string, string[]>) {
    const names = [...objects.values()].flat();
    super(`the ${names.length === 1 ? "surface" : "surfaces"} of ${someOf(names)} would be left out of the file`, "Collapse its stack to an Editable Poly, or delete it, then save again. The last copy kept still has it.");
  }
}

/** The names of the nodes that show these file objects. */
const nodesDrawing = (doc: SceneDocument, keys: ReadonlySet<string>): string[] =>
  Object.values(doc.nodes).flatMap((n) => {
    const base = n.object ? baseObjectOf(doc, n.object)?.base : undefined;
    return base?.kind === "import" && keys.has(importKey(base.source, base.index)) ? [n.name] : [];
  });
/** A few names, and how many more. */
const someOf = (names: readonly string[]): string => (names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ").replace(/, ([^,]*)$/, " and $1"));

/** File objects whose surface an earlier version of the studio left out of the file: made again from their base, or gone. */
const recovered = new Map<string, "made again" | "gone">();
/** What was said of them for the scene that is open. */
let recoveredSaid = "";
onClear(() => (recoveredSaid = ""));
/** A notice about the scene just opened, with what was found missing in its file. */
export const withRecovered = (notice: string): string => [notice, recoveredSaid].filter(Boolean).join(" ");

/** A file object's drawing as a `.3js` holds it, whole again (fileDrawings.ts). */
async function readDrawing(loader: GLTFLoader, key: string, data: Uint8Array, base: { base: Uint8Array; materials: [number, number][] } | null): Promise<THREE.Object3D[]> {
  const gltf = await loader.parseAsync(data.slice().buffer, "");
  const { parts, lost } = wholeDrawing([...gltf.scene.children], base?.materials.map(([, place]) => place) ?? [], base && (() => surfaceOf(base)));
  if (lost) recovered.set(key, lost);
  else recovered.delete(key);
  for (const part of parts) prepareMesh(part);
  return parts;
}

/** What stands under a file object's modifiers, as a mesh of its own; null where that is no surface. */
function surfaceOf({ base, materials }: { base: Uint8Array; materials: [number, number][] }): THREE.Mesh | null {
  let stack: ModifierStack | undefined;
  try {
    stack = ModifierStack.fromMesh(base);
    const geometry = stack.geometry() as unknown as THREE.BufferGeometry;
    const places = new Map(materials);
    for (const g of geometry.groups) g.materialIndex = places.get(g.materialIndex ?? 0) ?? 0;
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0xa9b2bc, roughness: 0.65, side: THREE.DoubleSide }));
    return hasSurface([mesh]) ? mesh : null;
  } catch {
    return null;
  } finally {
    stack?.dispose();
  }
}

/**
 * The surfaces made again from their base, taken through their stacks now that the scene that has these is open; and what was
 * found missing, said after what opening it already said (`said`).
 */
export function showRecovered(said = ""): void {
  if (!recovered.size) return;
  const doc = model.doc;
  const remade = new Set([...recovered].flatMap(([key, lost]) => (lost === "made again" ? [key] : [])));
  const gone = nodesDrawing(doc, new Set([...recovered].flatMap(([key, lost]) => (lost === "gone" ? [key] : []))));
  const stacked = new Set<string>();
  for (const o of Object.values(doc.objects)) if (o.base.kind === "import" && o.modifiers.length && recovered.get(importKey(o.base.source, o.base.index)) === "made again") stacked.add(o.id);
  // Not in the scene yet (a shared scene's pack comes before its document): next time.
  if (!gone.length && !nodesDrawing(doc, remade).length) return;
  recovered.clear();
  for (const id of stacked)
    try {
      sceneView.stackOf(id);
    } catch (error) {
      console.error(`${id}'s stack couldn't run on its base:`, error);
    }
  if (stacked.size) sceneView.redraw(Object.values(doc.nodes).filter((n) => n.object && stacked.has(baseObjectOf(doc, n.object)?.id ?? "")).map((n) => n.id));
  // One its own modifiers leave empty had no surface to lose.
  const again = nodesDrawing(doc, new Set([...remade].filter((key) => hasSurface(meshLibrary.get(key) ?? []))));
  recoveredSaid = [
    again.length && `An earlier version of the studio saved this scene without the ${again.length === 1 ? "surface" : "surfaces"} of ${someOf(again)}: made again from what stands under the modifiers. Save to keep it.`,
    gone.length && `The ${gone.length === 1 ? "surface" : "surfaces"} of ${someOf(gone)} ${gone.length === 1 ? "isn't" : "aren't"} in this file: an earlier version of the studio saved it without. Open the .max or an earlier .3js for it.`,
  ].filter(Boolean).join(" ");
  if (recoveredSaid) fileNotice.value = withRecovered(said);
}

/** Puts a mesh read from a `.3js` onto the views' layers, as the `.max` loader's are. */
function prepareMesh(root: THREE.Object3D) {
  root.traverse((o) => {
    // A file saved on 2026-11-02 or 3 carries its materials here as JSON, images and all.
    delete o.userData.viewBase;
    delete o.userData.renderMaterial;
    if (o instanceof THREE.LineSegments) o.layers.set(LAYER.edges);
    else if (o instanceof THREE.Line) o.layers.enable(LAYER.edges);
    else if (o instanceof THREE.Mesh) {
      // A .max file's mesh a second time, as text: files saved by an earlier version hold it, and the next save leaves it out.
      delete o.geometry.userData.maxMesh;
      for (const m of [o.material].flat() as THREE.Material[]) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = 1;
        m.polygonOffsetUnits = 1;
      }
    }
  });
}

/** Opens a `.3js` file in place of the current scene. */
export async function openSceneFile(name: string, bytes: Uint8Array, from?: DiskScene): Promise<Partial<Manifest>> {
  // Primitives and modifiers are evaluated by open-formats' WebAssembly.
  await loadModifiers();
  const files = unzipSync(bytes);
  const manifest = JSON.parse(
    strFromU8(files["manifest.json"] ?? strToU8("{}")),
  ) as Partial<Manifest>;
  if (manifest.format !== FORMAT) throw new Error("not a 3js Studio scene");
  const doc = JSON.parse(strFromU8(files["scene.json"]!)) as SceneDocument;
  const wrong = documentProblem(doc, { limits: false });
  if (wrong) throw new Error(`the scene is damaged (${wrong})`);
  // A scene opened or restored flies at its own size until framed, not at the last scene's pace.
  viewports.value?.resetFlyPace();
  const loader = new GLTFLoader(onlyElsewhere(new THREE.LoadingManager()));
  const meshes = new Map<string, THREE.Object3D[]>();
  recovered.clear();
  for (const [key, path] of Object.entries(manifest.meshes ?? {})) {
    const data = files[path];
    if (data) meshes.set(key, await readDrawing(loader, key, data, baseIn(files, manifest, key)));
  }
  for (const t of Object.values(manifest.textures ?? {})) {
    const data = files[t.path];
    if (data) await addAsset(t.name, t.type, data);
  }
  // glTF files, read before the scene clears (one that doesn't read leaves it as it was); taken in after.
  const gltfs = [];
  for (const [source, path] of Object.entries(manifest.gltf ?? {})) {
    const data = files[path];
    if (data) gltfs.push(await parseGltfFile(source, data));
  }
  const arrive = from && (await arriving(from, doc));
  clear();
  for (const key of Object.keys(manifest.bases ?? {})) {
    const base = baseIn(files, manifest, key);
    if (base) importedBases.set(key, base);
  }
  for (const [key, parts] of meshes) {
    meshLibrary.set(key, parts);
    for (const part of parts) void linkMaps(part);
  }
  // Their meshes, under the names the scene's objects know them by.
  for (const read of gltfs) read.take();
  arrive?.();
  model.load(doc);
  keepOnly(assetsInUse(doc));
  fileName.value = name || manifest.name || "";
  showRecovered();
  void frameOpened(manifest.views);
  return manifest;
}

/**
 * A scene opened has its views placed at once: as the scene saved them, as Max opens a file with its viewports, or, saved without them,
 * framed whole on what is drawn and on the boxes of what is still being cooked (roughBox.ts). It is framed again as the rest arrives
 * (`fitAsItArrives`). Framed at load alone, a skip a builder makes was a speck in a grid sized for an empty scene.
 */
let framing = 0;
let lastFraming: Promise<void> = Promise.resolve();
/** Another scene is opening: a framing still waiting for the last one stops. */
const stopFraming = () => void framing++;
/**
 * The one place a scene just opened is framed, whatever opened it (a file, the autosave, a host's asset or set piece, a
 * script, a showcase): the views as a reload left them, else the ones given, else the whole scene. Each open framing
 * itself after a few frames had put a reopened asset's framing over the views a reload kept (2026-12-11). Resolves once
 * framed, or when a later open takes over.
 */
export function frameOpened(given?: Manifest["views"]): Promise<void> {
  return (lastFraming = frameWhenDrawn(given));
}
/** The framing under way, if any: what shows a camera after an open waits for it, or the framing puts the views back over it. */
export const framed = () => lastFraming;
/** The same for a page tool, which must answer: a hidden tab draws no frames, so there it is framed only once shown. */
export function framedIfShown(): Promise<void> {
  if (document.visibilityState === "hidden") return Promise.resolve();
  return new Promise((done) => {
    const hidden = () => document.visibilityState === "hidden" && done();
    document.addEventListener("visibilitychange", hidden);
    void lastFraming.finally(() => (document.removeEventListener("visibilitychange", hidden), done()));
  });
}
async function frameWhenDrawn(given: Manifest["views"]): Promise<void> {
  const mine = ++framing;
  // While a reload puts things back, the views as left win over the framing of whatever opens meanwhile (a host app's
  // asset reopened by its keeper framed itself, and a reload lost the views; 2026-12-11).
  const saved = pendingViews ?? given;
  // The views may not be up yet (a reload that restores a host's scene got here first, and gave up: 2026-12-11).
  const v = viewports.value ?? (await until(viewports).toBeTruthy());
  // Another scene opened meanwhile: that one frames itself.
  if (mine !== framing || !v) return;
  v.fitGrid();
  v.zoomExtents(null, true);
  if (saved?.snapshots.length) adoptViewsState(v, saved);
  const doc = model.doc;
  const generated = Object.values(doc.objects).some((o) => o.base.kind === "generator" || o.base.kind === "scene");
  void fitAsItArrives(v, mine, !saved?.snapshots.length, generated);
  if (generated) {
    const g = await import("./generators.ts");
    await g.hostsReady;
    // The scenes it places come by fetch: waited for (a few seconds at most), then cooked at the next frame.
    for (let k = 0; k < 300 && g.scenesLoading() > 0 && mine === framing; k++) await new Promise((r) => requestAnimationFrame(r));
  }
  for (let k = 0; k < (generated ? 6 : 2); k++) await new Promise((r) => requestAnimationFrame(r));
  if (mine !== framing) return;
  if (saved === pendingViews) {
    pendingViews = null;
    keepViewsSoon();
  }
}

/**
 * The grid, and the views when `frame`, fitted again as more of the scene can be told: when the first box can be, where none could at
 * first (a scene that places others knows their sizes once their files are read), when all those files are read, and last when every
 * shape is in: a box is only about as large as its shape, and what has none (a graph) counts only then.
 * A view moved meanwhile, or now looking through a camera, stays where it is.
 */
async function fitAsItArrives(v: Viewports, mine: number, frame: boolean, generated: boolean): Promise<void> {
  const looking = () => v.views.map((view) => JSON.stringify({ ...view.snapshot(), aspect: 0 }));
  let left = looking();
  const moved = v.views.map(() => false);
  const fit = () => {
    v.fitGrid();
    if (!frame) return;
    const now = v.views.map((view) => view.snapshot());
    const cameras = viewCameras.get();
    looking().forEach((view, k) => (moved[k] ||= view !== left[k] || !!cameras[k]));
    if (moved.every(Boolean)) return;
    v.zoomExtents(null, true);
    if (moved.some(Boolean)) v.adoptViews(now.map((view, k) => (moved[k] ? view : v.views[k]!.snapshot())), v.active);
    left = looking();
  };
  let told = !!sceneView.arrivingBox();
  const { hostsReady, readingScenes, scenesLoading } = await import("./generators.ts");
  if (generated) await hostsReady;
  // Their shapes are enough: their materials can take as long again to prepare, and hidden until then they still count.
  const until = performance.now() + 120_000;
  // Still for a moment, not just once: between a placed scene's file read and its cook asked for, or the files it places in turn,
  // nothing waits.
  for (let still = 0, read = 0; still < 4 && performance.now() < until; still = sceneView.arriving().objects || scenesLoading() ? 0 : still + 1) {
    await new Promise((r) => setTimeout(r, 50));
    if (mine !== framing || v !== viewports.value) return;
    read = readingScenes() ? 0 : read + 1;
    const first = !told && !!sceneView.arrivingBox();
    told ||= first;
    if (first || (generated && read === 4)) fit();
  }
  fit();
}

/** Views as a ViewsState says: each one's camera, the active one, how they are laid out and drawn. */
function adoptViewsState(v: Viewports, saved: ViewsState) {
  v.adoptViews(saved.snapshots, saved.active);
  saved.looks?.forEach((look, k) => {
    const view = v.views[k];
    if (!view) return;
    if (view.shading !== look.shading) v.setShading(look.shading, k);
    if (view.edgedFaces !== look.edgedFaces) v.toggleEdgedFaces(k);
    if (view.surfaceLook !== look.look) v.setLook(look.look, k);
    if (look.shadows !== undefined && view.shadows !== look.shadows) v.toggleShadows(k);
  });
  if (saved.maximized !== undefined && v.maximized !== saved.maximized) v.toggleMaximize();
  if (saved.cameras) viewCameras.set(saved.cameras);
}

/**
 * The views as they stand, to put back on the views made afresh in their place (a lost GPU device's remount: the new
 * ones start as a fresh tab's, at their default cameras). Call before the old ones go; what it answers puts
 * them back once the new ones are up.
 */
export function keepViewsForRemount(): () => Promise<void> {
  const old = viewports.value;
  const state = viewsState();
  return async () => {
    if (!state) return;
    const v = await until(viewports).toMatch((now) => !!now && now !== old, { timeout: 30_000 });
    if (v && v !== old) adoptViewsState(v, state);
  };
}

/**
 * Opens a scene document given as it is (a host app's asset, kept as JSON in its repository: docs/hosts.md) in place of
 * the current scene. It carries no packs: what it draws is built from the document.
 */
export async function openDocument(name: string, doc: SceneDocument, { keepViews = false, from, discard }: { keepViews?: boolean; from?: DiskScene; discard?: boolean } = {}): Promise<void> {
  const open = async () => {
    await loadModifiers();
    const wrong = documentProblem(doc, { limits: false });
    if (wrong) throw new Error(`the scene is damaged (${wrong})`);
    const arrive = from && (await arriving(from, doc));
    // As Open: unsaved work here stays recoverable.
    await replacing(async () => {
      stopFraming();
      viewports.value?.resetFlyPace();
      clear();
      arrive?.();
      model.load(doc);
      keepOnly(assetsInUse(doc));
      fileName.value = name;
    }, discard);
    // No file holds it, but one it was read from.
    fileVersion.value = from ? editVersion.value : -1;
  };
  // A script run again as its values are dragged keeps the page in hand, and the views where they are (keepViews);
  // anything else is framed once drawn.
  await (keepViews ? open() : whileOpening(`Opening ${name}…`, open));
  if (keepViews && !pendingViews) return;
  void frameOpened();
}

/** Set by the multiplayer client: what came in goes up for the rest of the room. */
let afterMerge: (() => void) | null = null;
export const setAfterMerge = (run: (() => void) | null) => (afterMerge = run);

/** Takes in what a `.3js` carries beside its document: meshes, the geometry under their stacks, images. */
async function takeFiles(files: Record<string, Uint8Array>, manifest: Partial<Manifest>, keyOf: (key: string) => string = (key) => key) {
  const loader = new GLTFLoader(onlyElsewhere(new THREE.LoadingManager()));
  for (const [key, path] of Object.entries(manifest.meshes ?? {})) {
    const data = files[path];
    if (!data) continue;
    const next = keyOf(key);
    const base = baseIn(files, manifest, key);
    const parts = await readDrawing(loader, next, data, base);
    meshLibrary.set(next, parts);
    for (const part of parts) void linkMaps(part);
    if (base) importedBases.set(next, base);
  }
  for (const t of Object.values(manifest.textures ?? {})) {
    const data = files[t.path];
    if (data) await addAsset(t.name, t.type, data);
  }
  // glTF files, read again under the name the scene (or a merge's) gives them.
  for (const [source, path] of Object.entries(manifest.gltf ?? {})) {
    const data = files[path];
    if (!data) continue;
    const named = keyOf(`${source}#0`);
    await readGltfFile(named.slice(0, named.lastIndexOf("#")), data);
  }
}

/** A shared scene's pack: what it holds joins this session, its document aside. Returns the objects' keys. */
export async function loadPack(bytes: Uint8Array): Promise<string[]> {
  await loadModifiers();
  const files = unzipSync(bytes);
  const manifest = JSON.parse(strFromU8(files["manifest.json"] ?? strToU8("{}"))) as Partial<Manifest>;
  if (manifest.format !== FORMAT) throw new Error("not a 3js Studio scene");
  await takeFiles(files, manifest);
  const fromGltf = Object.keys(manifest.gltf ?? {}).flatMap((source) => [...meshLibrary.keys()].filter((k) => k.startsWith(`${source}#`)));
  return [...Object.keys(manifest.meshes ?? {}), ...fromGltf];
}

/** Each modifier type's lengths, from the engine's table: lengths, matrices (their move) and boxes. */
export const modifierLengths = (type: string) => {
  const parameters = (modifierParameters as Record<string, ModifierSpec | undefined>)[type]?.parameters ?? [];
  return {
    lengths: parameters.filter((p) => p.unit === "length").map((p) => p.name),
    matrices: parameters.filter((p) => (p.kind as string) === "matrix").map((p) => p.name),
    extents: parameters.filter((p) => (p.kind as string) === "extent").map((p) => p.name),
  };
};

/** A `.mtlx` opened, merged or dropped: its material joins the scene (the scene stays), on what is selected. */
export function takeMaterialXFile(name: string, bytes: Uint8Array, at?: { x: number; y: number }): ReturnType<typeof addMaterialX> | null {
  problem.value = "";
  try {
    const took = addMaterialX(name, strFromU8(bytes), at);
    const on = took.assigned ? `, on the ${took.assigned} selected` : "";
    const left = took.problems.length ? ` Not read: ${took.problems.join("; ")}.` : "";
    fileNotice.value = `${took.name} from ${name} is in the scene's materials (Slate)${on}.${left}`;
    return took;
  } catch (error) {
    problem.value = `${name} wasn't read: ${error instanceof Error ? error.message : String(error)}`;
    return null;
  }
}

/** Merge: another scene into this one, as one undo step, what came in selected. Max's Import and Merge in one. */
export async function mergeFile(name: string, bytes: Uint8Array, { frame = true }: { frame?: boolean } = {}): Promise<void> {
  if (/\.mtlx$/i.test(name)) {
    takeMaterialXFile(name, bytes);
    return;
  }
  loading.value = true;
  problem.value = "";
  recoveredSaid = "";
  try {
    await loadModifiers();
    // Files named by objects stay apart from those here: two of one name, or the same file twice.
    const named = new Map<string, string>();
    const free = (source: string) => {
      let out = named.get(source);
      if (!out) {
        out = source;
        for (let k = 2; sourceInUse(out) || [...named.values()].includes(out); k++) out = `${source} (${k})`;
        named.set(source, out);
      }
      return out;
    };
    let incoming: SceneDocument;
    // A .3js names its files as it saved them; a .max is read under its free name from the start.
    const isScene = name.toLowerCase().endsWith(".3js");
    if (isScene) {
      const files = unzipSync(bytes);
      const manifest = JSON.parse(strFromU8(files["manifest.json"] ?? strToU8("{}"))) as Partial<Manifest>;
      if (manifest.format !== FORMAT) throw new Error("not a 3js Studio scene");
      incoming = JSON.parse(strFromU8(files["scene.json"]!)) as SceneDocument;
      // An older scene merged comes in as one opened would (its Fog Volumes' Density From as a map or a Volume Grid).
      migrateDocument(incoming);
      const wrong = documentProblem(incoming, { limits: false });
      if (wrong) throw new Error(`the scene is damaged (${wrong})`);
      await takeFiles(files, manifest, (key) => {
        const hash = key.lastIndexOf("#");
        return importKey(free(key.slice(0, hash)), Number(key.slice(hash + 1)));
      });
    } else if (isText(name)) {
      incoming = JSON.parse(strFromU8(bytes).replace(/^\uFEFF/, "")) as SceneDocument;
      migrateDocument(incoming);
      const wrong = documentProblem(incoming, { limits: false });
      if (wrong) throw new Error(`the scene is damaged (${wrong})`);
    } else if (/\.glb$/i.test(name)) incoming = await readGltfFile(free(name), bytes);
    else incoming = await readMaxForMerge(free(name), bytes);
    // In another unit, it is rescaled to this scene's, as Max merges: things keep their size, not their numbers.
    const from = unitsOf(incoming);
    const to = unitsOf(model.doc);
    if (from !== to) incoming = rescaled(incoming, to, modifierLengths);
    // A merged file's notes stay in it, and so do their marks: without their note they'd be marks of nothing.
    if (Object.values(incoming.nodes).some((n) => n.note)) {
      const marks = Object.values(incoming.nodes).filter((n) => n.note);
      const nodesLeft = Object.fromEntries(Object.entries(incoming.nodes).filter(([, n]) => !n.note));
      const used = new Set(Object.values(nodesLeft).map((n) => n.object));
      const objectsLeft = Object.fromEntries(Object.entries(incoming.objects).filter(([id]) => used.has(id) || !marks.some((m) => m.object === id)));
      const { notes: _notes, ...rest } = incoming;
      const { [NOTES_LAYER]: _layer, ...layers } = incoming.layers;
      incoming = { ...rest, nodes: nodesLeft, objects: objectsLeft, layers };
    }
    // One folder a scene: under this one's, a file of the same name there would stand in for theirs.
    const here = placedFilesOf(model.doc).length ? placedScenes.using(model.doc) : undefined;
    if (here && incoming.placesFrom && incoming.placesFrom !== here && placedFilesOf(incoming).length) throw new Error(`it places scenes from the project folder ${incoming.placesFrom}, and this scene places its own from ${here}: a scene places from one folder`);
    const { writes, nodes } = mergeWrites(model.doc, incoming, { prefix: newId(), ...(isScene && { source: free }) });
    model.transact(`Merge ${name}`, () => {
      for (const w of writes) model.set(w.path, w.value as never);
    });
    selection.set(nodes.filter((id) => model.doc.nodes[id]?.object));
    if (frame) viewports.value?.zoomExtents(null, true);
    const units = from === to ? "" : `${name} is in ${from}: merged rescaled to this scene's ${to}.${Object.values(incoming.modifiers).some((m) => m.type === "editpoly" || m.type === "editspline") ? " Its Edit Poly and Edit Spline steps keep their numbers." : ""}`;
    if (units) fileNotice.value = units;
    showRecovered(units);
    // One saved before scenes said their folder is looked for in this scene's: said where it isn't there.
    if (placedFilesOf(incoming).length) void import("./generators.ts").then((g) => g.sayMissing());
    afterMerge?.();
  } catch (error) {
    problem.value = `${name} did not merge: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    loading.value = false;
  }
}

/** What went wrong, as the end of a sentence. */
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");

/** Open: a `.3js`, `.max` or `.glb` file; a `.mtlx` is a material, taken into the scene open. */
/** Opens a file in place of the scene. Answers whether it opened; a failure is said in `problem`, not thrown. */
export async function openFile(name: string, bytes: Uint8Array): Promise<boolean> {
  if (/\.mtlx$/i.test(name)) {
    takeMaterialXFile(name, bytes);
    return true;
  }
  return whileOpening(`Opening ${name}…`, () => openInPlace(name, bytes));
}
/** The same for a file the person chose or dropped: over a scene that can't be kept, they are asked (Unkept). */
export const openChosen = (name: string, bytes: Uint8Array): Promise<boolean> =>
  /\.mtlx$/i.test(name) ? openFile(name, bytes) : orAsk(`Opening ${name}`, (discard) => whileOpening(`Opening ${name}…`, () => openInPlace(name, bytes, discard)));

async function openInPlace(name: string, bytes: Uint8Array, discard?: boolean): Promise<boolean> {
  const before = fileName.value;
  loading.value = true;
  problem.value = "";
  fileNotice.value = "";
  try {
    // Unsaved work in this tab stays recoverable: kept, then left in its session as the file takes a new one, as New does
    // (Open, a dropped file, a link followed in an open tab wrote over it).
    const isScene = /\.3js$/i.test(name);
    await replacing<unknown>(() => (isScene ? openSceneFile(name, bytes) : openMax(name, bytes)), discard);
    // It reports a failure in `problem` rather than throwing, once it has named the scene after the file.
    if (problem.value) {
      fileName.value = holdsWork(model.doc) ? before : "";
      return false;
    }
    // A .max or .glb isn't a scene file Save writes back to: what came in counts as changes until saved as .3js.
    fileVersion.value = isScene ? editVersion.value : -1;
    if (isScene) void keepAsOpened(bytes);
    return true;
  } catch (error) {
    problem.value = `${name} did not open: ${reason(error)}.`;
    return false;
  } finally {
    loading.value = false;
  }
}

/** The extensions of the files a scene opens from. */
const SCENE_FILE = /\.(max|3js|glb|scene\.json)$/i;
export const baseName = () => (fileName.value || "Untitled").replace(SCENE_FILE, "");

export function download(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type SavePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;
const savePicker = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;

/** The address newerFile.ts keeps the file a tab saves to under: a page knows its name, never where it is. */
const SAVED_TO = "file";

/** Opens a file the person or their agent named to the program, in place of the scene (the installed studio, project/disk.ts). Whether it opened; `problem` says why not. */
export async function openFromDisk(scene: DiskScene, { person }: { person: boolean }): Promise<boolean> {
  const run = async (discard?: boolean) => {
    const before = fileName.value;
    loading.value = true;
    problem.value = "";
    fileNotice.value = "";
    try {
      const { bytes, mark } = await readScene(scene);
      if (/\.mtlx$/i.test(scene.name)) return !!takeMaterialXFile(scene.name, bytes);
      const text = isText(scene.name);
      if (text) await openText(scene, bytes, discard);
      else
        await replacing<unknown>(async () => {
          if (/\.3js$/i.test(scene.name)) return openSceneFile(scene.name, bytes, scene);
          // Its maps are asked for as its meshes come in.
          return openMax(scene.name, bytes, await arriving(scene, null));
        }, discard);
      if (problem.value) {
        fileName.value = holdsWork(model.doc) ? before : "";
        return false;
      }
      nowIs(markOf(scene), mark);
      handle = null;
      void keepHandle();
      fileVersion.value = scene.writable ? editVersion.value : -1;
      if (/\.3js$/i.test(scene.name)) void keepAsOpened(bytes);
      void import("./project/notFound.ts").then((n) => n.sayNotFound(person));
      return true;
    } catch (error) {
      problem.value = `${scene.name} did not open: ${reason(error)}.`;
      return false;
    } finally {
      loading.value = false;
      neverCame();
    }
  };
  const open = (discard?: boolean) => whileOpening(`Opening ${scene.name}…`, () => run(discard));
  return person && !/\.mtlx$/i.test(scene.name) ? orAsk(`Opening ${scene.name}`, open) : open();
}
const isText = (name: string) => /\.scene\.json$/i.test(name);
async function openText(scene: DiskScene, bytes: Uint8Array, discard?: boolean) {
  const doc = JSON.parse(strFromU8(bytes).replace(/^\uFEFF/, "")) as SceneDocument;
  await openDocument(scene.name, doc, { from: scene, discard, keepViews: false });
}

/**
 * Save in the installed studio: over the file that was opened, in the form it is in, or where the person says in Windows' dialog. The
 * program writes it whole beside the file and puts it in its place, and only while the file is the one this scene was read from.
 */
async function saveToDisk(asNew: boolean): Promise<void> {
  const was = diskScene.value;
  let to: DiskPlace | null = asNew || !was?.writable ? null : was;
  const chosen = !to;
  if (!to) to = await choosePlace(`${baseName()}${was && isText(was.name) ? ".scene.json" : ".3js"}`);
  if (!to) return;
  // The dialog has asked about a file that is there, but not where the name ends otherwise than it had it: `desk.json` is `desk.scene.json`.
  if (to.exists && to.asked === false) {
    const answer = await askReplace(to.name, "Save As…");
    if (answer === "beside") return saveToDisk(true);
    if (answer !== "over") return;
  }
  const there = chosen ? null : await sceneMark(to);
  if (there && there.mark !== wasThen(markOf(to))) {
    const answer = await askNewer(new NewerFile(to.name, there.at, !!wasThen(markOf(to)), ""), "Save As…");
    if (answer === "beside") return saveToDisk(true);
    if (answer === "open") return void (await openFromDisk(to, { person: true }));
    if (answer !== "over") return;
  }
  await writeToDisk(to, chosen ? (to.mark ?? null) : (there?.mark ?? null));
}

/** Writes the scene to a place on the disk whose file is `mark` (null: there is none), and goes on as that file's. */
export async function writeToDisk(to: DiskPlace, mark: string | null): Promise<void> {
  const scene = model.doc;
  const version = editVersion.value;
  const was = diskScene.value;
  const written = await writeScene(to, isText(to.name) ? await sceneText(to, mark, was) : await sceneFile(), mark);
  if (written === false) throw new Error(`${to.name} was written by another program just now: save again to be asked about it`);
  nowIs(markOf(to), written || null);
  fileNotice.value = `Saved ${to.name}`;
  if (problem.value.startsWith("Not saved")) problem.value = "";
  if (model.doc !== scene) return;
  handle = null;
  fileName.value = to.name;
  fileVersion.value = version;
  await keepHandle();
  if (was?.id === to.id) return;
  // From here on it is that file's, and finds what it names from there.
  const carried = was && (await carryFiles(to, was, model.doc).catch(() => null));
  await belongsTo(to, scene, () => model.doc === scene);
  const notes = [
    carried?.carried && `${carried.carried === 1 ? "A file it names is" : `${carried.carried} files it names are`} still in ${was!.folder}: this computer finds ${carried.carried === 1 ? "it" : "them"} there, another won't.`,
    carried?.other.length && `Another file of the same name is in the new place, and is used now: ${carried.other.slice(0, 3).join(", ")}${carried.other.length > 3 ? "…" : ""}.`,
  ].filter(Boolean);
  fileNotice.value = [`Saved ${to.name}.`, ...notes].join(" ");
}

/** The same for an agent, which names the place itself: it writes over no file but the one this scene is of, and that one unchanged since, unless it says so. */
export async function saveForAgent(to: DiskPlace, replace: boolean): Promise<void> {
  if (to.exists && !replace) {
    if (diskScene.value?.id !== to.id) throw new Error(`${to.path} is there already, and isn't the file this scene was opened from: nothing was written. Save it under another name, or give replace: true to write over that one.`);
    if (to.mark !== wasThen(markOf(to))) throw new NewerFile(to.name, null, !!wasThen(markOf(to)), "open_scene_file opens the newer one, replace: true replaces it.");
  }
  await writeToDisk(to, (to.exists && to.mark) || null);
  if (!unsavedChanges.value) await followFile();
}

/** The scene as the text of a `.scene.json`, only what changed written otherwise than the file has it. */
async function sceneText(to: DiskPlace, mark: string | null, was: DiskScene | null): Promise<string> {
  const { doc } = model;
  const held = importKeysInUse(doc).length ? "meshes" : assetsInUse(doc).size ? "images" : "";
  if (held) throw new NotKept(`the scene holds ${held} of its own, and a .scene.json is text alone`, "File > Save As a .3js holds them.");
  // Saved elsewhere, it is still the same text but for what changed.
  const from = mark ? to : was && isText(was.name) ? was : null;
  const old = from && (await readScene(from).then((r) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(r.bytes), () => null));
  return rewriteJson(old, doc);
}

/** Save: back to the file it came from where the browser can keep one, else asks or downloads. */
export async function save(asNew = false): Promise<void> {
  try {
    if (INSTALLED && programIn.value && (asNew || !handle)) {
      await saveToDisk(asNew);
      if (unsavedChanges.value) return;
      return await followFile();
    }
    // Where first, then the file: the browser asks only within a few seconds of the click, and a heavy scene takes longer
    // than that to pack.
    let to: FileSystemFileHandle | null = null;
    if (savePicker) {
      // A file kept from before a reload: the browser asks once whether the page may write to it again.
      const permitted = async (h: FileSystemFileHandle) => {
        const ask = h as FileSystemFileHandle & { requestPermission?: (o: { mode: string }) => Promise<string> };
        return !ask.requestPermission || (await ask.requestPermission({ mode: "readwrite" })) === "granted";
      };
      to =
        handle && !asNew && (await permitted(handle))
          ? handle
          : await savePicker({
              suggestedName: `${baseName()}.3js`,
              types: [{ description: "3js Studio scene", accept: { "application/zip": [".3js"] } }],
            });
    }
    // The file holds the scene as it is now: an edit made while it is written is still unsaved, and a scene opened
    // meanwhile isn't this one.
    const scene = model.doc;
    const version = editVersion.value;
    const name = to?.name ?? `${baseName()}.3js`;
    // The file it was saved to before, saved again since from another tab: asked, not written over.
    if (to && to === handle && !asNew) {
      const there = await to.getFile().catch(() => null);
      if (there && String(there.lastModified) !== wasThen(SAVED_TO)) {
        const answer = await askNewer(new NewerFile(name, new Date(there.lastModified), !!wasThen(SAVED_TO), ""), "Save As…");
        if (answer === "beside") return save(true);
        if (answer === "open") {
          const from = to;
          if (!(await openFile(name, new Uint8Array(await there.arrayBuffer())))) return;
          handle = from;
          nowIs(SAVED_TO, String(there.lastModified));
          await keepHandle();
          return;
        }
        if (answer !== "over") return;
      }
    }
    const bytes = await sceneFile();
    if (to) {
      const writable = await to.createWritable();
      await writable.write(bytes.slice().buffer);
      await writable.close();
      nowIs(SAVED_TO, String((await to.getFile()).lastModified));
    } else download(bytes, name, "application/zip");
    fileNotice.value = `Saved ${name}`;
    if (problem.value.startsWith("Not saved")) problem.value = "";
    if (model.doc !== scene) return;
    handle = to;
    fileName.value = name;
    fileVersion.value = version;
    await keepHandle();
  } catch (error) {
    // Closing the picker is not a failure.
    if (error instanceof DOMException && error.name === "AbortError") return;
    problem.value = `Not saved: ${reason(error)}.${error instanceof NotKept ? ` ${error.instead}` : ""}`;
    return;
  }
  await followFile();
}
async function followFile(): Promise<void> {
  // The tab's own copy follows the file, so a reload brings back what was saved, and Recover stops listing it. One that
  // can't be kept is said by itself: the file is written.
  if (autosavePaused.value) return;
  try {
    await flushAutosave();
    if (copied) await land(() => sayOfCopy(sessionId, sessionLine()));
  } catch {
    // Said in the status bar (autosaveTrouble).
  }
}

/**
 * A scene's notes for a new one: the notes, their marks and what they draw, the Notes layer and a Note Plane on it, in
 * the old scene's units. A mark linked to an object is unlinked where it stands. For an agent's New: a builder starting
 * a rebuild wiped the person's review of what it was rebuilding, as a script's
 * clear() doesn't.
 */
function notesOf(doc: SceneDocument): SceneDocument | null {
  if (!doc.notes || !Object.keys(doc.notes).length) return null;
  const next = emptyDocument();
  next.units = doc.units;
  next.notes = structuredClone(doc.notes);
  const kept = Object.values(doc.nodes).filter((n) => n.note || n.layer === NOTES_LAYER);
  const keptIds = new Set(kept.map((n) => n.id));
  for (const n of kept) {
    const node = structuredClone(n);
    if (node.parent && !keptIds.has(node.parent)) {
      // Its world transform: the transforms up the hierarchy (organise.ts has the same, but importing it from here
      // made a load-order cycle that broke some tabs as they loaded, 2026-12-12).
      const world = new THREE.Matrix4();
      for (let up: typeof n | undefined = n; up; up = up.parent ? doc.nodes[up.parent] : undefined)
        world.premultiply(new THREE.Matrix4().compose(new THREE.Vector3(...up.transform.position), new THREE.Quaternion(...up.transform.rotation), new THREE.Vector3(...up.transform.scale)));
      const position = new THREE.Vector3();
      const rotation = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      world.decompose(position, rotation, scale);
      node.transform = { position: position.toArray(), rotation: rotation.toArray() as typeof node.transform.rotation, scale: scale.toArray() };
      node.parent = null;
    }
    next.nodes[node.id] = node;
    if (node.object && doc.objects[node.object]) {
      const object = structuredClone(doc.objects[node.object]!);
      next.objects[object.id] = object;
      for (const m of object.modifiers) if (doc.modifiers[m]) next.modifiers[m] = structuredClone(doc.modifiers[m]!);
    }
  }
  if (doc.layers[NOTES_LAYER]) next.layers[NOTES_LAYER] = { ...structuredClone(doc.layers[NOTES_LAYER]!), parent: null };
  if (doc.activeGrid && keptIds.has(doc.activeGrid)) next.activeGrid = doc.activeGrid;
  return next;
}

/**
 * Puts back notes the scene just replaced had and the new one lacks (by id), with their marks: reopening the asset a
 * tab holds took a note the person was starting while a builder rebuilt. One step;
 * returns how many notes came back. Notes the new scene has are its own: not merged.
 */
export function carryNotes(from: SceneDocument): number {
  const kept = notesOf(from);
  if (!kept?.notes) return 0;
  const missing = Object.keys(kept.notes).filter((id) => !model.doc.notes?.[id]);
  if (!missing.length) return 0;
  const wanted = new Set(missing);
  model.transact("Keep Notes", () => {
    if (!model.doc.layers[NOTES_LAYER] && kept.layers[NOTES_LAYER]) model.set(`layer:${NOTES_LAYER}`, kept.layers[NOTES_LAYER] as never);
    for (const id of missing) model.set(`note:${id}`, kept.notes![id] as never);
    for (const node of Object.values(kept.nodes)) {
      if (!node.note || !wanted.has(node.note.id) || model.doc.nodes[node.id]) continue;
      if (node.object && kept.objects[node.object] && !model.doc.objects[node.object]) model.set(`object:${node.object}`, kept.objects[node.object] as never);
      model.set(`node:${node.id}`, node as never);
    }
  });
  return missing.length;
}

/** New: an empty scene (Max's Reset, without asking: the one before stays in Recover). */
export function newScene({ keepNotes = false, discard }: { keepNotes?: boolean; discard?: boolean } = {}): void {
  const notes = keepNotes ? notesOf(model.doc) : null;
  // A scene with something in it stays recoverable: its last edits are noted at once and its copy is written behind (New is
  // synchronous, as agents build right after it). While that is failing it is refused, unless its person let the scene go.
  if (toKeep() && !discard) {
    if (notKept && unsavedChanges.value && handedOver !== editVersion.value) throw new Error(`New didn't start: the open scene's changes can't be kept (${whyNotKept(notKept)}). ${insteadOf(notKept)}`);
    keepNote();
    void keepScene().catch(() => {});
  }
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = null;
  const left = leaving();
  stopFraming();
  viewports.value?.resetFlyPace();
  clear();
  model.load(notes ?? emptyDocument());
  keepOnly(new Set());
  fileName.value = "";
  left();
  fileNotice.value = "";
  fileVersion.value = editVersion.value;
  // A New before the views a reload kept were put back (an agent's first step) still puts them back: until they are, none are kept.
  if (pendingViews) void frameOpened();
}

/** Export: the scene as `.glb`, every stack evaluated, without the views' edge lines and helpers. */
/**
 * The scene's animation for glTF: each animated node's place, turn and scale baked a frame at a time over the time
 * segment (so Auto, Custom and the out-of-range types come across as they play here, which glTF's own interpolation
 * can't say), as tracks on the node's group in the exported copy. Settings' and modifiers' keys aren't glTF's to carry;
 * how many tracks were left out is returned.
 */
function bakedAnimation(root: THREE.Object3D): { clip: THREE.AnimationClip | null; leftOut: number } {
  const animation = model.doc.animation;
  if (!animation) return { clip: null, leftOut: 0 };
  const tracks = Object.values(animation.tracks);
  const placed = new Map<string, Partial<Record<"position" | "rotation" | "scale", (typeof tracks)[number]>>>();
  let leftOut = 0;
  for (const track of tracks) {
    const m = /^node:([^/]+)\/transform\/(position|rotation|scale)$/.exec(track.path);
    if (!m) {
      leftOut++;
      continue;
    }
    placed.set(m[1]!, { ...(placed.get(m[1]!) ?? {}), [m[2]!]: track });
  }
  if (!placed.size) return { clip: null, leftOut };
  // A node's group in the copy: the first object carrying its id (what it draws, under it, carries it too).
  const groups = new Map<string, THREE.Object3D>();
  root.traverse((o) => {
    const id = o.userData.studioId as string | undefined;
    if (id && placed.has(id) && !groups.has(id)) groups.set(id, o);
  });
  const frames: number[] = [];
  for (let t = animation.start; t <= animation.end; t++) frames.push(t);
  const times = frames.map((t) => (t - animation.start) / animation.fps);
  const out: THREE.KeyframeTrack[] = [];
  for (const [id, own] of placed) {
    const group = groups.get(id);
    const node = model.doc.nodes[id];
    if (!group || !node) continue;
    const bake = (which: "position" | "rotation" | "scale") => frames.flatMap((t) => (own[which] ? (playedAt(model.doc, own[which]!, t) as number[]) : node.transform[which]));
    if (own.position) out.push(new THREE.VectorKeyframeTrack(`${group.uuid}.position`, times, bake("position")));
    if (own.rotation) out.push(new THREE.QuaternionKeyframeTrack(`${group.uuid}.quaternion`, times, bake("rotation")));
    if (own.scale) out.push(new THREE.VectorKeyframeTrack(`${group.uuid}.scale`, times, bake("scale")));
  }
  return { clip: out.length ? new THREE.AnimationClip(baseName() || "Animation", -1, out) : null, leftOut };
}

export interface GlbOptions {
  /** The longest side an image is written at (the exporter scales larger ones down); none by default. */
  maxTextureSize?: number;
  /** "original" (the default): each image in its own file's type, a JPEG as a JPEG, else PNG. "jpeg": every image JPEG
   * but those whose transparency counts (a cut-out's or a see-through material's colour), for a web page's weight. */
  images?: "original" | "jpeg";
  /** Only these objects (ids) and what is linked below them; every shown object when left out. */
  nodes?: string[];
  /** Whether maps glTF can't hold (Code Maps, procedurals, MaterialX graphs) are drawn into images for the file; so unless false. */
  drawMaps?: boolean;
  /** How finely, in texels to a metre of the scene, and the longest side of an object's page (forGltf.ts has the usual ones). */
  texelsPerMetre?: number;
  largestPage?: number;
  signal?: AbortSignal;
  /** How far the maps' drawing is: pages done, of how many, and the object it is at. */
  progress?: (done: number, of: number, doing: string) => void;
}

/** A `.glb` made: its bytes, how many animated tracks it couldn't take, the pages drawn for it, and what it doesn't show as the views do. */
export interface GlbFile {
  bytes: Uint8Array;
  leftOut: number;
  pages: BakedPage[];
  notCarried: string[];
}

/**
 * The editor's working data on a geometry (`userData`), left out of an exported `.glb`: the exporter writes `userData` as
 * text, and a polygon edge list or a `.max` reader's whole mesh was up to four fifths of the file. The rest goes with the
 * file: what its author wrote there, and `vertexBaked` and `ownVertices`, which the views read when it is opened again
 * (without them they bake it a second time and split its faces).
 */
const GEOMETRY_NOTES = new Set([
  // open-formats: a stack's polygon count and edges, its errors, where Skin Wrap's points landed, and a .max file's mesh
  // (dropped as a file is read, but still in a .glb an earlier version exported).
  ...["modifiers", "modifierErrors", "skinWrap", "maxMesh"],
  // The views' Occlusion look (sceneView.ts), which also puts its values on the geometry as an attribute of this name.
  ...["bakedOcclusion", "bakedOcclusionFrom"],
]);

export async function glbFile(options: GlbOptions = {}): Promise<GlbFile> {
  // Placed scenes and graphs come from workers a while after the open: left out, the file would miss them without a word.
  await wholeScene(60_000, "nothing was exported");
  // And the images and shaders its materials wait for: an image still on its way went out as one grey pixel.
  const { compiling } = await materialsSettled(60_000);
  options.signal?.throwIfAborted();
  const drawnOn = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  // A placed scene's mesh, and a host app's, renders with its material's plain twin: what the views draw is still on the copy.
  const root = cloneAsRendered(sceneView.root, (copy, material) => drawnOn.set(copy, copy.userData.placedMaterial && !copy.userData.hostMaterial ? copy.material : material));
  // glTF is in metres: the scene's unit scaled to them.
  root.scale.setScalar(metresPerUnit(model.doc));
  root.updateMatrix();
  // What generators cooked stands in the world, under its node only in the views (its world matrix kept the identity,
  // which glTF's local matrices can't carry): exported at the root.
  const generated: THREE.Object3D[] = [];
  root.traverse((o) => o.userData.generated && generated.push(o));
  // A note's marks aren't the scene: their nodes go, not left as empty nodes ("Note 1 Draw 1") in the file.
  const marks: THREE.Object3D[] = [];
  root.traverse((o) => {
    const id = nodeIdOf(o);
    if (id && model.doc.nodes[id]?.note) marks.push(o);
  });
  for (const m of marks) m.removeFromParent();
  // Only the objects asked for, and what is linked below them.
  let only: Set<string> | null = null;
  if (options.nodes?.length) {
    only = new Set(options.nodes);
    for (let grew = true; grew; ) {
      grew = false;
      for (const n of Object.values(model.doc.nodes)) if (n.parent && only.has(n.parent) && !only.has(n.id)) (only.add(n.id), (grew = true));
    }
  }
  const outside = (o: THREE.Object3D) => {
    const id = nodeIdOf(o);
    return !!only && !!id && !only.has(id);
  };
  for (const g of generated) {
    // Hidden where it hangs (its node hidden, or a parent of it), or not among the objects asked for: left out, before it
    // is moved to the root and its node's hiding is lost (a room's hidden placed scenes went into its .glb, 62 MB).
    let hidden = false;
    for (let p: THREE.Object3D | null = g; p && p !== root; p = p.parent) if (!p.visible) hidden = true;
    if (hidden || outside(g)) {
      g.removeFromParent();
      continue;
    }
    g.removeFromParent();
    g.matrix.identity();
    g.matrixAutoUpdate = true;
    g.matrixWorldAutoUpdate = true;
    root.add(g);
  }
  const drop: THREE.Object3D[] = [];
  root.traverse((o) => {
    // Edges are the views' drawing, not the model (Display as Box moves them to the render-only
    // layer); hidden nodes stay out, as Max's export does.
    if (o instanceof THREE.LineSegments && !o.layers.isEnabled(LAYER.content)) drop.push(o);
    // A graph's packed copies have theirs as a mesh drawn in wire, which the exporter writes as lines.
    else if (o instanceof THREE.InstancedMesh && (o.material as THREE.MeshBasicMaterial).wireframe) drop.push(o);
    // Shapes (a Loft's profile and path, a Line) are drawn as lines; Max's export leaves a spline out unless it renders
    // as a mesh, and a .glb's line primitives drew as stray wires.
    else if (o instanceof THREE.Line) drop.push(o);
    // Light icons and the views' preview lights aren't the model (glTF's punctual lights are later).
    else if (!o.visible || o.userData.helper) drop.push(o);
    else if ((o instanceof THREE.Mesh || o instanceof THREE.Line) && outside(o)) drop.push(o);
  });
  for (const o of drop) o.removeFromParent();
  const { clip, leftOut } = bakedAnimation(root);
  // With animation the file has every place as a position, a turn and a scale: read from these, which a mesh stood by its
  // matrix alone (a placed scene's) hasn't set, and it landed at the origin.
  root.traverse((o) => void (clip && !o.matrixAutoUpdate && o.matrix.decompose(o.position, o.quaternion, o.scale)));
  // What the views draw that glTF can't hold, drawn into images on this copy. Read now, at once: the scene may be edited
  // while the images are drawn, and the file is the scene as it was when asked for.
  root.updateMatrixWorld(true);
  const lightMapped = new Map<THREE.Mesh, NodeBake>();
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    meshes.push(o);
    const id = nodeIdOf(o);
    const bake = id ? model.doc.nodes[id]?.bake : undefined;
    if (bake?.lightMap && o.geometry.getAttribute(`uv${bake.channel - 1}`)) lightMapped.set(o, bake);
  });
  const nameOf = (o: THREE.Object3D) => model.doc.nodes[nodeIdOf(o) ?? ""]?.name || o.name || "an object with no name";
  // A host app's own look (a game's wind, its shaders) is the app's: the file has the plain material the app gives for renders.
  const hosted = new Set(meshes.filter((o) => o.userData.hostMaterial).map(nameOf));
  const moving = new Set(clip?.tracks.map((t) => t.name.split(".")[0]!));
  const moves = (mesh: THREE.Object3D) => {
    for (let o: THREE.Object3D | null = mesh; o; o = o.parent) if (moving.has(o.uuid)) return true;
    return false;
  };
  const plan = planFor(meshes, { drawnOn: (mesh) => drawnOn.get(mesh) ?? mesh.material, nameOf, moves, bakes: options.drawMaps !== false });
  if (compiling) plan.notCarried.push(`${compiling === 1 ? "A material" : `${compiling} materials`} of the scene still being compiled after a minute: drawn as the views show ${compiling === 1 ? "it" : "them"} meanwhile. Export again in a moment.`);
  if (hosted.size) plan.notCarried.push(`${[...hosted].join(", ")}: drawn in the views by ${hosted.size === 1 ? "its" : "their"} host app's own material, which stays the app's: exported in the plain one the app gives.`);
  const renderer = viewports.value?.renderer;
  if (plan.parts.length && !renderer) throw new Error("The views aren't up yet, and they draw the maps a .glb can't hold. Ask again in a moment, or export without drawing them.");
  const pages = renderer ? await drawPages(plan, renderer, root, { texelsPerMetre: options.texelsPerMetre, largestPage: options.largestPage, jpeg: options.images === "jpeg", signal: options.signal, progress: options.progress }) : [];
  holdRelief(meshes);
  // One-sided, as before the views began drawing back faces (Max's views draw them; the materials
  // don't ask for it).
  // And mapped as glTF maps: an image's top row at v = 0, where three's is at v = 1 (GLTFExporter keeps three's UVs and
  // turns the images over instead, which only its own images survive: artwork another app lays on a material by name
  // (on `_front`, say) came out upside down). So every UV set is turned over, and
  // each texture with it: its image written as it is, its turn and offset mirrored, so it sits where it sat. glTF's
  // texture transform has no centre to turn about (the exporter writes offset, turn and scale alone, and a texture
  // tiled or turned about its middle, as every one of the studio's is, landed up to 0.7 of a tile off), so the centre
  // is folded into the offset.
  const exported = new Map<THREE.Material, THREE.Material>();
  const textures = new Map<THREE.Texture, THREE.Texture>();
  const over = new THREE.Matrix3().set(1, 0, 0, 0, -1, 1, 0, 0, 1);
  const asGltf = (t: THREE.Texture) => {
    let out = textures.get(t);
    if (!out) {
      out = t.clone();
      out.flipY = !t.flipY;
      const turn = -t.rotation;
      const c = Math.cos(turn);
      const k = Math.sin(turn);
      const cx = t.center.x;
      const cy = 1 - t.center.y;
      out.rotation = turn;
      // three's own matrix (Matrix3.setUvTransform) with the centre taken to 0, 0.
      out.offset.set(-t.repeat.x * (c * cx + k * cy) + cx + t.offset.x, -t.repeat.y * (-k * cx + c * cy) + cy - t.offset.y);
      out.center.set(0, 0);
      // Turned, by the matrix the views draw it with: glTF turns after it scales, three's settings before.
      const turned = t.rotation ? gltfPlaceOf(uvMatrixOf(t).clone().premultiply(over).multiply(over)) : null;
      if (turned) {
        out.offset.fromArray(turned.offset);
        out.rotation = turned.rotation;
        out.repeat.fromArray(turned.scale);
      }
      textures.set(t, out);
    }
    return out;
  };
  const asRendered = (m: THREE.Material) => {
    let out = exported.get(m);
    if (!out) {
      const maps = Object.entries(m).filter((entry): entry is [string, THREE.Texture] => entry[1] instanceof THREE.Texture);
      // A material that emits nothing says so in glTF's own terms: three's is a white emission at intensity 0, written
      // as emissiveFactor 1 with an extension turning it off, which glows white in a reader without the extension.
      const lit = m as THREE.MeshStandardMaterial;
      const unlit = lit.emissive instanceof THREE.Color && lit.emissiveIntensity === 0 && lit.emissive.getHex() !== 0;
      // And a bump amount with no bump map is no setting of glTF's (three writes EXT_materials_bump for it).
      const flat = !lit.bumpMap && typeof lit.bumpScale === "number" && lit.bumpScale !== 1;
      out = m.side === THREE.DoubleSide || maps.length || unlit || flat ? m.clone() : m;
      if (flat) (out as THREE.MeshStandardMaterial).bumpScale = 1;
      if (out.side === THREE.DoubleSide) out.side = THREE.FrontSide;
      if (unlit) Object.assign(out as THREE.MeshStandardMaterial, { emissive: new THREE.Color(0), emissiveIntensity: 1 });
      for (const [key, map] of maps) {
        let t = asGltf(map);
        if (key !== "alphaMap" && !gltfPlaceOf(uvMatrixOf(map))) {
          const said = `${m.name || "A material with no name"}: its ${key === "map" ? "colour" : key.replace(/Map$/, "").replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)} image is turned and tiled unequally, which glTF can't place: exported lying askew.`;
          if (!plan.notCarried.includes(said)) plan.notCarried.push(said);
        }
        // JPEG on request, but where the image's alpha is the material's: a cut-out, a see-through colour.
        const seeThrough = key === "alphaMap" || (key === "map" && (m.transparent || m.alphaTest > 0));
        if (options.images === "jpeg" && !seeThrough && t.userData.mimeType !== "image/jpeg") {
          t = t.clone();
          t.userData = { ...t.userData, mimeType: "image/jpeg" };
        }
        (out as unknown as Record<string, THREE.Texture>)[key] = t;
      }
      // A normal map's green follows its image's up. The exporter turns green over for a mesh without tangents,
      // taking the image to be turned over too, which it no longer is: a negative y tells it to leave green alone.
      const bumped = out as THREE.MeshPhysicalMaterial;
      if (bumped.normalMap && bumped.normalScale) bumped.normalScale = bumped.normalScale.clone().setY(-bumped.normalScale.y);
      if (bumped.clearcoatNormalMap && bumped.clearcoatNormalScale) bumped.clearcoatNormalScale = bumped.clearcoatNormalScale.clone().setY(-bumped.clearcoatNormalScale.y);
      exported.set(m, out);
    }
    return out;
  };
  // On a mesh with tangents the exporter turns green over for a negative y alone: there it keeps the material's own.
  const onTangents = new Map<THREE.Material, THREE.Material>();
  const forTangents = (m: THREE.Material) => {
    if (!(m as THREE.MeshStandardMaterial).normalMap) return m;
    let out = onTangents.get(m);
    if (!out) {
      onTangents.set(m, (out = m.clone()));
      (out as THREE.MeshStandardMaterial).normalScale.y *= -1;
    }
    return out;
  };
  const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const forGltf = (g: THREE.BufferGeometry) => {
    let out = geometries.get(g);
    if (!out) {
      const sets = Object.keys(g.attributes).filter((name) => /^uv[0-9]*$/.test(name));
      out = g;
      if (sets.length || Object.keys(g.userData).some((key) => GEOMETRY_NOTES.has(key))) {
        // The geometry's own buffers, but for the UV sets: a heavy scene isn't copied whole to be exported.
        out = new THREE.BufferGeometry();
        out.name = g.name;
        out.setIndex(g.index);
        for (const [name, attribute] of Object.entries(g.attributes)) if (!GEOMETRY_NOTES.has(name)) out.setAttribute(name, attribute);
        for (const group of g.groups) out.addGroup(group.start, group.count, group.materialIndex);
        out.morphAttributes = g.morphAttributes;
        out.morphTargetsRelative = g.morphTargetsRelative;
        out.userData = Object.fromEntries(Object.entries(g.userData).filter(([key]) => !GEOMETRY_NOTES.has(key)));
        for (const name of sets) {
          const uv = g.getAttribute(name).clone();
          for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
          out.setAttribute(name, uv);
        }
      }
      geometries.set(g, out);
    }
    return out;
  };
  // Baked nodes' lightmaps: each baked mesh its own material copy naming its node's bake, which the
  // exporter's plugin below writes as the studio's lightmap extension.
  const drawable = new Map<THREE.Material, THREE.Material>();
  const bakes = new Map<string, { texture: THREE.Texture; scale: number } | null>();
  const bakedCopies = new Map<string, THREE.Material>();
  const withBake = (m: THREE.Material, bake: NodeBake) => {
    const key = `${m.uuid}/${bake.lightMap}`;
    let out = bakedCopies.get(key);
    if (!out) {
      out = m.clone();
      out.userData = { ...m.userData, studioLightMap: bake };
      bakedCopies.set(key, out);
    }
    return out;
  };
  // Glass a volume deep: glTF's thickness is the object's, in its own space (KHR_materials_volume), where three's material
  // carries one value for every object it is on (1 unit by default, so a 5 mm pane exported as a metre of glass, and
  // three.js refracted through it). Each such mesh takes its own: its box's thinnest side.
  const thick = new Map<string, THREE.Material>();
  const withThickness = (m: THREE.Material, g: THREE.BufferGeometry) => {
    const p = m as THREE.MeshPhysicalMaterial;
    if (!(p.transmission > 0 && p.thickness > 0)) return m;
    g.computeBoundingBox();
    const size = g.boundingBox!.getSize(new THREE.Vector3());
    const depth = Math.min(size.x, size.y, size.z);
    const key = `${m.uuid}/${depth}`;
    let out = thick.get(key);
    if (!out) {
      out = m.clone();
      (out as THREE.MeshPhysicalMaterial).thickness = depth;
      thick.set(key, out);
    }
    return out;
  };
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.material = Array.isArray(o.material) ? o.material.map(asRendered) : asRendered(o.material);
      if (o.geometry.hasAttribute("tangent")) o.material = Array.isArray(o.material) ? o.material.map(forTangents) : forTangents(o.material);
      o.material = Array.isArray(o.material) ? o.material.map((m) => withThickness(m, o.geometry)) : withThickness(o.material, o.geometry);
      const bake = lightMapped.get(o);
      if (bake?.lightMap) {
        bakes.set(bake.lightMap, null);
        o.material = Array.isArray(o.material) ? o.material.map((m) => withBake(m, bake)) : withBake(o.material, bake);
      }
      o.material = Array.isArray(o.material) ? o.material.map((m) => withDrawableMaps(m, drawable)) : withDrawableMaps(o.material, drawable);
      o.geometry = forGltf(o.geometry);
    }
  });
  for (const key of bakes.keys()) bakes.set(key, await lightMapForGltf(key));
  const exporter = new GLTFExporter();
  // The studio's lightmap extension: the image, the UV set it reads, and the factor its 8-bit values are times (the
  // brightest texel, in lux), with the bake's intensity and exposure. Not required: a reader without it draws the model
  // as it would without the bake.
  exporter.register((writer) => ({
    async writeMaterialAsync(material: THREE.Material, materialDef: { extensions?: Record<string, unknown> }) {
      const bake = material.userData.studioLightMap as NodeBake | undefined;
      const image = bake?.lightMap && bakes.get(bake.lightMap);
      if (!bake || !image) return;
      const index = await (writer as unknown as { processTextureAsync(t: THREE.Texture): Promise<number> }).processTextureAsync(image.texture);
      materialDef.extensions = { ...materialDef.extensions, [LIGHTMAP_EXTENSION]: { lightMapTexture: { index, texCoord: bake.channel - 1 }, scale: image.scale, intensity: bake.intensity ?? 1, exposure: bake.exposure ?? 0, light: bake.light } };
      (writer as unknown as { extensionsUsed: Record<string, boolean> }).extensionsUsed[LIGHTMAP_EXTENSION] = true;
    },
  }) as never);
  const result = await exporter.parseAsync(root, { binary: true, ...(clip && { animations: [clip] }), ...(options.maxTextureSize && { maxTextureSize: options.maxTextureSize }) });
  options.signal?.throwIfAborted();
  return { bytes: new Uint8Array(result as ArrayBuffer), leftOut, pages, notCarried: plan.notCarried };
}

// Autosave, in the browser's own storage (the origin private file system), three seconds after an edit and at the latest 25
// seconds after the first one not kept yet, however busy the person is (keeping.ts, keepIn). Not in a shared scene: the
// room keeps that.
//
// One autosave a tab, as a scene belongs to its window in Max and Autoback is a net to recover from (tabs
// after a while showed the same model: one shared autosave let the last tab to save win, and a
// reload brought back another tab's scene, which wiped an agent's work mid-run). Each tab is a session: its id kept for
// the tab (sessionStorage, which a reload keeps and another tab doesn't share), its scene in sessions/<id>.3js with a
// line about it in <id>.json, a note of the edits since in localStorage, and a lock held while the tab is open (Web Locks),
// so other tabs know it is live.
// A session is one scene's: New, Open and a link take the tab to a new one, and recovering a scene takes it to that scene's.
// Opening: this tab's own session if it has one (a reload, or a tab the browser reopens); a duplicated tab (the same id,
// its lock held by the original) starts from a copy under a new id; a new tab starts empty (a scene
// belongs to its tab; a new tab taking up a closed one's scene surprised). The copy is a net, not a save: a scene saved to
// a file is the file, and Save writes it; nothing writes into it by itself (Max's Autoback never touches the .max). File >
// Recover Scene lists only what would otherwise be lost: scenes with changes no file holds, from tabs no longer open (or
// this tab's before a New or an Open), the 12 most recent; a session no tab holds is kept a week (keeping.ts, letGo).
const LEGACY_AUTOSAVE = "autosave.3js";
const SESSIONS = "sessions";
const SESSION_KEY = "3js-studio:session";
const LOCK = "3js-studio:session:";
let sessionId = "";
/** The scene's version its session's copy holds; -1 when it holds none. */
let savedVersion = 0;
/** The scene's version when last saved to or opened from a .3js file; -1 when no file holds it. */
const fileVersion = ref(-1);
/** The scene has changes no file holds (the dot by its name in the top bar). */
export const unsavedChanges = computed(() => editVersion.value !== fileVersion.value && holdsWork(model.doc));
/** Set by the multiplayer client: a shared scene isn't autosaved here. */
export const autosavePaused = ref(false);
/** Why the scene isn't being kept and what to do, from an autosave that failed until one lands. */
const trouble = ref("");
/** The error itself. */
let notKept: unknown = null;
/** Said in the status bar for as long as it lasts. */
export const autosaveTrouble = computed(() => (autosavePaused.value ? "" : trouble.value));

async function storageDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await navigator.storage.getDirectory();
  } catch {
    return null;
  }
}

async function sessionsDir(): Promise<FileSystemDirectoryHandle | null> {
  const root = await storageDir();
  try {
    return root ? await root.getDirectoryHandle(SESSIONS, { create: true }) : null;
  } catch {
    return null;
  }
}

/** The sessions open in a tab now: their locks are held. */
async function liveSessions(): Promise<Set<string>> {
  try {
    const held = (await navigator.locks.query()).held ?? [];
    return new Set(held.map((l) => l.name ?? "").filter((n) => n.startsWith(LOCK)).map((n) => n.slice(LOCK.length)));
  } catch {
    return new Set();
  }
}

/** Lets a session's lock go; done once another may take it. */
type Release = () => Promise<unknown>;
/** Takes a session's lock and answers what lets it go again; null when another tab holds it. */
export function takeLock(id: string): Promise<Release | null> {
  if (!navigator.locks) return Promise.resolve(() => Promise.resolve());
  return new Promise((taken) => {
    const held: Promise<unknown> = navigator.locks.request(LOCK + id, { ifAvailable: true }, (lock) => {
      if (!lock) return void taken(null);
      return new Promise<void>((release) => taken(() => (release(), held)));
    });
  });
}
/** Lets go of the lock this tab holds, when it moves to another session. */
let releaseLock: Release | null = null;
/** The session this tab left last is let go: once its copies have landed, or it would be recovered from an older one. */
let lettingGo: Promise<unknown> = Promise.resolve();

/** This tab is on a session from now on, whose lock it has taken. */
function moveTo(id: string, release: Release | null): void {
  const before = releaseLock;
  lettingGo = Promise.all([lettingGo, landing.then(() => before?.())]);
  releaseLock = release;
  sessionId = id;
  leftClean.delete(id);
  try {
    sessionStorage.setItem(SESSION_KEY, id);
  } catch {
    // No session storage: a new session each load.
  }
}

/** This tab moves to a new session: at once, as an agent builds right after its New. */
function startSession(): void {
  const id = newSessionId();
  moveTo(id, null);
  void takeLock(id).then((release) => (sessionId === id ? void (releaseLock = release) : void release?.()));
  savedVersion = -1;
  stamp = 0;
  copied = noted = false;
}

/** Sessions this tab left that a file holds whole: nothing to recover. */
const leftClean = new Set<string>();
/** Lets those go, but for one another tab has recovered since. */
async function forgetLeftClean(): Promise<void> {
  const ids = [...leftClean];
  leftClean.clear();
  await lettingGo;
  for (const id of ids) {
    const release = await takeLock(id);
    if (!release) continue;
    await forgetSession(id);
    void release();
  }
}
/**
 * What is open is about to be replaced by another scene: looked at now, acted on by the function answered, once it has been. The scene replaced keeps its session, as last kept, for Recover;
 * the copy of one a file holds whole goes once the next scene has one.
 */
function leaving(): () => void {
  const id = sessionId;
  const clean = !unsavedChanges.value && !heldByRestore;
  const had = copied || heldByRestore || holdsWork(model.doc);
  return () => {
    heldByRestore = false;
    if (!id || had) {
      if (id && clean) leftClean.add(id);
      startSession();
    } else forgetNote(id);
    // Save asks where after another scene has opened: never back over the file of the one before.
    handle = null;
    void keepHandle();
  };
}

/** What this browser itself keeps, by session: each one's line. */
async function linesHere(live: ReadonlySet<string>): Promise<Map<string, SceneLine>> {
  const dir = await sessionsDir();
  const lines = new Map<string, SceneLine>();
  const copies = new Map<string, FileSystemFileHandle>();
  if (dir)
    for await (const [name, entry] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (entry.kind !== "file") continue;
      if (name.endsWith(".3js")) copies.set(name.slice(0, -4), entry as FileSystemFileHandle);
      if (!name.endsWith(".json")) continue;
      try {
        lines.set(name.slice(0, -5), JSON.parse(await (await (entry as FileSystemFileHandle).getFile()).text()) as SceneLine);
      } catch {
        // Not read: its scene is listed by its copy, below.
      }
    }
  // A copy whose line was never written (the tab went between the two): told by what it holds.
  for (const [id, entry] of copies) if (!lines.has(id) && !live.has(id)) lines.set(id, await lineOfCopy(entry));
  return lines;
}

/** Where a session's latest copy is: this browser, the project's folder, or (dev) the disk. */
interface Latest {
  line: SceneLine;
  from: "here" | "folder" | "disk";
}
/** How long a list waits for the project's folder; past it, what the folder has isn't listed. */
const LIST_MS = 3000;
/** Every session's latest copy, wherever it is: the later of them, by a time that only grows in a session (nextStamp). And whether the project's folder didn't answer. */
async function latest(live: ReadonlySet<string>, ms = LIST_MS): Promise<{ all: Map<string, Latest>; folderSilent: boolean }> {
  let folderSilent = false;
  const asked = within(ms, backedScenes()).catch(() => ((folderSilent = true), []));
  const [here, disk, folder] = await Promise.all([linesHere(live), diskSessions(), asked]);
  // The browser couldn't keep that one's last: it is asked of the folder, though that isn't open now.
  const all = new Map<string, Latest>([...here].map(([id, line]) => [id, { line, from: onlyThere(id) ? "folder" : "here" }]));
  for (const [from, lines] of [["disk", disk], ["folder", folder]] as const)
    for (const { id, ...line } of lines) {
      const other = all.get(id);
      // Opened here already, in a session of its own, and as it was then.
      if (!other && tookIt(id) === line.savedAt) continue;
      if (!other || (line.savedAt ?? 0) > (other.line.savedAt ?? 0)) all.set(id, { line, from: onlyThere(id) ? "folder" : from });
    }
  return { all, folderSilent };
}

/** Kept scenes, newest first, and whether the project's folder didn't answer, so that what only it has isn't among them. */
interface Kept {
  sessions: SessionInfo[];
  folderSilent: boolean;
}
export async function listKept(): Promise<Kept> {
  await lettingGo;
  const live = await liveSessions();
  const { all, folderSilent } = await latest(live);
  return { sessions: listed(new Map([...all].map(([id, { line }]) => [id, line])), notes(), live, sessionId), folderSilent };
}
export const listSessions = async (): Promise<SessionInfo[]> => (await listKept()).sessions;
/** Said for `folderSilent`, to a person and to an agent. */
export const FOLDER_SILENT = "The project's folder didn't answer, so its copies aren't listed.";

// A copy of another browser's, opened here, goes on in a session of its own: were it the same one, each browser would let go the
// other's copies. What it was opened from stays where it is, and isn't offered here again unless it has changed since.
const TOOK = "3js-studio:opened-copy:";
function tookIt(id: string): number | null {
  try {
    return Number(localStorage.getItem(TOOK + id)) || null;
  } catch {
    return null;
  }
}
function took(id: string, savedAt = 0): void {
  try {
    localStorage.setItem(TOOK + id, String(savedAt));
  } catch {
    // No localStorage: it is offered again.
  }
}

async function lineOfCopy(entry: FileSystemFileHandle): Promise<SceneLine> {
  try {
    const file = await entry.getFile();
    // A first copy cut short (readSession): its note says what there is.
    if (!file.size) return { objects: 0, savedAt: 0 };
    const files = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (f) => f.name === "scene.json" || f.name === "manifest.json" });
    const { name } = JSON.parse(strFromU8(files["manifest.json"]!)) as Partial<Manifest>;
    return { name: name?.replace(SCENE_FILE, ""), savedAt: file.lastModified, ...described(JSON.parse(strFromU8(files["scene.json"]!)) as SceneDocument, NOTES_LAYER) };
  } catch {
    // Damaged: listed all the same, to be tried.
    return { objects: 1 };
  }
}

/** The copy of a session this browser has; null when there is none. One that is there and can't be read throws. */
async function readHere(id: string): Promise<Uint8Array | null> {
  if (onlyThere(id)) return readOnlyThere(id);
  const dir = await sessionsDir();
  try {
    if (dir) {
      const bytes = await (await (await dir.getFileHandle(`${id}.3js`)).getFile()).arrayBuffer();
      // Empty: the page went as its first copy was being written. Its note, if it left one, makes the scene.
      return bytes.byteLength ? new Uint8Array(bytes) : null;
    }
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    // Not in this browser: on disk, perhaps.
  }
  return readDisk(id);
}
async function readDisk(id: string): Promise<Uint8Array | null> {
  if (!import.meta.env.DEV || !/^[a-z0-9-]+$/.test(id)) return null;
  // Asked of the list first: a fetch of one that isn't there is a 404 in the console, which reads as a fault.
  if (!(await diskSessions()).some((s) => s.id === id)) return null;
  try {
    const response = await fetch(`/@sessions/${id}.3js`);
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** What Recover offers: scenes with changes no file holds, in no open tab. */
export async function recoverable(): Promise<Kept> {
  const { sessions, folderSilent } = await listKept();
  return { sessions: offered(sessions), folderSilent };
}

/** Lets go of the sessions no tab holds that are old enough (keeping.ts, letGo), and of notes no session is left for. */
async function pruneSessions(): Promise<void> {
  if (!(await sessionsDir())) return;
  // Its own alone: what a project's folder has is no measure of what this browser may drop.
  await lettingGo;
  const live = await liveSessions();
  const sessions = listed(await linesHere(live), notes(), live, sessionId);
  // One whose latest only a folder has is older here than it is: the date says nothing, and its copies there would go with it.
  const drop = letGo(sessions, Date.now()).filter((s) => !onlyThere(s.id));
  for (const s of drop) await forgetSession(s.id);
  const kept = new Set(sessions.filter((s) => !drop.includes(s)).map((s) => s.id).concat(sessionId));
  // One made over a copy this browser no longer has: a folder may still have that.
  for (const [id, { ground, savedAt = 0 }] of notes()) if (!kept.has(id) && !onlyThere(id) && !(ground === "copy" && savedAt > Date.now() - KEEP_MS)) forgetNote(id);
}

/** A session let go: its copy, its line, its note, and which file it was saved to. */
async function forgetSession(id: string): Promise<void> {
  const dir = await sessionsDir();
  for (const ext of [".3js", ".json"])
    try {
      await dir?.removeEntry(id + ext);
    } catch {
      // Already gone.
    }
  forgetNote(id);
  letGoInFolders(id);
  await handleStore<unknown>("readwrite", (store) => store.delete(id) as IDBRequest<unknown>);
}

/** Writes a session's copy, then its line (with no bytes, the line alone). */
async function writeSession(id: string, bytes: Uint8Array | null, line: SceneLine): Promise<void> {
  const sessions = await sessionsDir();
  if (!sessions) throw new NotKept(NO_STORAGE);
  const write = async (name: string, data: Uint8Array | string) => {
    const writable = await (await sessions.getFileHandle(name, { create: true })).createWritable();
    await writable.write(typeof data === "string" ? data : data.slice().buffer);
    await writable.close();
    await toDisk(name, data);
  };
  if (bytes) await write(`${id}.3js`, bytes);
  await write(`${id}.json`, JSON.stringify(line));
}

/** Whether this browser has a session's copy of a time or later. */
async function keptHere(id: string, since = 0): Promise<boolean> {
  try {
    const line = await (await (await sessionsDir())!.getFileHandle(`${id}.json`)).getFile();
    return ((JSON.parse(await line.text()) as SceneLine).savedAt ?? 0) >= since;
  } catch {
    return false;
  }
}

/** How long a project's folder may take over a copy only it can hold (a drive gone to sleep, or unplugged). */
const FOLDER_MS = 30_000;
/**
 * Keeps a session's copy: in this browser's storage, and in the folder of the project it was made in. The folder is written behind,
 * and what goes wrong there isn't said, unless the browser couldn't keep it: then the folder's is the copy, and only when that
 * fails too is the scene not kept.
 */
async function keepCopy(id: string, bytes: Uint8Array, line: SceneLine, project: Project | null, back = true): Promise<void> {
  try {
    await writeSession(id, bytes, line);
  } catch (error) {
    if (!project) throw error;
    return backUpOnly(project, id, bytes, line, FOLDER_MS, () => keptHere(id, line.savedAt)).catch(() => {
      throw error;
    });
  }
  hereAgain(id);
  if (project && back) void backUp(project, id, bytes, line).catch(() => {});
}
/** What is said of a session whose scene is kept already, in both. */
async function sayOfCopy(id: string, line: SceneLine): Promise<void> {
  const project = folderProject();
  if (project) void sayOfBack(project, id, line).catch(() => {});
  if (!onlyThere(id)) await writeSession(id, null, line);
}

/**
 * Which session this tab is: its own after a reload, a new one when duplicated, else a new one. Answers the session
 * whose scene the tab starts with, if any.
 */
async function claimSession(): Promise<string | null> {
  let own: string | null = null;
  try {
    own = sessionStorage.getItem(SESSION_KEY);
  } catch {
    // No session storage: a new session each load.
  }
  // A reload asks for its own lock while the page before may not have let it go yet: asked again for about a second
  // before the tab is taken for a duplicate (which would give a reload a new session, losing its file and its scene's
  // saved state).
  for (let k = 0; own && k < 5; k++) {
    const release = await takeLock(own);
    if (release) {
      moveTo(own, release);
      return own;
    }
    if (k < 4) await new Promise((r) => setTimeout(r, 250));
  }
  startSession();
  // A duplicated tab: the original holds the id; this one starts from a copy that saves on its own.
  if (own) return own;
  // The one autosave every tab shared before sessions: taken up once, as this tab's session.
  try {
    const root = (await storageDir())!;
    const legacy = await (await root.getFileHandle(LEGACY_AUTOSAVE)).getFile();
    await writeSession(sessionId, new Uint8Array(await legacy.arrayBuffer()), { name: "Untitled", savedAt: Date.now(), objects: 1, sample: [], unsaved: true });
    await root.removeEntry(LEGACY_AUTOSAVE);
    return sessionId;
  } catch {
    return null;
  }
}

// The edits since the last autosave, so a reload or a closed tab never loses them. The autosave packs the whole scene
// (2 s for a 44 MB one, on the page's thread), so it waits after an edit, and up to a minute while a drag or a render
// goes on, whose frames that packing would stall; a reload in that wait lost the edits. Each edit is noted here as the
// paths it wrote, in memory (a drag noted once), and when the page is hidden or goes (pagehide, visibilitychange: a
// reload, a closed tab, another app) the note is written to localStorage at once, synchronously, which finishes where
// an asynchronous write wouldn't. The tab's next load (Recover, for a closed tab) applies it over the autosave, in order:
// what the autosave already had is written again to the same values. It goes only once an autosave holding it has landed.
// An image added in that wait comes back named but without its bytes, which only the autosave carries.
const NOTE = "3js-studio:unsaved-edits:";
/** What is said of a note (NoteLine), beside it: the note itself stays the bare list it was before these. */
const NOTE_LINE = "3js-studio:unsaved-about:";
let edits: Edit[] = [];
/** What the edits were made over. */
let ground: Ground = "empty";
/** Scenes loaded so far: a copy that lands after another scene took its place says nothing of that one. */
let loads = 0;
/** This session has a copy, and a note, in the browser's storage. */
let copied = false;
let noted = false;
/** The tab's session and its scene are known: until then a note there is the page's before this one, left alone. */
let settled = false;
model.onChange((changes, cause) => {
  if (cause === "animate") return;
  if (cause === "load") {
    loads++;
    firstEdit = 0;
    edits = [];
    // Notes an agent's New carried over don't count: what is built right after is made again without them.
    ground = holdsWork({ ...model.doc, notes: undefined }) ? "other" : "empty";
    return;
  }
  if (autosavePaused.value) return;
  // The first edit after a scene that couldn't be read back: what is made from here is another scene.
  if (heldByRestore) leaving()();
  noteChanges(edits, changes, cause === "undo", editVersion.value);
});

/** The note of unsaved edits written for this session, at once (localStorage is synchronous), or removed when there are none. */
function keepNote(): void {
  if (!settled || !sessionId || autosavePaused.value || heldByRestore) return;
  if (!edits.length) {
    if (noted) forgetNote(sessionId);
    noted = false;
    return;
  }
  // Set before it is written: a note left behind would put old edits over a later copy.
  noted = true;
  writeNote(sessionId, JSON.stringify(edits.map(({ path, value }) => ({ path, value }))), JSON.stringify({ ...sessionLine(), ground } satisfies NoteLine));
}
/**
 * A note and what is said of it, both or neither. The one before goes first: it isn't left under the new one's date, which would put
 * its edits over a later copy. When the new one doesn't fit, the one before comes back with its own date, as it is better than none.
 */
function writeNote(id: string, note: string, line: string): void {
  try {
    const before = [localStorage.getItem(NOTE + id), localStorage.getItem(NOTE_LINE + id)] as const;
    const put = (n: string, l: string) => (forgetNote(id), localStorage.setItem(NOTE_LINE + id, l), localStorage.setItem(NOTE + id, n));
    try {
      put(note, line);
    } catch {
      // Too large for localStorage: the autosave alone, and what was noted before.
      forgetNote(id);
      if (before[0] !== null && before[1] !== null) put(before[0], before[1]);
    }
  } catch {
    // No localStorage.
  }
}
function forgetNote(id: string): void {
  try {
    localStorage.removeItem(NOTE + id);
    localStorage.removeItem(NOTE_LINE + id);
  } catch {
    // No localStorage.
  }
}
/** A session this tab has left has a copy, as of `takenAt`: its note goes only if that holds it, or stays as made over the copy. */
function noteAfterCopy(id: string, takenAt: number): void {
  try {
    const line = JSON.parse(localStorage.getItem(NOTE_LINE + id) ?? "{}") as NoteLine;
    if ((line.savedAt ?? 0) <= takenAt) forgetNote(id);
    else if (line.ground === "other") localStorage.setItem(NOTE_LINE + id, JSON.stringify({ ...line, ground: "copy" } satisfies NoteLine));
  } catch {
    // No localStorage.
  }
}
// Back in view, the note stays: the next autosave that lands takes it away.
addEventListener("pagehide", keepNote);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && keepNote());

// 3js Studio in its own window (program/window.ts) opens where it was closed: a closed tab's scene is in Recover, as others are open
// beside it, but an application closed and opened again, or updated, has the scene that was in it.
const LAST = "3js-studio:last-window";
interface LastWindow {
  /** The session of its scene; "" where it was empty. */
  id: string;
  at: number;
}
function lastWindow(): LastWindow {
  try {
    return (JSON.parse(localStorage.getItem(LAST) ?? "null") as LastWindow | null) ?? { id: "", at: 0 };
  } catch {
    return { id: "", at: 0 };
  }
}
/** The sessions this window has been named for there: once it is closed with an empty scene, none of them comes back by itself. */
const named = new Set<string>();
if (inWindow) {
  const note = () => {
    // Closed before its scene was back, it leaves what the one before it left
    if (!settled) return;
    const put = (id: string) => localStorage.setItem(LAST, JSON.stringify({ id, at: Date.now() } satisfies LastWindow));
    if (Object.keys(model.doc.nodes).length) put((named.add(sessionId), sessionId));
    else if (had && (named.has(lastWindow().id) || !lastWindow().id)) put("");
  };
  // One that never had anything in it says nothing: the other window's scene is what it would write over
  let had = false;
  model.onChange(() => (had ||= Object.keys(model.doc.nodes).length > 0));
  addEventListener("pagehide", note);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && note());
}
/** Takes up the session of the window closed last, for one that opens with none of its own. */
async function claimLast(own: string | null): Promise<string | null> {
  if (!inWindow) return own;
  let { id: last, at } = lastWindow();
  if (!own) {
    // A copy kept after that was noted is of a window that went with no word: the power gone, the browser fallen over
    for (const [id, { savedAt }] of await linesHere(new Set())) if (id !== sessionId && (savedAt ?? 0) > at) [last, at] = [id, savedAt!];
  }
  if (own ?? last) named.add((own ?? last)!);
  const release = !own && last ? await takeLock(last) : null;
  if (!release) return own;
  moveTo(last, release);
  return last;
}

/** The notes in this browser, by session, each with what is said of it. */
function notes(): Map<string, NoteLine> {
  const out = new Map<string, NoteLine>();
  let keys: string[] = [];
  try {
    keys = Object.keys(localStorage).filter((key) => key.startsWith(NOTE));
  } catch {
    // No localStorage.
  }
  for (const key of keys) {
    const id = key.slice(NOTE.length);
    try {
      const line = JSON.parse(localStorage.getItem(NOTE_LINE + id) ?? "null") as NoteLine | null;
      // One with nothing said of it (an older build's): how many objects its edits wrote.
      out.set(id, line ?? { objects: new Set((JSON.parse(localStorage.getItem(key)!) as Edit[]).flatMap((e) => /^node:([^/]+)/.exec(e.path)?.[1] ?? [])).size });
    } catch {
      // Not a note.
    }
  }
  return out;
}

/**
 * A session's note of unsaved edits, applied over its scene just opened (no undo step); one older than the copy opened is
 * in it already. The note stays until this tab's next autosave has landed with the edits in it. False when its edits were
 * made over a scene that was never kept: applied over anything else, they would make a scene nobody had.
 */
function applyNote(id: string, takenAt = 0): boolean {
  try {
    const line = JSON.parse(localStorage.getItem(NOTE_LINE + id) ?? "{}") as NoteLine;
    const writes = JSON.parse(localStorage.getItem(NOTE + id) ?? "[]") as { path: string; value?: unknown }[];
    if (!Array.isArray(writes) || !writes.length) return true;
    noted ||= id === sessionId;
    if ((line.savedAt ?? Infinity) < takenAt) return true;
    if (line.ground === "other") return false;
    // Heard as from elsewhere: not an undo step, and every view and the next autosave follow.
    model.applyRemote(writes as never);
  } catch {
    // No note, or not one.
  }
  return true;
}

/** Whether the scene has something its session's copy lacks, and may be kept now. */
const toKeep = () => !autosavePaused.value && !heldByRestore && editVersion.value !== savedVersion && (copied || holdsWork(model.doc));

/** When the first edit not kept yet was made; and since when an autosave stands aside. */
let firstEdit = 0;
let asideSince = 0;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
function autosaveIn(ms: number): void {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => void autosave(), ms);
}
watch(editVersion, (v) => {
  if (v === savedVersion || autosavePaused.value || heldByRestore) return;
  const now = Date.now();
  firstEdit ||= now;
  autosaveIn(keepIn(now, firstEdit, now));
});

/** A button held in the page: a drag of a gizmo, a spinner or a view, which packing a heavy scene would stall. */
let pressed = false;
for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) addEventListener(type, (event) => (pressed = event.buttons > 0), { capture: true, passive: true });
addEventListener("blur", () => (pressed = false));
/** A drag, or a render: what would stall their frames stands aside. */
export const handsBusy = (): boolean => pressed || !!model.inProgress || beforeReload.busy.some((b) => b() === "the render");

async function autosave(): Promise<void> {
  autosaveTimer = null;
  // Nothing changed since the last copy (a scene just opened): the next edit is the first.
  if (!toKeep()) return void (firstEdit = 0);
  if (handsBusy() || keeping) {
    asideSince ||= Date.now();
    if (Date.now() - asideSince < STAND_ASIDE_MS) return autosaveIn(1000);
  }
  asideSince = 0;
  // A failure is said by `trouble`.
  await keepScene().catch(() => {});
}

/** The copies being packed or written. */
let keeping = 0;
/** They land in the order they were taken: an older one last would put an older scene in its place. */
let landing: Promise<unknown> = Promise.resolve();

/** Runs what writes a session's copy, after those before it; a failure is said in the status bar until one lands. */
async function land(write: () => Promise<void>): Promise<void> {
  keeping++;
  const turn = landing.then(write);
  landing = turn.catch(() => {});
  try {
    await turn;
    trouble.value = "";
    notKept = null;
  } catch (error) {
    console.error("The scene couldn't be kept in this browser.", error);
    notKept = error;
    trouble.value = `Autosave isn't working: ${whyNotKept(error)}. ${insteadOf(error)}`;
    throw error;
  } finally {
    keeping--;
  }
}

/**
 * Keeps the scene as it stands in its session. What is kept is all read in this call, before its first wait, so a New
 * right after it takes nothing away; it is written to the session the scene had then.
 */
async function keepScene(): Promise<void> {
  // A tab with no session yet (one opened on a shared scene, then left: it never claimed one) takes one now, or its
  // work would never be kept.
  if (!sessionId) startSession();
  const id = sessionId;
  const version = editVersion.value;
  const load = loads;
  const line = sessionLine();
  const project = folderProject();
  // Also when it fails: the next edit waits for a pause again, or each one would pack the scene at once.
  firstEdit = 0;
  // It would be saved without the drawing, over the autosave that has it: held back until the scene is whole again.
  const missing = drawingsMissing();
  const kept = Object.fromEntries([...keepers].flatMap(([key, k]) => {
    const value = k.get();
    return value == null ? [] : [[key, value]];
  }));
  const packed = missing ? null : sceneFile({ kept, takenAt: line.savedAt });
  packed?.catch(() => {});
  try {
    await land(async () => {
      if (!packed) throw new NotKept("some objects' drawings from their file are missing", "Reload the page to get them back (the last autosave still has them), or delete those objects.");
      const bytes = await packed;
      // The line as it is now while the scene is still here: a Save may have finished since.
      const here = id === sessionId && load === loads && !autosavePaused.value;
      await keepCopy(id, bytes, here ? sessionLine() : line, project);
      landed(id, load, version, line.savedAt);
    });
  } catch (error) {
    // Tried again though nothing changes, or what `trouble` says would stay after the disk has room.
    if (load === loads && !autosaveTimer) autosaveIn(30_000);
    throw error;
  }
}

/** A session's copy is in the browser's storage, of the scene as it was at a version, and a time: the edits up to then need no note. */
function landed(id: string, load: number, version: number, takenAt = 0): void {
  if (id !== sessionId) return noteAfterCopy(id, takenAt);
  copied = true;
  void forgetLeftClean();
  if (load !== loads) return;
  savedVersion = version;
  ground = "copy";
  edits = edits.filter((e) => e.v > version);
  if (noted || document.visibilityState === "hidden") keepNote();
}

/** A `.3js` file just opened is its own copy at once, before the first autosave packs one: edits noted meanwhile need it under them. */
function keepAsOpened(bytes: Uint8Array): Promise<boolean> {
  const id = sessionId;
  const load = loads;
  const line = sessionLine();
  const project = folderProject();
  return land(async () => {
    await keepCopy(id, bytes, line, project, false);
    // Its views and name are the file's: the autosave that follows has the tab's.
    landed(id, load, -1);
  }).then(
    () => true,
    () => false,
  );
}

/** The time this tab last gave: the next is later though the clock was set back, or a copy would count as older than the one before. */
let stamp = 0;
const nextStamp = () => (stamp = Math.max(Date.now(), stamp + 1));
/** The tab goes on with a session kept before: its times go on from there. */
const goOnFrom = (id: string, line?: SceneLine) => (stamp = Math.max(stamp, line?.savedAt ?? 0, notes().get(id)?.savedAt ?? 0));

/** The session's line for Recover: its name, a few objects, and whether a file holds it. */
function sessionLine(): SceneLine {
  const asset = openAssetNow();
  return {
    name: baseName(),
    // A host's asset by host and file: two hosts' "v2" read alike (a builder recovered another asset's).
    ...(asset && { asset: `${asset.host}: ${asset.file}` }),
    savedAt: nextStamp(),
    ...described(model.doc, NOTES_LAYER),
    unsaved: unsavedChanges.value,
  };
}

/** The host asset open now (assets.ts, read late: it imports this file). */
let openAssetNow: () => { host: string; file: string } | null = () => null;
void import("./assets.ts").then((m) => (openAssetNow = () => m.openAsset.value));

/**
 * While developing, every autosave is written on disk too, through the dev server (vite.config.ts, sessionsPlugin): the
 * browser's own copy goes with its profile, and a browser the page tools start and keep, started afresh, lost an unsaved
 * scene's notes with it. Recover lists both. Best effort: a failed write leaves the browser's copy.
 */
async function toDisk(name: string, data: Uint8Array | string): Promise<void> {
  if (!import.meta.env.DEV) return;
  try {
    // Sent from the worker: a heavy scene's body held the page's thread for half a second.
    await putOffPage(`/@sessions/${name}`, data);
  } catch {
    // The dev server is away: the browser's copy stands.
  }
}

/** The sessions on disk (dev only), each with its line, as the browser keeps them. */
async function diskSessions(): Promise<({ id: string } & SceneLine)[]> {
  if (!import.meta.env.DEV) return [];
  try {
    const response = await fetch("/@sessions");
    return response.ok ? ((await response.json()) as { id: string }[]) : [];
  } catch {
    return [];
  }
}

// ── The views as last left ──────────────────────────────────────────────────────────────────────────────────
// Orbiting or zooming changes no document, so no autosave follows it; the views are kept beside the autosave, in this
// browser, half a second after a view moves, and a reload puts them back over those the autosave holds.
const VIEWS_KEY = "3js-studio:autosave-views";
/** The views kept for this tab (sessionStorage, as its session is): another tab's orbiting doesn't move them. */
const viewsStore = (): Storage | null => {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
};
let viewsTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * One rule for a reload (a code change's included): the views this tab kept are read once, as the page loads, and wait
 * for the first framing, which takes them instead of its own (frameOpened): the autosave restored, a host app's asset
 * reopened by its keeper, or an empty tab. Until then nothing is kept over them. Before, the views starting up were saved
 * over the kept ones, and a reopened asset framed itself after the restore had: every view's camera and layout was lost
 * (2026-12-11).
 */
let pendingViews: ViewsState | null = lastViews() ?? null;
/** The views kept are another scene's (a tab that had one open, then followed a shared scene's link): the one opening is framed. */
export const forgetKeptViews = () => void (pendingViews = null);
export function keepViewsSoon(): void {
  if (pendingViews) return;
  if (viewsTimer) clearTimeout(viewsTimer);
  viewsTimer = setTimeout(() => {
    const state = viewsState();
    if (!state) return;
    try {
      viewsStore()?.setItem(VIEWS_KEY, JSON.stringify(state));
    } catch {
      // No storage: the autosave's views come back instead.
    }
  }, 500);
}
// After this module and studio.ts have both loaded: called while they load, a path that reaches this file before
// studio.ts has finished met onViewsMoved uninitialized, and the tab didn't load (2026-12-12, twice).
queueMicrotask(() => onViewsMoved(keepViewsSoon));
function lastViews(): Manifest["views"] | null {
  try {
    const kept = JSON.parse(viewsStore()?.getItem(VIEWS_KEY) ?? "null") as Manifest["views"] | null;
    return kept && Array.isArray(kept.snapshots) && kept.snapshots.length ? kept : null;
  } catch {
    return null;
  }
}

/** Writes the autosave now if the scene changed since the last one; throws when it can't be kept. */
export async function flushAutosave(): Promise<void> {
  await landing;
  if (!toKeep()) return;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = null;
  await keepScene();
}

/**
 * The same before a reload the studio makes, which goes ahead even when it can't be kept: the edits are noted as the
 * page goes, and the status bar has said why.
 */
export const keepForReload = (): Promise<void> => {
  leavingForReload();
  return flushAutosave().catch(() => {});
};
let reloading = false;
/** Not the person leaving: a question would hold it. */
function leavingForReload(): void {
  reloading = true;
  setTimeout(() => (reloading = false), 10_000);
}
// The browser's own "Leave site?": only while the scene is kept nowhere, neither in this browser nor in its project's folder.
addEventListener("beforeunload", (event) => {
  if (autosaveTrouble.value && unsavedChanges.value && !reloading) event.preventDefault();
});

// The dev server's reload for a code change (vite.config.ts fullReloadPlugin): the scene's last changes written first, then
// the page reloads itself. A plain full reload came within the autosave's three seconds of a change and lost it, and a
// script run after the reload found the scene as it was before. At most three seconds.
// The reload a code change asks for writes the autosave first (lib/reloadOnChange.ts listens).
beforeReload.flush = keepForReload;

/** A scene that can't be kept, about to be replaced: the person's to decide. The dialog is in StatusBar.vue. */
export interface Unkept {
  /** What would take its place: "New", "Opening chair.3js". */
  doing: string;
  why: string;
  /** What goes with it. */
  lost: string;
  /** Whether a file would hold it whole. */
  canSave: boolean;
  answer: (how: "save" | "discard" | null) => void;
}
export const unkept = shallowRef<Unkept | null>(null);
/** Why the scene open was last not let go, for orAsk. */
let refused: unknown = null;

function whatIsLost(): string {
  const line = sessionLine();
  const { name, objects = 0, sample = [] } = line;
  // An empty scene New made counts as held by a file, with no name.
  if (fileVersion.value >= 0 && fileName.value) return `the changes made to ${name} since it was saved`;
  if (copied) return `the changes made to ${name} since it was last kept (File > Recover Scene will have it as it was then)`;
  return `${name}: its ${contents(line).replace(/^1 /, "one ")}${sample.length ? ` (${sample.join(", ")}${objects > sample.length ? "…" : ""})` : ""}`;
}

/**
 * What a person asks for that replaces the scene. When it is refused because the scene can't be kept, they may save it to a
 * file or let it go, and it is done after all. An agent's call doesn't come through here: it gets the refusal.
 */
async function orAsk<T>(doing: string, run: (discard: boolean) => Promise<T>): Promise<T> {
  refused = null;
  const result = await run(false);
  const why = refused as unknown;
  if (!why) return result;
  const how = await new Promise<"save" | "discard" | null>((answer) => {
    unkept.value = { doing, why: whyNotKept(why), lost: whatIsLost(), canSave: insteadOf(why) === SAVE_IT, answer };
  });
  unkept.value = null;
  if (how === "discard") return run(true);
  if (how === "save") await save();
  return how === "save" && !unsavedChanges.value ? run(false) : result;
}

/** Before another scene takes the place of the one open: its last edits kept, or an error saying why they can't be. */
async function keepOpenScene(discard?: boolean): Promise<void> {
  try {
    await flushAutosave();
  } catch (error) {
    // One a file holds loses nothing, and one its person let go is let go.
    if (discard || !unsavedChanges.value || (discard === undefined && handedOver === editVersion.value)) return;
    refused = error;
    throw new Error(`the open scene's changes can't be kept (${whyNotKept(error)}). ${insteadOf(error)}`);
  }
}

/** What to do about a scene that can't be kept. */
const insteadOf = (error: unknown): string => (error instanceof NotKept ? error.instead : SAVE_IT);
/**
 * The scene's version last given whole to an agent (save_scene_file). It may then replace the scene though the browser can't keep it.
 * Not a save: the file is the agent's, so its person still sees unsaved changes, and is still asked.
 */
let handedOver = -1;
/** The scene as a file, for an agent to write to disk. */
export async function sceneForAgent<T>(encoded: (bytes: Uint8Array) => T): Promise<T> {
  const version = editVersion.value;
  const whole = !drawingsMissing();
  // Once it is as the agent gets it: one too big to encode was never handed over.
  const file = encoded(await sceneFile());
  if (whole) handedOver = version;
  return file;
}
/** A file object's drawing isn't here (a hot update dropped the opened file from memory, 2026-11-20): what is packed now lacks it. */
const drawingsMissing = () => Object.values(model.doc.objects).some(({ base }) => base.kind === "import" && !meshLibrary.has(importKey(base.source, base.index)));

/**
 * Opens another scene in place of the one open, whose last edits are kept first. One that fails before the scene is cleared
 * leaves all as it was; one that fails after has still taken it out of the tab, and its kept copy isn't written over.
 */
async function replacing<T>(open: () => Promise<T>, discard?: boolean): Promise<T> {
  await keepOpenScene(discard);
  const left = leaving();
  const before = loads;
  try {
    return await open();
  } finally {
    if (loads !== before) left();
  }
}

/** The scene open is about to give way to a shared room's: its last edits are kept, if they can be, and `left` leaves it to Recover. */
export async function setAside(): Promise<{ left: () => void; kept: boolean }> {
  const kept = await flushAutosave().then(
    () => true,
    () => false,
  );
  return { left: leaving(), kept };
}

/**
 * Goes to another page once the scene open here is kept, to be there on coming back; its person is asked when it can't be (Unkept).
 * `doing` and `failed` say what it is in the page's words ("Opening the shared scene", "The shared scene didn't open"). Answers
 * whether it is going; `still` says, once the scene is kept, whether to.
 */
export const leavePage = (doing: string, failed: string, go: () => void, still = () => true): Promise<boolean> =>
  orAsk(doing, (discard) =>
    whileOpening(`${doing}…`, async () => {
      problem.value = "";
      try {
        await keepOpenScene(discard);
      } catch (error) {
        problem.value = `${failed}: ${reason(error)}.`;
        return false;
      }
      if (still()) {
        // Asked already, if it had to be.
        leavingForReload();
        go();
      }
      return true;
    }),
  );

/**
 * The page loaded again at a shared scene's address. Loaded, not joined where it stands: an edit made here while the room's scene
 * came would land in that one.
 */
export const openSharedPage = (still: () => boolean): Promise<boolean> =>
  leavePage("Opening the shared scene", "The shared scene didn't open", () => location.reload(), still);

/** The last scene couldn't be read back: its session is left as it is, and the first edit, New or Open takes the tab to another. */
let heldByRestore = false;
/** Whether the last scene couldn't be read back and what is open is an empty one instead. */
export const restoreHeld = () => heldByRestore;
/** Autosave let write again after a shared room is left (sync/client.ts): its scene is this tab's own now, and in no copy yet. */
export function resumeAutosave() {
  // Never paused: a scene the room hadn't taken yet has been kept here all along.
  if (!autosavePaused.value) return;
  autosavePaused.value = false;
  if (heldByRestore) leaving()();
  if (!holdsWork(model.doc)) return;
  savedVersion = -1;
  edits = [];
  ground = "other";
  // At once: until it lands, a reload brings back what the tab had before the room.
  autosaveIn(0);
}

/**
 * Settled once the tab's last scene is back (or there was none to bring back). Page tools wait on it: a script run the
 * moment a tab reloaded saw an empty scene, and agents took the tab for one that had lost its scene.
 */
let markSceneReady: () => void = () => {};
export const sceneReady = new Promise<void>((resolve) => (markSceneReady = resolve));
/** No restore is coming, or it is over: tools go ahead. */
export const noRestore = () => {
  settled = true;
  markSceneReady();
};

/** On opening the studio (not in a shared scene): this tab's scene, or a closed tab's, from autosave (claimSession). */
export const restoreAutosave = (): Promise<void> => whileOpening("Opening your last scene…", restoreKept).finally(noRestore);

async function restoreKept(): Promise<void> {
  let from = await claimLast(await claimSession());
  let manifest: Partial<Manifest> | null = null;
  let line: SceneLine | undefined;
  try {
    // Only what this browser has: a project's folder may not answer, and holds this up only when it alone has the scene's latest.
    line = from ? (await linesHere(new Set())).get(from) : undefined;
    if (from) goOnFrom(from, line);
    const bytes = from && (await readHere(from));
    // Its copy has gone from this browser. The tab takes another session, and what a folder has of that one stays, for Recover.
    if (from && !bytes && from === sessionId) {
      const note = notes().get(from);
      if (!note || (note.ground === "copy" && inFolder(from))) {
        if (inFolder(from)) fileNotice.value = "This browser no longer has your last scene: File > Recover Scene has it once its project is open.";
        startSession();
        from = null;
      }
    }
    if (bytes) manifest = await openSceneFile("", bytes);
    // A duplicated tab's own copy, which its first edits need under them.
    if (bytes && from !== sessionId) void keepAsOpened(bytes);
  } catch (error) {
    // A scene saved but not read back (a reload while the page was short of memory came up empty, twice on
    // 2026-11-16): its session is left alone, or the first change to the empty scene would write over the one saved.
    console.error("The autosave couldn't be read back; it is left as it is.", error);
    heldByRestore = true;
    // With the folder's permission lapsed or its project closed, a reload alone would come back to this.
    const how = from && onlyThere(from) ? "its last copy is in its project's folder. Reopen the project's folder, then reload" : "it is kept as it was. Reload to try again";
    fileNotice.value = `Your last scene couldn't be restored: ${how}. Once you start another, File > Recover Scene has it.`;
    return;
  } finally {
    void pruneSessions();
  }
  // No scene kept (none yet, or a fresh tab): the views as last left come back all the same.
  if (!manifest && pendingViews) void frameOpened();
  // The scene is back: what the studio kept beside it and the views follow, and a failure there is only said.
  try {
    if (manifest) {
      for (const [key, keeper] of keepers) keeper.restore(manifest.kept?.[key] ?? null);
      // The views as last left, which change without the scene changing (and so without an autosave).
      // The views come back with openSceneFile's framing, which takes the kept ones (pendingViews).
      // A duplicated tab's scene is in its original's session, and in its own only once autosaved there.
      if (from === sessionId) {
        savedVersion = editVersion.value;
        copied = true;
        ground = "copy";
        // Restored as a file left it (a .3js it was saved to and not changed since): still clean.
        if (line?.unsaved === false && (notes().get(sessionId)?.savedAt ?? 0) < (line.savedAt ?? 0)) fileVersion.value = editVersion.value;
      }
      handle = await keptHandle(sessionId);
      if (handle) fileName.value = handle.name;
    }
    // The edits made after that autosave, before the page went.
    const whole = !from || applyNote(from, manifest?.takenAt);
    if (!whole) fileNotice.value = withRecovered(`The scene open here wasn't kept before the page went: open it again from its file or link.${manifest ? " This is the one before it." : ""}`);
    else if (holdsWork(model.doc))
      fileNotice.value = withRecovered("Your last scene, restored. File > New starts over; File > Recover Scene has the others.");
  } catch (error) {
    console.error("The last scene is back, but what was kept beside it (its views, which asset it is) wasn't.", error);
  }
}

/**
 * A tab opened by a link (`#open=…`) takes a session as any tab does, without restoring it: what it had stays
 * recoverable (this tab's scene before the link goes to Recover, if no file holds it), and what the link opens autosaves.
 */
export async function startSessionForLink(): Promise<void> {
  if (await claimSession()) startSession();
  settled = true;
  void pruneSessions();
}

/**
 * Another page's link to a new scene, `/#new`: taken off the address as it is read, so a reload brings back what was made since.
 * Answers whether the address was one.
 */
export function takeNewLink(): boolean {
  if (location.pathname !== "/" || location.hash !== "#new") return false;
  history.replaceState(null, "", location.pathname + location.search);
  return true;
}
/** The studio opened by that link: an empty scene in a session of its own, what the tab had left in Recover. */
export const openNew = (): Promise<void> =>
  whileOpening("Starting a new scene…", async () => {
    await startSessionForLink();
    if (pendingViews) void frameOpened();
  }).finally(noRestore);

/**
 * Opens a kept scene in this tab (File > Recover Scene); this tab's own stays recoverable if no file holds it. The tab
 * takes over the scene's own session, so its copy and its note stay as they are until the next autosave lands there.
 * Answers whether it opened; `problem` says why not.
 */
export const recoverSession = (id: string): Promise<boolean> => whileOpening("Opening the kept scene…", () => recover(id));
/** Open here, the person's: over a scene that can't be kept, they are asked (Unkept). */
export const openKept = (id: string): Promise<boolean> => orAsk("Opening the kept scene", (discard) => whileOpening("Opening the kept scene…", () => recover(id, discard)));
async function recover(id: string, discard?: boolean): Promise<boolean> {
  problem.value = "";
  await lettingGo;
  const live = await liveSessions();
  const soon = (await latest(live)).all.get(id);
  // Listed a moment ago, and in no place that answered now: the folder is given longer.
  const source = soon ?? (notes().has(id) ? undefined : (await latest(live, 10 * LIST_MS)).all.get(id));
  const { name = "Untitled" } = listed(new Map(source && [[id, source.line]]), notes(), live, sessionId).find((s) => s.id === id) ?? {};
  const called = name === "Untitled" ? "The kept scene" : name;
  // This browser's own goes on in its session. Another's (a folder's, or the disk's) opens as a copy in a session of this tab's own, as
  // does one another tab has open, for which there is no lock.
  const own = !source || source.from === "here" || onlyThere(id);
  const lock = own ? await takeLock(id) : null;
  try {
    const there = !own && source.from === "folder" ? await readBack(id) : null;
    // The folder's newest couldn't be read (cut short, or still on its way from another machine), and this is one before it.
    const earlier = !!there?.earlier;
    const bytes = there ? there.bytes : own ? await readHere(id) : await readDisk(id);
    if (!bytes && !notes().has(id)) {
      lock?.();
      problem.value = "That scene is no longer kept.";
      return false;
    }
    const takenAt = await replacing(async () => {
      if (bytes) {
        const manifest = await openSceneFile(SCENE_FILE.test(name) ? name : `${name}.3js`, bytes);
        // A file on this computer's disk is still where what it names is found, and where Save writes, after asking.
        keepers.get("disk")?.restore(manifest.kept?.disk ?? null);
        return manifest.takenAt;
      }
      // Closed before its first autosave: its edits alone make it, over an empty scene.
      await loadModifiers();
      stopFraming();
      clear();
      fileName.value = name === "Untitled" ? "" : `${name}.3js`;
      return undefined;
    }, discard);
    if (lock) {
      moveTo(id, lock);
      goOnFrom(id, source?.line);
      copied = !!bytes;
      if (bytes) ground = "copy";
      savedVersion = editVersion.value;
      void keepHandle();
      // From the project's folder: this browser takes a copy again.
      if (bytes && onlyThere(id)) void keepAsOpened(bytes);
    } else if (bytes) void keepAsOpened(bytes).then((kept) => kept && !own && !earlier && took(id, source.line.savedAt));
    // Edits noted over the newest don't go over another.
    const whole = earlier || applyNote(id, takenAt);
    if (!bytes) void frameOpened();
    // Recovered work is still work no file holds.
    fileVersion.value = -1;
    fileNotice.value = withRecovered(`Recovered ${name === "Untitled" ? "the scene" : name}: it saves in this tab from now on.${earlier ? " Its newest copy couldn't be read, so this is an earlier one." : whole ? "" : " Its last changes weren't kept."}`);
    return true;
  } catch (error) {
    lock?.();
    // Not opened (short of memory, damaged): the kept scene and its last edits stay as they are, to try again.
    problem.value = `${called} did not open: ${reason(error)}. It is still in File > Recover Scene.`;
    return false;
  }
}
export const recoverOpen = ref(false);
actions.register("file.recover", () => (recoverOpen.value = !recoverOpen.value));

/** A person's New: the scene's last edits are kept first, or it says why they can't be, leaves the scene open and asks. */
const startNew = () =>
  orAsk("New", (discard) =>
    whileOpening("Keeping this scene…", async () => {
      problem.value = "";
      try {
        await keepOpenScene(discard);
        newScene({ discard });
      } catch (error) {
        problem.value = `New didn't start: ${reason(error)}.`;
      }
    }),
  );
actions.register("file.new", () => void startNew());
// The link followed in a tab the studio is open in: a person's New. Once what is opening is there: the last scene still coming back
// would land over the new one, its last edits already let go.
addEventListener("hashchange", () => {
  if (takeNewLink()) void sceneReady.then(() => until(opening).toBe("")).then(startNew);
});
// An agent's New (script.ts): the scene's notes kept. By the registry, as script.ts can't import this file (a cycle).
actions.register("file.newKeepingNotes", () => newScene({ keepNotes: true }));
actions.register("file.save", () => void save());
actions.register("file.saveAs", () => void save(true));
actions.register("file.exportGlb", () => (glbWindowOpen.value = !glbWindowOpen.value));
actions.register("file.merge", () => {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ".max,.3js,.glb,.mtlx" });
  input.onchange = async () => {
    const chosen = input.files?.[0];
    if (chosen) await mergeFile(chosen.name, new Uint8Array(await chosen.arrayBuffer()));
  };
  input.click();
});

/** Set Project Folder: the folder a scene's maps are found in. */
export async function pickProjectFolder(reconnect = false): Promise<void> {
  if (!canPickFolder) {
    problem.value = "A project folder needs Chrome or Edge: this browser can't read a folder for a page.";
    return;
  }
  try {
    await (reconnect && folderToReconnect.value ? reconnectFolder() : chooseFolder());
  } catch (error) {
    // Closing the picker is not a failure.
    if (error instanceof DOMException && error.name === "AbortError") return;
    problem.value = `The folder could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}
actions.register("file.projectFolder", () => void pickProjectFolder());
