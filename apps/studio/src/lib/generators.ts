// Host apps' procedural generators, hosted as parametric objects (docs/hosts.md). A host (a game, for one)
// gives the studio one module at development time (vite.config.ts, hosts.local.json): its packages, and how to cook,
// draw, load and save them. Here each package becomes a type of object: a generator node holding its seed and
// settings, its guides ordinary studio objects linked under it (a Point helper, a Line), so every tool the studio has
// works on them. Any edit cooks the generators again, at most once a frame, the world-changing ones first, each
// reading the world through rays and nearest points against the scene's meshes. What they make is drawn in place and
// never kept in the document: the host's JSON is the source of truth, opened and saved as a set piece.
import { documentProblem, type Id, type SceneDocument, type SceneNode, type Value } from "@3js-studio/scene";
import { newId } from "@3js-studio/scene";
import { AssetCooker, type CookedMesh, type CookHost, evaluateGraph, type GraphContext, graphLookupIn, graphReadsScene, objectSpace, operandNodesOf, picksOf, placed } from "@3js-studio/cook";
import { geometryFromThree } from "@open-formats/geo";
import { LAYER } from "@3js-studio/viewport";
import { loadModifiers } from "@open-formats/three-modifiers";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { hosts } from "virtual:studio-hosts";
import { ref, shallowRef, watch } from "vue";

import { builderTypes, type GeneratorType, generatorType, generatorTypes, type HostGuide, type HostGuideSpec, placedScenes, placedVersion, specOf, type V3 } from "./generatorTypes.ts";
import { setRenderMaterial } from "./render/renderMaterial.ts";
import { materialFor, renderTwinOf } from "./materials/build.ts";
import { applyRecipe, COOK_ORDER, MAX_TO_THREE, type Cooked, type GenInstance, guideRecords, type HostModule, mergeInstance, type Pivot, pivotOf, readGuide, recipeFrame, recipeOf, worldMeshes, worldQuery, type WorldQuery } from "./core/hosts.ts";
// The editor's parts are read from its context where they are used (docs/embedding.md): studio.ts imports this module,
// so the context isn't there yet while this one loads.
import { editor } from "./studio.ts";
import { cameraNamed } from "./cameraMaps.ts";
import { forgetReaders, sceneReaders, scheduleReaders } from "./graphContext.ts";

export type { GenInstance } from "./core/hosts.ts";

interface LoadedHost {
  name: string;
  root: string;
  setpieces: boolean;
  module: HostModule;
  materials: ReturnType<HostModule["materials"]>;
}

export const loaded = new Map<string, LoadedHost>();
let hostsLoaded: () => void = () => {};
/** Resolved once every host has loaded or failed to: what a link to a host's file waits for. */
export const hostsReady = new Promise<void>((resolve) => (hostsLoaded = resolve));
/** Why a host didn't load, for the Set Pieces window. */
export const hostProblems = ref<string[]>([]);
/** The hosts with set pieces, for the Set Pieces window. */
export const hostNames = shallowRef<string[]>([]);
/** The hosts with assets (scene documents), for the same window. */
export const assetHostNames = shallowRef<string[]>([]);

/** What a host with no module stands for: no packages, no set pieces' generators, plain materials. */
function emptyHost(): HostModule {
  const plain = new THREE.MeshStandardMaterial();
  return {
    packages: [],
    load: () => ({ generators: [] }),
    save: (setpiece) => setpiece,
    cookInstance: () => null,
    meshOf: () => ({ still: null, swaying: null }),
    materials: () => ({ game: { still: plain, swaying: plain }, plain }),
  };
}

/** Loads every host's module and registers its packages; one that fails is said, the rest still load. */
async function loadHosts() {
  const types = new Map(generatorTypes.value);
  for (const h of hosts) {
    try {
      // A host with assets only (no module): no generators, nothing of its own to draw them with.
      const module = ((await h.load()) as HostModule | null) ?? emptyHost();
      const host: LoadedHost = { name: h.name, root: h.root, setpieces: h.setpieces, module, materials: module.materials() };
      loaded.set(h.name, host);
      for (const pkg of module.packages) types.set(pkg.id, { host: h.name, pkg, spec: specOf(pkg) });
    } catch (error) {
      hostProblems.value = [...hostProblems.value, `${h.name} didn't load: ${error instanceof Error ? error.message : String(error)}`];
      console.error(`3js Studio: the host ${h.name} didn't load`, error);
    }
  }
  generatorTypes.value = types;
  hostNames.value = [...loaded.values()].filter((h) => h.setpieces).map((h) => h.name);
  assetHostNames.value = hosts.filter((h) => h.assets && loaded.has(h.name)).map((h) => h.name);
  // Recipes run on the modifier engine: a scene restored at start would otherwise cook before it is there.
  await loadModifiers().catch((error: unknown) => console.error("3js Studio: the modifier engine didn't load; recipes won't cook", error));
  // The scene may already be a set piece autosave brought back before the hosts were here.
  schedule();
  // A graph's Host Generator waited on them too; its graphs cook again whether or not anything else was drawn.
  scheduleReaders();
  hostsLoaded();
}

// ── Guides: the host's shapes as the studio's objects, and back ────────────────────────────────────────────────

/** The generators in the scene: their node, object and registered type. */
function generatorsInScene() {
  const out: { node: SceneNode; type: GeneratorType; base: { type: string; seed: number; params: Record<string, Value>; guides: Record<string, Id> } }[] = [];
  for (const node of Object.values(editor.model.doc.nodes)) {
    const base = node.object ? editor.model.doc.objects[node.object]?.base : undefined;
    if (base?.kind !== "generator") continue;
    const type = generatorType(base.type);
    if (type) out.push({ node, type, base });
  }
  return out;
}

