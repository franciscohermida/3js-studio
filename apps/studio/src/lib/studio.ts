// The open scene and everything acting on it: the scene document and its undo, an opened .max file
// and the three.js scene built from it, the selection, the actions the keymap runs, and the
// viewports once they exist. One scene for now; tabs come later.
//
// Everything in the scene lives in the scene document (`model`) and is drawn from it
// (`sceneView`), objects made here and an opened .max file alike (importMax.ts: its nodes are
// `max:<index>`, drawn with the loader's own meshes and materials until a stack is edited); every edit can be undone.
import { shiningOf, sunAndSky } from "@3js-studio/renderers/sky";
import { type KeyModifier, maxKeymap } from "@3js-studio/behaviour";
import { Actions, bindKeys, SceneModel, Selection } from "@3js-studio/editor";
import { emptyDocument, flagsWithin, isPickable, metresPerUnit, pickTarget, renderedAs, type RenderFlags, subtree, type Transform, baseObjectOf } from "@3js-studio/scene";
import {
  LAYER,
  REGION_SHAPES,
  type RegionDraw,
  type RegionShape,
  type TransformMode,
  type Viewports,
  type ViewKind,
  type PointerTool,
  type ToolHit,
} from "@3js-studio/viewport";
import { MaxFile, type SceneNode } from "@open-formats/max";
import { buildScene } from "@open-formats/three";
import { fieldKernels, loadModifiers } from "@open-formats/three-modifiers";
import { useKernels } from "@open-formats/geo";
import * as THREE from "three";
import { PMREMGenerator } from "three/webgpu";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { useLocalStorage } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";

import { importMax, maxId } from "./importMax.ts";
import { requestClone, requestDragClone, worldsOf } from "./clone.ts";
import {
  alignToWorld,
  applyPivotDrag,
  beginPivotDrag,
  centerToObject,
  endPivotDrag,
  initHierarchy,
  pivotMode,
  resetPivot,
  startLinking,
  unlinkSelection,
} from "./hierarchy.ts";
import { registerPolyActions } from "./poly/editPoly.ts";
import { readOperations, registerPolyOps } from "./poly/ops.ts";
import { drawCameraDepths, syncCameraMaps } from "./cameraMaps.ts";
import { initCameraViews, releaseCamera, syncCameraViews, viewNavigated } from "./cameraViews.ts";
import { registerAnimationActions } from "./animation.ts";
import { isSplineLevel } from "./levels/spline.ts";
import { registerBackToMax } from "./backToMax.ts";
import { registerViewSwitches } from "./lightLister.ts";
import { registerTargets } from "./targets.ts";
import { cablesForDrawing, registerCables } from "./cables.ts";
import { goesWithSelected, registerFollows } from "./follows.ts";
import { registerUvEditor } from "./uvEditor.ts";
import { registerBaking } from "./bake/light.ts";
import { initPlugins } from "./plugins/plugins.ts";
import { registerRecipes } from "./bake/recipes.ts";
import { registerGrids } from "./grids.ts";
import type { SceneNode as DocNode } from "@3js-studio/scene";
import type { BakedLight, BakeLook, BakeLooks } from "./sceneView.ts";
import { registerScripting } from "./script.ts";
import { placedLightId } from "./placedLights.ts";
import { generatedParts, hostMaterialFor, placedLightsOf, placedMaterialReady, prepareHosts, registerGenerators } from "./generators.ts";
import { cookedElsewhere, cookedGraph, drawnContextFor } from "./graphContext.ts";
import { registerSplineActions, runSplineOp } from "./splines.ts";
import { registerActiveShadeActions } from "./render/activeShade.ts";
import { registerRenderActions } from "./render/render.ts";
import { popupOpen } from "./popups.ts";
import { registerSnapActions } from "./snaps.ts";
import {
  closeGroup,
  detach,
  explode,
  freezeSelection,
  group,
  hideSelection,
  hideUnselected,
  linkTo,
  openGroup,
  selectedRoots,
  toggleIsolate,
  unfreezeAll,
  ungroup,
  unhideAll,
} from "./organise.ts";
import { domeTexture } from "./images.ts";
import { assetVersion } from "./materials/assets.ts";
import { onVertexBaked } from "./vertexBakes.ts";
import { attributesRead, materialFor, onTextureFailed, onTextureReady, openHost, syncMaterials } from "./materials/build.ts";
import { checkCodeMapsOn, codeMapsRead, compileMaterialsAhead } from "@3js-studio/materials";
import { diskKey, diskLooked, documentLoaded } from "./project/disk.ts";
import { folderRead, forgetMaps, link, linkMaps, onMapLinked } from "./projectFolder.ts";
import { forgetVolumeHeaders, onVolumeRead } from "./volumes/fileVolume.ts";
import { registerMaterialActions } from "./materials/editor.ts";
import { applyLook, giveTangents, SceneView } from "./sceneView.ts";
import { castInView, castInViews, drawShadowMaps, registerCastShadows, shadowsLive, shadowsToCompile } from "./castShadows.ts";
import { cookOffPage } from "./cookOffPage.ts";
import { stillArriving } from "./settled.ts";
import { graphColour, graphDisplay } from "./graphState.ts";
import { registerExposing } from "./exposing.ts";
import { hideInsideHelpers, insideIcon, insideObject, insideOf, insideParts, insidePick, isInside, keepHandle, opened, registerInside, sayInside, stepOut } from "./inside.ts";
import { cancelPicking, pickingTarget } from "./picking.ts";
import { registerTools } from "./tools.ts";
import { registerObjectProperties } from "./objectProperties.ts";
import { endClickMode, registerModes } from "./poly/modes.ts";
import { cancelDragMode, registerDragModes } from "./dragMode.ts";
import { registerOpDrags } from "./poly/drags.ts";
import { registerUnits } from "./units.ts";
import { editPreview } from "./levelState.ts";
import { followOperand, initBooleanOperands } from "./booleanOperands.ts";
import { followSubObject, initSubObjects, nothingPicked, pickedBox, pickSubObject, pressSubObject, regionSubObject, subObject, subObjectSelect } from "./subobjects.ts";
import { attachGizmo, followGizmo, gizmoProxy, isPulled, onlyHandles, pullHandles } from "./transform.ts";
import { handleAt, handlesIn, markHandles, placeHandles, registerHandles } from "./ikHandles.ts";
import { markJoint } from "./joints.ts";

export const keymap = maxKeymap;
export const actions = new Actions();

/** What the studio puts in the viewports' scene (TresJS owns the scene): content, light, pivot. */
export const world = new THREE.Group();
world.name = "studio";
export const content = new THREE.Group();
content.name = "content";
world.add(content);
// A neutral studio light, so any scene reads clearly; the scene's own lights come later.
const studioLight = new THREE.Group();
// Not the scene's: a bake leaves it out (bake/light.ts).
studioLight.userData.viewAid = true;
studioLight.add(new THREE.HemisphereLight(0xeef2f6, 0x4a525c, 1.1));
const sun = new THREE.DirectionalLight(0xfff6ea, 1.8);
sun.position.set(3, 5, 4);
studioLight.add(sun);
world.add(studioLight);

export const file = shallowRef<MaxFile | null>(null);
export const fileName = ref("");
export const loading = ref(false);
export const problem = ref("");
/** The opened .max file's nodes. */
export const nodes = shallowRef<SceneNode[]>([]);
/**
 * Meshes that come from files, by import key (`source#index`, as a document's import base names
 * them): what a `.max` file's loader drew for each node, or what a `.3js` file carried. The first
 * node to show one gets it; any other (an instance, clone or Reference) a copy sharing geometry
 * and materials.
 */
export const meshLibrary = new Map<string, THREE.Object3D[]>();
const handedOut = new Set<string>();
export const importKey = (source: string, index: number) => `${source}#${index}`;

export { maxId };
/** The node's index in the opened .max file, or null for a node made here. */
export const maxIndexOf = (id: string): number | null =>
  id.startsWith("max:") ? Number(id.slice(4)) : null;

/** The scene document: what the studio made, with undo. */
export const model = new SceneModel();
/** Bumped on every document change, for the panels to read it again. */
export const docVersion = ref(0);
/**
 * Bumped when the scene itself changed: not when another frame is shown, whose animated values come from the tracks.
 * What is saved goes by this.
 */
export const editVersion = ref(0);
/** Bumped when what the Scene Explorer lists may have changed: not for a move or a setting. */
export const treeVersion = ref(0);
/** Bumped when undo or redo becomes possible or not. */
export const historyVersion = ref(0);
model.history.onChange(() => historyVersion.value++);

export const selection = new Selection<string>();
export const selected = shallowRef<readonly string[]>([]);

/** Bumped whenever the viewports change something the UI shows: labels, modes, the active view. */
export const viewportVersion = ref(0);
export const viewports = shallowRef<Viewports | null>(null);

// Max gives each new object a random wire colour; these are ours, picked to read on the slate views.
export const WIRE_COLORS = [
  "#8fb8de",
  "#d9a86c",
  "#9ccf9a",
  "#d58f9c",
  "#b7a3e0",
  "#7fc9c4",
  "#d6cf86",
  "#c49a7a",
];
const wireMaterials = WIRE_COLORS.map((color) => new THREE.LineBasicMaterial({ color }));
const edgeMaterial = new THREE.LineBasicMaterial({ color: WIRE_COLORS[0] });
const fallbackMaterial = new THREE.MeshStandardMaterial({ color: 0xa9b2bc, roughness: 0.65 });

