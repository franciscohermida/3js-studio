// Instances out of the cooker as instances (CookOptions.instances): nodes that share an object (Edit > Clone's
// Instance) and a material are cooked once, and handed out as one geometry in the object's own space with each node's
// place, what three's InstancedMesh draws in one call. A scene of many copies (a library of shelves and books, a street
// of lamps) then costs one cook and one geometry per kind, not one per copy (2026-12-07, after a test scene of 1,000 shelves).
//
// Only nodes whose geometry doesn't depend on where they stand are grouped: a stack that reads other objects (a
// Boolean's operands, a Conform's targets, a picked path or spline) runs in each node's place, as do a generator, a
// graph (it reads the world), a placed scene and a piece. So is one whose material reads the object's own space, which an
// InstancedMesh's shader takes after the copy's matrix (CookedMesh.space). A mirrored node (its place turns faces over) and one moved by
// the timeline (a clip moves each node) are left as meshes too.
//
// A graph's packed copies (Copy to Points' Pack and Instance) come out so as well: a tree's 20,000 tufts are one tuft and 20,000 places, not nine
// million triangles. Each is right as the whole mesh is: a mirrored copy is apart, on a geometry turned round for it, and a copy of several materials
// is an entry for each. What they can't be right in (`stayMeshes`) leaves them a mesh as before, and `problems` says so.
import { type Geometry, packedMatrix } from "@open-formats/geo";
import { type Id, type ModifierRecord, readsOwnSpace, type SceneDocument, type SceneNode } from "@3js-studio/scene";
import * as THREE from "three";

/** One geometry, and where each of its copies stands. */
export interface CookedInstances {
  /** The object the copies share, or the graph that made them. */
  object: Id;
  /** The material key, as a mesh's. */
  material: string;
  /**
   * In the object's own space as Max has it (Z up, its pivot offset applied), metres: the matrices take it into the
   * asset (three's axes). An app using the geometry alone (a collider, a preview) turns it with them, or by Max's
   * Z up to three's Y up.
   */
  geometry: THREE.BufferGeometry;
  /** The nodes drawn, and each one's place in the asset (metres), for an InstancedMesh's `setMatrixAt`. A graph's copies are all its one node's. */
  nodes: Id[];
  matrices: THREE.Matrix4[];
  /** For a graph's copies in a placed scene: the file of the scene, at any depth, whose document has `object` and `material`, as a mesh's. */
  scene?: string;
}

/** What a graph packed: one geometry, its places in the graph's space, and the material ID of a copy whose faces have none. */
export interface PackedCopies {
  /** Drawn without what is packed in it, which has entries of its own. */
  geometry: Geometry;
  materialId: number;
  matrices: THREE.Matrix4[];
  /** An attribute the copies were given one by one, which goes onto their faces and one shared geometry can't hold; null for none. */
  given: string | null;
}
const PACKED = 3;
const packs = (g: Geometry): boolean => g.primKind.includes(PACKED);

/**
 * A graph's packed copies, nested packing flattened, as `realize` would make them. A Material ID given to the copies is each copy's own, so copies of
 * one geometry with two IDs are two entries.
 */
export function packedCopies(g: Geometry | null): PackedCopies[] {
  if (!g || !packs(g)) return [];
  /** Whether a geometry has an attribute on its faces, or on what it packs, which one given to its copies doesn't replace. */
  const has = (geo: Geometry, name: string): boolean => !!geo.get("primitive", name) || (packs(geo) && geo.packed.some((p) => !!p && has(p, name)));
  const groups = new Map<Geometry, Map<number, PackedCopies>>();
  const walk = (geo: Geometry, at: THREE.Matrix4 | null, inherited: number, lost: string | null) => {
    const instance = geo.get("primitive", "instance");
    if (!instance) return;
    const ids = geo.get("primitive", "material");
    const values = [...geo.attributes.primitive].filter(([name, a]) => !["instance", "transform", "material"].includes(name) && !a.group && !a.anonymous && a.storage !== "string").map(([name]) => name);
    const of = new Map<Geometry, { ids: boolean; given: string | null }>();
    for (let q = 0; q < geo.primitiveCount; q++) {
      if (geo.primKind[q] !== PACKED) continue;
      const source = geo.packed[instance.data[q]!];
      if (!source) continue;
      const m = new THREE.Matrix4().fromArray(packedMatrix(geo, q));
      if (at) m.premultiply(at);
      let own = of.get(source);
      if (!own) of.set(source, (own = { ids: has(source, "material"), given: values.find((name) => !has(source, name)) ?? lost }));
      const id = own.ids ? 0 : ids ? ids.data[q]! : inherited;
      if (source.primKind.some((kind) => kind !== PACKED)) {
        let byId = groups.get(source);
        if (!byId) groups.set(source, (byId = new Map()));
        const list = byId.get(id);
        if (!list) byId.set(id, { geometry: source, materialId: id, matrices: [m], given: own.given });
        else {
          list.matrices.push(m);
          list.given ??= own.given;
        }
      }
      if (packs(source)) walk(source, m, id, own.given);
    }
  };
  walk(g, null, 0, null);
  return [...groups.values()].flatMap((byId) => [...byId.values()]);
}

