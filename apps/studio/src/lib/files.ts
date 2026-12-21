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
import { documentProblem, emptyDocument, mergeWrites, metresPerUnit, migrateDocument, newId, type NodeBake, NOTES_LAYER, rescaled, sampleTrack, type SceneDocument, unitsOf } from "@3js-studio/scene";
import { lightMapForGltf } from "./bake/light.ts";
import { LIGHTMAP_EXTENSION } from "@3js-studio/cook";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";
import { LAYER, type Viewports, type ViewSnapshot } from "@3js-studio/viewport";
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { strFromU8, strToU8, unzipSync } from "three/addons/libs/fflate.module.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { loadModifiers } from "@open-formats/three-modifiers";
import { until } from "@vueuse/core";
import { computed, ref, watch } from "vue";

import { addAsset, assetOf, keepOnly } from "./materials/assets.ts";
import { putOffPage, zipOffPage } from "./offPage.ts";
import { beforeReload } from "./reloadOnChange.ts";
import { addMaterialX } from "./materials/editor.ts";
import { canPickFolder, chooseFolder, folderToReconnect, linkMaps, reconnectFolder, withoutFolderMap } from "./projectFolder.ts";
import { cloneAsRendered } from "./render/renderMaterial.ts";
import {
  actions,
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

const FORMAT = "3js-studio";
const VERSION = 1;

/** The views as left: each one's camera, which is active, a maximized one, and how each draws (shading, edges, a bake's look). */
interface ViewsState {
  snapshots: ViewSnapshot[];
  active: number;
  maximized?: boolean;
  looks?: { shading: "shaded" | "wireframe"; edgedFaces: boolean; look: string | null }[];
  /** The camera each view looks through, by node id. */
  cameras?: (string | null)[];
}

/** The views as they stand now, for a save, the autosave and a reload. */
function viewsState(): ViewsState | null {
  const v = viewports.value;
  if (!v) return null;
  return { snapshots: v.views.map((view) => view.snapshot()), active: v.active, maximized: v.maximized, looks: v.views.map((view) => ({ shading: view.shading, edgedFaces: view.edgedFaces, look: view.surfaceLook })), cameras: viewCameras.get() };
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
}

/**
 * What the studio keeps with the scene in its autosave (assets.ts, generators.ts: which host file is open), so a reload
 * brings both back together: one autosave serves every tab, and anything kept beside it could come back with another
 * tab's scene.
 */
const keepers = new Map<string, { get(): unknown; restore(value: unknown): void }>();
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

async function encodeGlb(objects: THREE.Object3D[]): Promise<Uint8Array> {
  const root = new THREE.Group();
  for (const o of objects) root.add(cloneAsRendered(o));
  const copies = new Map<THREE.Material, THREE.Material>();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh)
      o.material = Array.isArray(o.material) ? o.material.map((m) => withoutFolderMap(m, copies)) : withoutFolderMap(o.material, copies);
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
    const result = await new GLTFExporter().parseAsync(root, { binary: true });
    return new Uint8Array(result as ArrayBuffer);
  } finally {
    console.warn = warn;
  }
}

/** The images the scene's Bitmap maps name. */
export function assetsInUse(doc: SceneDocument): Set<string> {
  const keys = new Set<string>();
  for (const m of Object.values(doc.maps ?? {}))
    if (m.type === "bitmap" && typeof m.params.asset === "string" && m.params.asset)
      keys.add(m.params.asset);
  // What was baked for a node: its lightmap, occlusion, Complete image, per-vertex occlusion.
  for (const n of Object.values(doc.nodes)) for (const key of [n.bake?.lightMap, n.bake?.direction, n.bake?.occlusionMap, n.bake?.completeMap, n.bake?.vertexOcclusion?.asset]) if (key) keys.add(key);
  // A Dome's image and a Free Light's web.
  for (const o of Object.values(doc.objects))
    if (o.base.kind === "light") for (const key of [o.base.params.image, o.base.params.ies]) if (typeof key === "string" && key) keys.add(key);
  return keys;
}

/** The scene as a `.3js` file; with `only`, carrying just those objects' files (a shared scene's pack). */
export async function sceneFile(options: { only?: Set<string>; kept?: Record<string, unknown>; doc?: SceneDocument } = {}): Promise<Uint8Array> {
  // Another document (the clipboard's copy of a selection) goes without this tab's views.
  const doc = options.doc ?? model.doc;
  // Stored, not deflated (`level: 0`): what is compressed already, a glTF file's images and the scene's own. Deflating a
  // Classroom-sized .glb stalled every autosave for seconds and saved nothing.
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  const manifest: Manifest = {
    format: FORMAT,
    version: VERSION,
    meshes: {},
    name: fileName.value || undefined,
    ...(options.kept && Object.keys(options.kept).length ? { kept: options.kept } : {}),
    // Not in a shared scene's pack: each person keeps their own views.
    ...(!options.only && !options.doc && viewports.value ? { views: viewsState()! } : {}),
  };
  let n = 0;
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
  for (const [k, key] of keys.entries()) {
    const path = `meshes/${n}.glb`;
    files[path] = await meshes[k]!;
    manifest.meshes[key] = path;
    const hash = key.lastIndexOf("#");
    const base = importedBaseOf(key.slice(0, hash), Number(key.slice(hash + 1)));
    if (base) {
      const basePath = `meshes/${n}.base`;
      files[basePath] = base.base;
      manifest.bases[key] = { path: basePath, materials: base.materials };
    }
    n++;
  }
  manifest.textures = {};
  n = 0;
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
  // Meshes are already compressed by nothing but are binary: deflate everything, lightly.
  // Zipped in a worker: on a heavy scene (65 MB) deflating it stalled the views for seconds after every change.
  return zipOffPage(files, 6);
}

