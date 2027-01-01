// What an input can and can't change in a game, said in a sentence: at a load, and in the studio where it is played.
import { needsCook } from "@3js-studio/cook";
import type { Id, Path, SceneDocument } from "@3js-studio/scene";
import type * as THREE from "three";

import { LIGHT_SETTINGS, lightFor, lightOf } from "./lights.ts";
import { wearer } from "./materials.ts";

export interface Drawn {
  /** Whether the scene's own lights are drawn (true when left out). */
  lights?: boolean | undefined;
  /** What a material is drawn with. */
  material(id: Id): THREE.Material | THREE.Material[] | null;
}

/** Why an input's change to a path never shows, or null. What isn't in the scene at all is `interfaceNotes`' to say. */
export function undrivable(doc: SceneDocument, path: Path, drawn: Drawn): string | null {
  if (needsCook(doc, path)) return null;
  const [head = "", ...keys] = path.split("/");
  const id = head.slice(head.indexOf(":") + 1);
  if (head.startsWith("map:")) return "a map's settings don't change in a game";
  const record = head.startsWith("material:") ? doc.materials?.[id] : undefined;
  if (record) {
    const setting = keys[1]!;
    if (!wearer(record, setting)) return "that setting doesn't change in a game";
    if (record.maps[setting]) return "it has a map, which covers what an input sets";
    const made = drawn.material(id);
    return made && !Array.isArray(made) && made.userData.materialX ? "its material is drawn by a MaterialX graph, which holds its settings" : null;
  }
  const light = head.startsWith("object:") ? lightOf(doc, id) : null;
  if (!light || drawn.lights === false) return null;
  return !lightFor(light.type, light.params) ? "a game makes no light of that kind" : LIGHT_SETTINGS.has(keys[2]!) ? null : "that setting of a light doesn't change in a game";
}
