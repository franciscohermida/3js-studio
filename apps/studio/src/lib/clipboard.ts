// Copy and paste objects between 3js Studio tabs (Ctrl+Shift+C, Ctrl+Shift+V), as 3ds Max users copy between
// scenes. Copy packs the selected objects with all they need (their children, the objects
// their modifiers name, the materials and maps they use, their keys, the files their meshes came from) as a small
// `.3js` in the browser's own storage, which every studio tab on this machine shares; Paste merges it into the scene
// open, as Merge does a file: the copies keep where they were in the world, under new ids.
import { documentProblem, framedAt, type Id, INSIDE, isCable, type Layer, placedFilesOf, type SceneDocument, type SceneNode, type SceneObject, type Transform, wiredId } from "@3js-studio/scene";
import * as THREE from "three";
import { fileNotice, mergeFile, sceneFile } from "./files.ts";
import { placedScenes } from "./generatorTypes.ts";
import { model, problem, sceneView } from "./studio.ts";

const FILE = "clipboard.3js";

/** Every id string inside a value (records name each other by id). */
function idsIn(value: unknown, into: Set<string>): void {
  if (typeof value === "string") into.add(value);
  else if (Array.isArray(value)) for (const v of value) idsIn(v, into);
  else if (value && typeof value === "object") for (const v of Object.values(value)) idsIn(v, into);
}

/** An object without the line a cable keeps and what it lies on. */
const unlaid = (o: SceneObject): SceneObject => (isCable(o.base) && o.base.kind === "shape" ? { ...o, base: { ...o.base, params: { ...o.base.params, laid: null } } } : o);

/** The selected nodes as a document of their own, with everything they need; null when there is nothing to copy. */
export function selectionDocument(ids: Id[]): SceneDocument | null {
  const doc = model.doc;
  const nodes = new Set(ids.filter((id) => doc.nodes[id]));
  if (!nodes.size) return null;
  const objects = new Set<Id>(), modifiers = new Set<Id>(), materials = new Set<Id>(), maps = new Set<Id>();
  /**
   * Whatever a record names, by any of the ways records name each other: a plain id, a wire (`map#output`), an id with a
   * place after it (`node:base`, Conform's "where it stood before its stack"), a point of a placed scene (`node|socket`). Each
   * found in its table is taken.
   */
  const take = (value: unknown) => {
    const named = new Set<string>();
    idsIn(value, named);
    for (const raw of named)
      for (const k of new Set([raw, wiredId(raw).id, raw.split(":")[0]!, raw.split(INSIDE)[0]!])) {
        if (doc.nodes[k]) nodes.add(k);
        else if (doc.objects[k]) objects.add(k);
        else if (doc.modifiers[k]) modifiers.add(k);
        else if (doc.materials?.[k]) materials.add(k);
        else if (doc.maps?.[k]) maps.add(k);
      }
  };
  // Children, and whatever is named from what is taken (a Boolean's operands, a path, a Loft's shapes, a look-at target,
  // a generator's guides, a reference clone's object, a Multi/Sub-Object's materials), until nothing more is added.
  const done = new Set<string>();
  for (let grew = true; grew; ) {
    const size = nodes.size + objects.size + modifiers.size + materials.size + maps.size;
    // Its children, but a note's marks linked under it: notes stay with the scene they were written on.
    for (const n of Object.values(doc.nodes)) if (n.parent && nodes.has(n.parent) && !n.note) nodes.add(n.id);
    for (const [table, set] of [[doc.nodes, nodes], [doc.objects, objects], [doc.modifiers, modifiers], [doc.materials ?? {}, materials], [doc.maps ?? {}, maps]] as const)
      for (const id of [...set]) {
        if (done.has(id)) continue;
        done.add(id);
        const record = (table as Record<Id, unknown>)[id];
        // A node names its parent, and the point it stands on, which stay behind unless they were taken too; a cable what it
        // lies on, which it finds again where it is put.
        take(record && typeof record === "object" && "parent" in record ? { ...record, parent: null, follows: undefined } : table === doc.objects ? unlaid(record as SceneObject) : record);
      }
    grew = nodes.size + objects.size + modifiers.size + materials.size + maps.size !== size;
  }
  const pick = <T>(table: Record<Id, T> | undefined, keep: Set<Id>) => Object.fromEntries(Object.entries(table ?? {}).filter(([id]) => keep.has(id))) as Record<Id, T>;
  const copied = structuredClone(pick(doc.nodes, nodes)) as Record<Id, SceneNode>;
  for (const node of Object.values(copied)) if (node.follows && !copied[node.follows.point.split(INSIDE)[0]!]) delete node.follows;
  // A node whose parent stays behind goes to the top, where it stood in the world.
  for (const node of Object.values(copied)) {
    if (!node.parent || copied[node.parent]) continue;
    const group = sceneView.groupOf(node.id);
    node.parent = null;
    if (group) {
      group.updateWorldMatrix(true, false);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      group.matrixWorld.decompose(p, q, s);
      Object.assign(node, framedAt(node, { position: p.toArray(), rotation: q.toArray() as Transform["rotation"], scale: s.toArray() }));
    }
  }
  const all = new Set([...nodes, ...objects, ...modifiers, ...materials, ...maps]);
  const tracks = Object.fromEntries(Object.entries(doc.animation?.tracks ?? {}).filter(([key, track]) => {
    const named = new Set<string>();
    idsIn([key, track], named);
    return [...named].some((k) => all.has(k) || [...all].some((id) => k.includes(id)));
  }));
  const fragment: SceneDocument = {
    format: doc.format,
    v: doc.v,
    nodes: copied,
    objects: structuredClone(pick(doc.objects, objects)),
    modifiers: structuredClone(pick(doc.modifiers, modifiers)),
    layers: structuredClone(layersOf(doc, copied)),
    currentLayer: doc.currentLayer,
    ...(materials.size && { materials: structuredClone(pick(doc.materials, materials)) }),
    ...(maps.size && { maps: structuredClone(pick(doc.maps, maps)) }),
    ...(doc.animation && Object.keys(tracks).length && { animation: { ...structuredClone(doc.animation), tracks: structuredClone(tracks), clips: undefined } }),
    ...(doc.units && { units: doc.units }),
  };
  // A paste into another scene finds what it places in the same folder.
  const from = placedFilesOf(fragment).length ? placedScenes.using(doc) : undefined;
  if (from) fragment.placesFrom = from;
  return fragment;
}

