// Instances out of the cooker as instances (CookOptions.instances): nodes that share an object (Edit > Clone's
// Instance) and a material are cooked once, and handed out as one geometry in the object's own space with each node's
// place, what three's InstancedMesh draws in one call. A scene of many copies (a library of shelves and books, a street
// of lamps) then costs one cook and one geometry per kind, not one per copy (2026-12-07, after a test scene of 1,000 shelves).
//
// Only nodes whose geometry doesn't depend on where they stand are grouped: a stack that reads other objects (a
// Boolean's operands, a Conform's targets, a picked path or spline) runs in each node's place, as do a generator, a
// graph (it reads the world), a placed scene and a piece. A mirrored node (its place turns faces over) and one moved by
// the timeline (a clip moves each node) are left as meshes too.
import { type Id, type ModifierRecord, type SceneDocument, type SceneNode } from "@3js-studio/scene";
import type * as THREE from "three";

/** One geometry, and where each of its copies stands. */
export interface CookedInstances {
  /** The object the copies share. */
  object: Id;
  /** The material key, as a mesh's. */
  material: string;
  /**
   * In the object's own space as Max has it (Z up, its pivot offset applied), metres: the matrices take it into the
   * asset (three's axes). An app using the geometry alone (a collider, a preview) turns it with them, or by Max's
   * Z up to three's Y up.
   */
  geometry: THREE.BufferGeometry;
  /** The nodes drawn, and each one's place in the asset (metres), for an InstancedMesh's `setMatrixAt`. */
  nodes: Id[];
  matrices: THREE.Matrix4[];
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

/**
 * The nodes to draw as instances, grouped by object and material, each group of at least `min`; the rest are left to
 * be cooked as meshes. `pieceOf` says the piece a node is in, if any.
 */
export function instanceGroups(doc: SceneDocument, shown: readonly SceneNode[], pieceOf: (id: Id) => Id | null, min: number, worldOf: (id: Id) => THREE.Matrix4): Map<string, Id[]> {
  const moving = new Set<Id>();
  for (const track of Object.values(doc.animation?.tracks ?? {})) {
    const m = PLACE.exec(track.path);
    if (m) moving.add(m[1]!);
  }
  const moves = (n: SceneNode): boolean => {
    for (let at: SceneNode | undefined = n; at; at = at.parent ? doc.nodes[at.parent] : undefined) if (moving.has(at.id)) return true;
    return false;
  };
  const groups = new Map<string, Id[]>();
  for (const n of shown) {
    if (!n.object || !standsAlone(doc, n.object) || pieceOf(n.id) || moves(n) || worldOf(n.id).determinant() < 0) continue;
    const key = `${n.object}\n${n.material ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), n.id]);
  }
  for (const [key, ids] of groups) if (ids.length < min) groups.delete(key);
  return groups;
}
