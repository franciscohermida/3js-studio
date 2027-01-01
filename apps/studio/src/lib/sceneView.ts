// Draws the scene document into the viewports' scene and keeps it in step with every change. Each
// node is a Group carrying its transform, with a mesh (surfaces) and a LineSegments (polygon
// edges, for wireframe and edged faces). An object is evaluated once, through a ModifierStack, and
// every node showing it (instances) draws the same BufferGeometry. Objects live in Max's object
// space (Z up), so modifiers act along Max's axes; each node turns them into three.js's Y up.
//
// Only objects whose base or modifiers changed are evaluated again (and the References made from
// them); a node's own changes (transform, layer, colour) touch only its Group.
//
// A node whose object comes from an opened file draws what the file's loader built for it (its
// meshes, splines and materials), handed over by `importedParts`, inside the same Max space.
import {
  baseObjectOf,
  CABLE,
  laidOf,
  cableShape,
  type DisplayFlags,
  displayFlagsOf,
  stackState,
  recordOf,
  type Change,
  type Id,
  isFrozen,
  isShown,
  metresPerUnit,
  objectSpec,
  type ModifierRecord,
  type PolyMesh,
  type SubObjectSelection,
  type Params,
  type SceneDocument,
  type SceneNode,
  readsOwnSpace,
} from "@3js-studio/scene";
import type { OwnNormal } from "@3js-studio/materials";
import { LAYER } from "@3js-studio/viewport";
import { attribute, diffuseColor, float, lights, texture, uniform, uv, vec4 } from "three/tsl";
import { MeshBasicNodeMaterial, MeshLambertNodeMaterial, MeshPhongNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from "three/webgpu";
import { type Modifier, ModifierStack, shapeFrom, type ShapeSettings, type SplineShape } from "@open-formats/three-modifiers";
import { wantVertexBakes } from "./vertexBakes.ts";
import { bakedIrradiance, wearBakedLight } from "./bakedLight.ts";
import * as THREE from "three";

import { densityMapsOf, disposeVisual, lightVisual } from "./lightView.ts";
import { type PlacedLights, placedLightId } from "./placedLights.ts";
import { type Batch, edgesBatch, surfaceBatch } from "./batches.ts";
import { type Drawable, Merges, type Stand, standOf, Standins } from "./merges.ts";
import { roughBoxes } from "./roughBox.ts";
import { Waiting } from "./waiting.ts";
import { setRenderMaterial } from "./render/renderMaterial.ts";
import { cableStack, CarriedTube, takesLine, evaluateGraph, GRAPH_SMOOTHING, graphInstances, graphLookupIn, graphMerges, graphSays, graphThreeGeometry, takeNormals, inStackSpace, maxPrimitive, recordFor, textShape, operandNodesOf, operandsOf, picksOf, primitiveGeometry, selectionSpec, smoothingOf, toModifier, transformShape, withPickedShapes } from "@3js-studio/cook";
import { toBytes } from "@3js-studio/poly";
import { buffersOf, type CookedObject, fromCooked, type OperandNote, passedSelection, type PassedSelection, toCooked } from "./cookMessage.ts";

interface Evaluated {
  /**
   * Its stack, or null for an object cooked off the page (the open's cook, in a worker: `cookOffPage`), whose geometry is the
   * worker's; its stack is built here the first time anything needs it (an edit, its errors, an operand, a picked shape).
   */
  stack: ModifierStack | null;
  /** The base as last built, to tell a base edit from a modifier edit. */
  base: string;
  /** Each modifier on the stack, as last pushed. */
  modifiers: { id: Id; json: string }[];
  geometry: THREE.BufferGeometry;
  edges: THREE.BufferGeometry;
  /** Counts evaluations, so a Reference knows when what it is made from changed. */
  version: number;
  /** The row of its stack its geometry was taken at; undefined at its end. */
  upTo?: number;
  /** For a file's object: each material id's index on the loader's mesh. */
  materials: Map<number, number> | null;
  /** For an object cooked off the page: what the engine said of each modifier row, and the base's selection, as the worker's stack had them. */
  rows?: CookedObject["rows"];
  baseSelection?: PassedSelection | null;
  /** A graph object's packed copies: a geometry and its copies' matrices each, drawn instanced in the object's space. */
  instances?: { geometry: THREE.BufferGeometry; matrices: Float32Array; count: number }[];
  /** What a graph object's cook had to say: the nodes that failed, or why it came out empty. */
  said?: string[];
  /** A graph's surface with normals of its own, which is what draws while no modifier is on. */
  shaded?: THREE.BufferGeometry;
}

/** A parametric shape's splines; none while its sizes make none (the first moment of a drag). */
/** A Boolean row's operands the engine applied that did nothing useful; a failed or unset one is the row's error. */
function operandNotesOf(stack: ModifierStack, row: number): OperandNote[] {
  if (stack.modifiers[row]?.modifier.type !== "boolean") return [];
  return stack.operandProblems(row).flatMap((p) => (p.kind === "note" ? [{ id: p.id, note: p.problem }] : []));
}

function shapeOf(type: string, params: Record<string, unknown>): SplineShape {
  try {
    if (type === "text") return textShape(params);
    if (type === CABLE) return cableShape(params) as unknown as SplineShape;
    return shapeFrom({ type, ...params } as ShapeSettings);
  } catch {
    return { splines: [] };
  }
}

/** Nodes in a scene before batches start, and in a group before it becomes one. */
const BATCH_SCENE = 64;
const BATCH_GROUP = 8;

interface Drawn {
  group: THREE.Group;
  /** Max's object space inside the node. */
  space: THREE.Group;
  surface: THREE.Mesh;
  edges: THREE.LineSegments;
  /** What a file's loader drew for the node, when its object comes from a file. */
  imported: THREE.Object3D[] | null;
  color: string;
  /** A light's icon, pick shape and preview light, and what they were made from. */
  light: { group: THREE.Group; key: string } | null;
  /** Display as Box: the box drawn in its place (lines) and the box that picks it (unseen). */
  box: { lines: THREE.LineSegments; pick: THREE.Mesh; of: THREE.BufferGeometry[] } | null;
  /** A graph's packed copies as drawn here, and the evaluation's list they were made from. */
  instanced?: { of: Evaluated["instances"]; meshes: THREE.InstancedMesh[]; wires: THREE.InstancedMesh[] };
}

/**
 * A material as one node's views draw it (See-Through, Backface Cull): a copy kept in step with the
 * one it stands for just before each draw, so edits to that material show at once and renders keep
 * it as it is.
 */
interface ViewCopy {
  copy: THREE.Material;
  version: number;
}
const viewCopies = new WeakMap<THREE.Material, Map<string, ViewCopy>>();
/** The material a view copy stands for, so a clone of a mesh drawn through one finds it. */
const copyOf = new WeakMap<THREE.Material, THREE.Material>();
/** The scene's own material of one a node wears as a copy (See-Through, culled, baked), or the one given. */
export const withoutCopy = (m: THREE.Material): THREE.Material => copyOf.get(m) ?? m;
/** What a file's loader gave each of its meshes, for when no material of the document is assigned. */
const fileMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();
/** A node's baked light as the views draw it: its lightmap and a multiplier. */
export type BakedLight = {
  map: THREE.Texture;
  intensity: number;
  /** The light's direction beside it (a path-traced bake): normal maps read under it. */
  direction?: THREE.Texture;
  /** The scene's lights whose direct light isn't in it, drawn live; null for all of them (only bounced light is baked). */
  live: THREE.Light[] | null;
};
/** The lights a baked node's view copy is lit by, for each set of them: those whose light isn't in its lightmap. */
const lightSets = new Map<string, unknown>();
const lightsKey = (live: THREE.Light[]) => live.map((l) => l.uuid).join();
function lightsOf(live: THREE.Light[]): unknown {
  const key = lightsKey(live);
  if (!lightSets.has(key)) lightSets.set(key, lights(live));
  return lightSets.get(key);
}
/** A baked light's multiplier as its materials read it. */
const intensities = new WeakMap<THREE.Texture, { value: number }>();
function intensityOf(baked: BakedLight) {
  let held = intensities.get(baked.map);
  if (!held) intensities.set(baked.map, (held = uniform(baked.intensity) as unknown as { value: number }));
  held.value = baked.intensity;
  return held;
}
const copyKey = (flags: DisplayFlags, baked: BakedLight | null) => `${flags.seeThrough}/${flags.backfaceCull}/${baked?.map.uuid ?? ""}/${baked?.direction?.uuid ?? ""}/${baked?.live ? lightsKey(baked.live) : "all"}`;
/**
 * A plain three.js material's node version, its settings copied over as three's own conversion does (NodeLibrary
 * fromMaterial): only a node material takes `lightsNode`, so a fully baked object with a plain material (an imported
 * scene's) kept the live lights on top of its bake, which then barely showed.
 */
const NODE_CLASSES: Record<string, new () => THREE.Material> = {
  MeshStandardMaterial: MeshStandardNodeMaterial,
  MeshPhysicalMaterial: MeshPhysicalNodeMaterial,
  MeshLambertMaterial: MeshLambertNodeMaterial,
  MeshPhongMaterial: MeshPhongNodeMaterial,
  MeshBasicMaterial: MeshBasicNodeMaterial,
};
const OWN_KEYS = new Set(["uuid", "id", "type", "_listeners", "isNodeMaterial"]);
function copySettings(from: THREE.Material, to: THREE.Material) {
  for (const key in from) if (!OWN_KEYS.has(key) && typeof (from as never)[key] !== "function") (to as unknown as Record<string, unknown>)[key] = (from as unknown as Record<string, unknown>)[key];
}
const asNode = (m: THREE.Material) => !(m as { isNodeMaterial?: boolean }).isNodeMaterial && !!NODE_CLASSES[m.type];
function viewMaterial(base: THREE.Material, flags: DisplayFlags, baked: BakedLight | null = null): THREE.Material {
  if (!flags.seeThrough && !flags.backfaceCull && !baked) return base;
  // A baked node's own copy (its lightmap is its own; the material is shared), keyed by the lightmap.
  const key = copyKey(flags, baked);
  let copies = viewCopies.get(base);
  if (!copies) viewCopies.set(base, (copies = new Map()));
  let made = copies.get(key);
  if (!made) {
    let copy: THREE.Material;
    if (baked && asNode(base)) {
      copy = new NODE_CLASSES[base.type]!();
      copySettings(base, copy);
    } else copy = base.clone();
    if (baked) wearBakedLight(copy, baked.map, baked.direction, intensityOf(baked));
    copies.set(key, (made = { copy, version: -1 }));
    copyOf.set(copy, base);
    base.addEventListener("dispose", () => copy.dispose());
  }
  return made.copy;
}
/**
 * Tangents for a mesh whose material reads them (a MaterialX normal map's default tangent is the geometry's): without
 * them three reads zero and the surface draws black. Made from the UVs, once per geometry. A placed scene's meshes too
 * (generators.ts).
 */
export function giveTangents(mesh: Pick<THREE.Mesh, "geometry">, base: THREE.Material | THREE.Material[]) {
  const g = mesh.geometry;
  if (g.attributes.tangent || !g.attributes.uv || !g.attributes.normal || !g.attributes.position) return;
  if (!(Array.isArray(base) ? base : [base]).some((m) => m.userData.needsTangents)) return;
  if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
  g.computeTangents();
}
/** A light as `SceneView.lights` gives it. */
export interface LitBy {
  id: string;
  node: Id;
  type: string;
  params: Params;
  space: THREE.Matrix4;
}
/** Everything baked for a node that a view's look can show (bake/light.ts `looksFor`). */
export type BakeLooks = { light?: BakedLight; occlusion?: THREE.Texture; complete?: THREE.Texture; vertexOcclusion?: Float32Array };
/**
 * A view's look at the bakes (View.surfaceLook), in its shading menu:
 * "baked", the surface's own colour times its lightmap, lit by nothing else (what a game or a viewer draws from the
 * bake); "bakedLight", the lightmap alone, the light without the surface; "occlusion", the ambient occlusion (a texture's,
 * or per vertex); "complete", the Complete bake's image drawn unlit. A mesh without that bake draws as it normally does,
 * so one view baked beside one live compares them. Baked meshes are kept here with what they draw normally; applyLook
 * swaps them before each view draws.
 */
export type BakeLook = "baked" | "bakedLight" | "occlusion" | "complete";
const looked = new Map<THREE.Mesh, { base: THREE.Material | THREE.Material[]; normal: THREE.Material | THREE.Material[]; bake: BakeLooks; from: number }>();
const lookCopies = new WeakMap<THREE.Material, Map<string, { material: THREE.Material; intensity: { value: number } }>>();
/** Whether a mesh has what a look shows: its bake, and the UVs (or the vertex count) to show it with. */
function canLook(mesh: THREE.Mesh, bake: BakeLooks, from: number, look: BakeLook): boolean {
  const uvs = (t: THREE.Texture | undefined) => !!t && !!mesh.geometry.getAttribute(`uv${t.channel}`);
  if (look === "baked" || look === "bakedLight") return uvs(bake.light?.map);
  if (look === "complete") return uvs(bake.complete);
  return uvs(bake.occlusion) || (!!bake.vertexOcclusion && from + mesh.geometry.getAttribute("position").count <= bake.vertexOcclusion.length);
}
function lookMaterial(base: THREE.Material, mesh: THREE.Mesh, bake: BakeLooks, from: number, look: BakeLook): THREE.Material {
  let copies = lookCopies.get(base);
  if (!copies) lookCopies.set(base, (copies = new Map()));
  const vertex = look === "occlusion" && !bake.occlusion;
  if (vertex) {
    // This mesh's run of the node's per-vertex values, as an attribute of its geometry (set again when they change).
    const count = mesh.geometry.getAttribute("position").count;
    if (mesh.geometry.userData.bakedOcclusion !== bake.vertexOcclusion || mesh.geometry.userData.bakedOcclusionFrom !== from) {
      mesh.geometry.setAttribute("bakedOcclusion", new THREE.BufferAttribute(bake.vertexOcclusion!.slice(from, from + count), 1));
      mesh.geometry.userData.bakedOcclusion = bake.vertexOcclusion;
      mesh.geometry.userData.bakedOcclusionFrom = from;
    }
  }
  const source = look === "complete" ? bake.complete! : look === "occlusion" ? bake.occlusion : bake.light!.map;
  const key = `${look}/${vertex ? "vertex" : source!.uuid}/${base.version}`;
  let made = copies.get(key);
  if (!made) {
    let m: THREE.Material;
    if ((base as { isNodeMaterial?: boolean }).isNodeMaterial) m = base.clone();
    else {
      m = new (NODE_CLASSES[base.type] ?? MeshStandardNodeMaterial)();
      copySettings(base, m);
    }
    const intensity = uniform(bake.light?.intensity ?? 1);
    let out;
    if (look === "complete") out = vec4(texture(source!, uv(source!.channel)).rgb, float(1));
    else if (look === "occlusion") {
      const ao = vertex ? attribute("bakedOcclusion", "float") : texture(source!, uv(source!.channel)).r;
      out = vec4(ao, ao, ao, float(1));
    } else {
      // What a matt surface sends back of it: over π, as three's own shading has it (left out, the look was 3 times too bright).
      const light = bakedIrradiance(source!, bake.light!.direction).mul(intensity).div(Math.PI);
      // The surface's colour as the material computes it (its maps and graphs included), before any lighting.
      out = look === "bakedLight" ? vec4(light, float(1)) : vec4(diffuseColor.rgb.mul(light), diffuseColor.a);
    }
    (m as unknown as { outputNode: unknown }).outputNode = out;
    for (const [k, old] of copies) if (k.startsWith(`${look}/`)) {
      old.material.dispose();
      copies.delete(k);
    }
    copies.set(key, (made = { material: m, intensity }));
  }
  made.intensity.value = bake.light?.intensity ?? 1;
  return made.material;
}
/** Every baked mesh drawn with this look, or as it normally draws (null, or a look it has no bake for): before each view draws (studio.ts). */
export function applyLook(look: BakeLook | null): void {
  for (const [mesh, r] of looked) {
    if (!mesh.parent) {
      looked.delete(mesh);
      continue;
    }
    mesh.material = !look || !canLook(mesh, r.bake, r.from, look) ? r.normal : Array.isArray(r.base) ? r.base.map((m) => lookMaterial(m, mesh, r.bake, r.from, look)) : lookMaterial(r.base, mesh, r.bake, r.from, look);
  }
}
/** A mesh drawn with its material(s) as the node's display flags show them, the copies kept in step before each draw. */
function showAs(mesh: THREE.Mesh, base: THREE.Material | THREE.Material[], display: DisplayFlags, baked: BakedLight | null = null, forLook: BakeLooks | null = null, from = 0) {
  giveTangents(mesh, base);
  wantVertexBakes(mesh, base);
  // A lightmap only where the mesh has its channel's UVs (uv1 for channel 2).
  const light = baked && mesh.geometry.getAttribute(`uv${baked.map.channel}`) ? baked : null;
  mesh.material = Array.isArray(base) ? base.map((m) => viewMaterial(m, display, light)) : viewMaterial(base, display, light);
  if (forLook && (["baked", "complete", "occlusion"] as const).some((l) => canLook(mesh, forLook, from, l))) looked.set(mesh, { base, normal: mesh.material, bake: forLook, from });
  else looked.delete(mesh);
  mesh.onBeforeRender =
    display.seeThrough || display.backfaceCull || light
      ? () => {
          const views = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const bases = Array.isArray(base) ? base : [base];
          // Only its own view copies: a look's material (applyLook) is left as it is.
          views.forEach((m, k) => bases[k] && m !== bases[k] && copyOf.get(m) === bases[k] && syncViewCopy(bases[k]!, display, m, light));
        }
      : () => {};
}

/** Brings a node's view copies up to date with their materials (on the mesh's onBeforeRender). */
function syncViewCopy(base: THREE.Material, flags: DisplayFlags, copy: THREE.Material, baked: BakedLight | null = null) {
  const made = viewCopies.get(base)?.get(copyKey(flags, baked));
  if (!made) return;
  // What it casts is its own (castShadows.ts), which the settings of one worn by nothing are without.
  const own = copy as THREE.Material & { maskShadowNode?: unknown };
  const { shadowSide, maskShadowNode } = own;
  if (copy.type !== base.type && asNode(base)) copySettings(base, copy);
  else copy.copy(base);
  // An ordinary material's own normal for the views, which three's copy leaves behind.
  if (!(base as { isNodeMaterial?: boolean }).isNodeMaterial) (copy as OwnNormal).normalNode = (base as OwnNormal).normalNode ?? null;
  own.shadowSide = shadowSide;
  if ("maskShadowNode" in own) own.maskShadowNode = (base as typeof own).maskShadowNode ?? maskShadowNode;
  if (baked) {
    intensityOf(baked);
    if (baked.live) (copy as unknown as { lightsNode: unknown }).lightsNode = lightsOf(baked.live);
  }
  if (flags.seeThrough) {
    // Max's X-Ray: the object at about a third, so what is behind and inside shows.
    copy.transparent = true;
    copy.opacity = base.opacity * 0.35;
    copy.depthWrite = false;
  }
  if (flags.backfaceCull) copy.side = THREE.FrontSide;
  if (made.version !== base.version) {
    copy.needsUpdate = true;
    made.version = base.version;
  }
}

export interface SceneViewOptions {
  /** Its geometry is read and nothing it holds is drawn: no batches are made of it. */
  onlyCooks?: boolean;
  /** Called after anything was drawn again. */
  onDrawn?: () => void;
  /** How far up the stack to show an object (Show End Result off); undefined for the whole stack. */
  upTo?: (object: Id) => number | undefined;
  /** What draws a node whose object comes from a file, in Max's space. */
  importedParts?: (node: SceneNode) => THREE.Object3D[];
  /** A host's generator's drawing (generators.ts), in the world's coordinates: hung under the node, its turn undone. */
  generatedParts?: (node: SceneNode) => THREE.Object3D | null;
  /** What a node placing a scene lights with (placedLights.ts), hung in its object space. */
  placedLights?: (node: Id) => PlacedLights | undefined;
  /** The geometry under a file's object's modifiers, and its material ids' places on the loader's mesh. */
  importedBase?: (source: string, index: number) => { base: Uint8Array; materials: Map<number, number> } | null;
  /** Whether the views draw a node, beside the document's hiding (the notes layer's switches); drawn when left out. */
  shows?: (node: SceneNode) => boolean;
  /** Isolate Selection: only these nodes are drawn; null when not isolating. */
  isolated?: () => Set<Id> | null;
  /** The material a node's material record draws with; without one, Max's wire colour. */
  materialFor?: (node: SceneNode) => THREE.Material | THREE.Material[] | null;
  /** A node's baked light to draw, when it has one and the views show bakes (bake/light.ts); null otherwise. */
  bakedLightFor?: (node: SceneNode) => BakedLight | null;
  /** A node's bake for a view's look (View.surfaceLook), whether or not the views show bakes; null without one. */
  bakeFor?: (node: SceneNode) => BakeLooks | null;
  /** A host app's own material for a node of its open asset (generators.ts): what the views draw it with, first. */
  hostMaterialFor?: (node: SceneNode) => THREE.Material | null;
  /** An edit previewed outside the document (an operation's settings window): drawn in its place. */
  editPreview?: () => { object: Id; modifier: Id | "base"; mesh?: PolyMesh; shape?: SplineShape; steps?: readonly unknown[] } | null;
  /** The node of a graph object's graph the views show (Houdini's display flag, each person's own); its output when undefined. */
  graphShows?: (object: Id) => Id | undefined;
  /** What a graph object reads of the scene (generators.ts `graphContextFor`); Object Merge alone when not given. */
  graphContext?: (object: Id) => import("@3js-studio/cook").GraphContext;
  /** Whether a graph object is cooked by a worker alone, which it is then asked for (`drawn`: it was before, and stays drawn as it was until that lands). */
  graphElsewhere?: (object: Id, drawn: boolean) => boolean;
  /** What a worker just made of a graph object (`graphLooks` says how it is drawn), handed over once; null: it is evaluated here. */
  graphCooked?: (object: Id) => { geometry: THREE.BufferGeometry; instances: { geometry: THREE.BufferGeometry; matrices: Float32Array; count: number }[]; said: string[] } | null;
  /** The attribute a graph object shows as colour, or undefined. */
  graphColour?: (object: Id) => string | undefined;
  /** The attributes a graph object's material reads (Attribute maps): kept on what it draws. */
  graphAttributes?: (object: Id) => string[];
  /**
   * The open's cook off the page (a new document, `update("all")`): the objects given, in order (what each reads first), cooked
   * elsewhere (a worker running this same class's `cookOnly` over the document), each handed back to `land` as it is done.
   * Left out, everything cooks here.
   */
  cookOffPage?: (objects: Id[], land: (id: Id, cooked: CookedObject) => void) => Promise<void>;
  /**
   * Readies what an object cooked off the page draws before it shows (the views' renderer compiling its materials, apart from
   * the frame): it stays hidden until this is done, its shape in a plain material meanwhile (waiting.ts). Left out, it shows at once.
   */
  prepareDrawn?: (drawn: THREE.Object3D) => Promise<void>;
}

/** Whether this is a tab in the background, which draws no frames (never so in a worker, which has no document). */
const hiddenTab = () => globalThis.document?.visibilityState === "hidden";

/** Max's object space (Z up) as three's (Y up). */
const TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/**
 * A graph's surface as the views hold any other (its polygons, their edges), shaded by the graph's own normals. The engine
 * works normals out by angle, so they go through a stack of their own as an attribute; the object's stack doesn't carry
 * them, as they would go on into what is made from it.
 */
function withOwnNormals(made: THREE.BufferGeometry): THREE.BufferGeometry {
  const input = new THREE.BufferGeometry();
  input.setIndex(made.index);
  for (const [name, attribute] of Object.entries(made.attributes)) input.setAttribute(name === "normal" ? OWN_NORMAL : name, attribute);
  for (const g of made.groups) input.addGroup(g.start, g.count, g.materialIndex);
  const stack = ModifierStack.fromGeometry(input, { smoothing: GRAPH_SMOOTHING });
  try {
    const geometry = stack.geometry();
    takeNormals(geometry, geometry.getAttribute(OWN_NORMAL));
    geometry.deleteAttribute(OWN_NORMAL);
    return geometry;
  } finally {
    stack.dispose();
  }
}
const OWN_NORMAL = "graphNormal";

/** A graph's attribute shown as colour: the vertex colours alone, lit. */
const attributeColours = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });

