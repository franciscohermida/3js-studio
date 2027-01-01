// A scene in a game. `loadAsset` cooks it once; `make` gives a copy of it, a three.js object with the scene's own
// hierarchy (each node an object by its name, standing at its pivot) and what the scene publishes: `inputs` to set,
// events to `send`, `state` to read, clips to `play`.
//
// A scene it places is a copy of its own inside this one (`placed`), driven by the values this one gives it, at any depth: every copy of one scene
// shares the geometry it was cooked to, each in a state of its own. Only a placement bent by a modifier is cooked with the scene that places it.
//
// It never locks the game out. The objects and materials are ordinary ones the game may change at any time: the
// runtime writes to one only in the frame an input it follows changes, so what the game sets stays until then. What the
// game wants for itself it takes by name (`takeOver`), and nothing here writes to that until it is given back.
import { cablesLaid, type CookHost, loadModifiers, MAX_TO_THREE, needsCook } from "@3js-studio/cook";
import { baseObjectOf, changesHere, changesOver, clickOn, exposedObjects, type Id, initialValues, inputGiving, type InputValue, inputValue, type InputValues, interfaceNotes, interfaceOf, isShown, lightsWherePlaced, metresPerUnit, nodesDriven, type ObjectChanges, type Path, pathsOf, peek, type SceneDocument, type SceneInput, type SceneInterface, type SceneNode, type Value, valuePath, wants, writerOf } from "@3js-studio/scene";
import * as THREE from "three";

import { Carried, carriedNodes } from "./carried.ts";
import { Clips } from "./clips.ts";
import { type ControlEvents, Controls } from "./controls.ts";
import { undrivable } from "./drivable.ts";
import { Grab, type GrabOptions, Handle, type Held } from "./grab.ts";
import { LIGHT_SETTINGS, lightFor, lightOf, type MadeLight } from "./lights.ts";
import { plainMaterial, wearer } from "./materials.ts";
import { type Cooked, cookParts, cooksHere, IN, INNER, type Inner, type NodeMesh, objectIn, outlineOf } from "./parts.ts";

export interface AssetOptions {
  /**
   * A material for one of the scene's, by its id: the game's own, or `materialFor` of `@3js-studio/materials`, which draws it
   * as the studio does. Null, or left out, for a plain one from its settings. The ids are this asset's own (its materials
   * and maps stand apart from another scene's that has the same ones); `doc.materials[id].name` is the scene's name for it.
   * A material of a scene this one places comes with that scene's document; one a generator of the
   * app's names is asked for by that name, with no record of it.
   */
  material?(doc: SceneDocument, id: Id): THREE.Material | THREE.Material[] | null;
  /** A material of a scene this one places, by that scene's file and its own id there. Left out, `material` is asked for it as for any. */
  placedMaterial?(file: string, id: Id): THREE.Material | THREE.Material[] | null;
  /** The scene's lights with it (the default), or the game's own light only. */
  lights?: boolean;
  /** The app's generators and placed scenes, as the cooker takes them. */
  host?: Partial<CookHost>;
}

const NO_HOST: CookHost = { guidesOf: () => undefined, cookParts: () => null };
/** What a copy wears that something else dresses (`CopyOptions.bare`). */
const UNWORN = new THREE.MeshBasicMaterial();

/** Whether two matrices say one place: worked out again after its node moved, it differs in the last digits. */
const alike = (a?: THREE.Matrix4, b?: THREE.Matrix4) => !!a && !!b && a.elements.every((v, i) => Math.abs(v - b.elements[i]!) <= 1e-6 * Math.max(1e-3, Math.abs(v)));

/** Stands an object by a matrix, as a place, a turn and a scale the game can change; whole where those can't hold it (sheared by what it hangs from). */
function stand(mesh: THREE.Object3D, by: THREE.Matrix4): void {
  by.decompose(mesh.position, mesh.quaternion, mesh.scale);
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = mesh.matrix.elements.every((v, i) => Math.abs(v - by.elements[i]!) < 1e-6);
  if (!mesh.matrixAutoUpdate) mesh.matrix.copy(by);
}

/** What hangs a cooked mesh in its node: an InstancedMesh for a graph's packed copies. */
function meshOf({ geometry, copies }: NodeMesh, material: THREE.Material | THREE.Material[]): THREE.Mesh {
  if (!copies) return new THREE.Mesh(geometry, material);
  const mesh = new THREE.InstancedMesh(geometry, material, copies.length);
  setCopies(mesh, copies);
  return mesh;
}
function setCopies(mesh: THREE.InstancedMesh, copies: THREE.Matrix4[]): void {
  copies.forEach((m, k) => mesh.setMatrixAt(k, m));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.boundingBox = mesh.boundingSphere = null;
}
/** Each copy's own buffer of places, apart from the geometry it may share. */
const letGo = (mesh: THREE.Mesh) => void (mesh instanceof THREE.InstancedMesh && mesh.dispose());

/** Reads and cooks a scene: its document, or the address of its file. */
export async function loadAsset(scene: SceneDocument | string, options: AssetOptions = {}): Promise<Asset> {
  const [doc] = await Promise.all([typeof scene === "string" ? fetch(scene).then((r) => (r.ok ? (r.json() as Promise<SceneDocument>) : Promise.reject(new Error(`${scene}: ${r.status}`)))) : scene, loadModifiers()]);
  return new Asset(doc, options);
}

/** A document whose materials and maps have ids no other's have: `materialFor` keeps one material an id, whichever document asks. */
function withOwnMaterials(doc: SceneDocument, mark: string): SceneDocument {
  const own = (wire: string) => {
    const [id = "", ...output] = wire.split("#");
    return [doc.maps?.[id] || doc.materials?.[id] ? id + mark : id, ...output].join("#");
  };
  const marked = <T extends { id: Id; maps?: Record<string, Id> }>(records: Record<Id, T> | undefined) =>
    records && Object.fromEntries(Object.values(records).map((x) => [x.id + mark, { ...x, id: x.id + mark, ...(x.maps && { maps: Object.fromEntries(Object.entries(x.maps).map(([slot, wire]) => [slot, wire && own(wire)])) }) }]));
  return { ...doc, materials: marked(doc.materials), maps: marked(doc.maps) };
}
let assets = 0;

/** The scene cooked with its inputs one way: held while a copy shows it. */
interface Variant extends Cooked {
  key: string;
  users: number;
}
const freed = (v: Cooked) => [...v.meshes.values()].flat().forEach((m) => m.geometry.dispose());

