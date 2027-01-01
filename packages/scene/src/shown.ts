// A shared scene as who may only look at it is given it (server/SceneRoom.ts): the scene, without what the people who make it wrote for each other
// and without what it says of the disk it was made on. Made where it is sent from: what a page is given, whoever looks can read, whatever the page
// shows of it.
//
// Left out: the notes, with everything on their layer, but for a drawing something else is made from, whose shape is kept without a word of it; what
// no object of the scene uses; the project folder it was made in; and of every file it names, the folders.
// Kept, being the scene itself: names (of objects, layers, materials, selection sets, cameras), what an asset publishes, the file an object was
// opened from by its name alone, which its geometry is found by, and what other apps keep on it (`extensions`), which an input may drive.
import { DEFAULT_LAYER, type Id, type MapRecord, type MaterialRecord, type ModifierRecord, type SceneDocument, type SceneNode, type SceneObject, stackState } from "./document.ts";
import { INSIDE } from "./exposed.ts";
import { NOTES_LAYER } from "./notes.ts";

/**
 * Whether who looks is given each part of a document, and of a node. A new part has to be answered for here before the types check, and one this
 * doesn't know (a later studio's) isn't given.
 */
export const SHOWN_PARTS: Record<keyof SceneDocument, boolean> = {
  format: true,
  v: true,
  nodes: true,
  objects: true,
  modifiers: true,
  layers: true,
  currentLayer: true,
  selectionSets: true,
  materials: true,
  maps: true,
  animation: true,
  packs: true,
  renderSettings: true,
  look: true,
  viewExposure: true,
  asset: true,
  activeGrid: true,
  bakeRecipes: true,
  extensions: true,
  units: true,
  // What people wrote for each other and for their agents.
  notes: false,
  // A folder on somebody's disk; what it places is said by each file's own name.
  placesFrom: false,
};
export const SHOWN_OF_NODE: Record<keyof SceneNode, boolean> = {
  id: true,
  name: true,
  parent: true,
  transform: true,
  object: true,
  layer: true,
  wireColor: true,
  hidden: true,
  frozen: true,
  material: true,
  objectOffset: true,
  lookAt: true,
  joint: true,
  handle: true,
  follows: true,
  background: true,
  group: true,
  render: true,
  bake: true,
  display: true,
  vray: true,
  piece: true,
  extensions: true,
  note: false,
};

const only = <T extends object>(of: T, shown: Record<keyof T, boolean>): T => Object.fromEntries(Object.entries(of).filter(([key]) => Object.hasOwn(shown, key) && shown[key as keyof T])) as T;
const kept = <T>(table: Record<Id, T>, keep: (id: Id, record: T) => boolean): Record<Id, T> => Object.fromEntries(Object.entries(table).filter(([id, record]) => keep(id, record)));

/** A full path on somebody's disk or network. */
const ON_A_DISK = /^(?:[A-Za-z]:(?:[\\/]|[^\\/:*?"<>|]+\\)|\\\\|file:|~[\\/]|\/(?:Users|home|root|Volumes|mnt|media|opt|srv|tmp|var|private)\/)/;
const isBytes = (text: string) => /^(?:data|blob):/.test(text);
/** What a file is called, wherever it is. */
const fileOf = (path: string): string => (isBytes(path) ? path : path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1));

/** Settings with every file named without its folders; the same object where none is. */
export function withoutFolders<T>(value: T, key = ""): T {
  if (typeof value === "string") return (ON_A_DISK.test(value) || key === "path" || key === "file" ? fileOf(value) : value) as T;
  if (typeof value !== "object" || value === null || (Array.isArray(value) && typeof value[0] === "number")) return value;
  let changed = false;
  const each = (v: unknown, k: string) => {
    const next = withoutFolders(v, k);
    if (next !== v) changed = true;
    return next;
  };
  const next = Array.isArray(value) ? value.map((v) => each(v, "")) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, each(v, k)]));
  return changed ? (next as T) : value;
}