const PLACE = /^node:([^/]+)\/transform\//;
const BASES = new Set(["primitive", "poly", "shape", "spline"]);

/** Whether an object's stack gives the same geometry wherever its node stands. */
function standsAlone(doc: SceneDocument, object: Id): boolean {
  const o = doc.objects[object];
  if (!o || !BASES.has(o.base.kind)) return false;
  return o.modifiers.every((id) => {
    const m: ModifierRecord | undefined = doc.modifiers[id];
    if (!m || m.enabled === false) return true;
    if (m.type === "boolean" || m.type === "conform" || m.type === "pathdeform" || m.type === "loft") return false;
    if (m.type === "array" && m.params.type === "spline") return false;
    // A picked shape anywhere in its settings ({ node }) is read in the node's place.
    return !Object.values(m.params).some((v) => !!v && typeof v === "object" && !Array.isArray(v) && "node" in (v as object));
  });
}

/** How many copies a graph packed, as `packedCopies` lists them, without working out where they stand. */
export function packedCount(g: Geometry | null): number {
  const known = new Map<Geometry, number>();
  const count = (geo: Geometry): number => {
    let n = known.get(geo);
    if (n !== undefined) return n;
    n = 0;
    const instance = geo.get("primitive", "instance");
    for (let q = 0; instance && q < geo.primitiveCount; q++) {
      const source = geo.primKind[q] === PACKED ? geo.packed[instance.data[q]!] : undefined;
      if (source) n += (source.primKind.some((kind) => kind !== PACKED) ? 1 : 0) + count(source);
    }
    known.set(geo, n);
    return n;
  };
  return g && packs(g) ? count(g) : 0;
}

/** Whether a clip moves a node, or one it hangs from. */
export function movedByClips(doc: SceneDocument): (n: SceneNode) => boolean {
  const moving = new Set<Id>();
  for (const track of Object.values(doc.animation?.tracks ?? {})) {
    const m = PLACE.exec(track.path);
    if (m) moving.add(m[1]!);
  }
  return (n) => {
    for (let at: SceneNode | undefined = n; at; at = at.parent ? doc.nodes[at.parent] : undefined) if (moving.has(at.id)) return true;
    return false;
  };
}

/** Why a graph's packed copies, or those of a scene a node places, stay in the node's mesh; "" when they come out as instances. */
export function stayMeshes(doc: SceneDocument, n: SceneNode, pieceOf: (id: Id) => Id | null, moves: (n: SceneNode) => boolean): string {
  if (pieceOf(n.id)) return "it is in a piece";
  if (moves(n)) return "a clip moves it";
  if (doc.objects[n.object ?? ""]?.modifiers.some((id) => doc.modifiers[id] && doc.modifiers[id].enabled !== false)) return "its modifiers bend the copies";
  return "";
}

/**
 * The nodes to draw as instances, grouped by object and material, each group of at least `min`; the rest are left to
 * be cooked as meshes. `pieceOf` says the piece a node is in, if any.
 */
export function instanceGroups(doc: SceneDocument, shown: readonly SceneNode[], pieceOf: (id: Id) => Id | null, min: number, worldOf: (id: Id) => THREE.Matrix4): Map<string, Id[]> {
  const moves = movedByClips(doc);
  const read = new Map<Id, boolean>();
  const ownSpace = (material: Id): boolean => {
    let reads = read.get(material);
    if (reads === undefined) read.set(material, (reads = readsOwnSpace(doc, material)));
    return reads;
  };
  const groups = new Map<string, Id[]>();
  for (const n of shown) {
    if (!n.object || !standsAlone(doc, n.object) || pieceOf(n.id) || ownSpace(n.material ?? "") || moves(n) || worldOf(n.id).determinant() < 0) continue;
    const key = `${n.object}\n${n.material ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), n.id]);
  }
  for (const [key, ids] of groups) if (ids.length < min) groups.delete(key);
  return groups;
}
