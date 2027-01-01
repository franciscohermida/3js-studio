// Host apps' procedural generators, hosted as parametric objects (docs/hosts.md). A host (a game, for one)
// gives the studio one module at development time (vite.config.ts, hosts.local.json): its packages, and how to cook,
// draw, load and save them. Here each package becomes a type of object: a generator node holding its seed and
// settings, its guides ordinary studio objects linked under it (a Point helper, a Line), so every tool the studio has
// works on them. Any edit cooks the generators again, at most once a frame, the world-changing ones first, each
// reading the world through rays and nearest points against the scene's meshes. What they make is drawn in place and
// never kept in the document: the host's JSON is the source of truth, opened and saved as a set piece.
import { changesOnlyNotes, displayFlagsOf, documentProblem, emptyDocument, type Id, metresPerUnit, type ObjectChanges, type Path, placedFilesOf, type SceneDocument, type SceneNode, type Value } from "@3js-studio/scene";
import { newId } from "@3js-studio/scene";
import { AssetCooker, type CookedMesh, type CookHost, drawnFromParts, evaluateGraph, type GraphContext, graphLookupIn, graphReadsScene, objectSpace, operandNodesOf, picksOf } from "@3js-studio/cook";
import { type Asset, type AssetCopy, AssetPool, type Cooked as CookedParts, cookParts } from "@3js-studio/runtime";
import { geometryFromThree } from "@open-formats/geo";
import { LAYER } from "@3js-studio/viewport";
import { loadModifiers } from "@open-formats/three-modifiers";
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { hosts } from "virtual:studio-hosts";
import { ref, shallowRef, watch } from "vue";

import { builderTypes, type GeneratorType, generatorType, generatorTypes, type HostGuide, type HostGuideSpec, placedScenes, placedVersion, specOf, type V3 } from "./generatorTypes.ts";
import { setRenderMaterial } from "./render/renderMaterial.ts";
import { roughBoxes } from "./roughBox.ts";
import { materialFor, renderTwinOf } from "./materials/build.ts";
import { applyRecipe, COOK_ORDER, MAX_TO_THREE, type Cooked, type GenInstance, guideRecords, type HostModule, mergeInstance, type Pivot, pivotOf, readGuide, recipeFrame, recipeOf, worldMeshes, worldQuery, type WorldQuery } from "./core/hosts.ts";
// The editor's parts are read from its context where they are used (docs/embedding.md): studio.ts imports this module,
// so the context isn't there yet while this one loads.
import { compiledForViews, defaultLighting, drawnListeners, editor, isCompiledOn, layoutOf, probeAt, refreshSelection, selected } from "./studio.ts";
import { cameraNamed } from "./cameraMaps.ts";
import { fromCooked } from "./cookMessage.ts";
import { cookPlacement, edgeLines, linesThatCame } from "./placement.ts";
import { type Cook, cookInPool, dropFromPool, type PlacedMesh, type SentParts } from "./cookPool.ts";
import { edgesAnew, intoObject, keepLines, lightsOf, linesOf, type LivePart, partsOf, type Plan, planOf, type PlannedScene, type Wearing } from "./livePlacement.ts";
import { type LightNow, PlacedLights, saidPlacedLights } from "./placedLights.ts";
import { diskLooked, diskScene, placedFromDisk, saidName } from "./project/disk.ts";
import { pathInside } from "./sceneAddresses.ts";
import { giveTangents } from "./sceneView.ts";
import { stillArriving } from "./settled.ts";
import { joinedParts } from "./waiting.ts";
import { askNewer, NewerFile, newerFrom, nowIs, onlyIfStill } from "./newerFile.ts";
import { sceneReaders, scenesSettled, scheduleReaders } from "./graphContext.ts";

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
/** Whether they have: until then a folder that isn't here may only be on its way. */
let hostsHere = false;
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
  hostsHere = true;
  placedVersion.value++;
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
  /** A placed scene's: what is drawn now, which trails `key` while a worker cooks (`cookPlaced`). */
  shown?: { key: string; turn: number; from: THREE.Matrix4; problem: string };
  /** One drawn from its parts: the copy they follow. */
  live?: Live;
  /** Its edits waiting for geometry, oldest first. */
  asks: Ask[];
  /** What a placed scene lights with here. */
  lights: PlacedLights;
}
/** A placement's copy of its scene (livePlacement.ts), and the mesh and lines the views draw of each of its meshes: those of a hidden one are kept out of the group. */
interface Live {
  asset: Asset;
  copy: AssetCopy;
  plan: Plan;
  values: Record<string, Value>;
  changes?: ObjectChanges;
  wire: THREE.LineBasicMaterial;
  drawn: Map<THREE.Mesh, { mesh: THREE.Mesh; lines: THREE.LineSegments | null; part: LivePart; own?: boolean }>;
}
/** A placement as an edit left it, waiting for `needs`, the scenes being cooked for it. */
interface Ask {
  key: string;
  turn: number;
  file: string;
  asset: Asset;
  values: Record<string, Value>;
  changes?: ObjectChanges;
  plan: Plan;
  needs: Set<string>;
  copy?: AssetCopy;
  landing?: boolean;
}
/** Each generator node's drawing (a group sceneView hangs under it) and what it was cooked from. */
const drawn = new Map<Id, Drawn>();
/** Bumped when anything but a generator or its guides changes: the generators that read the world look again. */
let worldVersion = 0;
/** The next pass over what changed, asked for and not made yet. */
let scheduled: { frame: number; timer: ReturnType<typeof setTimeout> } | null = null;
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
    // So do its meshes, made where they stand or placed once (`standBy`): nothing to work out, for thousands of them on every draw.
    group.updateMatrixWorld = () => {};
    d = { group, key: "", version: 0, asks: [], lights: new PlacedLights(node.id) };
    drawn.set(node.id, d);
    schedule();
  }
  return d.group;
}

/** What a node placing a scene lights with, which sceneView hangs beside its drawing. */
export const placedLightsOf = (id: Id): PlacedLights | undefined => drawn.get(id)?.lights;

/** At the next frame, or after a moment where none comes (a hidden tab, a GPU busy with shaders). */
function schedule() {
  if (scheduled) return;
  const go = () => {
    if (!scheduled) return;
    cancelAnimationFrame(scheduled.frame);
    clearTimeout(scheduled.timer);
    scheduled = null;
    cookAll();
  };
  scheduled = { frame: requestAnimationFrame(go), timer: setTimeout(go, 100) };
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
    // Said, not drawn empty: a placed scene is read from a host app's folder, and that one isn't here (or not yet).
    if (!host) {
      if (hostsHere) leaveOut(node.id, d, `${node.name}: places ${base.file} ${noFolder()}`);
    } else if (cookPlaced(node.id, host, d)) any = true;
  }
  for (const [id, d] of drawn)
    if (!editor.model.doc.nodes[id]) {
      if (d.live) dropLive(d);
      clearGroup(d.group);
      for (const ask of d.asks.splice(0)) ask.copy?.dispose();
      if (d.lights.shining.length) relight = true;
      d.lights.dispose();
      drawn.delete(id);
      dropFromPool(`placement:${id}`, true);
      placing.delete(id);
    }
  dropOvertaken();
  if (any) afterDrawing();
  scenesSettled();
}

/** Something was drawn again: the views, the graphs that read the world and what is laid on it follow. */
function afterDrawing() {
  if (relight) {
    relight = false;
    defaultLighting();
    saidPlacedLights();
  }
  editor.sceneView.drawingsChanged();
  editor.viewports.value?.requestRender();
  // What generators drew is world to the graphs that read it.
  scheduleReaders();
  // What reads them (a Conform aimed at a builder's output) runs again on what was drawn.
  if (redrawn.size) {
    const ids = [...redrawn];
    redrawn.clear();
    editor.sceneView.generatedChanged(ids);
  }
}

/** The placed scenes' lights came or went: with none in the scene, the views light it themselves. */
let relight = false;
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

/**
 * The host a placed scene's file is read from (docs/hosts.md, "Assets"): the one the open scene says, and no other where that isn't here,
 * since a file of the same name elsewhere is another scene. One that doesn't say: the open asset's (a game's room places its own
 * furniture), else the first with assets.
 */
