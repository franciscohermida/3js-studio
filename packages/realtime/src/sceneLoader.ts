// A studio scene as live three.js meshes and materials, from its baked parts (sceneCook.ts makes them): the document for its settings and keys,
// each cooked mesh's numbers, and the maps as textures the page has made (gpuMaps.ts).
import { materialFor, useMaterialImages } from "@3js-studio/materials";
import { type Id, type MapRecord, sampleTrack, type SceneDocument, type SceneNode } from "@3js-studio/scene";
import * as THREE from "three";
import { type BakedGeometry, bakedGeometry } from "./bakedMesh.ts";
import type { Part } from "./bundle.ts";

export interface BakedMesh {
  node: Id;
  material: string;
  geometry: BakedGeometry;
}
export interface BakedScene {
  /** The scene's document without its geometry: nodes, lamps, materials, maps, keys, the look. */
  doc: SceneDocument;
  meshes: BakedMesh[];
  /** Parts that move on their own, each with where it turns (a matrix's 16 numbers). */
  pieces: { node: Id; name: string; pivot: number[]; meshes: BakedMesh[] }[];
}

export interface LoadedStudioScene {
  doc: SceneDocument;
  root: THREE.Group;
  /** Animated piece groups keyed by scene node id (and also indexed by node name). */
  piecesById: Map<Id, THREE.Group>;
  piecesByName: Map<string, THREE.Group>;
  /** All cooked meshes keyed by node name, and by scene node id. */
  meshesByName: Map<string, THREE.Mesh[]>;
  meshesByNode: Map<Id, THREE.Mesh[]>;
  /** All built three.js materials keyed by material id. */
  materialsById: Map<Id, THREE.Material>;
  /** Evaluate a document animation track at a given frame number. */
  sampleTrackAt: (trackKey: string, frame: number) => unknown;
  /** Frees the geometries and materials; the maps are their maker's. */
  dispose: () => void;
}

export interface LoadStudioSceneOptions {
  /** A Bitmap's texture, already on the GPU: `color` when it holds colour (sRGB), not data. */
  textureOf: (map: MapRecord, color: boolean) => THREE.Texture | undefined;
  /** Whether a node casts and receives shadows (default true). */
  castShadow?: (node: SceneNode) => boolean;
  receiveShadow?: (node: SceneNode) => boolean;
}

export function loadStudioScene(baked: BakedScene, part: (p: Part) => Uint8Array<ArrayBuffer>, options: LoadStudioSceneOptions): LoadedStudioScene {
  const { doc } = baked;
  useMaterialImages({ keyOf: (map) => String(map.params.asset ?? ""), load: (_map, _ready, _failed, absent) => absent(), textureOf: options.textureOf });

  const root = new THREE.Group();
  root.name = "StudioScene";
  const materialsById = new Map<Id, THREE.Material>();
  const fallback = new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 0.7 });
  const materialOf = (id: string): THREE.Material | THREE.Material[] => {
    const built = id ? materialFor(doc, id) : null;
    if (!built) return fallback;
    if (!Array.isArray(built)) materialsById.set(id, built);
    return built;
  };

  const meshesByName = new Map<string, THREE.Mesh[]>();
  const meshesByNode = new Map<Id, THREE.Mesh[]>();
  const addMesh = (parent: THREE.Object3D, m: BakedMesh) => {
    const node = doc.nodes[m.node];
    const mesh = new THREE.Mesh(bakedGeometry(m.geometry, part), materialOf(m.material));
    mesh.name = node?.name ?? m.node;
    mesh.castShadow = node ? (options.castShadow?.(node) ?? true) : true;
    mesh.receiveShadow = node ? (options.receiveShadow?.(node) ?? true) : true;
    parent.add(mesh);
    meshesByName.set(mesh.name, [...(meshesByName.get(mesh.name) ?? []), mesh]);
    meshesByNode.set(m.node, [...(meshesByNode.get(m.node) ?? []), mesh]);
  };
  for (const m of baked.meshes) addMesh(root, m);

  const piecesById = new Map<Id, THREE.Group>();
  const piecesByName = new Map<string, THREE.Group>();
  for (const piece of baked.pieces) {
    const group = new THREE.Group();
    group.name = piece.name;
    new THREE.Matrix4().fromArray(piece.pivot).decompose(group.position, group.quaternion, group.scale);
    for (const m of piece.meshes) addMesh(group, m);
    root.add(group);
    piecesById.set(piece.node, group);
    piecesByName.set(piece.name, group);
  }

  return {
    doc,
    root,
    piecesById,
    piecesByName,
    meshesByName,
    meshesByNode,
    materialsById,
    sampleTrackAt: (trackKey, frame) => {
      const track = doc.animation?.tracks?.[trackKey];
      return track ? sampleTrack(track, frame) : undefined;
    },
    dispose: () => {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      for (const m of materialsById.values()) m.dispose();
      fallback.dispose();
    },
  };
}