/** Whether a mesh is the wireframe of packed copies, which the wireframe views draw beside the copies themselves. */
export const isCopyWire = (o: THREE.Object3D): boolean => o.userData.copyWire === true;

/** Instanced copies' wireframe until their node's colour is set. */
const instanceWire = new THREE.MeshBasicMaterial({ wireframe: true });

/** Max draws frozen objects grey. */
const FROZEN = "#7d858f";

/** The engine's operand hook (open-formats' ModifierStack, Boolean modifier); absent until it lands. */
type OperandStack = {
  setOperand?: (index: number, id: string, bytes: Uint8Array, matrix: ArrayLike<number>) => void;
  clearOperand?: (index: number, id: string) => void;
};

/** The engine's base selection hook (ModifierStack.setBaseSelection); absent until it lands. */
type SelectionStack = { setBaseSelection?: (spec: unknown) => void };

// A record as the engine takes it: the cooker's, so a host app runs a stack as the views do. Re-exported for the studio.
export { toModifier };

export class SceneView {
  readonly root = new THREE.Group();
  #doc: () => SceneDocument;
  #options: SceneViewOptions;
  #drawn = new Map<Id, Drawn>();
  #evaluated = new Map<Id, Evaluated>();
  /**
   * An operand object's mesh as last handed to a Boolean, kept while its evaluation is unchanged:
   * the engine reads a mesh again only for a new array, so an operand being dragged costs a rerun
   * of the Boolean alone.
   */
  #operandBytes = new Map<Id, { version: number; bytes: Uint8Array }>();
  /** The operands each Boolean of a stack was handed (`<index>/<node>`), so one gone is cleared. */
  #operandsSet = new WeakMap<ModifierStack, Set<string>>();
  /** Objects whose base was written since they were evaluated (a path at or under `object:<id>/base`). */
  #baseChanged = new Set<Id>();
  /** The material each node was last drawn with (materials/build.ts keeps one instance per record while it can). */
  #drawnWith = new Map<Id, THREE.Material | THREE.Material[] | null>();

