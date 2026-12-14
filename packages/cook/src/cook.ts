// An asset's scene document cooked to geometry, as the studio draws it: each node's base (a Max primitive, or what an
// app's generator makes for it), its modifier stack run in its own Max object space, everything in the asset's space
// (three's axes, metres). No editor, no DOM: it runs in a browser or in Node, synchronously once three-modifiers'
// engine is loaded (`await loadModifiers()` first).
//
// What it hands back is geometry by node and material key, and the nodes marked as pieces apart, each with its pivot.
// What the app does with them (its materials, what moves a piece, its own data under `extensions`) is the app's.
import { toBytes } from "@3js-studio/poly";
import { type Id, isShown, metresPerUnit, type ModifierRecord, type SceneDocument, type SceneNode, type SceneObject, type Value, write } from "@3js-studio/scene";
import { applyModifiers, ConformTarget, type Modifier, ModifierStack, primitiveGeometry as maxPrimitiveGeometry, shapeFrom, type ShapeSettings, type SplineShape } from "@open-formats/three-modifiers";
import * as THREE from "three";

import { type Guide, guideFromDoc, type GuideSpec } from "./guides.ts";
import { operandNodesOf, recordFor, selectionSpec, toModifier } from "./modifiers.ts";
import { mergeParts, splitParts } from "./parts.ts";
import { inStackSpace, transformShape, withPickedShapes } from "./picks.ts";
import { maxPrimitive, primitiveGeometry } from "./primitives.ts";
import { evaluateGraph, type GraphContext, graphLookupIn, type GraphNodeStats, graphThreeGeometry } from "./graph.ts";
import { realize } from "@open-formats/geo";
import { unknownSettings } from "./settings.ts";
import { textShape } from "./text.ts";
import { MAX_TO_THREE, nodeWorld, objectSpace } from "./space.ts";
import { type CookedClip, cookClips } from "./clips.ts";
import { type CookedInstances, instanceGroups } from "./instances.ts";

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
   * cooks), from the app: the app's own scene (a game's room), not the studio's. Left out, a graph reading the scene says it stands in
   * no world. Object Merge is the cooker's own.
   */
  graphContext?(doc: SceneDocument, node: Id): GraphContext;
}

export interface CookedMesh {
  node: Id;
  material: string;
  geometry: THREE.BufferGeometry;
}

/** A node marked as a piece, cooked apart: its meshes in its own space, and where that stands in the asset. */
export interface CookedPiece {
  node: Id;
  name: string;
  pivot: THREE.Matrix4;
  meshes: CookedMesh[];
}

/**
 * What a cook hands out: geometry the app now owns (to draw, keep and dispose), none of it copied; the cooker freed the
 * rest. Two outputs of one key share a geometry.
 */
export interface CookedAsset {
  meshes: CookedMesh[];
  pieces: CookedPiece[];
  /**
   * The scene's named ranges (`animation.clips`) as three.js clips, with their keyed numbers and named times. Each
   * moves nodes by their change from where they were cooked: hold a node's meshes in an object named by its id.
   */
  clips: CookedClip[];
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
  /** Values for the asset's exposed settings, by key (`doc.asset.exposed`); others keep the document's. */
  values?: Record<string, Value>;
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
   * with `true`), come out in `instances` (one geometry, each node's place) instead of one mesh each, cooked once. Off by
   * default: an app that doesn't ask gets every node as a mesh, as before. See instances.ts for what is never grouped.
   */
  instances?: boolean | { min?: number };
}

/**
 * The document with its exposed settings set: a copy, the document itself untouched. A setting whose path no longer
 * names anything (the modifier it set was deleted) is skipped and said in `problems`, not fatal to the cook.
 */
