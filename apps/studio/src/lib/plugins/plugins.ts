// Plugins: techniques added to the studio's core (plugins/README.md), as V-Ray and tyFlow are added to Max's.
// A plugin is a folder `plugins/<name>/` beside the studio, built with it: a manifest (`plugin.json`: its name, what it is,
// whether it is experimental, what it adds), its studio side (`studio/index.ts`, loaded on demand), and, where it runs native
// programs, a module the local server loads (`server.ts`, vite.config.ts). It adds to the core through the registries here and
// the core's own (object types, a Modify panel, floating windows, menu actions, page tools), and talks to other plugins only
// through the scene.
//
// Loaded when a scene uses one of its object types or when it is turned on (Customize, or the `plugins` page tool); otherwise
// the page starts with the core alone. A scene that names an object type no plugin here registers keeps the object, as Max keeps
// an object whose plugin is missing. A build of the studio without the folder finds no plugins.
import { helperSpec, type Id, type SceneDocument } from "@3js-studio/scene";
import type { ToolDef } from "@3js-studio/script";
import { useLocalStorage } from "@vueuse/core";
import { outside } from "virtual:studio-plugins";
import { type Component, computed, markRaw, ref, shallowReactive, shallowRef, watch } from "vue";

import { actions, docVersion, model, problem, sceneView } from "../studio.ts";
import type { HandedStudio } from "./handed.ts";

/** What `plugin.json` says of a plugin, before any of its code loads. */
export interface PluginManifest {
  /** Its folder's name, and how scenes and tools name it. */
  name: string;
  label: string;
  /** What it is, in a sentence or two. */
  about: string;
  /** Still being found: shown as such. */
  experimental?: boolean;
  /** What it needs besides the page: "local server" for native programs, which a published studio doesn't have. */
  needs?: string[];
  adds: {
    /** Object types (Create), by the type names scenes keep. */
    objects?: string[];
    windows?: string[];
    actions?: string[];
    pageTools?: string[];
    /** The action that opens its demo scene. */
    demo?: string;
  };
}

/** What a plugin's studio side exports: `activate` registers what it adds. */
export interface PluginModule {
  activate(): void | Promise<void>;
}

// Found at build time: the manifests whole, each plugin's code as a module loaded only when asked for.
const manifests = import.meta.glob<PluginManifest>("../../../../../plugins/*/plugin.json", { eager: true, import: "default" });
const entries = import.meta.glob<PluginModule>("../../../../../plugins/*/studio/index.ts");
const folderOf = (path: string) => path.split("/").at(-2)!;

/** The plugins in this studio, by name: each manifest and how to load its code. */
export const plugins: ReadonlyMap<string, { manifest: PluginManifest; load: () => Promise<PluginModule> }> = new Map([
  // Those kept in other repos, on this machine's dev server alone (hosts.local.json): each handed what it may use (handed.ts).
  ...outside.map(({ manifest, load }) => [manifest.name, { manifest, load: () => handed(manifest, load) }] as const),
  ...Object.entries(manifests).flatMap(([path, manifest]) => {
    const folder = folderOf(path);
    const load = entries[path.replace(/plugin\.json$/, "studio/index.ts")];
    return load && manifest.name === folder ? [[manifest.name, { manifest, load }] as const] : [];
  }),
]);
async function handed(manifest: PluginManifest, load: () => Promise<unknown>): Promise<PluginModule> {
  const [code, { studioFor }] = await Promise.all([load() as Promise<{ activate(studio: HandedStudio): void | Promise<void> }>, import("./handed.ts")]);
  return {
    async activate() {
      await code.activate(studioFor(manifest));
      // Its objects already in the scene drew nothing until now: drawn again with their kind known.
      sceneView.redraw(Object.keys(model.doc.nodes));
    },
  };
}
// Its code changed on disk: what is drawn here was made by the code as the page loaded it (vite.config.ts).
import.meta.hot?.on("3js-studio:plugin-changed", ({ plugin, file }: { plugin: string; file: string }) => {
  if (loadedPlugins.value.includes(plugin)) problem.value = `${plugins.get(plugin)?.manifest.label ?? plugin} changed (${file}): reload the page to use it.`;
});

/** The plugins turned on in this browser (Customize): loaded as the page starts. */
const turnedOn = useLocalStorage<string[]>("3js-studio:plugins-on", []);
/** Those whose code has loaded in this page. */
export const loadedPlugins = ref<string[]>([]);
const loading = new Map<string, Promise<void>>();

