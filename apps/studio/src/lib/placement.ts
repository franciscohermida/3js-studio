// A scene placed in another, cooked: the one piece of code the page and its workers both run (scene.worker.ts), so a
// placement is the same meshes wherever it was made. No editor, no DOM.
import { AssetCooker, type CookedLight, type CookedMesh, type CookHost, inOwnSpace, objectSpace, placed, through } from "@3js-studio/cook";
import { type Id, lightScaled, metresPerUnit, type SceneDocument } from "@3js-studio/scene";
import * as THREE from "three";

import { type CookedGeometry, fromCooked } from "./cookMessage.ts";
import type { PlacedLight } from "./cookPool.ts";

/** The angle faces must meet at for the line between them to be drawn over a mesh whose polygons aren't known. */
const EDGE_ANGLE = 30;

/**
 * A node placing a scene cooked in its document's space: its meshes, its pieces' where they stand, the lights that go with it, and what
 * went wrong: for one whose modifiers bend what it places as one piece, the rest being drawn from their parts (livePlacement.ts). A
 * mesh with a `space` (its material reads the object's own) comes in that space, to be drawn where the matrix stands it.
 */
export function cookPlacement(doc: SceneDocument, id: Id, host: CookHost, self: string | null): { meshes: CookedMesh[]; lights: PlacedLight[]; problems: string[] } {
  const cooker = new AssetCooker(doc, host, self ? [self] : []);
  const meshes = [...cooker.node(id)];
  const lights: PlacedLight[] = [];
  const into = objectSpace(doc, id).invert();
  const light = (l: CookedLight, from = into) => void lights.push({ id: `${id}/${l.inside}`, type: l.type, params: lightScaled(l.type, l.params, 1 / metresPerUnit(doc)), matrix: from.clone().multiply(l.matrix).elements });
  for (const l of cooker.lights(id)) light(l);
  for (const piece of cooker.placedPieces) {
    if (piece.node !== id) continue;
    for (const m of piece.meshes) meshes.push({ ...through(m, piece.pivot), geometry: placed(m.geometry, piece.pivot) });
    for (const l of piece.lights) light(l, into.clone().multiply(piece.pivot));
  }
  cooker.dispose(new Set(meshes.map((m) => m.geometry)));
  for (const m of meshes) inOwnSpace(m);
  return { meshes, lights, problems: cooker.problems };
}

/** The lines of a mesh the engine made: its polygons' edges, as an object of the scene itself is drawn, on the mesh's own vertices. */
export function polygonLines(geometry: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const edges = (geometry.userData.modifiers as { edges?: Uint32Array } | undefined)?.edges;
  if (!edges?.length) return null;
  const lines = new THREE.BufferGeometry();
  lines.setAttribute("position", geometry.getAttribute("position"));
  lines.setIndex(new THREE.BufferAttribute(edges, 1));
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  lines.boundingSphere = geometry.boundingSphere!.clone();
  return lines;
}

/** The lines of a mesh that came from a worker: on its own vertices, or those sent with it. */
export const linesThatCame = (geometry: THREE.BufferGeometry, sent: CookedGeometry | null): THREE.BufferGeometry | null => polygonLines(geometry) ?? (sent && fromCooked(sent));

/**
 * The lines a wireframe view draws of a mesh: its polygons' edges, or, for one that came as triangles (a graph's, a builder's),
 * where faces meet sharply; null when it has none (an empty draw costs as much as one).
 */
export function edgeLines(geometry: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const own = polygonLines(geometry);
  if (own) return own;
  const lines = new THREE.EdgesGeometry(geometry, EDGE_ANGLE);
  if (lines.getAttribute("position").count) return lines;
  lines.dispose();
  return null;
}
