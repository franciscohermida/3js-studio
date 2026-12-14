// What open-formats' geometry engine can do: each Editable Poly operation's levels and whether it is
// checked against Max (`polyOperationList()`), read once the engine has loaded. A leaf, so the
// modules that gate buttons and drags on it don't import the operations for it.
import type { PolyLevel } from "@3js-studio/poly";
import { polyOperationList } from "@open-formats/three-modifiers";
import { shallowRef } from "vue";

export const available = shallowRef<Map<string, { levels: Set<PolyLevel>; checked: boolean }>>(new Map());

export function readOperations(): void {
  try {
    available.value = new Map(polyOperationList().map((o) => [o.op, { levels: new Set(o.levels as PolyLevel[]), checked: o.checked }]));
  } catch {
    available.value = new Map();
  }
}

/** Whether the engine runs an operation at a level (any level, given none). */
/** Buttons that run another operation once their clicks say where. */
const RUNS_AS: Record<string, string> = { swiftLoop: "connect", slicePlane: "slice" };

export function canRun(op: string, level: PolyLevel | null): boolean {
  if (RUNS_AS[op]) return available.value.has(RUNS_AS[op]!);
  const a = available.value.get(op);
  return !!a && (!level || a.levels.has(level));
}

/** The levels the engine runs an operation at, for its tooltip. */
export const levelsOf = (op: string) => [...(available.value.get(op)?.levels ?? [])];