/** Every text in some settings. */
function textsIn(value: unknown, each: (text: string) => void): void {
  if (typeof value === "string") each(value);
  else if (typeof value === "object" && value !== null && !(Array.isArray(value) && typeof value[0] === "number")) for (const v of Object.values(value)) textsIn(v, each);
}

/** What a material was read as from its file (`materialState`, packages/materials): its kind, its settings, and the same of each map in it, a text within a text. */
function stateShown(text: string): string {
  if (!text) return text;
  const [type, params, maps] = JSON.parse(text) as [string, unknown, [string, string][]];
  return JSON.stringify([type, withoutFolders(params), maps.map(([slot, m]) => [slot, stateShown(m)])]);
}
/** A material opened from a file, still known for the file's own as its maps are cut: it says what it was read as, their settings and all. */
function materialShown(m: MaterialRecord): MaterialRecord {
  const next = { ...m, params: withoutFolders(m.params) };
  if (m.file) {
    let state = "";
    try {
      state = stateShown(m.file.state);
    } catch {
      // Not as this studio writes it: the record draws, not the file's own material.
    }
    next.file = { ...m.file, state };
  }
  return next;
}

/** The document as who only looks is given it. The one it is made from is left as it is; what they have in common is shared, not copied. */
export function shownDocument(doc: SceneDocument): SceneDocument {
  const notesLayers = new Set<Id>(Object.hasOwn(doc.layers, NOTES_LAYER) ? [NOTES_LAYER] : []);
  for (let more = notesLayers.size > 0; more; ) {
    more = false;
    for (const l of Object.values(doc.layers)) if (l.parent && notesLayers.has(l.parent) && !notesLayers.has(l.id)) more = !!notesLayers.add(l.id);
  }
  const isNote = (n: SceneNode) => n.note !== undefined || notesLayers.has(n.layer);
  const node = (id: Id | null | undefined) => (id && Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined);

  // A mark is still needed where something of the scene hangs on it, for its place, or is made from it (a path, a cutter, what a graph takes), for its
  // shape: that much of it is kept, and hidden as nothing drew it.
  const places = new Set<Id>();
  const shapes = new Set<Id>();
  const used = new Set<Id>();
  // The first of a name, as a graph takes it.
  const byName = new Map(Object.values(doc.nodes).map((n) => [n.name, n.id] as const).reverse());
  const named = new Set<Id>();
  const hold = (id: Id | null | undefined): void => {
    const n = node(id);
    if (!n || !isNote(n) || places.has(n.id)) return;
    places.add(n.id);
    hangsOn(n);
  };
  const hangsOn = (n: SceneNode) => (hold(n.parent), hold(n.lookAt), hold(n.follows?.point.split(INSIDE, 1)[0]));
  const madeFrom = (id: Id): void => {
    const n = node(id);
    if (!n || !isNote(n) || shapes.has(id)) return;
    hold(id);
    shapes.add(id);
    use(n.object);
  };
  const use = (id: Id | null | undefined): void => {
    if (!id || used.has(id) || !Object.hasOwn(doc.objects, id)) return;
    used.add(id);
    const o = doc.objects[id]!;
    if (o.base.kind === "reference") use(o.base.object);
    // A graph may take an object by its name.
    const graph = o.base.kind === "graph";
    const each = (text: string) => {
      use(text);
      madeFrom(text.split(INSIDE, 1)[0]!);
      const id = graph ? byName.get(text) : undefined;
      if (id && isNote(doc.nodes[id]!)) (named.add(id), madeFrom(id));
    };
    textsIn(o.base, each);
    for (const m of o.modifiers) if (Object.hasOwn(doc.modifiers, m)) textsIn(doc.modifiers[m]!.params, each);
  };
  for (const n of Object.values(doc.nodes)) if (!isNote(n)) (hangsOn(n), use(n.object));
  const ofScene = new Set(Object.values(doc.nodes).flatMap((n) => (!isNote(n) && n.object ? [n.object] : [])));

  const nodes: Record<Id, SceneNode> = {};
  for (const [id, n] of Object.entries(doc.nodes)) {
    if (!isNote(n)) {
      nodes[id] = only(n, SHOWN_OF_NODE);
      if (n.background) nodes[id].background = { ...n.background, image: withoutFolders(n.background.image, "file") };
    } else if (places.has(id)) {
      const shape = shapes.has(id) && { object: n.object, hidden: true, ...(n.material && { material: n.material }) };
      nodes[id] = { id, name: named.has(id) ? n.name : "", parent: n.parent, transform: n.transform, object: null, layer: DEFAULT_LAYER, wireColor: n.wireColor, ...(n.lookAt && { lookAt: n.lookAt }), ...(n.follows && { follows: n.follows }), ...shape };
    }
  }

  // What nothing here uses goes: the rest of the marks, and what a node taken out by hand left behind.
  const objects = kept(doc.objects, (id) => used.has(id));
  const stacked = new Set(Object.values(objects).flatMap((o) => o.modifiers));
  const modifiers: Record<Id, ModifierRecord> = {};
  for (const [id, m] of Object.entries(doc.modifiers)) if (stacked.has(id)) modifiers[id] = { ...m, params: withoutFolders(m.params) };

  const layers = kept(doc.layers, (id) => !notesLayers.has(id));
  const next: SceneDocument = { ...only(doc, SHOWN_PARTS), nodes, objects, modifiers, layers, currentLayer: notesLayers.has(doc.currentLayer) ? DEFAULT_LAYER : doc.currentLayer };
  for (const [id, o] of Object.entries(objects)) {
    objects[id] = objectShown(o, doc, next);
    // A drawing's own words.
    if (o.base.kind === "spline" && o.base.label && !ofScene.has(id)) objects[id].base = { kind: "spline", shape: o.base.shape };
  }
  if (doc.materials) next.materials = Object.fromEntries(Object.entries(doc.materials).map(([id, m]) => [id, materialShown(m)]));
  if (doc.maps) next.maps = Object.fromEntries(Object.entries(doc.maps).map(([id, m]): [Id, MapRecord] => [id, { ...m, params: withoutFolders(m.params) }]));

  const goneNode = (id: unknown) => typeof id === "string" && Object.hasOwn(doc.nodes, id) && !Object.hasOwn(nodes, id);
  /** Whether a path leads into something that isn't here. */
  const gone = (path: string) => {
    const [, kind, id] = /^(node|object|modifier|layer):([^/]+)/.exec(path) ?? [];
    return !!id && ({ node: goneNode(id), object: !Object.hasOwn(objects, id), modifier: !Object.hasOwn(modifiers, id), layer: notesLayers.has(id) } as Record<string, boolean>)[kind!]!;
  };
  if (doc.selectionSets) next.selectionSets = doc.selectionSets.map((s) => ({ ...s, nodes: s.nodes.filter((id) => !goneNode(id)) }));
  if (doc.animation) next.animation = { ...doc.animation, tracks: kept(doc.animation.tracks, (_, t) => !gone(t.path)) };
  if (doc.asset) next.asset = { ...doc.asset, exposed: doc.asset.exposed.filter((e) => !gone(e.path)), ...(doc.asset.objects && { objects: doc.asset.objects.filter((o) => !goneNode(o.node)) }) };
  if (goneNode(doc.activeGrid)) delete next.activeGrid;
  return next;
}

function objectShown(o: SceneObject, was: SceneDocument, now: SceneDocument): SceneObject {
  const base = "params" in o.base ? { ...o.base, params: withoutFolders(o.base.params) } : o.base.kind === "graph" ? { ...o.base, graph: { ...o.base.graph, nodes: Object.fromEntries(Object.entries(o.base.graph.nodes).map(([id, n]) => [id, { ...n, params: withoutFolders(n.params) }])) } } : o.base;
  // Its stack is still what its file had, where it was.
  const cut = o.imported && o.modifiers.some((id) => was.modifiers[id]?.params !== now.modifiers[id]?.params) && o.imported.state === stackState(was, o);
  return { ...o, base, ...(cut && { imported: { ...o.imported!, state: stackState(now, o) } }) };
}
