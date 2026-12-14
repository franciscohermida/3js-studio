// Settings a document names that nothing reads: a primitive's `segs` where Max's sphere says `segments`, a modifier's
// setting the engine doesn't have. The engine passes them over and takes its default, so a slip in a hand-written or
// generated document builds something else without a word; the cooker says them in `problems`, as the script API
// refuses them. A leaf: it imports no studio.ts (docs/embedding.md).
import { objectSpec, type SceneDocument } from "@3js-studio/scene";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";

/** What a modifier record holds beside the engine's table: a Boolean's operands, Edit Poly's steps, Conform's targets, Loft's shapes and deformation curves. */
const BESIDE_TABLE = new Set(["operands", "ops", "coords", "faces", "targets", "before", "selection"]);
const LOFT_BESIDE = new Set(["shapes", "scaleX", "scaleY", "twist", "teeterX", "teeterY", "bevel"]);
/** A Boolean's switches, read by the engine's Boolean but not in its table (`clean`, `selectSeam`: a false "has no" on a test model, 2026-12-14). */
const BOOLEAN_BESIDE = new Set(["clean", "selectSeam"]);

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
        const wrong = Object.keys(base.params).filter((k) => !known.has(k));
        if (wrong.length) out.push(`${namesOf(object.id)}: a ${base.type} has no ${wrong.join(", ")} (it has ${[...known].join(", ")}); left at its default`);
      }
    }
    for (const id of object.modifiers) {
      const m = doc.modifiers[id];
      const spec = m && (modifierParameters as Record<string, ModifierSpec | undefined>)[m.type];
      if (!m || !spec) continue;
      const known = new Set(spec.parameters.map((p) => p.name));
      const wrong = Object.keys(m.params).filter((k) => !known.has(k) && !BESIDE_TABLE.has(k) && !(m.type === "loft" && LOFT_BESIDE.has(k)) && !(m.type === "boolean" && BOOLEAN_BESIDE.has(k)));
      if (wrong.length) out.push(`${namesOf(object.id)}: ${spec.label} has no ${wrong.join(", ")}; left at its default`);
    }
  }
  return out;
}