  /** What a node draws with, frozen aside: the host's material for it, else its own. */
  #drawingMaterial(node: SceneNode): THREE.Material | THREE.Material[] | null {
    return this.#options.hostMaterialFor?.(node) ?? (node.material ? (this.#options.materialFor?.(node) ?? null) : null);
  }
  /** Files' objects whose stacks should run. */
  #wanted = new Set<Id>();
  /** Objects being cooked off the page: drawn as each lands (`#land`), or cooked here if anything needs one first. */
  #pending = new Set<Id>();
  /** Objects whose Editable Poly selection (what the base passes up its stack) was written. */
  #selectionChanged = new Set<Id>();
  #materials = new Map<
    string,
    { surface: THREE.MeshStandardMaterial; wire: THREE.LineBasicMaterial }
  >();
  /** For a node with nothing of its own to draw; with an (empty) position, as TresJS's devtools expect of any mesh. */
  #empty = new THREE.BufferGeometry().setAttribute(
    "position",
    new THREE.Float32BufferAttribute([], 3),
  );

  constructor(doc: () => SceneDocument, options: SceneViewOptions = {}) {
    this.#doc = doc;
    this.#options = options;
    this.root.name = "scene document";
  }

  /** The Group drawing a node. */
  groupOf(id: Id): THREE.Group | undefined {
    return this.#drawn.get(id)?.group;
  }

  /** The group in Max's object space that draws a node, hidden with it: where a plugin hangs what it draws for one of its objects. */
  spaceOf(id: Id): THREE.Group | undefined {
    return this.#drawn.get(id)?.space;
  }

  /**
   * What draws a node, without its children: its surface and edges and a graph's packed copies, or what the file drew. Of the
   * copies, the InstancedMeshes that draw their wireframe come too (`isCopyWire`): whoever counts surfaces passes those over.
   */
  partsOf(id: Id): THREE.Object3D[] {
    const drawn = this.#drawn.get(id);
    if (!drawn) return [];
    const out: THREE.Object3D[] = [];
    if (drawn.imported) {
      for (const part of drawn.imported) part.traverse((o) => (o instanceof THREE.Mesh || o instanceof THREE.Line) && out.push(o));
    } else out.push(drawn.surface, drawn.edges, ...(drawn.instanced?.meshes ?? []), ...(drawn.instanced?.wires ?? []));
    // Shown as a box: the box's lines too, so selection whitens them.
    if (drawn.box) out.push(drawn.box.lines);
    return out;
  }

  /**
   * Everything the views draw for a node, its light's or camera's icon aside: its parts, and what a generator, a placed scene or
   * a plugin kept in another repo drew for it. The one list of it: a picture that asks for less leaves out what the views show.
   */
  drawnFor(id: Id): THREE.Object3D[] {
    const out = this.partsOf(id);
    for (const child of this.#drawn.get(id)?.space.children ?? [])
      if (child.userData.generated || child.userData.plugin) child.traverse((o) => (o instanceof THREE.Mesh || o instanceof THREE.Line) && !o.userData.helper && out.push(o));
    return out;
  }

  /** What draws a light or camera, for selection to whiten: not one of its parts, or it would count in its bounds and centre. */
  iconOf(id: Id): THREE.Object3D | undefined {
    return this.#drawn.get(id)?.light?.group;
  }

  /** What a graph object's cook had to say as it was drawn (the nodes that failed, or why it came out empty); nothing for any other. */
  graphSaid(object: Id): readonly string[] {
    return this.#evaluated.get(object)?.said ?? [];
  }

  /** The stack an object was evaluated with, for errors and notes per modifier; a file's object runs its stack now, if it hasn't yet. */
  stackOf(object: Id): ModifierStack | undefined {
    if (!this.#evaluated.has(object) && baseObjectOf(this.#doc(), object)?.base.kind === "import") {
      this.#wanted.add(object);
      this.#evaluate(object);
    }
    // Cooked off the page, or still being: its stack is built now.
    if (this.#pending.has(object) || (this.#evaluated.has(object) && !this.#evaluated.get(object)!.stack)) this.#evaluate(object);
    return this.#evaluated.get(object)?.stack ?? undefined;
  }

  /** What the engine says of a modifier row's failure, without building a stack an object cooked off the page hasn't got. */
  modifierError(object: Id, row: number): string | null {
    const evaluated = this.#evaluated.get(object);
    if (evaluated && !evaluated.stack && evaluated.rows) return evaluated.rows[row]?.error ?? null;
    return this.stackOf(object)?.error(row) ?? null;
  }

  /** What the engine notes of a modifier row that works, likewise. */
  modifierNote(object: Id, row: number): string | null {
    const evaluated = this.#evaluated.get(object);
    if (evaluated && !evaluated.stack && evaluated.rows) return evaluated.rows[row]?.note ?? null;
    return this.stackOf(object)?.note(row) ?? null;
  }

  /** A Boolean row's operands that were applied but did nothing useful (a cut that missed), each by its id, likewise. */
  operandNotes(object: Id, row: number): OperandNote[] {
    const evaluated = this.#evaluated.get(object);
    if (evaluated && !evaluated.stack && evaluated.rows) return evaluated.rows[row]?.operandNotes ?? [];
    const stack = this.stackOf(object);
    return stack ? operandNotesOf(stack, row) : [];
  }

  /** The sub-object selection leaving a row (-1: the base), in brief, likewise. */
  selectionLeaving(object: Id, index: number): PassedSelection | null {
    const evaluated = this.#evaluated.get(object);
    if (evaluated && !evaluated.stack && evaluated.rows) return index === -1 ? (evaluated.baseSelection ?? null) : (evaluated.rows[index]?.selection ?? null);
    try {
      return passedSelection(this.stackOf(object)?.selection(index));
    } catch {
      return null;
    }
  }

  /** Whether what an object's stack ends in is lines (a spline or shape), likewise. */
  endsInShape(object: Id): boolean {
    const evaluated = this.#evaluated.get(object);
    if (evaluated && !evaluated.stack) return evaluated.geometry === this.#empty && evaluated.edges !== this.#empty;
    return !!this.shapeNow(object);
  }

  /** An object's shape as its stack leaves it, for what picks one; a cable's is its line. */
  shapeNow(object: Id): SplineShape | null {
    return this.stackOf(object)?.shape() ?? this.#cableLine(object);
  }

  /** A cable's line as its stack leaves it: its own stack holds its tube, unless one of its modifiers takes the line. */
  #cableLine(id: Id): SplineShape | null {
    const doc = this.#doc();
    const object = doc.objects[id];
    if (object?.base.kind !== "shape" || object.base.type !== CABLE) return null;
    const records = object.modifiers.flatMap((m) => doc.modifiers[m] ?? []);
    if (takesLine(records)) return null;
    const stack = cableStack(object.base.params, true);
    try {
      for (const m of records) stack.push(toModifier(recordFor(object, m)), m.enabled);
      return stack.shape();
    } finally {
      stack.dispose();
    }
  }

  /** Whether an object's stack has run. */
  isEvaluated(object: Id): boolean {
    return this.#evaluated.has(object);
  }

  /** A node's object space (Max's, Z up) in the world, from the document: its transforms up the hierarchy, then its object offset. */
  #objectSpace(id: Id): THREE.Matrix4 {
    const doc = this.#doc();
    const m = new THREE.Matrix4();
    for (let n = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) {
      const t = n.transform;
      m.premultiply(new THREE.Matrix4().compose(new THREE.Vector3(...t.position), new THREE.Quaternion(...t.rotation), new THREE.Vector3(...t.scale)));
    }
    const offset = doc.nodes[id]?.objectOffset;
    m.multiply(TO_THREE);
    if (offset) m.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...offset.position), new THREE.Quaternion(...offset.rotation), new THREE.Vector3(...offset.scale)));
    return m;
  }

  /**
   * A picked spline's evaluated shape, in the space the modifier takes it in (picks.ts): its own, or this object's
   * (placed by the first node showing it). Null when it is gone, isn't lines, or is this object itself.
   */
  #pickedShape(id: Id, type: string, picked: Id, name: string): SplineShape | null {
    const doc = this.#doc();
    const object = doc.nodes[picked]?.object;
    if (!object || object === id) return null;
    if (!this.#evaluated.get(object)?.stack) this.#evaluate(object);
    const shape = this.#evaluated.get(object)?.stack?.shape() ?? this.#cableLine(object);
    if (!shape) return null;
    if (!inStackSpace(type, name)) return shape;
    const owner = Object.values(doc.nodes).find((n) => n.object === id);
    return owner ? transformShape(shape, this.#objectSpace(owner.id).invert().multiply(this.#objectSpace(picked))) : shape;
  }

  /**
   * A Boolean's operands as the engine gets them, in its order: each one's mesh (its stack's bytes) and the matrix from
   * its object space into this object's, as `#setOperands` hands them over. For save_repro's 3JSR files.
   */
  booleanOperands(id: Id, modifier: ModifierRecord): { node: Id; name: string; operation: string; enabled: boolean; bytes: Uint8Array; matrix: number[] }[] {
    const doc = this.#doc();
    const owner = Object.values(doc.nodes).find((n) => n.object === id);
    if (!owner) return [];
    const into = this.#objectSpace(owner.id).invert();
    return operandsOf(modifier).flatMap((o) => {
      const node = doc.nodes[o.id];
      if (!node?.object || node.object === id) return [];
      const kind = doc.objects[node.object]?.base.kind;
      const out = { node: o.id, name: node.name, operation: o.operation, enabled: o.enabled !== false };
      if (kind === "generator" || kind === "output" || kind === "scene") {
        const made = this.generatedMesh?.(o.id);
        return made ? [{ ...out, bytes: ModifierStack.fromGeometry(made.geometry).toBytes(), matrix: [...into.elements] }] : [];
      }
      if (!this.#evaluated.get(node.object)?.stack) {
        this.#wanted.add(node.object);
        this.#evaluate(node.object);
      }
      const source = this.#evaluated.get(node.object);
      return source?.stack ? [{ ...out, bytes: source.stack.toBytes(), matrix: [...into.clone().multiply(this.#objectSpace(o.id)).elements] }] : [];
    });
  }

  /**
   * Hands each Boolean modifier its operands: an operand node's evaluated mesh, and the matrix from
   * its object space into this object's (placed by the first node showing this object). An operand
   * that is gone, or that is this object itself, is left out (the engine names what is missing).
   */
  #setOperands(id: Id, stack: ModifierStack, modifiers: ModifierRecord[]) {
    const { setOperand, clearOperand } = stack as unknown as OperandStack;
    if (!setOperand) return;
    const doc = this.#doc();
    const owner = Object.values(doc.nodes).find((n) => n.object === id);
    const into = owner ? this.#objectSpace(owner.id).invert() : null;
    const before = this.#operandsSet.get(stack) ?? new Set<string>();
    const now = new Set<string>();
    modifiers.forEach((m, k) => {
      // Its operands, and Conform's targets as they stood before their stacks (`id:base`, its `before`).
      const before = m.type === "conform" && Array.isArray(m.params.before) ? (m.params.before as string[]).filter((t) => t.endsWith(":base")) : [];
      for (const key of [...operandNodesOf(m), ...before]) {
        const base = key.endsWith(":base");
        const node = base ? key.slice(0, -":base".length) : key;
        const object = doc.nodes[node]?.object;
        if (!into || !object || object === id) continue;
        const kind = doc.objects[object]?.base.kind;
        // What a host app cooks (a builder's output, a generator, a placed scene) has no stack here: its drawn mesh,
        // in the world, as the generators hand it over.
        if (kind === "generator" || kind === "output" || kind === "scene") {
          const made = this.generatedMesh?.(node);
          if (!made) continue;
          let kept = this.#operandBytes.get(`${node}#made`);
          if (kept?.version !== made.version) this.#operandBytes.set(`${node}#made`, (kept = { version: made.version, bytes: ModifierStack.fromGeometry(made.geometry).toBytes() }));
          setOperand.call(stack, k, key, kept.bytes, into.elements);
          now.add(`${k}/${key}`);
          continue;
        }
        // A file's object runs its stack for this: its mesh is what the operand gives. So does one cooked off the page.
        if (!this.#evaluated.get(object)?.stack) {
          this.#wanted.add(object);
          this.#evaluate(object);
        }
        const source = this.#evaluated.get(object);
        if (!source?.stack) continue;
        const cache = base ? `${object}:base` : object;
        let kept = this.#operandBytes.get(cache);
        if (kept?.version !== source.version) this.#operandBytes.set(cache, (kept = { version: source.version, bytes: source.stack.toBytes(base ? -1 : undefined) }));
        setOperand.call(stack, k, key, kept.bytes, into.clone().multiply(this.#objectSpace(node)).elements);
        now.add(`${k}/${key}`);
      }
    });
    // An operand deleted, taken off the list, or now at another row: the engine forgets its mesh.
    for (const key of before) {
      if (now.has(key)) continue;
      const cut = key.indexOf("/");
      // A row that is gone took its operands with it.
      try {
        clearOperand?.call(stack, Number(key.slice(0, cut)), key.slice(cut + 1));
      } catch {
        /* the row is gone */
      }
    }
    this.#operandsSet.set(stack, now);
  }

  /** Brings the drawing up to date: everything, or what the changes touched. */
  /**
   * What a host app made for a node (a builder's output, a generator, a placed scene), in the world, for a Conform aimed
   * at it: generators.ts sets this. `version` changes when it is cooked again.
   */
  generatedMesh?: (node: Id) => { version: number; geometry: THREE.BufferGeometry } | null;

  /**
   * A node's surfaces at its stack's end, hidden or not (its mesh, and a graph's packed copies), each with the matrix that
   * stands it in the world, for a graph that lists the object (Volume from Objects); `matrix` is the node's own, and `key`
   * changes with the mesh. Null while it has none. `graphEnd` makes a graph's mesh as the cooker reads it, or null for one
   * that can't be made here: read as it is drawn then, as is one with modifiers.
   */
  surfaceOf(id: Id, graphEnd: (object: Id) => THREE.BufferGeometry | null): { surfaces: () => { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[]; matrix: THREE.Matrix4; key: string } | null {
    const object = this.#doc().nodes[id]?.object;
    const kind = object ? this.#doc().objects[object]?.base.kind : undefined;
    if (!object || !kind) return null;
    if (kind === "generator" || kind === "output" || kind === "scene") {
      const made = this.generatedMesh?.(id);
      const matrix = new THREE.Matrix4();
      return made?.geometry.getAttribute("position")?.count ? { surfaces: () => [{ geometry: made.geometry, matrix }], matrix, key: made.geometry.uuid } : null;
    }
    // A file's object runs its stack for this, as a Boolean's operand does.
    if (!this.#evaluated.has(object) && !this.#pending.has(object)) {
      this.#wanted.add(object);
      this.#evaluate(object);
    }
    const made = this.#evaluated.get(object);
    if (!made) return null;
    // Shown part of the way up its stack (Show End Result off), its end is made for this.
    const ends = made.stack && this.#options.upTo?.(object) !== undefined;
    const geometry = ends ? made.stack!.geometry() : made.geometry;
    const matrix = this.#objectSpace(id), copies = made.instances ?? [];
    const plain = kind === "graph" && !this.#doc().objects[object]!.modifiers.some((m) => this.#doc().modifiers[m]?.enabled !== false);
    if (!plain && !geometry.getAttribute("position")?.count && !copies.length) return null;
    const surfaces = () => {
      const whole = plain ? graphEnd(object) : null;
      if (whole) return [{ geometry: whole, matrix }];
      return [{ geometry, matrix }, ...copies.flatMap((c) => Array.from({ length: c.count }, (_, k) => ({ geometry: c.geometry, matrix: matrix.clone().multiply(new THREE.Matrix4().fromArray(c.matrices, k * 16)) })))];
    };
    return { surfaces, matrix, key: `${made.geometry.uuid}${ends ? ":end" : ""}` };
  }

  /** A host app cooked these nodes again: the objects whose Conform reads them run again. */
  generatedChanged(nodes: Iterable<Id>): void {
    const doc = this.#doc();
    const made = new Set(nodes);
    const readers = Object.values(doc.objects).filter((o) =>
      o.modifiers.some((m) => {
        const r = doc.modifiers[m];
        return r?.type === "conform" && [...operandNodesOf(r), ...((r.params.before as Id[] | undefined) ?? [])].some((t) => made.has(t));
      }),
    );
    if (readers.length) this.update(readers.map((o) => ({ path: `object:${o.id}/modifiers`, before: undefined, after: undefined }) as unknown as Change));
  }

  /** Whether what is written now is only cables' lines, each on its way between two places it rests (cables.ts). */
  carrying = false;
  /** The cables on their way, each object's mesh carried along the line as it goes; its stack runs again once it rests. */
  #carried = new Map<Id, CarriedTube>();
  /**
   * Draws cables whose lines moved and nothing else did, each in the mesh it had: a frame of a drag has no time for its stack.
   * False when one can't be drawn so (it has no mesh, or something is made from it).
   */
  carry(changes: readonly Change[]): boolean {
    const doc = this.#doc();
    const lines: { id: Id; line: number[]; tube: CarriedTube }[] = [];
    let began = false;
    for (const { path, before } of changes) {
      const id = /^object:([^/]+)\/base\/params\/laid$/.exec(path)?.[1];
      const base = id ? doc.objects[id]?.base : undefined, laid = base?.kind === "shape" ? laidOf(base.params) : null;
      if (!id || !laid) return false;
      let tube = this.#carried.get(id);
      if (!tube) {
        const evaluated = this.#evaluated.get(id), from = laidOf({ laid: before } as Params);
        if (!from || !evaluated?.geometry.getAttribute("position")?.count || this.#isRead(id)) return false;
        tube = new CarriedTube(evaluated.geometry, from.line, new THREE.Matrix4());
        const edges = new THREE.BufferGeometry();
        edges.setAttribute("position", tube.geometry.getAttribute("position"));
        edges.setIndex(evaluated.edges.index);
        if (evaluated.edges !== this.#empty) evaluated.edges.dispose();
        evaluated.geometry.dispose();
        Object.assign(evaluated, { geometry: tube.geometry, edges });
        this.#carried.set(id, tube);
        for (const node of Object.values(doc.nodes)) if (node.object === id) this.#drawNode(node.id);
        began = true;
      }
      lines.push({ id, line: laid.line, tube });
    }
    for (const { id, line, tube } of lines) {
      tube.along(line, new THREE.Matrix4());
      const evaluated = this.#evaluated.get(id)!;
      evaluated.edges.boundingSphere = tube.geometry.boundingSphere;
      evaluated.version++;
      this.#baseChanged.add(id);
    }
    if (began) this.#scheduleBatches();
    return true;
  }
  /** Whether another object is made from this one: a Reference, a Boolean, a modifier with a picked spline. */
  #isRead(id: Id): boolean {
    const doc = this.#doc();
    return Object.values(doc.objects).some((o) => (o.base.kind === "reference" && o.base.object === id) || o.modifiers.some((m) => doc.modifiers[m] && [...operandNodesOf(doc.modifiers[m]!), ...picksOf(doc.modifiers[m]!).map((p) => p.node)].some((n) => doc.nodes[n]?.object === id)));
  }

  update(changes: readonly Change[] | "all"): void {
    const doc = this.#doc();
    const objects = new Set<Id>();
    let namesChanged = false;
    const nodes = new Set<Id>();
    /** Nodes whose place or object changed (a Boolean reruns only for those, not a rename or a display flag). */
    const placed = new Set<Id>();
    // An edit to a file's object runs its stack from here on. Bringing one in whole (opening, a merge, a peer's) doesn't,
    // unless its stack is no longer what the file's mesh shows.
    const differs = (id: Id) => {
      const o = doc.objects[id];
      return !!o?.imported && o.imported.state !== stackState(doc, o);
    };
    if (changes !== "all")
      for (const change of changes) {
        const record = recordOf(change.path);
        if (record?.kind === "object" && (change.path !== `object:${record.id}` || differs(record.id))) this.#wanted.add(record.id);
        else if (record?.kind === "modifier") for (const o of Object.values(doc.objects)) if (o.modifiers.includes(record.id) && differs(o.id)) this.#wanted.add(o.id);
      }
    if (changes === "all") {
      // A new document: a file's objects show the loader's meshes again until edited.
      this.#wanted.clear();
      this.#pending.clear();
      this.#preparing.clear();
      this.waiting.clear();
      for (const id of [...this.#evaluated.keys()]) this.#dropObject(id);
      for (const id of Object.keys(doc.objects)) if (differs(id)) this.#wanted.add(id);
      Object.keys(doc.objects).forEach((id) => (objects.add(id), this.#baseChanged.add(id)));
      Object.keys(doc.nodes).forEach((id) => nodes.add(id));
    } else {
      for (const change of changes) {
        const record = recordOf(change.path);
        if (!record) {
          // Keys and render settings draw nothing themselves.
          if (!/^scene\/(animation|renderSettings|packs)(\/|$)/.test(change.path)) Object.keys(doc.nodes).forEach((id) => nodes.add(id));
          continue;
        }
        if (record.kind === "object") {
          objects.add(record.id);
          const rest = change.path.slice(`object:${record.id}`.length);
          if (rest === "/base/mesh/selection" || rest.startsWith("/base/mesh/selection/")) this.#selectionChanged.add(record.id);
          else if (rest === "" || rest === "/base" || rest.startsWith("/base/")) this.#baseChanged.add(record.id);
        }
        else if (record.kind === "modifier") {
          for (const o of Object.values(doc.objects))
            if (o.modifiers.includes(record.id)) objects.add(o.id);
        } else if (record.kind === "node") {
          nodes.add(record.id);
          const rest = change.path.slice(`node:${record.id}`.length);
          // An Object Merge finds its object by name: a node made, deleted, renamed or given another object may change what it reads.
          if (rest === "" || rest === "/name" || rest === "/object") namesChanged = true;
          if (rest === "" || /^\/(transform|objectOffset|parent|object)(\/|$)/.test(rest)) placed.add(record.id);
        }
        // Materials and maps change in place (materials/build.ts): no node needs drawing again, unless what it draws
        // with changes: a Multi/Sub-Object's array, or a file's material leaving what the loader drew.
        else if (record.kind === "material" || record.kind === "map") {
          // A Fog Volume whose Density Map this is, or a map wired below it (a key moving its offset: the fog drifts), is
          // drawn again with it.
          if (record.kind === "map")
            for (const n of Object.values(doc.nodes)) {
              const base = n.object ? doc.objects[n.object]?.base : undefined;
              if (base?.kind === "helper" && typeof base.params.densityMap === "string" && base.params.densityMap && densityMapsOf(base.params, doc.maps).some((m) => m.id === record.id)) nodes.add(n.id);
            }
          for (const n of Object.values(doc.nodes)) {
            const m = n.material ? doc.materials?.[n.material] : undefined;
            if (m && (m.type === "multi" || m.file)) nodes.add(n.id);
            // A material that became a node material (a map wired that only nodes draw), or stopped being one, is a
            // new material: what wears it is drawn again with it.
            else if (m && this.#drawnWith.has(n.id) && !isFrozen(doc, n) && this.#drawingMaterial(n) !== this.#drawnWith.get(n.id)) nodes.add(n.id);
          }
          continue;
        }
        // Notes are drawn by notes.ts, over the scene: nothing here changes with them.
        else if ((record.kind as string) === "note") continue;
        else Object.keys(doc.nodes).forEach((id) => nodes.add(id));
      }
      // A node pointing at another object needs that object's geometry.
      for (const id of nodes) {
        const object = doc.nodes[id]?.object;
        if (object && !this.#evaluated.has(object)) objects.add(object);
      }
    }
    // A graph with an Object Merge follows the graph objects it names, however many steps away.
    for (let grew = true; grew; ) {
      grew = false;
      for (const o of Object.values(doc.objects)) {
        if (o.base.kind !== "graph" || objects.has(o.id)) continue;
        const reads = graphMerges(o.base.graph).map((ref) => (doc.nodes[ref] ?? Object.values(doc.nodes).find((n) => n.name === ref))?.object);
        if ((namesChanged && reads.length) || reads.some((r) => r && objects.has(r) && this.#baseChanged.has(r))) {
          objects.add(o.id);
          this.#baseChanged.add(o.id);
          grew = true;
        }
      }
    }
    // A Boolean follows its operands (their meshes and where they stand) and where its own node stands; a modifier
    // with a picked spline follows the spline the same way. Until nothing more is added: a Boolean whose operand is
    // itself a Boolean (a plate rounded by an intersect, then unioned into a cover) follows the inner one's operands too.
    const readsOf = new Map<Id, Id[]>();
    for (const o of Object.values(doc.objects)) {
      const operands = o.modifiers.flatMap((m) => (doc.modifiers[m] ? [...operandNodesOf(doc.modifiers[m]!), ...((doc.modifiers[m]!.params.before as Id[] | undefined) ?? []).map((id) => id.replace(/:base$/, "")), ...picksOf(doc.modifiers[m]!).map((p) => p.node)] : []));
      if (operands.length) readsOf.set(o.id, operands);
    }
    const moved = (id: Id) => (changes === "all" ? nodes.has(id) : placed.has(id));
    for (let grew = true; grew; ) {
      grew = false;
      for (const [id, operands] of readsOf) {
        if (objects.has(id)) continue;
        const own = Object.values(doc.nodes).filter((n) => n.object === id).map((n) => n.id);
        // What it reads changed: its stack runs, a file object's too (it shows the file's mesh until then, which would
        // stay what the file had); only its own node moving reruns one that already runs.
        if (operands.some((p) => moved(p) || objects.has(doc.nodes[p]?.object ?? ""))) {
          objects.add(id);
          this.#wanted.add(id);
          grew = true;
        } else if (own.some(moved)) {
          objects.add(id);
          grew = true;
        }
      }
    }
    // References follow what they are made from.
    for (let grew = true; grew;) {
      grew = false;
      for (const o of Object.values(doc.objects))
        if (o.base.kind === "reference" && objects.has(o.base.object) && !objects.has(o.id)) {
          objects.add(o.id);
          grew = true;
        }
    }
    // What is read before what reads it: an operand (itself a Boolean, at any depth) before the Boolean using it, so each
    // takes the other's finished mesh. A loop of operands (each reading the other) is broken where it closes.
    const order: Id[] = [];
    const state = new Map<Id, 1 | 2>();
    const visit = (id: Id) => {
      if (state.get(id)) return;
      state.set(id, 1);
      for (const node of readsOf.get(id) ?? []) {
        const object = doc.nodes[node]?.object;
        if (object && objects.has(object) && state.get(object) !== 1) visit(object);
      }
      state.set(id, 2);
      order.push(id);
    };
    for (const id of objects) visit(id);
    // A new document's objects that a worker can cook (what they are made from is the document's alone) are cooked there, and
    // drawn as each lands; the rest cook here, now.
    const offPage = changes === "all" && this.#options.cookOffPage ? this.#offPageOf(order, readsOf) : new Set<Id>();
    for (const id of offPage) this.#pending.add(id);
    for (const id of order) {
      if (offPage.has(id)) continue;
      // One object the engine can't read isn't the whole scene's problem.
      try {
        this.#evaluate(id);
      } catch (error) {
        console.error(`${doc.objects[id]?.base.kind ?? "An object"} ${id} couldn't be evaluated:`, error);
      }
    }
    for (const node of Object.values(doc.nodes))
      if (nodes.has(node.id) || (node.object && objects.has(node.object))) this.#drawNode(node.id);
    for (const id of [...this.#drawn.keys()]) if (!doc.nodes[id]) this.#forget(id);
    // Parents may be drawn after their children: put every group under its parent's (local
    // transforms are the document's, so a plain add keeps them).
    for (const [id, drawn] of this.#drawn) {
      const parentId = doc.nodes[id]?.parent;
      const parent = (parentId && this.#drawn.get(parentId)?.group) || this.root;
      if (drawn.group.parent !== parent) parent.add(drawn.group);
    }
    // A few nodes bring only themselves up to date: a whole scene's matrices would cost every small edit.
    if (changes === "all" || nodes.size > 64) this.root.updateMatrixWorld(true);
    else for (const id of nodes) this.#drawn.get(id)?.group.updateMatrixWorld(true);
    for (const id of [...this.#evaluated.keys()]) if (!doc.objects[id]) this.#dropObject(id);
    // What is selected draws by itself: a drag of it touches no batch.
    const keptOnly = changes !== "all" && changes.every((c) => {
      const record = recordOf(c.path);
      return record?.kind === "node" && this.#kept.has(record.id) && /\/transform(\/|$)/.test(c.path);
    });
    // While objects cooked off the page land, the batches wait for the last (`#landSome`): made over each landing they cost
    // every few frames a merge of the whole scene.
    if (!keptOnly && !this.#pending.size) this.#scheduleBatches();
    this.#options.onDrawn?.();
    if (offPage.size) {
      this.#showWaiting(offPage);
      const sent = order.filter((id) => offPage.has(id));
      // Whatever didn't land (the worker failed, or stopped) cooks here, so nothing stays undrawn.
      void this.#options.cookOffPage!(sent, (id, cooked) => this.#arrive(id, cooked)).catch(() => undefined).then(() => this.#cookHere(sent));
    }
  }

  /**
   * Which of a new document's objects a worker can cook, from `order` (what each reads first): a primitive, an Editable Poly, a
   * shape or a spline, or a Reference to one, whose operands and picked shapes are such objects too, at its end result (no row
   * chosen in Modify, no preview). A file's object, a graph or what a host app makes needs the page.
   */
  #offPageOf(order: Id[], readsOf: Map<Id, Id[]>): Set<Id> {
    const doc = this.#doc();
    const preview = this.#options.editPreview?.()?.object;
    const out = new Set<Id>();
    for (const id of order) {
      const o = doc.objects[id];
      if (!o || id === preview || this.#options.upTo?.(id) !== undefined) continue;
      const kind = o.base.kind;
      if (kind === "reference" ? !out.has(o.base.object) : kind !== "primitive" && kind !== "poly" && kind !== "shape" && kind !== "spline") continue;
      if ((readsOf.get(id) ?? []).some((node) => !out.has(doc.nodes[node]?.object ?? ""))) continue;
      out.add(id);
    }
    return out;
  }

  /** What the views draw in place of what isn't ready yet: boxes, then plain shapes (waiting.ts). */
  readonly waiting = new Waiting(() => this.#options.onDrawn?.());

  /** A box for each node whose object a worker is cooking, until it lands. */
  #showWaiting(objects: ReadonlySet<Id>) {
    const doc = this.#doc();
    const boxOf = roughBoxes(doc);
    for (const { id, object } of Object.values(doc.nodes)) {
      if (!object || !objects.has(object)) continue;
      // Booleans are what an opening waits for.
      const cuts = doc.objects[object]!.modifiers.filter((m) => doc.modifiers[m]?.type === "boolean").length;
      this.waiting.addBox(
        id,
        {
          space: () => this.#drawn.get(id)?.space.matrixWorld,
          box: () => boxOf(object),
          // Until its plain shape takes its place, which can be a draw after it lands.
          still: () => (this.#pending.has(object) || this.#preparing.has(id)) && this.#doc().nodes[id]?.object === object,
          shows: () => this.showsNode(id),
          color: () => this.waitingColor(id),
        },
        1 + 5 * cuts,
      );
    }
  }

  /** Whether a node is one the views show now, drawn yet or not: not hidden, nor left out by Isolate. */
  showsNode(id: Id): boolean {
    const node = this.#doc().nodes[id];
    return !!node && this.#visible(node);
  }

  /** The options for a view that only cooks, over a copy of the document (played controls): what reads files and the scene as this one does, and nothing drawn. */
  asCooked(): SceneViewOptions {
    const { importedBase, graphContext, graphAttributes } = this.#options;
    return { onlyCooks: true, ...(importedBase && { importedBase }), ...(graphContext && { graphContext }), ...(graphAttributes && { graphAttributes }) };
  }

  /** Whether a node would show if it weren't hidden itself: its layer and Isolate still count. */
  wouldShow(id: Id): boolean {
    const node = this.#doc().nodes[id];
    return !!node && !this.#preparing.has(id) && this.#visible({ ...node, hidden: false });
  }

  /** What an object's stack gave last: its surface and its lines, null where it has none. The view's own: read, never kept. */
  madeOf(object: Id): { geometry: THREE.BufferGeometry | null; edges: THREE.BufferGeometry | null; instances: Evaluated["instances"] } | null {
    const made = this.#evaluated.get(object);
    const own = (g: THREE.BufferGeometry) => (g === this.#empty ? null : g);
    return made ? { geometry: own(made.geometry), edges: own(made.edges), instances: made.instances } : null;
  }

  /** The colour of a node's lines while it waits: white when selected, as its own will be. */
  waitingColor(id: Id): string {
    return this.#kept.has(id) ? "#ffffff" : (this.#drawn.get(id)?.color ?? "#ffffff");
  }

  /** Objects still waiting for the worker, cooked here and drawn. */
  #cookHere(ids: readonly Id[]) {
    // What arrived and waits its turn to land isn't left over.
    const queued = new Set(this.#arrived.map((a) => a.id));
    const left = ids.filter((id) => this.#pending.has(id) && !queued.has(id));
    if (!left.length) return;
    const doc = this.#doc();
    for (const id of left) {
      try {
        this.#evaluate(id);
      } catch (error) {
        console.error(`${doc.objects[id]?.base.kind ?? "An object"} ${id} couldn't be evaluated:`, error);
      }
    }
    const objects = new Set(left);
    for (const node of Object.values(doc.nodes))
      if (node.object && objects.has(node.object)) {
        this.#drawNode(node.id);
        this.#drawn.get(node.id)?.group.updateMatrixWorld(true);
      }
    this.#scheduleBatches();
    this.#options.onDrawn?.();
  }

  /** What the worker has sent and the views haven't drawn yet: drawn a few a frame (`#landSome`). */
  #arrived: { id: Id; cooked: CookedObject }[] = [];
  #landing: { frame: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** Nodes landed from the worker and hidden until the views' renderer has prepared what they draw (`prepareDrawn`), each with its drawing. */
  #preparing = new Map<Id, object>();

  /**
   * What of a new document hasn't reached the views yet: objects the worker is still cooking or that wait their turn to land,
   * and nodes kept hidden while the views' renderer prepares their materials. Whatever reads the whole scene waits for both
   * to be 0 (settled.ts `sceneArrived`): an export begun meanwhile left them out.
   */
  arriving(): { objects: number; preparing: number } {
    return { objects: this.#pending.size, preparing: this.#preparing.size };
  }

  /** The box around what the views show but don't hold yet, from the sizes told without cooking (roughBox.ts); null with none. What has landed counts as it is (`isPreparing`). */
  arrivingBox(): THREE.Box3 | null {
    return this.waiting.boxOf((id) => !this.#preparing.has(id));
  }

  /** Whether `o` is a node's drawing kept hidden only while the views' renderer prepares its materials. */
  isPreparing(o: THREE.Object3D): boolean {
    const id = o.userData.studioId as Id | undefined;
    return !!id && this.#preparing.has(id) && this.#drawn.get(id)?.space === o && this.showsNode(id);
  }

  /** An object cooked off the page has arrived: drawn in its turn, a few a frame, so no frame draws many new things at once. */
  #arrive(id: Id, cooked: CookedObject) {
    this.#arrived.push({ id, cooked });
    this.#landLater();
  }

  /**
   * The next landing: on the next frame, or after a moment where frames don't come (a hidden tab draws none, and there what
   * arrived waited until the tab was shown).
   */
  #landLater() {
    if (this.#landing) return;
    const go = () => {
      if (!this.#landing) return;
      cancelAnimationFrame(this.#landing.frame);
      clearTimeout(this.#landing.timer);
      this.#landing = null;
      this.#landSome();
    };
    this.#landing = { frame: requestAnimationFrame(go), timer: setTimeout(go, 100) };
  }

  /** Lands what arrived for a few milliseconds of this frame, the rest the next; in a hidden tab, which draws nothing, all of it. */
  #landSome() {
    const until = hiddenTab() ? Infinity : performance.now() + 6;
    while (this.#arrived.length && performance.now() < until) {
      const { id, cooked } = this.#arrived.shift()!;
      this.#land(id, cooked);
    }
    if (this.#arrived.length) this.#landLater();
    // The last of a cook landed: the batches are made once, over everything.
    else if (!this.#pending.size) {
      this.#scheduleBatches();
      this.#options.onDrawn?.();
    }
  }

  /** An object cooked off the page lands: drawn as the worker made it; its stack is built here when something needs it. */
  #land(id: Id, cooked: CookedObject) {
    // Cooked here meanwhile (an edit, an operand), or another document opened: what the worker made is let go.
    if (!this.#pending.delete(id)) return;
    const doc = this.#doc();
    if (!doc.objects[id]) return;
    let geometry = this.#empty;
    let edges = this.#empty;
    if (cooked.lines) {
      edges = fromCooked(cooked.lines);
      edges.computeBoundingSphere();
    } else if (cooked.surface) {
      geometry = fromCooked(cooked.surface);
      edges = new THREE.BufferGeometry();
      edges.setAttribute("position", geometry.getAttribute("position"));
      const polygonEdges = (geometry.userData.modifiers as { edges?: Uint32Array } | undefined)?.edges;
      if (polygonEdges) edges.setIndex(new THREE.BufferAttribute(polygonEdges, 1));
      geometry.computeBoundingSphere();
      edges.boundingSphere = geometry.boundingSphere?.clone() ?? null;
    }
    this.#evaluated.set(id, { stack: null, base: cooked.base, modifiers: [], geometry, edges, version: 1, materials: null, rows: cooked.rows, baseSelection: cooked.base_selection ?? null });
    for (const node of Object.values(doc.nodes)) {
      if (node.object !== id) continue;
      this.#drawNode(node.id);
      const drawn = this.#drawn.get(node.id);
      if (!drawn) continue;
      drawn.group.updateMatrixWorld(true);
      // Hidden until the views' renderer has its materials ready, so its first frame doesn't build them; its shape shows in the
      // plain material meanwhile. A hidden tab draws no frame, so there it shows at once.
      const prepare = this.#options.prepareDrawn;
      if (prepare && drawn.space.visible && !hiddenTab()) {
        drawn.space.visible = false;
        this.#preparing.set(node.id, drawn);
        this.waiting.addPart(node.id, {
          flags: () => displayFlagsOf(this.#doc().nodes[node.id] ?? node),
          drawables: () => [drawn.surface, drawn.edges, ...(drawn.box ? [drawn.box.lines] : [])],
          still: () => this.#preparing.get(node.id) === drawn,
          shows: () => this.showsNode(node.id),
        });
        void prepare(drawn.space)
          // Shown all the same (its first frame builds what the compile didn't), and said.
          .catch((error) => console.error(`3js Studio: ${node.name ?? node.id}'s materials couldn't be compiled ahead of its first draw:`, error))
          .then(() => {
            if (this.#preparing.get(node.id) === drawn) this.#preparing.delete(node.id);
            const now = this.#doc().nodes[node.id];
            if (now && this.#drawn.get(node.id) === drawn) drawn.space.visible = this.#visible(now);
            this.#options.onDrawn?.();
          });
      }
    }
    this.#options.onDrawn?.();
  }

  /**
   * A worker's cook of a document (`cookOffPage`): each of `ids`, in the order given (what each reads first), evaluated by this
   * class's own code and handed to `each` with the buffers it may give away.
   */
  cookOnly(ids: readonly Id[], each: (id: Id, cooked: CookedObject, transfer: ArrayBuffer[]) => void): void {
    for (const id of ids) this.#baseChanged.add(id);
    for (const id of ids) {
      try {
        this.#evaluate(id);
      } catch (error) {
        console.error(`${this.#doc().objects[id]?.base.kind ?? "An object"} ${id} couldn't be evaluated:`, error);
        continue;
      }
      const evaluated = this.#evaluated.get(id);
      if (!evaluated) continue;
      const stack = evaluated.stack!;
      const selectionAt = (k: number) => {
        try {
          return passedSelection(stack.selection(k));
        } catch {
          return null;
        }
      };
      const cooked: CookedObject = {
        base: evaluated.base,
        rows: stack.modifiers.map((_, k) => {
          const operandNotes = operandNotesOf(stack, k);
          return { error: stack.error(k) ?? null, note: stack.note(k) ?? null, selection: selectionAt(k), ...(operandNotes.length && { operandNotes }) };
        }),
        base_selection: selectionAt(-1),
      };
      if (evaluated.geometry !== this.#empty) cooked.surface = toCooked(evaluated.geometry);
      else if (evaluated.edges !== this.#empty) cooked.lines = toCooked(evaluated.edges);
      // A copy goes, its buffers given away: what reads this object later in the cook (a Reference, a Boolean) needs its own.
      const copy = structuredClone(cooked);
      each(id, copy, buffersOf(copy));
    }
  }

  /** What the views draw in many objects' place (batches.ts, merges.ts): added to their scene by whoever holds them, and shown only while they draw. */
  readonly batchGroup = Object.assign(new THREE.Group(), { visible: false });
  #batches = new Map<string, { batch: Batch; count: number; stands: Stand[] }>();
  #standins = new Standins(this.root, () => this.#scheduleBatches());
  #merges = new Merges(this.#standins, this.batchGroup);
  #batchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Nodes that stay out: what is selected, so a drag moves it by itself. */
  #kept = new Set<Id>();

  /**
   * Batches catch up a little after what changed, at most every so often: a spinner's drag doesn't rebuild per frame. What
   * changed draws by itself until then (`Standins.begin`).
   */
  #scheduleBatches() {
    if (this.#batchTimer || this.#options.onlyCooks) return;
    this.#batchTimer = setTimeout(() => {
      this.#batchTimer = null;
      this.#rebuildBatches();
      this.#mergeSome();
    }, 150);
  }

  /** The merges the last look asked for, a few milliseconds at a time; the views draw once all are made. */
  #mergeSome() {
    // Looked at again meanwhile: that one goes on.
    if (this.#batchTimer) return;
    if (this.#merges.work(6)) setTimeout(() => this.#mergeSome(), 8);
    else this.#options.onDrawn?.();
  }

  /** The nodes drawn somewhere else than the document has them for a while (played controls): out of the batches, with all that hangs from them. */
  keepApart(ids: Iterable<Id>) {
    const next = new Set(ids);
    if (next.size === this.#apart.size && [...next].every((id) => this.#apart.has(id))) return;
    this.#apart = next;
    this.#scheduleBatches();
  }
  #apart: ReadonlySet<Id> = new Set();

  /** Something drawn beside the document changed (what a generator made): the batches look again. */
  drawingsChanged() {
    this.#scheduleBatches();
  }

  /** The nodes that keep their own drawing, as the selection changes: whitened or moved, they are out of their batch by the next draw. */
  keepUnbatched(ids: readonly Id[]) {
    const next = new Set(ids);
    if (next.size === this.#kept.size && [...next].every((id) => this.#kept.has(id))) return;
    this.#kept = next;
    this.#scheduleBatches();
  }

  /**
   * While the views draw, what a batch draws stands aside. World matrices are brought up to date once for all the views: three
   * does it again for each, which for a scene of thousands of objects costs as much as drawing it. `whole` runs with the
   * matrices up to date and nothing aside yet, for a draw of the scene's own surfaces.
   */
  hideBatched(drawing: boolean, whole?: () => void) {
    this.batchGroup.visible = drawing;
    if (drawing) {
      this.root.updateMatrixWorld();
      this.root.updateMatrixWorld = () => {};
      try {
        whole?.();
      } catch (error) {
        // The draw won't come, nor its end, which would give these back.
        this.batchGroup.visible = false;
        delete (this.root as { updateMatrixWorld?: unknown }).updateMatrixWorld;
        throw error;
      }
      this.waiting.begin(this.batchGroup);
      this.#merges.check();
      this.#standins.begin();
    } else {
      this.waiting.end();
      this.#standins.end();
      // The class's own again.
      delete (this.root as { updateMatrixWorld?: unknown }).updateMatrixWorld;
    }
  }

  /**
   * Nodes showing the same geometry with the same look, and not selected, animated or set apart by their display
   * flags, drawn as one instanced draw per group; what is left, and what generators and placed scenes drew, merged by
   * material (merges.ts). A scene with little to draw keeps a draw for each.
   */
  #rebuildBatches() {
    const doc = this.#doc();
    const copies = Object.keys(doc.nodes).length >= BATCH_SCENE;
    const groups = new Map<string, { make: (matrices: THREE.Matrix4[]) => Batch; matrices: THREE.Matrix4[]; sources: Drawable[] }>();
    const single: Drawable[] = [];
    this.root.updateMatrixWorld();
    const apart = new Set([...this.#kept, ...this.#apart]);
    if (this.#carried.size) for (const n of Object.values(doc.nodes)) if (n.object && this.#carried.has(n.object)) apart.add(n.id);
    const tracks = Object.values(doc.animation?.tracks ?? {});
    if (tracks.length) {
      const showing = new Map<Id, Id[]>();
      for (const n of Object.values(doc.nodes)) if (n.object) showing.set(n.object, [...(showing.get(n.object) ?? []), n.id]);
      for (const track of tracks) {
        const owner = /^node:([^/]+)/.exec(track.path)?.[1];
        if (owner) apart.add(owner);
        const object = /^object:([^/]+)/.exec(track.path)?.[1];
        if (object) for (const id of showing.get(object) ?? []) apart.add(id);
        const modifier = /^modifier:([^/]+)/.exec(track.path)?.[1];
        if (modifier) for (const o of Object.values(doc.objects)) if (o.modifiers.includes(modifier)) for (const id of showing.get(o.id) ?? []) apart.add(id);
      }
    }
    const isApart = (id: Id): boolean => {
      for (let n = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) if (apart.has(n.id)) return true;
      return false;
    };
    const reading = new Map<Id, boolean>();
    const ownSpace = (material: Id | null | undefined): boolean => {
      if (!material) return false;
      let reads = reading.get(material);
      if (reads === undefined) reading.set(material, (reads = readsOwnSpace(doc, material)));
      return reads;
    };
    const add = (key: string, source: Drawable, make: (matrices: THREE.Matrix4[]) => Batch) => {
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { make, matrices: [], sources: [] }));
      group.matrices.push(source.matrixWorld);
      group.sources.push(source);
    };
    for (const [id, drawn] of this.#drawn) {
      const node = doc.nodes[id];
      if (!node || !drawn.space.visible || drawn.box || drawn.light || isApart(id)) continue;
      const flags = displayFlagsOf(node);
      // A baked node draws with its own lightmap: never in a batch.
      if (flags.seeThrough || flags.backfaceCull || flags.boxMode || node.bake) continue;
      let hidden = false;
      for (let p: THREE.Object3D | null = drawn.group; p; p = p.parent) if (!p.visible) hidden = true;
      if (hidden) continue;
      // A host's node material may read anything of the object it draws: those draw one by one.
      const hosts = (mesh: Drawable) => (mesh.material as { isNodeMaterial?: boolean }).isNodeMaterial && (!!mesh.userData.hostMaterial || !!this.#options.hostMaterialFor?.(node));
      for (const part of drawn.space.children)
        if (part.userData.generated && part.visible)
          for (const o of part.children as Drawable[]) if (o.visible && ((o as THREE.Mesh).isMesh ? o.layers.mask === 1 << LAYER.content : (o as THREE.LineSegments).isLineSegments && o.layers.mask === 1 << LAYER.edges) && !hosts(o)) single.push(o);
      // An instanced draw takes each copy's matrix before the shader reads the object's own space: such a surface draws by itself.
      const own = ownSpace(node.material);
      for (const mesh of drawn.imported ? this.#importedMeshes(drawn) : [drawn.surface]) {
        if (mesh.geometry === this.#empty || !mesh.visible) continue;
        const material = mesh.material;
        if (hosts(mesh)) continue;
        if (own) {
          single.push(mesh);
          continue;
        }
        const look = Array.isArray(material) ? material.map((m) => m.uuid).join() : material.uuid;
        const { castShadow, receiveShadow } = mesh;
        add(`s:${mesh.geometry.uuid}:${look}:${castShadow}:${receiveShadow}`, mesh, (matrices) => surfaceBatch(mesh.geometry, material, matrices, { castShadow, receiveShadow }));
      }
      for (const lines of drawn.imported ? this.#importedEdges(drawn) : [drawn.edges]) {
        if (lines.geometry === this.#empty || !lines.visible || lines.userData.spline) continue;
        const material = lines.material as THREE.LineBasicMaterial;
        add(`e:${lines.geometry.uuid}:${material.uuid}`, lines, (matrices) => edgesBatch(lines.geometry, material, matrices));
      }
    }
    const used = new Set<string>();
    for (const { stands } of this.#batches.values()) for (const stand of stands) this.#standins.forget(stand);
    for (const [key, group] of groups) {
      if (!copies || group.sources.length < BATCH_GROUP) {
        single.push(...group.sources);
        continue;
      }
      used.add(key);
      let held = this.#batches.get(key);
      if (held?.count === group.matrices.length) held.batch.setMatrices(group.matrices);
      else {
        if (held) {
          held.batch.object.removeFromParent();
          held.batch.dispose();
        }
        const batch = group.make(group.matrices);
        this.batchGroup.add(batch.object);
        this.#batches.set(key, (held = { batch, count: group.matrices.length, stands: [] }));
      }
      const { batch } = held;
      held.stands = group.sources.map((source, k) => standOf(source, () => batch.blank(k)));
      for (const stand of held.stands) this.#standins.add(stand);
    }
    for (const [key, held] of this.#batches) {
      if (used.has(key)) continue;
      held.batch.object.removeFromParent();
      held.batch.dispose();
      this.#batches.delete(key);
    }
    this.#merges.plan(single);
  }

  /** Draws nodes again from the document (a tool's preview moved their drawing only). */
  redraw(ids: Id[]): void {
    for (const id of ids) this.#drawNode(id);
    this.root.updateMatrixWorld(true);
    this.#options.onDrawn?.();
  }

  /** How a graph object is drawn: the node shown (its output when left out), the attribute it is coloured by, and those its materials read. */
  graphLooks(id: Id): { at?: Id; colour?: string; attributes: string[] } {
    return { at: this.#options.graphShows?.(id), colour: this.#options.graphColour?.(id), attributes: this.#options.graphAttributes?.(id) ?? [] };
  }

  /** Evaluates an object again (after Show End Result or the selected stack row changed). */
  refresh(object: Id): void {
    // With it, the graphs that Object Merge it, however many steps away (a scene reader cooked again moves them too).
    const doc = this.#doc();
    const objects = [object];
    for (let k = 0; k < objects.length && k < 256; k++)
      for (const o of Object.values(doc.objects))
        if (o.base.kind === "graph" && !objects.includes(o.id) && graphMerges(o.base.graph).some((ref) => (doc.nodes[ref] ?? Object.values(doc.nodes).find((n) => n.name === ref))?.object === objects[k])) objects.push(o.id);
    for (const id of objects) {
      this.#baseChanged.add(id);
      this.#evaluate(id);
    }
    for (const node of Object.values(doc.nodes))
      if (node.object && objects.includes(node.object)) this.#drawNode(node.id);
    this.#scheduleBatches();
    this.#options.onDrawn?.();
  }

  /**
   * Runs `read` with every file object at its stack's end, whatever row the views are showing: what is saved is the object,
   * not where the panel stands. Synchronously, so no frame sees it.
   */
  atEndResult<T>(read: () => T): T {
    const doc = this.#doc();
    const stopped = [...this.#evaluated.keys()].filter((id) => baseObjectOf(doc, id)?.base.kind === "import" && this.#options.upTo?.(id) !== undefined);
    if (!stopped.length) return read();
    const redraw = () => {
      for (const id of stopped) {
        this.#baseChanged.add(id);
        this.#evaluate(id);
        for (const node of Object.values(doc.nodes)) if (node.object === id) this.#drawNode(node.id);
      }
    };
    this.#toEndResult = true;
    redraw();
    try {
      return read();
    } finally {
      this.#toEndResult = false;
      redraw();
    }
  }
  #toEndResult = false;

  /** A file's objects take their drawing, now their file is here (a shared scene's pack arrived). */
  redrawFiles(): void {
    const doc = this.#doc();
    for (const node of Object.values(doc.nodes)) if (node.object && baseObjectOf(doc, node.object)?.base.kind === "import") this.#drawNode(node.id);
    this.root.updateMatrixWorld(true);
    this.#scheduleBatches();
    this.#options.onDrawn?.();
  }

  /** Shows and hides nodes again (Isolate Selection began or ended). */
  refreshVisibility(): void {
    const doc = this.#doc();
    for (const [id, drawn] of this.#drawn) {
      const node = doc.nodes[id];
      if (node) drawn.space.visible = this.#visible(node) && !this.#preparing.has(id);
    }
    this.#scheduleBatches();
    this.#options.onDrawn?.();
  }

  #visible(node: SceneNode): boolean {
    const isolated = this.#options.isolated?.();
    return isShown(this.#doc(), node) && (!isolated || isolated.has(node.id)) && (this.#options.shows?.(node) ?? true);
  }

  dispose(): void {
    if (this.#batchTimer) clearTimeout(this.#batchTimer);
    this.#merges.dispose();
    for (const id of [...this.#drawn.keys()]) this.#forget(id);
    for (const id of [...this.#evaluated.keys()]) this.#dropObject(id);
    for (const { surface, wire } of this.#materials.values()) {
      surface.dispose();
      wire.dispose();
    }
  }

  #evaluate(id: Id) {
    // Cooked here now: what the worker sends for it is let go (`#land`).
    this.#pending.delete(id);
    this.#carried.delete(id);
    const doc = this.#doc();
    const object = doc.objects[id];
    if (!object) return;
    const kind = baseObjectOf(doc, id)?.base.kind;
    if (kind !== "primitive" && kind !== "poly" && kind !== "shape" && kind !== "spline" && kind !== "import" && kind !== "graph") return;
    // A file's object shows the loader's mesh until its stack is edited or asked for: nothing runs for it before that.
    if (object.base.kind === "import" && !this.#evaluated.has(id) && !this.#wanted.has(id)) return;
    if (object.base.kind === "reference") this.#wanted.add(object.base.object);
    let source: Evaluated | undefined;
    let fromFile: { base: Uint8Array; materials: Map<number, number> } | null = null;
    if (object.base.kind === "reference") {
      this.#evaluate(object.base.object);
      source = this.#evaluated.get(object.base.object);
      if (!source) return;
    }
    // Comparing the base itself would cost a stringify of a whole mesh on every vertex drag: the
    // paths written say whether it changed.
    const base = source
      ? `reference:${object.base.kind === "reference" ? object.base.object : ""}:${source.version}`
      : object.base.kind === "shape" && object.base.type === CABLE && takesLine(object.modifiers.flatMap((m) => doc.modifiers[m] ?? []))
        ? "own:line"
        : "own";
    const changed = this.#baseChanged.delete(id);
    const preview = this.#options.editPreview?.();
    const previewed = preview?.object === id ? preview : null;
    const modifiers = object.modifiers
      .map((m) => doc.modifiers[m])
      .filter((m): m is ModifierRecord => !!m)
      // A modifier shared with other objects runs in this one's own context (one gizmo over them all).
      .map((m) => recordFor(object, m))
      .map((m) => (previewed?.modifier === m.id && previewed.steps ? { ...m, params: { ...m.params, ops: previewed.steps as never } } : m))
      // A picked spline (Path Deform's path, Array's spline) goes to the engine as its shape now.
      .map((m) => withPickedShapes(m, (picked, name) => this.#pickedShape(id, m.type, picked, name)))
      // Conform's `before`: its targets as they stood before their own stacks, named apart (`id:base`), as the cooker does.
      .map((m) => (m.type === "conform" && Array.isArray(m.params.before) ? { ...m, params: { ...m.params, before: (m.params.before as Id[]).map((t) => `${t}:base`) } } : m));
    let evaluated = this.#evaluated.get(id);
    // Cooked off the page, it has no stack yet: built now, from its base.
    let rebuilt = !evaluated || !evaluated.stack || evaluated.base !== base || changed;
    // A worker's cook of a graph, just in; one that only a worker cooks is drawn when that comes.
    const cooked = rebuilt && object.base.kind === "graph" ? this.#options.graphCooked?.(id) : null;
    if (rebuilt && object.base.kind === "graph" && !cooked && this.#options.graphElsewhere?.(id, !!evaluated)) {
      // What is above it (a modifier, the row shown) is brought up to date on what is drawn of it, when that is what changed.
      const above = evaluated?.stack && (evaluated.upTo !== this.#options.upTo?.(id) || evaluated.modifiers.length !== modifiers.length || modifiers.some((m, k) => evaluated!.modifiers[k]!.id !== m.id || evaluated!.modifiers[k]!.json !== JSON.stringify(m)));
      if (!above) return;
      rebuilt = false;
    }
    if (!evaluated || rebuilt) {
      evaluated?.stack?.dispose();
      evaluated?.shaded?.dispose();
      for (const i of evaluated?.instances ?? []) i.geometry.dispose();
      let instances: Evaluated["instances"];
      let said: Evaluated["said"];
      let shaded: Evaluated["shaded"];
      const exact =
        object.base.kind === "primitive"
          ? maxPrimitive(object.base.type, object.base.params)
          : null;
      let stack: ModifierStack;
      const sourceShape = source?.stack?.shape();
      if (sourceShape) stack = ModifierStack.fromShape(sourceShape);
      else if (source?.stack) stack = ModifierStack.fromMesh(source.stack.toBytes());
      else if (object.base.kind === "import") {
        fromFile = this.#options.importedBase?.(object.base.source, object.base.index) ?? null;
        if (!fromFile) return;
        stack = ModifierStack.fromMesh(fromFile.base);
        // What the file's base passes up (an Edit Poly left at a level): the modifiers above act on it, as in Max.
        if (object.imported?.selection) stack.setBaseSelection(object.imported.selection as never);
      } else if (object.base.kind === "spline") stack = ModifierStack.fromShape(previewed?.modifier === "base" && previewed.shape ? previewed.shape : (object.base.shape as SplineShape));
      else if (object.base.kind === "shape" && object.base.type === CABLE) stack = cableStack(object.base.params, base === "own:line");
      else if (object.base.kind === "shape") stack = ModifierStack.fromShape(shapeOf(object.base.type, object.base.params));
      else if (object.base.kind === "poly")
        stack = ModifierStack.fromMesh(toBytes(previewed?.modifier === "base" && previewed.mesh ? previewed.mesh : object.base.mesh));
      else if (object.base.kind === "graph") {
        const graph = object.base.graph;
        const { at, colour, attributes } = this.graphLooks(id);
        const made = cooked ? null : evaluateGraph(graph, at ?? graph.output, undefined, this.#options.graphContext?.(id) ?? { lookup: graphLookupIn(this.#doc()) });
        said = cooked?.said ?? graphSays(made!);
        const geometry = cooked?.geometry ?? graphThreeGeometry(made!.geometry, colour, [...attributes, "normal"]);
        stack = ModifierStack.fromGeometry(geometry, { smoothing: GRAPH_SMOOTHING });
        if (geometry.getAttribute("normal")) shaded = geometry;
        else geometry.dispose();
        instances = cooked?.instances ?? graphInstances(made!.geometry);
      } else if (exact) stack = ModifierStack.fromPrimitive(exact);
      else if (object.base.kind === "primitive") {
        const geometry = primitiveGeometry(object.base.type, object.base.params);
        stack = ModifierStack.fromGeometry(geometry, {
          smoothing: smoothingOf(object.base.params),
        });
        geometry.dispose();
      } else return;
      for (const m of modifiers) stack.push(toModifier(m), m.enabled);
      evaluated = {
        stack,
        base,
        modifiers: modifiers.map((m) => ({ id: m.id, json: JSON.stringify(m) })),
        geometry: evaluated?.geometry ?? this.#empty,
        edges: evaluated?.edges ?? this.#empty,
        version: evaluated?.version ?? 0,
        materials: fromFile?.materials ?? source?.materials ?? null,
        ...(instances?.length ? { instances } : {}),
        ...(said?.length ? { said } : {}),
        ...(shaded ? { shaded } : {}),
      };
      this.#evaluated.set(id, evaluated);
    } else {
      const stack = evaluated!.stack!;
      const same =
        evaluated.modifiers.length === modifiers.length &&
        evaluated.modifiers.every((m, k) => m.id === modifiers[k]!.id);
      if (same) {
        modifiers.forEach((m, k) => {
          const json = JSON.stringify(m);
          if (evaluated!.modifiers[k]!.json === json) return;
          stack.update(k, toModifier(m));
          stack.setEnabled(k, m.enabled);
          evaluated!.modifiers[k]!.json = json;
        });
      } else {
        while (stack.modifiers.length) stack.remove(stack.modifiers.length - 1);
        for (const m of modifiers) stack.push(toModifier(m), m.enabled);
        evaluated.modifiers = modifiers.map((m) => ({ id: m.id, json: JSON.stringify(m) }));
      }
    }
    // Built or kept above: an object's own stack from here on.
    const stack = evaluated!.stack!;
    // The Editable Poly's selection, for the modifiers above that act on what is picked.
    const selectionHook = (stack as unknown as SelectionStack).setBaseSelection;
    if (selectionHook && object.base.kind === "poly" && (rebuilt || this.#selectionChanged.has(id))) selectionHook.call(stack, selectionSpec(object.base.mesh.selection));
    this.#selectionChanged.delete(id);
    if (modifiers.some((m) => m.type === "boolean" || m.type === "conform")) this.#setOperands(id, stack, modifiers);
    const upTo = this.#toEndResult ? undefined : this.#options.upTo?.(id);
    evaluated.upTo = upTo;
    // Still a shape at this row: lines, no surface.
    const shape = stack.shape(upTo === undefined ? {} : { upTo });
    if (shape) {
      const lines = stack.lines(upTo === undefined ? {} : { upTo });
      // Its knots, in the lines' own space: the Vertex snap takes them (snaps.ts); the lines alone are its interpolation.
      lines.userData.knots = Float32Array.from(shape.splines.flatMap((s) => s.knots.flatMap((k) => k.point)));
      lines.computeBoundingSphere();
      if (evaluated.geometry !== this.#empty) evaluated.geometry.dispose();
      if (evaluated.edges !== this.#empty) evaluated.edges.dispose();
      evaluated.geometry = this.#empty;
      evaluated.edges = lines;
      evaluated.version++;
      return;
    }
    // A graph's own normals, as the cooker hands them on, until a modifier works them out again.
    const asMade = evaluated.shaded && !modifiers.slice(0, upTo === undefined ? undefined : upTo + 1).some((m) => m.enabled);
    const geometry = asMade ? withOwnNormals(evaluated.shaded!) : stack.geometry(upTo === undefined ? {} : { upTo });
    // A file's stack carries material ids in its groups; the loader's mesh numbers its materials its own way.
    if (evaluated.materials) for (const group of geometry.groups) group.materialIndex = evaluated.materials.get(group.materialIndex ?? 0) ?? 0;
    const edges = new THREE.BufferGeometry();
    edges.setAttribute("position", geometry.getAttribute("position"));
    const polygonEdges = (geometry.userData.modifiers as { edges?: Uint32Array } | undefined)
      ?.edges;
    if (polygonEdges) edges.setIndex(new THREE.BufferAttribute(polygonEdges, 1));
    geometry.computeBoundingSphere();
    edges.boundingSphere = geometry.boundingSphere?.clone() ?? null;
    if (evaluated.geometry !== this.#empty) evaluated.geometry.dispose();
    if (evaluated.edges !== this.#empty) evaluated.edges.dispose();
    evaluated.geometry = geometry;
    evaluated.edges = edges;
    evaluated.version++;
  }

  #materialsFor(color: string) {
    let made = this.#materials.get(color);
    if (!made) {
      // Max shades an object without a material in its wire colour.
      const surface = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.7,
        // Back faces are drawn, as Max's views draw them unless an object asks for Backface Cull.
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      made = { surface, wire: new THREE.LineBasicMaterial({ color }) };
      this.#materials.set(color, made);
    }
    return made;
  }

  #drawNode(id: Id) {
    const doc = this.#doc();
    const node = doc.nodes[id];
    if (!node) return;
    let drawn = this.#drawn.get(id);
    if (!drawn) {
      const group = new THREE.Group();
      // Max's object space (Z up) turned into three.js's (Y up).
      const space = new THREE.Group();
      space.rotation.x = -Math.PI / 2;
      const surface = new THREE.Mesh(this.#empty);
      surface.layers.set(LAYER.content);
      const edges = new THREE.LineSegments(this.#empty);
      edges.layers.set(LAYER.edges);
      edges.name = `${id} edges`;
      for (const o of [group, space, surface, edges]) o.userData.studioId = id;
      space.add(surface, edges);
      group.add(space);
      const imported =
        node.object && baseObjectOf(doc, node.object)?.base.kind === "import"
          ? (this.#options.importedParts?.(node) ?? [])
          : null;
      if (imported) space.add(...imported);
      drawn = { group, space, surface, edges, imported, color: "", light: null, box: null };
      this.#drawn.set(id, drawn);
    }
    const { group, surface, edges } = drawn;
    group.name = node.name;
    const parent = (node.parent && this.#drawn.get(node.parent)?.group) || this.root;
    if (group.parent !== parent) parent.add(group);
    const [px, py, pz] = node.transform.position;
    const [qx, qy, qz, qw] = node.transform.rotation;
    const [sx, sy, sz] = node.transform.scale;
    group.position.set(px, py, pz);
    group.quaternion.set(qx, qy, qz, qw);
    group.scale.set(sx, sy, sz);
    // Max's object space turned into three's, then the object offset (the pivot moved off the
    // object, Hierarchy > Affect Pivot Only), which is in Max's object space.
    const offset = node.objectOffset;
    if (offset) {
      const m = TO_THREE.clone().multiply(
        new THREE.Matrix4().compose(
          new THREE.Vector3(...offset.position),
          new THREE.Quaternion(...offset.rotation),
          new THREE.Vector3(...offset.scale),
        ),
      );
      m.decompose(drawn.space.position, drawn.space.quaternion, drawn.space.scale);
    } else {
      drawn.space.position.set(0, 0, 0);
      drawn.space.quaternion.setFromRotationMatrix(TO_THREE);
      drawn.space.scale.set(1, 1, 1);
    }
    group.updateMatrixWorld(true);
    // The node's own drawing, not its Group: hiding a node leaves its children shown, as in Max.
    // One whose materials are still being prepared goes on waiting for them.
    drawn.space.visible = this.#visible(node) && !this.#preparing.has(id);
    // What a generator cooked stands where its guides are, in the world: hung under the node (shown and hidden with it),
    // its world matrix kept the identity (matrixWorldAutoUpdate off), so neither the node nor a parent moves it.
    const generatedKind = node.object ? baseObjectOf(doc, node.object)?.base.kind : undefined;
    const generated = generatedKind === "generator" || generatedKind === "output" || generatedKind === "scene" ? (this.#options.generatedParts?.(node) ?? null) : null;
    if (generated && generated.parent !== drawn.space) drawn.space.add(generated);
    const lights = generatedKind === "scene" ? this.#options.placedLights?.(id)?.group : undefined;
    if (lights && lights.parent !== drawn.space) drawn.space.add(lights);
    this.#drawLight(drawn, node);
    const evaluated = node.object ? this.#evaluated.get(node.object) : undefined;
    // What a file's object draws depends on its stack having run; once it has, the loader's mesh shows the result.
    const fileBase = !!node.object && baseObjectOf(doc, node.object)?.base.kind === "import";
    // A file's object can be drawn before its file arrives (a shared scene's pack): it takes its drawing then.
    if (drawn.imported && !drawn.imported.length && fileBase) {
      drawn.imported = this.#options.importedParts?.(node) ?? [];
      if (drawn.imported.length) drawn.space.add(...drawn.imported);
    }
    if (!!drawn.imported !== fileBase) {
      if (fileBase) {
        drawn.imported = this.#options.importedParts?.(node) ?? [];
        drawn.space.add(...drawn.imported);
      } else {
        for (const part of drawn.imported ?? []) part.removeFromParent();
        drawn.imported = null;
      }
    }
    if (drawn.imported && evaluated && evaluated.geometry !== this.#empty) {
      for (const mesh of this.#importedMeshes(drawn)) if (mesh.geometry !== evaluated.geometry) mesh.geometry = evaluated.geometry;
      for (const line of this.#importedEdges(drawn)) if (line.geometry !== evaluated.edges) line.geometry = evaluated.edges;
    }
    surface.geometry = (!drawn.imported && evaluated?.geometry) || this.#empty;
    edges.geometry = (!drawn.imported && evaluated?.edges) || this.#empty;
    surface.visible = surface.geometry !== this.#empty;
    edges.visible = edges.geometry !== this.#empty;
    // A shape draws in every mode, as Max's do, and turns white when selected (the viewports read the flag).
    const isLine = edges.visible && !surface.visible;
    if (edges.userData.spline !== isLine) {
      edges.userData.spline = isLine;
      edges.layers.set(isLine ? LAYER.content : LAYER.edges);
      if (isLine) edges.layers.enable(LAYER.edges);
    }
    const color = isFrozen(doc, node) ? FROZEN : node.wireColor;
    const materials = this.#materialsFor(color);
    // Frozen objects stay grey, as in Max, a host's material too.
    const assigned = isFrozen(doc, node) ? null : this.#drawingMaterial(node);
    this.#drawnWith.set(node.id, assigned ?? null);
    const display = displayFlagsOf(node);
    // Renders show a frozen object as it is, not in the views' frozen grey (Max renders frozen objects).
    setRenderMaterial(surface, node.material ? (this.#options.materialFor?.(node) ?? null) : this.#materialsFor(node.wireColor).surface);
    if (drawn.imported) {
      // A file's meshes keep the loader's materials until one is assigned from Slate.
      const chosen = node.material ? (this.#options.materialFor?.(node) ?? null) : null;
      const looks = this.#options.bakeFor?.(node) ?? null;
      // Where each mesh's vertices start in the node's per-vertex bake, in the order a bake reads them (bakeMeshes).
      let from = 0;
      for (const mesh of this.#importedMeshes(drawn)) {
        let own = fileMaterials.get(mesh);
        if (!own) fileMaterials.set(mesh, (own = Array.isArray(mesh.material) ? mesh.material.map(withoutCopy) : withoutCopy(mesh.material)));
        setRenderMaterial(mesh, chosen ?? own);
        showAs(mesh, assigned ?? own, display, this.#options.bakedLightFor?.(node) ?? null, looks, from);
        from += mesh.geometry.getAttribute("position")?.count ?? 0;
      }
    } else showAs(surface, node.object && this.#options.graphColour?.(node.object) ? attributeColours : (assigned ?? materials.surface), display, this.#options.bakedLightFor?.(node) ?? null, this.#options.bakeFor?.(node) ?? null);
    this.#drawInstances(drawn, node);
    this.#drawBox(drawn, display.boxMode, materials.wire);
    // Only when the colour changes: a selected node's edges are swapped for white by the viewports.
    if (drawn.color !== color) {
      edges.material = materials.wire;
      if (drawn.box) drawn.box.lines.material = materials.wire;
      drawn.color = color;
    }
  }

  /** A graph's packed copies, an InstancedMesh per placed geometry, drawn and picked as the node's surface is. */
  #drawInstances(drawn: Drawn, node: SceneNode) {
    const evaluated = node.object ? this.#evaluated.get(node.object) : undefined;
    const wanted = evaluated?.instances;
    if (drawn.instanced?.of !== wanted) {
      for (const m of [...(drawn.instanced?.meshes ?? []), ...(drawn.instanced?.wires ?? [])]) {
        m.removeFromParent();
        m.dispose();
      }
      drawn.instanced = wanted?.length
        ? {
            of: wanted,
            meshes: wanted.map((i) => {
              const mesh = new THREE.InstancedMesh(i.geometry, drawn.surface.material, i.count);
              mesh.instanceMatrix.array.set(i.matrices);
              mesh.instanceMatrix.needsUpdate = true;
              mesh.computeBoundingBox();
              mesh.computeBoundingSphere();
              mesh.userData.studioId = drawn.surface.userData.studioId;
              drawn.space.add(mesh);
              return mesh;
            }),
            // The wireframe views draw edges, not surfaces: each copy's triangles as lines, in the wire colour.
            wires: wanted.map((i) => {
              const wire = new THREE.InstancedMesh(i.geometry, instanceWire, i.count);
              wire.instanceMatrix.array.set(i.matrices);
              wire.instanceMatrix.needsUpdate = true;
              wire.computeBoundingBox();
              wire.computeBoundingSphere();
              wire.layers.set(LAYER.edges);
              wire.userData.studioId = drawn.surface.userData.studioId;
              wire.userData.copyWire = true;
              drawn.space.add(wire);
              return wire;
            }),
          }
        : undefined;
    }
    // Shown and hidden with the space they hang in, and on the layers their node's surface is on (`#drawBox`).
    for (const w of drawn.instanced?.wires ?? []) w.material = this.#instanceWire(node.wireColor);
    for (const m of drawn.instanced?.meshes ?? []) m.material = drawn.surface.material;
  }

  #instanceWires = new Map<string, THREE.MeshBasicMaterial>();
  /** A wireframe material per wire colour, for instanced copies in the wireframe views. */
  #instanceWire(color: string): THREE.MeshBasicMaterial {
    let m = this.#instanceWires.get(color);
    if (!m) this.#instanceWires.set(color, (m = new THREE.MeshBasicMaterial({ color, wireframe: true })));
    return m;
  }

  /** A light or camera node draws its icon (lightView.ts) in place of a surface; made again when its settings change. */
  #drawLight(drawn: Drawn, node: SceneNode) {
    const doc = this.#doc();
    const base = node.object ? baseObjectOf(doc, node.object)?.base : undefined;
    const color = isFrozen(doc, node) ? FROZEN : node.wireColor;
    // A handle's Point is its mark in the views (ikHandles.ts); frozen, it has none and is drawn as any Point.
    const marked = !!node.handle && base?.kind === "helper" && base.type === "point" && !isFrozen(doc, node);
    const helper = !marked && (base?.kind === "light" || base?.kind === "camera" || base?.kind === "helper");
    // The name too: a plugin's object may render a cache named after it; and whether its kind is known, as a plugin's comes
    // known when the plugin loads after the scene.
    // A Fog Volume's Density Map is a map of the scene's: what it and the maps wired below it are now draws with it.
    const density = helper ? densityMapsOf(base.params, doc.maps) : null;
    const key = helper ? JSON.stringify([base.type, base.params, color, metresPerUnit(doc), node.name, !!objectSpec(base.type), density]) : "";
    if (drawn.light?.key === key) return;
    if (drawn.light) {
      drawn.light.group.removeFromParent();
      disposeVisual(drawn.light.group);
      drawn.light = null;
    }
    if (!helper) return;
    const group = lightVisual(base.type, base.params, color, metresPerUnit(this.#doc()), node.name, doc.maps);
    group.traverse((o) => (o.userData.studioId = node.id));
    group.userData.isHelper = base.kind === "helper" && base.type !== "target" && !node.note;
    group.visible = !(this.#helpersAside && group.userData.isHelper);
    drawn.space.add(group);
    drawn.light = { group, key };
  }
  #helpersAside = false;
  /** Helpers not drawn, or drawn again: the category alone (a target goes with its light or camera, a note's marks with the notes). */
  hideHelpers(hide: boolean): void {
    this.#helpersAside = hide;
    for (const { light } of this.#drawn.values()) if (light) light.group.visible = !(hide && light.group.userData.isHelper);
  }

  /**
   * The lights drawn, with their place in the world (Max's object space): for the renderer. `node` is whose each is, for what a node's flags and
   * properties say of it: a light of the scene is its own, by the same id, and one of a scene placed in it (its id its own) the node's that places that scene.
   */
  lights(): LitBy[] {
    const doc = this.#doc();
    const out: LitBy[] = [];
    for (const [id, drawn] of this.#drawn) {
      const node = doc.nodes[id];
      const base = node?.object ? baseObjectOf(doc, node.object)?.base : undefined;
      const placed = base?.kind === "scene" ? (this.#options.placedLights?.(id)?.shining ?? []) : [];
      if ((base?.kind !== "light" && !placed.length) || !node) continue;
      let shown = true;
      for (let o: THREE.Object3D | null = drawn.space; o; o = o.parent) if (!o.visible) shown = false;
      if (!shown) continue;
      drawn.space.updateWorldMatrix(true, false);
      if (base?.kind === "light") out.push({ id, node: id, type: base.type, params: base.params, space: drawn.space.matrixWorld.clone() });
      for (const l of placed) out.push({ id: l.id, node: id, type: l.type, params: l.params, space: drawn.space.matrixWorld.clone().multiply(new THREE.Matrix4().fromArray(l.matrix)) });
    }
    return out;
  }

  /** The three.js lights of these (`lights`' ids), for what is lit by them alone (a baked surface's live lights); a hidden one is off. */
  threeLightsOf(ids: Iterable<Id>): THREE.Light[] {
    const out: THREE.Light[] = [];
    for (const id of ids) {
      // One of a placed scene is found under the node that places it.
      const placed = id.includes("/");
      this.#drawn.get(placed ? id.slice(0, id.indexOf("/")) : id)?.group.traverseVisible((o) => o instanceof THREE.Light && placedLightId(o) === (placed ? id : undefined) && out.push(o));
    }
    return out;
  }

  /**
   * Display as Box: the views draw the object's box, picked by an unseen box, while the surface moves
   * to the render-only layer (it still renders, as Max renders an object shown as a box).
   */
  #drawBox(drawn: Drawn, on: boolean, wire: THREE.Material) {
    const { surface, edges, space } = drawn;
    const surfaces = drawn.imported ? this.#importedMeshes(drawn) : surface.geometry === this.#empty ? [] : [surface, ...(drawn.instanced?.meshes ?? [])];
    const lines = drawn.imported ? this.#importedEdges(drawn) : [edges, ...(drawn.instanced?.wires ?? [])];
    for (const s of surfaces) s.layers.set(on ? LAYER.renderOnly : LAYER.content);
    for (const l of lines) {
      l.layers.set(on ? LAYER.renderOnly : LAYER.edges);
      // A shape's lines are what it draws, in every mode.
      if (!on && l.userData.spline) l.layers.enable(LAYER.content);
    }
    const of = on ? surfaces.map((s) => s.geometry) : [];
    // Kept while the geometry is the same, so a move or a selection doesn't make it again.
    if (drawn.box && drawn.box.of.length === of.length && drawn.box.of.every((g, k) => g === of[k])) return;
    this.#dropBox(drawn);
    if (!of.length) return;
    // The meshes' box in the node's Max space.
    space.updateWorldMatrix(true, true);
    const toSpace = space.matrixWorld.clone().invert();
    const b = new THREE.Box3();
    for (const s of surfaces) {
      // Packed copies have a box of their own, round them all.
      const own = (s as THREE.InstancedMesh).isInstancedMesh ? (s as THREE.InstancedMesh) : s.geometry;
      own.computeBoundingBox();
      if (own.boundingBox) b.union(own.boundingBox.clone().applyMatrix4(toSpace.clone().multiply(s.matrixWorld)));
    }
    if (b.isEmpty()) return;
    const size = b.getSize(new THREE.Vector3());
    const centre = b.getCenter(new THREE.Vector3());
    const solid = new THREE.BoxGeometry(Math.max(size.x, 1e-3), Math.max(size.y, 1e-3), Math.max(size.z, 1e-3)).translate(centre.x, centre.y, centre.z);
    // Drawn in every view (overlay) and as edges, so selection whitens it as it does an object's
    // edges; in the wire colour, which the viewports put back when the selection moves off it.
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(solid), wire);
    box.layers.set(LAYER.edges);
    box.layers.enable(LAYER.overlay);
    const pick = new THREE.Mesh(solid, new THREE.MeshBasicMaterial({ visible: false }));
    pick.layers.set(LAYER.content);
    Object.assign(pick.userData, { helper: true, asBox: true });
    for (const o of [box, pick]) o.userData.studioId = space.userData.studioId;
    space.add(box, pick);
    drawn.box = { lines: box, pick, of };
  }

  #dropBox(drawn: Drawn) {
    if (!drawn.box) return;
    drawn.box.lines.geometry.dispose();
    drawn.box.pick.geometry.dispose();
    (drawn.box.pick.material as THREE.Material).dispose();
    drawn.box.lines.removeFromParent();
    drawn.box.pick.removeFromParent();
    drawn.box = null;
  }

  /** A file's meshes for a node (what it draws as surfaces). */
  #importedMeshes(drawn: Drawn): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const part of drawn.imported ?? []) part.traverse((o) => o instanceof THREE.Mesh && !o.userData.helper && out.push(o));
    return out;
  }

  /** A file's edge lines for a node (the views' drawing of its polygons; splines draw on the content layer and aren't among them). */
  #importedEdges(drawn: Drawn): THREE.LineSegments[] {
    const out: THREE.LineSegments[] = [];
    for (const part of drawn.imported ?? [])
      part.traverse((o) => o instanceof THREE.LineSegments && !o.layers.isEnabled(LAYER.content) && (o.layers.isEnabled(LAYER.edges) || o.layers.isEnabled(LAYER.renderOnly)) && out.push(o));
    return out;
  }

  #forget(id: Id) {
    const drawn = this.#drawn.get(id);
    if (!drawn) return;
    if (drawn.light) disposeVisual(drawn.light.group);
    this.#dropBox(drawn);
    drawn.group.removeFromParent();
    // Children of a deleted node move up to the root until the document says otherwise.
    for (const child of [...drawn.group.children]) if (child !== drawn.space) this.root.add(child);
    // A file's drawing is kept by whoever handed it over (a redo puts it back).
    if (drawn.imported) for (const part of drawn.imported) part.removeFromParent();
    this.#drawn.delete(id);
    this.#preparing.delete(id);
  }

  #dropObject(id: Id) {
    const evaluated = this.#evaluated.get(id);
    if (!evaluated) return;
    evaluated.stack?.dispose();
    evaluated.shaded?.dispose();
    for (const i of evaluated.instances ?? []) i.geometry.dispose();
    this.#operandBytes.delete(id);
    if (evaluated.geometry !== this.#empty) evaluated.geometry.dispose();
    if (evaluated.edges !== this.#empty) evaluated.edges.dispose();
    this.#evaluated.delete(id);
  }
}