/** Which row of each stack is selected, by selection id; Show End Result off draws up to it. */
export const selectedRow = shallowRef(new Map<string, number>());
export const showEndResult = ref(true);

/** Isolate Selection's nodes (organise.ts), read by the scene view. */
export const isolation: { nodes: Set<string> | null } = { nodes: null };

/** Files' objects' bases, once read or as a `.3js` held them: geometry bytes and material places. */
export const importedBases = new Map<string, { base: Uint8Array; materials: [number, number][] }>();
/** Files merged into the scene, each named by `source` in the objects that show it. */
const mergedFiles = new Map<string, MaxFile>();
/** Whether a file of this name is in the scene already, for Merge to name another apart. */
export const sourceInUse = (source: string) => mergedFiles.has(source) || [...meshLibrary.keys()].some((k) => k.startsWith(`${source}#`));

/** The geometry under an opened file's object's modifiers, from the file or from what a `.3js` kept. */
export function importedBaseOf(source: string, index: number) {
  const key = importKey(source, index);
  const kept = importedBases.get(key);
  if (kept) return kept;
  // A glTF file has no Max stack to read; falling through, a .glb merged into an open .max read that file's object of
  // the same number. Its objects don't evaluate modifiers yet.
  if (gltfSources.has(source)) return null;
  const f = mergedFiles.get(source) ?? file.value;
  if (!f) return null;
  try {
    const read = f.stack(index);
    // The loader gave each material id a material index; a stack's groups carry ids.
    let surface: THREE.Mesh | undefined;
    for (const part of meshLibrary.get(key) ?? []) part.traverse((o) => (surface ??= o instanceof THREE.Mesh && !o.userData.helper ? o : undefined));
    const materials = f.mesh(index).groups.map((g, k): [number, number] => [g.materialId, surface?.geometry.groups[k]?.materialIndex ?? 0]);
    const made = { base: read.base, materials };
    importedBases.set(key, made);
    return made;
  } catch {
    return null;
  }
}

/** Whether a node is drawn beside the document's own hiding: the notes layer's switches (notes.ts fills it). */
export const viewShows: { node?: (node: DocNode) => boolean } = {};

/**
 * What the views draw otherwise than the document has it, for as long as they draw (playControls.ts fills it in): `begin` puts it
 * there and `end` puts the scene's own drawing back, so whatever reads the scene between two draws finds it as it is.
 */
export const posing: { begin?: () => void; end?: () => void } = {};

/** What else wants to know the views drew the scene again (the active grid following its object). */
export const drawnListeners: (() => void)[] = [];

/** What waits to be compiled for the views; `later`: what shows meanwhile stands in for it, so what doesn't show yet goes first. */
const toCompile: { drawn: THREE.Object3D; later: boolean; done: () => void; failed: (error: unknown) => void }[] = [];
/** The renderer compiling some of it: one made anew after its device was lost doesn't wait for the old one's. */
let compilingOn: unknown = null;
/** How many of the ones that can wait go at once: together they take a fraction of the time, and those that can't wait for no more than these. */
const LATER_AT_ONCE = 12;

/**
 * Compiles what is about to show for the views, off the page's thread and the browser's GPU one. A shader first asked for by
 * the frame that draws it holds the GPU process while it compiles: the seventy of a furnished room kept every frame back
 * for 18 s, the page's own panels with them, though its scripts were free. What waits is compiled together, many at once.
 */
export async function compiledForViews(drawn: THREE.Object3D, { later = false } = {}): Promise<void> {
  const worn = new Set<THREE.Material>();
  drawn.traverse((o) => [(o as THREE.Mesh).material ?? []].flat().forEach((m) => worn.add(m)));
  // What waits for its functions holds nothing else up.
  const read = codeMapsRead([...worn]);
  if (read) {
    reading++;
    await read.finally(() => reading--);
  }
  const by = viewports.value?.renderer;
  const versions = new Map([...worn].map((m) => [m, m.version]));
  await new Promise<void>((done, failed) => {
    toCompile.push({ drawn, later, done, failed });
    queueMicrotask(compileSome);
  });
  // Another renderer (the GPU was lost meanwhile) has none of it.
  if (!by || viewports.value?.renderer !== by) return;
  if (compiledBy !== by) [compiledOn, compiledBy] = [new WeakMap(), by];
  drawn.traverse((o) => {
    const { geometry, material } = o as THREE.Mesh;
    // An instanced draw is another shader than a mesh's.
    if (geometry && !Array.isArray(material) && !(o as THREE.InstancedMesh).isInstancedMesh) compiledOn.set(material, (compiledOn.get(material) ?? new Map()).set(layoutOf(geometry, o.matrixWorld), versions.get(material)!));
  });
}
/** What the views have compiled each material for: how it was drawn (`layoutOf`), and its version then. */
let compiledOn = new WeakMap<THREE.Material, Map<string, number>>();
/** The renderer that did. */
let compiledBy: unknown = null;
/** What of a geometry, where it stands, a pipeline is made for: its attributes, and whether it is mirrored. */
export const layoutOf = (g: THREE.BufferGeometry, at: THREE.Matrix4): string =>
  Object.entries(g.attributes).map(([name, a]) => `${name}${a.itemSize}${a.normalized ? "n" : ""}${a.array.constructor.name}`).join() + (g.index ? "i" : "") + (at.determinant() < 0 ? "m" : "");
/** Whether the views have what draws a material, as it is now, on geometry like this. */
export const isCompiledOn = (material: THREE.Material, geometry: THREE.BufferGeometry, at: THREE.Matrix4): boolean => compiledBy === viewports.value?.renderer && compiledOn.get(material)?.get(layoutOf(geometry, at)) === material.version;
/** How many wait for the compiler to read their materials' functions. */
let reading = 0;
function compileSome(): void {
  const on = viewports.value?.renderer ?? null;
  if ((compilingOn && compilingOn === on) || !toCompile.length) return;
  const first = toCompile.filter((c) => !c.later);
  const some = first.length ? first : toCompile.slice(0, LATER_AT_ONCE);
  for (const c of some) toCompile.splice(toCompile.indexOf(c), 1);
  compilingOn = on;
  void compileTogether(some.map((c) => c.drawn))
    .then(() => some.forEach((c) => c.done()), (error) => some.forEach((c) => c.failed(error)))
    .then(() => {
      if (compilingOn === on) compilingOn = null;
      compileSome();
    });
}

/**
 * three's compileAsync collects what it compiles as it is called: the objects are shown and left uncullable only for that
 * call, and the camera sees what a shaded view with edged faces does. Through the camera of a wireframe view, as the first of
 * the four is, it met no surface and no light, and compiled nothing the others draw.
 */
async function compileTogether(drawn: THREE.Object3D[]): Promise<void> {
  const v = viewports.value;
  if (!v?.views.length) return;
  // Under one root for the call, each still where it is in the scene.
  const root = new THREE.Group();
  root.children = drawn;
  // Again where the lights began to cast meanwhile: it is drawn with their shadows.
  let casting: boolean;
  do {
    casting = shadowsToCompile(drawn);
    for (const camera of camerasToCompile(v)) await compileThrough(v, root, v.scene, camera);
  } while (casting !== shadowsLive());
}
/** Whether something is still being compiled before the views draw it. */
export const compilingForViews = (): boolean => compilingOn !== null || toCompile.length > 0 || reading > 0;
/** One camera of each kind the shaded views have: a shader's direction to the eye is written differently for an orthographic one. */
export function camerasToCompile(v: Viewports): THREE.Camera[] {
  const shaded = v.views.filter((view) => view.shading === "shaded").map((view) => view.camera);
  const cameras = [shaded.find((c) => c instanceof THREE.OrthographicCamera), shaded.find((c) => !(c instanceof THREE.OrthographicCamera))].filter((c) => !!c);
  return cameras.length ? cameras : [v.views[0]!.camera];
}
/** `compileTogether` of what is under `root` through one camera, with the lights and surroundings of `scene`. */
export function compileThrough(v: Viewports, root: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera): Promise<void> {
  const was: [THREE.Object3D, boolean, boolean][] = [];
  root.traverse((o) => {
    was.push([o, o.visible, o.frustumCulled]);
    o.visible = true;
    o.frustumCulled = false;
  });
  const { mask } = camera.layers;
  for (const layer of [LAYER.content, LAYER.edges, LAYER.overlay]) camera.layers.enable(layer);
  const compiled = v.renderer.compileAsync(root, camera, scene);
  camera.layers.mask = mask;
  for (const [o, visible, culled] of was) {
    o.visible = visible;
    o.frustumCulled = culled;
  }
  return compiled;
}

