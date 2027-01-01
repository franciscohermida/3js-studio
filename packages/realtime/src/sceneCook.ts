// A studio scene cooked for real time and baked into the head and parts a page reads (sceneLoader.ts): the studio's own cook, run once where the
// files are made, so a page carries neither the modifier engine nor the wait. Apart from the package's index for the same reason
// (`@3js-studio/realtime/cook`).
import { cookAsset, type CookHost } from "@3js-studio/cook";
import { type Id, migrateDocument, type SceneDocument, type SceneNode, wiredId } from "@3js-studio/scene";
import { loadModifiers } from "@open-formats/three-modifiers";
import type * as THREE from "three";
import { bakeGeometry } from "./bakedMesh.ts";
import type { BundleWriter } from "./bundle.ts";
import type { BakedMesh, BakedScene } from "./sceneLoader.ts";

const emptyHost: CookHost = {
  guidesOf: () => undefined,
  cookParts: () => null,
};

export interface BakeSceneOptions {
  /** Nodes left out of the cook (a water plane or a steam the page draws its own of): their settings stay in the document. */
  skipNode?: (node: SceneNode) => boolean;
  /** Nodes kept as pieces that move on their own, besides those whose transforms are keyed. */
  pieceNames?: readonly string[];
  /** Materials kept though no cooked mesh wears them, by the node that does. */
  keepMaterialOf?: readonly string[];
}

/** An object's settings past this many characters are its geometry (a mesh's points and faces): cooked, so not told again. */
const HEAVY = 4000;

export async function bakeStudioScene(source: SceneDocument, to: BundleWriter, options: BakeSceneOptions = {}): Promise<{ scene: BakedScene; problems: string[] }> {
  await loadModifiers();
  const doc = structuredClone(source);
  migrateDocument(doc);

  // Cooked from a copy: skipped nodes hidden in it, and what moves on its own marked as a piece.
  const cookDoc = structuredClone(doc);
  const pieceNames = new Set(options.pieceNames ?? []);
  const keyed = new Set<string>();
  for (const key of Object.keys(cookDoc.animation?.tracks ?? {})) {
    const m = /^node:([^|]+)\|transform\|/.exec(key);
    if (m?.[1]) keyed.add(m[1]);
  }
  for (const node of Object.values(cookDoc.nodes)) {
    if (options.skipNode?.(node)) node.hidden = true;
    else if (pieceNames.has(node.name)) node.piece = true;
  }
  // The topmost keyed nodes that aren't cameras, unless they are inside a piece already.
  for (const id of keyed) {
    const node = cookDoc.nodes[id];
    if (!node || node.hidden) continue;
    const obj = node.object ? cookDoc.objects[node.object] : undefined;
    if (obj?.base.kind === "camera") continue;
    let inside = false;
    for (let p = node.parent ? cookDoc.nodes[node.parent] : undefined; p && !inside; p = p.parent ? cookDoc.nodes[p.parent] : undefined) inside = !!p.piece;
    if (!inside && !node.piece) node.piece = true;
  }
  const cooked = cookAsset(cookDoc, emptyHost);

  const bake = (m: { node: Id; material: string; geometry: THREE.BufferGeometry }): BakedMesh => ({ node: m.node, material: m.material, geometry: bakeGeometry(m.geometry, to) });
  const meshes = cooked.meshes.map(bake);
  const pieces = cooked.pieces.map((p) => ({ node: p.node, name: p.name, pivot: p.pivot.toArray(), meshes: p.meshes.map(bake) }));

  // What the baked file has no place for is said, by material and the nodes that wear it: a Multi/Sub-Object's material IDs
  // (the geometry's groups), and a mesh's own space (`CookedMesh.space`).
  const problems = [...cooked.problems];
  const lost = new Map<string, Set<string>>();
  for (const m of [...cooked.meshes, ...cooked.pieces.flatMap((p) => p.meshes)]) if (m.space || doc.materials?.[m.material]?.type === "multi") lost.set(m.material, (lost.get(m.material) ?? new Set()).add(doc.nodes[m.node]?.name ?? m.node));
  for (const [id, nodes] of lost) {
    const material = doc.materials?.[id];
    const why = material?.type === "multi" ? "a baked scene doesn't keep a Multi/Sub-Object's material IDs: what wears it isn't drawn" : "a map in it reads the object's own space (a Code Map's p, Object XYZ, MaterialX's object position), which a baked scene doesn't keep: it draws in the wrong place";
    problems.push(`${material?.name ?? id}, on ${[...nodes].join(", ")}: ${why}`);
  }

  // The document without what was cooked: a geometry's numbers, the stacks, and the materials and maps nothing here wears.
  for (const o of Object.values(doc.objects)) {
    o.modifiers = [];
    if (JSON.stringify(o.base).length > HEAVY) o.base = { kind: "mesh", type: "baked", params: {} } as never;
  }
  doc.modifiers = {};
  const worn = new Set([...meshes, ...pieces.flatMap((p) => p.meshes)].map((m) => m.material));
  for (const n of Object.values(doc.nodes)) if (n.material && options.keepMaterialOf?.includes(n.name)) worn.add(n.material);
  for (const id of Object.keys(doc.materials ?? {})) if (!worn.has(id)) delete doc.materials![id];
  const maps = new Set<string>();
  const follow = (record: { maps?: Record<string, unknown> }) => {
    for (const wire of Object.values(record.maps ?? {})) {
      const id = typeof wire === "string" ? wiredId(wire).id : "";
      if (!id || !doc.maps?.[id] || maps.has(id)) continue;
      maps.add(id);
      follow(doc.maps[id] as never);
    }
  };
  for (const m of Object.values(doc.materials ?? {})) follow(m as never);
  for (const id of Object.keys(doc.maps ?? {})) if (!maps.has(id)) delete doc.maps![id];
  return { scene: { doc, meshes, pieces }, problems };
}
