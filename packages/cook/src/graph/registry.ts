// Every operator by its `type@version`, in the editor's order of categories, and a node's defaults and label. Part of
// packages/cook's procedural graphs (graph.ts re-exports them; docs/graphs.md).
import { type GraphNode, type Params } from "@3js-studio/scene";
import { type GraphOperator } from "./types.ts";
import { MAKE } from "./ops/make.ts";
import { POINTS } from "./ops/points.ts";
import { ATTRIBUTES } from "./ops/attributes.ts";
import { DEFORM } from "./ops/deform.ts";
import { COMBINE } from "./ops/combine.ts";
import { SURFACE } from "./ops/surface.ts";
import { VOLUMES } from "./ops/volumes.ts";

export const OPERATORS: GraphOperator[] = [...MAKE, ...POINTS, ...ATTRIBUTES, ...DEFORM, ...COMBINE, ...SURFACE, ...VOLUMES];
export const graphOperators: readonly GraphOperator[] = OPERATORS;
export const byKey = new Map(OPERATORS.map((o) => [`${o.type}@${o.version}`, o]));

/** The operator a node names (`type@version`), or undefined. */
export const graphOperator = (op: string): GraphOperator | undefined => byKey.get(op);

/** Every setting of an operator at its default, lengths scaled from metres by `metres` (scene units in a metre). */
export function graphDefaults(op: GraphOperator, metres = 1): Params {
  return Object.fromEntries(op.params.map((s) => [s.name, s.length && typeof s.default === "number" ? s.default * metres : s.default]));
}

/** A node's label: its name, else its operator's. */
export const graphNodeLabel = (node: GraphNode) => node.name || graphOperator(node.op)?.label || node.op;
