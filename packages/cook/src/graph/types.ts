// What an operator is: its settings' kinds and the run that makes geometry from its inputs. Part of packages/cook's
// procedural graphs (graph.ts re-exports them; docs/graphs.md).
import { type Params, type Value } from "@3js-studio/scene";
import { Geometry } from "@open-formats/geo";

export type GraphParamKind = "number" | "integer" | "boolean" | "string" | "choice" | "json";

export interface GraphParam {
  name: string;
  label: string;
  kind: GraphParamKind;
  default: Value;
  min?: number;
  max?: number;
  step?: number;
  /** A length, in the scene's unit: its default is in metres and scaled when the node is made. */
  length?: boolean;
  choices?: string[];
}

/** What an operator may read beside its inputs and settings: the graph's own settings. */
export interface GraphEnv {
  settings: Record<string, number>;
}

export interface GraphOperator {
  type: string;
  version: number;
  label: string;
  category: "Make" | "Points" | "Attributes" | "Deform" | "Combine" | "Surface";
  /** One label per input socket; `many` takes any number on its one socket (Merge). */
  inputs: string[];
  many?: boolean;
  params: GraphParam[];
  /**
   * Its settings that are expressions over attributes and the graph's settings (Attribute Math's Expression): the
   * evaluator keys its result by the values of the settings they read, so changing one cooks it again. Any operator
   * reading an expression says so here, or a setting it reads won't re-cook it.
   */
  expressions?: readonly string[];
  /** What it is in the tools each face of the core answers to, so a user of either finds it (docs/graphs.md, "Faces"). */
  houdini?: string;
  blender?: string;
  summary: string;
  /** `env`: the graph's settings by name (Attribute Math reads them after point and detail attributes). */
  run(inputs: (Geometry | null)[], p: Params, env: GraphEnv): Geometry;
}
