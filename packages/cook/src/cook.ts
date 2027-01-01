// An asset's scene document cooked to geometry, as the studio draws it: each node's base (a Max primitive, or what an
// app's generator makes for it), its modifier stack run in its own Max object space, everything in the asset's space
// (three's axes, metres). No editor, no DOM: it runs in a browser or in Node, synchronously once three-modifiers'
// engine is loaded (`await loadModifiers()` first).
//
// What it hands back is geometry by node and material key, and the nodes marked as pieces apart, each with its pivot.
// What the app does with them (its materials, what moves a piece, its own data under `extensions`) is the app's.
import { toBytes } from "@3js-studio/poly";
import { baseObjectOf, CABLE, cableShape, changesHere, exposedObjects, flagsOff, flagsWithin, followed, giveInside, type Id, INSIDE, initialValues, inputValue, interfaceNotes, isShown, lightScaled, lightsWherePlaced, lightTypeOf, metresPerUnit, type ModifierRecord, type ObjectChanges, placedIn, type PolyMesh, readsOwnSpace, renderedAs, type RenderFlags, type SceneDocument, type SceneNode, type SceneObject, type Value, wants, write, writerOf } from "@3js-studio/scene";
import { applyModifiers, ConformTarget, type Modifier, ModifierStack, primitiveGeometry as maxPrimitiveGeometry, shapeFrom, type ShapeSettings, type SplineShape } from "@open-formats/three-modifiers";
import * as THREE from "three";

import { type Guide, guideFromDoc, type GuideSpec } from "./guides.ts";
import { operandNodesOf, recordFor, selectionSpec, toModifier } from "./modifiers.ts";
import { mergeParts, splitParts } from "./parts.ts";
import { inStackSpace, transformShape, withPickedShapes } from "./picks.ts";
import { cablesLaid } from "./cables.ts";
import { cableStack, takesLine } from "./cableTube.ts";
import { maxPrimitive, primitiveGeometry } from "./primitives.ts";
import { evaluateGraph, type GraphContext, graphLookupIn, type GraphNodeStats, GRAPH_SMOOTHING, graphSays, graphThreeGeometry } from "./graph.ts";
import { type Geometry, realize } from "@open-formats/geo";
import { unknownSettings } from "./settings.ts";
import { textShape } from "./text.ts";
import { MAX_TO_THREE, nodeWorld, objectSpace } from "./space.ts";
import { madeFrom, outsideWorld, trianglesIn, trianglesOf, type WorldSurface } from "./world.ts";
import { type CookedClip, cookClips } from "./clips.ts";
import { type CookedInstances, instanceGroups, movedByClips, packedCopies, packedCount, stayMeshes } from "./instances.ts";

/**
 * An Editable Poly's bytes for the app's engine: one before 0.9.16 can't read the exact surfaces at their end (it knows none:
 * no `surfaces`), and draws the same without them.
 */
const meshBytes = (mesh: PolyMesh): Uint8Array => toBytes("surfaces" in ModifierStack.prototype ? mesh : { ...mesh, surfaces: undefined });

/** One part of what an app's generator makes: in the asset's space, under an output key ("" for none) and a material key. */
export interface CookPart {
  key: string;
  material: string;
  geometry: THREE.BufferGeometry;
}

/** What the cooker needs of the app whose generators an asset holds. */
export interface CookHost {
  /** A generator type's guides, so each is read as the kind its package wants; undefined for a type the app lacks. */
  guidesOf(type: string): readonly GuideSpec[] | undefined;
  /** One generator cooked by the app; null when it makes nothing. Its parts are the cooker's to change and dispose. */
  cookParts(input: { type: string; seed: number; params: Record<string, Value>; guides: Record<string, Guide> }): CookPart[] | null;
  /**
   * Another scene's document by its file (`fridge/v2.scene.json`), for a node that places it; synchronous, as an app
   * holds its scene files. Left out, placed scenes aren't cooked (said in `problems`).
   */
  sceneOf?(file: string): SceneDocument | null;
  /**
   * What a graph object reads of the scene it stands in (its World's triangles, its Guides, its Host Generators'
   * cooks), from the app: the app's own scene (a game's room). What it leaves out is read from the document, as in the
   * studio: World the other nodes' meshes (`outsideWorld` says which aren't), Guide its Points and Lines. A Host Generator is
   * the app's alone, and Object Merge the cooker's own.
   */
  graphContext?(doc: SceneDocument, node: Id): GraphContext | null;
  /**
   * What stands under the modifiers of an object read from a file (a `.max`), in the engine's bytes: the document only names it. Left out, or null
   * for one the app hasn't, such an object isn't cooked (said in `problems`).
   */
  importedBase?(source: string, index: number): Uint8Array | null;
}

export interface CookedMesh {
  node: Id;
  material: string;
  geometry: THREE.BufferGeometry;
  /**
   * Only where the material reads the object's own space (a Code Map's `p`, Object XYZ: `readsOwnSpace`): that space
   * (Max's axes, the unit of the scene that holds the object) in the geometry's. An app drawing such a material gives the
   * mesh this matrix and the geometry `inOwnSpace`; one that doesn't can pass it over, the geometry being where it stands.
   */
  space?: THREE.Matrix4;
  /** For what came from a placed scene: the file of the scene, at any depth, whose document has `material`. */
  scene?: string;
  /** For what came from a placed scene, only where something there is off: its own render flags, each on where all that places it in that scene have it on. */
  render?: RenderFlags;
}

/**
 * A light of the asset, or of a scene it places, as it stands: it shines down its own −Z. Every number is in metres (a rectangle's sides, a radius),
 * and an intensity is the document's: an Omni's and a Spot's falls off as 1 / d², a surface's is its radiance.
 */
export interface CookedLight {
  node: Id;
  name: string;
  type: string;
  params: Record<string, Value>;
  matrix: THREE.Matrix4;
  /** For one of a placed scene: that scene's file, at any depth. */
  scene?: string;
  /** For one of a placed scene: its node there, after the nodes in between that place it, by "/". */
  inside?: string;
}

/** A node marked as a piece, cooked apart: its meshes in its own space, and where that stands in the asset. */
export interface CookedPiece {
  node: Id;
  name: string;
  pivot: THREE.Matrix4;
  meshes: CookedMesh[];
  /** The lights that go with it, in its own space as its meshes are. */
  lights: CookedLight[];
}

/**
 * An object the asset exposes, where it stands: a lamp's place, and as much a spawn point or a cable's end, which have no
 * mesh to be found by. One a scene inside exposes, and is itself exposed, is there too ("Desk/Lamp").
 */
export interface CookedExposed {
  /** Its name, after those of the placed scenes it is in, by "/". */
  name: string;
  /** Its node, after those of the placed scenes it is in, by "|": what `CookOptions.changes` names it by. */
  key: string;
  kind?: string;
  doc?: string;
  /** Its pivot in the asset, in metres. */
  matrix: THREE.Matrix4;
}

/**
 * What a cook hands out: geometry the app now owns (to draw, keep and dispose), none of it copied; the cooker freed the
 * rest. Two outputs of one key share a geometry.
 */
export interface CookedAsset {
  meshes: CookedMesh[];
  pieces: CookedPiece[];
  /**
   * The lights that are on, its own and those of the scenes it places (but the ones kept to their own scene: `lightsWherePlaced`), for an app
   * that lights with them. A piece's are with the piece.
   */
  lights: CookedLight[];
  /**
   * The scene's named ranges (`animation.clips`) as three.js clips, with their keyed numbers and named times. Each
   * moves nodes by their change from where they were cooked: hold a node's meshes in an object named by its id.
   */
  clips: CookedClip[];
  /** The objects it exposes, shown or not. */
  exposed: CookedExposed[];
  /** With `CookOptions.instances`: the copies drawn as instances, one entry per object, material and part. */
  instances: CookedInstances[];
  /** What couldn't be cooked, said by node (a base kind not cooked yet, a generator the app lacks, a stack that failed). */
  problems: string[];
  /**
   * Each graph object's nodes as its cook found them (points, primitives, milliseconds, whether the cache had it, a
   * problem), by the scene node's id: where a slow cook spends its time.
   */
  graphs: Record<Id, Record<Id, GraphNodeStats>>;
}