/** Baked light's hook (bake/light.ts fills it in registerBaking: the two import each other). */
const bakeHook: { bakedLightFor?: (node: DocNode) => BakedLight | null; bakeFor?: (node: DocNode) => BakeLooks | null } = {};
export const sceneView = new SceneView(() => model.doc, {
  bakedLightFor: (node) => bakeHook.bakedLightFor?.(node) ?? null,
  bakeFor: (node) => bakeHook.bakeFor?.(node) ?? null,
  shows: (node) => viewShows.node?.(node) ?? true,
  onDrawn: () => {
    exposeLights();
    for (const listener of drawnListeners) listener();
    viewports.value?.requestRender();
  },
  editPreview: () => editPreview.value,
  // The open's cook in a worker: a heavy scene's modifiers held the page for seconds as it opened.
  cookOffPage: (objects, land) => cookOffPage(objects, land),
  prepareDrawn: compiledForViews,
  hostMaterialFor: (node) => hostMaterialFor(node),
  materialFor: (node) => {
    if (!node.material) return null;
    const object = node.object ? baseObjectOf(model.doc, node.object) : undefined;
    const fromFile = object?.base.kind === "import" ? object.base : null;
    const made = materialFor(model.doc, node.material, { keepFile: !!fromFile });
    // A file's mesh numbers its materials the loader's way, not by material ID.
    if (!Array.isArray(made) || !fromFile) return made;
    const places = importedBaseOf(fromFile.source, fromFile.index)?.materials ?? [];
    const out = [...made];
    for (const [id, place] of places) out[place] = made[id] ?? made[0]!;
    return out;
  },
  isolated: () => isolation.nodes,
  importedParts: (node) => {
    const object = node.object ? model.doc.objects[node.object] : undefined;
    let base = object;
    for (let k = 0; base?.base.kind === "reference" && k < 64; k++)
      base = model.doc.objects[base.base.object];
    if (base?.base.kind !== "import") return [];
    const key = importKey(base.base.source, base.base.index);
    const parts = meshLibrary.get(key) ?? [];
    if (handedOut.has(key)) return parts.map((p) => p.clone());
    handedOut.add(key);
    return parts;
  },
  generatedParts: (node) => generatedParts(node),
  placedLights: (node) => placedLightsOf(node),
  importedBase: (source, index) => {
    const read = importedBaseOf(source, index);
    return read && { base: read.base, materials: new Map(read.materials) };
  },
  graphShows: (object) => (graphDisplay.value?.object === object ? graphDisplay.value.node : undefined),
  graphContext: (object) => drawnContextFor(object),
  graphCooked: (object) => cookedGraph(object),
  graphElsewhere: (object, drawn) => cookedElsewhere(object, drawn),
  graphColour: (object) => (graphColour.value?.object === object ? graphColour.value.attribute : undefined),
  graphAttributes: (object) => [...new Set(Object.values(model.doc.nodes).flatMap((n) => (n.object === object ? attributesRead(model.doc, n.material) : [])))],
  upTo: (object) => {
    if (showEndResult.value) return undefined;
    const id = selected.value.length === 1 ? selected.value[0]! : null;
    const node = id ? model.doc.nodes[id] : undefined;
    if (!node || node.object !== object) return undefined;
    const row = selectedRow.value.get(id!) ?? 0;
    const count = model.doc.objects[object]?.modifiers.length ?? 0;
    // Rows are top first, the base last: row k is modifier count − 1 − k, the base −1.
    return Math.max(count - 1 - row, -1);
  },
});
content.add(sceneView.root);
// What an export, a render or a picture waits for before reading the whole scene: the file being read, and what the open's
// cook hasn't handed to the views yet.
stillArriving(() => (loading.value ? "the scene file is still being read" : ""));
stillArriving(() => {
  const { objects, preparing } = sceneView.arriving();
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [objects && plural(objects, "object is still being cooked", "objects are still being cooked"), preparing && plural(preparing, "object's materials are being prepared for the views", "objects' materials are being prepared for the views")].filter(Boolean).join(", ");
});

/**
 * The editor's parts as one object (docs/embedding.md): code written from now on takes them from here rather than
 * importing each, so that one day a page can hold more than one editor by handing each its own. Today there is one,
 * and this is it.
 */
export interface EditorContext {
  model: SceneModel;
  sceneView: SceneView;
  viewports: typeof viewports;
  selection: Selection<string>;
  actions: Actions;
}
export const editor: EditorContext = { model, sceneView, viewports, selection, actions };
let modifiersLoaded = false;
const modifiersReady = loadModifiers().then(() => {
  // The geometry core's field operators on the engine's WebAssembly kernels: the same fields and skins, 2 to 4 times faster.
  useKernels(fieldKernels());
  modifiersLoaded = true;
  readOperations();
  sceneView.update("all");
});

let transforming = false;
// Before anything reads the new document: whose files its names lead to.
model.onChange((_, cause) => cause === "load" && documentLoaded());
model.onChange((changes, cause) => {
  // A cable on its way moves no light, no view and nothing the panels show.
  if (sceneView.carrying && sceneView.carry(changes)) return viewports.value?.requestRender();
  // Another scene: the grid sized to what it holds, once what it cooks (a host's generators) is drawn.
  // An empty scene in a unit of its own gets a 1 m grid; one saved before scenes said keeps Max's 10 units.
  if (cause === "load") requestAnimationFrame(() => requestAnimationFrame(() => viewports.value?.fitGrid(model.doc.units ? 10 / metresPerUnit(model.doc) : 100)));
  // Another System Unit: lights fall off and their icons are sized in it (lightView.ts).
  if (changes.some((c) => c.path === "scene/units")) requestAnimationFrame(() => sceneView.update("all"));
  // Drawn at once (the gizmo and brackets below read where things now are); only before the
  // modifier engine has loaded does drawing wait for it.
  // Materials and maps change in place (a node needs drawing again only when its own material changes): the views just need a new frame.
  syncMaterials(model.doc);
  viewports.value?.requestRender();
  if (cause === "load") sceneView.update("all");
  else if (modifiersLoaded) sceneView.update(changes);
  else
    void modifiersReady.then(() => {
      sceneView.update(changes);
      refreshSelection();
      attachGizmo();
    });
  docVersion.value++;
  if (cause !== "animate") editVersion.value++;
  const placing = changes.length > 0 && cause !== "load" && changes.every((c) => /\/(transform|params)(\/|$)|^scene\/animation/.test(c.path));
  if (!placing) treeVersion.value++;
  // A move changes no light's settings; a light's own move shows in its preview, which follows its group. A Sun's does:
  // where it points is its colour and its sky.
  if (!changes.length || changes.some((c) => !/\/transform(\/|$)/.test(c.path)) || sceneView.lights().some((l) => l.type === "sunLight")) defaultLighting();
  // Views looking through cameras follow them.
  syncCameraViews();
  syncCameraMaps();
  // What undo took away can't stay selected.
  const kept = selected.value.filter((id) => model.doc.nodes[id] || (isInside(id) && insideOf(id)));
  if (kept.length !== selected.value.length) selection.set(kept);
  else if (!transforming) {
    refreshSelection();
    attachGizmo();
  }
});

/** The Object3D that carries a node's transform. */
export function objectOf(id: string): THREE.Object3D | undefined {
  if (isInside(id)) return insideObject(id);
  return sceneView.groupOf(id);
}

const drawnBy = (id: string, of: (id: string) => THREE.Object3D[]): THREE.Object3D[] => {
  if (isInside(id)) return insideParts(id);
  return model.doc.nodes[id]?.group ? subtree(model.doc, id).flatMap((n) => of(n.id)) : of(id);
};
/** The meshes and lines that draw a node, a placed scene's among them: a group's head, everything in the group. */
export const partsOf = (id: string): THREE.Object3D[] => drawnBy(id, (n) => sceneView.drawnFor(n));
/** Those whose lines whiten when it is selected. A placed scene's don't: a copy that plays has its shaders made with the materials it wears. */
const whitened = (id: string): THREE.Object3D[] => drawnBy(id, (n) => sceneView.partsOf(n));

/** A selected item as the panels show it. */
export interface Item {
  id: string;
  name: string;
  color: string;
  /** The .max node, for one from an opened file. */
  max: SceneNode | null;
}

export function wireColor(index: number): string {
  return WIRE_COLORS[index % WIRE_COLORS.length]!;
}

export const selectedItems = computed<Item[]>(() => {
  void docVersion.value;
  return selected.value
    .map((id): Item | null => {
      const node = model.doc.nodes[id];
      const inside = isInside(id) ? insideOf(id) : null;
      if (inside) return { id, name: inside.path, color: inside.node.wireColor, max: null };
      if (!node) return null;
      const index = maxIndexOf(id);
      const max = index === null ? null : (nodes.value.find((n) => n.index === index) ?? null);
      return { id, name: node.name, color: node.wireColor, max };
    })
    .filter((i): i is Item => !!i);
});

/** Draws the selection again after what is selected changed shape. */
export function refreshSelection(): void {
  const v = viewports.value;
  if (!v) return;
  const icons = selected.value.flatMap((id) => (model.doc.nodes[id]?.group ? subtree(model.doc, id).map((n) => n.id) : [id]).map((n) => (isInside(n) ? insideIcon(n) : sceneView.iconOf(n)))).filter((o) => o !== undefined);
  v.setSelection(selected.value.map(whitened), icons);
  // What is selected draws by itself, so its edges whiten and a drag moves it alone.
  sceneView.keepUnbatched(selected.value);
  v.setOpenGroups([
    ...Object.values(model.doc.nodes)
      .filter((n) => n.group?.open && sceneView.groupOf(n.id))
      .map((n) => ({ head: sceneView.groupOf(n.id)!, parts: whitened(n.id) })),
    // An opened placement is bracketed as an open group is, and taken whole the same way.
    ...[...opened.value].flatMap((id) => {
      const head = objectOf(id);
      return head ? [{ head, parts: isInside(id) ? partsOf(id) : sceneView.drawnFor(id) }] : [];
    }),
  ]);
}

const clearListeners = new Set<() => void>();
/** Runs before the scene is cleared for another file. */
export function onClear(listener: () => void): void {
  clearListeners.add(listener);
}

function held(event: MouseEvent, modifier: KeyModifier): boolean {
  return modifier === "ctrl"
    ? event.ctrlKey || event.metaKey
    : modifier === "alt"
      ? event.altKey
      : event.shiftKey;
}

