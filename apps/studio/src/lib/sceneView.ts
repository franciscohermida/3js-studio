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
  type DisplayFlags,
  displayFlagsOf,
  stackState,
  recordOf,
  type Change,
  type Id,
  isFrozen,
  isShown,
  metresPerUnit,
  type ModifierRecord,
  type PolyMesh,
  type SubObjectSelection,
  type Params,
  type SceneDocument,
  type SceneNode,
} from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import { attribute, diffuseColor, float, lights, texture, uniform, uv, vec4 } from "three/tsl";
import { MeshBasicNodeMaterial, MeshLambertNodeMaterial, MeshPhongNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from "three/webgpu";
import { type Modifier, ModifierStack, shapeFrom, type ShapeSettings, type SplineShape } from "@open-formats/three-modifiers";
import { wantVertexBakes } from "./vertexBakes.ts";
import * as THREE from "three";

import { disposeVisual, lightVisual } from "./lightView.ts";
import { type Batch, edgesBatch, surfaceBatch } from "./batches.ts";
import { setRenderMaterial } from "./render/renderMaterial.ts";
import { evaluateGraph, graphInstances, graphLookupIn, graphMerges, graphThreeGeometry, inStackSpace, maxPrimitive, recordFor, textShape, operandNodesOf, operandsOf, picksOf, primitiveGeometry, selectionSpec, smoothingOf, toModifier, transformShape, withPickedShapes } from "@3js-studio/cook";
import { toBytes } from "@3js-studio/poly";

interface Evaluated {
  stack: ModifierStack;
  /** The base as last built, to tell a base edit from a modifier edit. */
  base: string;
  /** Each modifier on the stack, as last pushed. */
  modifiers: { id: Id; json: string }[];
  geometry: THREE.BufferGeometry;
  edges: THREE.BufferGeometry;
  /** Counts evaluations, so a Reference knows when what it is made from changed. */
  version: number;
  /** For a file's object: each material id's index on the loader's mesh. */
  materials: Map<number, number> | null;
  /** A graph object's packed copies: a geometry and its copies' matrices each, drawn instanced in the object's space. */
  instances?: { geometry: THREE.BufferGeometry; matrices: Float32Array; count: number }[];
}

/** A parametric shape's splines; none while its sizes make none (the first moment of a drag). */
function shapeOf(type: string, params: Record<string, unknown>): SplineShape {
  try {
    if (type === "text") return textShape(params);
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
const withoutCopy = (m: THREE.Material) => copyOf.get(m) ?? m;
/** What a file's loader gave each of its meshes, for when no material of the document is assigned. */
const fileMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();
/** A node's baked light as the views draw it: its lightmap and a multiplier. */
export type BakedLight = { map: THREE.Texture; intensity: number; /** Direct light baked too: the scene's lights left out, so it isn't counted twice. */ direct?: boolean };
/** No lights: a fully baked node's view copy takes its light from its lightmap (and the environment) alone. */
let noLights: unknown = null;
const copyKey = (flags: DisplayFlags, baked: BakedLight | null) => `${flags.seeThrough}/${flags.backfaceCull}/${baked?.map.uuid ?? ""}/${baked?.direct ? 1 : 0}`;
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
    if (baked?.direct && asNode(base)) {
      copy = new NODE_CLASSES[base.type]!();
      copySettings(base, copy);
    } else copy = base.clone();
    copies.set(key, (made = { copy, version: -1 }));
    copyOf.set(copy, base);
    base.addEventListener("dispose", () => copy.dispose());
  }
  return made.copy;
}
/**
 * Tangents for a mesh whose material reads them (a MaterialX normal map's default tangent is the geometry's): without
 * them three reads zero and the surface draws black. Made from the UVs, once per geometry.
 */
function giveTangents(mesh: THREE.Mesh, base: THREE.Material | THREE.Material[]) {
  const g = mesh.geometry;
  if (g.attributes.tangent || !g.attributes.uv || !g.attributes.normal || !g.attributes.position) return;
  if (!(Array.isArray(base) ? base : [base]).some((m) => m.userData.needsTangents)) return;
  if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
  g.computeTangents();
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
      const light = texture(source!, uv(source!.channel)).rgb.mul(intensity);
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
  if (copy.type !== base.type && asNode(base)) copySettings(base, copy);
  else copy.copy(base);
  if (baked) {
    const lit = copy as THREE.MeshStandardMaterial;
    lit.lightMap = baked.map;
    lit.lightMapIntensity = baked.intensity;
    if (baked.direct && (copy as { isNodeMaterial?: boolean }).isNodeMaterial) (copy as unknown as { lightsNode: unknown }).lightsNode = (noLights ??= lights([]));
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
  /** Called after anything was drawn again. */
  onDrawn?: () => void;
  /** How far up the stack to show an object (Show End Result off); undefined for the whole stack. */
  upTo?: (object: Id) => number | undefined;
  /** What draws a node whose object comes from a file, in Max's space. */
  importedParts?: (node: SceneNode) => THREE.Object3D[];
  /** A host's generator's drawing (generators.ts), in the world's coordinates: hung under the node, its turn undone. */
  generatedParts?: (node: SceneNode) => THREE.Object3D | null;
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
  /** The attribute a graph object shows as colour, or undefined. */
  graphColour?: (object: Id) => string | undefined;
  /** The attributes a graph object's material reads (Attribute maps): kept on what it draws. */
  graphAttributes?: (object: Id) => string[];
}

/** Max's object space (Z up) as three's (Y up). */
const TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** A graph's attribute shown as colour: the vertex colours alone, lit. */
const attributeColours = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });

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

  /** What draws a node, without its children: its surface and edges, or what the file drew. */
  partsOf(id: Id): THREE.Object3D[] {
    const drawn = this.#drawn.get(id);
    if (!drawn) return [];
    // Shown as a box: the box's lines too, so selection whitens them.
    if (!drawn.imported) return drawn.box ? [drawn.surface, drawn.edges, drawn.box.lines] : [drawn.surface, drawn.edges];
    const out: THREE.Object3D[] = [];
    for (const part of drawn.imported)
      part.traverse((o) => (o instanceof THREE.Mesh || o instanceof THREE.Line) && out.push(o));
    if (drawn.box) out.push(drawn.box.lines);
    return out;
  }

  /** What draws a light or camera, for selection to whiten: not one of its parts, or it would count in its bounds and centre. */
  iconOf(id: Id): THREE.Object3D | undefined {
    return this.#drawn.get(id)?.light?.group;
  }

  /** The stack an object was evaluated with, for errors and notes per modifier; a file's object runs its stack now, if it hasn't yet. */
  stackOf(object: Id): ModifierStack | undefined {
    if (!this.#evaluated.has(object) && baseObjectOf(this.#doc(), object)?.base.kind === "import") {
      this.#wanted.add(object);
      this.#evaluate(object);
    }
    return this.#evaluated.get(object)?.stack;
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
    if (!this.#evaluated.has(object)) this.#evaluate(object);
    const shape = this.#evaluated.get(object)?.stack.shape();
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
      if (!this.#evaluated.has(node.object)) {
        this.#wanted.add(node.object);
        this.#evaluate(node.object);
      }
      const source = this.#evaluated.get(node.object);
      return source ? [{ ...out, bytes: source.stack.toBytes(), matrix: [...into.clone().multiply(this.#objectSpace(o.id)).elements] }] : [];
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
        // A file's object runs its stack for this: its mesh is what the operand gives.
        if (!this.#evaluated.has(object)) {
          this.#wanted.add(object);
          this.#evaluate(object);
        }
        const source = this.#evaluated.get(object);
        if (!source) continue;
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
    for (const id of order) {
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
    if (!keptOnly) this.#scheduleBatches();
    this.#options.onDrawn?.();
  }

  /** Where the batches are drawn from: added to the views' scene by whoever holds them. */
  readonly batchGroup = new THREE.Group();
  #batches = new Map<string, { batch: Batch; count: number }>();
  #batched: THREE.Object3D[] = [];
  #batchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Nodes that stay out: what is selected, so a drag moves it by itself. */
  #kept = new Set<Id>();

  /** Batches catch up a little after what changed, at most every so often: a spinner's drag doesn't rebuild per frame. */
  #scheduleBatches() {
    if (this.#batchTimer) return;
    this.#batchTimer = setTimeout(() => {
      this.#batchTimer = null;
      this.#rebuildBatches();
      this.#options.onDrawn?.();
    }, 150);
  }

  /** The nodes that keep their own drawing, as the selection changes: at once, so nothing moves in a stale batch. */
  keepUnbatched(ids: readonly Id[]) {
    const next = new Set(ids);
    if (next.size === this.#kept.size && [...next].every((id) => this.#kept.has(id))) return;
    this.#kept = next;
    if (Object.keys(this.#doc().nodes).length >= BATCH_SCENE) this.#rebuildBatches();
  }

  /** While the views draw, what a batch draws stands aside. */
  hideBatched(drawing: boolean) {
    for (const o of this.#batched) o.visible = !drawing;
  }

  /**
   * Nodes showing the same geometry with the same look, and not selected, animated or set apart by their display
   * flags, drawn as one instanced draw per group. A scene with few nodes keeps a draw for each.
   */
  #rebuildBatches() {
    const doc = this.#doc();
    this.#batched = [];
    const groups = new Map<string, { make: (matrices: THREE.Matrix4[]) => Batch; matrices: THREE.Matrix4[]; sources: THREE.Object3D[] }>();
    if (Object.keys(doc.nodes).length >= BATCH_SCENE) {
      const apart = new Set(this.#kept);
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
      const add = (key: string, source: THREE.Object3D, make: (matrices: THREE.Matrix4[]) => Batch) => {
        let group = groups.get(key);
        if (!group) groups.set(key, (group = { make, matrices: [], sources: [] }));
        source.updateWorldMatrix(true, false);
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
        for (const mesh of drawn.imported ? this.#importedMeshes(drawn) : [drawn.surface]) {
          if (mesh.geometry === this.#empty || !mesh.visible) continue;
          const material = mesh.material;
          const look = Array.isArray(material) ? material.map((m) => m.uuid).join() : material.uuid;
          add(`s:${mesh.geometry.uuid}:${look}`, mesh, (matrices) => surfaceBatch(mesh.geometry, material, matrices));
        }
        for (const lines of drawn.imported ? this.#importedEdges(drawn) : [drawn.edges]) {
          if (lines.geometry === this.#empty || !lines.visible || lines.userData.spline) continue;
          const material = lines.material as THREE.LineBasicMaterial;
          add(`e:${lines.geometry.uuid}:${material.uuid}`, lines, (matrices) => edgesBatch(lines.geometry, material, matrices));
        }
      }
    }
    const used = new Set<string>();
    for (const [key, group] of groups) {
      if (group.sources.length < BATCH_GROUP) continue;
      used.add(key);
      const held = this.#batches.get(key);
      if (held?.count === group.matrices.length) held.batch.setMatrices(group.matrices);
      else {
        if (held) {
          held.batch.object.removeFromParent();
          held.batch.dispose();
        }
        const batch = group.make(group.matrices);
        this.batchGroup.add(batch.object);
        this.#batches.set(key, { batch, count: group.matrices.length });
      }
      this.#batched.push(...group.sources);
    }
    for (const [key, held] of this.#batches) {
      if (used.has(key)) continue;
      held.batch.object.removeFromParent();
      held.batch.dispose();
      this.#batches.delete(key);
    }
  }

  /** Draws nodes again from the document (a tool's preview moved their drawing only). */
  redraw(ids: Id[]): void {
    for (const id of ids) this.#drawNode(id);
    this.root.updateMatrixWorld(true);
    this.#options.onDrawn?.();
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
    this.#rebuildBatches();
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
      if (node) drawn.space.visible = this.#visible(node);
    }
    this.#rebuildBatches();
    this.#options.onDrawn?.();
  }

  #visible(node: SceneNode): boolean {
    const isolated = this.#options.isolated?.();
    return isShown(this.#doc(), node) && (!isolated || isolated.has(node.id)) && (this.#options.shows?.(node) ?? true);
  }

  dispose(): void {
    for (const id of [...this.#drawn.keys()]) this.#forget(id);
    for (const id of [...this.#evaluated.keys()]) this.#dropObject(id);
    for (const { surface, wire } of this.#materials.values()) {
      surface.dispose();
      wire.dispose();
    }
  }

  #evaluate(id: Id) {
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
    const rebuilt = !evaluated || evaluated.base !== base || changed;
    if (!evaluated || evaluated.base !== base || changed) {
      evaluated?.stack.dispose();
      for (const i of evaluated?.instances ?? []) i.geometry.dispose();
      let instances: Evaluated["instances"];
      const exact =
        object.base.kind === "primitive"
          ? maxPrimitive(object.base.type, object.base.params)
          : null;
      let stack: ModifierStack;
      const sourceShape = source?.stack.shape();
      if (sourceShape) stack = ModifierStack.fromShape(sourceShape);
      else if (source) stack = ModifierStack.fromMesh(source.stack.toBytes());
      else if (object.base.kind === "import") {
        fromFile = this.#options.importedBase?.(object.base.source, object.base.index) ?? null;
        if (!fromFile) return;
        stack = ModifierStack.fromMesh(fromFile.base);
        // What the file's base passes up (an Edit Poly left at a level): the modifiers above act on it, as in Max.
        if (object.imported?.selection) stack.setBaseSelection(object.imported.selection as never);
      } else if (object.base.kind === "spline") stack = ModifierStack.fromShape(previewed?.modifier === "base" && previewed.shape ? previewed.shape : (object.base.shape as SplineShape));
      else if (object.base.kind === "shape") stack = ModifierStack.fromShape(shapeOf(object.base.type, object.base.params));
      else if (object.base.kind === "poly")
        stack = ModifierStack.fromMesh(toBytes(previewed?.modifier === "base" && previewed.mesh ? previewed.mesh : object.base.mesh));
      else if (object.base.kind === "graph") {
        const graph = object.base.graph;
        const made = evaluateGraph(graph, this.#options.graphShows?.(id) ?? graph.output, undefined, this.#options.graphContext?.(id) ?? { lookup: graphLookupIn(this.#doc()) }).geometry;
        const geometry = graphThreeGeometry(made, this.#options.graphColour?.(id), this.#options.graphAttributes?.(id) ?? []);
        stack = ModifierStack.fromGeometry(geometry, { smoothing: 40 });
        geometry.dispose();
        instances = graphInstances(made);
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
      };
      this.#evaluated.set(id, evaluated);
    } else {
      const stack = evaluated.stack;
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
    // The Editable Poly's selection, for the modifiers above that act on what is picked.
    const selectionHook = (evaluated.stack as unknown as SelectionStack).setBaseSelection;
    if (selectionHook && object.base.kind === "poly" && (rebuilt || this.#selectionChanged.has(id))) selectionHook.call(evaluated.stack, selectionSpec(object.base.mesh.selection));
    this.#selectionChanged.delete(id);
    if (modifiers.some((m) => m.type === "boolean" || m.type === "conform")) this.#setOperands(id, evaluated.stack, modifiers);
    const upTo = this.#toEndResult ? undefined : this.#options.upTo?.(id);
    // Still a shape at this row: lines, no surface.
    const shape = evaluated.stack.shape(upTo === undefined ? {} : { upTo });
    if (shape) {
      const lines = evaluated.stack.lines(upTo === undefined ? {} : { upTo });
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
    const geometry = evaluated.stack.geometry(upTo === undefined ? {} : { upTo });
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
    drawn.space.visible = this.#visible(node);
    // What a generator cooked stands where its guides are, in the world: hung under the node (shown and hidden with it),
    // its world matrix kept the identity (matrixWorldAutoUpdate off), so neither the node nor a parent moves it.
    const generatedKind = node.object ? baseObjectOf(doc, node.object)?.base.kind : undefined;
    const generated = generatedKind === "generator" || generatedKind === "output" || generatedKind === "scene" ? (this.#options.generatedParts?.(node) ?? null) : null;
    if (generated && generated.parent !== drawn.space) drawn.space.add(generated);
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
              drawn.space.add(wire);
              return wire;
            }),
          }
        : undefined;
    }
    for (const w of drawn.instanced?.wires ?? []) {
      w.material = this.#instanceWire(node.wireColor);
      w.visible = drawn.space.visible;
    }
    for (const m of drawn.instanced?.meshes ?? []) {
      m.material = drawn.surface.material;
      m.layers.mask = drawn.surface.layers.mask;
      m.visible = drawn.space.visible;
    }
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
    const helper = base?.kind === "light" || base?.kind === "camera" || base?.kind === "helper";
    const key = helper ? JSON.stringify([base.type, base.params, color, metresPerUnit(doc)]) : "";
    if (drawn.light?.key === key) return;
    if (drawn.light) {
      drawn.light.group.removeFromParent();
      disposeVisual(drawn.light.group);
      drawn.light = null;
    }
    if (!helper) return;
    const group = lightVisual(base.type, base.params, color, metresPerUnit(this.#doc()));
    group.traverse((o) => (o.userData.studioId = node.id));
    drawn.space.add(group);
    drawn.light = { group, key };
  }

  /** The lights drawn, with their place in the world (Max's object space): for the renderer. */
  lights(): { id: Id; type: string; params: Params; space: THREE.Matrix4 }[] {
    const doc = this.#doc();
    const out: { id: Id; type: string; params: Params; space: THREE.Matrix4 }[] = [];
    for (const [id, drawn] of this.#drawn) {
      const node = doc.nodes[id];
      const base = node?.object ? baseObjectOf(doc, node.object)?.base : undefined;
      if (base?.kind !== "light" || !node) continue;
      let shown = true;
      for (let o: THREE.Object3D | null = drawn.space; o; o = o.parent) if (!o.visible) shown = false;
      if (!shown) continue;
      drawn.space.updateWorldMatrix(true, false);
      out.push({ id, type: base.type, params: base.params, space: drawn.space.matrixWorld.clone() });
    }
    return out;
  }

  /**
   * Display as Box: the views draw the object's box, picked by an unseen box, while the surface moves
   * to the render-only layer (it still renders, as Max renders an object shown as a box).
   */
  #drawBox(drawn: Drawn, on: boolean, wire: THREE.Material) {
    const { surface, edges, space } = drawn;
    const surfaces = drawn.imported ? this.#importedMeshes(drawn) : surface.geometry === this.#empty ? [] : [surface];
    const lines = drawn.imported ? this.#importedEdges(drawn) : [edges];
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
      s.geometry.computeBoundingBox();
      if (s.geometry.boundingBox) b.union(s.geometry.boundingBox.clone().applyMatrix4(toSpace.clone().multiply(s.matrixWorld)));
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
    pick.userData.helper = true;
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
  }

  #dropObject(id: Id) {
    const evaluated = this.#evaluated.get(id);
    if (!evaluated) return;
    evaluated.stack.dispose();
    for (const i of evaluated.instances ?? []) i.geometry.dispose();
    this.#operandBytes.delete(id);
    if (evaluated.geometry !== this.#empty) evaluated.geometry.dispose();
    if (evaluated.edges !== this.#empty) evaluated.edges.dispose();
    this.#evaluated.delete(id);
  }
}
