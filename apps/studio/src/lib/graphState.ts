// The graph editor's view state, apart from graphs.ts so studio.ts can read it without loading the editor's module
// (which imports studio.ts). Never saved: which node the views show is each person's (docs/graphs.md, "The document").
import type { Id } from "@3js-studio/scene";
import { ref } from "vue";

export const graphEditorOpen = ref(false);

/** The node a graph object's views show in place of its output (Houdini's display flag), or null for the output. */
export const graphDisplay = ref<{ object: Id; node: Id } | null>(null);

/** An attribute a graph object's views show as colour (Houdini's visualiser, Blender's Viewer); each person's own. */
export const graphColour = ref<{ object: Id; attribute: string } | null>(null);

/**
 * What graphs.ts offers the page's tools (script.ts), set when it loads: a tool importing it on demand loaded a second
 * copy of the studio's modules after a hot update, which stops on their import cycle.
 */
export const graphHooks: {
  create?: (start: string, options: { name?: string; at?: [number, number, number] }) => Id;
  /** Shows a graph object's node in the views (null: its output) and an attribute as colour (null: its material). */
  show?: (object: Id, node: Id | null, attribute: string | null) => void;
  /** Each node's stats and the problems, as the editor shows them (the output's chain, or a node's). */
  stats?: (object: Id, node: Id | null) => Promise<unknown>;
  /** Waits, at most about `limit` milliseconds, for the graphs that cook off the page (signed volumes) to be drawn: whether they are. */
  drawn?: (limit: number) => Promise<boolean>;
} = {};
