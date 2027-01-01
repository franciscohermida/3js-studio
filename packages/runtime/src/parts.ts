// A scene cooked as the parts a copy of it is hung from: each node's meshes in the node's own space, so what moves the node moves them. No page and
// no materials here, only a document in and geometry out: a worker can run it (the studio's does), and `Asset` runs it where it is.
import { cablesLaid, cookAsset, type CookedMesh, type CookHost, drawnFromParts, inOwnSpace, needsCook, nodeWorld, objectSpace, placed, switchedModifiers, valueCooksHere } from "@3js-studio/cook";
import { exposedObjects, giveInside, type Id, interfaceOf, isShown, metresPerUnit, type ObjectChanges, type Params, type Path, pathsOf, type SceneDocument, shownWith, type Transform, type Value, write } from "@3js-studio/scene";
import * as THREE from "three";

export interface NodeMesh {
  geometry: THREE.BufferGeometry;
  /** Its material's id; for one of a scene placed inside and cooked with this one, that scene's file before it (`Asset.material`). */
  material: Id;
  /** Where it stands in its node (metres), when that isn't the node's object space (`objectIn`): in the space its material reads. */
  at?: THREE.Matrix4;
  /** A graph's packed copies: where each stands, drawn as one InstancedMesh. */
  copies?: THREE.Matrix4[];
}
/** A light of a scene placed inside and cooked with this one: in metres, in its node. */
export interface NodeLight {
  type: string;
  params: Record<string, Value>;
  at: THREE.Matrix4;
  /** Its node, after those that place it, by "/" (`CookedLight.inside`). */
  inside: string;
}
/** Each node's meshes and lights. */
export interface Cooked {
  meshes: Map<Id, NodeMesh[]>;
  lights: Map<Id, NodeLight[]>;
  problems: string[];
}

/** Between a placed scene's file and the id of a material of it, in the key of a mesh's material. */
export const IN = "|";
const keyIn = (mesh: { material: Id; scene?: string }): Id => (mesh.scene ? mesh.scene + IN + mesh.material : mesh.material);

/** What an input or a clip can write in a scene, and so which nodes come and go, and which scenes it places are drawn from their own parts. */
export interface Outline {
  paths: ReadonlySet<Path>;
  /** The nodes that come and go: an input or a clip shows and hides them, or they are hidden and whoever places the scene may show them (it exposes them). */
  toggled: ReadonlySet<Id>;
  /** The nodes shown, or that can be. */
  shown: ReadonlySet<Id>;
  /** The nodes placing a scene that is drawn as a copy of its own, with the scene each places: one bent by a modifier is cooked with this scene. */
  live: ReadonlyMap<Id, string>;
}
export function outlineOf(doc: SceneDocument, sceneOf: CookHost["sceneOf"]): Outline {
  const paths = new Set([...interfaceOf(doc).inputs.flatMap((i) => (i.type === "trigger" ? [] : pathsOf(doc, i))), ...Object.values(doc.animation?.tracks ?? {}).map((t) => t.path)]);
  const toggled = new Set([...paths].flatMap((p) => /^node:([^/]+)\/hidden$/.exec(p)?.[1] ?? []).filter((id) => doc.nodes[id]));
  for (const { node } of exposedObjects(doc)) if (doc.nodes[node]?.hidden) for (const id of shownWith(doc, doc.nodes[node])) if (doc.nodes[id]!.hidden) toggled.add(id);
  const shown = new Set(Object.values(doc.nodes).flatMap((n) => (isShown(doc, toggled.has(n.id) ? { ...n, hidden: undefined } : n) ? [n.id] : [])));
  // One whose modifier an input switches on may be bent at any time.
  const switched = switchedModifiers(doc);
  const live = new Map<Id, string>();
  for (const id of shown) {
    const node = doc.nodes[id]!;
    const object = node.object ? doc.objects[node.object] : undefined;
    if (object?.base.kind === "scene" && !node.note && drawnFromParts(doc, object) && !object.modifiers.some((m) => switched.has(m)) && sceneOf?.(object.base.file)) live.set(id, object.base.file);
  }
  return { paths, toggled, shown, live };
}

/** Beside a document's paths, what a placement of the scene gives one that scene places in turn: values and changes over its own (`ChangesHere.inside`). */
export const INNER = "inside:";
export type Inner = { values?: Params; changes?: ObjectChanges };

/** Whether a path changes geometry of a scene's own: what it changes in a scene drawn from its own parts is that one's. */
export function cooksHere(doc: SceneDocument, path: Path): boolean {
  const object = path.startsWith(INNER) ? doc.nodes[path.slice(INNER.length)]?.object : /^object:([^/]+)\/base\/values\//.exec(path)?.[1];
  return object ? valueCooksHere(doc, object) : needsCook(doc, path);
}

/** A node scaled to nothing is cooked at its size: no geometry comes back from nothing, and its scale is its object's to have. */
function keepSize(doc: SceneDocument) {
  for (const { transform } of Object.values(doc.nodes)) if (transform.scale.includes(0)) transform.scale = transform.scale.map((v) => v || 1) as typeof transform.scale;
}