selection.onChange((items) => {
  selected.value = items;
  refreshSelection();
  attachGizmo();
});

/** Runs when a view moves or changes (files.ts keeps the views as last left). */
const viewListeners = new Set<() => void>();
export const onViewsMoved = (listener: () => void) => void viewListeners.add(listener);
/** The camera each view looks through (cameraViews.ts fills it in), for files.ts to keep with the views. */
export const viewCameras = { get: (): (string | null)[] => [], set: (_ids: readonly (string | null)[]): void => {} };

/** Max's main tools: Select, or Select and Move, Rotate, Scale with their gizmo. */
export type Tool = "select" | TransformMode;
export const tool = ref<Tool>("select");

/** Runs when another tool takes over (the Create panel's tool lets go of the views). */
const toolListeners = new Set<() => void>();
export function onToolChange(listener: () => void): void {
  toolListeners.add(listener);
}

export function setTool(next: Tool): void {
  tool.value = next;
  for (const listener of toolListeners) listener();
  attachGizmo();
}

/** Where the quad menu opens (set by a right click in a view; panels.ts reads it as quadAt). */
export const quadMenuAt = ref<{ x: number; y: number } | null>(null);

/** The region being dragged for a region select, in viewport pixels. */
export const region = shallowRef<RegionDraw | null>(null);
/** Max's Selection Region flyout (Q with Select active cycles it) and Window/Crossing. */
export const regionShape = ref<RegionShape>("rectangle");
export const regionWindow = ref(false);
/**
 * Max's Selection Lock Toggle: clicks and regions in the views leave the selection alone, objects or a level's parts, and a
 * drag anywhere moves, rotates or scales it. Never on with nothing selected: a lock on nothing only stops a click selecting.
 */
export const selectionLocked = ref(false);
/** Whether there is something to lock: at a level with parts to pick, picked parts. */
export const canLockSelection = computed(() => selected.value.length > 0 && !nothingPicked());
watch([regionShape, regionWindow], () => {
  if (!viewports.value) return;
  viewports.value.regionShape = regionShape.value;
  viewports.value.regionWindow = regionWindow.value;
});

export { attachGizmo };

const TRANSFORM_LABELS: Record<TransformMode, string> = {
  translate: "Move",
  rotate: "Rotate",
  scale: "Scale",
};

// Whether Shift was down when the last press began: a transform drag started so clones (Max).
let shiftPress = false;
window.addEventListener("pointerdown", (e) => (shiftPress = e.shiftKey), { capture: true });
let cloning: { ids: string[]; start: THREE.Matrix4[] } | null = null;
/**
 * While Shift+dragging, copies of the dragged objects stay where they started, as in Max: the
 * original seems to stay and the clone to move (at the end the clones are made where the drag
 * ended and the originals go back).
 */
const cloneGhosts = new THREE.Group();
cloneGhosts.name = "shift clone ghosts";
world.add(cloneGhosts);

function showCloneGhosts(ids: string[]) {
  for (const id of ids) {
    const group = sceneView.groupOf(id);
    if (!group) continue;
    group.updateMatrixWorld(true);
    const ghost = group.clone(true);
    // Not a node: nothing in it is picked or named as one.
    ghost.traverse((o) => delete o.userData.studioId);
    ghost.matrixAutoUpdate = false;
    ghost.matrix.copy(group.matrixWorld);
    cloneGhosts.add(ghost);
  }
}

function clearCloneGhosts() {
  // The ghosts share geometry and materials with the objects: only the ghosts themselves go.
  cloneGhosts.clear();
}

/**
 * Writes what the gizmo did to document nodes into the document, as one undo step per drag. With
 * Shift held, the drag is taken back at its end and Clone Options asks what to make there.
 */
function recordTransforms(phase: "change" | "end") {
  const ids = selected.value.filter((id) => model.doc.nodes[id]);
  const inside = selected.value.filter(isInside);
  if (phase === "change" && (ids.length || inside.length)) {
    if (!model.inProgress) {
      const roots = selectedRoots();
      cloning =
        shiftPress && roots.length && pivotMode.value === "none" && !roots.some(isPulled) ? { ids: roots, start: worldsOf(roots) } : null;
      if (cloning) showCloneGhosts(roots);
      beginPivotDrag(ids);
      model.begin(TRANSFORM_LABELS[viewports.value?.transformMode ?? "translate"]);
      // The clone goes anywhere: a part that slides leaves its line for the drag, which is taken back at its end.
      const sliding = cloning ? roots.filter((id) => model.doc.nodes[id]?.joint?.kind === "slide") : [];
      for (const id of sliding) model.set(`node:${id}/joint`, undefined);
      if (sliding.length) followGizmo();
      transforming = true;
    }
    // Every node of this step of the drag told at once, so what reads several of them (a Boolean and its operand)
    // never sees some moved and some not.
    model.transact(TRANSFORM_LABELS[viewports.value?.transformMode ?? "translate"], () => {
      // A part that follows a joint through a published input, selected with it, is still where it was: written, it would
      // put the joint back.
      const joints = ids.some((id) => model.doc.nodes[id]!.joint);
      const moved = ids.flatMap((id): [string, Transform][] => {
        const o = sceneView.groupOf(id);
        // What stands on something else that moves comes with that: its own place is still where it was.
        if (!o || isPulled(id) || goesWithSelected(id)) return [];
        const transform: Transform = {
          position: o.position.toArray(),
          rotation: o.quaternion.toArray() as Transform["rotation"],
          scale: o.scale.toArray(),
        };
        return joints && JSON.stringify(transform) === JSON.stringify(model.doc.nodes[id]!.transform) ? [] : [[id, transform]];
      });
      // With a pivot mode on, what moved is the pivot or the object, written below: a joint would hold the pivot's turn as its own.
      if (pivotMode.value === "none") for (const [id, transform] of moved) model.set(`node:${id}/transform`, transform);
      for (const id of inside) if (!isPulled(id)) keepHandle(id);
      pullHandles(false);
      applyPivotDrag();
    });
  }
  if (phase === "end" && transforming) {
    transforming = false;
    try {
      model.transact("Move", () => pullHandles(true));
    } catch (error) {
      // The step still ends, with what was moved.
      sayInside(error instanceof Error ? error.message : String(error));
    }
    endPivotDrag();
    if (cloning) {
      const { ids: roots, start } = cloning;
      cloning = null;
      clearCloneGhosts();
      const end = worldsOf(roots);
      model.cancel();
      requestDragClone(roots, start, end);
    } else model.commit();
  }
}

/** Escape in a drag of the gizmo: everything it moved goes back where it was. */
function dropDrag(): void {
  if (!transforming || !viewports.value?.dropTransform()) return;
  transforming = false;
  cloning = null;
  clearCloneGhosts();
  endPivotDrag();
  model.cancel();
  refreshSelection();
  attachGizmo();
}

/** The node an Object3D draws, by the ids the scene view and the file's loader leave on them. */
export function nodeIdOf(o: THREE.Object3D): string | undefined {
  // The scene view's id first: a clone of a file's object carries copies of the loader's parts,
  // whose `maxIndex` names the original.
  for (let p: THREE.Object3D | null = o; p; p = p.parent)
    if (p.userData.studioId) return p.userData.studioId as string;
  for (let p: THREE.Object3D | null = o; p; p = p.parent)
    if (p.userData.maxIndex !== undefined) return maxId(p.userData.maxIndex as number);
  return undefined;
}

/** The render flags of what an Object3D draws: its node's, and for a part of a placed scene its own object's in there too. */
export function renderFlagsAt(o: THREE.Object3D): RenderFlags {
  return flagsWithin(renderedAs(model.doc, nodeIdOf(o) ?? ""), o.userData.placedRender as RenderFlags | undefined);
}

/** Which of `sceneView.lights()` a three.js light is, by its id there. */
export const lightIdOf = (o: THREE.Light): string | undefined => placedLightId(o) ?? nodeIdOf(o);

/** Max's Selection Filter on the main toolbar: what a click or a region may pick. */
export type SelectionFilter = "all" | "geometry" | "lights" | "cameras" | "notes";
export const selectionFilter = ref<SelectionFilter>("all");
function passesFilter(id: string): boolean {
  // A note's marks are picked through the Notes filter alone, and nothing else is then: notes stay apart from the model.
  const isNote = !!model.doc.nodes[id]?.note;
  if (selectionFilter.value === "notes" || isNote) return selectionFilter.value === "notes" && isNote;
  if (selectionFilter.value === "all") return true;
  const object = model.doc.nodes[id]?.object;
  const kind = object ? model.doc.objects[object]?.base.kind : undefined;
  // A group's head has no object of its own: it passes, and its members decide nothing here.
  if (!kind) return !object;
  if (selectionFilter.value === "lights") return kind === "light";
  if (selectionFilter.value === "cameras") return kind === "camera";
  return kind !== "light" && kind !== "camera";
}

/**
 * Selection ids under the pointer or inside a region: what can be picked (not frozen), and for a
 * member of a closed group, the group.
 */
