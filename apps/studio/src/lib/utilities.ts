// The Utilities tab's entries (UtilitiesPanel.vue): what helps with the scene that is open and isn't in an object's stack. One either opens in
// the tab, under the list, or is a window of its own, which runs its menu action.
import { type Component, computed, defineAsyncComponent } from "vue";

import { docVersion, model } from "./studio.ts";

export interface Utility {
  name: string;
  /** What it is for, in a line; searched too. */
  about: string;
  /** Other words a person may look for it by. */
  words?: string;
  /** What there is of it in this scene, beside its name. */
  now?: () => string;
  /** Shown under the list. */
  panel?: Component;
  /** Or the action that opens its window. */
  action?: string;
}

const published = computed(() => {
  void docVersion.value;
  const inputs = model.doc.asset?.interface?.inputs?.length ?? 0;
  return inputs ? String(inputs) : "";
});

export const UTILITIES: readonly Utility[] = [
  { name: "Check Scene", about: "What is wrong or heavy in this scene, and where", words: "errors problems holes flipped normals missing textures overlap floating flicker z-fighting clean up xview statistics", panel: defineAsyncComponent(() => import("../components/CheckPanel.vue")) },
  { name: "Published Controls", about: "What this scene offers a parent scene, an agent and a game", words: "publish interface inputs states events play sliders", now: () => published.value, panel: defineAsyncComponent(() => import("../components/PublishPanel.vue")) },
  { name: "Summary Info", about: "What the scene weighs, and which objects weigh most", words: "size heavy triangles statistics polygon counter file", action: "file.summaryInfo" },
  { name: "Light Lister", about: "Every light and its settings in one table", words: "lamps intensity", action: "tool.lightLister" },
  { name: "Bake", about: "Light and materials drawn into images", words: "lightmap texture render to texture", action: "render.bake" },
];

/** The entries that hold every word typed, in their name, their line or their other words. */
export function utilitiesFor(typed: string): Utility[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return UTILITIES.filter((u) => words.every((w) => `${u.name} ${u.about} ${u.words ?? ""}`.toLowerCase().includes(w)));
}
