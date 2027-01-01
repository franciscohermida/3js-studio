// glTF (.glb) as a scene: each mesh a file object, drawn with the loader's own materials (textures, clearcoat,
// transmission, sheen, iridescence and the rest, as three's GLTFLoader reads them) until one is assigned in Slate, as a
// .max file's are; its cameras as Physical Cameras and its directional lights as Free Direct lights. First made
// to open research scenes converted from PBRT (github.com/ErfanMo77/gltf-research-scenes).
//
// glTF is Y up in metres, as the document's world is: a node holds its mesh's world matrix, and the mesh's drawing is
// turned into Max's object space (Z up) by the inverse of the turn every node's drawing gets back (R), so it lands
// where glTF put it. Modifiers on its objects don't evaluate yet: the stack takes a Max file's base or our own mesh, and a
// glTF mesh isn't turned into one yet.
import { emptyDocument, type SceneDocument, type SceneNode, type SceneObject } from "@3js-studio/scene";
import { cameraDefaults, focalFor } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { gltfLightmapPlugin } from "@3js-studio/cook";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

import { onlyElsewhere } from "./sceneAddresses.ts";

const R_INVERSE = new THREE.Matrix4().makeRotationX(-Math.PI / 2).invert();
const WIRE = ["#8fb8d6", "#b0d68f", "#d6c48f", "#d68f8f", "#b88fd6", "#8fd6c4"];
/** A mesh over this many triangles draws no edges of its own in the wireframe views (they are worked out here). */
const EDGES_UP_TO = 400_000;

export interface ImportedGltf {
  doc: SceneDocument;
  /** Each file object's drawing, by its index in the file. */
  parts: Map<number, THREE.Object3D[]>;
}

