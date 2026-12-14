// A modifier record as the document keeps it, turned into what open-formats' engine takes. One conversion for the
// studio's views and the cooker, so a stack runs the same in both.
import type { Id, ModifierRecord, SubObjectSelection } from "@3js-studio/scene";
import type { Modifier } from "@open-formats/three-modifiers";

/**
 * A Boolean modifier's operands: nodes whose evaluated meshes it combines with what is below it. One switched off
 * (`enabled: false`) stays in the list and is passed over, so its effect can be seen without it and back again.
 */
export type BooleanOperand = { id: Id; operation: string; enabled?: boolean };
export const operandsOf = (m: ModifierRecord): BooleanOperand[] => (m.type === "boolean" ? ((m.params.operands as BooleanOperand[] | undefined) ?? []) : []);

/** The nodes a modifier takes meshes from: a Boolean's operands, a Conform's targets. */
export const operandNodesOf = (m: ModifierRecord): Id[] => (m.type === "conform" ? ((m.params.targets as Id[] | undefined) ?? []) : operandsOf(m).map((o) => o.id));

/**
 * A sub-object selection as the engine takes it (open-formats' selection channel): the document's, with Soft
 * Selection's settings only while it is on.
 */
export function selectionSpec(selection: SubObjectSelection | undefined | null) {
  if (!selection) return null;
  const { soft, ...rest } = selection;
  return soft?.on ? { ...rest, soft: { falloff: soft.falloff, pinch: soft.pinch, bubble: soft.bubble, ...(soft.edgeDistance ? { edgeDistance: soft.edges } : {}) } } : rest;
}

/** A record as one object runs it: with that object's own context where it shares the modifier (SceneObject.contexts). */
export const recordFor = (object: { contexts?: Record<Id, unknown> } | undefined, record: ModifierRecord): ModifierRecord => {
  const own = object?.contexts?.[record.id];
  return own ? { ...record, params: { ...record.params, context: own as never } } : record;
};

// The document names a Boolean operand's operation in full (`operation`); the engine takes `op`.
export const toModifier = (m: ModifierRecord): Modifier =>
  ({
    type: m.type,
    ...m.params,
    ...(m.params.selection ? { selection: selectionSpec(m.params.selection as unknown as SubObjectSelection) } : {}),
    ...(m.type === "boolean" ? { operands: operandsOf(m).filter((o) => o.enabled !== false).map((o) => ({ id: o.id, op: o.operation })) } : {}),
  }) as Modifier;
