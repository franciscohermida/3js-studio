// Max's named selection sets: the main toolbar's Create Selection Set field. With no level on it
// names the selected nodes (the document's `selectionSets`, also read from .max files); at a
// sub-object level it names the picked parts of that object's row and level (the object's own
// `selectionSets`). Typing a new name and Enter makes a set of what is selected; choosing a name
// selects it again. Edit Geometry's Named Selections Copy and Paste carry a level's set to another
// object, by index, as Max does (so on a different mesh it picks different parts).
import { type Id, INSIDE, type SubObjectSet } from "@3js-studio/scene";
import { computed, shallowRef } from "vue";

import { insideOf, isInside, openInside } from "./inside.ts";
import { docVersion, model, selected, selection } from "./studio.ts";
import { pickedPoints, setPolyPicked, subObject } from "./subobjects.ts";

const objectOf = (node: Id) => model.doc.nodes[node]?.object;

/** The level in use, as a set's place: the object, its row and level. */
function here(): { object: Id; row: Id | "base"; level: string } | null {
  const s = subObject.value;
  const object = s && objectOf(s.node);
  return s && object ? { object, row: s.modifier, level: s.level } : null;
}

const setsAt = (at: NonNullable<ReturnType<typeof here>>) => (model.doc.objects[at.object]?.selectionSets ?? []).filter((s) => s.row === at.row && s.level === at.level);

/** The names the field offers: the level's sets, or the scene's. */
export const namedSets = computed(() => {
  void docVersion.value;
  void subObject.value;
  const at = here();
  return at ? setsAt(at).map((s) => s.name) : (model.doc.selectionSets ?? []).map((s) => s.name);
});

/** Selects the set of that name, or makes one of what is selected now; false when there is nothing to name. */
export function useNamedSet(name: string): boolean {
  name = name.trim();
  if (!name) return false;
  const at = here();
  if (at) {
    const found = setsAt(at).find((s) => s.name === name);
    if (found) {
      setPolyPicked(at.level as never, found.indices);
      return true;
    }
    if (!pickedPoints.value.size) return false;
    const sets = [...(model.doc.objects[at.object]?.selectionSets ?? []), { name, row: at.row, level: at.level, indices: [...pickedPoints.value].sort((a, b) => a - b) }];
    model.set(`object:${at.object}/selectionSets`, sets, { label: "Create Selection Set" });
    return true;
  }
  const found = (model.doc.selectionSets ?? []).find((s) => s.name === name);
  if (found) {
    const there = found.nodes.filter((id) => (isInside(id) ? insideOf(id) : model.doc.nodes[id]));
    // One inside a placement is picked only while that is open.
    for (const id of there) if (isInside(id)) openInside(id.slice(0, id.lastIndexOf(INSIDE)));
    selection.set(there);
    return true;
  }
  if (!selected.value.length) return false;
  model.set("scene/selectionSets", [...(model.doc.selectionSets ?? []), { name, nodes: [...selected.value] }], { label: "Create Selection Set" });
  return true;
}

/** Edit Geometry's Named Selections: the set Copy took, for Paste at the same level of another object. */
export const copiedSet = shallowRef<Omit<SubObjectSet, "row"> | null>(null);

export function copyNamedSet(name: string): void {
  const at = here();
  const found = at && setsAt(at).find((s) => s.name === name);
  if (found) copiedSet.value = { name: found.name, level: found.level, indices: [...found.indices] };
}

/** Pastes the copied set as a set of the level in use (replacing one of the same name); false when the level differs. */
export function pasteNamedSet(): boolean {
  const at = here();
  const c = copiedSet.value;
  if (!at || !c || c.level !== at.level) return false;
  const others = (model.doc.objects[at.object]?.selectionSets ?? []).filter((s) => !(s.row === at.row && s.level === at.level && s.name === c.name));
  model.set(`object:${at.object}/selectionSets`, [...others, { ...c, row: at.row }], { label: "Paste Named Selection" });
  return true;
}