/** The scenes that scenes place, one asset for each file, so what places one again, however deep, shares what it is drawn with. */
export class AssetPool {
  readonly #assets = new Map<string, Asset | null>();
  /** `packed`: a graph's packed copies as one instanced draw (the default), or in one mesh. */
  constructor(
    readonly options: AssetOptions,
    readonly packed = true,
  ) {}
  /** A scene by its file; null for one the app hasn't. */
  of(file: string): Asset | null {
    let asset = this.#assets.get(file);
    if (asset === undefined) {
      const doc = this.options.host?.sceneOf?.(file) ?? null;
      this.#assets.set(file, (asset = doc && new Asset(doc, this.options, { file, pool: this })));
    }
    return asset;
  }
  /**
   * Lets go of a scene whose file was read, for the first time or again, and of those that place it, however deep: `of` makes them anew. Copies made of
   * them stand until they are disposed.
   */
  forget(file: string): void {
    for (const [other, asset] of [...this.#assets]) {
      if (other !== file && !(asset && this.#places(asset.doc, file))) continue;
      this.#assets.delete(other);
      asset?.sweep();
    }
  }
  /** Whether a scene places a file at any depth: through one it is cooked with too, which has no asset here. */
  #places(doc: SceneDocument, file: string, seen = new Set<string>()): boolean {
    return Object.values(doc.objects).some(({ base }) => {
      if (base.kind !== "scene" || seen.has(base.file)) return false;
      if (base.file === file) return true;
      seen.add(base.file);
      const inner = this.#assets.get(base.file)?.doc ?? this.options.host?.sceneOf?.(base.file);
      return !!inner && this.#places(inner, file, seen);
    });
  }
  /** Frees what was cooked and no copy shows. */
  sweep(): void {
    for (const asset of this.#assets.values()) asset?.sweep();
  }
  /** Asks for every material again at the next copy: what gave them may have others by now. */
  askMaterials(): void {
    for (const asset of this.#assets.values()) asset?.askMaterials();
  }
  dispose(): void {
    for (const asset of this.#assets.values()) asset?.dispose();
    this.#assets.clear();
  }
}

export interface CopyOptions {
  /** What a placement gives the scene: its inputs' values and its exposed settings'. Those left out are the scene's own. */
  values?: Record<string, Value>;
  /** What a placement does to the objects the scene exposes: moved, hidden, or given values of their own. */
  changes?: ObjectChanges;
  /** The files of the scenes round it, outermost first, and its own: none is placed inside again. */
  within?: readonly string[];
  /** Wears no materials and changes none: for one that dresses the meshes itself (the studio's own drawing of a placement). */
  bare?: boolean;
  /** Made with no geometry yet, so where its parts and lights stand is known at once: `cook` brings it. */
  later?: boolean;
}

/** What a placement says of the scene it places. */
export type Given = Pick<CopyOptions, "values" | "changes">;

/** A cooked scene, to make copies of: they share its geometry, and the materials no input changes. */
export class Asset {
  readonly interface: SceneInterface;
  /** What couldn't be cooked, and what the interface asks for that a game can't have. */
  readonly problems: string[] = [];
  /** The nodes a copy has an object for, parents first. */
  readonly nodes: SceneNode[] = [];
  /** The materials an input or a clip changes: each copy has its own. */
  readonly ownMaterials = new Set<Id>();
  /** Every path the inputs write, as they start. */
  readonly start: ReadonlyMap<Path, Value>;
  /** The nodes that come and go (`Outline.toggled`). */
  readonly toggled: ReadonlySet<Id>;
  /** The nodes shown, or that can be. */
  readonly shown: ReadonlySet<Id>;
  /** The nodes placing a scene that is a copy of its own in each copy of this one, with the file each places. */
  readonly live: ReadonlyMap<Id, string>;
  /** The scenes it places. */
  readonly pool: AssetPool;
  /** Its document with every cable laid, one that no studio has laid among them. */
  readonly laid: SceneDocument;
  /** Its own file, for one a scene places; "" for the scene loaded. */
  readonly file: string;
  readonly #host: CookHost;
  readonly #writers = new Map<SceneInput, ReturnType<typeof writerOf>>();
  readonly #variants = new Map<string, Variant>();
  /** What it holds for the copies to come. */
  readonly #held: [Asset, Variant][] = [];
  readonly #cooks = new Map<Path, boolean>();
  readonly #materials = new Map<Id, THREE.Material | THREE.Material[]>();
  readonly #mark = `@asset${++assets}`;
  /** This scene's document ("") and those it places by their files, with materials and maps of their own ids. */
  readonly #ownDocs = new Map<string, { doc: SceneDocument; mark: string } | null>();

  /** `placed`: made by a pool, for the scenes that place it. */
  constructor(
    readonly doc: SceneDocument,
    readonly options: AssetOptions,
    placed?: { file: string; pool: AssetPool },
  ) {
    this.file = placed?.file ?? "";
    this.pool = placed?.pool ?? new AssetPool(options);
    this.#host = { ...NO_HOST, ...options.host };
    this.interface = interfaceOf(doc);
    this.laid = cablesLaid(doc, this.#host, this.file ? [this.file] : []);
    for (const i of this.interface.inputs) if (i.type !== "trigger") this.#writers.set(i, writerOf(doc, i));
    this.start = this.written().written;
    const { paths, toggled, shown, live } = outlineOf(doc, this.#host.sceneOf);
    this.toggled = toggled;
    this.live = live;
    this.shown = shown;
    for (const path of paths) {
      const id = /^material:([^/]+)\//.exec(path)?.[1];
      if (id && doc.materials?.[id]) this.ownMaterials.add(id);
    }
    // The nodes shown with an object on them (one with nothing to draw yet may have it at the next cook, and a helper is a
    // place the game can find by name), those an input or a clip moves, and every node they hang from.
    // One it exposes, or a handle, is there to be moved and found, a group as much as a mesh.
    const wanted = new Set<Id>([...nodesDriven([...paths]), ...exposedObjects(doc).map((e) => e.node), ...Object.values(doc.nodes).flatMap((n) => (n.handle ? [n.id] : [])), ...carriedNodes(doc)]);
    for (const id of shown) if (doc.nodes[id]!.object) wanted.add(id);
    const taken = new Set<Id>();
    const take = (id: Id | null) => {
      const node = id ? doc.nodes[id] : undefined;
      if (!node || taken.has(node.id)) return;
      taken.add(node.id);
      take(node.parent);
      this.nodes.push(node);
    };
    for (const id of wanted) take(id);
    // One a scene places is cooked as that one asks for it.
    if (placed) return;
    this.walk(
      {},
      [],
      (asset, written, _, say) => {
        for (const note of asset.notes()) say(note);
        this.#held.push([asset, asset.take(written)]);
      },
      (problem) => this.problems.push(problem),
    );
  }

  /** A copy to put in the game. */
  make(): AssetCopy {
    return this.copy();
  }
  /** A copy as a scene that places this one has it. */
  copy(options: CopyOptions = {}): AssetCopy {
    return new AssetCopy(this, options);
  }

  /** What an input's value writes. */
  writer(input: SceneInput): ReturnType<typeof writerOf> {
    return this.#writers.get(input)!;
  }

  /**
   * Every path the inputs write at these values (one left out as the scene starts it), the exposed settings given, and what is changed of the objects it
   * exposes; and what of it can't be. What is for a scene inside this one goes by `inside:<node>` (INNER).
   */
  written(values: Record<string, Value> = {}, changes?: ObjectChanges): { written: Map<Path, Value>; problems: string[] } {
    const written = new Map<Path, Value>();
    const problems: string[] = [];
    const first = initialValues(this.interface);
    for (const [input, write] of this.#writers) {
      const given = Object.hasOwn(values, input.key) ? inputValue(input, values[input.key]) : first[input.key];
      if (given === undefined) problems.push(`${input.key} takes ${wants(input)}, not ${JSON.stringify(values[input.key])}`);
      write(given ?? first[input.key]!, (path, v) => void written.set(path, v));
    }
    for (const e of this.doc.asset?.exposed ?? []) if (Object.hasOwn(values, e.key)) {
      const place = /\/transform\/(position|rotation|scale)$/.exec(e.path);
      const v = values[e.key]!;
      if (peek(this.doc, e.path.split("/")[0]!) === undefined) problems.push(`the exposed setting ${e.key} sets ${e.path}, which isn't there`);
      else if (place && !(Array.isArray(v) && v.length === (place[1] === "rotation" ? 4 : 3) && v.every(Number.isFinite))) problems.push(`the exposed setting ${e.key} takes ${place[1] === "rotation" ? "four" : "three"} numbers, not ${JSON.stringify(v)}`);
      else written.set(e.path, v);
    }
    const own = this.changed(changes);
    for (const [path, v] of own.changed) written.set(path, v);
    return { written, problems: [...problems, ...own.problems] };
  }
  /** What changes to the objects this scene exposes write in it, and those of them that do nothing. */
  changed(changes: ObjectChanges | undefined): { changed: Map<Path, Value>; problems: string[] } {
    const { writes, inside, idle } = changesHere(this.doc, changes);
    for (const [node, own] of inside) writes.set(INNER + node, own as Value);
    return { changed: writes, problems: idle.map((i) => `what was changed of ${changes![i.key]?.name ?? i.key} does nothing: ${i.why}`) };
  }

  /** The scenes drawn as copies of their own in this one, with what it gives each once `written` is. */
  placements(written: ReadonlyMap<Path, Value>): ({ node: SceneNode; file: string } & Given)[] {
    return [...this.live].map(([id, file]) => ({ node: this.doc.nodes[id]!, file, ...this.given(id, written) }));
  }
  /** What one of them is given. */
  given(id: Id, written: ReadonlyMap<Path, Value>): { values: Record<string, Value>; changes?: ObjectChanges } {
    const object = this.doc.objects[this.doc.nodes[id]!.object!]!;
    const base = object.base.kind === "scene" ? object.base : undefined;
    const values = { ...base?.values };
    const under = `object:${object.id}/base/values/`;
    for (const [path, v] of written) if (path.startsWith(under)) values[path.slice(under.length)] = v;
    const own = written.get(INNER + id) as Inner | undefined;
    return { values: { ...values, ...own?.values }, changes: changesOver(base?.changes, own?.changes) };
  }

  /**
   * This scene as it is given, then each it draws a copy of, at any depth, with those it is given there: what each is cooked from, where it is
   * (the nodes that place it, from the outermost, by "/"; "" for this one), and what is wrong, said by who places it.
   */
  walk({ values, changes }: Given, within: readonly string[], visit: (asset: Asset, written: ReadonlyMap<Path, Value>, at: string, say: (problem: string) => void) => void, say: (problem: string) => void = () => {}, at = ""): void {
    const { written, problems } = this.written(values, changes);
    visit(this, written, at, say);
    for (const p of [...problems, ...(this.variant(written)?.problems ?? [])]) say(p);
    for (const { node, file, ...given } of this.placements(written)) {
      if (within.includes(file)) say(`${node.name}: places ${file}, which places what places it (${[...within, file].join(" → ")})`);
      else this.pool.of(file)?.walk(given, [...within, file], visit, (p) => say(`${node.name} (${file}): ${p}`), at ? `${at}/${node.id}` : node.id);
    }
  }

  /** What the interface asks for that a game can't have. */
  notes(): string[] {
    const { doc } = this;
    const out = [...interfaceNotes(doc)];
    for (const i of this.#writers.keys()) for (const path of new Set(pathsOf(doc, i))) {
      const why = undrivable(doc, path, { lights: this.options.lights, material: (id) => this.material(id) });
      if (why) out.push(`${i.key} sets ${path}: ${why}`);
    }
    // Eased, what needs the cooker would stand still until the game cooks it.
    for (const part of this.interface.parts ?? [])
      for (const key of new Set(part.states.flatMap((s) => Object.keys(s.values)))) {
        const input = this.interface.inputs.find((i) => i.key === key)!;
        const path = pathsOf(doc, input).find((p) => needsCook(doc, p, this.#host.sceneOf));
        if (path) out.push(`${part.key} sets ${key}, which changes geometry (${path}): it shows only once cooked${path.startsWith("node:") ? "; a cutter linked under what it cuts would move with it" : ""}`);
      }
    return out;
  }

  /** A node's object space (Max's axes, Z up, about its pivot, as the studio draws it and its materials read it) in the node's own, in metres. */
  objectIn(id: Id): THREE.Matrix4 {
    return objectIn(this.doc, id);
  }

  /** A node's light, made for a copy; null for none, one the game makes none of, or one that stays with its own scene where this one is placed. */
  light(node: SceneNode): MadeLight | null {
    const light = this.options.lights === false ? null : lightOf(this.doc, node.object);
    if (!light || !this.shown.has(node.id) || (this.file && !lightsWherePlaced(light.type, light.params))) return null;
    return lightFor(light.type, light.params, metresPerUnit(this.doc));
  }

  /** Whether a path changes geometry of this scene's own (`cooksHere`), remembered. */
  cooks(path: Path): boolean {
    let is = this.#cooks.get(path);
    if (is === undefined) this.#cooks.set(path, (is = cooksHere(this.doc, path)));
    return is;
  }
  /** Of what is written, what this scene's own geometry is cooked from. */
  shaping(written: ReadonlyMap<Path, Value>): [Path, Value][] {
    return [...written].filter(([path]) => this.cooks(path)).sort(([a], [b]) => (a < b ? -1 : 1));
  }
  /** Its geometry with these written, where it is cooked already. */
  variant(written: ReadonlyMap<Path, Value>): Cooked | null {
    return this.#variants.get(JSON.stringify(this.shaping(written))) ?? null;
  }
  /** Its geometry with these written, cooked now if nothing shows it yet; `letGo` when it is no longer drawn. */
  take(written: ReadonlyMap<Path, Value>): Variant {
    const shaping = this.shaping(written);
    const key = JSON.stringify(shaping);
    let variant = this.#variants.get(key);
    if (!variant) this.#variants.set(key, (variant = { key, users: 0, ...cookParts(this.doc, shaping, this.#host, { packed: this.pool.packed, within: this.file ? [this.file] : [] }) }));
    variant.users++;
    return variant;
  }
  letGo(variant: Variant): void {
    if (--variant.users) return;
    if (this.#variants.get(variant.key) === variant) this.#variants.delete(variant.key);
    freed(variant);
  }
  /** Its geometry with these written, cooked somewhere else (`cookParts` in a worker): `take` then finds it. */
  give(written: ReadonlyMap<Path, Value>, cooked: Cooked): void {
    const key = JSON.stringify(this.shaping(written));
    if (this.#variants.has(key)) freed(cooked);
    else this.#variants.set(key, { key, users: 0, ...cooked });
  }
  /** Frees what was cooked and no copy shows. */
  sweep(): void {
    for (const [key, v] of this.#variants)
      if (!v.users) {
        this.#variants.delete(key);
        freed(v);
      }
  }
  /** `AssetPool.askMaterials`, for one scene. */
  askMaterials(): void {
    this.#materials.clear();
  }

  /** One of the scene's materials, shared by the copies: a Multi/Sub-Object's are a list, one for each material ID. */
  material(id: Id): THREE.Material | THREE.Material[] {
    let made = this.#materials.get(id);
    if (!made) {
      const at = id.lastIndexOf(IN);
      const [file, own] = at < 0 ? ["", id] : [id.slice(0, at), id.slice(at + IN.length)];
      const from = this.#ownDoc(file);
      const record = from?.doc.materials?.[own + from.mark];
      const whose = file || this.file;
      made = (whose && this.options.placedMaterial ? this.options.placedMaterial(whose, own) : from && this.options.material?.(from.doc, own + from.mark)) || (record ? plainMaterial(record) : new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
      this.#materials.set(id, made);
    }
    return made;
  }
  #ownDoc(file: string) {
    let own = this.#ownDocs.get(file);
    if (own === undefined) {
      const doc = file ? this.options.host?.sceneOf?.(file) : this.doc;
      const mark = file ? `${this.#mark}.${this.#ownDocs.size}` : this.#mark;
      this.#ownDocs.set(file, (own = doc ? { doc: withOwnMaterials(doc, mark), mark } : null));
    }
    return own;
  }

  dispose(): void {
    // Freed though a copy still shows it: the renderer has it back at the next draw.
    for (const v of this.#variants.values()) freed(v);
    for (const [asset, v] of this.#held.splice(0)) asset.letGo(v);
    if (!this.file) this.pool.dispose();
    // The game's own, given by `material`, are the game's to dispose.
    if (!this.options.material) for (const m of [...this.#materials.values()].flat()) m.dispose();
  }
}

interface Setter {
  owner: Id;
  /** Undefined: a setting the scene leaves out, as it leaves it. */
  set(value: Value | undefined): void;
}
/** What a scene has a path at with nothing written; undefined for a setting its document leaves out. */
const startOf = (doc: SceneDocument, path: Path): Value | undefined => (peek(doc, path) as Value | undefined) ?? (path.endsWith("/hidden") ? false : undefined);
export interface CopyEvents extends ControlEvents {
  /** A clip played to its end. */
  ended: { clip: string };
}

/** What a click on a copy sets off (`AssetCopy.click`). */
export interface Clicked {
  /** The copy whose control it is: the one asked, or one of a scene placed inside it. */
  copy: AssetCopy;
  /** The event sent, or the switch turned over. */
  key: string;
  /** The object that takes the click, by its name: the one hit, or one it is linked under. */
  on: string;
}

/** Whether an object is drawn, as far as `visible` says: a ray hits it either way. */
function isSeen(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** One copy of a scene in the game: `object` goes in the game's scene, `update` is called each frame. */
export class AssetCopy {
  readonly object = new THREE.Group();
  readonly #controls: Controls;
  readonly #nodes = new Map<Id, THREE.Object3D>();
  readonly #meshes = new Map<Id, { mesh: THREE.Mesh; material: Id; at?: THREE.Matrix4 }[]>();
  readonly #lights = new Map<Id, MadeLight>();
  /** Those of a placed scene cooked with this one, which nothing drives. */
  readonly #cookedLights = new Map<Id, MadeLight[]>();
  readonly #materials = new Map<Id, THREE.Material>();
  /** What sets each path, and whose each is. */
  readonly #setters = new Map<Path, Setter[]>();
  /** What was last written of every path. */
  readonly #written: Map<Path, Value>;
  /** What of that is a placement's changes to the objects the scene exposes: where those stand, whatever its document says. */
  #changed: ReadonlyMap<Path, Value>;
  readonly #placed = new Map<Id, AssetCopy>();
  /** The copies inside that a click has set going: this one's `update` moves them on until they rest. */
  readonly #going = new Set<AssetCopy>();
  /** The game moves this one on itself. */
  #ownUpdate = false;
  /** The nodes an input or a clip has hidden. */
  readonly #hidden = new Set<Id>();
  /** Whether the node this one is placed by is shown. */
  #up = true;
  readonly #bare: boolean;
  #variant: Variant;
  /** Each driven material's settings as they are now. */
  readonly #params: Record<Id, Record<string, Value>> = {};
  readonly #taken = new Set<Id>();
  readonly #clips: Clips;
  readonly #ended = new Set<(event: CopyEvents["ended"]) => void>();
  #needsCook = false;
  /** What goes with a point of it. */
  readonly #carried: Carried;

  /** Made by `Asset.make`. */
  constructor(
    readonly asset: Asset,
    { values = {}, changes, within = [], bare = false, later = false }: CopyOptions = {},
  ) {
    const { doc } = asset;
    const k = metresPerUnit(doc);
    this.#bare = bare;
    this.#written = asset.written(values, changes).written;
    this.#changed = asset.changed(changes).changed;
    this.#variant = later ? { key: "", users: Infinity, meshes: new Map(), lights: new Map(), problems: [] } : asset.take(this.#written);
    this.#needsCook = later;
    for (const node of asset.nodes) {
      const o = new THREE.Group();
      o.name = node.name;
      o.position.fromArray(node.transform.position).multiplyScalar(k);
      o.quaternion.fromArray(node.transform.rotation);
      o.scale.fromArray(node.transform.scale);
      (this.#nodes.get(node.parent ?? "") ?? this.object).add(o);
      this.#nodes.set(node.id, o);
      // An app's own data on the node, for the game to read as the scene changes it.
      Object.assign(o.userData, structuredClone(node.extensions ?? {}));
      const made = asset.light(node);
      if (made) {
        made.light.name = node.name;
        made.light.applyMatrix4(asset.objectIn(node.id));
        o.add(made.light);
        this.#lights.set(node.id, made);
      }
    }
    for (const id of asset.toggled) if (doc.nodes[id]!.hidden) this.#hidden.add(id);
    this.#hang(this.#variant);
    for (const { node, file, ...given } of asset.placements(this.#written)) {
      const inner = within.includes(file) ? null : asset.pool.of(file);
      if (!inner) continue;
      const copy = inner.copy({ ...given, within: [...within, file], bare, later });
      // The placed scene's axes are three's, about the pivot of the object that places it.
      stand(copy.object, asset.objectIn(node.id).multiply(MAX_TO_THREE.clone().invert()));
      this.#nodes.get(node.id)!.add(copy.object);
      this.#placed.set(node.id, copy);
    }
    this.#clips = new Clips(
      doc,
      (path, value) => this.#write(path, value),
      (clip) => this.#ended.forEach((listener) => listener({ clip })),
    );
    this.#controls = new Controls(asset.interface, (input, value) => this.#apply(input, value), this.#inputsIn(values));
    for (const id of asset.toggled) this.#refresh(id);
    // As the scene starts, whatever its document was left at.
    for (const [path, value] of [...this.#written]) this.#write(path, value);
    this.#carried = new Carried({ copy: this, taken: (id) => this.#taken.has(id) });
    this.carry(0);
  }

  /** Those of some values that are inputs of the scene, as they take them. */
  #inputsIn(values: Record<string, Value>): InputValues {
    return Object.fromEntries(this.asset.interface.inputs.flatMap((i) => (Object.hasOwn(values, i.key) ? [[i.key, inputValue(i, values[i.key])] as const] : [])).filter((e): e is [string, InputValue] => e[1] !== undefined));
  }

  /** The copies inside this one, by the node that places each. */
  get placed(): ReadonlyMap<Id, AssetCopy> {
    return this.#placed;
  }
  /** What every path the inputs and clips have written was last given. */
  get written(): ReadonlyMap<Path, Value> {
    return this.#written;
  }
  /** What a node is drawn with: its own meshes, each with its material's id (`Asset.material`). */
  meshesOf(id: Id): readonly { mesh: THREE.Mesh; material: Id }[] {
    return this.#meshes.get(id) ?? [];
  }
  /** A node's object by its id; undefined for one this copy has none for. */
  objectOf(id: Id): THREE.Object3D | undefined {
    return this.#nodes.get(id);
  }
  /** Whether a node's own drawing shows: neither it nor what places this scene is hidden. */
  shows(id: Id): boolean {
    return this.#up && !this.#hidden.has(id);
  }
  /** Sets what a placement of this scene gives it: an input, or a setting it exposes; undefined for the scene's own value again. */
  give(key: string, value: Value | undefined): void {
    const { interface: of, doc } = this.asset;
    const input = of.inputs.find((i) => i.key === key && i.type !== "trigger");
    if (input) this.inputs[key] = inputValue(input, value) ?? initialValues(of)[key];
    for (const e of doc.asset?.exposed ?? []) {
      if (e.key !== key) continue;
      const v = value === undefined ? undefined : this.asset.written({ [key]: value }).written.get(e.path);
      this.#write(e.path, v ?? startOf(doc, e.path));
    }
  }

  /**
   * What a placement does to the objects the scene exposes, all of it at once: what it says no more of goes back to the scene's own. One that parts a
   * cutter from what it cuts shows once `cook` has run.
   */
  change(changes: ObjectChanges | undefined): void {
    const [was, { changed }] = [this.#changed, this.asset.changed(changes)];
    this.#changed = changed;
    this.#back([...was.keys()].filter((path) => !changed.has(path)));
    for (const [path, v] of changed) if (JSON.stringify(v) !== JSON.stringify(was.get(path))) this.#write(path, v);
  }
  /**
   * An object the scene exposes, by its name, and one a scene inside it does by both ("Desk/Lamp"): an ordinary three.js object, the game's to move.
   * An input that drives it still does, when it is set.
   */
  exposed(name: string): THREE.Object3D {
    const [first = "", ...rest] = name.split("/");
    const id = exposedObjects(this.asset.doc).find((e) => e.name === first)?.node;
    const own = id !== undefined && this.#nodes.get(id);
    if (!own) throw new Error(`The scene exposes no "${first}": ${exposedObjects(this.asset.doc).map((e) => e.name).join(", ") || "it exposes no object"}.`);
    if (!rest.length) return own;
    const inside = this.#placed.get(id);
    if (!inside) throw new Error(`"${first}" is no scene with objects of its own here.`);
    return inside.exposed(rest.join("/"));
  }

  /** Each input by its key: read it, or set it (`box.inputs.lidOpen = 0.5`). */
  get inputs(): Record<string, any> {
    return this.#controls.inputs;
  }
  /** Each part's state by its key; setting one puts it there at once (a saved game). */
  get state(): Record<string, string> {
    return this.#controls.state;
  }
  /** Sends one of the scene's events; whether it moved anything. */
  send(event: string): boolean {
    return this.#controls.send(event);
  }
  can(event: string): boolean {
    return this.#controls.can(event);
  }
  /** The state a part stands in by what its inputs are now, whoever set them; null between two. `state` is where it is going. */
  at(part: string): string | null {
    return this.#controls.at(part);
  }
  /** Whether a part is on its way, or anything is, what a click has set going inside included. */
  moving(part?: string): boolean {
    return this.#controls.moving(part) || (part === undefined && [...this.#going].some((copy) => copy.moving()));
  }
  on<K extends keyof CopyEvents>(kind: K, listener: (event: CopyEvents[K]) => void): () => void {
    if (kind !== "ended") return this.#controls.on(kind as keyof ControlEvents, listener as never);
    this.#ended.add(listener as never);
    return () => void this.#ended.delete(listener as never);
  }

  /** Plays one of the scene's clips from its start, once, or round if the clip says so. A clip an input moves along is that input's to play. */
  play(clip: string, { loop }: { loop?: boolean } = {}): void {
    this.#clips.play(clip, loop);
  }
  stop(clip?: string): void {
    this.#clips.stop(clip);
  }
  /** Stops every clip, and puts what they have moved back where the scene's inputs, or the scene itself, have it. */
  rewind(): void {
    this.#back(this.#clips.forget());
  }
  /**
   * Back as it was made with these values (the scene's own where none are given): its clips stopped, nothing on its way, each part in the state they say,
   * and the scenes inside as this one gives them.
   */
  reset(values: Record<string, Value> = {}): void {
    this.rewind();
    this.#going.clear();
    this.#controls.reset(this.#inputsIn(values));
    for (const [node, copy] of this.#placed) copy.reset(this.asset.given(node, this.#written).values);
  }
  /** Puts paths back where the changes, the inputs or the scene itself have them. */
  #back(list: Iterable<Path>): void {
    const paths = new Set(list);
    if (!paths.size) return;
    for (const path of paths) {
      const v = this.#changed.get(path) ?? startOf(this.asset.doc, path);
      if (v !== undefined || path.startsWith(INNER)) this.#write(path, v);
    }
    for (const input of this.#driving()) if (pathsOf(this.asset.doc, input).some((p) => paths.has(p))) this.#apply(input, this.inputs[input.key]!);
  }
  /** Whether a clip plays, or any does. */
  playing(clip?: string): boolean {
    return this.#clips.playing(clip);
  }

  /**
   * Moves what is moving on by `dt` seconds, with what a click has set going in the scenes inside. Otherwise the copies in `placed` stand as this one's
   * values say: one the game drives itself has an `update` of its own, and is then moved on by that alone.
   */
  update(dt: number): void {
    this.#ownUpdate = true;
    this.#advance(dt);
    // Once everything has moved, here and inside.
    this.carry(dt);
  }
  #advance(dt: number): void {
    this.#controls.update(dt);
    this.#clips.update(dt);
    for (const copy of this.#going) {
      if (!copy.#ownUpdate) copy.#advance(dt);
      if (!copy.moving()) this.#going.delete(copy);
    }
  }
  /**
   * Takes what stands on a point, and the cables, to where their points are now, in the scenes inside this one too: `update` does it. For a game
   * that moves things after it.
   */
  carry(dt = 0): void {
    // One with an `update` of its own has had its time there.
    for (const copy of this.#placed.values()) copy.carry(copy.#ownUpdate ? 0 : dt);
    this.#carried.update(dt);
  }
  /** Whether a cable, here or in a scene inside, hasn't come to rest: `carry`, or `update`, takes it there. */
  get carrying(): boolean {
    return this.#carried.moving || [...this.#placed.values()].some((c) => c.carrying);
  }
  #driving(): SceneInput[] {
    return this.asset.interface.inputs.filter((i) => i.type !== "trigger");
  }

  /** One of the scene's objects by its name, to use as any three.js object. */
  part(name: string): THREE.Object3D {
    const node = this.asset.nodes.find((n) => n.name === name);
    if (!node) throw new Error(`The scene has no object "${name}": it has ${this.asset.nodes.map((n) => n.name).join(", ")}.`);
    return this.#nodes.get(node.id)!;
  }

  /** The scene's object that a three.js object of this copy belongs to (a mesh a ray hit), by its id; null for one of another's. */
  nodeOf(object: THREE.Object3D): Id | null {
    for (let o: THREE.Object3D | null = object; o; o = o.parent) for (const [id, own] of this.#nodes) if (own === o) return id;
    return null;
  }
  /**
   * A click by the player: what the scene says a click there does, done. `on` is the pointer's ray, which stops at the nearest thing of this copy that shows, or
   * the object a ray of the game's own has hit. Returns what it set off; null where a click does nothing, or nothing now.
   */
  click(on: THREE.Raycaster | THREE.Ray | THREE.Object3D): Clicked | null {
    const to = this.clickable(on);
    if (!to) return null;
    const { copy, key } = to;
    // Every copy on the way in, with the node that places the next.
    const way: { copy: AssetCopy; node: Id }[] = [];
    const inward = (from: AssetCopy): boolean =>
      from === copy || [...from.#placed].some(([node, inside]) => inward(inside) && way.unshift({ copy: from, node }) > 0);
    inward(this);
    if (copy.asset.interface.inputs.find((i) => i.key === key)!.type === "trigger") {
      copy.send(key);
      // Each is moved on by the one it is in.
      for (const { copy: from, node } of way) from.#going.add(from.#placed.get(node)!);
    } else copy.#turn(key, !copy.inputs[key], way);
    return to;
  }
  /** Sets an input as a click inside does: where the scene that places this one says its value by an input of its own, that one is set, and this follows. */
  #turn(key: string, value: InputValue, way: readonly { copy: AssetCopy; node: Id }[]): void {
    const by = way.at(-1);
    const says = by && inputGiving(by.copy.asset.doc, valuePath(by.copy.asset.doc.nodes[by.node]!, key), value);
    if (says) by.copy.#turn(says.key, says.value, way.slice(0, -1));
    // That one may have stood there already, an event in here having moved this.
    this.inputs[key] = value;
  }
  /** What a click there would set off now, without doing it: for a pointer that shows what can be clicked. */
  clickable(on: THREE.Raycaster | THREE.Ray | THREE.Object3D): Clicked | null {
    const object = on instanceof THREE.Object3D ? on : (on instanceof THREE.Raycaster ? on : new THREE.Raycaster(on.origin, on.direction)).intersectObject(this.object, true).find((hit) => isSeen(hit.object))?.object;
    return (object && this.#clickOn(object)?.does) || null;
  }
  /** The innermost scene with an object that takes the click there has it, though it does nothing now. */
  #clickOn(object: THREE.Object3D): { does: Clicked | null } | null {
    const node = this.nodeOf(object);
    if (!node) return null;
    const placed = this.#placed.get(node);
    const inside = placed && placed.#clickOn(object);
    if (inside) return inside;
    const { interface: of, doc } = this.asset;
    const found = clickOn(of, doc.nodes, node, (event) => this.can(event));
    return found && { does: found.input && { copy: this, key: found.input.key, on: doc.nodes[found.on]!.name } };
  }
  /**
   * Takes hold of a part, by its name or by a three.js object of it, at a point of the world (its pivot unless given), to
   * draw it somewhere: `const hold = lamp.grab(hit.object, hit.point)`, then `hold.to(point)`. The joints that carry it turn
   * to bring it there, those the scene publishes by their inputs. Null where none carries that part.
   */
  grab(part: string | THREE.Object3D, at?: THREE.Vector3, options?: GrabOptions): Grab | null {
    const id = this.nodeOf(typeof part === "string" ? this.part(part) : part);
    const hold = id && new Grab(this.#held(), id, at, options);
    return hold && hold.keys.length ? hold : null;
  }
  /**
   * One of the scene's IK handles by its name, to move or turn: `const head = lamp.handle("Head")`, then `head.to({ position })`. One
   * that a scene inside exposes goes by both names ("Lamp/Head"). Take it once for each drag.
   */
  handle(name: string): Handle {
    const cut = name.lastIndexOf("/");
    if (cut > 0) return this.#inside(name.slice(0, cut)).handle(name.slice(cut + 1));
    const { doc } = this.asset;
    const as = exposedObjects(doc).find((e) => e.name === name && doc.nodes[e.node]?.handle)?.node;
    const node = as ?? this.asset.nodes.find((n) => n.handle && n.name === name)?.id;
    if (node === undefined) throw new Error(`The scene has no handle "${name}": it has ${this.asset.nodes.flatMap((n) => (n.handle ? [exposedObjects(doc).find((e) => e.node === n.id)?.name ?? n.name] : [])).join(", ") || "none"}.`);
    return new Handle(this.#held(), node);
  }
  #held(): Held {
    return { asset: this.asset, root: this.object, unit: metresPerUnit(this.asset.doc), objectOf: (node) => this.#nodes.get(node)!, inputs: this.inputs, write: (path, value) => this.#write(path, value) };
  }
  /** The copy of a scene that this one exposes, by the names to it. */
  #inside(name: string): AssetCopy {
    const [first = "", ...rest] = name.split("/");
    const id = exposedObjects(this.asset.doc).find((e) => e.name === first)?.node;
    const inside = id === undefined ? undefined : this.#placed.get(id);
    if (!inside) throw new Error(`"${first}" is no scene with objects of its own here.`);
    return rest.length ? inside.#inside(rest.join("/")) : inside;
  }

  /** The game's from here: nothing the scene's inputs do reaches this object or material (by name) until `giveBack`. */
  takeOver(name: string): void {
    for (const id of this.#named(name)) this.#taken.add(id);
  }
  /** The scene's again, put where its inputs say it is. */
  giveBack(name: string): void {
    const back = new Set(this.#named(name));
    for (const id of back) this.#taken.delete(id);
    for (const input of this.#driving()) this.#apply(input, this.inputs[input.key]!, back);
  }

  /** Whether an input that changes geometry was set since the last cook: it shows once `cook` has run. */
  get needsCook(): boolean {
    return this.#needsCook || [...this.#placed.values()].some((c) => c.needsCook);
  }
  /**
   * Cooks this copy's geometry with its inputs as they are. It takes a frame or several: at a load, or behind a door.
   * Its meshes stay, with whatever the game has set on them: they only get their new geometry.
   */
  cook(): void {
    if (this.#needsCook) {
      const before = this.#variant;
      this.#hang((this.#variant = this.asset.take(this.#written)));
      this.asset.letGo(before);
      this.#needsCook = false;
      this.#carried.remade();
    }
    for (const copy of this.#placed.values()) copy.cook();
    this.carry();
  }

  dispose(): void {
    this.object.removeFromParent();
    for (const copy of this.#placed.values()) copy.dispose();
    this.#carried.dispose();
    for (const { mesh } of [...this.#meshes.values()].flat()) letGo(mesh);
    for (const { light } of [...this.#cookedLights.values()].flat()) light.dispose();
    this.asset.letGo(this.#variant);
    for (const m of this.#materials.values()) m.dispose();
    for (const { light } of this.#lights.values()) light.dispose();
  }

  #named(name: string): Id[] {
    const found = [...this.asset.nodes, ...Object.values(this.asset.doc.materials ?? {})].filter((r) => r.name === name).map((r) => r.id);
    if (!found.length) throw new Error(`The scene has no object or material "${name}".`);
    return found;
  }

  /** A material as this copy wears it: its own where an input changes it, the shared one otherwise. */
  #material(id: Id): THREE.Material {
    let own = this.#materials.get(id);
    if (!own) {
      const made = this.asset.material(id);
      const shared = Array.isArray(made) ? made[0]! : made;
      this.#materials.set(id, (own = shared.clone()));
      // An ordinary material may have a normal of its own (a normal map on another UV channel than the first), which three's copy leaves behind.
      const { normalNode } = shared as { normalNode?: unknown };
      if (normalNode) (own as { normalNode?: unknown }).normalNode = normalNode;
    }
    return own;
  }
  /** What a mesh wears: a Multi/Sub-Object's materials go by its geometry's groups, this copy's own among them. */
  #worn(id: Id, geometry: THREE.BufferGeometry): THREE.Material | THREE.Material[] {
    if (this.#bare) return UNWORN;
    const own = (m: THREE.Material) => {
      for (const driven of this.asset.ownMaterials) if (this.asset.material(driven) === m) return this.#material(driven);
      return m;
    };
    const shared = this.asset.material(id);
    return !Array.isArray(shared) ? own(shared) : geometry.groups.length ? shared.map(own) : own(shared[0]!);
  }
  #show(id: Id, on: boolean) {
    if (on) this.#hidden.delete(id);
    else this.#hidden.add(id);
    this.#refresh(id);
  }
  #refresh(id: Id) {
    const on = this.shows(id);
    // The node's own drawing, as in the studio: what is linked under it stays.
    for (const { mesh } of this.#meshes.get(id) ?? []) mesh.visible = on;
    this.#lights.get(id)?.show(on);
    for (const light of this.#cookedLights.get(id) ?? []) light.show(on);
    const inside = this.#placed.get(id);
    if (inside) inside.#showAll(on);
  }
  #showAll(up: boolean) {
    if (this.#up === up) return;
    this.#up = up;
    for (const id of this.#nodes.keys()) this.#refresh(id);
  }

  #hang({ meshes: cooked, lights }: Cooked) {
    for (const id of new Set([...this.#meshes.keys(), ...cooked.keys()])) {
      const had = [...(this.#meshes.get(id) ?? [])];
      const [like] = had;
      const o = this.#nodes.get(id)!;
      const now = (cooked.get(id) ?? []).map((made) => {
        const { geometry, material, at, copies } = made;
        // An InstancedMesh holds the number of copies it was made with.
        const same = had.findIndex((m) => m.material === material && (m.mesh instanceof THREE.InstancedMesh ? m.mesh.count : undefined) === copies?.length);
        if (same >= 0) {
          const [kept] = had.splice(same, 1);
          kept!.mesh.geometry = geometry;
          if (copies) setCopies(kept!.mesh as THREE.InstancedMesh, copies);
          // Moved only where the cook moved it: elsewhere it stays where the game put it.
          if ((at || kept!.at) && !alike(at, kept!.at)) stand(kept!.mesh, at ?? this.asset.objectIn(id));
          return { ...kept!, at };
        }
        const mesh = meshOf(made, this.#worn(material, geometry));
        mesh.name = o.name;
        stand(mesh, at ?? this.asset.objectIn(id));
        mesh.visible = like ? like.mesh.visible : this.shows(id);
        if (like) Object.assign(mesh, { castShadow: like.mesh.castShadow, receiveShadow: like.mesh.receiveShadow });
        o.add(mesh);
        return { mesh, material, at };
      });
      for (const { mesh } of had) {
        mesh.removeFromParent();
        letGo(mesh);
      }
      this.#meshes.set(id, now);
    }
    if (this.asset.options.lights === false) return;
    // Lights are made once: another cook of the same scene sets them.
    for (const [id, now] of lights) {
      const had = this.#cookedLights.get(id) ?? [];
      this.#cookedLights.set(id, now.flatMap(({ type, params, at }, k) => {
        const light = had[k] ?? lightFor(type, params);
        if (!light) return [];
        for (const name of had[k] ? LIGHT_SETTINGS : []) if (params[name] !== undefined) light.set(name, params[name]);
        stand(light.light, at);
        light.show(this.shows(id));
        if (!had[k]) this.#nodes.get(id)!.add(light.light);
        return [light];
      }));
      for (const gone of had.slice(now.length)) gone.show(false);
    }
  }

  #apply(input: SceneInput, value: InputValue, only?: ReadonlySet<Id>) {
    this.asset.writer(input)(value, (path, v) => this.#write(path, v, only));
  }

  /** Writes a path, but on what the game has taken; with `only`, just on those objects and materials. */
  #write(path: Path, value: Value | undefined, only?: ReadonlySet<Id>) {
    // Hidden from outside, whatever an input or a clip inside has shown.
    if (value === false && this.#changed.get(path) === true) value = true;
    let setters = this.#setters.get(path);
    if (!setters) this.#setters.set(path, (setters = this.#settersOf(path)));
    if (this.asset.cooks(path) && JSON.stringify(this.#written.get(path)) !== JSON.stringify(value)) this.#needsCook = true;
    // Back to a setting the scene doesn't name.
    if (value === undefined) this.#written.delete(path);
    else this.#written.set(path, value);
    for (const { owner, set } of setters) if (only ? only.has(owner) : !this.#taken.has(owner)) set(value);
  }

  /** What sets a path on this copy, found the first time it is written; nothing for what `problems` says a game can't change. */
  #settersOf(path: Path): Setter[] {
    const { doc } = this.asset;
    const [head = "", ...keys] = path.split("/");
    const id = head.slice(head.indexOf(":") + 1);
    const out: Setter[] = [];
    // A value of a scene placed here: every node that places the object.
    if (keys[1] === "values") for (const [node, copy] of this.#placed) if (doc.nodes[node]!.object === id) out.push({ owner: node, set: (v) => copy.give(keys[2]!, v) });
    // What this one is given for a scene inside it: its own of that, with the scene's own placement under it.
    const inside = path.startsWith(INNER) ? this.#placed.get(id) : undefined;
    if (inside) {
      let was: string[] = Object.keys((this.#written.get(path) as Inner | undefined)?.values ?? {});
      out.push({
        owner: id,
        set: (v) => {
          const { values, changes } = this.asset.given(id, this.#written);
          const now = Object.keys((v as Inner | undefined)?.values ?? {});
          for (const key of new Set([...was, ...now])) inside.give(key, values[key]);
          was = now;
          inside.change(changes);
        },
      });
    }
    const o = this.#nodes.get(id);
    if (head.startsWith("node:") && o) {
      const k = metresPerUnit(doc);
      if (keys[0] === "hidden") out.push({ owner: id, set: (v) => this.#show(id, !v) });
      else if (keys[1] === "position") out.push({ owner: id, set: (v) => void o.position.fromArray(v as number[]).multiplyScalar(k) });
      else if (keys[1] === "rotation") out.push({ owner: id, set: (v) => void o.quaternion.fromArray(v as number[]) });
      else if (keys[1] === "scale") out.push({ owner: id, set: (v) => void o.scale.fromArray(v as number[]) });
      else if (keys[0] === "extensions") {
        const last = keys.at(-1)!;
        out.push({
          owner: id,
          set: (v) => {
            let at = o.userData;
            for (const key of keys.slice(1, -1)) at = at[key] ??= {};
            at[last] = v;
          },
        });
      }
    }
    const record = head.startsWith("material:") ? doc.materials?.[id] : undefined;
    const wear = record && !this.#bare ? wearer(record, keys[1]!) : null;
    // Its settings as this copy has them: some show only together (a colour and its weight).
    if (record && wear) out.push({ owner: id, set: (v) => v !== undefined && wear(this.#material(id) as THREE.MeshPhysicalMaterial, v, (this.#params[id] ??= { ...record.params })) });
    // Every node that shares the light.
    if (head.startsWith("object:") && LIGHT_SETTINGS.has(keys[2]!)) for (const n of this.asset.nodes) if (n.object && baseObjectOf(doc, n.object)?.id === id && this.#lights.has(n.id)) out.push({ owner: n.id, set: (v) => void this.#lights.get(n.id)!.set(keys[2]!, v) });
    return out;
  }
}