/** A generator as the host keeps it: guides read from the scene, any missing taken from where the package starts. */
function instanceOf(g: ReturnType<typeof generatorsInScene>[number]): GenInstance {
  const guides: Record<string, HostGuide> = {};
  for (const spec of g.type.pkg.guides) {
    const id = g.base.guides[spec.key];
    const node = id ? editor.model.doc.nodes[id] : undefined;
    const guide = readGuide(spec, node?.object ? editor.model.doc.objects[node.object] : undefined, id ? editor.sceneView.groupOf(id) : undefined) ?? g.type.pkg.start[spec.key];
    if (guide) guides[spec.key] = guide;
  }
  const modifiers = recipeOf((g.node.object ? editor.model.doc.objects[g.node.object]?.modifiers : [])?.map((m) => editor.model.doc.modifiers[m]) ?? []);
  const pivot = modifiers.length ? pivotOfNode(g.node.id) : null;
  return { id: g.node.name, package: g.base.type, seed: g.base.seed, params: { ...g.base.params }, guides, ...(modifiers.length ? { modifiers } : {}), ...(pivot ? { pivot } : {}) };
}

const round = (c: number) => Math.round(c * 1e6) / 1e6 + 0;
/** A generator node's place in the world, where its recipe works (Affect Pivot Only moves it, as in Max); to the micrometre. */
function pivotOfNode(id: Id): Pivot | null {
  const group = editor.sceneView.groupOf(id);
  if (!group) return null;
  group.updateWorldMatrix(true, false);
  const at = new THREE.Vector3();
  const q = new THREE.Quaternion();
  group.matrixWorld.decompose(at, q, new THREE.Vector3());
  const rotation = [q.x, q.y, q.z, q.w].map(round) as [number, number, number, number];
  return { at: [at.x, at.y, at.z].map(round) as Pivot["at"], ...(rotation[3] === 1 ? {} : { rotation }) };
}

/**
 * Places a generator with its guides as one undo step: from a set piece's instance, or a package's start. Its node
 * stands at its pivot (the instance's, or its first guide), where its recipe works; what it cooks is in the world's
 * coordinates wherever the node stands, and lands where its guides are.
 */
export function placeGenerator(type: string, instance?: GenInstance): Id | null {
  const t = generatorType(type);
  if (!t) return null;
  const id = newId();
  const objectId = newId();
  const layer = editor.model.doc.layers[editor.model.doc.currentLayer] ? editor.model.doc.currentLayer : Object.keys(editor.model.doc.layers)[0]!;
  const taken = new Set(Object.values(editor.model.doc.nodes).map((n) => n.name));
  let name = instance?.id ?? `${t.pkg.id}-1`;
  for (let k = 2; !instance && taken.has(name); k++) name = `${t.pkg.id}-${k}`;
  const params: Record<string, Value> = Object.fromEntries(t.pkg.params.map((p) => [p.key, (instance?.params[p.key] ?? p.value) as Value]));
  const guides: Record<string, Id> = {};
  const pivot = instance?.pivot ?? pivotOf(instance?.guides ?? t.pkg.start, t.pkg.guides);
  const rotation = pivot.rotation ?? [0, 0, 0, 1];
  const under = recipeFrame(pivot).multiply(MAX_TO_THREE.clone().invert());
  editor.model.transact(`Create ${t.pkg.name}`, () => {
    editor.model.set(`object:${objectId}`, { id: objectId, base: { kind: "generator", type, seed: instance?.seed ?? 1, params, guides: {} }, modifiers: [] });
    editor.model.set(`node:${id}`, { id, name, parent: null, object: objectId, layer, wireColor: "#d6cf86", transform: { position: [...pivot.at], rotation: [...rotation], scale: [1, 1, 1] } });
    for (const spec of t.pkg.guides) {
      const guide = instance?.guides[spec.key] ?? t.pkg.start[spec.key];
      if (!guide) continue;
      const made = guideRecords(guide, spec, `${name} ${spec.label}`, id, layer, under);
      editor.model.set(`object:${made.node.object}`, made.object as never);
      editor.model.set(`node:${made.node.id}`, made.node);
      guides[spec.key] = made.node.id;
    }
    editor.model.set(`object:${objectId}/base/guides`, guides);
    // A recipe's modifiers, from the set piece: records on the generator's stack, bottom first.
    const ids = (instance?.modifiers ?? []).map(({ type: kind, enabled, ...settings }) => {
      const mid = newId();
      editor.model.set(`modifier:${mid}`, { id: mid, type: kind, params: settings as Record<string, Value>, enabled: enabled !== false });
      return mid;
    });
    if (ids.length) editor.model.set(`object:${objectId}/modifiers`, ids);
  });
  return id;
}

// ── Cooking ───────────────────────────────────────────────────────────────────────────────────────────────────

interface Drawn {
  group: THREE.Group;
  key: string;
  /** Counts its cooks: the generators after a world-changing one read it in their key. */
  version: number;
}
/** Each generator node's drawing (a group sceneView hangs under it) and what it was cooked from. */
const drawn = new Map<Id, Drawn>();
/** Bumped when anything but a generator or its guides changes: the generators that read the world look again. */
let worldVersion = 0;
let frame = 0;
/** Generators whose last cook failed, by node: its message, for the Modify panel. */
export const cookProblems = shallowRef(new Map<Id, string>());
/** What each generator's package said of its last cook (its stages and their times), shown under its settings. */
export const cookStats = shallowRef(new Map<Id, string>());

/** The drawing sceneView hangs under a generator's node: kept by node, its contents swapped as it cooks. */
export function generatedParts(node: SceneNode): THREE.Object3D | null {
  const base = node.object ? editor.model.doc.objects[node.object]?.base : undefined;
  if (base?.kind !== "generator" && base?.kind !== "output" && base?.kind !== "scene") return null;
  let d = drawn.get(node.id);
  if (!d) {
    const group = new THREE.Group();
    group.name = `${node.name} (generated)`;
    group.userData.studioId = node.id;
    // What exports find it by: it stands in the world, whatever its node does (files.ts' exportGlb).
    group.userData.generated = true;
    // It stands in the world wherever sceneView hangs it (under its node): its world matrix stays the identity.
    group.matrixAutoUpdate = false;
    group.matrixWorldAutoUpdate = false;
    d = { group, key: "", version: 0 };
    drawn.set(node.id, d);
    schedule();
  }
  return d.group;
}

