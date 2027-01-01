// The open scene as its played controls have it (playControls.ts), drawn without touching the scene: the values are kept here,
// by path, and are on what draws the scene only from the moment the views begin to draw to the moment they end (`begin`,
// `end`), or a pick or a picture does. The document is never written, and between two draws the drawing is the document's own,
// so a save, a shared room, an undo, a gizmo's drag, an export and a render all meet the scene as it is.
//
// A place and a hidden node are set on the node's own groups. A material is worn as a copy (the runtime's own setters change
// it), a light's colour and strength are set on the light. What changes geometry is cooked by a second SceneView, over a copy
// of the document that holds the played values, and its surface stands in for the scene's.
//
// Nothing here may have a shader made in a draw: a copy whose settings ask for another shader (glass coming in) is another
// copy, compiled beside the views before it is worn.
import { needsCook } from "@3js-studio/cook";
import { materialFor, type OwnNormal, specOf } from "@3js-studio/materials";
import { LIGHT_SETTINGS, undrivable, wearer } from "@3js-studio/runtime";
import { baseObjectOf, type Change, type Id, metresPerUnit, nodesDriven, type Path, peek, recordOf, type SceneDocument, subtree, type Value, write } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";

import { placedLightsOf } from "./generators.ts";
import { disposeVisual, lightVisual, strengthOf } from "./lightView.ts";
import { PlacedPose } from "./playPlaced.ts";
import { giveTangents, SceneView, withoutCopy } from "./sceneView.ts";
import { compiledForViews, isCompiledOn, layoutOf, model, probeAt, sceneView, selected, viewports } from "./studio.ts";

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const idIn = (path: Path) => recordOf(path)?.id ?? "";
const kindOf = (id: Id) => baseObjectOf(model.doc, id)?.base.kind;
/** The nodes that show an object, a Reference to it included. */
const showing = (object: Id) => Object.values(model.doc.nodes).filter((n) => n.object && (n.object === object || baseObjectOf(model.doc, n.object)?.id === object));
const EMPTY = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([], 3));

/** What isn't compiled yet of these, one of each kind, where it stands; null when it all is. */
export function uncompiled(meshes: Iterable<THREE.Mesh | THREE.LineSegments>, wears?: (m: THREE.Material) => THREE.Material[]): THREE.Group | null {
  const probes = new Map<string, THREE.Object3D>();
  for (const mesh of meshes) {
    if ((mesh as THREE.InstancedMesh).isInstancedMesh || !mesh.geometry.getAttribute("position")?.count) continue;
    for (const material of [mesh.material].flat().flatMap((m) => wears?.(m) ?? [m])) {
      const key = `${material.uuid}|${layoutOf(mesh.geometry, mesh.matrixWorld)}`;
      if (probes.has(key) || isCompiledOn(material, mesh.geometry, mesh.matrixWorld)) continue;
      const probe = probeAt((mesh as THREE.Mesh).isMesh ? new THREE.Mesh(mesh.geometry, material) : new THREE.LineSegments(mesh.geometry, material), mesh.matrixWorld);
      probe.layers.enableAll();
      probes.set(key, probe);
    }
  }
  return probes.size ? new THREE.Group().add(...probes.values()) : null;
}

/** Why the views can't show a path played, or null: what a game can't change isn't shown here either. */
export function unplayable(doc: SceneDocument, path: Path): string | null {
  if (peek(doc, path.split("/")[0]!) === undefined) return null;
  const why = undrivable(doc, path, { material: (id) => materialFor(doc, id) });
  if (why) return why;
  const kind = path.startsWith("object:") ? baseObjectOf(doc, idIn(path))?.base.kind : undefined;
  return kind === "generator" || kind === "output" ? "the app's own generator makes it, which shows only once the scene is posed in Published Controls" : null;
}

/** A material's copies as played: one for each shader its settings ask for. */
interface Worn {
  shared: THREE.Material;
  copies: Map<string, { material: THREE.MeshPhysicalMaterial; ready: boolean }>;
  now: THREE.MeshPhysicalMaterial | null;
}
const shaderOf = (m: THREE.MeshPhysicalMaterial) => `${m.transmission > 0}|${m.clearcoat > 0}|${m.transparent}`;