/** Loads a plugin's code and lets it register what it adds; once a page. */
export function loadPlugin(name: string): Promise<void> {
  const found = plugins.get(name);
  if (!found) return Promise.reject(new Error(`There is no plugin ${name}${plugins.size ? ` (there are ${[...plugins.keys()].join(", ")})` : ""}.`));
  let held = loading.get(name);
  if (!held) {
    held = found
      .load()
      .then((m) => m.activate())
      .then(() => void (loadedPlugins.value = [...loadedPlugins.value, name]));
    held.catch(() => loading.delete(name));
    loading.set(name, held);
  }
  return held;
}

/** Turns a plugin on (it loads now, and with every page after) or off (the next page leaves it out, unless a scene uses it). */
export async function setPluginOn(name: string, on: boolean): Promise<void> {
  if (!plugins.has(name)) throw new Error(`There is no plugin ${name}.`);
  turnedOn.value = on ? [...new Set([...turnedOn.value, name])] : turnedOn.value.filter((n) => n !== name);
  if (on) await loadPlugin(name);
}
export const pluginIsOn = (name: string) => turnedOn.value.includes(name);

/** The plugin that adds an object type, by the manifests (its code need not have loaded). */
export const pluginOfType = (type: string): PluginManifest | undefined => [...plugins.values()].find((p) => p.manifest.adds.objects?.includes(type))?.manifest;

/** The object types a scene uses that a plugin here adds, by plugin; and those no plugin here adds (kept, drawn as nothing). */
export function pluginsUsedBy(doc: SceneDocument): { used: Map<string, Id[]>; missing: { type: string; nodes: Id[] }[] } {
  const used = new Map<string, Id[]>();
  const missing = new Map<string, Id[]>();
  for (const node of Object.values(doc.nodes)) {
    const base = node.object ? doc.objects[node.object]?.base : undefined;
    if (base?.kind !== "helper") continue;
    const owner = pluginOfType(base.type);
    if (owner) used.set(owner.name, [...(used.get(owner.name) ?? []), node.id]);
    else if (!helperSpec(base.type)) missing.set(base.type, [...(missing.get(base.type) ?? []), node.id]);
  }
  return { used, missing: [...missing].map(([type, nodes]) => ({ type, nodes })) };
}

// ---- What plugins add -----------------------------------------------------------------------------------------------

/** Object types in Create: a category's button (`helpers`, `geometry`…) and the subcategory the plugin's types are listed under. */
export const createEntries = ref<{ category: string; subcategory: string; types: string[] }[]>([]);
export function registerCreateEntry(category: string, subcategory: string, types: string[]): void {
  createEntries.value = [...createEntries.value.filter((e) => !(e.category === category && e.subcategory === subcategory)), { category, subcategory, types }];
}

/** An object type's Modify panel in place of the plain list of its settings: a component given the node's id (`nodeId`). */
export const objectPanels = shallowReactive(new Map<string, Component>());
export function registerObjectPanel(type: string, panel: Component): void {
  objectPanels.set(type, markRaw(panel));
}

/** What an object says under its settings in Modify, by node. */
export const objectNotes = shallowReactive(new Map<Id, string>());

/** Floating windows, mounted beside the studio's own (each shows itself when it is open). */
export const pluginWindows = shallowRef<Component[]>([]);
export function registerWindow(window: Component): void {
  pluginWindows.value = [...pluginWindows.value, markRaw(window)];
}

/** A plugin's menu on the menu bar, by its label, each item an action. */
export const pluginMenus = ref<{ label: string; items: string[] }[]>([]);
const actionLabels = ref<Record<string, string>>({});
export const pluginActionLabel = (id: string): string | undefined => actionLabels.value[id];
/** An action: what a key, a menu item, a button and `run_action` all run. With `menu`, an item on that menu of the menu bar. */
export function registerPluginAction(id: string, label: string, run: () => unknown, menu?: string): void {
  actions.register(id, run);
  actionLabels.value = { ...actionLabels.value, [id]: label };
  if (!menu) return;
  const held = pluginMenus.value.find((m) => m.label === menu);
  if (held) held.items = [...new Set([...held.items, id])];
  else pluginMenus.value = [...pluginMenus.value, { label: menu, items: [id] }];
}