const STILL: Transform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
/** A node's object space (Max's axes, Z up, about its pivot, as the studio draws it and its materials read it) in the node's own, in metres. */
export function objectIn(doc: SceneDocument, id: Id): THREE.Matrix4 {
  const k = metresPerUnit(doc);
  const alone = { ...doc, nodes: { [id]: { ...doc.nodes[id]!, parent: null, transform: STILL } } };
  return new THREE.Matrix4().makeScale(k, k, k).multiply(objectSpace(alone, id)).multiply(new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k));
}

/**
 * Each node's meshes, in its object space, so what moves the node moves them: in metres, or in the scene's unit where the
 * material reads that space (CookedMesh.space). Of `written` only what changes this scene's own geometry counts: where things stand and
 * what is hidden is set on the objects. The scenes it places are left out, but those cooked with it (`Outline.live`).
 * `packed`: a graph's packed copies as instances, not in one mesh. `within`: this scene's own file, if it has one.
 */
export function cookParts(source: SceneDocument, written: Iterable<readonly [Path, Value]>, host: CookHost, { packed = true, within = [] }: { packed?: boolean; within?: readonly string[] } = {}): Cooked {
  const { toggled, live } = outlineOf(source, host.sceneOf);
  let doc = structuredClone(source);
  // A graph reads the scene as it stands, whatever is drawn apart or cooked only to be shown later.
  const world = new Set(Object.values(source.nodes).flatMap((n) => (isShown(source, n) ? [n.id] : [])));
  delete doc.asset;
  for (const id of toggled) delete doc.nodes[id]!.hidden;
  for (const [path, value] of written) {
    if (!cooksHere(source, path)) continue;
    if (path.startsWith(INNER)) {
      giveInside(doc, path.slice(INNER.length), value as Inner);
      continue;
    }
    try {
      write(doc, path, value);
    } catch {
      // Said by interfaceNotes.
    }
  }
  keepSize(doc);
  // Before the scenes it places are left out: a cable lies on those too.
  doc = cablesLaid(doc, host, within);
  for (const id of live.keys()) doc.nodes[id]!.hidden = true;
  // A graph's packed copies come as instances; nodes that share an object don't, since each is an object the game moves.
  const out = cookAsset(doc, host, { within, world, ...(packed && { instances: { clones: false } }) });
  const k = metresPerUnit(doc);
  const toMetres = new THREE.Matrix4().makeScale(k, k, k);
  const toUnits = new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k);
  /** From the scene into a node, in metres. */
  const intoPlace = (id: Id) => toMetres.clone().multiply(nodeWorld(doc, id)).multiply(toUnits).invert();
  const back = new Map<Id, THREE.Matrix4>();
  const intoNode = (id: Id) => {
    let m = back.get(id);
    if (!m) back.set(id, (m = toMetres.clone().multiply(objectSpace(doc, id)).multiply(toUnits).invert()));
    return m;
  };
  const meshes: Cooked["meshes"] = new Map();
  const lights: Cooked["lights"] = new Map();
  const seen = new Set<THREE.BufferGeometry>();
  const listOf = <T>(of: Map<Id, T[]>, node: Id): T[] => {
    let list = of.get(node);
    if (!list) of.set(node, (list = []));
    return list;
  };
  const add = (node: Id, mesh: CookedMesh, from?: THREE.Matrix4) => {
    const own = seen.has(mesh.geometry) ? mesh.geometry.clone() : mesh.geometry;
    seen.add(own);
    const list = listOf(meshes, node);
    const material = keyIn(mesh);
    if (mesh.space) {
      const at = intoPlace(node);
      if (from) at.multiply(from);
      list.push({ geometry: inOwnSpace({ geometry: own, space: mesh.space }), material, at: at.multiply(mesh.space) });
      return;
    }
    const into = from ? intoNode(node).clone().multiply(from) : intoNode(node);
    list.push({ geometry: placed(own, into), material });
  };
  for (const m of out.meshes) add(m.node, m);
  const mirror = new THREE.Matrix4().makeScale(-1, 1, 1);
  for (const g of out.instances) {
    const id = g.nodes[0]!;
    const into = intoNode(id);
    // Under a mirrored node three.js turns every face round, so the geometry is turned the other way, as `placed` turns a mesh's.
    const turned = into.determinant() < 0;
    const copies = g.matrices.map((m) => into.clone().multiply(m).multiply(turned ? mirror : new THREE.Matrix4()));
    listOf(meshes, id).push({ geometry: turned ? placed(g.geometry, mirror) : g.geometry, material: keyIn(g), copies });
  }
  // This scene's own lights are made from its document, where an input can reach them.
  const light = (l: (typeof out.lights)[number], from?: THREE.Matrix4) => {
    if (l.scene === undefined) return;
    const at = intoPlace(l.node);
    if (from) at.multiply(from);
    listOf(lights, l.node).push({ type: l.type, params: l.params, at: at.multiply(l.matrix), inside: l.inside! });
  };
  for (const l of out.lights) light(l);
  // A placed scene's piece hangs from the node that places it.
  for (const p of out.pieces) {
    for (const m of p.meshes) add(doc.objects[doc.nodes[p.node]?.object ?? ""]?.base.kind === "scene" ? p.node : m.node, m, p.pivot);
    for (const l of p.lights) light(l, p.pivot);
  }
  return { meshes, lights, problems: out.problems };
}