export interface CookOptions {
  /**
   * Values by key for what the asset publishes: its inputs (`doc.asset.interface`), the ones left out as the scene starts
   * them, and its exposed settings (`doc.asset.exposed`), the ones left out as the document has them.
   */
  values?: Record<string, Value>;
  /** What is done to the objects it exposes, over what its file says: each moved, hidden or given values of its own, by its key (`CookedExposed.key`). */
  changes?: ObjectChanges;
  /**
   * The scene files placing this one, outermost first, and this one's own file last: a scene that would place one of
   * them (itself, or one that places it) is refused. Leave this one's file out and a scene placing itself is cooked one
   * level deep before the refusal.
   */
  within?: readonly string[];
  /**
   * Houdini's display flag, for a lab: a graph object (by its scene node's id) cooked at another of its nodes than its
   * output, any stage of it (a growth's skin, network, strands, mass, twigs, film), with the editor's aids on (lines as
   * thin tubes, loose points as dots) so a stage of curves or points shows. Not for shipping: what a game draws is the
   * output.
   */
  display?: Record<Id, Id>;
  /**
   * Copies drawn as instances: nodes sharing an object (an Instance clone) and a material, at least `min` of them (2
   * with `true`), come out in `instances` (one geometry, each node's place) instead of one mesh each, cooked once; so do a graph's
   * packed copies, instead of as one mesh with every copy in it. `clones: false` leaves the nodes as meshes and takes only the packed
   * copies, for an app that moves each node by itself. Off by default: an app that doesn't ask gets every node as a mesh, as before.
   * See instances.ts for what is never grouped.
   */
  instances?: boolean | { min?: number; clones?: boolean };
  /**
   * The nodes a graph's World may read, when they aren't the ones cooked: an app that draws a placed scene, or shows a
   * hidden node, by itself cooks a document that has them otherwise. Left out, the nodes shown.
   */
  world?: ReadonlySet<Id>;
}

/**
 * The document with its exposed settings and its inputs set: a copy, the document itself untouched. A setting whose path no
 * longer names anything (the modifier it set was deleted) is skipped and said in `problems`, not fatal to the cook.
 *
 * Its inputs are all written, those not given as the scene starts them: how the document stood when it was saved (a lid
 * left open to work inside) is the author's bench, not the asset. `changes` to the objects it exposes go over that.
 */
