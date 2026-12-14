// Max's Object Properties (General) and V-Ray's object properties, for the selection: each setting
// read across the selected objects (mixed when they differ, as Max's three-state boxes show) and
// written to all of them as one undo step. The window (ObjectPropertiesWindow.vue) applies each
// change as it is made, as the Layer and Scene Explorers' switches do; Max's dialog waits for OK.
// See-Through (Alt+X) toggles from the keyboard and the menus.
import { DISPLAY_DEFAULTS, type DisplayFlags, RENDER_DEFAULTS, type RenderFlags, type SceneNode, VRAY_DEFAULTS, type VRayObjectProperties } from "@3js-studio/scene";
import { ref } from "vue";

import { withGroupMembers } from "./organise.ts";
import { actions, model, selected, selection } from "./studio.ts";

/** The window's open tab, or null when it is closed. */
export const propertiesTab = ref<"general" | "vray" | null>(null);

export type PropertyGroup = "render" | "display" | "vray";
type Flags = { render: RenderFlags; display: DisplayFlags; vray: VRayObjectProperties };
const DEFAULTS: Flags = { render: RENDER_DEFAULTS, display: DISPLAY_DEFAULTS, vray: VRAY_DEFAULTS };

/** The selected nodes, a closed group's members with it (Max sets these on what the group holds). */
function selectedNodes(): SceneNode[] {
  return [...new Set(withGroupMembers())].map((id) => model.doc.nodes[id]).filter((n): n is SceneNode => !!n);
}

/** The nodes the settings are read from and written to: those that draw something (a group's head draws nothing). */
export function targets(): SceneNode[] {
  const all = selectedNodes();
  const drawn = all.filter((n) => n.object);
  return drawn.length ? drawn : all;
}

/** A setting across the selection: its value (the first node's) and whether the others differ. */
export function propertyOf<G extends PropertyGroup, K extends keyof Flags[G]>(group: G, key: K): { value: Flags[G][K]; mixed: boolean } {
  const values = targets().map((n) => ((n[group] as Partial<Flags[G]> | undefined)?.[key] ?? DEFAULTS[group][key]) as Flags[G][K]);
  const value = values[0] ?? DEFAULTS[group][key];
  return { value, mixed: values.some((v) => v !== value) };
}

/** Sets a setting on every selected node, as one undo step; a value at its default is left out of the record. */
export function setProperty<G extends PropertyGroup, K extends keyof Flags[G]>(group: G, key: K, value: Flags[G][K], label = "Object Properties"): void {
  const nodes = targets();
  if (!nodes.length) return;
  model.transact(
    label,
    () => {
      for (const n of nodes) {
        const next: Record<string, unknown> = { ...(n[group] as object | undefined), [key]: value };
        if (value === DEFAULTS[group][key]) delete next[key as string];
        model.set(`node:${n.id}/${group}`, Object.keys(next).length ? (next as never) : undefined);
      }
    },
    // A spinner dragged writes many values: one step. A box ticked twice is two.
    typeof value === "number" ? { merge: `properties/${group}/${String(key)}/${nodes.map((n) => n.id).join(",")}` } : undefined,
  );
}

/** Hide or Freeze across the selection: the value and whether they differ. */
export function stateOf(key: "hidden" | "frozen"): { value: boolean; mixed: boolean } {
  const values = targets().map((n) => !!n[key]);
  return { value: values[0] ?? false, mixed: values.some((v) => v !== values[0]) };
}
export function setState(key: "hidden" | "frozen", on: boolean): void {
  // Groups' heads too, as Hide Selection and Freeze Selection set them.
  const nodes = selectedNodes();
  if (!nodes.length) return;
  model.transact("Object Properties", () => nodes.forEach((n) => model.set(`node:${n.id}/${key}`, on ? true : undefined)));
  // What is hidden or frozen can't stay selected, as Max deselects it.
  if (on) selection.clear();
}

/** Alt+X: See-Through on for the selection, or off when every selected object has it already. */
export function toggleSeeThrough(): void {
  const { value, mixed } = propertyOf("display", "seeThrough");
  setProperty("display", "seeThrough", mixed ? true : !value, "See-Through");
}

/** Registers the actions; studio.ts calls it once it has loaded (the two import each other). */
export function registerObjectProperties(): void {
  actions.register("edit.objectProperties", () => {
    if (targets().length) propertiesTab.value = "general";
  });
  actions.register("edit.boaRayProperties", () => {
    if (targets().length) propertiesTab.value = "vray";
  });
  actions.register("display.seeThrough", toggleSeeThrough);
}