export class ScenePose {
  /** What is played now, by path. A value the document holds too shows nothing. */
  readonly #values = new Map<Path, Value>();
  /** Runs backwards at the end of a draw. */
  #undo: (() => void)[] = [];
  #drawing = false;
  readonly #worn = new Map<Id, Worn>();
  /** What wears each driven material, looked for again after the scene is drawn anew. */
  #wearers: Map<Id, THREE.Mesh[]> | null = null;
  /** Lights that have shown since this began: from then on they are put out by their strength, never taken away, which has every shader made again. */
  readonly #lit = new Set<Id>();
  /** Lights the scene has switched off, whose drawing holds none. */
  readonly #made = new Map<Id, THREE.Group>();
  readonly #placed = new Map<Id, PlacedPose | null>();
  /** Those an input has reached since all was at rest: until one does, a placement shows as the scene has it. */
  readonly #reached = new Set<PlacedPose>();
  /** Driven materials nothing wears but in a copy of the view's own (`coated`). */
  readonly #coated = new Set<Id>();
  #settings = new Map<Id, string[]>();
  readonly #needs = new Map<Path, boolean>();
  #gone = false;
  #cooker: { view: SceneView; doc: SceneDocument; own: Set<string> } | null = null;
  /** What the next cook takes in. */
  readonly #uncooked = new Set<Path>();
  /** Node by node, a graph's packed copies as cooked here. */
  readonly #copies = new Map<Id, { of: unknown; meshes: THREE.InstancedMesh[] }>();
  #cooked = { at: 0, took: 0 };

  /** `paths`: all that can be played, for what draws it to be made ready. */
  constructor(
    readonly paths: readonly Path[],
    readonly onReady: () => void,
  ) {}

  /** What is played now, by path. */
  get values(): ReadonlyMap<Path, Value> {
    return this.#values;
  }
  /** A placement an input reaches into, as it is played. */
  placed(id: Id): PlacedPose | null {
    const p = this.#placed.get(id);
    return p && this.#reached.has(p) ? p : null;
  }

  #rests = (path: Path, v: Value) => same(peek(model.doc, path) ?? (path.endsWith("/hidden") ? false : undefined), v);