function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    cookAll();
  });
}

/**
 * Cooks what changed, as the host app does: world-changing generators first, each meeting only what those before it built;
 * then the rest. A generator cooks again when its instance changes, or, if it reads the world, when the world does: an
 * edit to anything else in the scene, or a world-changing one before it cooking again or being hidden or shown.
 */
function cookAll() {
  const gens = generatorsInScene();
  gens.sort((a, b) => COOK_ORDER[a.type.pkg.kind] - COOK_ORDER[b.type.pkg.kind]);
  /** The world-changing generators passed so far, and what each stood at (its cooks, whether it is shown). */
  const before = new Set<Id>();
  let built = "";
  /** The world as the next reader meets it; dropped as each world-changing generator is passed. */
  let world: WorldQuery | null = null;
  let problems = cookProblems.value;
  let any = false;
  for (const g of gens) {
    const d = drawn.get(g.node.id);
    const host = loaded.get(g.type.host);
    const outputs = outputsOf(g.node.id);
    if (d && host?.module.cookParts && outputs.length) {
      // A builder with named outputs: cooked through the cooker, as the host app cooks the asset.
      if (cookBuilder(g.node.id, outputs, host, d)) any = true;
      // cookBuilder set its problem on cookProblems itself: carry on from there.
      problems = cookProblems.value;
    } else if (d && host) {
      const instance = instanceOf(g);
      const reads = g.type.pkg.kind !== "renderer";
      const key = `${JSON.stringify(instance)}|${reads ? `${worldVersion}|${built}` : ""}`;
      if (key !== d.key) {
        d.key = key;
        any = true;
        let problem = "";
        try {
          if (reads) world ??= worldQuery(worldMeshes(editor.sceneView.root, before));
          // The host cooks the package alone; the studio runs the stack on what it gives.
          const { modifiers, ...plain } = instance;
          const cooked = host.module.cookInstance(plain, reads ? (world ?? undefined) : undefined);
          if ((cookStats.value.get(g.node.id) ?? "") !== (cooked?.stats ?? "")) {
            const next = new Map(cookStats.value);
            if (cooked?.stats) next.set(g.node.id, cooked.stats);
            else next.delete(g.node.id);
            cookStats.value = next;
          }
          draw(d, g.node.id, host, cooked, modifiers ?? [], recipeFrame(instance.pivot ?? pivotOf(instance.guides, g.type.pkg.guides)));
          d.version++;
        } catch (error) {
          problem = error instanceof Error ? error.message : String(error);
          // Tried again at the next pass, not only when its inputs change.
          d.key = "";
          console.error(`3js Studio: ${g.node.name} didn't cook`, error);
        }
        if ((problems.get(g.node.id) ?? "") !== problem) {
          problems = new Map(problems);
          if (problem) problems.set(g.node.id, problem);
          else problems.delete(g.node.id);
        }
      }
    }
    // What it built is now part of the world: those after it look again when it changes.
    if (g.type.pkg.kind === "world-changing") {
      before.add(g.node.id);
      built += `${g.node.id}:${d?.version ?? 0}:${d ? shown(d.group) : false};`;
      world = null;
    }
  }
  cookProblems.value = problems;
  // Builders: generators no package names, that a host cooks into named parts (an asset's skip).
  for (const node of Object.values(editor.model.doc.nodes)) {
    const base = node.object ? editor.model.doc.objects[node.object]?.base : undefined;
    if (base?.kind !== "generator" || generatorType(base.type)) continue;
    const host = builderHost(base.type);
    const d = drawn.get(node.id);
    if (host && d && cookBuilder(node.id, outputsOf(node.id), host, d)) any = true;
  }
  // Scenes placed in this one (instances), cooked from their files.
  for (const node of Object.values(editor.model.doc.nodes)) {
    const base = node.object ? editor.model.doc.objects[node.object]?.base : undefined;
    const d = drawn.get(node.id);
    const host = assetHost();
    if (base?.kind !== "scene" || !d) continue;
    if (host) {
      if (cookPlaced(node.id, host, d)) any = true;
    } else if (!cookProblems.value.has(node.id)) {
      // Said, not drawn empty: a placed scene is read from a host app's folder, and none with one is loaded.
      cookProblems.value = new Map(cookProblems.value).set(node.id, `${node.name}: no host app with scenes is loaded, so ${base.file} can't be read`);
    }
  }
  for (const [id, d] of drawn)
    if (!editor.model.doc.nodes[id]) {
      clearGroup(d.group);
      drawn.delete(id);
    }
  if (any) editor.viewports.value?.requestRender();
  // What generators drew is world to the graphs that read it.
  if (any) scheduleReaders();
  // What reads them (a Conform aimed at a builder's output) runs again on what was drawn.
  if (redrawn.size) {
    const ids = [...redrawn];
    redrawn.clear();
    editor.sceneView.generatedChanged(ids);
  }
}

/** Nodes drawn again this pass. */
const redrawn = new Set<Id>();

/** A node's drawn mesh merged, in the world, for a Conform aimed at it (sceneView's `generatedMesh`). */
const merged = new Map<Id, { version: number; geometry: THREE.BufferGeometry }>();
function generatedMesh(node: Id): { version: number; geometry: THREE.BufferGeometry } | null {
  const d = drawn.get(node);
  if (!d) return null;
  const held = merged.get(node);
  if (held?.version === d.version) return held;
  d.group.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  d.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry.getAttribute("position")) return;
    const g = new THREE.BufferGeometry().setAttribute("position", mesh.geometry.getAttribute("position").clone());
    if (mesh.geometry.index) g.setIndex(mesh.geometry.index.clone());
    parts.push(g.applyMatrix4(mesh.matrixWorld));
  });
  if (!parts.length) return null;
  const geometry = parts.length === 1 ? parts[0]! : mergeGeometries(parts.map((g) => (g.index ? g : g.setIndex([...Array(g.getAttribute("position").count).keys()]))));
  if (!geometry) return null;
  held?.geometry.dispose();
  const out = { version: d.version, geometry };
  merged.set(node, out);
  return out;
}