export function idsOf(objects: THREE.Object3D[]): string[] {
  const ids = objects.flatMap((o) => {
    const id = nodeIdOf(o);
    if (!id) return [];
    // The box round an opened scene inside another.
    if (isInside(id)) return insideOf(id) ? [id] : [];
    if (!model.doc.nodes[id] || !isPickable(model.doc, model.doc.nodes[id]) || !passesFilter(id)) return [];
    const target = pickTarget(model.doc, id);
    return target === id ? (pickInside(id, o) ?? []) : [target];
  });
  return [...new Set(ids)];
}
/** The handle whose mark a press is on, if the filter lets it be picked. It is taken without opening what it is in. */
function pickedHandle(event: MouseEvent): string | undefined {
  const id = handleAt(event);
  return id && (isInside(id) ? selectionFilter.value === "all" || selectionFilter.value === "geometry" : passesFilter(id)) ? id : undefined;
}
/** What a part of a placement picks: the placement, or once it is opened the exposed object the part is of; null for one of none. */
function pickInside(id: string, o: THREE.Object3D): string | null {
  const node = o.userData.placedNode as string | undefined;
  return node && opened.value.has(id) ? insidePick(id, node) : id;
}

/**
 * The shaded views' default light, an environment: at its usual strength with no lights in the
 * scene; dimmed to a fill once the scene has lights of its own, as Max turns its default lights off;
 * scaled by a Dome light's multiplier when there is one.
 */
// A Dome's image can arrive after its light does, in a shared scene.
watch(assetVersion, () => {
  shownDome = "?";
  defaultLighting();
});
let shownDome = "";
let roomEnvironment: THREE.Texture | null = null;
/** The neutral room the views light with when a scene has no light of its own: `look`'s studio lighting uses it too. */
export const studioEnvironment = (): THREE.Texture | null => roomEnvironment;
let shownSky = "";
export function defaultLighting(): void {
  const scene = viewports.value?.scene;
  if (!scene) return;
  // The scene's view exposure, in stops (Max's Scene Linear Exposure): the scene's light in the views scaled, so the
  // grid, the background, wireframes and icons stay as they are (scaling the whole frame dimmed them too). Renders read
  // each light's own strength (`unexposed`, traceScene.ts) and keep their own exposure.
  const exposure = 2 ** (typeof model.doc.viewExposure === "number" ? model.doc.viewExposure : 0);
  const lights = sceneView.lights().filter((l) => l.params.enabled !== false);
  const dome = lights.find((l) => l.type === "domeLight");
  const intensity = typeof dome?.params.intensity === "number" ? dome.params.intensity : 1;
  scene.environmentIntensity = (dome ? 0.55 * intensity : lights.length ? 0.12 : 0.55) * exposure;
  updateSuns();
  exposeLights();
  // Each Sun's light takes its colour and strength from its height (above); the first with Sky on lights the views when
  // there is no Dome, as it lights a render.
  const sun = dome ? undefined : lights.find((l) => l.type === "sunLight" && l.params.sky !== false);
  if (sun) {
    const made = sunAndSky(sun.params, shiningOf(sun.space));
    scene.environmentIntensity = exposure;
    shownDome = "";
    if (made.key !== shownSky && made.texture && viewports.value) {
      shownSky = made.key;
      const pmrem = new PMREMGenerator(viewports.value.renderer);
      environmentFrom(scene, pmrem.fromEquirectangular(made.texture));
      pmrem.dispose();
    }
    viewports.value?.requestRender();
    return;
  }
  if (shownSky) {
    shownSky = "";
    shownDome = "?";
  }
  // A Dome's image lights the views as it lights a render.
  const image = typeof dome?.params.image === "string" ? dome.params.image : "";
  if (image !== shownDome) {
    shownDome = image;
    if (!image) environmentFrom(scene, null);
    else
      void domeTexture(image).then((texture) => {
        if (!texture || shownDome !== image || !viewports.value) return;
        const pmrem = new PMREMGenerator(viewports.value.renderer);
        environmentFrom(scene, pmrem.fromEquirectangular(texture));
        pmrem.dispose();
        viewports.value.requestRender();
      });
  }
  viewports.value?.requestRender();
}

/**
 * The views' environment: a sky or Dome image prefiltered for them, or the studio's room when null. The one it replaces
 * is freed: a Sun turned or animated makes a new one every quarter degree, and each held GPU memory.
 */
let environmentTarget: { texture: THREE.Texture; dispose(): void } | null = null;
function environmentFrom(scene: THREE.Scene, target: { texture: THREE.Texture; dispose(): void } | null) {
  scene.environment = target ? target.texture : roomEnvironment;
  environmentTarget?.dispose();
  environmentTarget = target;
}

/**
 * The views' lights at the scene's view exposure: each light's own strength (`unexposed`) times 2^stops. Run after
 * every draw too, since a light drawn afresh (a reload, an edited light) comes in at its own strength.
 */
function exposeLights() {
  const exposure = 2 ** (typeof model.doc.viewExposure === "number" ? model.doc.viewExposure : 0);
  world.traverse((o) => {
    // A light's preview is marked a helper (exports leave its icon out) and is lit all the same: every light counts.
    if (!(o instanceof THREE.Light)) return;
    o.userData.unexposed ??= o.intensity;
    const k = (o.userData.unexposed as number) * exposure;
    if (o.intensity !== k) o.intensity = k;
  });
}

/** Each Sun light's directional light, its colour and strength from where it points (@3js-studio/renderers/sky). */
function updateSuns() {
  world.updateMatrixWorld(true);
  world.traverse((o) => {
    const params = o.userData.sun as Record<string, unknown> | undefined;
    if (!(o instanceof THREE.DirectionalLight) || !params) return;
    const made = sunAndSky(params, shiningOf(o.matrixWorld));
    o.color.copy(made.color);
    // Its own strength; the views' exposure scales it after (defaultLighting).
    o.userData.unexposed = made.intensity;
  });
}

/**
 * The views' display toggles, Shift+J's selection brackets and G's grid: kept for every tab and across reloads, as Max
 * keeps them between sessions (each tab started with both on again).
 */
const viewDisplay = useLocalStorage("3js-studio:view-display", { brackets: true, grid: true, helpers: true }, { mergeDefaults: true });
/** Max's Hide by Category, for helpers: how the views look, which changes no object. */
function applyHelpers(): void {
  sceneView.hideHelpers(!viewDisplay.value.helpers);
  hideInsideHelpers(!viewDisplay.value.helpers);
  viewports.value?.requestRender();
}
export const helpersHidden = computed(() => !viewDisplay.value.helpers);
/** What Hide Helpers hides: helpers but for targets and notes, and whatever is marked as a handle. */
function isHelper(id: string): boolean {
  const at = isInside(id) ? insideOf(id) : { doc: model.doc, node: model.doc.nodes[id] };
  const base = at?.node?.object ? at.doc.objects[at.node.object]?.base : undefined;
  return base?.kind === "helper" && base.type !== "target" && !at!.node!.note;
}
/** One made while its category is hidden brings the category back, as in Max. */
export function showHelpers(): void {
  if (!helpersHidden.value) return;
  viewDisplay.value = { ...viewDisplay.value, helpers: true };
  applyHelpers();
}