function assetHost(): LoadedHost | undefined {
  // From the disk: each file is where the scene's own names led (project/disk.ts), whatever folder it says it places from.
  if (diskScene.value) return (onDisk ??= diskHost());
  const { placesFrom } = editor.model.doc;
  // One that places nothing yet isn't held to a folder that isn't here.
  if (placesFrom && (withAssets(placesFrom) || placedFilesOf(editor.model.doc).length)) return withAssets(placesFrom);
  return withAssets(placedScenes.host()) ?? withAssets(hosts.find((h) => h.assets && loaded.has(h.name))?.name);
}
/** What the scenes placed by a scene open from the disk are cooked with: no app's code is here, only what the files say. */
let onDisk: LoadedHost | undefined;
function diskHost(): LoadedHost {
  const module = emptyHost();
  return { name: "disk", root: "", setpieces: false, module, materials: module.materials() };
}
const withAssets = (name: string | null | undefined): LoadedHost | undefined => (name && hosts.some((h) => h.name === name && h.assets) ? loaded.get(name) : undefined);

/** The project folder the open scene's placed scenes would come from, that this studio hasn't; undefined where it is here. */
export const folderNotHere = (): string | undefined => (hostsHere && !assetHost() ? (editor.model.doc.placesFrom ?? "") : undefined);
/** Why its files aren't read, as the end of a sentence. */
const noFolder = () => (editor.model.doc.placesFrom ? `from the project folder ${editor.model.doc.placesFrom}, which this studio doesn't have` : "from a project folder, and this studio has none");

// The folder a scene that doesn't say is read from. Written down only once every file was found there: one of the same name in the
// wrong folder would otherwise settle it for good, and the rest never be found.
placedScenes.from = (doc) => doc.placesFrom ?? foundIn(doc, "every");
// The one it is held to here, for what is said now or saved elsewhere: where any was found.
placedScenes.using = (doc) => doc.placesFrom ?? foundIn(doc, "some");
function foundIn(doc: SceneDocument, how: "every" | "some"): string | undefined {
  const host = diskScene.value ? undefined : assetHost();
  const files = placedFilesOf(doc);
  return host && files.length && files[how]((file) => !!assetDocs.get(`${host.name}/${file}`)) ? host.name : undefined;
}
/** Whether a placed file and all that it places, at any depth, have been read, or found not to be there. */
export function allRead(file: string): boolean {
  const host = assetHost();
  return !!host && placedFiles(host, file) !== null;
}

/** Nothing is drawn of a placement whose folder isn't here; what it places and what was set on it stay. */
function leaveOut(id: Id, d: Drawn, problem: string): void {
  for (const ask of d.asks.splice(0)) ask.copy?.dispose();
  if (d.shown || d.live) {
    if (d.live) dropLive(d);
    else clearGroup(d.group);
    light(id, d, []);
    d.shown = undefined;
    d.key = "";
    d.version++;
    redrawn.add(id);
  }
  dropFromPool(`placement:${id}`);
  placing.delete(id);
  sayProblem(id, problem);
}

/** Says which of the scenes an opened one places couldn't be read, and from which folder, once all have been asked for. */
export async function sayMissing(): Promise<void> {
  const { doc } = editor.model;
  // Said with its images and volumes (project/notFound.ts).
  if (!placedFilesOf(doc).length || diskScene.value) return;
  await hostsReady;
  const still = () => editor.model.doc === doc;
  // Asked for as they are drawn, each naming more in turn: until none is on its way.
  for (let quiet = 0; quiet < 3 && still(); quiet = loadingScenes.size ? 0 : quiet + 1) await new Promise((r) => setTimeout(r, 100));
  if (!still()) return;
  const files = placedFilesOf(doc);
  const host = assetHost();
  const missing = host ? [...new Set(files.flatMap((file) => [...(placedFiles(host, file) ?? [])].flatMap(([f, inner]) => (inner ? [] : [f]))))] : files;
  if (!missing.length) return;
  const list = (files: string[]) => {
    const named = files.map((f) => f.replace(/\.scene\.json$/, ""));
    return named.length > 4 ? `${named.slice(0, 3).join(", ")} and ${named.length - 3} more` : named.join(", ").replace(/, ([^,]*)$/, " and $1");
  };
  const { fileNotice } = await import("./files.ts");
  const kept = missing.length === 1 ? "It is kept, and shows once it is there." : "They are kept, and show once they are there.";
  if (!host) return void (fileNotice.value = `This scene places ${list(missing)} ${noFolder()}. ${kept}`);
  // There, and not a scene the studio can read: looking for it in the folder would be the wrong errand.
  const damaged = missing.filter((f) => badScenes.get(f) !== NOT_THERE);
  const gone = missing.filter((f) => !damaged.includes(f));
  fileNotice.value = [gone.length && `Not found in the project folder ${host.name}: ${list(gone)}, placed in this scene.`, damaged.length && `There, but not readable as ${damaged.length === 1 ? "a scene" : "scenes"}: ${list(damaged)}.`, kept].filter(Boolean).join(" ");
}

/** Its name: where a new version of a placed scene is written. */
export const placedHost = (): string | undefined => (diskScene.value ? undefined : assetHost()?.name);

/** Scene documents read from the host's folder, by file: null while one is on its way, or when it isn't there. */
const assetDocs = new Map<string, SceneDocument | null>();
/** The scene files on their way, and those that came back missing or damaged (with why). */
const loadingScenes = new Set<string>();
/** How many are on their way or, read, still being cooked: what frames an opened scene waits for them. */
export const scenesLoading = () => loadingScenes.size + placing.size;
/** Whether one is still on its way: until then not every placed scene's size can be told. */
export const readingScenes = () => loadingScenes.size > 0;
const badScenes = new Map<string, string>();
const NOT_THERE = "isn't in the project folder";
/** Why a placed scene's file isn't here to draw or to change, as a sentence: "reading" while it is on its way, "" when it is here. */
export function whyNotHere(file: string): string {
  void placedVersion.value;
  if (!hostsHere) return "reading";
  const host = assetHost();
  if (!host) return `Its scene comes ${noFolder()}.`;
  if (assetDocOf(host, file)) return "";
  if (loadingScenes.has(file)) return "reading";
  const why = badScenes.get(file) ?? "couldn't be read";
  if (diskScene.value) return saidName(`Its scene, ${file}, isn't here: ${why.replace(/\.$/, "")}.`);
  return why === NOT_THERE ? `Its scene isn't in the project folder ${host.name}.` : `Its scene ${why}.`;
}
/** The nodes placing a scene whose last edit isn't drawn yet: a worker cooks it, or it waits for one. */
const placing = new Set<Id>();
/** Which reading of each document is held, so what places it, and nothing else, cooks again when another arrives. */
const readings = new Map<string, number>();
let assetsRead = 0;
/** How many times all of them were forgotten. */
let forgotten = 0;

/** A placed scene's document, as the cooker asks for it: at once if here, else fetched, and its placers cooked again. */
function assetDocOf(host: LoadedHost, file: string): SceneDocument | null {
  const key = `${host.name}/${file}`;
  if (assetDocs.has(key)) return assetDocs.get(key)!;
  assetDocs.set(key, null);
  loadingScenes.add(file);
  const asked = forgotten;
  const read = async () => {
    if (diskScene.value) return placedFromDisk(file);
    const got = await fetch(`/@hosts/${encodeURIComponent(host.name)}/assets/${pathInside(file)}`);
    return got.ok ? ((await got.json()) as SceneDocument) : (badScenes.set(file, NOT_THERE), null);
  };
  void read()
    .catch((error: unknown) => (badScenes.set(file, diskScene.value && error instanceof Error ? error.message : "couldn't be read"), null))
    .then((doc) => {
      // Asked for before all was forgotten: another reading is on its way, or nothing places it now.
      if (asked !== forgotten) return;
      const wrong = doc && documentProblem(doc, { limits: false });
      if (wrong) badScenes.set(file, `isn't a valid scene (${wrong})`);
      else if (doc) badScenes.delete(file);
      loadingScenes.delete(file);
      assetDocs.set(key, doc && !wrong ? doc : null);
      readings.set(key, ++assetsRead);
      // An asset made while this was on its way knows nothing of it.
      pools.get(host.name)?.forget(file);
      placedVersion.value++;
      schedule();
    });
  return null;
}

placedScenes.docOf = (file) => {
  const host = assetHost();
  return host ? assetDocOf(host, file) : null;
};

/**
 * Forgets the scene documents read so far, as another scene opens: a file may have changed with nothing said of it (a server that
 * watches nothing, STUDIO_FROZEN; a notice lost).
 */
function forgetPlacedAssets(): void {
  forgotten++;
  // What is still drawn of them goes with its copies.
  for (const pool of pools.values()) pool.sweep();
  pools.clear();
  assetDocs.clear();
  loadingScenes.clear();
  badScenes.clear();
  placedVersion.value++;
  schedule();
}