/** The host that cooks a builder type, found once and kept for the stack's label. */
function builderHost(type: string): LoadedHost | undefined {
  const known = builderTypes.value.get(type);
  if (known) return loaded.get(known);
  const host = [...loaded.values()].find((h) => h.module.cookParts && h.module.guidesOf?.(type) !== undefined);
  if (host) builderTypes.value = new Map(builderTypes.value).set(type, host.name);
  return host;
}

/** A generator's output nodes (a builder's named parts), linked under it. */
function outputsOf(id: Id): Id[] {
  const doc = editor.model.doc;
  return Object.values(doc.nodes).flatMap((n) => (n.parent === id && n.object && doc.objects[n.object]?.base.kind === "output" ? [n.id] : []));
}

/** The cooker's view of a host: its own `guidesOf` (which knows its builders), else its packages'; its scene files. */
const cookHostOf = (host: LoadedHost): CookHost => ({
  guidesOf: (type) => host.module.guidesOf?.(type) ?? generatorType(type)?.pkg.guides,
  cookParts: (input) => host.module.cookParts!(input),
  sceneOf: (file) => assetDocOf(host, file),
});

// ── Scenes placed in a scene (instances) ──────────────────────────────────────────────────────────────────────────────────

/** The host whose scenes a scene places: the one with an assets folder (docs/hosts.md, "Assets"). */
/**
 * The host a placed scene's file is read from: the open asset's (a game's room places its own furniture), else
 * the first with assets. It was always the first, so a second host's scenes were looked for in the first's folder and
 * drew nothing, unsaid.
 */
function assetHost(): LoadedHost | undefined {
  const own = placedScenes.host();
  if (own && loaded.has(own)) return loaded.get(own);
  const name = hosts.find((h) => h.assets && loaded.has(h.name))?.name;
  return name ? loaded.get(name) : undefined;
}

/** Scene documents read from the host's folder, by file: null while one is on its way, or when it isn't there. */
const assetDocs = new Map<string, SceneDocument | null>();
/** The scene files on their way, and those that came back missing or damaged (with why). */
const loadingScenes = new Set<string>();
export const scenesLoading = () => loadingScenes.size;
const badScenes = new Map<string, string>();
/** Counts documents arriving, so what places them cooks again. */
let assetsArrived = 0;

/** A placed scene's document, as the cooker asks for it: at once if here, else fetched, and its placers cooked again. */
function assetDocOf(host: LoadedHost, file: string): SceneDocument | null {
  const key = `${host.name}/${file}`;
  if (assetDocs.has(key)) return assetDocs.get(key)!;
  assetDocs.set(key, null);
  loadingScenes.add(file);
  void fetch(`/@hosts/${encodeURIComponent(host.name)}/assets/${file.split("/").map(encodeURIComponent).join("/")}`)
    .then(async (got) => (got.ok ? ((await got.json()) as SceneDocument) : (badScenes.set(file, "isn't in the host's folder"), null)))
    .catch(() => (badScenes.set(file, "couldn't be read"), null))
    .then((doc) => {
      const wrong = doc && documentProblem(doc);
      if (wrong) badScenes.set(file, `isn't a valid scene (${wrong})`);
      else if (doc) badScenes.delete(file);
      loadingScenes.delete(file);
      assetDocs.set(key, doc && !wrong ? doc : null);
      assetsArrived++;
      placedVersion.value++;
      schedule();
    });
  return null;
}

placedScenes.docOf = (file) => {
  const host = assetHost();
  return host ? assetDocOf(host, file) : null;
};

/** Forgets the scene documents read so far: a save or a new version may have changed one. */
export function forgetPlacedAssets(): void {
  assetDocs.clear();
  badScenes.clear();
  assetsArrived++;
  placedVersion.value++;
  schedule();
}

/**
 * Cooks a node that places another scene (an instance), with the cooker, as the app will: its meshes where the node stands, its pieces
 * drawn in place (what moves them is the app's). Again when the node, the scene's unit or the documents read change.
 */
function cookPlaced(id: Id, host: LoadedHost, d: Drawn): boolean {
  const doc = editor.model.doc;
  const node = doc.nodes[id];
  // What it reads: the node and its parents (where it stands), its modifiers' settings, and the nodes they take meshes
  // or shapes from, with theirs.
  const chain = (n: Id) => {
    const out: unknown[] = [];
    for (let at = doc.nodes[n]; at; at = at.parent ? doc.nodes[at.parent] : undefined) out.push(at.transform);
    return out;
  };
  const records = (n: Id) => {
    const object = doc.nodes[n]?.object ? doc.objects[doc.nodes[n]!.object!] : undefined;
    return [doc.nodes[n], object, (object?.modifiers ?? []).map((m) => doc.modifiers[m]), chain(n)];
  };
  const read = new Set<Id>();
  const object = node?.object ? doc.objects[node.object] : undefined;
  for (const m of object?.modifiers ?? []) {
    const record = doc.modifiers[m];
    if (record) for (const other of [...operandNodesOf(record), ...((record.params.before as Id[] | undefined) ?? []), ...picksOf(record).map((p) => p.node)]) read.add(other);
  }
  const self = placedScenes.self();
  const key = JSON.stringify([records(id), [...read].map(records), doc.units, assetsArrived, self]);
  if (key === d.key) return false;
  d.key = key;
  let problem = "";
  try {
    const cooker = new AssetCooker(doc, cookHostOf(host), self ? [self] : []);
    const kept = new Set<THREE.BufferGeometry>();
    const meshes = cooker.node(id).map((m) => (kept.add(m.geometry), m));
    const pieces = cooker.placedPieces.filter((p) => p.node === id).flatMap((p) => p.meshes.map((m) => (kept.add(m.geometry), { ...m, geometry: placed(m.geometry, p.pivot) })));
    drawMeshes(d, id, host, [...meshes, ...pieces]);
    // A scene still on its way is said by the cooker as missing, which it isn't yet; one that isn't there, or isn't a
    // scene, is said.
    problem = cooker.problems
      .filter((p) => ![...loadingScenes].some((file) => p.includes(`no scene ${file} here`)))
      .map((p) => p.replace(/no scene (\S+) here/, (all, file: string) => (badScenes.has(file) ? `${file} ${badScenes.get(file)}` : all)))
      .join("; ");
    cooker.dispose(kept);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
    d.key = "";
  }
  if ((cookProblems.value.get(id) ?? "") !== problem) {
    const problems = new Map(cookProblems.value);
    if (problem) problems.set(id, problem);
    else problems.delete(id);
    cookProblems.value = problems;
  }
  return true;
}