export function attachViewports(v: Viewports): void {
  viewports.value = v;
  // A click passes through what the selection filter refuses (a note's mark under the model's filters, the model under
  // the Notes filter), so what is behind it is picked.
  v.pickable = (o) => {
    const id = nodeIdOf(o);
    return !id || !model.doc.nodes[id] || (passesFilter(id) && pickInside(id, o) !== null);
  };
  if (v.brackets !== viewDisplay.value.brackets) v.toggleBrackets();
  if (v.grid !== viewDisplay.value.grid) v.toggleGrid();
  applyHelpers();
  // For tests driving a browser: the viewports' state, readable from the page. `window.studio` is the scripting API.
  if (import.meta.env.DEV)
    (window as unknown as { __studio: unknown }).__studio = { viewports: v, model, selection };
  const scene = v.scene;
  scene.add(world);
  // The gizmo sits on a proxy turned to the coordinate system in use (transform.ts). Added here,
  // not at load: transform.ts and this module import each other.
  world.add(gizmoProxy);
  world.add(sceneView.batchGroup);
  // What stands in for a part while a scene opens, compiled before one does (waiting.ts).
  void compiledForViews(sceneView.waiting.probes())
    .catch((error) => console.error("3js Studio: what shows while a scene opens couldn't be compiled:", error))
    .then(() => sceneView.waiting.ready());
  // Each view's look at the bakes (View.surfaceLook: Baked, Baked Light Only in its shading menu), swapped in before it draws.
  v.onViewDraw = (_index, view) => {
    markJoint(view, v.renderer);
    markHandles(view, v.renderer);
    applyLook((view?.surfaceLook as BakeLook | null | undefined) ?? null);
    castInView(v, view);
  };
  v.onDrawing = (drawing) => {
    if (drawing) {
      cablesForDrawing();
      posing.begin?.();
    }
    try {
      sceneView.hideBatched(drawing, () => {
        drawCameraDepths(v.renderer);
        castInViews(v);
      });
      if (drawing) {
        drawShadowMaps(v);
        prepareHosts(v.renderer, v.scene);
        placeHandles(viewDisplay.value.helpers);
      }
    } catch (error) {
      // The draw won't come, nor its end.
      posing.end?.();
      throw error;
    }
    if (!drawing) posing.end?.();
  };
  const pmrem = new PMREMGenerator(v.renderer);
  roomEnvironment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = roomEnvironment;
  pmrem.dispose();
  defaultLighting();
  v.onChange = () => {
    viewportVersion.value++;
    for (const listener of viewListeners) listener();
  };
  v.onNavigate = (index) => {
    viewNavigated(index);
    for (const listener of viewListeners) listener();
  };
  v.onTransform = (phase) => {
    // At a modifier's sub-object level the gizmo moves the sub-object, not the selection.
    if (followSubObject(phase) || followOperand(phase)) return;
    followGizmo();
    recordTransforms(phase);
    // The next drag starts from where this one left the objects.
    if (phase === "end") attachGizmo();
  };
  v.subObjectBox = pickedBox;
  v.isPreparing = (o) => sceneView.isPreparing(o);
  v.arrivingBox = () => sceneView.arrivingBox();
  v.onPicking = (picking) => (picking ? posing.begin : posing.end)?.();
  v.selectedBox = (k) => {
    const id = selected.value[k] ?? "", box = new THREE.Box3();
    for (const part of partsOf(id)) box.expandByObject(part);
    const at = box.isEmpty() && objectOf(id)?.getWorldPosition(new THREE.Vector3());
    if (at) box.expandByPoint(at);
    return box.isEmpty() ? null : box;
  };
  // The transform gizmo hides while a mode has the pointer, and comes back after.
  v.onToolChange = () => attachGizmo();
  v.regionShape = regionShape.value;
  v.regionWindow = regionWindow.value;
  v.onRegionDrag = (draw) => (region.value = draw);
  v.onContextMenu = (event) => {
    quadMenuAt.value = { x: event.clientX, y: event.clientY };
  };
  v.onRegion = (objects, event, area) => {
    if (selectionLocked.value || regionSubObject(area, event)) return;
    const ids = [...new Set([...idsOf(objects), ...handlesIn(area.view, area.contains).filter(passesFilter)])];
    if (held(event, keymap.selection.remove)) selection.remove(ids);
    else if (held(event, keymap.selection.add)) selection.add(ids);
    else selection.set(ids);
  };
  v.pressTool = (hit) => {
    const { event } = hit;
    if (selectionLocked.value || subObject.value || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || pickedHandle(event)) return null;
    return playPress.take?.(hit) ?? null;
  };
  // Select and Move, as Max's: a press on a part or an object drags it at once (picking it first if it wasn't), rather
  // than a click to pick it and a second press on the gizmo. Locked, a press anywhere drags the selection, by any tool.
  v.onPress = (event, under) => {
    if (selectionLocked.value) return true;
    if (tool.value === "select" && !subObject.value && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      const knob = pickedHandle(event);
      if (!knob) return false;
      if (!selected.value.includes(knob) || !onlyHandles()) selection.set([knob]);
      return "XYZ";
    }
    if (tool.value !== "translate") return false;
    if (subObject.value) return pressSubObject(event);
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    // A handle's mark is a knob: it goes where the pointer does.
    const handle = pickedHandle(event);
    if (handle) {
      if (!selected.value.includes(handle)) selection.set([handle]);
      return "XYZ";
    }
    const object = under();
    const id = object ? idsOf([object])[0] : undefined;
    if (id === undefined) return false;
    if (!selected.value.includes(id)) selection.set([id]);
    return true;
  };
  v.onPick = (object, event) => {
    if (selectionLocked.value || pickSubObject(event)) return;
    const id = pickedHandle(event) ?? (object ? idsOf([object])[0] : undefined);
    const add = held(event, keymap.selection.add);
    const remove = held(event, keymap.selection.remove);
    if (id === undefined) {
      if (!add && !remove) selection.clear();
    } else if (remove) selection.remove([id]);
    else if (add) selection.add([id]);
    else selection.set([id]);
  };
  v.setContent(content);
}

export function detachViewports(): void {
  viewports.value?.scene.remove(world);
  viewports.value?.dispose();
  viewports.value = null;
}

/** A .max file as a document, its drawing handed to the mesh library under `source`. */
function readMax(next: MaxFile, source: string) {
  // Hidden nodes are built too: hiding is the document's to say (layers, Unhide All).
  const root = buildScene(next, {
    up: "y",
    polygonEdges: true,
    edgeMaterial,
    fallbackMaterial,
    lights: false,
    cameras: false,
    showHidden: true,
  });
  prepare(root);
  void linkMaps(root);
  const imported = importMax(next, root, source);
  for (const [id, parts] of imported.parts) meshLibrary.set(importKey(source, maxIndexOf(id)!), parts);
  return imported;
}

/** Merge: a .max file's scene as a document to bring in, its file kept open under `source` for its stacks. */
export async function readMaxForMerge(source: string, bytes: Uint8Array) {
  const [next] = await Promise.all([MaxFile.open(bytes), loadModifiers()]);
  mergedFiles.set(source, next);
  return readMax(next, source).doc;
}

/**
 * The .glb files opened or merged, by the name their objects know them by: a saved `.3js` keeps each once and reads
 * it again, where a mesh of its own would hold its textures again (Classroom 2's 920 meshes did, hundreds of times
 * over, and the tab ran out of memory autosaving them).
 */
export const gltfSources = new Map<string, Uint8Array>();

/**
 * A glTF (.glb) file read as a document, its meshes handed to the mesh library under `source` by `take()`: an Open
 * reads first and clears the scene after, so a file that doesn't read leaves the scene as it was.
 */
export async function parseGltfFile(source: string, bytes: Uint8Array) {
  const { readGltf } = await import("./importGltf.ts");
  const imported = await readGltf(source, bytes);
  return {
    doc: imported.doc,
    take() {
      gltfSources.set(source, bytes);
      for (const [index, parts] of imported.parts) meshLibrary.set(importKey(source, index), parts);
    },
  };
}

/** A glTF (.glb) file as a document, its meshes in the mesh library under `source` (a Merge). */
export async function readGltfFile(source: string, bytes: Uint8Array) {
  const read = await parseGltfFile(source, bytes);
  read.take();
  return read.doc;
}

/** A .glb is read as glTF; anything else as a .max file. */
const isGltf = (name: string) => /\.glb$/i.test(name);

/** Opens a .max or .glb file in place of the current scene. */
/** `arrive`: called as the scene open makes way, for what the new one is looked up in from there on. */
export async function open(name: string, bytes: Uint8Array, arrive?: () => void): Promise<void> {
  if (isGltf(name)) {
    loading.value = true;
    problem.value = "";
    fileName.value = name;
    try {
      const read = await parseGltfFile(name, bytes);
      clear();
      arrive?.();
      read.take();
      model.load(read.doc);
      viewports.value?.setContent(content);
    } catch (error) {
      problem.value = `${name} did not open: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      loading.value = false;
    }
    return;
  }
  loading.value = true;
  problem.value = "";
  fileName.value = name;
  try {
    const [next] = await Promise.all([MaxFile.open(bytes), loadModifiers()]);
    clear();
    arrive?.();
    file.value = next;
    nodes.value = next.nodes();
    model.load(readMax(next, name).doc);
    viewports.value?.setContent(content);
  } catch (error) {
    problem.value = `${name} did not open: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    loading.value = false;
  }
}

/** Sorts what the loader built onto the views' layers and gives each object its wire colour. */
export function prepare(root: THREE.Object3D) {
  root.traverse((o) => {
    if (o instanceof THREE.LineSegments && o.material === edgeMaterial) {
      o.layers.set(LAYER.edges);
      o.material = wireMaterials[(o.userData.maxIndex as number) % wireMaterials.length]!;
    } else if (o instanceof THREE.Line) {
      // A spline draws in every mode.
      o.layers.enable(LAYER.edges);
    } else if (o instanceof THREE.Mesh) {
      // The reader's own mesh, which the loader keeps while it builds: a saved scene wrote it as text beside the geometry.
      delete o.geometry.userData.maxMesh;
      // Pushed back a little, so edged faces' lines sit on the surface instead of fighting it.
      for (const material of [o.material].flat() as THREE.Material[]) {
        material.polygonOffset = true;
        material.polygonOffsetFactor = 1;
        material.polygonOffsetUnits = 1;
      }
    }
  });
}

/** Empties the scene: the opened file's objects, and the document (Max's Open replaces the scene). */
export function clear() {
  importedBases.clear();
  selection.clear();
  for (const listener of clearListeners) listener();
  forgetMaps();
  model.load(emptyDocument());
  for (const parts of meshLibrary.values())
    for (const part of parts)
      part.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
          o.geometry.dispose();
          for (const material of [o.material].flat() as THREE.Material[])
            if (material !== fallbackMaterial && !wireMaterials.includes(material as never))
              material.dispose();
        }
      });
  meshLibrary.clear();
  gltfSources.clear();
  handedOut.clear();
  file.value?.free();
  file.value = null;
  for (const f of mergedFiles.values()) f.free();
  mergedFiles.clear();
  nodes.value = [];
}

/** Every node that can be picked: what Select All picks from (a closed group as one). */
function selectable(): string[] {
  const ids = Object.values(model.doc.nodes)
    .filter((n) => (n.object || n.group) && isPickable(model.doc, n) && passesFilter(n.id) && sceneView.groupOf(n.id)?.visible !== false)
    .map((n) => pickTarget(model.doc, n.id));
  return [...new Set(ids)];
}

/** Deletes the selected document nodes, and objects and modifiers nothing else uses. */
function deleteSelected() {
  if (model.inProgress) return;
  if (selected.value.some(isInside)) sayInside("An object of a placed scene can't be deleted from here: hide it, or open its scene.");
  deleteNodes(selected.value);
}

