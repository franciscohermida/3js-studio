// Settings a document names that nothing reads: a primitive's `segs` where Max's sphere says `segments`, a modifier's
// setting the engine doesn't have. The engine passes them over and takes its default, so a slip in a hand-written or
// generated document builds something else without a word; the cooker says them in `problems`, as the script API
// refuses them. A leaf: it imports no studio.ts (docs/embedding.md).
import { CABLE, objectSpec, type SceneDocument } from "@3js-studio/scene";
import type { Modifier } from "@open-formats/three-modifiers";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";

/** What a modifier record holds beside the engine's table: a Boolean's operands, Edit Poly's steps, Conform's targets, Loft's shapes and deformation curves. */
const BESIDE_TABLE = new Set(["operands", "ops", "coords", "faces", "targets", "before", "selection"]);
/** What the engine reads of one kind of modifier and its table leaves out: shapes, picked nodes, lists, a section's own sizes. */
const OF_TYPE: { [T in Modifier["type"]]?: readonly (keyof Extract<Modifier, { type: T }>)[] } = {
  array: ["referenceSplineNode"],
  boolean: ["clean", "selectSeam"],
  chamfer: ["edges"],
  loft: ["shapes", "scaleX", "scaleY", "twist", "teeterX", "teeterY", "bevel"],
  pathdeform: ["path", "pathNode"],
  sweep: ["sectionSize", "customSection"],
  unwrap: ["vertices"],
};

/** Each setting no one reads, said by the node that holds it. */
export function unknownSettings(doc: SceneDocument): string[] {
  const out: string[] = [];
  const namesOf = (object: string) =>
    Object.values(doc.nodes)
      .filter((n) => n.object === object)
      .map((n) => n.name)
      .join(", ") || object;
  for (const object of Object.values(doc.objects)) {
    const base = object.base;
    if ((base.kind === "primitive" || base.kind === "shape") && base.params) {
      const spec = objectSpec(base.type);
      if (spec) {
        const known = new Set(spec.parameters.map((p) => p.name));
        // What a cable passes by and the line it was laid by are no fields of its panel.
        const wrong = Object.keys(base.params).filter((k) => !known.has(k) && !(base.type === CABLE && (k === "via" || k === "laid")));
        if (wrong.length) out.push(`${namesOf(object.id)}: a ${base.type} has no ${wrong.join(", ")} (it has ${[...known].join(", ")}); left at its default`);
      }
    }
    for (const id of object.modifiers) {
      const m = doc.modifiers[id];
      const spec = m && (modifierParameters as Record<string, ModifierSpec | undefined>)[m.type];
      if (!m || !spec) continue;
      const known = new Set(spec.parameters.map((p) => p.name));
      const beside = new Set<string>((OF_TYPE as Record<string, readonly string[] | undefined>)[m.type]);
      const wrong = Object.keys(m.params).filter((k) => !known.has(k) && !BESIDE_TABLE.has(k) && !beside.has(k));
      if (wrong.length) out.push(`${namesOf(object.id)}: ${spec.label} has no ${wrong.join(", ")}; left at its default`);
    }
  }
  return out;
}