export function withValues(doc: SceneDocument, values: Record<string, Value> | undefined, problems: string[] = []): SceneDocument {
  if (!values || !doc.asset) return doc;
  const copy = structuredClone(doc);
  for (const e of doc.asset.exposed) {
    if (!(e.key in values)) continue;
    try {
      write(copy, e.path, values[e.key]!);
    } catch (error) {
      problems.push(`the exposed setting ${e.key} sets ${e.path}, which isn't there: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return copy;
}

/** Each placed piece's key among the pieces: the placing node and the piece's own node inside the placed scene. */
const placedKey = new WeakMap<CookedPiece, string>();

/** Cooks an asset's document: every shown node's geometry, and its pieces apart, in metres. */
export function cookAsset(source: SceneDocument, host: CookHost, options: CookOptions = {}): CookedAsset {
  const problems: string[] = [];
  const doc = withValues(source, options.values, problems);
  problems.push(...unknownSettings(doc));
  const cooker = new AssetCooker(doc, host, options.within ?? [], options.display ?? {});
  const pieceOf = (id: Id): Id | null => {
    for (let n: SceneNode | undefined = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) if (n.piece) return n.id;
    return null;
  };
  // Every node cooked first, as Conform reads other nodes' results in the asset's space; then the pieces' geometry is
  // taken into their own space, in place. Nothing is copied but a geometry two nodes share, which a piece moves.
  // A note's marks (on the Notes layer) are the studio's notes, never the asset, whatever modifier one carries.
  const visible = Object.values(doc.nodes).filter((n) => isShown(doc, n) && !n.note);
  const groups = options.instances ? instanceGroups(doc, visible, pieceOf, Math.max(2, (typeof options.instances === "object" && options.instances.min) || 2), (id) => objectSpace(doc, id)) : new Map<string, Id[]>();
  const grouped = new Set([...groups.values()].flat());
  const shown = visible.filter((n) => !grouped.has(n.id)).map((n) => ({ node: n, cooked: cooker.node(n.id) }));
  // Each group cooked once, at its first node, and taken back into the object's own space.
  const instances: CookedInstances[] = [];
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
    if (!p) pieces.set(piece, (p = { node: piece, name: doc.nodes[piece]!.name, pivot: nodeWorld(doc, piece), meshes: [] }));
    const into = p.pivot.clone().invert();
    for (const m of cooked) p.meshes.push({ ...m, geometry: placed((uses.get(m.geometry) ?? 0) > 1 ? m.geometry.clone() : m.geometry, into) });
  }
  // The pieces of the scenes this one places, already in its space.
  for (const p of cooker.placedPieces) pieces.set(placedKey.get(p)!, p);
  // In metres, whatever the document's unit; one that says none is cooked as its numbers stand, and said.
  if (doc.units) {
    const k = metresPerUnit(doc);
    if (k !== 1) {
      const scale = new THREE.Matrix4().makeScale(k, k, k);
      for (const m of meshes) transformed(m.geometry, scale);
      // An instance's geometry in metres, and its places so: the scale goes into the geometry, not into each copy.
      const unscale = new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k);
      for (const group of instances) {
        transformed(group.geometry, scale);
        group.matrices = group.matrices.map((m) => scale.clone().multiply(m).multiply(unscale));
      }
      for (const p of pieces.values()) {
        for (const m of p.meshes) transformed(m.geometry, scale);
        p.pivot = scale.clone().multiply(p.pivot).multiply(new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k));
      }
    }
  } else problems.push("the asset says no unit (units): cooked as its numbers stand, which the studio reads as inches");
  cooker.dispose(new Set([...meshes, ...[...pieces.values()].flatMap((p) => p.meshes), ...instances].map((m) => m.geometry)));
  // The named ranges of its timeline, moving these meshes (a placed scene's own animation isn't carried).
  const clips = cookClips(doc, [...meshes.map((m) => ({ node: m.node, piece: null })), ...[...pieces.entries()].filter(([key]) => doc.nodes[key]).flatMap(([key, p]) => p.meshes.map((m) => ({ node: m.node, piece: key })))]);
  return { meshes, pieces: [...pieces.values()], clips, instances, problems: [...problems, ...cooker.problems], graphs: cooker.graphs };
}

/** The meshes merged by material key: what an app draws with one material each. */
export function byMaterial(meshes: readonly CookedMesh[]): Map<string, THREE.BufferGeometry[]> {
  const out = new Map<string, THREE.BufferGeometry[]>();
  for (const m of meshes) out.set(m.material, [...(out.get(m.material) ?? []), m.geometry]);
  return out;
}

/** A parametric shape's splines; none while its sizes make none. */
function shapeOf(type: string, params: Record<string, unknown>): SplineShape {
  try {
    if (type === "text") return textShape(params);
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

  constructor(doc: SceneDocument, host: CookHost, within: readonly string[] = [], display: Record<Id, Id> = {}) {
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
    // A surface with no normals of its own (a primitive with Smooth off, every face its own smoothing group) gets flat
    // ones: the studio's views make them from the screen, but a game merging it with other parts, or lighting it with a
    // plain material, had none (a faceted cylinder).
    out = out.map((m) => {
      if (m.geometry.getAttribute("normal") || !m.geometry.getAttribute("position")) return m;
      const flat = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
      flat.computeVertexNormals();
      return flat === m.geometry ? m : { ...m, geometry: flat };
    });
    this.#nodes.set(id, out);
    return out;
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
      const stack = ModifierStack.fromMesh(toBytes(base.mesh));
      try {
        out = [{ node: id, material, geometry: placed(stack.geometry() as unknown as THREE.BufferGeometry, objectSpace(doc, id)) }];
      } finally {
        stack.dispose();
      }
    } else if (base?.kind === "scene") {
      out = this.#placedScene(id, base.file, base.values);
    } else if (base?.kind === "graph") {
      const shown = this.display[id] && base.graph.nodes[this.display[id]!] ? this.display[id]! : base.graph.output;
      const made = evaluateGraph(base.graph, shown, undefined, { ...this.host.graphContext?.(doc, id), lookup: graphLookupIn(doc) });
      for (const p of made.problems) this.problems.push(`${node.name}: ${p}`);
      this.graphs[id] = made.stats;
      // Every attribute it writes goes to the app (a material reads them), and none of the editor's aids (lines drawn
      // as tubes, loose points as dots).
      const whole = placed(graphThreeGeometry(made.geometry && realize(made.geometry), undefined, ["*"], { aids: shown !== base.graph.output }), objectSpace(doc, id));
      // By material ID (Material ID nodes), a mesh for each, with its slot of a Multi/Sub-Object (Max's way: face IDs
      // and a Multi), so a game draws each part with its own material (a growth's film apart from its skin).
      const multi = material ? doc.materials?.[material] : undefined;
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
        out = whole.groups.map((group) => {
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
      } else out = [{ node: id, material: slotOf(0), geometry: whole }];
    } else if (base && !["helper", "light", "camera"].includes(base.kind)) {
      this.problems.push(`${node.name}: a ${base.kind} isn't cooked yet`);
    }
    this.#bases.set(id, out);
    return out;
  }

  /**
   * A scene another node places (an instance of it): cooked by itself (its own unit, its own exposed values), then set
   * where the node stands, in this scene's unit. Its pieces stay pieces, named under the node (`fridge left/drawer0`).
   */
  #placedScene(id: Id, file: string, values: Record<string, Value> | undefined): CookedMesh[] {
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
    const inner = cookAsset(placedDoc, this.host, { values, within: [...this.within, file] });
    for (const p of inner.problems) this.problems.push(`${node.name} (${file}): ${p}`);
    // The placed scene comes in metres: into this one's unit, then where the node stands (its turn and its pivot's offset;
    // the placed scene's axes are three's, as this one's are).
    // A scene that says no unit is read as inches, as the studio draws it.
    const toUnits = 1 / metresPerUnit(this.doc);
    const scale = new THREE.Matrix4().makeScale(toUnits, toUnits, toUnits);
    const at = objectSpace(this.doc, id).multiply(MAX_TO_THREE.clone().invert()).multiply(scale);
    for (const p of inner.pieces) {
      const piece: CookedPiece = {
        node: id,
        name: `${node.name}/${p.name}`,
        pivot: at.clone().multiply(p.pivot).multiply(new THREE.Matrix4().makeScale(1 / toUnits, 1 / toUnits, 1 / toUnits)),
        meshes: p.meshes.map((m) => ({ ...m, geometry: transformed(m.geometry, scale) })),
      };
      // Kept apart by the inner piece's node, not its name: two drawers may both be called "drawer".
      placedKey.set(piece, `${id}/${placedKey.get(p) ?? p.node}`);
      this.placedPieces.push(piece);
    }
    return inner.meshes.map((m) => ({ ...m, node: id, geometry: placed(m.geometry, at) }));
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
    // A Reference runs its source's stack and then its own, as the views run it (a review, 2026-12-07: a shape picked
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
      const stack = ModifierStack.fromMesh(toBytes(base.mesh));
      // What the Editable Poly has picked, which the modifiers above act on, as the views pass it (`poly_select`'s
      // `keep` writes it).
      const selection = selectionSpec(base.mesh.selection);
      if (selection) stack.setBaseSelection(selection as never);
      return stack;
    }
    if (base?.kind === "spline") return ModifierStack.fromShape(base.shape as unknown as SplineShape);
    if (base?.kind === "shape") return ModifierStack.fromShape(shapeOf(base.type, base.params));
    if (base?.kind === "primitive") {
      const exact = maxPrimitive(base.type, base.params);
      if (exact) return ModifierStack.fromPrimitive(exact);
    }
    return null;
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
   * space. From the triangles alone, a union of cylinders cooked to other triangles than the studio drew (a review,
   * 2026-12-07).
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
      const out = applyModifiers(local as never, modifiers, Object.keys(operands).length ? { operands: operands as never } : {}) as unknown as THREE.BufferGeometry;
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