/** Deletes nodes (a group with its members) and the objects and modifiers nothing else uses; inside the caller's undo step when one is open. */
export function deleteNodes(ids: readonly string[]): void {
  // A group goes with its members, as in Max.
  const doomed = new Set(
    ids
      .filter((id) => model.doc.nodes[id])
      .flatMap((id) =>
        // A note's marks drawn on a member stay, where they stand (linked on below): notes outlive what they were about.
        model.doc.nodes[id]!.group ? subtree(model.doc, id).filter((n) => !n.note).map((n) => n.id) : [id],
      ),
  );
  // A target camera or light and its target go together, as in Max, whichever of the two was deleted.
  const isTarget = (id: string) => {
    const object = model.doc.nodes[id]?.object;
    const base = object ? model.doc.objects[object]?.base : undefined;
    return base?.kind === "helper" && base.type === "target";
  };
  for (const id of [...doomed]) {
    const aim = model.doc.nodes[id]?.lookAt;
    if (aim && isTarget(aim)) doomed.add(aim);
    if (isTarget(id)) for (const n of Object.values(model.doc.nodes)) if (n.lookAt === id) doomed.add(n.id);
  }
  if (!doomed.size) return;
  model.transact(doomed.size === 1 ? "Delete" : `Delete ${doomed.size} Objects`, () => {
    const doc = model.doc;
    // Children that stay keep their place in the world, linked to the nearest parent that stays.
    for (const child of Object.values(doc.nodes)) {
      if (doomed.has(child.id) || !child.parent || !doomed.has(child.parent)) continue;
      let parent: string | null = child.parent;
      while (parent && doomed.has(parent)) parent = doc.nodes[parent]?.parent ?? null;
      linkTo(parent, [child.id]);
    }
    // What aimed at something going, and isn't going itself, stops aiming.
    for (const n of Object.values(doc.nodes)) if (n.lookAt && doomed.has(n.lookAt) && !doomed.has(n.id)) model.set(`node:${n.id}/lookAt`, undefined);
    // A Loft keeps a shape that goes, as Max's Loft keeps the instance Get Shape took: the shape as its stack leaves it,
    // in its own space, written into the Loft (deleting the profiles after lofting is a Max habit,
    // and the Loft lost its levels).
    for (const m of Object.values(doc.modifiers)) {
      if ((m.type as string) !== "loft" || !Array.isArray(m.params.shapes)) continue;
      const shapes = m.params.shapes as { at: number; node?: string; shape?: unknown }[];
      if (!shapes.some((s) => s.node && doomed.has(s.node) && !s.shape)) continue;
      const kept = shapes.flatMap((s) => {
        if (!s.node || !doomed.has(s.node) || s.shape) return [s];
        const object = doc.nodes[s.node]?.object;
        const shape = object ? sceneView.shapeNow(object) : null;
        return shape ? [{ at: s.at, shape: JSON.parse(JSON.stringify(shape)) }] : [];
      });
      model.set(`modifier:${m.id}/params/shapes`, kept as never);
    }
    for (const id of doomed) {
      const object = doc.nodes[id]?.object;
      model.set(`node:${id}`, undefined);
      // The object goes when nothing shows it and no Reference is made from it.
      if (
        !object ||
        Object.values(doc.nodes).some((n) => n.object === object) ||
        Object.values(doc.objects).some(
          (o) => o.base.kind === "reference" && o.base.object === object,
        )
      )
        continue;
      const modifiers = doc.objects[object]?.modifiers ?? [];
      model.set(`object:${object}`, undefined);
      for (const m of modifiers)
        if (!Object.values(doc.objects).some((o) => o.modifiers.includes(m)))
          model.set(`modifier:${m}`, undefined);
    }
  });
}

const VIEWS: Record<string, ViewKind> = {
  "viewport.view.top": "top",
  "viewport.view.bottom": "bottom",
  "viewport.view.front": "front",
  "viewport.view.back": "back",
  "viewport.view.left": "left",
  "viewport.view.right": "right",
  "viewport.view.perspective": "perspective",
  "viewport.view.orthographic": "orthographic",
};

const withViewports = (run: (v: Viewports) => void) => () => {
  if (viewports.value) run(viewports.value);
};
const selectedParts = () =>
  selected.value.length ? selected.value.flatMap((id) => partsOf(id)) : null;

// Not in the middle of making an object or a drag: those finish (or a right click takes them back) first.
// Undo with an operation's settings (or Mirror, Array, Align) open takes that preview back, as Cancel does.
actions.register("edit.undo", () => (model.session ? model.session.cancel() : !model.inProgress && model.history.undo()));
actions.register("edit.redo", () => !model.inProgress && model.history.redo());
// At a sub-object level Delete acts on the picked parts (Editable Poly's operations), never on the object.
actions.register("edit.delete", () => (subObject.value ? (isSplineLevel(subObject.value.level) ? runSplineOp("delete", "Delete") : actions.run("poly.delete")) : deleteSelected()));
actions.register("edit.clone", requestClone);
// Copy and paste objects between studio tabs (clipboard.ts). Ctrl+Shift+C is also Max's Chamfer in Editable Poly: at a
// sub-object level it chamfers, as it did; otherwise it copies the selection.
actions.register("edit.copyObjects", () => (subObject.value ? actions.run("poly.chamfer") : void import("./clipboard.ts").then((c) => c.copyObjects([...selection.items]))));
actions.register("edit.pasteObjects", () => void import("./clipboard.ts").then((c) => c.pasteObjects()));
actions.register("tool.link", startLinking);
actions.register("hierarchy.unlink", () => unlinkSelection());
// Insert, as Max's: Affect Pivot Only on and off, from any panel (the Hierarchy panel shows it on). With Select, Move
// comes on with it, as the panel's button does, so the pivot's gizmo shows; Move, Rotate or Scale stay as they are.
actions.register("pivot.affectPivotOnly", () => {
  pivotMode.value = pivotMode.value === "pivot" ? "none" : "pivot";
  if (pivotMode.value === "pivot" && tool.value === "select") actions.run("tool.move");
});
actions.register("pivot.centerToObject", centerToObject);
actions.register("pivot.alignToWorld", alignToWorld);
actions.register("pivot.reset", resetPivot);
actions.register("group.group", group);
actions.register("group.ungroup", ungroup);
actions.register("group.open", openGroup);
actions.register("group.close", closeGroup);
actions.register("group.detach", detach);
actions.register("group.explode", explode);
actions.register("display.hideSelection", hideSelection);
actions.register("display.hideUnselected", hideUnselected);
actions.register("display.unhideAll", unhideAll);
actions.register("display.freezeSelection", freezeSelection);
actions.register("display.unfreezeAll", unfreezeAll);
actions.register("display.isolate", toggleIsolate);
actions.register("selection.all", () => subObjectSelect("all") || selection.set(selectable()));
actions.register("selection.none", () => subObjectSelect("none") || selection.clear());
actions.register(
  "selection.invert",
  () => subObjectSelect("invert") || selection.set(selectable().filter((id) => !selection.has(id))),
);
actions.register(
  "viewport.zoomExtents",
  // At a level with picks, Z frames what is picked, as Max's Zoom Extents Selected does.
  withViewports((v) => v.zoomExtents(pickedBox() ?? selectedParts())),
);
actions.register(
  "viewport.zoomExtentsEverything",
  withViewports((v) => v.zoomExtents(null)),
);
actions.register(
  "viewport.zoomExtentsAll",
  withViewports((v) => v.zoomExtents(null, true)),
);
/**
 * Whether a tab opens with the four views, as the person last left Maximize Viewport; one large Perspective until they ask for four, unlike Max. A scene
 * that was saved with its views brings its own.
 */
export const fourViews = useLocalStorage("3js-studio:four-views", false);
actions.register(
  "viewport.maximize",
  withViewports((v) => {
    v.toggleMaximize();
    fourViews.value = !v.maximized;
  }),
);
actions.register(
  "viewport.wireframe",
  withViewports((v) => v.toggleWireframe()),
);
actions.register(
  "viewport.edgedFaces",
  withViewports((v) => v.toggleEdgedFaces()),
);
actions.register(
  "viewport.shadows",
  withViewports((v) => v.toggleShadows()),
);
actions.register(
  "viewport.grid",
  withViewports((v) => {
    v.toggleGrid();
    viewDisplay.value = { ...viewDisplay.value, grid: v.grid };
  }),
);
actions.register(
  "viewport.brackets",
  withViewports((v) => {
    v.toggleBrackets();
    viewDisplay.value = { ...viewDisplay.value, brackets: v.brackets };
  }),
);
actions.register("display.hideHelpers", () => {
  viewDisplay.value = { ...viewDisplay.value, helpers: !viewDisplay.value.helpers };
  applyHelpers();
  // What can't be seen can't stay picked, as in Max.
  if (helpersHidden.value) selection.set(selected.value.filter((id) => !isHelper(id)));
  sayInside(helpersHidden.value ? "Helpers are out of the views, IK handles with them: Shift+H brings them back." : "");
});
for (const [id, kind] of Object.entries(VIEWS))
  actions.register(
    id,
    withViewports((v) => {
      // A camera view given another kind lets its camera go, as in Max.
      releaseCamera(v.active);
      v.setKind(kind);
    }),
  );