/** Every scene a file places, at any depth, itself first; null while one is still being read. */
function placedFiles(host: LoadedHost, file: string): Map<string, SceneDocument | null> | null {
  const found = new Map<string, SceneDocument | null>();
  const ask = [file];
  for (let next = ask.pop(); next !== undefined; next = ask.pop()) {
    if (found.has(next)) continue;
    const inner = assetDocOf(host, next);
    found.set(next, inner);
    for (const o of Object.values(inner?.objects ?? {})) if (o.base.kind === "scene") ask.push(o.base.file);
  }
  return [...found.keys()].some((f) => loadingScenes.has(f)) ? null : found;
}

/** The placed scenes' own assets, by host: one a file, shared by every node that places it and every scene in those. */
const pools = new Map<string, AssetPool>();
function poolOf(host: LoadedHost): AssetPool {
  let pool = pools.get(host.name);
  if (!pool) {
    // As each scene has them, not as a placement's inputs do: a copy sets those itself (playPlaced.ts). A host's own names come first, as in `wornBy`.
    const material = (file: string, key: Id) => {
      const from = assetDocOf(host, file);
      return host.module.materialOf?.(key) ?? (from?.materials?.[key] ? materialFor(from, key) : null) ?? host.materials.game.still;
    };
    pools.set(host.name, (pool = new AssetPool({ lights: false, host: cookHostOf(host), placedMaterial: material }, false)));
  }
  return pool;
}

/** Whether a document holds generators, which only their host's code, here on the page, can cook. */
const holdsGenerators = (doc: SceneDocument | null) => !!doc && Object.values(doc.objects).some((o) => o.base.kind === "generator" || o.base.kind === "output");

/**
 * Draws a node that places another scene (an instance): from its parts (`placeLive`), or, where its own modifiers bend the scene as one piece,
 * cooked with the cooker, as the app will: its meshes where the node
 * stands, its pieces drawn in place (what moves them is the app's). Again when the node, the scene's unit or a document
 * it places changes. A worker cooks it (cookPool.ts) and `landLater` draws it; until then what was drawn stays,
 * moved with its node. Whether something was drawn now.
 */
function cookPlaced(id: Id, host: LoadedHost, d: Drawn): boolean {
  const doc = editor.model.doc;
  const node = doc.nodes[id];
  const placed = node?.object ? doc.objects[node.object] : undefined;
  if (placed?.base.kind === "scene" && drawnFromParts(doc, placed)) {
    try {
      return placeLive(id, host, d, placed.base);
    } catch (error) {
      failedLive(id, d, error);
      return false;
    }
  }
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
  // However many steps away: what an operand's own modifiers read is part of what it hands on.
  const readBy = (of: typeof object) => {
    for (const m of of?.modifiers ?? []) {
      const record = doc.modifiers[m];
      if (!record) continue;
      for (const other of [...operandNodesOf(record), ...((record.params.before as Id[] | undefined) ?? []), ...picksOf(record).map((p) => p.node)]) {
        if (other === id || read.has(other)) continue;
        read.add(other);
        readBy(doc.objects[doc.nodes[other]?.object ?? ""]);
      }
    }
  };
  readBy(object);
  if (object?.base.kind !== "scene") return false;
  if (!d.shown) boxMeanwhile(id, object.base.file, host, d);
  // The scenes its modifiers' other nodes place are read with its own.
  const files = new Map<string, SceneDocument | null>();
  let reading = false;
  for (const base of [object.base, ...[...read].map((n) => doc.objects[doc.nodes[n]?.object ?? ""]?.base)]) {
    if (base?.kind !== "scene") continue;
    const placed = placedFiles(host, base.file);
    if (!placed) reading = true;
    else for (const [file, inner] of placed) files.set(file, inner);
  }
  // Cooked once all of it is here: each document's arrival cooked every placement again.
  if (reading) return false;
  const self = placedScenes.self();
  const key = JSON.stringify([records(id), [...read].map(records), doc.units, [...files.keys()].map((file) => [file, readings.get(`${host.name}/${file}`)]), self]);
  const from = objectSpace(doc, id);
  if (key === d.key) return false;
  d.key = key;
  for (const ask of d.asks.splice(0)) ask.copy?.dispose();
  // Back at what is drawn (an undo while the edit cooked).
  if (key === d.shown?.key) {
    dropFromPool(`placement:${id}`);
    placing.delete(id);
    // What the edit's cook ran into goes with it.
    sayProblem(id, d.shown.problem);
    return standAt(d, from);
  }
  const turn = ++turns;
  const land = (meshes: DrawnMesh[], lights: LightNow[], problems: string[]) => {
    drawMeshes(d, id, host, meshes);
    light(id, d, lights);
    // A scene that isn't there, or isn't one, is said as why.
    const problem = saidOf(problems);
    d.shown = { key, turn, from, problem };
    turnsShown++;
    if (d.key === key) placing.delete(id);
    // An edit since, still cooking: this drawing stands where the node is now.
    else if (editor.model.doc.nodes[id]) standAt(d, objectSpace(editor.model.doc, id));
    sayProblem(id, problem);
  };
  const here = () => {
    try {
      const { meshes, lights, problems } = cookPlacement(doc, id, cookHostOf(host), self);
      land(meshes, lights.map((l) => ({ ...l, shown: true })), problems);
    } catch (error) {
      sayProblem(id, error instanceof Error ? error.message : String(error));
      d.key = "";
      placing.delete(id);
    }
  };
  if ([...files.values()].some(holdsGenerators) || (read.size && holdsGenerators(doc))) {
    here();
    return true;
  }
  /** Whether this cook is still wanted: its node waits, and nothing newer landed. One an edit overtook still shows, as a step on the way. */
  const wanted = () => drawn.get(id) === d && placing.has(id) && turn > (d.shown?.turn ?? 0);
  placing.add(id);
  // Its scenes are read, so its box can be told.
  if (!d.shown) editor.viewports.value?.requestRender();
  const placedDoc = files.get(object.base.file) ?? null;
  // As it is now: an edit meanwhile must not reach a cook asked for before it.
  const asked = structuredClone(read.size ? { ...emptyDocument(), units: doc.units, nodes: doc.nodes, objects: doc.objects, modifiers: doc.modifiers, materials: doc.materials } : aloneIn(doc, id));
  const missing = (cook: Cook) => [...files].flatMap(([file, inner]) => ((cook.files.get(file) ?? null) !== inner ? [[file, inner] as [string, SceneDocument | null]] : []));
  cookInPool({
    of: `placement:${id}`,
    held: (cook) => files.size - missing(cook).length,
    ask(cook) {
      const send = missing(cook);
      for (const [file, inner] of send) cook.files.set(file, inner);
      return { kind: "placement", doc: asked, id, self, files: send };
    },
    said(answer) {
      if (!wanted()) return;
      // Its materials first, one at a time: a dozen painted maps made with its meshes were seconds in one frame.
      if ("meshes" in answer && placedDoc && !host.module.materialOf)
        for (const m of new Map(answer.meshes.map((m) => [`${m.scene}|${m.material}`, m])).values()) landed.push(() => void (m.material && wanted() && wornBy(id, host)(m)));
      landed.push(() => {
        if (!wanted()) return;
        if ("meshes" in answer) {
          const meshes = answer.meshes.map(arrivedMesh);
          compileFirst(id, () => wornBy(id, host), meshes, from, () => {
            if (wanted()) land(meshes, answer.lights.map((l) => ({ ...l, shown: true })), answer.problems);
            // Overtaken while its shaders compiled, which put its geometry on the GPU.
            else for (const m of meshes) (m.geometry.dispose(), m.edges?.dispose());
          });
        } else if (d.key === key) {
          // Tried again at the next pass, as a cook here is; what was drawn stays.
          sayProblem(id, "error" in answer ? answer.error : "");
          d.key = "";
          placing.delete(id);
          // Nothing more comes of it: what waits for the last to land goes on.
          turnsShown++;
        }
      });
      landLater();
    },
    failed() {
      if (!wanted() || d.key !== key) return;
      here();
      afterDrawing();
    },
  });
  // Moved at once with its node, which is all most edits of a placement are.
  return !!d.shown && standAt(d, from);
}
let turns = 0;
/** What a cook ran into, a scene that couldn't be read by why. */
const saidOf = (problems: readonly string[]) => problems.map((p) => p.replace(/no scene (\S+) here/, (all, file: string) => (badScenes.has(file) ? `${file}${diskScene.value ? ":" : ""} ${badScenes.get(file)}` : all))).join("; ");

// ── Drawn from its parts ──