/** The layers the copied nodes are on, with the layers holding those, and the default one. */
function layersOf(doc: SceneDocument, nodes: Record<Id, SceneNode>): Record<Id, Layer> {
  const keep = new Set<Id>([doc.currentLayer]);
  for (const n of Object.values(nodes)) {
    let l: Layer | undefined = doc.layers[n.layer];
    while (l && !keep.has(l.id)) {
      keep.add(l.id);
      l = l.parent ? doc.layers[l.parent] : undefined;
    }
  }
  return Object.fromEntries(Object.entries(doc.layers).filter(([id]) => keep.has(id)));
}

async function storage(): Promise<FileSystemDirectoryHandle> {
  return navigator.storage.getDirectory();
}

/** Copies the selected objects for Paste in any studio tab on this machine. */
export async function copyObjects(ids: Id[]): Promise<number> {
  const fragment = selectionDocument(ids);
  if (!fragment) {
    fileNotice.value = "Select objects to copy.";
    return 0;
  }
  const wrong = documentProblem(fragment, { limits: false });
  if (wrong) {
    fileNotice.value = `The selection couldn't be copied: ${wrong}.`;
    return 0;
  }
  try {
    const bytes = await sceneFile({ doc: fragment });
    const handle = await (await storage()).getFileHandle(FILE, { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes as unknown as ArrayBuffer);
    await writable.close();
  } catch (error) {
    fileNotice.value = `The selection couldn't be copied: ${error instanceof Error ? error.message : String(error)}.`;
    return 0;
  }
  const count = ids.filter((id) => model.doc.nodes[id]).length;
  const extra = Object.keys(fragment.nodes).length - count;
  fileNotice.value = `Copied ${count} ${count === 1 ? "object" : "objects"}${extra > 0 ? ` (and ${extra} they need)` : ""}: Ctrl+Shift+V pastes them in any studio tab.`;
  return count;
}

/** Pastes what was last copied, in this tab or another, where it stood. */
export async function pasteObjects(): Promise<boolean> {
  let bytes: Uint8Array;
  try {
    const file = await (await (await storage()).getFileHandle(FILE)).getFile();
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    fileNotice.value = "Nothing copied yet: Ctrl+Shift+C copies the selected objects.";
    return false;
  }
  const before = fileNotice.value;
  await mergeFile("Copied objects.3js", bytes, { frame: false });
  // A merge that failed says so in `problem`; one that rescaled says so in the notice: either is left to read.
  if (problem.value) return false;
  if (fileNotice.value === before) fileNotice.value = "Pasted where they were copied from.";
  return true;
}