/** Page tools a plugin adds, offered to agents beside the studio's own. */
export const pluginTools = shallowRef<ToolDef[]>([]);
let toolsChanged: () => void = () => {};
export const onPluginTools = (listener: () => void) => void (toolsChanged = listener);
export function registerPageTools(tools: ToolDef[]): void {
  const names = new Set(tools.map((t) => t.name));
  pluginTools.value = [...pluginTools.value.filter((t) => !names.has(t.name)), ...tools];
  toolsChanged();
}

// ---- Starting -------------------------------------------------------------------------------------------------------

/** Customize's items: one a plugin, turning it on or off. */
export const pluginToggles = computed(() =>
  [...plugins.values()].map(({ manifest }) => ({
    id: `plugins.toggle.${manifest.name}`,
    label: `${pluginIsOn(manifest.name) ? "Turn Off" : "Turn On"} ${manifest.label}${manifest.experimental ? " (experimental)" : ""}`,
  })),
);

/** What a page notes about plugins (a plugin that failed to load), for the status bar and `plugins`. */
export const pluginProblem = ref("");

/** Starts what plugins the page has: those turned on load now, and any a scene uses as the scene comes in. */
export function initPlugins(): void {
  for (const { manifest } of plugins.values()) {
    actions.register(`plugins.toggle.${manifest.name}`, () => void setPluginOn(manifest.name, !pluginIsOn(manifest.name)).catch(noteProblem));
  }
  for (const name of turnedOn.value) if (plugins.has(name)) loadPlugin(name).catch(noteProblem);
  watch(
    docVersion,
    () => {
      for (const name of pluginsUsedBy(model.doc).used.keys()) if (!loading.has(name)) loadPlugin(name).catch(noteProblem);
    },
    { immediate: true },
  );
}
function noteProblem(error: unknown) {
  pluginProblem.value = error instanceof Error ? error.message : String(error);
  console.error(error);
}

/** The `plugins` page tool: what plugins this studio has, which are on and loaded, and what the scene uses or lacks. */
export const PLUGIN_TOOL: ToolDef = {
  name: "plugins",
  description:
    "The plugins this studio has (techniques added to the core: simulators, renderers…, each a folder plugins/<name>/ with its README.md and AGENTS.md saying how to use it): each one's name, what it is, whether it is experimental, on (loaded with every page, Customize's Turn On) and loaded in this page, what it adds (object types, windows, actions, page tools, its demo), and what it needs (a local server for native programs). Also what the scene uses, and object types it names that no plugin here adds (kept, drawn as nothing). `on` or `off` turns a plugin on or off; `demo` opens a plugin's demo scene (in place of the scene: save first).",
  inputSchema: {
    type: "object",
    properties: {
      on: { type: "string", description: "A plugin to turn on: it loads now and with every page." },
      off: { type: "string", description: "A plugin to turn off: the next page leaves it out (a scene using it still loads it)." },
      demo: { type: "string", description: "A plugin whose demo scene to open, turning it on." },
    },
  },
  writes: true,
  run: async (_s, a) => {
    if (typeof a.on === "string") await setPluginOn(a.on, true);
    if (typeof a.off === "string") await setPluginOn(a.off, false);
    if (typeof a.demo === "string") {
      await setPluginOn(a.demo, true);
      const action = plugins.get(a.demo)!.manifest.adds.demo;
      if (!action) throw new Error(`${a.demo} has no demo scene.`);
      await (actions.run(action) as unknown);
      await demoOpened.value;
    }
    const { used, missing } = pluginsUsedBy(model.doc);
    return {
      plugins: [...plugins.values()].map(({ manifest }) => ({ ...manifest, on: pluginIsOn(manifest.name), loaded: loadedPlugins.value.includes(manifest.name), usedByScene: (used.get(manifest.name) ?? []).map((id) => model.doc.nodes[id]?.name ?? id) })),
      ...(missing.length && { missingFromScene: missing.map((m) => ({ type: m.type, objects: m.nodes.map((id) => model.doc.nodes[id]?.name ?? id) })) }),
      ...(pluginProblem.value && { problem: pluginProblem.value }),
    };
  },
};

/** A demo being opened, for `plugins` to wait on: a plugin's demo action sets it. */
export const demoOpened = shallowRef<Promise<void> | null>(null);