  set(path: Path, value: Value): void {
    if (this.#values.has(path) ? same(this.#values.get(path), value) : this.#rests(path, value)) return;
    this.#values.set(path, value);
    if (/^object:[^/]+\/base\/values\//.test(path)) {
      for (const p of this.#placedOf(path)) {
        p.set(path.split("/").at(-1)!, value);
        this.#reached.add(p);
      }
      return;
    }
    if (this.#cooks(path)) this.#uncooked.add(path);
  }
  /** Whether a path changes geometry, remembered while the document stands: it is asked at every step of a move. */
  #cooks(path: Path): boolean {
    let is = this.#needs.get(path);
    if (is === undefined) this.#needs.set(path, (is = needsCook(model.doc, path)));
    return is;
  }

  /** The scene as it is, again. */
  clear(): void {
    this.end();
    this.#values.clear();
    this.#letCookGo();
    this.#reached.clear();
    for (const [id, p] of this.#placed) {
      if (p?.stands) {
        // Kept, for what it draws is compiled.
        p.rest();
        p.cook(true);
        continue;
      }
      p?.dispose();
      this.#placed.delete(id);
    }
  }

  /** The scene was drawn anew, or its document changed (`passing`: by the time slider, which writes no more than it shows). */
  drawnAnew(changes: readonly Change[] | null, passing = false): void {
    this.#wearers = null;
    if (!changes) return;
    this.#needs.clear();
    // Copied from a material as it was: copied again, but for a time slider's every step.
    if (!passing)
      for (const id of new Set(changes.flatMap((c) => (c.path.startsWith("material:") ? [idIn(c.path)] : [])))) {
        for (const c of this.#worn.get(id)?.copies.values() ?? []) c.material.dispose();
        this.#worn.delete(id);
      }
    // Cooked over the document as it was: all of it again.
    if (this.#cooker && changes.some((c) => /^(node|object|modifier):/.test(c.path))) this.#letCookGo();
    for (const path of this.#values.keys()) if (this.#cooks(path)) this.#uncooked.add(path);
  }

  dispose(): void {
    this.#gone = true;
    this.end();
    this.#values.clear();
    this.#letCookGo();
    for (const p of this.#placed.values()) p?.dispose();
    this.#placed.clear();
    this.#reached.clear();
    for (const { copies } of this.#worn.values()) for (const c of copies.values()) c.material.dispose();
    this.#worn.clear();
    for (const g of this.#made.values()) disposeVisual(g);
    this.#made.clear();
  }

  // ── Made ready ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The nodes drawn apart from the scene's batches: what moves, hides, is lit, is cooked or wears what changes. */
  apart(): Set<Id> {
    const { doc } = model;
    const out = new Set<Id>(nodesDriven(this.paths));
    for (const path of this.paths) {
      const record = recordOf(path);
      if (record?.kind === "object") for (const n of showing(record.id)) out.add(n.id);
      else if (record?.kind === "modifier") for (const o of Object.values(doc.objects)) if (o.modifiers.includes(record.id)) for (const n of showing(o.id)) out.add(n.id);
    }
    for (const meshes of this.#wearing().values()) for (const m of meshes) if (m.userData.studioId) out.add(m.userData.studioId as Id);
    return out;
  }

  /**
   * Has what the played scene will draw compiled beside the views: the nodes drawn by themselves from now on, those hidden so
   * far, and each driven material's copies for the shaders `trials` (values its settings can take) ask for.
   */
  async prepare(trials: readonly ReadonlyMap<Path, Value>[]): Promise<void> {
    this.#wearing();
    for (const id of this.#settings.keys()) for (const trial of trials) this.#copyFor(id, trial);
    const of = new Map<THREE.Material, THREE.Material[]>();
    for (const w of this.#worn.values()) of.set(w.shared, [w.shared, ...[...w.copies.values()].map((c) => c.material)]);
    const all: (THREE.Mesh | THREE.LineSegments)[] = [];
    for (const id of this.apart()) for (const n of subtree(model.doc, id)) all.push(...(sceneView.drawnFor(n.id) as THREE.Mesh[]).filter((o) => o.geometry));
    const group = uncompiled(new Set(all), (m) => of.get(m) ?? [m]);
    if (group) await compiledForViews(group);
    if (this.#gone) return;
    for (const { copies } of this.#worn.values()) for (const c of copies.values()) c.ready = true;
    // A placed scene an input reaches into, made now rather than as it is first moved.
    await Promise.all(this.paths.filter((p) => /^object:[^/]+\/base\/values\//.test(p)).flatMap((p) => this.#placedOf(p).map((placed) => placed.prepare())));
  }

  /** The materials an input reaches here, each with the settings it does. */
  #driven(): Map<Id, string[]> {
    const out = new Map<Id, string[]>();
    for (const p of this.paths) if (p.startsWith("material:") && !unplayable(model.doc, p)) out.set(idIn(p), [...(out.get(idIn(p)) ?? []), p.split("/")[2]!]);
    return out;
  }
  #wearing(): Map<Id, THREE.Mesh[]> {
    if (this.#wearers) return this.#wearers;
    const by = new Map<THREE.Material, THREE.Mesh[]>();
    this.#wearers = new Map();
    this.#settings = this.#driven();
    for (const id of this.#settings.keys()) {
      const shared = materialFor(model.doc, id);
      if (!shared || Array.isArray(shared)) continue;
      const list: THREE.Mesh[] = [];
      by.set(shared, list);
      this.#wearers.set(id, list);
      const had = this.#worn.get(id);
      if (had?.shared === shared) continue;
      // Built anew (a map wired): what copied the old one goes.
      for (const c of had?.copies.values() ?? []) c.material.dispose();
      this.#worn.set(id, { shared, copies: new Map(), now: null });
    }
    this.#coated.clear();
    if (by.size) {
      const coated = new Set<THREE.Material>();
      sceneView.root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        for (const m of new Set([mesh.material].flat())) {
          const list = by.get(m);
          if (list) list.push(mesh);
          else coated.add(withoutCopy(m));
        }
      });
      for (const [id, list] of this.#wearers) if (!list.length && coated.has(this.#worn.get(id)!.shared)) this.#coated.add(id);
    }
    return this.#wearers;
  }

  /** Whether a driven material shows on nothing but what the views draw in copies of their own, which this can't dress. */
  coated(path: Path): boolean {
    if (!path.startsWith("material:")) return false;
    this.#wearing();
    return this.#coated.has(idIn(path));
  }

  /** The copy of a material these values ask for, with them on; null while its shader is being compiled. */
  #copyFor(id: Id, values: ReadonlyMap<Path, Value>): THREE.MeshPhysicalMaterial | null {
    this.#wearing();
    const worn = this.#worn.get(id);
    const record = model.doc.materials?.[id];
    if (!worn || !record) return null;
    const params: Record<string, Value> = { ...record.params };
    const set: [string, Value][] = [];
    // Every setting an input reaches, each time: a copy keeps what it was last given, by a value since taken back or by a trial.
    for (const name of this.#settings.get(id) ?? []) {
      const v = values.get(`material:${id}/params/${name}`) ?? record.params[name] ?? specOf(record.type)?.settings.find((s) => s.name === name)?.default;
      if (v !== undefined) set.push([name, v]);
    }
    for (const [name, v] of set) params[name] = v;
    const dress = (m: THREE.MeshPhysicalMaterial) => set.forEach(([name, v]) => wearer(record, name)?.(m, v, params));
    // Which shader they ask for is read off plain numbers: a copy of a node material would be made at every step.
    const shared = worn.shared as THREE.MeshPhysicalMaterial;
    const numbers = Object.assign(new THREE.MeshPhysicalMaterial(), { transmission: shared.transmission ?? 0, clearcoat: shared.clearcoat ?? 0, transparent: shared.transparent, opacity: shared.opacity });
    dress(numbers);
    const key = shaderOf(numbers);
    numbers.dispose();
    let copy = worn.copies.get(key);
    if (!copy) {
      const material = shared.clone();
      // three's copy leaves an ordinary material's own normal behind.
      if ((shared as OwnNormal).normalNode) (material as OwnNormal).normalNode = (shared as OwnNormal).normalNode;
      dress(material);
      worn.copies.set(key, (copy = { material, ready: false }));
      const group = uncompiled(this.#wearing().get(id) ?? [], (m) => (m === shared ? [material] : []));
      const made = copy;
      const ready = () => {
        made.ready = true;
        this.onReady();
      };
      if (group) void compiledForViews(group).then(ready, ready);
      else made.ready = true;
    }
    if (!copy.ready) return null;
    dress(copy.material);
    return copy.material;
  }

  // ── Cooked ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Whether something played waits for a cook. */
  get waits(): boolean {
    return this.#uncooked.size > 0 || [...this.#reached].some((p) => p.waits);
  }

  /** Cooks what the values changed, unless (while things move) the last cook was so long that another would hold the frames. */
  cook(now: boolean): void {
    for (const p of this.#reached) p.cook(now);
    // A cable on its way is moved in the mesh it has, which every frame has time for.
    if (this.#cooker)
      for (const path of this.#uncooked) {
        const line = /^object:[^/]+\/base\/params\/laid$/.test(path) && this.#written(path);
        if (line && this.#cooker.view.carry([line])) this.#uncooked.delete(path);
      }
    if (!this.#uncooked.size) return;
    const started = performance.now();
    if (!now && started - this.#cooked.at < 3 * this.#cooked.took) return;
    const { doc } = model;
    const first = !this.#cooker;
    if (!this.#cooker) {
      const copy: SceneDocument = { ...doc, nodes: { ...doc.nodes }, objects: { ...doc.objects }, modifiers: { ...doc.modifiers } };
      const view = new SceneView(() => copy, sceneView.asCooked());
      view.generatedMesh = sceneView.generatedMesh;
      this.#cooker = { view, doc: copy, own: new Set() };
    }
    const cooker = this.#cooker;
    const changes: Change[] = [];
    // The first over everything played: a cutter's place counts though it was moved before.
    for (const path of first ? this.#values.keys() : this.#uncooked) {
      const change = this.#written(path);
      if (change) changes.push(change);
    }
    this.#uncooked.clear();
    cooker.view.update(changes);
    this.#cooked = { at: performance.now(), took: performance.now() - started };
  }

  /** Writes what is played at a path into the cooker's copy of the scene; null where the scene no longer has it, which interfaceNotes says. */
  #written(path: Path): Change | null {
    const cooker = this.#cooker!;
    const record = recordOf(path);
    const table = record && ({ node: cooker.doc.nodes, object: cooker.doc.objects, modifier: cooker.doc.modifiers } as Record<string, Record<Id, unknown>>)[record.kind];
    if (!record || !table?.[record.id]) return null;
    const own = `${record.kind}:${record.id}`;
    if (!cooker.own.has(own)) {
      cooker.own.add(own);
      table[record.id] = structuredClone(table[record.id]);
    }
    try {
      return write(cooker.doc, path, this.#values.get(path)!);
    } catch {
      return null;
    }
  }

  #letCookGo(): void {
    this.#cooker?.view.dispose();
    this.#cooker = null;
    this.#uncooked.clear();
    for (const { meshes } of this.#copies.values()) for (const m of meshes) m.dispose();
    this.#copies.clear();
  }

  // ── Drawn ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** What a draw meets from here to `end`. */
  begin(): void {
    if (this.#drawing) this.end();
    this.#drawing = true;
    try {
      this.#place();
      for (const id of new Set([...this.#values.keys()].flatMap((p) => (p.startsWith("material:") ? [idIn(p)] : [])))) this.#wear(id);
      this.#light();
      this.#show();
      if (this.#cooker) this.#swapCooked();
      for (const p of this.#reached) {
        // Hidden with its node, its lights too: its copy would show in its place.
        if (this.#values.get(`node:${p.id}/hidden`) === true) continue;
        p.begin();
        this.#undo.push(() => p.end());
      }
    } catch (error) {
      this.end();
      throw error;
    }
  }

  /** The scene's own drawing back, to the last number. */
  end(): void {
    if (!this.#drawing) return;
    this.#drawing = false;
    for (const back of this.#undo.splice(0).reverse()) back();
  }

  #place() {
    const groups = new Map<Id, THREE.Group>();
    for (const [path, value] of this.#values) {
      const [, id, part] = /^node:([^/]+)\/transform\/(position|rotation|scale)$/.exec(path) ?? [];
      const group = id && !this.#rests(path, value) ? sceneView.groupOf(id) : undefined;
      if (!id || !group) continue;
      groups.set(id, group);
      const at = part === "position" ? group.position : part === "rotation" ? group.quaternion : group.scale;
      const was = at.toArray();
      this.#undo.push(() => void at.fromArray(was as never));
      at.fromArray(value as never);
    }
    if (!groups.size) return;
    // The drawings of the app's generators and of placed scenes stand in the world, so what moves their node moves them by hand.
    const generated: { group: THREE.Object3D; space: THREE.Object3D; rest: THREE.Matrix4 }[] = [];
    for (const id of groups.keys())
      for (const n of subtree(model.doc, id)) {
        const space = sceneView.spaceOf(n.id);
        const group = space?.children.find((o) => o.userData.generated);
        // Its matrix is still the rest's: only the groups' own numbers have changed so far.
        if (space && group && !this.#reached.has(this.#placed.get(n.id)!)) generated.push({ group, space, rest: space.matrixWorld.clone() });
      }
    const update = () => {
      for (const group of groups.values()) {
        group.updateWorldMatrix(true, false);
        group.updateMatrixWorld(true);
      }
    };
    // The last thing put right: every place is back by then.
    this.#undo.unshift(update);
    update();
    const moved = new Set<THREE.Object3D>();
    for (const { group, space, rest } of generated) {
      if (moved.has(group)) continue;
      moved.add(group);
      const by = space.matrixWorld.clone().multiply(rest.invert());
      for (const o of group.children) {
        const was = o.matrixWorld.clone();
        this.#undo.push(() => void o.matrixWorld.copy(was));
        o.matrixWorld.premultiply(by);
      }
    }
  }

  #wear(id: Id) {
    const worn = this.#worn.get(id);
    const played = [...this.#values].filter(([p]) => p.startsWith(`material:${id}/`));
    const wearing = this.#wearing().get(id);
    if (!wearing?.length || played.every(([p, v]) => this.#rests(p, v))) return;
    const copy = this.#copyFor(id, new Map(played)) ?? worn?.now;
    const now = this.#worn.get(id);
    if (!copy || !now) return;
    now.now = copy;
    for (const mesh of wearing) {
      const was = mesh.material;
      this.#undo.push(() => (mesh.material = was));
      mesh.material = Array.isArray(was) ? was.map((m) => (m === now.shared ? copy : m)) : copy;
    }
  }

  #light() {
    const settings = new Map<Id, Record<string, Value>>();
    for (const [path, value] of this.#values) {
      const [, id, name] = /^object:([^/]+)\/base\/params\/([^/]+)$/.exec(path) ?? [];
      if (id && name && LIGHT_SETTINGS.has(name) && kindOf(id) === "light" && !unplayable(model.doc, path)) settings.set(id, { ...settings.get(id), [name]: value });
    }
    const exposure = 2 ** (typeof model.doc.viewExposure === "number" ? model.doc.viewExposure : 0);
    const metres = metresPerUnit(model.doc);
    for (const [object, set] of settings) {
      const base = model.doc.objects[object]?.base;
      if (base?.kind !== "light") continue;
      const params = { ...base.params, ...set };
      const strength = strengthOf(base.type, params, metres);
      for (const node of showing(object)) {
        const icon = sceneView.iconOf(node.id);
        let light = lightIn(icon);
        if (icon && !light && (strength || this.#made.has(node.id))) {
          // Switched off in the scene: a light of its own, for as long as this is played.
          let made = this.#made.get(node.id);
          if (!made) this.#made.set(node.id, (made = lightVisual(base.type, { ...params, enabled: true }, node.wireColor, metres)));
          for (const o of made.children) o.visible = o instanceof THREE.Light;
          icon.add(made);
          made.updateWorldMatrix(true, true);
          this.#undo.push(() => icon.remove(made));
          light = lightIn(made);
        }
        if (!light) continue;
        const [color, intensity] = [light.color.clone(), light.intensity];
        const it = light;
        this.#undo.push(() => {
          it.color.copy(color);
          it.intensity = intensity;
        });
        if (strength) light.color.copy(strength.color);
        light.intensity = (strength?.intensity ?? 0) * exposure;
      }
    }
  }

  #show() {
    for (const [path, value] of this.#values) {
      const id = /^node:([^/]+)\/hidden$/.exec(path)?.[1];
      const space = id && sceneView.spaceOf(id);
      if (!id || !space) continue;
      const shown = value !== true && sceneView.wouldShow(id);
      const light = lightIn(sceneView.iconOf(id));
      const placed = placedLightsOf(id)?.group;
      const lights = [...(light ? [light] : []), ...((placed?.children ?? []) as THREE.Light[])];
      if (lights.length && (shown || space.visible)) this.#lit.add(id);
      const was = space.visible;
      const stays = !shown && !!lights.length && this.#lit.has(id);
      space.visible = shown || stays;
      this.#undo.push(() => (space.visible = was));
      if (!stays) continue;
      for (const one of lights) {
        const strength = one.intensity;
        one.intensity = 0;
        this.#undo.push(() => (one.intensity = strength));
      }
      for (const o of [...space.children, ...(light?.parent?.children ?? [])]) {
        if (!o.visible || o === light || o === light?.parent || o === placed) continue;
        o.visible = false;
        this.#undo.push(() => (o.visible = true));
      }
    }
  }

  #swapCooked() {
    const { view } = this.#cooker!;
    for (const node of Object.values(model.doc.nodes)) {
      const made = node.object ? view.madeOf(node.object) : null;
      if (!made) continue;
      for (const part of sceneView.partsOf(node.id)) {
        const o = part as THREE.Mesh | THREE.LineSegments;
        if ((o as unknown as THREE.InstancedMesh).isInstancedMesh) {
          this.#hide(o);
          continue;
        }
        const mesh = (o as THREE.Mesh).isMesh;
        if (!mesh && !(o as THREE.LineSegments).isLineSegments) continue;
        const geometry = (mesh ? made.geometry : made.edges) ?? EMPTY;
        if (geometry === o.geometry) continue;
        if (mesh) giveTangents({ geometry }, o.material);
        const [was, shown] = [o.geometry, o.visible];
        this.#undo.push(() => {
          o.geometry = was;
          o.visible = shown;
        });
        o.geometry = geometry;
        o.visible = geometry !== EMPTY;
      }
      const space = sceneView.spaceOf(node.id);
      if (space && made.instances?.length)
        for (const m of this.#copiesOf(node.id, made.instances)) {
          space.add(m);
          m.updateWorldMatrix(false, false);
          this.#undo.push(() => space.remove(m));
        }
    }
  }
  #hide(o: THREE.Object3D) {
    const was = o.visible;
    o.visible = false;
    this.#undo.push(() => (o.visible = was));
  }
  /** A graph's packed copies as last cooked here, wearing what the node does. */
  #copiesOf(id: Id, of: NonNullable<ReturnType<SceneView["madeOf"]>>["instances"]): THREE.InstancedMesh[] {
    let held = this.#copies.get(id);
    if (held?.of !== of) {
      for (const m of held?.meshes ?? []) m.dispose();
      const surface = sceneView.partsOf(id).find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh | undefined;
      const meshes = of!.map((i) => {
        const mesh = new THREE.InstancedMesh(i.geometry, surface?.material, i.count);
        mesh.instanceMatrix.array.set(i.matrices);
        // The node's own drawing for as long as it is on it (`drawnFor`).
        mesh.userData = { studioId: id, generated: true };
        mesh.layers.set(LAYER.content);
        return mesh;
      });
      this.#copies.set(id, (held = { of, meshes }));
    }
    return held!.meshes;
  }

  /** The placed scenes an input's `values` path reaches into, each a live copy. */
  #placedOf(path: Path): PlacedPose[] {
    const out: PlacedPose[] = [];
    if (this.#gone) return out;
    for (const n of showing(idIn(path))) {
      if (!this.#placed.has(n.id)) this.#placed.set(n.id, PlacedPose.of(n.id));
      const p = this.#placed.get(n.id);
      if (p) out.push(p);
    }
    return out;
  }

  /** Whether something selected shows somewhere else than it stands: its gizmo and brackets would stay behind. */
  movesSelected(): boolean {
    const moved = new Set([...this.#values].flatMap(([p, v]) => (/^node:[^/]+\/transform\//.test(p) && !this.#rests(p, v) ? [idIn(p)] : [])));
    if (!moved.size) return false;
    return selected.value.some((id) => {
      for (let n = model.doc.nodes[id]; n; n = n.parent ? model.doc.nodes[n.parent] : undefined) if (moved.has(n.id)) return true;
      return false;
    });
  }
}

function lightIn(icon: THREE.Object3D | undefined): THREE.Light | undefined {
  return icon?.children.find((o): o is THREE.Light => o instanceof THREE.Light);
}

/** Whether the views draw now: none to compile for without them. */
export const viewsUp = () => !!viewports.value && document.visibilityState !== "hidden";