export async function readGltf(source: string, bytes: Uint8Array): Promise<ImportedGltf> {
  // Meshopt-compressed files decode with three's own decoder; Draco and KTX2 need decoder files served, not set up
  // (GLTFLoader says which is missing).
  // A lightmap the studio baked (its own extension: glTF has none) comes back onto its materials.
  const gltf = await new GLTFLoader(onlyElsewhere(new THREE.LoadingManager())).setMeshoptDecoder(MeshoptDecoder).register((parser) => gltfLightmapPlugin(parser as never) as never).parseAsync(bytes.slice().buffer, "");
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const doc = emptyDocument();
  doc.units = "m";
  const parts = new Map<number, THREE.Object3D[]>();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const edgeMaterials = WIRE.map((color) => new THREE.LineBasicMaterial({ color }));
  const names = new Map<string, number>();
  const nameFor = (wanted: string) => {
    const base = wanted.trim() || "Object";
    const k = (names.get(base) ?? 0) + 1;
    names.set(base, k);
    return k === 1 ? base : `${base} ${String(k).padStart(3, "0")}`;
  };
  const transformOf = (m: THREE.Matrix4): SceneNode["transform"] => {
    m.decompose(position, rotation, scale);
    return { position: position.toArray(), rotation: rotation.toArray() as [number, number, number, number], scale: scale.toArray() };
  };
  let index = 0;
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => o instanceof THREE.Mesh && meshes.push(o));
  for (const mesh of meshes) {
    const k = index++;
    const id = `gltf:${k}`;
    // A primitive of a mesh with several is a child of the glTF node's group: the node names it.
    const named = mesh.name || mesh.parent?.name || "Mesh";
    const object: SceneObject = { id: `gltf-object:${k}`, base: { kind: "import", source, index: k }, modifiers: [] };
    doc.objects[object.id] = object;
    const node: SceneNode = {
      id,
      name: nameFor(named),
      parent: null,
      transform: transformOf(mesh.matrixWorld.clone()),
      object: object.id,
      layer: "0",
      wireColor: WIRE[k % WIRE.length]!,
    };
    doc.nodes[id] = node;
    const part = mesh.clone(false) as THREE.Mesh;
    if (mesh instanceof THREE.InstancedMesh) {
      const copy = part as THREE.InstancedMesh;
      copy.instanceMatrix = mesh.instanceMatrix;
      copy.count = mesh.count;
      if (mesh.instanceColor) copy.instanceColor = mesh.instanceColor;
    }
    part.matrixAutoUpdate = true;
    R_INVERSE.decompose(part.position, part.quaternion, part.scale);
    for (const m of [part.material].flat()) Object.assign(m, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    const drawing: THREE.Object3D[] = [part];
    const triangles = (mesh.geometry.index?.count ?? mesh.geometry.getAttribute("position").count) / 3;
    if (!(mesh instanceof THREE.InstancedMesh) && triangles <= EDGES_UP_TO) {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 35), edgeMaterials[k % edgeMaterials.length]);
      edges.layers.set(LAYER.edges);
      R_INVERSE.decompose(edges.position, edges.quaternion, edges.scale);
      drawing.push(edges);
    }
    parts.set(k, drawing);
  }
  // Cameras: a Physical Camera each, looking where glTF's does. Both look down their own −Z with +Y up, but a node's
  // contents are in Max's object space, turned by R into the world: the node takes the camera's matrix and R⁻¹, so the
  // two turns cancel. The same for lights.
  root.traverse((o) => {
    if (!(o instanceof THREE.PerspectiveCamera)) return;
    const k = index++;
    const params = cameraDefaults("physicalCamera");
    const film = 36;
    const vertical = THREE.MathUtils.degToRad(o.fov);
    // Its own aspect where the file gives one: the loader puts 1 for one it doesn't, a square too narrow for 16:9.
    // The loader makes the camera the node itself (or its child): the node's index leads to its camera's definition.
    const json = gltf.parser.json as { nodes?: { camera?: number }[]; cameras?: { perspective?: { aspectRatio?: number } }[] };
    const node = gltf.parser.associations.get(o)?.nodes ?? (o.parent ? gltf.parser.associations.get(o.parent)?.nodes : undefined);
    const def = node === undefined ? undefined : json.cameras?.[json.nodes?.[node]?.camera ?? -1]?.perspective;
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * (def?.aspectRatio || 16 / 9));
    params.filmWidth = film;
    params.focalLength = focalFor(THREE.MathUtils.radToDeg(horizontal), film);
    params.targeted = false;
    const object: SceneObject = { id: `gltf-object:${k}`, base: { kind: "camera", type: "physicalCamera", params }, modifiers: [] };
    doc.objects[object.id] = object;
    doc.nodes[`gltf:${k}`] = { id: `gltf:${k}`, name: nameFor(o.name || "Camera"), parent: null, transform: transformOf(o.matrixWorld.clone().multiply(R_INVERSE)), object: object.id, layer: "0", wireColor: "#87b0d6" };
  });
  // Directional lights (KHR_lights_punctual): Free Direct lights, their strength as glTF gives it.
  root.traverse((o) => {
    if (!(o instanceof THREE.DirectionalLight)) return;
    const k = index++;
    const object: SceneObject = { id: `gltf-object:${k}`, base: { kind: "light", type: "directLight", params: { enabled: true, color: `#${o.color.getHexString()}`, intensity: o.intensity, overshoot: true } }, modifiers: [] };
    doc.objects[object.id] = object;
    // three's light shines from its place toward its target; a Free Direct shines down its own −Z.
    const matrix = new THREE.Matrix4().lookAt(o.getWorldPosition(new THREE.Vector3()), o.target.getWorldPosition(new THREE.Vector3()), new THREE.Vector3(0, 1, 0));
    matrix.setPosition(o.getWorldPosition(new THREE.Vector3()));
    doc.nodes[`gltf:${k}`] = { id: `gltf:${k}`, name: nameFor(o.name || "Sun"), parent: null, transform: transformOf(matrix.multiply(R_INVERSE)), object: object.id, layer: "0", wireColor: "#e0c060" };
  });
  return { doc, parts };
}
