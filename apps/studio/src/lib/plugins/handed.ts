// What the studio hands a plugin kept in another repo (plugins/README.md, "A plugin in another repo"): all such a plugin knows the
// studio by, so its files import `three` and its own code and nothing of the studio's. Loaded with the first of them, never by a build.
import { helperDefaults, helperSpec, type Id, inSceneUnits, metresPerUnit, newId, type Params, type PrimitiveParameter, registerHelperSpec, type SceneNode, type Value } from "@3js-studio/scene";
import type { ToolDef } from "@3js-studio/script";
import * as THREE from "three";
import { watch } from "vue";

import { registerHelperIcon } from "../lightView.ts";
import { nextName } from "../names.ts";
import { setRenderMaterial } from "../render/renderMaterial.ts";
import { pluginDrew, waitBeforeDrawing } from "../settled.ts";
import { docVersion, drawnListeners, model, sceneView } from "../studio.ts";
import { objectNotes, type PluginManifest, registerCreateEntry, registerPageTools } from "./plugins.ts";

type Setting = Pick<PrimitiveParameter, "name" | "label" | "unit" | "min" | "max" | "choices" | "hint"> & { kind: "number" | "integer" | "boolean" | "choice" | "color"; default: number | boolean | string };

export interface HandedStudio {
  /** An object type: its settings are the scene's (saved, undone, shown in Modify, set by scripts and tools), what it draws the plugin's. */
  registerObject(spec: { type: string; label: string; settings: readonly Setting[] }): void;
  /** Where Create lists types: a category's button (`geometry`, `helpers`…) and the list under it. */
  registerCreateEntry(category: string, label: string, types: string[]): void;
  registerPageTools(tools: { name: string; description: string; inputSchema: Record<string, unknown>; writes?: boolean; run(args: Record<string, unknown>): unknown }[]): void;
  /** Where an object's drawing hangs: its own space (Z up, in the scene's unit), hidden with it. Nothing while it isn't drawn. */
  spaceOf(id: Id): THREE.Object3D | undefined;
  /** What a mesh renders with, where the views draw it with another. */
  setRenderMaterial(mesh: THREE.Object3D, material: THREE.Material | THREE.Material[] | null): void;
  /** Work a picture or a render waits for. */
  waitBeforeDrawing(wait: () => Promise<unknown>): void;
  /**
   * Called for each object of a type: now, when its settings change, when its space is another (hang the drawing again) and when the
   * scene's unit changes; with nothing once it is gone from the scene.
   */
  onChange(type: string, changed: (id: Id, settings: Params | undefined) => void): void;
  /** The scene's objects of a type, every setting with them. */
  objects(type: string): { id: Id; name: string; settings: Params }[];
  /** Makes an object, or changes one (`id`): one undo step, and `onChange` has been called when it answers. Answers its id. */
  edit(what: { type: string; id?: Id; name?: string; position?: number[]; settings?: Params }): Id;
  metresPerUnit(): number;
  /** What hangs in a space changed: the views draw again. */
  redraw(): void;
  /** What Modify says under the object's settings; "" for nothing. */
  say(id: Id, words: string): void;
}

const paramsOf = (node: SceneNode | undefined, type: string): Params | null => {
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return base?.kind === "helper" && base.type === type ? { ...helperDefaults(type), ...base.params } : null;
};

/** What a plugin hangs in a node's space: one group there, so its drawing counts as the object's (its bounds, Zoom Extents, a picture of it). */
const spaces = new WeakMap<THREE.Object3D, THREE.Group>();
function ownSpace(id: Id): THREE.Group | undefined {
  const space = sceneView.spaceOf(id);
  if (!space) return;
  let own = spaces.get(space);
  if (!own) {
    own = new THREE.Group();
    own.userData = { plugin: true, studioId: id };
    spaces.set(space, own);
    space.add(own);
  }
  return own;
}

/** One `onChange`, and what it was last told of each object. */
interface Follower {
  type: string;
  changed: (id: Id, settings: Params | undefined) => void;
  told: Map<Id, { settings: string; space: THREE.Object3D | undefined }>;
  /** The scene as it was when its objects were last looked for: a frame drawn without an edit asks only about their spaces. */
  version: number;
}
const followers: Follower[] = [];

function tell(f: Follower, force = false): void {
  const { doc } = model;
  const edited = force || f.version !== docVersion.value;
  f.version = docVersion.value;
  const unit = metresPerUnit(doc);
  for (const id of edited ? new Set([...f.told.keys(), ...Object.keys(doc.nodes)]) : [...f.told.keys()]) {
    const settings = paramsOf(doc.nodes[id], f.type);
    const before = f.told.get(id);
    if (!settings) {
      if (!before) continue;
      f.told.delete(id);
      objectNotes.delete(id);
      f.changed(id, undefined);
      continue;
    }
    const now = { settings: JSON.stringify([settings, unit]), space: ownSpace(id) };
    if (before?.settings === now.settings && before.space === now.space) continue;
    // Noted before it is told: what it draws answers with a redraw, which asks here again.
    f.told.set(id, now);
    f.changed(id, settings);
  }
}