// Q again with Select on cycles the region's shape, as in Max.
actions.register("tool.select", () => {
  if (tool.value === "select") regionShape.value = REGION_SHAPES[(REGION_SHAPES.indexOf(regionShape.value) + 1) % REGION_SHAPES.length]!;
  setTool("select");
});
actions.register("selection.windowCrossing", () => (regionWindow.value = !regionWindow.value));
actions.register("selection.cycleRegion", () => {
  regionShape.value = REGION_SHAPES[(REGION_SHAPES.indexOf(regionShape.value) + 1) % REGION_SHAPES.length]!;
});
actions.register("selection.lock", () => (selectionLocked.value = !selectionLocked.value && canLockSelection.value));
actions.register("tool.move", () => setTool("translate"));
actions.register("tool.rotate", () => setTool("rotate"));
actions.register("tool.scale", () => setTool("scale"));
actions.register(
  "viewport.mode.pan",
  withViewports((v) => v.setMode(v.mode === "pan" ? null : "pan")),
);
actions.register(
  "viewport.mode.orbit",
  withViewports((v) => v.setMode(v.mode === "orbit" ? null : "orbit")),
);
actions.register(
  "viewport.mode.zoom",
  withViewports((v) => v.setMode(v.mode === "zoom" ? null : "zoom")),
);
/** What a press in the views takes hold of while something is played over the scene, and what the pointer passes over (playDrag.ts fills it in). */
export const playPress: { take: ((hit: ToolHit) => PointerTool | null) | null; over: ((event: PointerEvent) => void) | null } = { take: null, over: null };
/** What else Escape puts back or turns off. */
export const modeExits = new Set<() => void>();
/** Whether Escape already has something to end, or the selection isn't to change: it then goes no level out of a placed scene. */
const escapeTaken = (v: Viewports) => !!v.pointerTool || !!v.mode || selectionLocked.value || v.gizmo.dragging || !!model.inProgress;
actions.register(
  "viewport.mode.exit",
  withViewports((v) => {
    const taken = escapeTaken(v);
    cancelPicking();
    endClickMode();
    cancelDragMode();
    dropDrag();
    for (const leave of modeExits) leave();
    v.setMode(null);
    if (!taken) stepOut();
  }),
);

// The modules that import this one register their parts once every module has run. They and this one import each other, so
// which runs first depends on which the page reaches first, and a part registered as this module ran could read another's
// settings before they existed: the page then failed whole, or every tool did ("Cannot access 'timeRange'", 'mode',
// 'showBakedLight' "before initialization", on five days). Any of them may now load first.
queueMicrotask(() => {
  registerSnapActions();
  // What was locked is gone (deleted, undone, another scene opened, a level entered with nothing picked): so is the lock.
  watch(canLockSelection, (can) => !can && (selectionLocked.value = false));
  initHierarchy();
  initSubObjects();
  initBooleanOperands();
  registerRenderActions();
  registerActiveShadeActions();
  registerAnimationActions();
  registerSplineActions();
  registerTargets();
  registerFollows();
  registerCables();
  registerUvEditor();
  registerViewSwitches();
  registerScripting();
  registerGenerators();
  registerInside();
  registerExposing();
  registerHandles();
  // It reads and writes files, which files.ts does, and that imports this one: once both have loaded.
  void import("./makeScene.ts").then((m) => m.registerMakeScene());
  registerBackToMax();
  registerPolyActions();
  registerPolyOps();
  registerModes();
  registerDragModes();
  registerOpDrags();
  registerUnits();
  registerObjectProperties();
  registerTools();
  registerMaterialActions();
  initCameraViews();
  registerBaking(bakeHook);
  registerRecipes();
  registerGrids();
  registerCastShadows();
  // Last: a plugin registers into what the rest set up.
  initPlugins();
});
// Picking an object for a tool (Align's target, Attach, a Boolean's operands) is a pointer tool on the
// views while one waits: a click names the object under it; a right click or Esc stops.
const pickTool: PointerTool = {
  cursor: "pointer",
  down(hit) {
    const object = viewports.value?.objectAt(hit);
    pickingTarget.value?.(object ? idsOf([object])[0] : undefined, hit);
  },
  cancel: () => cancelPicking(),
};
watch(pickingTarget, (pick) => {
  const v = viewports.value;
  if (!v) return;
  if (pick) v.pushTool(pickTool);
  else v.removeTool(pickTool);
});
// A MaterialX material compiles in the background through the views' renderer, on a small probe mesh with the
// attributes a scene's meshes carry, so a big graph doesn't freeze the views (57 of them took about a minute): they show
// its plain twin, or the version before an edit, until it is ready, then the nodes wearing it are drawn again.
const probes = new Map<boolean, THREE.BufferGeometry>();
function probeGeometry(tangents: boolean): THREE.BufferGeometry {
  let g = probes.get(tangents);
  if (!g) {
    g = new THREE.SphereGeometry(0.5, 8, 6);
    if (tangents) g.computeTangents();
    probes.set(tangents, g);
  }
  return g;
}
/** What is compiled in an object's place, standing where it does. */
export function probeAt<T extends THREE.Object3D>(probe: T, at: THREE.Matrix4): T {
  at.decompose(probe.position, probe.quaternion, probe.scale);
  return probe;
}
/** A material on each kind of geometry that wears another now, where its shaders aren't there yet. */
/** What `material` will be drawn on where `geometry` is: with the tangents it asks for, which the mesh gets as it shows it (`giveTangents`). A few corners say what a shader is made for. */
function geometryFor(material: THREE.Material, geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const { attributes, index } = geometry;
  const all = Object.entries(attributes);
  if (!material.userData.needsTangents || attributes.tangent || !attributes.uv || !attributes.normal || all.some(([, a]) => !(a instanceof THREE.BufferAttribute))) return geometry;
  const few = new THREE.BufferGeometry();
  for (const [name, a] of all) few.setAttribute(name, new THREE.BufferAttribute(a.array.slice(0, 3 * a.itemSize), a.itemSize, a.normalized));
  if (index) few.setIndex([0, 1, 2]);
  giveTangents({ geometry: few }, material);
  return few;
}
function probesInPlaceOf(meanwhile: THREE.Material, material: THREE.Material): THREE.Group | null {
  const on = new Map<string, [THREE.BufferGeometry, THREE.Matrix4]>();
  sceneView.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || ![mesh.material].flat().includes(meanwhile)) return;
    const layout = layoutOf(mesh.geometry, mesh.matrixWorld);
    if (!on.has(layout)) on.set(layout, [geometryFor(material, mesh.geometry), mesh.matrixWorld]);
  });
  for (const [layout, [geometry, at]] of on) if (isCompiledOn(material, geometry, at)) on.delete(layout);
  return on.size ? new THREE.Group().add(...[...on.values()].map(([geometry, at]) => probeAt(new THREE.Mesh(geometry, material), at))) : null;
}
compileMaterialsAhead(
  async (material, meanwhile) => {
    await compiledForViews(probesInPlaceOf(meanwhile, material) ?? new THREE.Mesh(probeGeometry(!!material.userData.needsTangents), material), { later: true });
    // What came to wear it meanwhile: on geometry without UVs, say, it is another shader, which the draw that swapped it in made.
    for (let more, k = 0; k < 4 && (more = probesInPlaceOf(meanwhile, material)); k++) await compiledForViews(more);
  },
  (id) => {
    const doc = model.doc;
    sceneView.redraw(Object.values(doc.nodes).filter((n) => n.material && (n.material === id || doc.materials?.[n.material]?.type === "multi")).map((n) => n.id));
    placedMaterialReady(id);
  },
);
/** Grows as a code map's function has been read by the compiler, for the editor to say what it found. */
export const codeMapChecks = ref(0);
checkCodeMapsOn(
  async () => {
    while (!viewports.value) await new Promise((r) => setTimeout(r, 50));
    return (viewports.value.renderer.backend as unknown as { device: GPUDevice }).device;
  },
  () => {
    codeMapChecks.value++;
    placedMaterialReady();
    syncMaterials(model.doc);
    viewports.value?.requestRender();
  },
);
let bitmapProblem = "";
onVertexBaked(() => {
  sceneView.drawingsChanged();
  viewports.value?.requestRender();
});
onTextureReady(() => {
  // A Camera Map's frame is its image's shape: known once the image is in.
  queueMicrotask(syncCameraMaps);
  if (bitmapProblem && problem.value === bitmapProblem) problem.value = "";
  // A material drawn from a MaterialX document that went without this image is made again with it (build.ts): the open
  // scene's last, whose records stand where a placed scene has a material of the same id.
  placedMaterialReady();
  syncMaterials(model.doc);
  viewports.value?.requestRender();
});
onMapLinked(() => viewports.value?.requestRender());
// A Bitmap's path is read in the open host's folder or the project folder: another one is looked in at once, not at the next edit.
watch([openHost, folderRead, diskKey], () => {
  syncMaterials(model.doc);
  viewports.value?.requestRender();
});
// And what else the scene open from the disk names, once it was looked for anew.
watch(diskLooked, () => {
  void link();
  forgetVolumeHeaders();
});
onVolumeRead(() => viewports.value?.requestRender());
onTextureFailed((name) => {
  problem.value = bitmapProblem = `${name} can't be shown: its file couldn't be read as an image.`;
});

export function listenForKeys(): () => void {
  // Ctrl+V comes through the paste event (pasteReference.ts): an image on the clipboard makes a reference plane, anything
  // else clones, as the key does in Max. Run here it would cancel the paste before the clipboard could be read.
  const paste = (b: { action: string; keys: string }) => b.action === "edit.clone" && b.keys.replace(/s/g, "").toLowerCase() === "ctrl+v";
  const stopKeys = bindKeys(window, { ...keymap, keys: keymap.keys.filter((b) => !paste(b)) }, (id) => actions.run(id), popupOpen);
  let stopPaste = () => {};
  void import("./pasteReference.ts").then(({ listenForPaste }) => (stopPaste = listenForPaste()));
  return () => {
    stopKeys();
    stopPaste();
  };
}