const viewExposure = () => 2 ** (typeof editor.model.doc.viewExposure === "number" ? editor.model.doc.viewExposure : 0);
/** A placement's lights as they are now. */
function light(id: Id, d: Drawn, lights: readonly LightNow[]): void {
  const before = d.lights.shining.length;
  if (d.lights.set(lights, metresPerUnit(editor.model.doc), viewExposure()) || before !== d.lights.shining.length) relight = true;
}

/**
 * Draws a placement from its scene's parts, each scene's cooked once for all that place it. At once where the values it gives only move, hide or dim (or
 * another copy has the geometry already); else what is drawn stays until the scenes that change are cooked, each off the page. Whether something was drawn now.
 */
function placeLive(id: Id, host: LoadedHost, d: Drawn, base: { file: string; values?: Record<string, Value>; changes?: ObjectChanges }): boolean {
  const { doc } = editor.model;
  const { file, values = {}, changes } = base;
  if (!d.shown) boxMeanwhile(id, file, host, d);
  const files = placedFiles(host, file);
  if (!files) return false;
  const self = placedScenes.self();
  const key = JSON.stringify(["parts", file, values, changes, doc.units, [...files.keys()].map((f) => [f, readings.get(`${host.name}/${f}`)]), self]);
  const at = objectSpace(doc, id);
  const wired = rewire(id, d);
  /** Moved at once with its node, which is all most edits of a placement are. */
  const stood = () => {
    if (!d.shown || !standAt(d, at)) return wired;
    d.version++;
    redrawn.add(id);
    return true;
  };
  if (key === d.key) return stood();
  d.key = key;
  dropFromPool(`placement:${id}`, true);
  const settled = () => {
    for (const ask of d.asks.splice(0)) ask.copy?.dispose();
    dropOvertaken();
    placing.delete(id);
  };
  // Back at what is drawn (an undo while the edit cooked).
  if (key === d.shown?.key) {
    settled();
    sayProblem(id, d.shown.problem);
    return stood();
  }
  const asset = file === self ? null : poolOf(host).of(file);
  if (!asset) {
    settled();
    if (d.live) dropLive(d);
    else clearGroup(d.group);
    light(id, d, []);
    const problem = saidOf([`${doc.nodes[id]!.name}: ${file === self ? `places ${file}, which places what places it (${self} → ${file})` : `no scene ${file} here`}`]);
    d.shown = { key, turn: ++turns, from: at, problem };
    d.version++;
    redrawn.add(id);
    sayProblem(id, problem);
    return true;
  }
  const plan = planOf(asset, { values, changes }, self ? [self, file] : [file]);
  const ask: Ask = { key, turn: ++turns, file, asset, values: structuredClone(values), changes: structuredClone(changes), plan, needs: new Set() };
  if (d.live?.asset === asset && d.live.plan.shape === plan.shape) {
    settled();
    drive(id, host, d, ask);
    return true;
  }
  placing.add(id);
  // Its scenes are read, so its box can be told.
  if (!d.shown) {
    editor.viewports.value?.requestRender();
    // Its lights before its meshes: three makes every material anew for them, once for all that open together.
    if ([...plan.scenes.values()].some((s) => lit(s.asset.doc))) {
      ask.copy = copyOf(ask, true);
      light(id, d, lightsOf(id, ask.copy, metresPerUnit(doc)));
    }
  }
  for (const scene of plan.missing) ask.needs.add(cookScene(host, scene));
  d.asks.push(ask);
  dropOvertaken();
  readied(id, host, d);
  return stood() || relight;
}
/** A placement whose copy couldn't be made or drawn (a value it can't take): said on its node, what is drawn staying; tried again at the next pass. */
function failedLive(id: Id, d: Drawn, error: unknown): void {
  for (const ask of d.asks.splice(0)) ask.copy?.dispose();
  dropOvertaken();
  sayProblem(id, error instanceof Error ? error.message : String(error));
  d.key = "";
  placing.delete(id);
  // Nothing more comes of it: what waits for the last to land goes on.
  turnsShown++;
}
const lit = (doc: SceneDocument) => Object.values(doc.objects).some((o) => o.base.kind === "light");
const copyOf = ({ asset, values, changes, file }: Ask, later = false) => {
  const self = placedScenes.self();
  const copy = asset.copy({ values, changes, within: self ? [self, file] : [file], bare: true, later });
  copy.object.updateMatrixWorld(true);
  return copy;
};

/** The scenes being cooked for the placements, by what each is cooked from. */
const cooking = new Set<string>();
/** Has a scene cooked as its parts, off the page unless a generator of the host's is in it; what `arrived` knows it by. */
function cookScene(host: LoadedHost, { asset, written }: PlannedScene): string {
  const { file, doc } = asset;
  const shaping = asset.shaping(written);
  const of = JSON.stringify([host.name, file, readings.get(`${host.name}/${file}`), shaping]);
  if (cooking.has(of)) return of;
  cooking.add(of);
  const files = placedFiles(host, file) ?? new Map<string, SceneDocument | null>([[file, doc]]);
  const here = () => {
    landed.push(() => arrived(host, of, () => asset.give(written, cookParts(doc, shaping, cookHostOf(host), { packed: false, within: [file] }))));
    landLater();
  };
  if ([...files.values()].some(holdsGenerators)) {
    here();
    return of;
  }
  const missing = (cook: Cook) => [...files].filter(([f, inner]) => (cook.files.get(f) ?? null) !== inner);
  cookInPool({
    of,
    held: (cook) => files.size - missing(cook).length,
    ask(cook) {
      const send = missing(cook);
      for (const [f, inner] of send) cook.files.set(f, inner);
      return { kind: "parts", file, written: shaping, files: send };
    },
    said(answer) {
      landed.push(() =>
        arrived(host, of, () => {
          if (!("parts" in answer)) throw new Error("error" in answer ? answer.error : "no parts came");
          asset.give(written, cookedParts(answer.parts));
        }),
      );
      landLater();
    },
    failed: here,
  });
  return of;
}
/** A worker's parts as `cookParts` gives them. */
function cookedParts({ meshes, lights, problems }: SentParts): CookedParts {
  const matrix = (at: number[]) => new THREE.Matrix4().fromArray(at);
  return {
    meshes: new Map(
      meshes.map(([node, list]) => [
        node,
        list.map((m) => {
          const geometry = fromCooked(m.surface);
          keepLines(geometry, linesThatCame(geometry, m.edges));
          return { geometry, material: m.material, ...(m.at && { at: matrix(m.at) }) };
        }),
      ]),
    ),
    lights: new Map(lights.map(([node, list]) => [node, list.map((l) => ({ ...l, at: matrix(l.at) }))])),
    problems,
  };
}

/** A scene cooked for the placements that wait for it, or not. */
function arrived(host: LoadedHost, of: string, give: () => void): void {
  cooking.delete(of);
  let failed = "";
  try {
    give();
  } catch (error) {
    failed = error instanceof Error ? error.message : String(error);
  }
  for (const [id, d] of drawn) {
    const waited = d.asks.filter((a) => a.needs.delete(of));
    if (!waited.length) continue;
    if (!failed) {
      readied(id, host, d);
      continue;
    }
    // Tried again at the next pass; what was drawn stays.
    for (const ask of waited) ask.copy?.dispose();
    d.asks = d.asks.filter((a) => !waited.includes(a));
    if (waited.some((a) => a.key === d.key)) {
      sayProblem(id, failed);
      d.key = "";
      placing.delete(id);
      // Nothing more comes of it: what waits for the last to land goes on.
      turnsShown++;
    }
  }
}

/** Lets go of the cooks no placement's last edit needs, and of the edits that needed them: one under way still shows, as a step on the way. */
function dropOvertaken(): void {
  const last = new Set([...drawn.values()].flatMap((d) => [...(d.asks.at(-1)?.needs ?? [])]));
  for (const of of cooking) {
    if (last.has(of) || !dropFromPool(of)) continue;
    cooking.delete(of);
    for (const d of drawn.values())
      d.asks = d.asks.filter((a) => {
        if (a.needs.has(of)) a.copy?.dispose();
        return !a.needs.has(of);
      });
  }
}