/** Places another scene in this one (an instance of it), at the origin, by its file: one undo step; the new node is returned. */
export function placeScene(file: string): Id {
  const doc = editor.model.doc;
  const id = newId();
  const objectId = newId();
  const layer = doc.layers[doc.currentLayer] ? doc.currentLayer : Object.keys(doc.layers)[0]!;
  const stem = file.replace(/\.scene\.json$/, "").replaceAll("/", " ");
  const taken = new Set(Object.values(doc.nodes).map((n) => n.name));
  let name = stem;
  for (let k = 2; taken.has(name); k++) name = `${stem} ${k}`;
  editor.model.transact(`Place ${stem}`, () => {
    editor.model.set(`object:${objectId}`, { id: objectId, base: { kind: "scene", file }, modifiers: [] });
    editor.model.set(`node:${id}`, { id, name, parent: null, object: objectId, layer, wireColor: "#8fb3d9", transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } });
  });
  return id;
}

/**
 * Cooks a builder and its outputs with the cooker (packages/cook), so the studio draws what the host app will: each output
 * under its own node, with its own stack. Again when they or anything else in the scene changed; whether it drew.
 */
function cookBuilder(id: Id, outputs: Id[], host: LoadedHost, d: Drawn): boolean {
  const doc = editor.model.doc;
  const records = (node: Id) => {
    const object = doc.nodes[node]?.object ? doc.objects[doc.nodes[node]!.object!] : undefined;
    return [doc.nodes[node], object, object?.modifiers.map((m) => doc.modifiers[m])];
  };
  // What it reads: itself, its outputs, and the nodes their modifiers take meshes or shapes from (a Conform's target, a
  // picked path), with those nodes' own modifiers; not every edit elsewhere in the scene.
  const read = new Set<Id>();
  for (const node of [id, ...outputs]) {
    const object = doc.nodes[node]?.object ? doc.objects[doc.nodes[node]!.object!] : undefined;
    for (const m of object?.modifiers ?? []) {
      const record = doc.modifiers[m];
      if (!record) continue;
      for (const other of [...operandNodesOf(record), ...((record.params.before as Id[] | undefined) ?? []), ...picksOf(record).map((p) => p.node)]) read.add(other);
    }
  }
  const key = JSON.stringify([records(id), outputs.map(records), [...read].map(records)]);
  if (key === d.key) return false;
  d.key = key;
  let problem = "";
  try {
    const cooker = new AssetCooker(doc, cookHostOf(host));
    // The drawings take the cooker's geometry as it is; it frees the rest.
    const kept = new Set<THREE.BufferGeometry>();
    const take = (node: Id) => cooker.node(node).map((m) => (kept.add(m.geometry), m));
    drawMeshes(d, id, host, take(id));
    for (const out of outputs) {
      const od = drawn.get(out);
      if (od) drawMeshes(od, out, host, take(out));
    }
    problem = cooker.problems.join("; ");
    cooker.dispose(kept);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
    d.key = "";
    console.error(`3js Studio: ${doc.nodes[id]?.name} didn't cook`, error);
  }
  if ((cookProblems.value.get(id) ?? "") !== problem) {
    const problems = new Map(cookProblems.value);
    if (problem) problems.set(id, problem);
    else problems.delete(id);
    cookProblems.value = problems;
  }
  return true;
}

/** A node's drawing swapped for the cooker's meshes, each with the host's material for its key. */
function drawMeshes(d: Drawn, id: Id, host: LoadedHost, meshes: CookedMesh[]) {
  clearGroup(d.group);
  d.version++;
  redrawn.add(id);
  // A placed scene with a host that has no materials of its own (an assets-only host: a game's room) is drawn with
  // the scene's own materials, its material keys being its document's ids: it was drawn with the host's fallback, and
  // rendered black.
  const object = editor.model.doc.nodes[id]?.object;
  const base = object ? editor.model.doc.objects[object]?.base : undefined;
  const placedDoc = !host.module.materialOf && base?.kind === "scene" ? assetDocOf(host, String((base as { file?: unknown }).file ?? "")) : null;
  const ownMaterial = (key: string) => {
    if (!placedDoc || !key) return null;
    const made = materialFor(placedDoc, key);
    return Array.isArray(made) ? (made[0] ?? null) : made;
  };
  for (const m of meshes) {
    const own = ownMaterial(m.material);
    const mesh = new THREE.Mesh(m.geometry, host.module.materialOf?.(m.material) ?? own ?? host.materials.game.still);
    mesh.layers.set(LAYER.content);
    mesh.userData.studioId = id;
    mesh.userData.generatedBy = id;
    setRenderMaterial(mesh, own ? renderTwinOf(own) : host.materials.plain);
    d.group.add(mesh, edgesOf(mesh, id));
  }
}

/** Wire colours' line materials, one each. */
const wires = new Map<string, THREE.LineBasicMaterial>();

/**
 * What a wireframe view draws of a generated mesh: its edges where faces meet at more than 30° (flat runs of triangles
 * left out), in its node's wire colour; picked as the node, as any object's edges are.
 */
