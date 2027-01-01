// The scene a graph object stands in, for the graphs that read it (World): which nodes are world to them, and that world's
// triangles in a box. The studio's views and the cooker leave out the same nodes, so a graph reads one world in both.
import { type Id, type SceneDocument, type SceneObject } from "@3js-studio/scene";
import * as THREE from "three";

import { readsOf } from "./driven.ts";
import { graphMerges, graphPieces, graphReadsScene } from "./graph.ts";
import type { V3 } from "./space.ts";

/** What a node's geometry is made with: its object, and for a Reference the objects its chain runs through. */
function objectsOf(doc: SceneDocument, id: Id): SceneObject[] {
  const chain: SceneObject[] = [];
  let object: SceneObject | undefined = doc.objects[doc.nodes[id]?.object ?? ""];
  for (let k = 0; object && k < 64; k++) {
    chain.push(object);
    object = object.base.kind === "reference" ? doc.objects[object.base.object] : undefined;
  }
  return chain;
}

/**
 * The nodes that are no world to a graph: the graphs that read the scene, and what is made from one of them (conformed to
 * it, cut by it, a graph that merges it). Read by the graphs in turn, each would have to be made before the other.
 */
export function outsideWorld(doc: SceneDocument): ReadonlySet<Id> {
  const reads = (o: SceneObject) => o.base.kind === "graph" && graphReadsScene(o.base.graph);
  if (!Object.values(doc.objects).some(reads)) return new Set();
  return madeFrom(doc, reads);
}

/** The nodes showing an object `from` picks, and those made from one, however many steps away. */
export function madeFrom(doc: SceneDocument, from: (o: SceneObject) => boolean): Set<Id> {
  const byName = new Map(Object.values(doc.nodes).map((n) => [n.name, n.id] as const).reverse());
  const users = new Map<Id, Id[]>();
  const out = new Set<Id>();
  for (const id of Object.keys(doc.nodes))
    for (const o of objectsOf(doc, id)) {
      if (from(o)) out.add(id);
      const reads = [...o.modifiers.flatMap((m) => (doc.modifiers[m] ? readsOf(doc.modifiers[m]) : [])), ...(o.base.kind === "graph" ? [...graphMerges(o.base.graph), ...graphPieces(o.base.graph)].flatMap((ref) => (doc.nodes[ref] ? [ref] : (byName.get(ref) ?? []))) : [])];
      for (const n of reads) users.set(n, [...(users.get(n) ?? []), id]);
    }
  // A set takes what is added while it is walked: what is made from those, and from these.
  for (const id of out) for (const user of users.get(id) ?? []) out.add(user);
  return out;
}

/** A surface of the world, and where it stands (nothing: as its numbers are). */
export interface WorldSurface {
  geometry: THREE.BufferGeometry;
  matrix?: THREE.Matrix4;
}

/**
 * The surfaces' triangles that reach into a box of an object's own space, in that space, with a key that is theirs alone:
 * the same triangles have the same one in any cook.
 */
export function trianglesIn(surfaces: Iterable<WorldSurface>, box: { min: V3; max: V3 }, toWorld: THREE.Matrix4): { key: string; triangles: Float32Array } {
  const reach = new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max)).applyMatrix4(toWorld);
  const toObject = toWorld.clone().invert();
  const bounds = new THREE.Box3();
  const corner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const triangle = new THREE.Box3();
  const found: number[] = [];
  for (const { geometry, matrix } of surfaces) {
    const position = geometry.getAttribute("position");
    if (!position?.count) continue;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    bounds.copy(geometry.boundingBox!);
    if (matrix) bounds.applyMatrix4(matrix);
    if (!bounds.intersectsBox(reach)) continue;
    const index = geometry.index;
    const count = index?.count ?? position.count;
    for (let i = 0; i + 2 < count; i += 3) {
      triangle.makeEmpty();
      corner.forEach((c, k) => {
        c.fromBufferAttribute(position, index ? index.getX(i + k) : i + k);
        if (matrix) c.applyMatrix4(matrix);
        triangle.expandByPoint(c);
      });
      if (!triangle.intersectsBox(reach)) continue;
      for (const c of corner) {
        c.applyMatrix4(toObject);
        found.push(c.x, c.y, c.z);
      }
    }
  }
  return keyed(new Float32Array(found));
}

/** All the surfaces' triangles, in an object's own space, with their key: one object as a graph reads it (Volume from Objects). */
export function trianglesOf(surfaces: Iterable<WorldSurface>, toWorld: THREE.Matrix4): { key: string; triangles: Float32Array } {
  const toObject = toWorld.clone().invert();
  const v = new THREE.Vector3();
  const found: number[] = [];
  for (const { geometry, matrix } of surfaces) {
    const position = geometry.getAttribute("position");
    const into = matrix ? toObject.clone().multiply(matrix) : toObject;
    const count = geometry.index?.count ?? position?.count ?? 0;
    // A place that mirrors turns the triangles round, and a hollow's shell with them: taken the other way, they face as they did.
    const order = into.determinant() < 0 ? [0, 2, 1] : [0, 1, 2];
    for (let t = 0; t + 2 < count; t += 3)
      for (const k of order) {
        v.fromBufferAttribute(position!, geometry.index ? geometry.index.getX(t + k) : t + k).applyMatrix4(into);
        found.push(v.x, v.y, v.z);
      }
  }
  return keyed(new Float32Array(found));
}

function keyed(triangles: Float32Array): { key: string; triangles: Float32Array } {
  let a = 0x811c9dc5, b = 0x01000193;
  for (const word of new Int32Array(triangles.buffer)) {
    a = Math.imul(a ^ word, 0x01000193);
    b = Math.imul((b << 13) | (b >>> 19), 0x5bd1e995) ^ word;
  }
  return { key: `${triangles.length}/${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`, triangles };
}