/** Draws the last of a placement's edits whose geometry is all here: its materials first, then its meshes, once their shaders are compiled. */
function readied(id: Id, host: LoadedHost, d: Drawn): void {
  const ask = d.asks.findLast((a) => !a.needs.size);
  if (!ask || ask.landing) return;
  ask.landing = true;
  for (const old of d.asks) if (old.turn < ask.turn) old.copy?.dispose();
  d.asks = d.asks.filter((a) => a.turn >= ask.turn);
  const wanted = () => drawn.get(id) === d && d.asks.includes(ask);
  const step = (run: () => void) => () => {
    if (!wanted()) return;
    try {
      run();
    } catch (error) {
      failedLive(id, d, error);
    }
  };
  const dress = () => wornBy(id, host, ask.plan);
  // One at a time: a dozen painted maps made with its meshes were seconds in one frame.
  const wears = dress();
  const worn = new Map<string, Wearing>();
  for (const [at, { asset, written }] of ask.plan.scenes)
    for (const list of asset.variant(written)?.meshes.values() ?? []) for (const { material } of list) worn.set(`${asset.ownMaterials.size ? at : ""}|${asset.file}|${material}`, { ...wearingOf(asset, material), at });
  for (const wearing of worn.values()) landed.push(step(() => void wears(wearing)));
  landed.push(step(() => {
    const copy = ask.copy ?? copyOf(ask);
    ask.copy = copy;
    // Its geometry is here, given to the asset: nothing cooks now.
    copy.cook();
    copy.object.updateMatrixWorld(true);
    const from = objectSpace(editor.model.doc, id);
    const stand = from.clone().multiply(intoObject(metresPerUnit(editor.model.doc)));
    // The hidden ones too: shown, they show in that frame.
    const parts = partsOf(copy);
    const meshes = parts.map((part) => ({ ...part, geometry: part.from.geometry, edges: linesOf(part.from.geometry), space: stand.clone().multiply(part.from.matrixWorld) }));
    // Overtaken, its copy went with it.
    compileFirst(id, dress, meshes, from, step(() => {
      landLive(id, host, d, ask, copy, parts);
      if (!placing.size) for (const pool of pools.values()) pool.sweep();
    }));
  }));
  landLater();
}
const wearingOf = (asset: Asset, key: Id): Wearing => {
  const [scene, material] = key.includes("|") ? [key.slice(0, key.lastIndexOf("|")), key.slice(key.lastIndexOf("|") + 1)] : [asset.file, key];
  return { material, scene };
};

/** Swaps a placement's drawing for a copy's. */
function landLive(id: Id, host: LoadedHost, d: Drawn, ask: Ask, copy: AssetCopy, parts: LivePart[]): void {
  const { doc } = editor.model;
  if (d.live) dropLive(d);
  else clearGroup(d.group);
  const wears = wornBy(id, host, ask.plan);
  const wire = wireOf(id);
  const live: Live = { asset: ask.asset, copy, plan: ask.plan, values: ask.values, wire, drawn: new Map() };
  for (const part of parts) {
    const mesh = dressedMesh(id, host, part, part.from.geometry, wears);
    const edges = linesOf(part.from.geometry);
    live.drawn.set(part.from, { mesh, lines: edges && linesFor(id, edges, wire, part.node), part: { ...part, shown: false } });
  }
  d.live = live;
  d.asks = d.asks.filter((a) => a.turn > ask.turn);
  if (d.key === ask.key) placing.delete(id);
  turnsShown++;
  follow(id, d, doc);
  shownNow(id, d, ask, doc);
  if (selected.value.includes(id)) refreshSelection();
  insideDrawn.run(id);
  hang(id);
}
function shownNow(id: Id, d: Drawn, { key, turn, plan }: Ask, doc: SceneDocument) {
  const problem = saidOf(plan.problems.map((p) => `${doc.nodes[id]!.name} (${plan.scenes.get("")!.asset.file}): ${p}`));
  d.shown = { key, turn, from: objectSpace(doc, id), problem };
  d.version++;
  redrawn.add(id);
  sayProblem(id, problem);
}

/** Gives a placement's copy other values that change no geometry: its parts, materials and lights as they are then, now. */
function drive(id: Id, host: LoadedHost, d: Drawn, ask: Ask): void {
  const live = d.live!;
  const { doc } = editor.model;
  for (const key of new Set([...Object.keys(live.values), ...Object.keys(ask.values)])) if (JSON.stringify(live.values[key]) !== JSON.stringify(ask.values[key])) live.copy.give(key, ask.values[key]);
  live.values = ask.values;
  live.copy.change(ask.changes);
  live.copy.carry();
  live.plan = ask.plan;
  const swapped = follow(id, d, doc);
  const wears = wornBy(id, host, live.plan);
  for (const { mesh, part } of live.drawn.values()) if (live.plan.scenes.get(part.at ?? "")?.asset.ownMaterials.size) wear(mesh, host, wears(part, mesh.geometry));
  shownNow(id, d, ask, doc);
  if (swapped && selected.value.includes(id)) refreshSelection();
  insideDrawn.run(id);
  hang(id);
}
/** The placements with a cable on its way to where their values take it. */
const hanging = new Set<Id>();
/** Takes a placement's cables on, a frame at a time, until they hang still. */
function hang(id: Id): void {
  if (hanging.has(id) || !drawn.get(id)?.live?.copy.carrying) return;
  hanging.add(id);
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    hanging.delete(id);
    const d = drawn.get(id), copy = d?.live?.copy;
    if (!d || !copy) return;
    copy.carry(1 / 60);
    follow(id, d, editor.model.doc);
    if (copy.carrying) {
      editor.viewports.value?.requestRender();
      return hang(id);
    }
    d.version++;
    redrawn.add(id);
    afterDrawing();
  };
  const frame = requestAnimationFrame(go), timer = setTimeout(go, 100);
}

/** Stands a placement's meshes and lights where its copy has them, those it hides out of the drawing; whether any came or went. */
function follow(id: Id, d: Drawn, doc: SceneDocument): boolean {
  const live = d.live!;
  let swapped = false;
  live.copy.object.updateMatrixWorld(true);
  for (const part of partsOf(live.copy)) {
    const held = live.drawn.get(part.from)!;
    // A cable whose end has moved is drawn with a mesh of its copy's own, and its edges as that lies now.
    if (held.mesh.geometry !== part.from.geometry || (live.copy.carrying && held.own)) {
      held.own = true;
      held.mesh.geometry = part.from.geometry;
      const edges = edgesAnew(part.from.geometry);
      if (held.lines && edges) held.lines.geometry = edges;
    }
    if (held.part.shown !== part.shown) {
      swapped = true;
      for (const o of [held.mesh, held.lines]) if (o) part.shown ? d.group.add(o) : o.removeFromParent();
    }
    held.part = part;
  }
  standLive(d, objectSpace(doc, id));
  light(id, d, lightsOf(id, live.copy, metresPerUnit(doc)));
  return swapped;
}
/** Stands what a copy draws by its node's object space; whether that moved any. */
function standLive(d: Drawn, at: THREE.Matrix4): boolean {
  const stand = at.clone().multiply(intoObject(metresPerUnit(editor.model.doc)));
  const to = new THREE.Matrix4();
  let moved = false;
  for (const [from, { mesh, lines }] of d.live!.drawn) {
    to.multiplyMatrices(stand, from.matrixWorld);
    if (mesh.matrixWorld.equals(to)) continue;
    standBy(mesh, to);
    if (lines) standBy(lines, to);
    moved = true;
  }
  if (d.shown) d.shown.from = at;
  return moved;
}
/** Its wireframe lines in its node's wire colour; whether that changed. */
function rewire(id: Id, d: Drawn): boolean {
  const { live } = d;
  const wire = wireOf(id);
  if (!live || live.wire === wire) return false;
  live.wire = wire;
  for (const held of live.drawn.values()) {
    if (!held.lines) continue;
    held.lines.removeFromParent();
    held.lines = linesFor(id, held.lines.geometry, wire, held.part.node);
    standBy(held.lines, held.mesh.matrixWorld);
    if (held.part.shown) d.group.add(held.lines);
  }
  if (selected.value.includes(id)) refreshSelection();
  return true;
}
/** Takes a copy's drawing away; its geometry goes with the last copy that shows it. */
function dropLive(d: Drawn): void {
  for (const { mesh, lines } of d.live!.drawn.values()) for (const o of [mesh, lines]) o?.removeFromParent();
  d.live!.copy.dispose();
  d.live = undefined;
}

/** A placement with nothing drawn yet shows as a box until it has: once its scenes are read, which is what says how large it is. */
function boxMeanwhile(id: Id, file: string, host: LoadedHost, d: Drawn): void {
  const { sceneView } = editor;
  if (sceneView.waiting.has(id)) return;
  sceneView.waiting.addBox(
    id,
    {
      space: () => sceneView.groupOf(id)?.children[0]?.matrixWorld,
      box() {
        const { doc } = editor.model;
        const object = doc.nodes[id]?.object;
        if (!object) return null;
        return placedFiles(host, file) ? roughBoxes(doc, (inner) => assetDocOf(host, inner))(object) : undefined;
      },
      // One whose cook failed waits for nothing until the next pass.
      still: () => drawn.get(id) === d && !d.shown && !!editor.model.doc.nodes[id] && (placing.has(id) || loadingScenes.size > 0 || !!scheduled),
      shows: () => sceneView.showsNode(id),
      color: () => sceneView.waitingColor(id),
    },
    20,
  );
}
/** Counts placements drawn, so a frame that only made materials redraws nothing. */
let turnsShown = 0;