/** Puts a mesh read from a `.3js` onto the views' layers, as the `.max` loader's are. */
function prepareMesh(root: THREE.Object3D) {
  root.traverse((o) => {
    // A file saved on 2026-11-02 or 3 carries its materials here as JSON, images and all.
    delete o.userData.viewBase;
    delete o.userData.renderMaterial;
    if (o instanceof THREE.LineSegments) o.layers.set(LAYER.edges);
    else if (o instanceof THREE.Line) o.layers.enable(LAYER.edges);
    else if (o instanceof THREE.Mesh)
      for (const m of [o.material].flat() as THREE.Material[]) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = 1;
        m.polygonOffsetUnits = 1;
      }
  });
}

/** Opens a `.3js` file in place of the current scene. */
export async function openSceneFile(name: string, bytes: Uint8Array): Promise<Partial<Manifest>> {
  // Primitives and modifiers are evaluated by open-formats' WebAssembly.
  await loadModifiers();
  const files = unzipSync(bytes);
  const manifest = JSON.parse(
    strFromU8(files["manifest.json"] ?? strToU8("{}")),
  ) as Partial<Manifest>;
  if (manifest.format !== FORMAT) throw new Error("not a 3js Studio scene");
  const doc = JSON.parse(strFromU8(files["scene.json"]!)) as SceneDocument;
  const wrong = documentProblem(doc);
  if (wrong) throw new Error(`the scene is damaged (${wrong})`);
  // A scene opened or restored flies at its own size until framed, not at the last scene's pace.
  viewports.value?.resetFlyPace();
  const loader = new GLTFLoader();
  const meshes = new Map<string, THREE.Object3D[]>();
  for (const [key, path] of Object.entries(manifest.meshes ?? {})) {
    const data = files[path];
    if (!data) continue;
    const gltf = await loader.parseAsync(data.slice().buffer, "");
    prepareMesh(gltf.scene);
    meshes.set(key, [...gltf.scene.children]);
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
  clear();
  for (const [key, b] of Object.entries(manifest.bases ?? {})) {
    const base = files[b.path];
    if (base) importedBases.set(key, { base: base.slice(), materials: b.materials });
  }
  for (const [key, parts] of meshes) {
    meshLibrary.set(key, parts);
    for (const part of parts) void linkMaps(part);
  }
  // Their meshes, under the names the scene's objects know them by.
  for (const read of gltfs) read.take();
  model.load(doc);
  keepOnly(assetsInUse(doc));
  fileName.value = name || manifest.name || "";
  viewports.value?.zoomExtents(null, true);
  void frameOpened(manifest.views);
  return manifest;
}

/**
 * Once what a host app's generators and placed scenes draw is there (their code loads after the page, and they cook at a
 * frame), the grid is fitted to the scene and the views are put back as the scene saved them, as Max opens a file with
 * its viewports; a scene saved without them is framed whole. Framed at load alone, a skip a builder makes was a speck in
 * a grid sized for an empty scene.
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
async function frameWhenDrawn(given: Manifest["views"]): Promise<void> {
  const mine = ++framing;
  // While a reload puts things back, the views as left win over the framing of whatever opens meanwhile (a host app's
  // asset reopened by its keeper framed itself, and a reload lost the views; 2026-12-11).
  const saved = pendingViews ?? given;
  const doc = model.doc;
  const generated = Object.values(doc.objects).some((o) => o.base.kind === "generator" || o.base.kind === "scene");
  if (generated) {
    const g = await import("./generators.ts");
    await g.hostsReady;
    // The scenes it places come by fetch: waited for (a few seconds at most), then cooked at the next frame.
    for (let k = 0; k < 300 && g.scenesLoading() > 0 && mine === framing; k++) await new Promise((r) => requestAnimationFrame(r));
  }
  for (let k = 0; k < (generated ? 6 : 2); k++) await new Promise((r) => requestAnimationFrame(r));
  // The views may not be up yet (a reload that restores a host's scene got here first, and gave up: 2026-12-11).
  const v = viewports.value ?? (await until(viewports).toBeTruthy());
  // Another scene opened meanwhile: that one frames itself.
  if (mine !== framing || !v) return;
  v.fitGrid();
  if (saved === pendingViews) {
    pendingViews = null;
    keepViewsSoon();
  }
  if (saved?.snapshots.length) adoptViewsState(v, saved);
  else v.zoomExtents(null, true);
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
  });
  if (saved.maximized !== undefined && v.maximized !== saved.maximized) v.toggleMaximize();
  if (saved.cameras) viewCameras.set(saved.cameras);
}

/**
 * The views as they stand, to put back on the views made afresh in their place (a lost GPU device's remount: the new
 * ones start as a fresh tab's, four views at their default cameras). Call before the old ones go; what it answers puts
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
export async function openDocument(name: string, doc: SceneDocument, { keepViews = false } = {}): Promise<void> {
  // As Open: unsaved work here stays recoverable.
  if (unsavedChanges.value) await startNewSession();
  await loadModifiers();
  const wrong = documentProblem(doc);
  if (wrong) throw new Error(`the scene is damaged (${wrong})`);
  stopFraming();
  viewports.value?.resetFlyPace();
  clear();
  model.load(doc);
  keepOnly(assetsInUse(doc));
  fileName.value = name;
  // No file holds it: Save asks where, never writing over the file this tab had.
  handle = null;
  void keepHandle();
  fileVersion.value = -1;
  // A script run again keeps the views where they are (keepViews); anything else is framed once drawn.
  if (keepViews && !pendingViews) return;
  viewports.value?.zoomExtents(null, true);
  void frameOpened();
}

/** Set by the multiplayer client: what came in goes up for the rest of the room. */
let afterMerge: (() => void) | null = null;
export const setAfterMerge = (run: (() => void) | null) => (afterMerge = run);

/** Takes in what a `.3js` carries beside its document: meshes, the geometry under their stacks, images. */
async function takeFiles(files: Record<string, Uint8Array>, manifest: Partial<Manifest>, keyOf: (key: string) => string = (key) => key) {
  const loader = new GLTFLoader();
  for (const [key, path] of Object.entries(manifest.meshes ?? {})) {
    const data = files[path];
    if (!data) continue;
    const gltf = await loader.parseAsync(data.slice().buffer, "");
    prepareMesh(gltf.scene);
    const parts = [...gltf.scene.children];
    const next = keyOf(key);
    meshLibrary.set(next, parts);
    for (const part of parts) void linkMaps(part);
    const base = manifest.bases?.[key];
    const held = base && files[base.path];
    if (base && held) importedBases.set(next, { base: held.slice(), materials: base.materials });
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
const modifierLengths = (type: string) => {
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
      const wrong = documentProblem(incoming);
      if (wrong) throw new Error(`the scene is damaged (${wrong})`);
      await takeFiles(files, manifest, (key) => {
        const hash = key.lastIndexOf("#");
        return importKey(free(key.slice(0, hash)), Number(key.slice(hash + 1)));
      });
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
    const { writes, nodes } = mergeWrites(model.doc, incoming, { prefix: newId(), ...(isScene && { source: free }) });
    model.transact(`Merge ${name}`, () => {
      for (const w of writes) model.set(w.path, w.value as never);
    });
    selection.set(nodes.filter((id) => model.doc.nodes[id]?.object));
    if (frame) viewports.value?.zoomExtents(null, true);
    if (from !== to) fileNotice.value = `${name} is in ${from}: merged rescaled to this scene's ${to}.${Object.values(incoming.modifiers).some((m) => m.type === "editpoly" || m.type === "editspline") ? " Its Edit Poly and Edit Spline steps keep their numbers." : ""}`;
    afterMerge?.();
  } catch (error) {
    problem.value = `${name} did not merge: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    loading.value = false;
  }
}

/** Open: a `.3js`, `.max` or `.glb` file; a `.mtlx` is a material, taken into the scene open. */
export async function openFile(name: string, bytes: Uint8Array): Promise<void> {
  if (/\.mtlx$/i.test(name)) {
    takeMaterialXFile(name, bytes);
    return;
  }
  // Unsaved work in this tab stays recoverable: the tab moves to a new session before the file replaces it, as New does
  // (Open, a dropped file, a link followed in an open tab wrote over it, a review, 2026-12-08).
  if (unsavedChanges.value) await startNewSession();
  // Save writes a new file after opening anything: never back over the file opened before.
  handle = null;
  void keepHandle();
  fileNotice.value = "";
  if (!name.toLowerCase().endsWith(".3js")) {
    await openMax(name, bytes);
    // Opened (it reports a failure in `problem` rather than throwing): a deliberate open, so autosave writes again.
    if (!problem.value) releaseRestoreHold();
    // A .max or .glb isn't a scene file Save writes back to: what came in counts as changes until saved as .3js.
    return;
  }
  loading.value = true;
  problem.value = "";
  try {
    await openSceneFile(name, bytes);
    handle = null;
    fileNotice.value = "";
    fileVersion.value = editVersion.value;
    releaseRestoreHold();
  } catch (error) {
    problem.value = `${name} did not open: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    loading.value = false;
  }
}

export const baseName = () => (fileName.value || "Untitled").replace(/\.(max|3js|glb)$/i, "");

function download(bytes: Uint8Array, name: string, type: string) {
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

/** Save: back to the file it came from where the browser can keep one, else asks or downloads. */
export async function save(asNew = false): Promise<void> {
  try {
    const bytes = await sceneFile();
    if (savePicker) {
      // A file kept from before a reload: the browser asks once whether the page may write to it again.
      const permitted = async (h: FileSystemFileHandle) => {
        const ask = h as FileSystemFileHandle & { requestPermission?: (o: { mode: string }) => Promise<string> };
        return !ask.requestPermission || (await ask.requestPermission({ mode: "readwrite" })) === "granted";
      };
      if (!handle || asNew || !(await permitted(handle)))
        handle = await savePicker({
          suggestedName: `${baseName()}.3js`,
          types: [{ description: "3js Studio scene", accept: { "application/zip": [".3js"] } }],
        });
      const writable = await handle.createWritable();
      await writable.write(bytes.slice().buffer);
      await writable.close();
      fileName.value = handle.name;
    } else {
      download(bytes, `${baseName()}.3js`, "application/zip");
      fileName.value = `${baseName()}.3js`;
    }
    fileNotice.value = `Saved ${fileName.value}`;
    fileVersion.value = editVersion.value;
    await keepHandle();
    // The tab's own copy follows the file, so a reload brings back what was saved, and Recover stops listing it.
    await flushAutosave();
    await writeSessionLine();
  } catch (error) {
    // Closing the picker is not a failure.
    if (error instanceof DOMException && error.name === "AbortError") return;
    problem.value = `Not saved: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** New: an empty scene (Max's Reset, without asking: autosave keeps nothing older). */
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

export function newScene({ keepNotes = false }: { keepNotes?: boolean } = {}): void {
  const notes = keepNotes ? notesOf(model.doc) : null;
  // A scene with something in it stays recoverable as last autosaved: this tab moves to a new session at once (New is
  // synchronous, as agents build right after it).
  if (sessionId && Object.keys(model.doc.nodes).length) {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = null;
    sessionId = newSessionId();
    void holdSession(sessionId);
    remember();
  }
  stopFraming();
  viewports.value?.resetFlyPace();
  clear();
  model.load(notes ?? emptyDocument());
  keepOnly(new Set());
  fileName.value = "";
  handle = null;
  void keepHandle();
  fileNotice.value = "";
  fileVersion.value = editVersion.value;
  releaseRestoreHold();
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
    const bake = (which: "position" | "rotation" | "scale") => frames.flatMap((t) => (own[which] ? (sampleTrack(own[which]!, t) as number[]) : node.transform[which]));
    if (own.position) out.push(new THREE.VectorKeyframeTrack(`${group.uuid}.position`, times, bake("position")));
    if (own.rotation) out.push(new THREE.QuaternionKeyframeTrack(`${group.uuid}.quaternion`, times, bake("rotation")));
    if (own.scale) out.push(new THREE.VectorKeyframeTrack(`${group.uuid}.scale`, times, bake("scale")));
  }
  return { clip: out.length ? new THREE.AnimationClip(baseName() || "Animation", -1, out) : null, leftOut };
}

export async function exportGlb(): Promise<void> {
  try {
    const { bytes, leftOut } = await glbFile();
    download(bytes, `${baseName()}.glb`, "model/gltf-binary");
    if (leftOut) fileNotice.value = `Exported with its places' animation; ${leftOut === 1 ? "1 track of a setting or a modifier isn't" : `${leftOut} tracks of settings or modifiers aren't`} glTF's to carry.`;
  } catch (error) {
    problem.value = `Not exported: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The scene as a `.glb`'s bytes (Export glTF, and an agent's export_glb), with how many animated tracks glTF can't carry. */

export interface GlbOptions {
  /** The longest side an image is written at (the exporter scales larger ones down); none by default. */
  maxTextureSize?: number;
  /** "original" (the default): each image in its own file's type, a JPEG as a JPEG, else PNG. "jpeg": every image JPEG
   * but those whose transparency counts (a cut-out's or a see-through material's colour), for a web page's weight. */
  images?: "original" | "jpeg";
  /** Only these objects (ids) and what is linked below them; every shown object when left out. */
  nodes?: string[];
}

export async function glbFile(options: GlbOptions = {}): Promise<{ bytes: Uint8Array; leftOut: number }> {
  const root = cloneAsRendered(sceneView.root);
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
  const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const withGltfUvs = (g: THREE.BufferGeometry) => {
    let out = geometries.get(g);
    if (!out) {
      const sets = Object.keys(g.attributes).filter((name) => /^uv[0-9]*$/.test(name));
      out = g;
      if (sets.length) {
        // The geometry's own buffers, but for the UV sets: a heavy scene isn't copied whole to be exported.
        out = new THREE.BufferGeometry();
        out.name = g.name;
        out.setIndex(g.index);
        for (const [name, attribute] of Object.entries(g.attributes)) out.setAttribute(name, attribute);
        for (const group of g.groups) out.addGroup(group.start, group.count, group.materialIndex);
        out.morphAttributes = g.morphAttributes;
        out.morphTargetsRelative = g.morphTargetsRelative;
        out.userData = g.userData;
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
      o.material = Array.isArray(o.material) ? o.material.map((m) => withThickness(m, o.geometry)) : withThickness(o.material, o.geometry);
      const id = nodeIdOf(o);
      const bake = id ? model.doc.nodes[id]?.bake : undefined;
      if (bake?.lightMap && o.geometry.getAttribute(`uv${bake.channel - 1}`)) {
        bakes.set(bake.lightMap, null);
        o.material = Array.isArray(o.material) ? o.material.map((m) => withBake(m, bake)) : withBake(o.material, bake);
      }
      o.geometry = withGltfUvs(o.geometry);
    }
    // Edges are the views' drawing, not the model (Display as Box moves them to the render-only
    // layer); hidden nodes stay out, as Max's export does.
    if (o instanceof THREE.LineSegments && !o.layers.isEnabled(LAYER.content)) drop.push(o);
    // Shapes (a Loft's profile and path, a Line) are drawn as lines; Max's export leaves a spline out unless it renders
    // as a mesh, and a .glb's line primitives drew as stray wires.
    else if (o instanceof THREE.Line) drop.push(o);
    // Light icons and the views' preview lights aren't the model (glTF's punctual lights are later).
    else if (!o.visible || o.userData.helper) drop.push(o);
    else if ((o instanceof THREE.Mesh || o instanceof THREE.Line) && outside(o)) drop.push(o);
  });
  for (const o of drop) o.removeFromParent();
  const { clip, leftOut } = bakedAnimation(root);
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
  return { bytes: new Uint8Array(result as ArrayBuffer), leftOut };
}

// Autosave, in the browser's own storage (the origin private file system), every few seconds of quiet after a change.
// Not in a shared scene: the room keeps that.
//
// One autosave a tab, as a scene belongs to its window in Max and Autoback is a net to recover from (tabs
// after a while showed the same model: one shared autosave let the last tab to save win, and a
// reload brought back another tab's scene, which wiped an agent's work mid-run). Each tab is a session: its id kept for
// the tab (sessionStorage, which a reload keeps and another tab doesn't share), its scene in sessions/<id>.3js with a
// line about it in <id>.json, and a lock held while the tab is open (Web Locks), so other tabs know it is live.
// Opening: this tab's own session if it has one (a reload, or a tab the browser reopens); a duplicated tab (the same id,
// its lock held by the original) starts from a copy under a new id; a new tab starts empty (a scene
// belongs to its tab; a new tab taking up a closed one's scene surprised). The copy is a net, not a save: a scene saved to
// a file is the file, and Save writes it; nothing writes into it by itself (Max's Autoback never touches the .max). File >
// Recover Scene lists only what would otherwise be lost: scenes with changes no file holds, from tabs no longer open (or
// this tab's before a New or an Open), the 12 most recent; a session no tab holds is kept a week (pruneSessions).
const LEGACY_AUTOSAVE = "autosave.3js";
const SESSIONS = "sessions";
const KEEP_SESSIONS = 12;
/** How long a session no tab holds is kept, whatever it holds. */
const KEEP_DAYS = 7;
/** Whether the session this tab claimed took up the one shared autosave of before sessions. */
let claimedLegacy = false;
const SESSION_KEY = "3js-studio:session";
const LOCK = "3js-studio:session:";
let sessionId = "";
const newSessionId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
/** A session as Recover lists it. */
export interface SessionInfo {
  id: string;
  name: string;
  savedAt: number;
  objects: number;
  /** A few of its objects' names, to tell unsaved scenes apart. */
  sample: string[];
  /** A host's asset it holds: "host: file". */
  asset?: string;
  /** Changes no file holds: the only sessions Recover lists. */
  unsaved: boolean;
  /** Open in a tab now (this one or another). */
  live: boolean;
  /** This tab's own. */
  mine: boolean;
}
let savedVersion = 0;
/** The scene's version when last saved to or opened from a .3js file; -1 when no file holds it. */
const fileVersion = ref(-1);
/** The scene has changes no file holds (the dot by its name in the top bar). */
export const unsavedChanges = computed(() => editVersion.value !== fileVersion.value && Object.keys(model.doc.nodes).length > 0);
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
/** Set by the multiplayer client: a shared scene isn't autosaved here. */
export const autosavePaused = ref(false);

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

/** The lock this tab holds, let go when it moves to another session. */
let releaseLock: (() => void) | null = null;
/** Holds a session's lock while this tab is on it; false when another tab holds it. */
function holdSession(id: string): Promise<boolean> {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((held) => {
    void navigator.locks.request(LOCK + id, { ifAvailable: true }, (lock) => {
      held(!!lock);
      if (!lock) return undefined;
      return new Promise<void>((release) => {
        releaseLock?.();
        releaseLock = release;
      });
    });
  });
}

/**
 * This tab moves to a new session before its scene is replaced (File > New, Open, a link, a recovered scene), so the one it had stays
 * as last saved and listed in Recover, rather than being written over.
 */
async function startNewSession(): Promise<void> {
  await flushAutosave();
  if (sessionId && !Object.keys(model.doc.nodes).length) return;
  sessionId = newSessionId();
  await holdSession(sessionId);
  remember();
}

/** Every saved session, newest first. */
export async function listSessions(): Promise<SessionInfo[]> {
  const dir = await sessionsDir();
  const live = await liveSessions();
  const out: SessionInfo[] = [];
  // Those on disk (dev) that this browser doesn't keep: another browser's, or one started afresh.
  const onDisk = await diskSessions();
  if (!dir) return onDisk.map((info) => ({ id: info.id, name: info.name || "Untitled", ...(info.asset && { asset: info.asset }), savedAt: info.savedAt ?? 0, objects: info.objects ?? 0, sample: info.sample ?? [], unsaved: info.unsaved ?? true, live: live.has(info.id), mine: info.id === sessionId })).sort((a, b) => b.savedAt - a.savedAt);
  for await (const [name, entry] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (entry.kind !== "file" || !name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    try {
      const info = JSON.parse(await (await (entry as FileSystemFileHandle).getFile()).text()) as { name?: string; asset?: string; savedAt?: number; objects?: number; sample?: string[]; unsaved?: boolean };
      out.push({ id, name: info.name || "Untitled", ...(info.asset && { asset: info.asset }), savedAt: info.savedAt ?? 0, objects: info.objects ?? 0, sample: info.sample ?? [], unsaved: info.unsaved ?? true, live: live.has(id), mine: id === sessionId });
    } catch {
      // A line half-written by a tab closing: its scene is listed again with the next save.
    }
  }
  const here = new Set(out.map((s) => s.id));
  for (const info of onDisk)
    if (!here.has(info.id)) out.push({ id: info.id, name: info.name || "Untitled", ...(info.asset && { asset: info.asset }), savedAt: info.savedAt ?? 0, objects: info.objects ?? 0, sample: info.sample ?? [], unsaved: info.unsaved ?? true, live: live.has(info.id), mine: info.id === sessionId });
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

async function readSession(id: string): Promise<Uint8Array | null> {
  const dir = await sessionsDir();
  try {
    if (dir) return new Uint8Array(await (await (await dir.getFileHandle(`${id}.3js`)).getFile()).arrayBuffer());
  } catch {
    // Not in this browser: on disk, perhaps.
  }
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
export async function recoverable(): Promise<SessionInfo[]> {
  return (await listSessions()).filter((s) => !s.live && !s.mine && s.unsaved && s.objects > 0);
}

/**
 * Sessions no tab holds are let go after a week, unless they hold work no file has and are among the 12 most recent of
 * those. Not sooner: a tab the browser put to sleep (Chrome's Memory Saver) or hasn't loaded yet after a restore holds no
 * lock and looks closed, and lost its scene when its session was pruned the moment it was clean (a review, 2026-12-08).
 * The file a session was saved to goes with it.
 */
async function pruneSessions(): Promise<void> {
  const dir = await sessionsDir();
  if (!dir) return;
  const keep = new Set((await recoverable()).slice(0, KEEP_SESSIONS).map((s) => s.id));
  const weekAgo = Date.now() - KEEP_DAYS * 86400000;
  const sessions = await listSessions();
  const drop = sessions.filter((s) => !s.live && !s.mine && !keep.has(s.id) && s.savedAt < weekAgo);
  pruneJournals(new Set(sessions.filter((s) => !drop.includes(s)).map((s) => s.id).concat(sessionId)));
  for (const s of drop) {
    for (const ext of [".3js", ".json"])
      try {
        await dir.removeEntry(s.id + ext);
      } catch {
        // Already gone.
      }
    await handleStore<unknown>("readwrite", (store) => store.delete(s.id) as IDBRequest<unknown>);
  }
}

/**
 * Which session this tab is: its own after a reload, a copy's new id when duplicated, else a new one. Returns the bytes
 * to open, if any.
 */
async function claimSession(): Promise<Uint8Array | null> {
  let own: string | null = null;
  try {
    own = sessionStorage.getItem(SESSION_KEY);
  } catch {
    // No session storage: a new session each load.
  }
  // A reload asks for its own lock while the page before may not have let it go yet: asked again for about a second
  // before the tab is taken for a duplicate (which would give a reload a new session, losing its file and its scene's
  // saved state).
  let held = false;
  for (let k = 0; own && !held && k < 5; k++) {
    held = await holdSession(own);
    if (!held && k < 4) await new Promise((r) => setTimeout(r, 250));
  }
  if (own && held) {
    sessionId = own;
    return readSession(own);
  }
  if (own) {
    // A duplicated tab: the original holds the id; this one starts from a copy that saves on its own.
    sessionId = newSessionId();
    await holdSession(sessionId);
    remember();
    return readSession(own);
  }
  sessionId = newSessionId();
  await holdSession(sessionId);
  remember();
  // The one autosave every tab shared before sessions: taken up once, as the first session.
  const root = await storageDir();
  try {
    const legacy = await root!.getFileHandle(LEGACY_AUTOSAVE);
    const bytes = new Uint8Array(await (await legacy.getFile()).arrayBuffer());
    await root!.removeEntry(LEGACY_AUTOSAVE);
    claimedLegacy = true;
    return bytes;
  } catch {
    return null;
  }
}
const remember = () => {
  try {
    sessionStorage.setItem(SESSION_KEY, sessionId);
  } catch {
    // No session storage.
  }
};

// The edits since the last autosave, so a reload or a closed tab never loses them. The autosave packs the whole scene
// (2 s for a 44 MB one, on the page's thread), so it waits three seconds after an edit, and up to a minute while a render
// runs, whose frames that packing would stall; a reload in that wait lost the edits. Each edit is noted here as the
// paths it wrote, in memory (a drag noted once), and when the page is hidden or goes (pagehide, visibilitychange: a
// reload, a closed tab, another app) the note is written to localStorage at once, synchronously, which finishes where
// an asynchronous write wouldn't. The tab's next load (Recover, for a closed tab) applies it over the autosave, in order:
// what the autosave already had is written again to the same values. An autosave that lands drops what it holds.
// An image added in that wait comes back named but without its bytes, which only the autosave carries.
const JOURNAL = "3js-studio:unsaved-edits:";
let journal: { path: string; value?: unknown; v: number }[] = [];
model.onChange((changes, cause) => {
  if (cause === "animate") return;
  if (cause === "load") {
    journal = [];
    return;
  }
  if (autosavePaused.value) return;
  for (const c of changes) {
    const last = journal.at(-1);
    if (last?.path === c.path) Object.assign(last, { value: c.after, v: editVersion.value });
    else journal.push({ path: c.path, value: c.after, v: editVersion.value });
  }
});
/** The note of unsaved edits written for this session, at once (localStorage is synchronous), or removed when there are none. */
function keepJournal(): void {
  if (!sessionId || autosavePaused.value) return;
  try {
    if (journal.length) localStorage.setItem(JOURNAL + sessionId, JSON.stringify(journal.map(({ path, value }) => ({ path, value }))));
    else localStorage.removeItem(JOURNAL + sessionId);
  } catch {
    // Too large for localStorage, or none: the autosave alone, as before.
  }
}
addEventListener("pagehide", keepJournal);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") keepJournal();
  else if (sessionId)
    try {
      // Back in view: the journal in memory goes on, and the note written is stale.
      localStorage.removeItem(JOURNAL + sessionId);
    } catch {
      // No localStorage.
    }
});
/** A session's note of unsaved edits, applied over its scene just opened (no undo step); answers how many writes. */
function applyJournal(id: string): number {
  let writes: { path: string; value?: unknown }[] = [];
  try {
    writes = JSON.parse(localStorage.getItem(JOURNAL + id) ?? "[]") as typeof writes;
    localStorage.removeItem(JOURNAL + id);
  } catch {
    return 0;
  }
  if (!Array.isArray(writes) || !writes.length) return 0;
  // Heard as from elsewhere: not an undo step, and every view and the next autosave follow.
  model.applyRemote(writes as never);
  return writes.length;
}
/** Notes left by sessions no longer kept. */
function pruneJournals(kept: Set<string>): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(JOURNAL) && !kept.has(key.slice(JOURNAL.length))) localStorage.removeItem(key);
  } catch {
    // No localStorage.
  }
}

let autosaving = false;
/** How long an autosave waits for a render: packing a 44 MB scene took 2 s of each frame of a rendered sequence. */
const RENDER_WAIT_MS = 60_000;
let waitingSince = 0;

async function autosave() {
  autosaveTimer = null;
  if (autosavePaused.value || model.inProgress) return;
  // One at a time: an older save finishing last would overwrite a newer one.
  if (autosaving) {
    autosaveTimer = setTimeout(() => void autosave().catch(() => {}), 1000);
    return;
  }
  if (beforeReload.busy.some((b) => b() === "the render")) {
    waitingSince ||= Date.now();
    if (Date.now() - waitingSince < RENDER_WAIT_MS) {
      autosaveTimer = setTimeout(() => void autosave().catch(() => {}), 1000);
      return;
    }
  }
  waitingSince = 0;
  autosaving = true;
  try {
    await writeAutosave();
  } finally {
    autosaving = false;
  }
}

async function writeAutosave() {
  const dir = await storageDir();
  if (!dir) return;
  // A tab with no session yet (one opened on a shared scene, then left: it never claimed one) takes one now, or its
  // work would never be kept (a review, 2026-12-08).
  if (!sessionId) {
    sessionId = newSessionId();
    await holdSession(sessionId);
    remember();
  }
  // The session this write is for: File > New may move the tab to another while the scene is being written, and the
  // old scene's bytes must not land in the new session.
  const id = sessionId;
  const version = editVersion.value;
  // A file object whose drawing isn't here (a hot update dropped the opened file from memory, 2026-11-20) would be
  // saved without it, over the autosave that has it: held back until the scene is whole again.
  // Said where it shows: a scene saved with such an object (its drawing lost before the save) would hold autosave for
  // good, and a console line went unseen.
  const imports = Object.values(model.doc.objects).filter((o) => o.base.kind === "import").map((o) => (o.base as { source: string; index: number }));
  if (imports.some((b) => !meshLibrary.has(importKey(b.source, b.index)))) {
    fileNotice.value = "Autosave is holding: some objects' drawings from their file are missing (reload the page to get them back; delete those objects to save without them). The last autosave still has them.";
    return;
  }
  const kept = Object.fromEntries([...keepers].flatMap(([key, k]) => {
    const value = k.get();
    return value == null ? [] : [[key, value]];
  }));
  const bytes = await sceneFile({ kept });
  const sessions = await sessionsDir();
  if (!sessions || id !== sessionId) return;
  const write = async (name: string, data: Uint8Array | string) => {
    const writable = await (await sessions.getFileHandle(name, { create: true })).createWritable();
    await writable.write(typeof data === "string" ? data : data.slice().buffer);
    await writable.close();
  };
  await write(`${id}.3js`, bytes);
  await toDisk(`${id}.3js`, bytes);
  if (id !== sessionId) return;
  savedVersion = version;
  journal = journal.filter((e) => e.v > version);
  if (document.visibilityState === "hidden") keepJournal();
  await writeSessionLine();
}

/** The session's line for Recover: its name, a few objects, and whether a file holds it. */
async function writeSessionLine(): Promise<void> {
  const sessions = await sessionsDir();
  if (!sessions || !sessionId || autosavePaused.value) return;
  const asset = openAssetNow();
  const line = JSON.stringify({
    name: baseName(),
    // A host's asset by host and file: two hosts' "v2" read alike (a builder recovered another asset's).
    ...(asset && { asset: `${asset.host}: ${asset.file}` }),
    savedAt: Date.now(),
    objects: Object.keys(model.doc.nodes).length,
    sample: Object.values(model.doc.nodes).filter((n) => !n.parent && !n.note && n.layer !== NOTES_LAYER).slice(0, 4).map((n) => n.name),
    unsaved: unsavedChanges.value,
  });
  const writable = await (await sessions.getFileHandle(`${sessionId}.json`, { create: true })).createWritable();
  await writable.write(line);
  await writable.close();
  await toDisk(`${sessionId}.json`, line);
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
async function diskSessions(): Promise<{ id: string; name?: string; asset?: string; savedAt?: number; objects?: number; sample?: string[]; unsaved?: boolean }[]> {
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

watch(editVersion, (v) => {
  if (v === savedVersion || autosavePaused.value) return;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => void autosave().catch(() => {}), 3000);
});

// The dev server's reload for a code change (vite.config.ts fullReloadPlugin): the scene's last changes written first, then
// the page reloads itself. A plain full reload came within the autosave's three seconds of a change and lost it, and a
// script run after the reload found the scene as it was before. At most three seconds.
// The reload a code change asks for writes the autosave first (lib/reloadOnChange.ts listens).
beforeReload.flush = flushAutosave;

/** Writes the autosave now if the scene changed since the last one: before a reload the studio offers. */
export async function flushAutosave(): Promise<void> {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = null;
  while (autosaving) await new Promise((r) => setTimeout(r, 50));
  if (editVersion.value === savedVersion || autosavePaused.value || model.inProgress) return;
  autosaving = true;
  try {
    await writeAutosave();
  } finally {
    autosaving = false;
  }
}

/** Autosave held off because the last scene couldn't be read back: a deliberate New or Open lets it write again. */
let heldByRestore = false;
/** Whether the last scene couldn't be read back and is being kept: what is open is empty, and a New or an Open lets autosave write over it. */
export const restoreHeld = () => heldByRestore;
/** Autosave let write again after a shared room is left, unless a failed restore still holds it (sync/client.ts). */
export function resumeAutosave() {
  autosavePaused.value = heldByRestore;
}
function releaseRestoreHold() {
  if (!heldByRestore) return;
  heldByRestore = false;
  autosavePaused.value = false;
}

/** On opening the studio (not in a shared scene): this tab's scene, or a closed tab's, from autosave (claimSession). */
/**
 * Settled once the tab's last scene is back (or there was none to bring back). Page tools wait on it: a script run the
 * moment a tab reloaded saw an empty scene, and agents took the tab for one that had lost its scene.
 */
let markSceneReady: () => void = () => {};
export const sceneReady = new Promise<void>((resolve) => (markSceneReady = resolve));
/** No restore is coming (a shared room, a linked file): tools go ahead at once. */
export const noRestore = () => markSceneReady();

export async function restoreAutosave(): Promise<void> {
  try {
    await restoreKept();
  } finally {
    markSceneReady();
  }
}

async function restoreKept(): Promise<void> {
  const bytes = await claimSession();
  const line = bytes && sessionId ? (await listSessions()).find((s) => s.id === sessionId) : undefined;
  void pruneSessions();
  if (!bytes) {
    // No scene kept (none yet, or a fresh tab): the views as last left come back all the same. A reload before the
    // tab's first autosave still has its note of edits, over the empty scene.
    if (pendingViews) void frameOpened();
    const writes = sessionId ? applyJournal(sessionId) : 0;
    if (writes) fileNotice.value = "Your last scene's edits, restored. File > New starts over; File > Recover Scene has the others.";
    return;
  }
  let manifest: Awaited<ReturnType<typeof openSceneFile>>;
  try {
    manifest = await openSceneFile("", bytes);
  } catch (error) {
    // A scene saved but not read back (a reload while the page was short of memory came up empty, twice on
    // 2026-11-16): autosave held off, or the first change to the empty scene would write over the one saved.
    console.error("The autosave couldn't be read back; autosave is paused so it isn't overwritten.", error);
    autosavePaused.value = true;
    heldByRestore = true;
    fileNotice.value = "Your last scene couldn't be restored, and autosave is paused so it stays as it was. Reload to try again.";
    return;
  }
  // The scene is back: what the studio kept beside it and the views follow, and a failure there is only said.
  try {
    for (const [key, keeper] of keepers) keeper.restore(manifest.kept?.[key] ?? null);
    // The views as last left, which change without the scene changing (and so without an autosave).
    // The views come back with openSceneFile's framing, which takes the kept ones (pendingViews).
    savedVersion = editVersion.value;
    // Restored as a file left it (a .3js it was saved to and not changed since): still clean.
    if (line && !line.unsaved) fileVersion.value = editVersion.value;
    handle = await keptHandle(sessionId);
    if (handle) fileName.value = handle.name;
    // The edits made after that autosave, before the page went.
    applyJournal(sessionId);
    if (Object.keys(model.doc.nodes).length)
      fileNotice.value = "Your last scene, restored. File > New starts over; File > Recover Scene has the others.";
  } catch (error) {
    console.error("The last scene is back, but what was kept beside it (its views, which asset it is) wasn't.", error);
    savedVersion = editVersion.value;
  }
}

/**
 * A tab opened by a link (`#open=…`) takes a session as any tab does, without restoring it: what it had stays
 * recoverable (this tab's scene before the link goes to Recover, if no file holds it), and what the link opens autosaves.
 */
export async function startSessionForLink(): Promise<void> {
  const bytes = await claimSession();
  if (bytes) {
    // The one shared autosave of before, taken up by this tab and not yet kept as a session: kept now, for Recover. A
    // duplicated tab's bytes are its original's, still open there: not kept again (a review, 2026-12-08).
    const dir = await sessionsDir();
    if (dir && claimedLegacy && !(await readSession(sessionId)))
      try {
        for (const [name, data] of [[`${sessionId}.3js`, bytes], [`${sessionId}.json`, JSON.stringify({ name: "Untitled", savedAt: Date.now(), objects: 1, sample: [], unsaved: true })]] as const) {
          const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
          await writable.write(typeof data === "string" ? data : data.slice().buffer);
          await writable.close();
        }
      } catch {
        // Storage refused: the link opens all the same.
      }
    sessionId = newSessionId();
    await holdSession(sessionId);
    remember();
  }
  void pruneSessions();
}

/** Opens a kept scene in this tab (File > Recover Scene); this tab's own stays recoverable if no file holds it. */
export async function recoverSession(id: string): Promise<void> {
  const bytes = await readSession(id);
  if (!bytes) {
    problem.value = "That scene is no longer kept.";
    return;
  }
  const info = (await listSessions()).find((s) => s.id === id);
  // openFile moves this tab to a new session first when it holds unsaved work, so that stays recoverable.
  await openFile(`${info?.name ?? "Recovered"}.3js`, bytes);
  // The edits that tab made after its last autosave, before it was closed.
  applyJournal(id);
  // Recovered work is still work no file holds.
  fileVersion.value = -1;
  releaseRestoreHold();
  // It is this tab's now, saved with it: no longer lost, so no longer listed (it stayed, and every recovery made a copy).
  await flushAutosave();
  const dir = await sessionsDir();
  if (dir && id !== sessionId)
    for (const ext of [".3js", ".json"])
      try {
        await dir.removeEntry(id + ext);
      } catch {
        // Already gone.
      }
  fileNotice.value = `Recovered ${info?.name ?? "the scene"}: it saves in this tab from now on.`;
}
export const recoverOpen = ref(false);
actions.register("file.recover", () => (recoverOpen.value = !recoverOpen.value));

actions.register("file.new", () => newScene());
// An agent's New (script.ts): the scene's notes kept. By the registry, as script.ts can't import this file (a cycle).
actions.register("file.newKeepingNotes", () => newScene({ keepNotes: true }));
actions.register("file.save", () => void save());
actions.register("file.saveAs", () => void save(true));
actions.register("file.exportGlb", () => void exportGlb());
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