export function withValues(doc: SceneDocument, values: Record<string, Value> | undefined, problems: string[] = [], changes?: ObjectChanges): SceneDocument {
  if (!changes && (!doc.asset || (!values && !doc.asset.interface))) return doc;
  const copy = structuredClone(doc);
  if (doc.asset?.interface) {
    problems.push(...interfaceNotes(doc));
    const start = initialValues(doc.asset.interface);
    for (const input of doc.asset.interface.inputs) {
      if (input.type === "trigger") continue;
      const given = values && Object.hasOwn(values, input.key) ? inputValue(input, values[input.key]) : start[input.key];
      if (given === undefined) problems.push(`${input.key} takes ${wants(input)}, not ${JSON.stringify(values?.[input.key])}`);
      writerOf(doc, input)(given ?? start[input.key]!, (path, value) => {
        try {
          write(copy, path, value);
        } catch {
          // Said by interfaceNotes.
        }
      });
    }
  }
  for (const e of (values && doc.asset?.exposed) || []) {
    if (!(e.key in values!)) continue;
    try {
      write(copy, e.path, values![e.key]!);
    } catch (error) {
      problems.push(`the exposed setting ${e.key} sets ${e.path}, which isn't there: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!changes) return copy;
  const { writes, inside, idle } = changesHere(doc, changes);
  for (const [path, value] of writes) write(copy, path, value);
  for (const [id, own] of inside) giveInside(copy, id, own);
  problems.push(...idle.map((i) => `what was changed of ${changes[i.key]?.name ?? i.key} does nothing: ${i.why}`));
  return copy;
}

/** Where what a scene exposes stands, in its own space in metres; `doc` as its values and changes have it. */
function exposedPlaces(doc: SceneDocument, host: CookHost, within: readonly string[]): CookedExposed[] {
  const k = metresPerUnit(doc);
  const [toMetres, toUnits] = [new THREE.Matrix4().makeScale(k, k, k), new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k)];
  return exposedObjects(doc).flatMap((e) => {
    const node = Object.hasOwn(doc.nodes, e.node) ? doc.nodes[e.node]! : null;
    if (!node) return [];
    const out: CookedExposed[] = [{ name: e.name, key: e.node, ...(e.kind && { kind: e.kind }), ...(e.doc && { doc: e.doc }), matrix: toMetres.clone().multiply(nodeWorld(doc, e.node)).multiply(toUnits) }];
    const placedScene = placedIn(doc, node);
    const inner = placedScene && !within.includes(placedScene.file) ? host.sceneOf?.(placedScene.file) : null;
    if (inner?.asset?.objects?.length) {
      const at = toMetres.clone().multiply(objectSpace(doc, e.node)).multiply(MAX_TO_THREE.clone().invert()).multiply(toUnits);
      for (const x of exposedPlaces(followed(withValues(inner, placedScene!.values, [], placedScene!.changes), host.sceneOf?.bind(host)), host, [...within, placedScene!.file])) out.push({ ...x, name: `${e.name}/${x.name}`, key: `${e.node}${INSIDE}${x.key}`, matrix: at.clone().multiply(x.matrix) });
    }
    return out;
  });
}

/** Each placed piece's key among the pieces: the placing node and the piece's own node inside the placed scene. */
const placedKey = new WeakMap<CookedPiece, string>();

/** Cooks an asset's document: every shown node's geometry, and its pieces apart, in metres. */
export function cookAsset(source: SceneDocument, host: CookHost, options: CookOptions = {}): CookedAsset {
  const problems: string[] = [];
  const doc = cablesLaid(followed(withValues(source, options.values, problems, options.changes), host.sceneOf?.bind(host)), host, options.within);
  problems.push(...unknownSettings(doc));
  const asked = options.instances ? { min: 2, clones: true, ...(typeof options.instances === "object" && options.instances) } : null;
  const min = Math.max(2, asked?.min || 2);
  const cooker = new AssetCooker(doc, host, options.within ?? [], options.display ?? {}, options.world);
  const pieceOf = (id: Id): Id | null => {
    for (let n: SceneNode | undefined = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) if (n.piece) return n.id;
    return null;
  };
  // Every node cooked first, as Conform reads other nodes' results in the asset's space; then the pieces' geometry is
  // taken into their own space, in place. Nothing is copied but a geometry two nodes share, which a piece moves.
  // A note's marks (on the Notes layer) are the studio's notes, never the asset, whatever modifier one carries.
  const visible = Object.values(doc.nodes).filter((n) => isShown(doc, n) && !n.note);
  const groups = asked?.clones ? instanceGroups(doc, visible, pieceOf, min, (id) => objectSpace(doc, id)) : new Map<string, Id[]>();
  const grouped = new Set([...groups.values()].flat());
  const instances: CookedInstances[] = [];
  // An app that moves each node by itself moves its copies with it.
  const moves = asked?.clones ? movedByClips(doc) : () => false;
  const shown = visible.filter((n) => !grouped.has(n.id)).map((n) => {
    if (!asked) return { node: n, cooked: cooker.node(n.id) };
    const apart = stayMeshes(doc, n, pieceOf, moves) || cooker.apart(n.id, min);
    if (apart && typeof apart !== "string") {
      instances.push(...apart.instances);
      return { node: n, cooked: apart.meshes };
    }
    const cooked = cooker.node(n.id);
    const left = cooker.copiesIn(n.id);
    if (apart && left >= min) cooker.problems.push(`${n.name}: its ${left} packed copies are in its mesh, not in instances: ${apart}`);
    return { node: n, cooked };
  });
  // Each group cooked once, at its first node, and taken back into the object's own space.
  for (const ids of groups.values()) {
    const first = ids[0]!;
    const back = objectSpace(doc, first).invert();
    const node = doc.nodes[first]!;
    for (const m of cooker.node(first)) instances.push({ object: node.object!, material: m.material, geometry: placed(m.geometry.clone(), back), nodes: ids, matrices: ids.map((id) => objectSpace(doc, id)) });
  }
  const uses = new Map<THREE.BufferGeometry, number>();
  for (const { cooked } of shown) for (const m of cooked) uses.set(m.geometry, (uses.get(m.geometry) ?? 0) + 1);
  const meshes: CookedMesh[] = [];
  const pieces = new Map<Id, CookedPiece>();
  for (const { node, cooked } of shown) {
    if (!cooked.length) continue;
    const piece = pieceOf(node.id);
    if (!piece) {
      meshes.push(...cooked);
      continue;
    }
    let p = pieces.get(piece);
    if (!p) pieces.set(piece, (p = { node: piece, name: doc.nodes[piece]!.name, pivot: nodeWorld(doc, piece), meshes: [], lights: [] }));
    const into = p.pivot.clone().invert();
    for (const m of cooked) p.meshes.push({ ...through(m, into), geometry: placed((uses.get(m.geometry) ?? 0) > 1 ? m.geometry.clone() : m.geometry, into) });
  }
  const lights: CookedLight[] = [];
  for (const node of visible) {
    const lit = cooker.lights(node.id);
    if (!lit.length) continue;
    // One with no mesh to go with is no piece: its lights stand in the asset.
    const p = pieces.get(pieceOf(node.id) ?? "");
    const into = p?.pivot.clone().invert();
    for (const l of lit) (p?.lights ?? lights).push(into ? { ...l, matrix: into.clone().multiply(l.matrix) } : l);
  }
  // The pieces of the scenes this one places, already in its space.
  for (const p of cooker.placedPieces) if (isShown(doc, doc.nodes[p.node]!)) pieces.set(placedKey.get(p)!, p);
  // In metres, whatever the document's unit; one that says none is cooked as its numbers stand, and said.
  if (doc.units) {
    const k = metresPerUnit(doc);
    if (k !== 1) {
      const scale = new THREE.Matrix4().makeScale(k, k, k);
      for (const m of meshes) {
        transformed(m.geometry, scale);
        m.space?.premultiply(scale);
      }
      // An instance's geometry in metres, and its places so: the scale goes into the geometry, not into each copy.
      const unscale = new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k);
      for (const group of instances) {
        transformed(group.geometry, scale);
        group.matrices = group.matrices.map((m) => scale.clone().multiply(m).multiply(unscale));
      }
      const inMetres = (l: CookedLight) => void l.matrix.premultiply(scale).multiply(unscale);
      lights.forEach(inMetres);
      for (const p of pieces.values()) {
        p.lights.forEach(inMetres);
        for (const m of p.meshes) {
          transformed(m.geometry, scale);
          m.space?.premultiply(scale);
        }
        p.pivot = scale.clone().multiply(p.pivot).multiply(new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k));
      }
    }
  } else problems.push("the asset says no unit (units): cooked as its numbers stand, which the studio reads as inches");
  cooker.dispose(new Set([...meshes, ...[...pieces.values()].flatMap((p) => p.meshes), ...instances].map((m) => m.geometry)));
  // The named ranges of its timeline, moving these meshes (a placed scene's own animation isn't carried).
  const clips = cookClips(doc, [...meshes.map((m) => ({ node: m.node, piece: null })), ...[...pieces.entries()].filter(([key]) => doc.nodes[key]).flatMap(([key, p]) => p.meshes.map((m) => ({ node: m.node, piece: key }))), ...instances.flatMap((i) => (doc.nodes[i.nodes[0]!] ? [{ node: i.nodes[0]!, piece: null }] : []))]);
  const out: CookedAsset = { meshes, pieces: [...pieces.values()], lights, clips, exposed: doc.asset?.objects ? exposedPlaces(doc, host, options.within ?? []) : [], instances, problems: [...problems, ...cooker.problems], graphs: cooker.graphs };
  copiesInMeshes.set(out, visible.reduce((sum, n) => sum + cooker.copiesIn(n.id), 0));
  return out;
}
/** How many packed copies an asset's meshes hold, for the scene that places it to say. */
const copiesInMeshes = new WeakMap<CookedAsset, number>();

/** Copies in their places, those a place mirrors apart: one instanced draw can't turn some of its copies' faces round, so they get a geometry already turned. */
function eachWayRound(geometry: THREE.BufferGeometry, matrices: THREE.Matrix4[]): { geometry: THREE.BufferGeometry; matrices: THREE.Matrix4[] }[] {
  const mirrored = matrices.filter((m) => m.determinant() < 0);
  if (!mirrored.length) return [{ geometry, matrices }];
  const mirror = new THREE.Matrix4().makeScale(-1, 1, 1);
  const upright = matrices.filter((m) => m.determinant() >= 0);
  const turned = { geometry: placed(upright.length ? geometry.clone() : geometry, mirror), matrices: mirrored.map((m) => m.clone().multiply(mirror)) };
  return upright.length ? [{ geometry, matrices: upright }, turned] : [turned];
}

/**
 * A surface with no normals of its own (a primitive with Smooth off, every face its own smoothing group) with flat
 * ones: the studio's views make them from the screen, but a game merging it with other parts, or lighting it with a
 * plain material, had none (a faceted cylinder).
 */
function withNormals(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geometry.getAttribute("normal") || !geometry.getAttribute("position")) return geometry;
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  flat.computeVertexNormals();
  return flat;
}

/** Whether a matrix flattens what it places to nothing along an axis: there is no way back through it. */
function flattens(m: THREE.Matrix4): boolean {
  const { x, y, z } = new THREE.Vector3().setFromMatrixScale(m);
  return !(Math.abs(m.determinant()) > 1e-9 * Math.abs(x * y * z));
}

/** A mesh with its own space, where it has one, taken through the matrix its geometry goes through; without it once flattened. */
export function through(mesh: CookedMesh, by: THREE.Matrix4): CookedMesh {
  if (!mesh.space) return mesh;
  const space = by.clone().multiply(mesh.space);
  return { ...mesh, space: flattens(space) ? undefined : space };
}

/** A mesh's geometry taken, in place, into its object's own space, for a mesh that stands by `space`; as it is without one. */
export const inOwnSpace = ({ geometry, space }: Pick<CookedMesh, "geometry" | "space">): THREE.BufferGeometry => (space ? placed(geometry, space.clone().invert()) : geometry);

/** The meshes merged by material key: what an app draws with one material each. One with a `space` can't be drawn right merged. */
export function byMaterial(meshes: readonly CookedMesh[]): Map<string, THREE.BufferGeometry[]> {
  const out = new Map<string, THREE.BufferGeometry[]>();
  for (const m of meshes) out.set(m.material, [...(out.get(m.material) ?? []), m.geometry]);
  return out;
}

/** A parametric shape's splines; none while its sizes make none. */
function shapeOf(type: string, params: Record<string, unknown>): SplineShape {
  try {
    if (type === "text") return textShape(params);
    if (type === CABLE) return cableShape(params) as unknown as SplineShape;
    return shapeFrom({ type, ...params } as ShapeSettings);
  } catch {
    return { splines: [] };
  }
}

/**
 * A geometry taken through a matrix, its triangles turned back where the matrix mirrors (a node scaled by −1, as Mirror
 * makes): a reflection turns faces inside out, which the views' renderer undoes for an object but a cooked mesh can't.
 */
export function placed(geometry: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  transformed(geometry, m);
  if (m.determinant() < 0) {
    const index = geometry.getIndex();
    if (index) {
      for (let i = 0; i + 2 < index.count; i += 3) {
        const b = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, b);
      }
      index.needsUpdate = true;
    } else
      for (const attribute of Object.values(geometry.attributes)) {
        const a = attribute as THREE.BufferAttribute;
        for (let v = 0; v + 2 < a.count; v += 3)
          for (let c = 0; c < a.itemSize; c++) {
            const t = a.getComponent(v + 1, c);
            a.setComponent(v + 1, c, a.getComponent(v + 2, c));
            a.setComponent(v + 2, c, t);
          }
        a.needsUpdate = true;
      }
  }
  return geometry;
}

/**
 * A geometry taken through a matrix with every attribute turned as its kind asks (Houdini's type info): three's own
 * position, normal and tangent, then those `userData.meanings` names (a graph's, from its attributes' meanings): a point
 * by the whole matrix, a vector by its rotation and scale, a normal by the inverse transpose. Anything else (a value, a
 * colour, a packed tuple such as a motion attribute) is left as it is.
 */
export function transformed(geometry: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  geometry.applyMatrix4(m);
  const meanings = (geometry.userData.meanings ?? {}) as Record<string, string>;
  const linear = new THREE.Matrix3().setFromMatrix4(m);
  const normal = new THREE.Matrix3().getNormalMatrix(m);
  for (const [name, meaning] of Object.entries(meanings)) {
    if (name === "position" || name === "normal" || name === "tangent") continue;
    const a = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (!a || a.itemSize !== 3) continue;
    if (meaning === "point") a.applyMatrix4(m);
    else if (meaning === "vector") a.applyMatrix3(linear);
    else if (meaning === "normal") a.applyNormalMatrix(normal);
    a.needsUpdate = true;
  }
  return geometry;
}

/** One cook of one document: each node's result kept, as Conform's targets and picked paths read others. */
export class AssetCooker {
  readonly problems: string[] = [];
  /** Each graph object's node stats, by the scene node's id (CookedAsset.graphs). */
  readonly graphs: Record<Id, Record<Id, GraphNodeStats>> = {};
  /** The pieces of the scenes it places, in this one's space (cookAsset hands them out with its own). */
  readonly placedPieces: CookedPiece[] = [];
  /** The lights of the scenes it places, by the placing node, in this one's space. */
  readonly #placedLights = new Map<Id, CookedLight[]>();
  #nodes = new Map<Id, CookedMesh[]>();
  #bases = new Map<Id, CookedMesh[]>();
  #parts = new Map<Id, CookPart[]>();
  /** Conform's targets, made once a cook each: their search structure is the costly part (open-formats 0.6.1). */
  #targets = new Map<string, ConformTarget>();
  #busy = new Set<Id>();

  readonly doc: SceneDocument;
  readonly host: CookHost;
  /** The scene files placing this one (CookOptions.within). */
  readonly within: readonly string[];
  /** Graph objects shown at another node than their output (CookOptions.display). */
  readonly display: Record<Id, Id>;

  /** The nodes a World may read (CookOptions.world). */
  readonly world: ReadonlySet<Id> | undefined;

  constructor(doc: SceneDocument, host: CookHost, within: readonly string[] = [], display: Record<Id, Id> = {}, world?: ReadonlySet<Id>) {
    this.world = world;
    this.doc = doc;
    this.host = host;
    this.within = within;
    this.display = display;
  }

  /** Frees what it made, but what is in `keep` (the geometry it handed out). */
  dispose(keep: ReadonlySet<THREE.BufferGeometry> = new Set()) {
    for (const t of this.#targets.values()) t.dispose();
    const all = new Set<THREE.BufferGeometry>();
    for (const list of [...this.#nodes.values(), ...this.#bases.values()]) for (const m of list) all.add(m.geometry);
    for (const parts of this.#parts.values()) for (const p of parts) all.add(p.geometry);
    for (const g of all) if (!keep.has(g)) g.dispose();
  }

  /** A node's result in the asset's space: its base through its stack. Empty for what draws no surface. */
  node(id: Id): CookedMesh[] {
    const done = this.#nodes.get(id);
    if (done) return done;
    if (this.#busy.has(id)) {
      this.problems.push(`${this.doc.nodes[id]?.name ?? id}: reads itself through its stack (a Conform aimed at what it conforms)`);
      return [];
    }
    this.#busy.add(id);
    let out: CookedMesh[] = [];
    try {
      const base = this.doc.nodes[id]?.object ? this.doc.objects[this.doc.nodes[id]!.object!]?.base : undefined;
      // A Max primitive, an Editable Poly or a shape: its stack started and run as the studio's views run it. Anything
      // else (a builder's parts, a graph, a placed scene): its base cooked, the stack run over it.
      out = this.#ownStack(id) ?? this.#stack(id, this.base(id));
    } catch (error) {
      this.problems.push(`${this.doc.nodes[id]?.name ?? id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.#busy.delete(id);
    out = this.#finished(id, out);
    this.#nodes.set(id, out);
    return out;
  }
  #finished(id: Id, out: CookedMesh[]): CookedMesh[] {
    return this.#withOwnSpace(id, out.map((m) => ({ mesh: m, geometry: withNormals(m.geometry) })).map(({ mesh, geometry }) => (geometry === mesh.geometry ? mesh : { ...mesh, geometry })));
  }

  /**
   * What a node lights with, in this document's space: its own light, if it is on, or, once it is cooked, those of the scene it places. A modifier on a
   * placement bends its surfaces, not its lights.
   */
  lights(id: Id): CookedLight[] {
    const node = this.doc.nodes[id];
    const base = node?.object ? baseObjectOf(this.doc, node.object)?.base : undefined;
    if (base?.kind !== "light") return this.#placedLights.get(id) ?? [];
    if (base.params.enabled === false) return [];
    return [{ node: id, name: node!.name, type: lightTypeOf(base.type), params: lightScaled(base.type, base.params, metresPerUnit(this.doc)), matrix: objectSpace(this.doc, id) }];
  }

  readonly #copies = new Map<Id, number>();
  /** The placed scenes whose copies were asked for apart. */
  readonly #setApart = new Set<Id>();
  /** How many packed copies a node's meshes hold, once cooked. */
  copiesIn(id: Id): number {
    return this.#nodes.has(id) ? (this.#copies.get(id) ?? 0) : 0;
  }

  /**
   * A node with its packed copies (a graph's, or those of the scene it places) as instances, at least `min` of a kind, and the rest of it as meshes;
   * null for a node with none, and the reason for one whose copies one geometry can't stand for.
   */
  apart(id: Id, min: number): { meshes: CookedMesh[]; instances: CookedInstances[] } | string | null {
    const node = this.doc.nodes[id]!;
    const base = node.object ? this.doc.objects[node.object]?.base : undefined;
    try {
      if (base?.kind === "scene") {
        const instances: CookedInstances[] = [];
        const meshes = this.#placedScene(id, base, { min, into: instances });
        return { meshes: this.#finished(id, meshes), instances };
      }
      if (base?.kind !== "graph" || this.display[id]) return null;
      const made = this.#graph(id, base.graph, base.graph.output);
      const copies = packedCopies(made);
      if (!copies.some((c) => c.matrices.length >= min)) return null;
      // An InstancedMesh's shader takes that space after the copy's matrix.
      if (readsOwnSpace(this.doc, node.material ?? undefined)) return "its material reads the object's own space";
      const given = copies.find((c) => c.given)?.given;
      if (given) return `each copy has its own "${given}"`;
      const space = objectSpace(this.doc, id);
      const meshes: CookedMesh[] = [];
      const rest = placed(graphThreeGeometry(made, undefined, ["*"], { aids: false, shade: true }), space);
      if (rest.index?.count) meshes.push(...this.#byMaterial(id, rest));
      const instances: CookedInstances[] = [];
      for (const { geometry, materialId, matrices } of copies) {
        const places = matrices.map((m) => m.premultiply(space));
        const three = graphThreeGeometry(geometry, undefined, ["*"], { aids: false, shade: true });
        // Curves alone draw nothing, as in the whole mesh.
        if (!three.index?.count) continue;
        // A copy whose faces have no IDs has the one its place gives it.
        for (const part of this.#byMaterial(id, three, materialId)) {
          const own = withNormals(part.geometry);
          if (places.length < min) meshes.push(...places.map((m) => ({ ...part, geometry: placed(own.clone(), m) })));
          else for (const way of eachWayRound(own, places)) instances.push({ object: node.object!, material: part.material, ...way, nodes: way.matrices.map(() => id) });
        }
      }
      return { meshes: this.#finished(id, meshes), instances };
    } catch (error) {
      this.problems.push(`${node.name}: ${error instanceof Error ? error.message : String(error)}`);
      return { meshes: [], instances: [] };
    }
  }

  /** What a graph object reads of the scene: the app's answers, and the document's own for what the app has none for. */
  #context(id: Id): GraphContext {
    const doc = this.doc;
    const nodeOf = (ref: string) => doc.nodes[ref] ?? Object.values(doc.nodes).find((n) => n.name === ref);
    const baseOf = (n: SceneNode | undefined) => (n?.object ? doc.objects[n.object]?.base : undefined);
    const toWorld = objectSpace(doc, id);
    const toObject = toWorld.clone().invert();
    // A graph of objects is one solid wherever its instances stand: worked out where the first of them does, as the studio draws it.
    const solidAt = () => objectSpace(doc, Object.values(doc.nodes).find((n) => n.object === doc.nodes[id]!.object)!.id);
    const own: GraphContext = {
      contextFor: (ref) => {
        const n = nodeOf(ref);
        return n && baseOf(n)?.kind === "graph" ? this.#context(n.id) : undefined;
      },
      world: (box) => {
        const { key, triangles } = trianglesIn(this.#worldSurfaces(), box, toWorld);
        return { key, triangles: () => triangles };
      },
      guide: (ref) => {
        const n = nodeOf(ref);
        const g = guideFromDoc(doc, n?.id, baseOf(n)?.kind === "helper" ? "point" : "line");
        if (g?.kind !== "point" && g?.kind !== "line") return null;
        const points = (g.kind === "point" ? [g.at] : g.points).map((p) => new THREE.Vector3(...p).applyMatrix4(toObject).toArray());
        return { points, closed: false, key: JSON.stringify(points) };
      },
      mesh: (ref) => {
        const n = nodeOf(ref);
        if (!n?.object) return null;
        // Asked for now, it would wait on this graph for ever.
        if (madeFrom(doc, (o) => o.id === doc.nodes[id]!.object).has(n.id)) return { refused: `${n.name} is made from this graph, so the graph can't be made from it` };
        const surfaces: WorldSurface[] = [...this.node(n.id)];
        const seen = new Map(this.placedPieces.filter((p) => p.node === n.id).map((p) => [placedKey.get(p), p]));
        for (const p of seen.values()) surfaces.push(...p.meshes.map((m) => ({ geometry: m.geometry, matrix: p.pivot })));
        const { key, triangles } = trianglesOf(surfaces, solidAt());
        return triangles.length ? { key, triangles: () => triangles } : null;
      },
    };
    const given = Object.fromEntries(Object.entries(this.host.graphContext?.(doc, id) ?? {}).filter(([, answer]) => answer !== undefined));
    return { ...own, ...given, lookup: graphLookupIn(doc) };
  }

  #surfaces: WorldSurface[] | undefined;
  /** What the graphs' World reads, cooked before them: none of it is made from a graph that reads the scene (`outsideWorld`). */
  #worldSurfaces(): WorldSurface[] {
    if (this.#surfaces) return this.#surfaces;
    const { doc, world } = this;
    const outside = outsideWorld(doc);
    const surfaces: WorldSurface[] = [];
    for (const n of Object.values(doc.nodes)) if (!n.note && !outside.has(n.id) && (world ? world.has(n.id) : isShown(doc, n))) surfaces.push(...this.node(n.id));
    // A placed scene's pieces are apart from its meshes, each in its own space.
    const seen = new Map(this.placedPieces.map((p) => [placedKey.get(p), p]));
    for (const p of seen.values()) if (!outside.has(p.node)) surfaces.push(...p.meshes.map((m) => ({ geometry: m.geometry, matrix: p.pivot })));
    return (this.#surfaces = surfaces);
  }

  readonly #graphsMade = new Map<Id, Geometry | null>();
  /** What a graph object makes, once a cook, its packed copies still packed. */
  #graph(id: Id, graph: Parameters<typeof evaluateGraph>[0], shown: Id | null): Geometry | null {
    const done = this.#graphsMade.get(id);
    if (done !== undefined) return done;
    const made = evaluateGraph(graph, shown, undefined, this.#context(id));
    for (const p of graphSays(made)) this.problems.push(`${this.doc.nodes[id]!.name}: ${p}`);
    this.graphs[id] = made.stats;
    this.#graphsMade.set(id, made.geometry);
    return made.geometry;
  }

  readonly #ownSpace = new Map<string, boolean>();
  /**
   * A node's meshes whose material reads the object's own space, each with that space: vertices in the asset's say nothing
   * of it. Not a placed scene's, which come with their own objects', nor a generator's, made in the asset's space.
   */
  #withOwnSpace(id: Id, meshes: CookedMesh[]): CookedMesh[] {
    const kind = this.#chain(id)[0]?.base.kind;
    if (kind === "scene" || kind === "generator" || kind === "output") return meshes;
    return meshes.map((m) => {
      let reads = this.#ownSpace.get(m.material);
      if (reads === undefined) this.#ownSpace.set(m.material, (reads = readsOwnSpace(this.doc, m.material)));
      return reads ? through({ ...m, space: new THREE.Matrix4() }, objectSpace(this.doc, id)) : m;
    });
  }

  /** A node's base in the asset's space, before its modifiers. */
  base(id: Id): CookedMesh[] {
    const done = this.#bases.get(id);
    if (done) return done;
    const doc = this.doc;
    const node = doc.nodes[id]!;
    const object = node.object ? doc.objects[node.object] : undefined;
    const material = node.material ?? "";
    let out: CookedMesh[] = [];
    const base = object?.base;
    if (base?.kind === "primitive") {
      const exact = maxPrimitive(base.type, base.params);
      // The engine links its own three.js types; at run time there is one three.js.
      const geometry = exact ? (maxPrimitiveGeometry(exact) as unknown as THREE.BufferGeometry) : primitiveGeometry(base.type, base.params);
      out = [{ node: id, material, geometry: placed(geometry, objectSpace(doc, id)) }];
    } else if (base?.kind === "generator") {
      // What has no output node of its own stays with the generator.
      const outputs = new Set(Object.values(doc.nodes).flatMap((n) => (n.parent === id && n.object && doc.objects[n.object]?.base.kind === "output" ? [(doc.objects[n.object]!.base as { key: string }).key] : [])));
      out = this.#generated(id).flatMap((p) => (outputs.has(p.key) ? [] : [{ node: id, material: p.material, geometry: p.geometry }]));
    } else if (base?.kind === "output") {
      const parent = node.parent ? doc.nodes[node.parent] : undefined;
      if (parent?.object && doc.objects[parent.object]?.base.kind === "generator") out = this.#generated(parent.id).flatMap((p) => (p.key === base.key ? [{ node: id, material: p.material, geometry: p.geometry }] : []));
      else this.problems.push(`${node.name}: an output (${base.key}) takes its part from the generator it is linked under, and it is linked under none`);
    } else if (base?.kind === "poly") {
      // An Editable Poly's own mesh (studio.poly, a cage edited by hand): its polygons through the engine, triangulated.
      // Its levels live in the engine's WebAssembly memory: let go once the geometry is out.
      const stack = ModifierStack.fromMesh(meshBytes(base.mesh));
      try {
        out = [{ node: id, material, geometry: placed(stack.geometry() as unknown as THREE.BufferGeometry, objectSpace(doc, id)) }];
      } finally {
        stack.dispose();
      }
    } else if (base?.kind === "scene") {
      out = this.#placedScene(id, base);
    } else if (base?.kind === "graph") {
      const shown = this.display[id] && base.graph.nodes[this.display[id]!] ? this.display[id]! : base.graph.output;
      const made = this.#graph(id, base.graph, shown);
      this.#copies.set(id, packedCount(made));
      // Its modifiers work the normals out again.
      const reworked = doc.objects[node.object!]!.modifiers.some((m) => doc.modifiers[m] && doc.modifiers[m]!.enabled !== false);
      // Every attribute it writes goes to the app (a material reads them), and none of the editor's aids (lines drawn
      // as tubes, loose points as dots).
      const whole = placed(graphThreeGeometry(made && realize(made), undefined, ["*"], { aids: shown !== base.graph.output, shade: !reworked }), objectSpace(doc, id));
      out = this.#byMaterial(id, whole);
    } else if (base && !["helper", "light", "camera"].includes(base.kind)) {
      this.problems.push(`${node.name}: a ${base.kind} isn't cooked yet`);
    }
    this.#bases.set(id, out);
    return out;
  }

  /**
   * A graph's geometry by material ID (Material ID nodes), a mesh for each, with its slot of a Multi/Sub-Object (Max's way: face IDs
   * and a Multi), so a game draws each part with its own material (a growth's film apart from its skin). `given`: the ID of faces with none.
   */
  #byMaterial(id: Id, whole: THREE.BufferGeometry, given = 0): CookedMesh[] {
    const material = this.doc.nodes[id]!.material ?? "";
    const multi = material ? this.doc.materials?.[material] : undefined;
    // As the studio draws a Multi (packages/materials multiFor, Max's way): an ID with no slot of its own wraps round the
    // Multi's slot IDs; a slot with nothing in it is no material.
    const slotOf = (index: number) => {
      if (multi?.type !== "multi") return material;
      const count = Math.max(1, Math.round(Number(multi.params.count ?? 4)));
      const ids = Array.isArray(multi.params.slotIds) ? (multi.params.slotIds as number[]) : Array.from({ length: count }, (_, k) => k + 1);
      const id = ids.includes(index + 1) ? index + 1 : ids[index % ids.length]!;
      return multi.maps[`slot${id}`] ?? "";
    };
    if (whole.groups.length > 1 || (whole.groups[0] && whole.groups[0].materialIndex !== 0)) {
      // Each part only the vertices its faces use (sharing the whole buffer doubled the vertex memory).
      const parts = whole.groups.map((group) => {
        const source = whole.index!.array.subarray(group.start, group.start + group.count);
        const remap = new Map<number, number>();
        const index = new Uint32Array(source.length);
        for (let i = 0; i < source.length; i++) {
          let v = remap.get(source[i]!);
          if (v === undefined) remap.set(source[i]!, (v = remap.size));
          index[i] = v;
        }
        const used = [...remap.keys()];
        const part = new THREE.BufferGeometry();
        part.userData = { ...whole.userData };
        for (const [name, attribute] of Object.entries(whole.attributes)) {
          const size = attribute.itemSize;
          const from = attribute.array as ArrayLike<number>;
          const to = new (from.constructor as Float32ArrayConstructor)(used.length * size);
          used.forEach((v, k) => {
            for (let c = 0; c < size; c++) to[k * size + c] = from[v * size + c]!;
          });
          part.setAttribute(name, new THREE.BufferAttribute(to, size, attribute.normalized));
        }
        part.setIndex(new THREE.BufferAttribute(index, 1));
        return { node: id, material: slotOf(group.materialIndex ?? 0), geometry: part };
      });
      whole.dispose();
      return parts;
    }
    return [{ node: id, material: slotOf(whole.groups[0]?.materialIndex ?? given), geometry: whole }];
  }

  /**
   * A scene another node places (an instance of it): cooked by itself (its own unit, its own exposed values, and what was changed of the objects it exposes), then set
   * where the node stands, in this scene's unit. Its pieces stay pieces, named under the node (`fridge left/drawer0`).
   */
  #placedScene(id: Id, { file, values, changes }: { file: string; values?: Record<string, Value>; changes?: ObjectChanges }, packed?: { min: number; into: CookedInstances[] }): CookedMesh[] {
    const node = this.doc.nodes[id]!;
    if (this.within.includes(file)) {
      this.problems.push(`${node.name}: places ${file}, which places what places it (${[...this.within, file].join(" → ")})`);
      return [];
    }
    const placedDoc = this.host.sceneOf?.(file) ?? null;
    if (!placedDoc) {
      this.problems.push(`${node.name}: no scene ${file} here`);
      return [];
    }
    // Its packed copies alone: its Instance clones are meshes in a placed scene.
    const inner = cookAsset(placedDoc, this.host, { values, changes, within: [...this.within, file], ...(packed && { instances: { min: packed.min, clones: false } }) });
    this.#copies.set(id, copiesInMeshes.get(inner) ?? 0);
    // Once, for a scene cooked both apart and whole (one that another node conforms to).
    if (packed) this.#setApart.add(id);
    for (const line of inner.problems.map((p) => `${node.name} (${file}): ${p}`)) if (!this.#setApart.has(id) || !this.problems.includes(line)) this.problems.push(line);
    // The placed scene comes in metres: into this one's unit, then where the node stands (its turn and its pivot's offset;
    // the placed scene's axes are three's, as this one's are).
    // A scene that says no unit is read as inches, as the studio draws it.
    const toUnits = 1 / metresPerUnit(this.doc);
    const scale = new THREE.Matrix4().makeScale(toUnits, toUnits, toUnits);
    const at = objectSpace(this.doc, id).multiply(MAX_TO_THREE.clone().invert()).multiply(scale);
    const metres = new THREE.Matrix4().makeScale(1 / toUnits, 1 / toUnits, 1 / toUnits);
    const carried = (lights: CookedLight[], by: THREE.Matrix4): CookedLight[] =>
      lights.flatMap((l) => (lightsWherePlaced(l.type, l.params) ? [{ ...l, node: id, scene: l.scene ?? file, inside: l.inside === undefined ? l.node : `${l.node}/${l.inside}`, matrix: by.clone().multiply(l.matrix).multiply(metres) }] : []));
    this.#placedLights.set(id, carried(inner.lights, at));
    // A piece of a scene placed in there keeps its mesh's node of that scene: what stands in this one is the node placing it.
    const flagged = (m: CookedMesh, owner: Id) => {
      const render = flagsOff(flagsWithin(renderedAs(placedDoc, owner), m.render));
      return render && { render };
    };
    for (const p of inner.pieces) {
      const piece: CookedPiece = {
        node: id,
        name: `${node.name}/${p.name}`,
        pivot: at.clone().multiply(p.pivot).multiply(metres),
        meshes: p.meshes.map((m) => ({ ...through(m, scale), ...flagged(m, m.scene ? p.node : m.node), scene: m.scene ?? file, geometry: transformed(m.geometry, scale) })),
        lights: carried(p.lights, scale),
      };
      // Kept apart by the inner piece's node, not its name: two drawers may both be called "drawer".
      placedKey.set(piece, `${id}/${placedKey.get(p) ?? p.node}`);
      this.placedPieces.push(piece);
    }
    for (const g of inner.instances)
      for (const way of eachWayRound(g.geometry, g.matrices.map((m) => m.clone().premultiply(at)))) packed!.into.push({ ...g, ...way, scene: g.scene ?? file, nodes: way.matrices.map(() => id) });
    return inner.meshes.map((m) => ({ ...through(m, at), ...flagged(m, m.node), scene: m.scene ?? file, node: id, geometry: placed(m.geometry, at) }));
  }

  /** What a generator node's app makes, once per cook. */
  #generated(id: Id): CookPart[] {
    const done = this.#parts.get(id);
    if (done) return done;
    const node = this.doc.nodes[id];
    const base = node?.object ? this.doc.objects[node.object]?.base : undefined;
    let parts: CookPart[] = [];
    if (base?.kind === "generator") {
      const specs = this.host.guidesOf(base.type);
      if (!specs) this.problems.push(`${node!.name}: no generator ${base.type} here`);
      else {
        const guides: Record<string, Guide> = {};
        for (const spec of specs) {
          const g = guideFromDoc(this.doc, base.guides[spec.key], spec.kind);
          if (g) guides[spec.key] = g;
        }
        parts = this.host.cookParts({ type: base.type, seed: base.seed, params: base.params, guides }) ?? [];
      }
    }
    this.#parts.set(id, parts);
    return parts;
  }

  /** A spline or shape node's stack (an Edit Spline, an Extrude) in its object space: the engine's stack of lines. */
  /** Shapes being made now: a pick that comes back round to one of them is left out, not followed for ever. */
  readonly #shaping = new Set<Id>();
  #shapeStack(id: Id): ModifierStack | null {
    if (this.#shaping.has(id)) return null;
    this.#shaping.add(id);
    try {
      return this.#shapeStackOf(id);
    } finally {
      this.#shaping.delete(id);
    }
  }
  #shapeStackOf(id: Id): ModifierStack | null {
    // A Reference runs its source's stack and then its own, as the views run it (a shape picked
    // from a Reference showed in the views and was dropped here).
    const chain: SceneObject[] = [];
    let object = this.doc.nodes[id]?.object ? this.doc.objects[this.doc.nodes[id]!.object!] : undefined;
    for (let k = 0; object && k < 64; k++) {
      chain.unshift(object);
      object = object.base.kind === "reference" ? this.doc.objects[object.base.object] : undefined;
    }
    const base = chain[0]?.base;
    const shape = base?.kind === "spline" ? (base.shape as unknown as SplineShape) : base?.kind === "shape" ? shapeOf(base.type, base.params) : null;
    if (!shape) return null;
    const stack = ModifierStack.fromShape(shape);
    // Its own modifiers' picks resolved, as the views resolve them.
    for (const owner of chain)
      for (const record of owner.modifiers.map((m) => this.doc.modifiers[m]))
        if (record) stack.push(toModifier(withPickedShapes(recordFor(owner, record), (picked, name) => this.#pickedShape(id, record.type, picked, name))), record.enabled !== false);
    return stack;
  }

  /** A picked spline's shape as its stack leaves it, in the space its modifier takes it in (picks.ts). */
  #pickedShape(owner: Id, type: string, picked: Id, name: string): SplineShape | null {
    const stack = this.#shapeStack(picked);
    if (!stack) return null;
    let shape: SplineShape | null;
    try {
      shape = stack.shape() as SplineShape | null;
    } finally {
      stack.dispose();
    }
    if (!shape) return null;
    return inStackSpace(type, name) ? transformShape(shape, objectSpace(this.doc, owner).invert().multiply(objectSpace(this.doc, picked))) : shape;
  }

  /**
   * The stack an object's base starts, as the studio's views start it: a Max primitive from its polygons
   * (`fromPrimitive`), an Editable Poly from its mesh, a spline or shape from its splines. Null for what the cooker
   * makes otherwise (a primitive Max doesn't have, a builder's parts, a graph, a placed scene).
   */
  #baseStack(id: Id): ModifierStack | null {
    // A Reference starts from the base its chain ends in (its master's), as the views start it.
    const object = this.#chain(id)[0];
    const base = object?.base;
    if (base?.kind === "poly") {
      const stack = ModifierStack.fromMesh(meshBytes(base.mesh));
      // What the Editable Poly has picked, which the modifiers above act on, as the views pass it (`poly_select`'s
      // `keep` writes it).
      const selection = selectionSpec(base.mesh.selection);
      if (selection) stack.setBaseSelection(selection as never);
      return stack;
    }
    if (base?.kind === "spline") return ModifierStack.fromShape(base.shape as unknown as SplineShape);
    // A cable is its tube, or its line where its own stack takes one.
    if (base?.kind === "shape" && base.type === CABLE) return cableStack(base.params, takesLine(object!.modifiers.flatMap((m) => this.doc.modifiers[m] ?? [])));
    if (base?.kind === "shape") return ModifierStack.fromShape(shapeOf(base.type, base.params));
    if (base?.kind === "primitive") {
      const exact = maxPrimitive(base.type, base.params);
      if (exact) return ModifierStack.fromPrimitive(exact);
    }
    const read = base?.kind === "import" ? this.host.importedBase?.(base.source, base.index) : null;
    return read ? ModifierStack.fromMesh(read) : null;
  }

  /**
   * An object's base and its stack run as the studio runs them, so what a game cooks is what the views draw: an Edit
   * Poly's steps on the polygons they were recorded on, a Boolean on a shape given
   * its operands, a union of round primitives from their polygons (a Boolean on a
   * shape cooked without its cut, and a union of cylinders to another mesh than the studio's). A Boolean's operands
   * as `#operand` makes them; Conform's targets cooked in the asset's space and taken into the object's. None for an
   * object `#baseStack` doesn't start; nothing for a shape whose stack ends in lines.
   */
  #ownStack(id: Id): CookedMesh[] | null {
    const node = this.doc.nodes[id]!;
    return (
      this.#withOwnStack(id, (stack) => {
        // A shape whose stack ends in lines draws no surface.
        if (stack.shape()) return [];
        const geometry = stack.geometry() as unknown as THREE.BufferGeometry;
        return [{ node: id, material: node.material ?? "", geometry: placed(geometry, objectSpace(this.doc, id)) }];
      }) ?? null
    );
  }

  /**
   * A node's object and, for a Reference, the objects its chain runs through, the base's first: a Reference runs its
   * source's stack and then its own (Max's Reference clones: a mouse whose shell, base and
   * buttons are References of a hidden Editable Poly cooked to nothing before).
   */
  #chain(id: Id): SceneObject[] {
    const chain: SceneObject[] = [];
    let object = this.doc.nodes[id]?.object ? this.doc.objects[this.doc.nodes[id]!.object!] : undefined;
    for (let k = 0; object && k < 64; k++) {
      chain.unshift(object);
      object = object.base.kind === "reference" ? this.doc.objects[object.base.object] : undefined;
    }
    return chain;
  }

  /** An object's own stack run (`#ownStack`), handed to `use` and freed after; undefined where `#baseStack` starts none. */
  #withOwnStack<T>(id: Id, use: (stack: ModifierStack) => T): T | undefined {
    const doc = this.doc;
    const chain = this.#chain(id);
    const stack = chain.length ? this.#baseStack(id) : null;
    if (!chain.length || !stack) return undefined;
    const into = objectSpace(doc, id).clone().invert().elements;
    try {
      // Every object's modifiers down the chain, each read against the object that holds it.
      const records = chain.flatMap((owner) => owner.modifiers.map((m) => doc.modifiers[m]).filter((m): m is ModifierRecord => !!m && m.enabled !== false).map((record) => ({ owner, record })));
      records.forEach(({ owner: object, record }, index) => {
        const m = toModifier(withPickedShapes(recordFor(object, record), (picked, name) => this.#pickedShape(id, record.type, picked, name))) as Modifier & { targets?: Id[]; before?: Id[] };
        // Where each Conform target stood before its own stack, as #stack names them.
        const before = m.before;
        if (before) m.before = before.map((t) => `${t}:base`);
        stack.push(m as Modifier, true);
        if (record.type === "boolean")
          for (const operand of operandNodesOf(record)) {
            const made = this.#operand(operand);
            stack.setOperand(index, operand, made.bytes, made.space ? new THREE.Matrix4().fromArray(into).multiply(made.space).elements : into);
          }
        for (const t of m.targets ?? []) stack.setConformTarget(index, t, this.#target(t, () => this.node(t)), into);
        for (const t of before ?? []) stack.setConformTarget(index, `${t}:base`, this.#target(`${t}:base`, () => this.base(t)), into);
      });
      return use(stack);
    } finally {
      stack.dispose();
    }
  }

  /** A Conform target, made once per cook and kept for every stack laid on it. */
  #target(key: string, meshes: () => CookedMesh[]): ConformTarget {
    let t = this.#targets.get(key);
    if (!t) this.#targets.set(key, (t = new ConformTarget(merged(meshes()) as never)));
    return t;
  }

  readonly #operandMeshes = new Map<Id, { bytes: Uint8Array; space?: THREE.Matrix4 }>();
  /**
   * A Boolean operand's mesh as the engine reads one, made as the studio makes it (sceneView.ts, #setOperands): an
   * object with a stack of its own hands over that stack's polygons, in its object space (`space`, its place in the
   * asset); anything else (a builder's output, a generator, a graph, a placed scene) its cooked mesh, in the asset's
   * space. From the triangles alone, a union of cylinders cooked to other triangles than the studio drew.
   */
  #operand(operand: Id): { bytes: Uint8Array; space?: THREE.Matrix4 } {
    const known = this.#operandMeshes.get(operand);
    if (known) return known;
    let made: { bytes: Uint8Array; space?: THREE.Matrix4 } | undefined = this.#withOwnStack(operand, (stack) => (stack.shape() ? undefined : { bytes: stack.toBytes(), space: objectSpace(this.doc, operand).clone() }));
    if (!made) {
      const parts = this.node(operand);
      const geometry = parts.length === 1 ? parts[0]!.geometry : merged(parts);
      const stack = ModifierStack.fromGeometry(geometry as never);
      try {
        made = { bytes: stack.toBytes() };
      } finally {
        stack.dispose();
      }
    }
    this.#operandMeshes.set(operand, made);
    return made;
  }

  /**
   * A node's modifiers on its base, in its Max object space: the base is taken into it, the stack runs, and the result
   * comes back (by hand, not through three-modifiers' `frame`, which refuses a node that mirrors). Conform's targets
   * and a Boolean's operands are other nodes' results, in the asset's space.
   */
  #stack(id: Id, base: CookedMesh[]): CookedMesh[] {
    const doc = this.doc;
    const object = doc.nodes[id]?.object ? doc.objects[doc.nodes[id]!.object!] : undefined;
    const records = (object?.modifiers ?? []).map((m) => doc.modifiers[m]).filter((m): m is ModifierRecord => !!m && m.enabled !== false);
    // Nothing to run: the base itself (geometry is shared, never changed in place: a stack makes new geometry).
    if (!records.length || !base.length) return base;
    const space = objectSpace(doc, id);
    const into = space.clone().invert();
    const operands: Record<string, unknown> = {};
    const target = (key: string, meshes: () => CookedMesh[]) => ({ target: this.#target(key, meshes), matrix: into });
    const modifiers = records.map((record) => {
      const resolved = withPickedShapes(recordFor(object, record), (picked, name) => this.#pickedShape(id, record.type, picked, name));
      const m = toModifier(resolved) as Modifier & { targets?: Id[]; before?: Id[] };
      if (record.type === "boolean") for (const operand of operandNodesOf(record)) operands[operand] ??= { geometry: merged(this.node(operand)), matrix: into };
      // Conform's targets, and where they stood before their own stacks (`before`, rigid parts keeping their gap).
      for (const t of m.targets ?? []) operands[t] ??= target(t, () => this.node(t));
      if (m.before) {
        m.before = m.before.map((t) => `${t}:base`);
        for (const key of m.before) operands[key] ??= target(key, () => this.base(key.slice(0, -":base".length)));
      }
      return m as Modifier;
    });
    const run = (geometry: THREE.BufferGeometry) => {
      const local = placed(geometry, into);
      const out = applyModifiers(local as never, modifiers, { ...(object?.base.kind === "graph" && { smoothing: GRAPH_SMOOTHING }), ...(Object.keys(operands).length && { operands: operands as never }) }) as unknown as THREE.BufferGeometry;
      // What each attribute is (a graph's points, vectors and normals): the stack makes new geometry without it, and the
      // way back to the asset's space and metres must turn them with the positions.
      if (geometry.userData.meanings) out.userData.meanings = geometry.userData.meanings;
      local.dispose();
      return placed(out, space);
    };
    // A Conform lays each part by itself: its Step cuts a piece finer by that piece's longest edge, and its Facing keeps
    // a piece's own front (decals, laid one by one). Such a stack runs part by part.
    if (base.length === 1 || records.some((r) => r.type === "conform")) return base.map((m) => ({ ...m, geometry: run(m.geometry.clone()) }));
    // Many parts (a builder's output): one stack over all of them, as Max runs one over one mesh, so a Bend or an FFD
    // deforms the output whole, then each part back with its own material (parts.ts).
    const parts = mergeParts(base.map((m) => m.geometry));
    const meanings = Object.assign({}, ...base.map((m) => m.geometry.userData.meanings ?? {}));
    if (Object.keys(meanings).length) parts.userData.meanings = meanings;
    const whole = run(parts);
    const split = splitParts(whole, base.length);
    if (whole.userData.meanings) for (const g of split) g.userData.meanings = whole.userData.meanings;
    whole.dispose();
    return base.map((m, k) => ({ ...m, geometry: split[k]! }));
  }
}

/** Several meshes as one geometry, positions only: what a Conform target needs. */
function merged(meshes: CookedMesh[]): THREE.BufferGeometry {
  let n = 0;
  const soups = meshes.map((m) => {
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
    n += g.getAttribute("position").count;
    return g.getAttribute("position");
  });
  const out = new Float32Array(n * 3);
  let o = 0;
  for (const p of soups)
    for (let i = 0; i < p.count; i++) {
      out[o++] = p.getX(i);
      out[o++] = p.getY(i);
      out[o++] = p.getZ(i);
    }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(out, 3));
}
