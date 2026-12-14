// Max's Create Shape (Edit Poly's Edit Edges > Create Shape From Selection): edges made a spline object of their own,
// where the object stands, one spline per chain of edges, a loop closed, Smooth or Linear knots. open-formats' engine
// does the chaining (ModifierStack.shapeFromEdges). The studio offers it on picked edges at Edit Poly's Edge level, and
// on a Boolean's seam (the edges where the operands meet, with Select Seam on): the line a weld bead is swept along
// (two tubes meeting, and a weld bead along where they meet).
import { type Id, newId, type SplineData } from "@3js-studio/scene";

import { nextName } from "./names.ts";
import { model, sceneView } from "./studio.ts";

export interface CreateShapeOptions {
  /** The row whose mesh the edges are on: a modifier's id, or "base"; the top of the stack when left out. */
  modifier?: Id | "base";
  /** Vertex pairs on that row's mesh; left out, the edges it passes up (a Boolean's seam with Select Seam on). */
  edges?: readonly (readonly [number, number])[];
  /** Max's Smooth knots; Linear when false (Max's default). */
  smooth?: boolean;
  name?: string;
}

/** Makes the shape and its node beside `node`, one undo step; its id, or why it couldn't. */
export function createShapeFromEdges(node: Id, options: CreateShapeOptions = {}): { id: Id } | { problem: string } {
  const n = model.doc.nodes[node];
  const object = n?.object ? model.doc.objects[n.object] : undefined;
  if (!n || !object) return { problem: "Pick an object with a mesh." };
  const stack = sceneView.stackOf(object.id);
  if (!stack) return { problem: `${n.name} has no mesh to take edges from.` };
  const upTo = options.modifier === undefined ? undefined : options.modifier === "base" ? -1 : object.modifiers.indexOf(options.modifier);
  if (upTo !== undefined && upTo < -1) return { problem: "That modifier isn't on this object." };
  let shape;
  try {
    shape = stack.shapeFromEdges({ upTo, edges: options.edges, smooth: options.smooth ?? false });
  } catch (error) {
    return { problem: `Create Shape: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!shape.splines.length) return { problem: options.edges ? "No edges picked." : "No edges come up from there: turn on the Boolean's Select Seam, or pick edges." };
  const objectId = newId();
  const id = newId();
  model.transact("Create Shape", () => {
    model.set(`object:${objectId}`, { id: objectId, base: { kind: "spline", shape: shape as SplineData }, modifiers: [] });
    // Where the object stands, its pivot offset too (the edges are in its object space); shown, unbaked, no material.
    const { group: _group, hidden: _hidden, bake: _bake, material: _material, ...rest } = structuredClone(n);
    model.set(`node:${id}`, { ...rest, id, object: objectId, name: options.name ?? nextName("Shape001") });
  });
  return { id };
}