function edgesOf(mesh: THREE.Mesh, id: Id): THREE.LineSegments {
  const color = editor.model.doc.nodes[id]?.wireColor ?? "#d6cf86";
  let material = wires.get(color);
  if (!material) wires.set(color, (material = new THREE.LineBasicMaterial({ color })));
  const lines = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30), material);
  lines.layers.set(LAYER.edges);
  lines.userData.studioId = id;
  return lines;
}

/** Whether a drawing is shown: it and everything it hangs under. */
function shown(object: THREE.Object3D) {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

function clearGroup(group: THREE.Group) {
  for (const child of [...group.children]) {
    child.removeFromParent();
    // A Line covers LineSegments too. Materials are the host's, shared, but for what was made with one of its own.
    if (child instanceof THREE.Mesh || child instanceof THREE.Line) child.geometry.dispose();
    if (child.userData.ownMaterial) ((child as THREE.Line).material as THREE.Material).dispose();
  }
}

/** Swaps a generator's drawing for what it just cooked: its still and swaying meshes, and its debug lines. */
function draw(d: Drawn, id: Id, host: LoadedHost, cooked: Cooked | null, modifiers: NonNullable<GenInstance["modifiers"]>, frame: THREE.Matrix4) {
  clearGroup(d.group);
  if (!cooked) return;
  const { still, swaying } = host.module.meshOf(cooked);
  for (const [geometry, material] of [
    [still, host.materials.game.still],
    [swaying, host.materials.game.swaying],
  ] as const) {
    if (!geometry) continue;
    const mesh = new THREE.Mesh(applyRecipe(geometry, modifiers, frame), material);
    mesh.layers.set(LAYER.content);
    mesh.userData.studioId = id;
    mesh.userData.generatedBy = id;
    // What sways is never part of the world another generator meets.
    if (geometry === swaying) mesh.userData.swaying = true;
    // Path tracers take no node materials: the plain one, reading the vertex colours.
    setRenderMaterial(mesh, host.materials.plain);
    d.group.add(mesh, edgesOf(mesh, id));
  }
  if (cooked.debug?.length) {
    const points = cooked.debug.flatMap((line) => line.slice(1).flatMap((p, k) => [...line[k]!, ...p]));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    const lines = new THREE.LineSegments(geometry, DEBUG_LINES);
    lines.layers.set(LAYER.overlay);
    lines.userData.helper = true;
    d.group.add(lines);
  }
}
const DEBUG_LINES = new THREE.LineBasicMaterial({ color: 0x7fc9c4, transparent: true, opacity: 0.5 });

// ── Set pieces ────────────────────────────────────────────────────────────────────────────────────────────────

/** While a set piece opens: its own new scene doesn't drop what it is about to show. */
let opening = false;

/**
 * The set piece open now: its host, its file and its JSON as read, so a save keeps every key it doesn't know; and which
 * generator node came from which of its generators, so each keeps its own keys and order, and those the studio didn't
 * draw (a package it doesn't have) are written back as they were.
 */
export const openSetPiece = shallowRef<{ host: string; file: string; json: Record<string, unknown>; from: Map<Id, number> } | null>(null);

export async function listSetPieces(host: string): Promise<string[]> {
  const got = await fetch(`/@hosts/${encodeURIComponent(host)}/setpieces`);
  return got.ok ? ((await got.json()) as string[]) : [];
}

/** Opens a host's set piece in place of the scene: its surroundings, built by the host, then its generators with their guides. */
export async function openSetPieceFile(hostName: string, file: string): Promise<void> {
  const host = loaded.get(hostName);
  if (!host) throw new Error(`The host ${hostName} isn't loaded.`);
  const got = await fetch(`/@hosts/${encodeURIComponent(hostName)}/setpieces/${encodeURIComponent(file)}`);
  if (!got.ok) throw new Error(`${file}: ${await got.text()}`);
  const json = (await got.json()) as Record<string, unknown>;
  const { generators } = host.module.load(json);
  const { newScene, frameOpened } = await import("./files.ts");
  opening = true;
  try {
    newScene();
  } finally {
    opening = false;
  }
  showReference(host, file.replace(/\.json$/, ""));
  const from = new Map<Id, number>();
  generators.forEach((g, k) => {
    const id = generatorType(g.package) ? placeGenerator(g.package, g) : null;
    if (id) from.set(id, k);
  });
  openSetPiece.value = { host: hostName, file, json, from };
  editor.selection.clear();
  void frameOpened();
}

/** The set piece the studio is writing, so the change the dev server reports for it isn't taken for another's. */
let ownWrite: { host: string; file: string; until: number } | null = null;

/**
 * A host's own files changed (its code, or a set piece another tool wrote): the dev server doesn't hot-update the
 * studio for them (vite.config.ts), so what is cooked is the code as the page loaded it. Said in the Set Pieces
 * window, with a reload that keeps the scene and the set piece open (autosave, and the browser's memory of it).
 */
export const hostChanged = ref<string | null>(null);
import.meta.hot?.on("3js-studio:host-changed", ({ host, file }: { host: string; file: string }) => {
  if (ownWrite && ownWrite.host === host && file.endsWith(`/${ownWrite.file}`) && performance.now() < ownWrite.until) return;
  // A scripted asset is imported fresh each run: the open one runs again (assets.ts), and the rest need no reload.
  if (file.endsWith(".script.ts")) return;
  // The open asset's reference is asked again (a host's tool writes its annotations); a change to data, not code, needs
  // no reload.
  void import("./assets.ts").then(({ openAsset }) => {
    const open = openAsset.value;
    if (open?.host === host) void showAssetReference(host, open.file);
  });
  void import("./cameraViews.ts").then((m) => m.retryBackdrops());
  // A scene this one places, saved elsewhere (its own tab): data, read again and drawn, no reload (a room placing its
  // furniture by reference). The open asset itself still says it changed.
  if (file.endsWith(".scene.json")) {
    let placed = false;
    for (const key of [...assetDocs.keys()])
      if (key.startsWith(`${host}/`) && file.endsWith(`/${key.slice(host.length + 1)}`)) {
        assetDocs.delete(key);
        placed = true;
      }
    if (placed) {
      // A placement cooks again when this count moves (its key, cookPlaced).
      assetsArrived++;
      placedVersion.value++;
      schedule();
      void import("./assets.ts").then(({ openAsset }) => {
        const open = openAsset.value;
        if (open?.host === host && file.endsWith(`/${open.file}`)) hostChanged.value = `${host} changed (${file}). What is drawn here was cooked by its code as the page loaded it.`;
      });
      return;
    }
  }
  if (!/\.(ts|js|mjs|vue)$/.test(file) && !file.endsWith(".scene.json")) return;
  hostChanged.value = `${host} changed (${file}). What is drawn here was cooked by its code as the page loaded it.`;
});

/** Reloads the page to cook with the host's new code, the scene written to autosave first so nothing is lost. */
export async function reloadForHost(): Promise<void> {
  const { flushAutosave } = await import("./files.ts");
  await flushAutosave();
  location.reload();
}

/** Writes the scene's generators back into the set piece open now, every other key of it as it was. */
export async function saveSetPiece(): Promise<string> {
  const open = openSetPiece.value;
  if (!open) throw new Error("No set piece is open.");
  const host = loaded.get(open.host);
  if (!host) throw new Error(`The host ${open.host} isn't loaded.`);
  const held = host.module.load(open.json).generators;
  const placed = new Set(open.from.values());
  const scene = generatorsInScene().filter((g) => g.type.host === open.host);
  const edited = new Map(scene.flatMap((g) => (open.from.has(g.node.id) ? [[open.from.get(g.node.id)!, g] as const] : [])));
  // In the set piece's order: each as edited (gone if deleted here), or as it was if the studio didn't draw it; then the new ones.
  const rows: { instance: GenInstance; node?: Id }[] = [
    ...held.flatMap((g, k) => {
      if (!placed.has(k)) return [{ instance: g }];
      const now = edited.get(k);
      return now ? [{ instance: mergeInstance(g, instanceOf(now)), node: now.node.id }] : [];
    }),
    ...scene.filter((g) => !open.from.has(g.node.id)).map((g) => ({ instance: instanceOf(g), node: g.node.id })),
  ];
  const generators = rows.map((r) => r.instance);
  const kept = held.length - placed.size;
  const json = host.module.save(open.json, generators);
  const mine = (ownWrite = { host: open.host, file: open.file, until: Infinity });
  let put: Response;
  try {
    put = await fetch(`/@hosts/${encodeURIComponent(open.host)}/setpieces/${encodeURIComponent(open.file)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
  } finally {
    // The dev server says the file changed a moment after (its watcher): that one is ours.
    mine.until = performance.now() + 5000;
  }
  if (!put.ok) throw new Error(`${open.file} wasn't saved: ${await put.text()}`);
  const written = (await put.json()) as { path: string; at: string };
  // The file's generators are now these, in this order.
  openSetPiece.value = { ...open, json, from: new Map(rows.flatMap((r, k) => (r.node ? [[r.node, k] as const] : []))) };
  return `Saved ${generators.length} generator${generators.length === 1 ? "" : "s"} to ${written.path} at ${written.at}${kept ? `, ${kept} of them kept as they were (no package here draws them)` : ""}.`;
}

/**
 * A set piece's surroundings, as its host builds them in code: drawn beside the document, not in it (they are the
 * host's, made again on every open, and the Cut's shell alone is 171k vertices a save or an autosave would carry).
 * Frozen in effect: drawn and rendered, met by the generators' world, never selected or edited. A new scene drops them.
 */
const reference = new THREE.Group();
reference.name = "Set piece surroundings";

let referenceAsked = 0;
async function showReference(host: LoadedHost, name: string) {
  const asked = ++referenceAsked;
  let parts: Awaited<ReturnType<NonNullable<HostModule["reference"]>>> = [];
  try {
    parts = (await host.module.reference?.(name)) ?? [];
  } catch (error) {
    hostProblems.value = [...hostProblems.value, `${host.name}'s reference for ${name} failed: ${error instanceof Error ? error.message : String(error)}`];
  }
  // A newer ask (another set piece or asset opened while this one was fetched) wins.
  if (asked !== referenceAsked) return;
  clearGroup(reference);
  for (const part of parts) {
    if ("points" in part) {
      // Closed by its first point again: WebGPU's renderer draws no LineLoop.
      const points = part.closed && part.points.length > 2 ? [...part.points, part.points[0]!] : part.points;
      const geometry = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p)));
      const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: part.colour ?? "#ffcc33" }));
      line.name = part.name;
      line.layers.set(LAYER.content);
      // Drawn by the agent's look too (agentTools.ts draws geometry only, and this belongs to no node).
      line.userData.hostReference = true;
      line.userData.ownMaterial = true;
      reference.add(line);
      continue;
    }
    const mesh = new THREE.Mesh(part.geometry, host.materials.game.still);
    mesh.name = part.name;
    mesh.layers.set(LAYER.content);
    mesh.userData.hostReference = true;
    setRenderMaterial(mesh, host.materials.plain);
    reference.add(mesh);
  }
  if (!reference.parent) editor.sceneView.root.add(reference);
  worldVersion++;
  schedule();
  editor.viewports.value?.requestRender();
}

