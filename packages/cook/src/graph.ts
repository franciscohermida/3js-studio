// Procedural graphs (docs/graphs.md): a graph object's operators, wired as Houdini's SOPs and Blender's geometry nodes
// are, evaluated over open-formats' geometry core (@open-formats/geo: points, vertices, primitives and detail, each with
// named attributes that every operator carries along). Synchronous, as the rest of the cooker: a host app cooks what the
// studio shows, with this code.
//
// Each node's result is kept under a key made of its operator, its settings and its inputs' keys, never a dirty flag:
// undo finds a result again, equal branches share one, and a change re-runs only what is downstream of it.
//
// The operators here are thin: each is one of the core's (open-formats' operators.ts), named and given its settings;
// Object Merge, which reads the scene, is the evaluator's own.
//
// The code is in graph/: types.ts (an operator), util.ts (what operators share), ops/ (the operators by category),
// registry.ts (every operator by type@version), evaluate.ts (the evaluator, the scene a graph reads, settings) and
// three.ts (a result as three.js geometry). This file is what the package exports of them.
export { type GraphEnv, type GraphOperator, type GraphParam, type GraphParamKind } from "./graph/types.ts";
export { graphDefaults, graphNodeLabel, graphOperator, graphOperators } from "./graph/registry.ts";
export { GraphCache, shared as graphCache, evaluateGraph, graphLookupIn, graphIsSlow, graphMerges, graphPieces, graphReadsScene, graphSays, graphUpstream, resolveParams, settingsOf, type GraphContext, type GraphLookup, type GraphNodeStats, type GraphResult } from "./graph/evaluate.ts";
export { COMBINE_OPS as VOLUME_OPERATIONS, rowsOf as graphVolumeRows } from "./graph/ops/volumes.ts";
export { attributeRange, GRAPH_SMOOTHING, graphInstances, graphThreeGeometry, takeNormals } from "./graph/three.ts";
