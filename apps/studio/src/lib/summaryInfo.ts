// File > Summary Info, as Max's: what the scene holds and what it weighs, for a person checking a scene stays small and
// for an agent (the page tool summary_info). To see whether a scene is small, or whether something
// was baked into a mesh that makes it far bigger. The file's size is the .3js a save would write now, taken
// apart by what each part holds; each object says what it keeps in the scene (its settings, or a whole stored mesh: an
// Editable Poly, a collapse) and what it draws (triangles), so a heavy object shows for either reason.
import type { SceneDocument } from "@3js-studio/scene";
import { unzipSync } from "three/addons/libs/fflate.module.js";
import * as THREE from "three";
import { ref } from "vue";

import { actions, model, nodeIdOf, sceneView } from "./studio.ts";

export interface SummaryObject {
  id: string;
  name: string;
  /** What it is: a primitive, an Editable Poly, a placed scene … */
  kind: string;
  /** Bytes it keeps in the scene document: its object and its modifiers, as JSON. */
  stored: number;
  /** Triangles it draws now (an instanced mesh counted per copy). */
  triangles: number;
  modifiers: number;
}

export interface SceneSummary {
  file: {
    /** The .3js a save writes now, compressed. */
    bytes: number;
    /** Its parts, before compression: the document, meshes from imported files, glTF sources, images. */
    parts: { document: number; importedMeshes: number; gltfSources: number; images: number; other: number };
  };
  counts: Record<string, number>;
  drawn: { triangles: number; vertices: number };
  /** Every object, heaviest first by what it keeps in the scene. */
  objects: SummaryObject[];
  images: { name: string; bytes: number }[];
}

const KIND_LABELS: Record<string, string> = {
  primitive: "Primitive",
  poly: "Editable Poly (stored mesh)",
  import: "From a file",
  reference: "Reference",
  shape: "Shape",
  spline: "Editable Spline",
  light: "Light",
  camera: "Camera",
  helper: "Helper",
  generator: "Host generator",
  output: "Generator output",
  scene: "Placed scene",
  graph: "Graph",
};

/** The triangles and vertices a node draws: its own parts, and what a generator or a placed scene draws for it. */
function drawnBy(id: string): { triangles: number; vertices: number } {
  let triangles = 0;
  let vertices = 0;
  const seen = new Set<THREE.Object3D>();
  const count = (o: THREE.Object3D) => {
    const mesh = o as THREE.Mesh;
    if (seen.has(o) || !mesh.isMesh || !mesh.visible) return;
    seen.add(o);
    const position = mesh.geometry?.getAttribute("position");
    if (!position) return;
    const copies = (mesh as unknown as THREE.InstancedMesh).isInstancedMesh ? (mesh as unknown as THREE.InstancedMesh).count : 1;
    triangles += ((mesh.geometry.index ? mesh.geometry.index.count : position.count) / 3) * copies;
    vertices += position.count * copies;
  };
  for (const part of sceneView.partsOf(id)) count(part);
  sceneView.groupOf(id)?.traverse((o) => o.userData.generatedBy && nodeIdOf(o) === id && count(o));
  return { triangles: Math.round(triangles), vertices };
}

function storedBy(doc: SceneDocument, objectId: string | null): { stored: number; modifiers: number } {
  const object = objectId ? doc.objects[objectId] : undefined;
  if (!object) return { stored: 0, modifiers: 0 };
  const records = object.modifiers.map((m) => doc.modifiers[m]);
  return { stored: JSON.stringify(object).length + records.reduce((n, r) => n + (r ? JSON.stringify(r).length : 0), 0), modifiers: object.modifiers.length };
}

/** The scene's summary now. Writes the .3js in memory to weigh it (as a save would; a heavy scene takes a moment). */
export async function sceneSummary(): Promise<SceneSummary> {
  const doc = model.doc;
  const { sceneFile } = await import("./files.ts");
  const bytes = await sceneFile();
  const entries = unzipSync(bytes);
  const parts = { document: 0, importedMeshes: 0, gltfSources: 0, images: 0, other: 0 };
  let manifest: { textures?: Record<string, { path: string; name: string }> } = {};
  for (const [path, data] of Object.entries(entries)) {
    if (path === "scene.json") parts.document += data.length;
    else if (path.startsWith("meshes/")) parts.importedMeshes += data.length;
    else if (path.startsWith("sources/")) parts.gltfSources += data.length;
    else if (path.startsWith("textures/")) parts.images += data.length;
    else parts.other += data.length;
    if (path === "manifest.json") manifest = JSON.parse(new TextDecoder().decode(data)) as typeof manifest;
  }
  const images = Object.values(manifest.textures ?? {})
    .map((t) => ({ name: t.name, bytes: entries[t.path]?.length ?? 0 }))
    .sort((a, b) => b.bytes - a.bytes);

  const counts: Record<string, number> = { objects: 0, materials: Object.keys(doc.materials ?? {}).length, maps: Object.keys(doc.maps ?? {}).length, modifiers: Object.keys(doc.modifiers).length };
  const objects: SummaryObject[] = [];
  let triangles = 0;
  let vertices = 0;
  for (const node of Object.values(doc.nodes)) {
    const base = node.object ? doc.objects[node.object]?.base : undefined;
    const kind = base?.kind ?? "group";
    counts.objects!++;
    counts[kind] = (counts[kind] ?? 0) + 1;
    const drawn = drawnBy(node.id);
    triangles += drawn.triangles;
    vertices += drawn.vertices;
    const { stored, modifiers } = storedBy(doc, node.object);
    objects.push({ id: node.id, name: node.name, kind: KIND_LABELS[kind] ?? kind, stored, triangles: drawn.triangles, modifiers });
  }
  objects.sort((a, b) => b.stored - a.stored || b.triangles - a.triangles);
  return { file: { bytes: bytes.length, parts }, counts, drawn: { triangles, vertices }, objects, images };
}

/** File > Summary Info's window. */
export const summaryOpen = ref(false);
actions.register("file.summaryInfo", () => (summaryOpen.value = !summaryOpen.value));