/** What a placement with nothing to read but itself needs of its document: its node, those above it, its object and its modifiers. */
function aloneIn(doc: SceneDocument, id: Id): SceneDocument {
  const out = { ...emptyDocument(), units: doc.units };
  for (let n = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) out.nodes[n.id] = n;
  const object = doc.objects[doc.nodes[id]!.object!]!;
  out.objects[object.id] = object;
  for (const m of object.modifiers) if (doc.modifiers[m]) out.modifiers[m] = doc.modifiers[m]!;
  return out;
}

/** Stands what is drawn of a placement where its node is now, cooked at another place; whether that moved it. */
function standAt(d: Drawn, at: THREE.Matrix4): boolean {
  if (d.live) return standLive(d, at);
  const { from } = d.shown!;
  const by = from.equals(at) ? new THREE.Matrix4() : at.clone().multiply(from.clone().invert());
  let moved = false;
  for (const o of d.group.children) {
    const space = spaces.get(o);
    const to = space ? by.clone().multiply(space) : by;
    if (o.matrixWorld.equals(to)) continue;
    standBy(o, to);
    moved = true;
  }
  return moved;
}

/** The own space of what was drawn in one (`DrawnMesh.space`), as it was cooked: the rest was made where it stands. */
const spaces = new WeakMap<THREE.Object3D, THREE.Matrix4>();
function standBy(o: THREE.Object3D, matrix: THREE.Matrix4): void {
  o.matrixAutoUpdate = false;
  o.matrix.copy(matrix);
  o.matrixWorld.copy(matrix);
}

/** Says what a node's cook ran into, under its settings; "" when nothing. */
function sayProblem(id: Id, words: string): void {
  const problem = saidName(words);
  if ((cookProblems.value.get(id) ?? "") === problem) return;
  const problems = new Map(cookProblems.value);
  if (problem) problems.set(id, problem);
  else problems.delete(id);
  cookProblems.value = problems;
}

stillArriving(() => {
  if (hanging.size) return "a cable in a placed scene is still settling";
  const n = scenesLoading();
  if (n) return `${n} placed ${n === 1 ? "scene is" : "scenes are"} still being read or cooked`;
  // An edit a moment ago hasn't been looked at yet: what it moved is still where it was.
  return scheduled && drawn.size ? "the scene's last edit is still being drawn" : "";
});

/** What the workers have sent and the views haven't drawn yet: drawn for a few milliseconds of each frame (`landLater`). */
const landed: (() => void)[] = [];
const hiddenTab = () => document.visibilityState === "hidden";
let landing: { frame: number; timer: ReturnType<typeof setTimeout> } | null = null;
/** At the next frame, or after a moment where none comes (a hidden tab draws none). */
function landLater(): void {
  if (landing) return;
  const go = () => {
    if (!landing) return;
    cancelAnimationFrame(landing.frame);
    clearTimeout(landing.timer);
    landing = null;
    const until = hiddenTab() ? Infinity : performance.now() + 6;
    const drawnBefore = turnsShown;
    while (landed.length && performance.now() < until) landed.shift()!();
    if (turnsShown !== drawnBefore) afterDrawing();
    scenesSettled();
    if (landed.length) landLater();
  };
  landing = { frame: requestAnimationFrame(go), timer: setTimeout(go, 100) };
}

/**
 * Draws a placement, cooked as it stood at `from`, (`then`) once the shaders its materials need are compiled (studio.ts `compiledForViews`): at once with
 * nothing new to compile, or in a hidden tab, which draws no frame.
 */
function compileFirst(id: Id, dress: () => Wears, meshes: DrawnMesh[], from: THREE.Matrix4, then: () => void): void {
  const first = notCompiled(id, dress, meshes);
  if (!first) return then();
  // Its shape in the plain material meanwhile, unless something of it is drawn already.
  const d = drawn.get(id);
  const node = editor.model.doc.nodes[id];
  let waits = true;
  if (d && !d.shown && node) {
    const { sceneView } = editor;
    let parts: ReturnType<typeof joinedParts> | null = null;
    sceneView.waiting.addPart(id, {
      flags: () => displayFlagsOf(editor.model.doc.nodes[id] ?? node),
      drawables() {
        const wears = dress();
        parts ??= joinedParts(meshes.map((m) => ({ ...m, material: wears(m, m.geometry).material })), wireOf(id));
        // Where its node is now.
        const by = objectSpace(editor.model.doc, id).multiply(from.clone().invert());
        for (const o of parts) o.matrixWorld.copy(by);
        return parts;
      },
      still: () => waits && drawn.get(id) === d && !d.shown,
      shows: () => sceneView.showsNode(id),
      color: () => sceneView.waitingColor(id),
      done: () => parts?.forEach((o) => o.geometry.dispose()),
    });
  }
  let again = 3;
  const compile = (group: THREE.Group): void =>
    void compiledForViews(group)
      // Drawn all the same (its first frame builds what the compile didn't), and said.
      .catch((error) => ((again = 0), console.error(`3js Studio: the materials of ${editor.model.doc.nodes[id]?.name ?? id} couldn't be compiled ahead of its first draw:`, error)))
      .then(() => {
        landed.push(() => {
          // What it wears may be another by now: a graph that was compiling, in place of what stood in for it.
          const more = again-- > 0 && notCompiled(id, dress, meshes);
          if (more) return compile(more);
          waits = false;
          then();
        });
        landLater();
      });
  compile(first);
}
/** What draws these meshes of a placement that the views haven't compiled, one of each kind; null when it is all there, or in a hidden tab, which draws no frame. */
function notCompiled(id: Id, dress: () => Wears, meshes: DrawnMesh[]): THREE.Group | null {
  const wears = dress();
  const probes = new Map<string, THREE.Object3D>();
  const need = (material: THREE.Material, geometry: THREE.BufferGeometry, at: THREE.Matrix4, make: () => THREE.Object3D) => {
    const key = `${material.uuid}|${layoutOf(geometry, at)}`;
    if (!probes.has(key) && !isCompiledOn(material, geometry, at)) probes.set(key, probeAt(make(), at));
  };
  const cookedAs = new THREE.Matrix4();
  for (const m of meshes) {
    const at = m.space ?? cookedAs;
    const { own, material } = wears(m, m.geometry);
    if (own) giveTangents(m, own);
    const worn = Array.isArray(material) ? new Set(m.geometry.groups.flatMap((g) => material[g.materialIndex ?? 0] ?? [])) : [material];
    for (const one of worn) need(one, m.geometry, at, () => new THREE.Mesh(m.geometry, one));
    const wire = m.edges && wireOf(id);
    if (wire) need(wire, m.edges!, cookedAs, () => new THREE.LineSegments(m.edges!, wire));
  }
  if (!probes.size || hiddenTab()) return null;
  const group = new THREE.Group();
  for (const o of probes.values()) {
    // Every view's: shaded meshes and the lines of the wireframe ones.
    o.layers.enableAll();
    group.add(o);
  }
  return group;
}

/** A mesh to draw, with its lines when they came with it. Its `scene` is the one whose document has its material, for a scene placed inside the placed one (`CookedMesh.scene`). */
interface DrawnMesh extends Wearing {
  geometry: THREE.BufferGeometry;
  edges?: THREE.BufferGeometry | null;
  /** The object's own space, which its geometry and edges are then in (placement.ts): its material reads it. */
  space?: THREE.Matrix4;
}
function arrivedMesh(m: PlacedMesh): DrawnMesh {
  const geometry = fromCooked(m.surface);
  return { material: m.material, geometry, edges: linesThatCame(geometry, m.edges), space: m.space && new THREE.Matrix4().fromArray(m.space), scene: m.scene, render: m.render };
}