/** The host asset open now, as the host hooks see it (set when one opens, cleared by another scene). */
let currentAsset: { host: string; file: string } | null = null;
/** Each node's material from its host (`materialFor`), by what it was asked for: the views draw it first. */
const hostMaterials = new Map<Id, { key: string; material: THREE.Material | null }>();

/**
 * A host's own material for a node of its open asset (sceneView's `hostMaterialFor`): what it last gave, asked again
 * when the node's name, extensions or material change; an async answer redraws the node when it comes.
 */
export function hostMaterialFor(node: SceneNode): THREE.Material | null {
  const open = currentAsset;
  const host = open ? loaded.get(open.host) : undefined;
  if (!open || !host?.module.materialFor) return null;
  const key = JSON.stringify([open.file, node.name, node.extensions ?? null, node.material ?? null]);
  const known = hostMaterials.get(node.id);
  if (known?.key === key) return known.material;
  hostMaterials.set(node.id, { key, material: known?.material ?? null });
  let answer: ReturnType<NonNullable<HostModule["materialFor"]>>;
  try {
    answer = host.module.materialFor(node, open.file.replace(/\.scene\.json$/, ""));
  } catch (error) {
    hostProblems.value = [...hostProblems.value, `${host.name}'s material for ${node.name} failed: ${error instanceof Error ? error.message : String(error)}`];
    return known?.material ?? null;
  }
  if (!(answer instanceof Promise)) {
    hostMaterials.set(node.id, { key, material: answer ?? null });
    return answer ?? null;
  }
  void answer.then(
    (material) => {
      if (hostMaterials.get(node.id)?.key !== key) return;
      hostMaterials.set(node.id, { key, material: material ?? null });
      editor.sceneView.redraw([node.id]);
      editor.viewports.value?.requestRender();
    },
    (error) => (hostProblems.value = [...hostProblems.value, `${host.name}'s material for ${node.name} failed: ${error instanceof Error ? error.message : String(error)}`]),
  );
  return known?.material ?? null;
}