/** A setting as an object keeps it, or an error saying what it takes. */
function checked(type: string, settings: Params): Params {
  const spec = helperSpec(type);
  if (!spec) throw new Error(`${type} isn't registered.`);
  for (const [name, value] of Object.entries(settings)) {
    const p = spec.parameters.find((q) => q.name === name);
    if (!p) throw new Error(`${spec.label} has no setting ${name}. It has ${spec.parameters.map((q) => q.name).join(", ")}.`);
    if (p.kind === "choice" && !p.choices?.includes(value as string)) throw new Error(`${p.label} is one of ${p.choices?.join(", ")}, not ${JSON.stringify(value)}.`);
    if (p.kind !== "number" && p.kind !== "integer") continue;
    if (typeof value !== "number" || !Number.isFinite(value) || (p.kind === "integer" && !Number.isInteger(value))) throw new Error(`${p.label} is ${p.kind === "integer" ? "a whole number" : "a number"}, not ${JSON.stringify(value)}.`);
    if (value < (p.min ?? -Infinity) || value > (p.max ?? Infinity)) throw new Error(`${p.label} is ${p.min ?? "any"} to ${p.max ?? "any"}, not ${value}.`);
  }
  return settings;
}

let following = false;
function follow(): void {
  if (following) return;
  following = true;
  const all = () => followers.forEach((f) => tell(f));
  watch(docVersion, all);
  drawnListeners.push(all);
}

/** The studio as one plugin is handed it. */
export function studioFor(manifest: PluginManifest): HandedStudio {
  const own = new Set(manifest.adds.objects);
  return {
    registerObject({ type, label, settings }) {
      // Its manifest is what loads it for a scene that has one.
      if (!own.has(type)) throw new Error(`${manifest.name} registers ${type}, which its plugin.json doesn't list in adds.objects.`);
      registerHelperSpec({ type, label, steps: ["point"], parameters: settings });
      // A cross where it stands: seen and picked before anything of it is drawn.
      registerHelperIcon(type, (_, { inches }) => [0, 1, 2].flatMap((axis) => [-4, 4].map((n) => new THREE.Vector3().setComponent(axis, inches(n)))));
    },
    registerCreateEntry,
    registerPageTools: (tools) => registerPageTools(tools.map((t): ToolDef => ({ ...t, inputSchema: t.inputSchema as ToolDef["inputSchema"], writes: !!t.writes, run: (_, args) => t.run(args) }))),
    spaceOf: ownSpace,
    setRenderMaterial,
    waitBeforeDrawing: (wait) =>
      void waitBeforeDrawing(() => {
        followers.forEach((f) => tell(f));
        return wait();
      }),
    onChange(type, changed) {
      const f: Follower = { type, changed, told: new Map(), version: -1 };
      followers.push(f);
      follow();
      tell(f);
    },
    objects: (type) =>
      Object.values(model.doc.nodes).flatMap((n) => {
        const settings = paramsOf(n, type);
        return settings ? [{ id: n.id, name: n.name, settings }] : [];
      }),
    edit({ type, id, name, position, settings = {} }) {
      const spec = helperSpec(type);
      checked(type, settings);
      if (position && (position.length !== 3 || !position.every(Number.isFinite))) throw new Error("A position is [x, y, z].");
      const at = position as [number, number, number] | undefined;
      const { doc } = model;
      if (id) {
        const node = doc.nodes[id];
        if (!paramsOf(node, type)) throw new Error(`${node?.name ?? id} isn't a ${spec!.label}.`);
        model.transact(`Modify ${spec!.label}`, () => {
          for (const [key, value] of Object.entries(settings)) model.set(`object:${node!.object}/base/params/${key}`, value as Value);
          if (name) model.set(`node:${id}/name`, name);
          if (at) model.set(`node:${id}/transform/position`, at);
        });
      } else {
        const object = newId();
        id = newId();
        const params = { ...inSceneUnits(doc, spec!.parameters, helperDefaults(type)), ...settings };
        const node: SceneNode = {
          id,
          name: name ?? nextName(spec!.label),
          parent: null,
          transform: { position: at ?? [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
          object,
          layer: doc.layers[doc.currentLayer] ? doc.currentLayer : Object.keys(doc.layers)[0]!,
          wireColor: "#8fae7c",
        };
        model.transact(`Create ${spec!.label}`, () => {
          model.set(`object:${object}`, { id: object, base: { kind: "helper", type, params }, modifiers: [] });
          model.set(`node:${id}`, node);
        });
      }
      followers.forEach((f) => tell(f, true));
      return id;
    },
    metresPerUnit: () => metresPerUnit(model.doc),
    redraw() {
      sceneView.redraw([]);
      pluginDrew();
    },
    say: (id, words) => void (words ? objectNotes.set(id, words) : objectNotes.delete(id)),
  };
}