/** Places another scene in this one (an instance of it), at the origin, by its file: one undo step; the new node is returned. */
export function placeScene(file: string, host: string): Id {
  const doc = editor.model.doc;
  // One folder a scene: another's file would be looked for in the first's.
  const from = placedFilesOf(doc).length ? (placedScenes.using(doc) ?? host) : host;
  if (from !== host) throw new Error(`This scene places scenes from ${from}, and one places from a single project folder: ${file} is in ${host}.`);
  const id = newId();
  const objectId = newId();
  const layer = doc.layers[doc.currentLayer] ? doc.currentLayer : Object.keys(doc.layers)[0]!;
  const stem = file.replace(/\.scene\.json$/, "").replaceAll("/", " ");
  const taken = new Set(Object.values(doc.nodes).map((n) => n.name));
  let name = stem;
  for (let k = 2; taken.has(name); k++) name = `${stem} ${k}`;
  editor.model.transact(`Place ${stem}`, () => {
    if (doc.placesFrom !== host) editor.model.set("scene/placesFrom", host);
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

/**
 * A placement's own materials: those its inputs change, each a record of its own with the settings `written` gives, beside
 * the scene's, by ids that end in `mark`. Null when it changes none.
 */
function ownMaterials(doc: SceneDocument, written: Iterable<readonly [Path, Value]>, mark: string): { doc: SceneDocument; ids: Map<Id, Id> } | null {
  const materials = { ...doc.materials };
  const ids = new Map<Id, Id>();
  const ownOf = (id: Id) => {
    let own = ids.get(id);
    if (!own) ids.set(id, (own = `${id}@${mark}`));
    return (materials[own] ??= { ...doc.materials![id]!, id: own, params: { ...doc.materials![id]!.params } });
  };
  for (const [path, v] of written) {
    const [, id, setting] = /^material:([^/]+)\/params\/([^/]+)$/.exec(path) ?? [];
    if (id && setting && doc.materials?.[id]) ownOf(id).params[setting] = v;
  }
  if (!ids.size) return null;
  // A Multi/Sub-Object that holds one of them wears this placement's.
  for (const m of Object.values(doc.materials ?? {})) if (m.type === "multi" && Object.values(m.maps).some((slot) => slot && ids.has(slot))) ownOf(m.id).maps = Object.fromEntries(Object.entries(m.maps).map(([k, slot]) => [k, (slot && ids.get(slot)) || slot]));
  return { doc: { ...doc, materials }, ids };
}

/** What a mesh wears: a material, or a Multi/Sub-Object's by material ID. */
type Worn = THREE.Material | THREE.Material[];
/** A Multi/Sub-Object's list is made anew each time it is asked for: the same when each of its materials is. */
const sameWorn = (a: Worn, b: Worn) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((m, k) => m === b[k]));
const renderTwinsOf = (worn: Worn): Worn => (Array.isArray(worn) ? worn.map(renderTwinOf) : renderTwinOf(worn));

/**
 * What a node's meshes wear, by their material keys: the host's material, or the placed scene's own. A placed scene with a
 * host that has no materials of its own (an assets-only host: a game's room) is drawn with the scene's own materials, its
 * material keys being its document's ids: it was drawn with the host's fallback, and rendered black. One that an input
 * of this placement changes is made for this placement alone. A Multi/Sub-Object's materials go by the geometry's groups, one
 * for each material ID; on a geometry without groups three draws nothing of them, so it wears the first. `plan`: what a placement drawn
 * from its parts draws, each of the scenes inside it with materials its own inputs change; without one, what the placed scene places itself wears its own
 * scene's, as the inputs of that scene start.
 */
function wornBy(id: Id, host: LoadedHost, plan?: Plan): Wears {
  const object = editor.model.doc.nodes[id]?.object;
  const base = object ? editor.model.doc.objects[object]?.base : undefined;
  const own = !host.module.materialOf && base?.kind === "scene" ? base : null;
  const scenes = new Map<string, Pick<PlannedScene, "written"> & { asset: { file: string; doc: SceneDocument } }>(plan?.scenes);
  if (own && !plan) {
    const doc = assetDocOf(host, own.file);
    if (doc) scenes.set("", { asset: { file: own.file, doc }, written: poolOf(host).of(own.file)?.written(own.values, own.changes).written ?? new Map() });
  }
  const varied = new Map<string, ReturnType<typeof ownMaterials>>();
  const made = new Map<string, Worn | null>();
  const make = ({ material: key, scene, at = "" }: Wearing): Worn | null => {
    const of = own && scenes.get(at);
    if (!of || !key) return null;
    if (scene !== undefined && scene !== of.asset.file) {
      const inner = assetDocOf(host, scene);
      return inner && materialFor(inner, key);
    }
    if (!varied.has(at)) varied.set(at, ownMaterials(of.asset.doc, of.written, at ? `${id}/${at}` : id));
    const mine = varied.get(at);
    return materialFor(mine?.doc ?? of.asset.doc, mine?.ids.get(key) ?? key);
  };
  return (wearing, geometry) => {
    const from = `${wearing.at ?? ""}|${wearing.scene}|${wearing.material}`;
    if (!made.has(from)) made.set(from, make(wearing));
    const all = made.get(from)!;
    const own = Array.isArray(all) && !geometry?.groups.length ? (all[0] ?? null) : all;
    return { own, material: host.module.materialOf?.(wearing.material) ?? own ?? host.materials.game.still };
  };
}
type Wears = (mesh: Wearing, geometry?: THREE.BufferGeometry) => { own: Worn | null; material: Worn };

/**
 * What a placement is drawn with, for a copy of it that plays (playPlaced.ts): its scene's asset, whose geometry is cooked already, the values it is given
 * and its lights here; null while its scenes are being read.
 */
export function placementParts(id: Id): { asset: Asset; doc: SceneDocument; values: Record<string, Value>; changes?: ObjectChanges; within: string[]; lights: PlacedLights | undefined } | null {
  const base = editor.model.doc.objects[editor.model.doc.nodes[id]?.object ?? ""]?.base;
  const host = assetHost();
  if (base?.kind !== "scene" || !host || !placedFiles(host, base.file)) return null;
  const asset = poolOf(host).of(base.file);
  const self = placedScenes.self();
  return asset && { asset, doc: asset.doc, values: base.values ?? {}, changes: base.changes, within: self ? [self, base.file] : [base.file], lights: drawn.get(id)?.lights };
}

/** What draws the inside of a placement now, for working on the objects it exposes (inside.ts): the copy, and each mesh with its lines; null for one cooked in one piece, or not drawn yet. */
export function placementDrawing(id: Id): { copy: AssetCopy; parts: Iterable<{ mesh: THREE.Mesh; lines: THREE.LineSegments | null; part: LivePart }> } | null {
  const live = drawn.get(id)?.live;
  return live ? { copy: live.copy, parts: live.drawn.values() } : null;
}
/** Runs once a placement's inside stands anew. */
export const insideDrawn: { run: (id: Id) => void } = { run: () => {} };

/** A mesh of a node's drawing, wearing what it wears there. */
function dressedMesh(id: Id, host: LoadedHost, m: Wearing, geometry: THREE.BufferGeometry, wears: Wears): THREE.Mesh {
  const worn = wears(m, geometry);
  const mesh = new THREE.Mesh(geometry, worn.material);
  mesh.layers.set(LAYER.content);
  mesh.userData.studioId = id;
  mesh.userData.generatedBy = id;
  if ("node" in m) mesh.userData.placedNode = m.node;
  if (m.render) mesh.userData.placedRender = m.render;
  mesh.userData.hostMaterial = mesh.material !== worn.own;
  if (worn.own) {
    mesh.userData.placedMaterial = m.material;
    mesh.userData.placedScene = m.scene;
    mesh.userData.placedAt = m.at;
    giveTangents(mesh, worn.own);
  }
  setRenderMaterial(mesh, worn.own ? renderTwinsOf(worn.own) : host.materials.plain);
  return mesh;
}
/** Has a mesh wear its scene's material as it is now; whether that is another. */
function wear(mesh: THREE.Mesh, host: LoadedHost, { own }: ReturnType<Wears>): boolean {
  if (!own || host.module.materialOf || sameWorn(mesh.material, own)) return false;
  giveTangents(mesh, own);
  mesh.material = own;
  setRenderMaterial(mesh, renderTwinsOf(own));
  return true;
}

/** A node's drawing swapped for the cooker's meshes, each with the host's material for its key. */
function drawMeshes(d: Drawn, id: Id, host: LoadedHost, meshes: DrawnMesh[]) {
  if (d.live) dropLive(d);
  clearGroup(d.group);
  d.version++;
  redrawn.add(id);
  const wears = wornBy(id, host);
  for (const m of meshes) addDrawn(d, dressedMesh(id, host, m, m.geometry, wears), id, m.edges, m.space);
  // Drawn after the selection was, its lines are whitened now.
  if (selected.value.includes(id)) refreshSelection();
}

/**
 * The views show a placed scene's material as it is once it has compiled: until then its meshes wear what stands in for it.
 * With none named, all of them are brought up to date, as `syncMaterials` does the open scene's: one made while a function of
 * its maps was still being checked, or an image on its way, kept the stand-in for good.
 */
export function placedMaterialReady(material?: Id): void {
  let any = false;
  for (const [id, d] of drawn) {
    const object = editor.model.doc.nodes[id]?.object;
    const base = object ? editor.model.doc.objects[object]?.base : undefined;
    const host = base?.kind === "scene" ? assetHost() : undefined;
    const doc = host && base?.kind === "scene" ? assetDocOf(host, base.file) : null;
    if (!doc || !host) continue;
    const wears = wornBy(id, host, d.live?.plan);
    // The hidden meshes of a copy too, for when they show.
    for (const o of d.live ? [...d.live.drawn.values()].map((held) => held.mesh) : d.group.children) {
      const key = o.userData.placedMaterial as string | undefined;
      const [scene, at] = [o.userData.placedScene as string | undefined, o.userData.placedAt as string | undefined];
      if (!key || (material && key !== material && !material.startsWith(`${key}@${id}`) && (scene ? assetDocOf(host, scene) : doc)?.materials?.[key]?.type !== "multi")) continue;
      const mesh = o as THREE.Mesh;
      if (wear(mesh, host, wears({ material: key, scene, at }, mesh.geometry))) any = true;
    }
  }
  if (!any) return;
  editor.sceneView.drawingsChanged();
  editor.viewports.value?.requestRender();
}

/** A mesh in a node's drawing, with the lines a wireframe view draws of it (placement.ts edgeLines), in its node's wire colour. */
function addDrawn(d: Drawn, mesh: THREE.Mesh, id: Id, edges: THREE.BufferGeometry | null = edgeLines(mesh.geometry), space?: THREE.Matrix4): void {
  const add = (o: THREE.Object3D) => {
    if (space) {
      spaces.set(o, space);
      standBy(o, space);
    }
    d.group.add(o);
  };
  add(mesh);
  if (!edges) return;
  add(linesFor(id, edges, wireOf(id)));
}
/** A mesh's lines, picked as the node, as any object's edges are. */
function linesFor(id: Id, edges: THREE.BufferGeometry, wire: THREE.LineBasicMaterial, placedNode?: string): THREE.LineSegments {
  const lines = new THREE.LineSegments(edges, wire);
  lines.layers.set(LAYER.edges);
  lines.userData.studioId = id;
  if (placedNode) lines.userData.placedNode = placedNode;
  return lines;
}

/** Wire colours' line materials, one each. */
const wires = new Map<string, THREE.LineBasicMaterial>();
/** The material of a node's wireframe lines, in its wire colour. */
function wireOf(id: Id): THREE.LineBasicMaterial {
  const color = editor.model.doc.nodes[id]?.wireColor ?? "#d6cf86";
  let material = wires.get(color);
  if (!material) wires.set(color, (material = new THREE.LineBasicMaterial({ color })));
  return material;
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
    mesh.userData.hostMaterial = true;
    // What sways is never part of the world another generator meets.
    if (geometry === swaying) mesh.userData.swaying = true;
    // Path tracers take no node materials: the plain one, reading the vertex colours.
    setRenderMaterial(mesh, host.materials.plain);
    addDrawn(d, mesh, id);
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

const setPieceAt = (host: string, file: string) => `/@hosts/${encodeURIComponent(host)}/setpieces/${encodeURIComponent(file)}`;

/** Opens a host's set piece in place of the scene: its surroundings, built by the host, then its generators with their guides. */
export async function openSetPieceFile(hostName: string, file: string): Promise<void> {
  const host = loaded.get(hostName);
  if (!host) throw new Error(`The host ${hostName} isn't loaded.`);
  const got = await fetch(setPieceAt(hostName, file));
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
  nowIs(setPieceAt(hostName, file), got.headers.get("ETag"));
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
  // furniture by reference). The open asset itself says it is newer than the scene here (assets.ts).
  if (file.endsWith(".scene.json")) {
    let placed = false;
    void import("./assets.ts").then((assets) => assets.writtenElsewhere(host, file));
    for (const key of [...assetDocs.keys()])
      if (key.startsWith(`${host}/`) && file.endsWith(`/${key.slice(host.length + 1)}`)) {
        assetDocs.delete(key);
        pools.get(host)?.forget(key.slice(host.length + 1));
        placed = true;
      }
    if (placed) {
      placedVersion.value++;
      schedule();
    }
    return;
  }
  if (!/\.(ts|js|mjs|vue)$/.test(file)) return;
  hostChanged.value = `${host} changed (${file}). What is drawn here was cooked by its code as the page loaded it.`;
});

/** Reloads the page to cook with the host's new code, the scene written to autosave first so nothing is lost. */
export async function reloadForHost(): Promise<void> {
  const { keepForReload } = await import("./files.ts");
  await keepForReload();
  location.reload();
}

/** Save, for a person: asked what to do where the file is newer than the scene here. */
export async function saveSetPieceAsking(): Promise<string> {
  try {
    return await saveSetPiece();
  } catch (error) {
    if (!(error instanceof NewerFile)) throw error;
    const open = openSetPiece.value!;
    const answer = await askNewer(error, null);
    if (answer === "over") return saveSetPiece(true);
    if (answer !== "open") return `${open.file} wasn't saved: it is as it was.`;
    await openSetPieceFile(open.host, open.file);
    return `Opened the newer ${open.file}. Yours is in File > Recover Scene.`;
  }
}

/** Writes the scene's generators back into the set piece open now, every other key of it as it was; one written again since is refused (NewerFile) unless `replace`. */
export async function saveSetPiece(replace = false): Promise<string> {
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
  const at = setPieceAt(open.host, open.file);
  let put: Response;
  try {
    put = await fetch(at, { method: "PUT", headers: { "content-type": "application/json", ...(replace ? {} : onlyIfStill(at)) }, body: JSON.stringify(json) });
  } finally {
    // The dev server says the file changed a moment after (its watcher): that one is ours.
    mine.until = performance.now() + 5000;
  }
  if (put.status === 412) throw newerFrom(at, open.file, put, "Open it again to have the newer one.");
  if (!put.ok) throw new Error(`${open.file} wasn't saved: ${await put.text()}`);
  const written = (await put.json()) as { path: string; at: string };
  nowIs(at, put.headers.get("ETag"));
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
export function prepareHosts(renderer: WebGPURenderer, scene: THREE.Scene): void {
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

/** The placements whose values an edit changed, drawn in the frame it is made: what costs no cook doesn't wait for the next. */
function driveNow(changes: readonly { path: string }[]): void {
  const objects = new Set(changes.flatMap((c) => /^object:([^/]+)\/base(?:\/|$)/.exec(c.path)?.[1] ?? []));
  const host = objects.size ? assetHost() : undefined;
  if (!host) return;
  let any = false;
  for (const [id, d] of drawn) if (d.live && objects.has(editor.model.doc.nodes[id]?.object ?? "") && cookPlaced(id, host, d)) any = true;
  if (any) afterDrawing();
}

/** Registers the actions and the cooking; studio.ts calls it once it has loaded (the two import each other). */
export function registerGenerators(): void {
  editor.actions.register("hosts.setPieces", () => (setPiecesOpen.value = !setPiecesOpen.value));
  editor.sceneView.generatedMesh = generatedMesh;
  drawnListeners.push(scenesSettled);
  // Any edit may move a guide or the world: the generators look at most once a frame. A change to anything but a
  // generator or its guides is a change to the world the world-aware ones read.
  editor.model.onChange((changes, cause) => {
    // Another scene: the set piece's surroundings go with the one they belonged to, unless it is the set piece itself
    // coming back (autosave restoring it after a reload).
    // A new document: what it draws comes after the graphs first cook, so they look again once it has.
    if (cause === "load") setTimeout(scheduleReaders, 600);
    // Notes are drawn over the scene: no generator and no graph reads them.
    else if (changesOnlyNotes(editor.model.doc, changes)) return;
    // The scenes it places are read again, as their files are now.
    if (cause === "load") {
      forgetPlacedAssets();
      void sayMissing();
    } else if (changes.some((c) => c.path === "scene/placesFrom")) placedVersion.value++;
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
    if (cause !== "load") driveNow(changes);
    if (changes.some((c) => !own.has(/^(?:node|object):([^/]+)/.exec(c.path)?.[1] ?? ""))) worldVersion++;
    schedule();
    scheduleReaders();
  });
  watch(diskLooked, forgetPlacedAssets);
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