/** A layer the studio's views leave free (they use 0 to 8), for a host's own passes. */
const HOST_LAYER = 16;

/** Just before the views draw: the open asset's host prepares what its materials read (a projector's depth). */
export function prepareHosts(renderer: { getRenderTarget(): unknown; setRenderTarget(target: never): void }, scene: THREE.Scene): void {
  const host = currentAsset ? loaded.get(currentAsset.host) : undefined;
  if (!host?.module.prepare) return;
  const target = renderer.getRenderTarget();
  try {
    host.module.prepare({ renderer, scene, camera: (name, aspect) => cameraNamed(name, aspect), layer: HOST_LAYER });
  } catch (error) {
    console.error(`3js Studio: ${host.name}'s prepare failed`, error);
  } finally {
    renderer.setRenderTarget(target as never);
  }
}

/** An asset opened (or restored, or its host's files changed): its host's reference for it, beside it. */
export async function showAssetReference(hostName: string, file: string): Promise<void> {
  await hostsReady;
  const host = loaded.get(hostName);
  // The host's materials for this asset: every node asked again.
  const changedAsset = currentAsset?.host !== hostName || currentAsset.file !== file;
  currentAsset = { host: hostName, file };
  if (changedAsset && host?.module.materialFor) {
    hostMaterials.clear();
    editor.sceneView.redraw(Object.keys(editor.model.doc.nodes));
  }
  if (host?.module.reference) await showReference(host, file.replace(/\.scene\.json$/, ""));
}

/** Registers the actions and the cooking; studio.ts calls it once it has loaded (the two import each other). */
export function registerGenerators(): void {
  editor.actions.register("hosts.setPieces", () => (setPiecesOpen.value = !setPiecesOpen.value));
  editor.sceneView.generatedMesh = generatedMesh;
  // Any edit may move a guide or the world: the generators look at most once a frame. A change to anything but a
  // generator or its guides is a change to the world the world-aware ones read.
  editor.model.onChange((changes, cause) => {
    // Another scene: the set piece's surroundings go with the one they belonged to, unless it is the set piece itself
    // coming back (autosave restoring it after a reload).
    // A new document: what it draws comes after the graphs first cook, so they look again once it has.
    if (cause === "load") {
      forgetReaders();
      setTimeout(scheduleReaders, 600);
    }
    if (cause === "load" && !opening) {
      clearGroup(reference);
      openSetPiece.value = null;
      // Another scene: no host's materials on it until an asset of a host opens again (assets.ts asks).
      currentAsset = null;
      hostMaterials.clear();
    }
    const own = new Set<Id>();
    // A graph reading the scene is its own, as a generator is: its edits don't change the world it reads (they would
    // cook its host generator again for a change below it).
    for (const r of sceneReaders()) {
      own.add(r.object);
      for (const n of r.nodes) own.add(n);
    }
    for (const g of generatorsInScene()) {
      own.add(g.node.id);
      if (g.node.object) own.add(g.node.object);
      for (const guide of Object.values(g.base.guides)) {
        own.add(guide);
        const object = editor.model.doc.nodes[guide]?.object;
        if (object) own.add(object);
      }
    }
    if (changes.some((c) => !own.has(/^(?:node|object):([^/]+)/.exec(c.path)?.[1] ?? ""))) worldVersion++;
    schedule();
    scheduleReaders();
  });
  void loadHosts();
  // studio.ts imports this module, and files.ts imports studio.ts: taken once both have loaded.
  void import("./files.ts").then(({ keepWithAutosave }) =>
    keepWithAutosave("setPiece", {
      get: () => (openSetPiece.value ? { ...openSetPiece.value, from: [...openSetPiece.value.from] } : null),
      restore: (value) => void restoreSetPiece(value),
    }),
  );
}

/** The Set Pieces window, open or closed. */
export const setPiecesOpen = ref(false);

// ── The open set piece across a reload ───────────────────────────────────────────────────────────────────────
// A change to the host's code reloads the page (its module has no hot update). Which set piece the scene is goes into
// the autosave with it (files.ts' keepers), so the reload brings both back together and Save still writes the edits.

/** Takes up the set piece the autosave kept with its scene, once its host is loaded. */
async function restoreSetPiece(value: unknown) {
  const kept = value as { host: string; file: string; json: Record<string, unknown>; from: [Id, number][] } | null;
  if (!kept || typeof kept.host !== "string" || !Array.isArray(kept.from)) return;
  await hostsReady;
  const host = loaded.get(kept.host);
  if (!host) return;
  showReference(host, kept.file.replace(/\.json$/, ""));
  openSetPiece.value = { host: kept.host, file: kept.file, json: kept.json, from: new Map(kept.from) };
}
