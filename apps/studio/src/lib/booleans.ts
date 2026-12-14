// Max's Boolean modifier (2024 on), the studio's side: picking operands in the views, the operand
// list, and what each operand does. open-formats evaluates it (the base, then each operand in list
// order); sceneView hands it each operand's evaluated mesh and where it stands.
//
// One deliberate difference from Max: operands stay nodes of the scene, as Max's Use Live Reference
// keeps them, rather than being captured into the modifier (Max's default). The document keeps one
// record per thing, operands move and are edited like any object, and Hide Reference hides them on
// adding, as Max does by default. Extract Operand takes one out of the list and shows it again.
import type { Id } from "@3js-studio/scene";
import { ref, watch } from "vue";

import { model } from "./studio.ts";
import { pickingTarget, pickPrompt } from "./picking.ts";

export type BooleanOperation = "union" | "intersect" | "subtract" | "split" | "merge" | "attach" | "insert";
export interface BooleanOperand {
  /** The operand's node. */
  id: Id;
  operation: BooleanOperation;
  /** Use Material: the result takes the operand's material ("operand") or keeps the base's. */
  applyMaterial?: "operand" | "keep";
  /** Switched off: kept in the list and passed over, the result shown without it (absent: on). */
  enabled?: boolean;
}

/** Max's operations in its Add Operands order, each with the colour Max outlines its operands in. */
export const BOOLEAN_OPERATIONS: { id: BooleanOperation; label: string; color: string; hint: string }[] = [
  { id: "union", label: "Union", color: "#4fc36b", hint: "Unifies the volumes; what overlaps goes" },
  { id: "intersect", label: "Intersect", color: "#e8d24a", hint: "Keeps only the volume both share" },
  { id: "subtract", label: "Subtract", color: "#4f8df0", hint: "Removes the operand's volume from the base" },
  { id: "split", label: "Split", color: "#49c6c9", hint: "Adds edges on the base where the operand crosses it" },
  { id: "merge", label: "Merge", color: "#a46ae8", hint: "Joins both meshes, cut where they cross, removing nothing" },
  { id: "attach", label: "Attach", color: "#f0a23e", hint: "Joins the meshes as separate elements, untouched" },
  { id: "insert", label: "Insert", color: "#f04a3e", hint: "Cuts the operand's shape out of the result and keeps the operand whole" },
];

/** Hide Reference: operands are hidden as they are added (Max's default). */
export const hideReference = ref(true);
/** The operation being added by picking, or null. */
export const addingOperation = ref<BooleanOperation | null>(null);
// A right click or Esc ends picking (tools.ts): the button lets go with it.
watch(pickingTarget, (pick) => {
  if (!pick) addingOperation.value = null;
});

const operandsOf = (modifier: Id) => (model.doc.modifiers[modifier]?.params.operands as BooleanOperand[] | undefined) ?? [];
const setOperands = (modifier: Id, operands: BooleanOperand[], label: string) => model.set(`modifier:${modifier}/params/operands`, operands as never, { label });

/** The nodes showing the object that holds this modifier: they can't be its own operands. */
function ownersOf(modifier: Id): Set<Id> {
  const objects = Object.values(model.doc.objects).filter((o) => o.modifiers.includes(modifier)).map((o) => o.id);
  return new Set(Object.values(model.doc.nodes).filter((n) => n.object && objects.includes(n.object)).map((n) => n.id));
}

/** A Boolean button: each click on an object adds it with the operation, until a right click or Esc (or the same button again). */
export function addOperands(modifier: Id, operation: BooleanOperation): void {
  if (addingOperation.value === operation) return stopAdding();
  addingOperation.value = operation;
  const label = BOOLEAN_OPERATIONS.find((o) => o.id === operation)!.label;
  pickPrompt.value = `${label}: click objects to add them as operands (right click or Esc to stop)`;
  const pick = (id: Id | undefined) => {
    const node = id ? model.doc.nodes[id] : undefined;
    const taken = operandsOf(modifier).some((o) => o.id === id);
    if (id && node?.object && !ownersOf(modifier).has(id) && !taken) {
      model.transact(`Add ${label} Operand`, () => {
        setOperands(modifier, [...operandsOf(modifier), { id, operation }], `Add ${label} Operand`);
        if (hideReference.value) model.set(`node:${id}/hidden`, true);
      });
    }
    // The mode stays on for the next pick, as Max's does.
    if (addingOperation.value === operation) pickingTarget.value = pick;
  };
  pickingTarget.value = pick;
}

export function stopAdding(): void {
  addingOperation.value = null;
  if (pickingTarget.value) pickingTarget.value = null;
  pickPrompt.value = "";
}

export function setOperation(modifier: Id, k: number, operation: BooleanOperation): void {
  const operands = operandsOf(modifier).map((o, j) => (j === k ? { ...o, operation } : o));
  setOperands(modifier, operands, "Change Operation");
}

export function setUseMaterial(modifier: Id, k: number, on: boolean): void {
  const operands = operandsOf(modifier).map((o, j) => (j === k ? { ...o, applyMaterial: on ? ("operand" as const) : ("keep" as const) } : o));
  setOperands(modifier, operands, "Use Material");
}

/** The Boolean's own switches, each off unless true (`clean` since three-modifiers 0.6.22), open-formats' three-modifiers. */
export function setBooleanSwitch(modifier: Id, name: "clean" | "selectSeam", on: boolean): void {
  model.set(`modifier:${modifier}/params/${name}`, on, { label: name === "clean" ? "Clean Result" : "Select Seam" });
}

/** Switches an operand off or on: off, it stays in the list and the Boolean is worked out without it. */
export function setOperandEnabled(modifier: Id, k: number, on: boolean): void {
  const operands = operandsOf(modifier).map((o, j) => {
    if (j !== k) return o;
    const { enabled: _enabled, ...rest } = o;
    return on ? rest : { ...rest, enabled: false };
  });
  setOperands(modifier, operands, on ? "Operand On" : "Operand Off");
}

/** Moves an operand up or down the list: the Boolean is worked out again in the new order. */
export function moveOperand(modifier: Id, k: number, by: -1 | 1): void {
  const operands = [...operandsOf(modifier)];
  const to = k + by;
  if (to < 0 || to >= operands.length) return;
  [operands[k], operands[to]] = [operands[to]!, operands[k]!];
  setOperands(modifier, operands, "Reorder Operands");
}

/** Extract Operand: out of the list, its node shown again where it stands. */
export function extractOperand(modifier: Id, k: number): void {
  const operand = operandsOf(modifier)[k];
  if (!operand) return;
  model.transact("Extract Operand", () => {
    setOperands(modifier, operandsOf(modifier).filter((_, j) => j !== k), "Extract Operand");
    if (model.doc.nodes[operand.id]?.hidden) model.set(`node:${operand.id}/hidden`, false);
  });
}

/** An operand's name, or a note when its node was deleted. */
export const operandName = (id: Id) => model.doc.nodes[id]?.name ?? "(deleted)";
export const operandList = operandsOf;