// Procedural graph objects (docs/graphs.md): making one, and every edit the graph editor makes to its graph, each one
// undo step through the document. The cooker evaluates them (packages/cook graph.ts); the views draw them through the
// modifier stack, so a graph object takes modifiers as any primitive does.
import { evaluateGraph, graphDefaults, graphOperator, graphOperators, graphUpstream, type GraphOperator } from "@3js-studio/cook";
import { assetWith, baseObjectOf, type GraphNode, type GraphRecord, type GraphSetting, type Id, metresPerUnit, newId, trackId, trackPath, type Value, withKeys } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";

import { graphColour, graphDisplay, graphEditorOpen, graphHooks } from "./graphState.ts";
import { actions, docVersion, model, selected, selection, sceneView } from "./studio.ts";
import { cooksElsewhere, drawnReports, graphContextFor, reportFromWorker, volumesDrawn } from "./graphContext.ts";
import { graphReport } from "./graphReport.ts";
import { attributesRead } from "./materials/build.ts";

export { graphColour, graphDisplay, graphEditorOpen };

/** Shows one of a graph's attributes as colour in the views, or the material again with null. */
export function colourGraphBy(object: Id, attribute: string | null) {
  const was = graphColour.value;
  graphColour.value = attribute ? { object, attribute } : null;
  if (was && was.object !== object) sceneView.refresh(was.object);
  sceneView.refresh(object);
  for (const n of Object.values(model.doc.nodes)) if (n.object === object) sceneView.redraw([n.id]);
}

actions.register("graph.geometryGraph", () => (graphEditorOpen.value = !graphEditorOpen.value));

/** The graph object a node shows, through references, or null. */
export function graphObjectOf(node: Id | undefined | null): Id | null {
  const object = node ? model.doc.nodes[node]?.object : null;
  const base = object ? baseObjectOf(model.doc, object) : undefined;
  return base?.base.kind === "graph" ? base.id : null;
}

/** The graph the editor edits: the selected graph object's, else the last one it had while that still exists. */
const lastEdited = ref<Id | null>(null);
export const editedObject = computed<Id | null>(() => {
  void docVersion.value;
  const picked = selected.value.length === 1 ? graphObjectOf(selected.value[0]) : null;
  if (picked) return picked;
  const last = lastEdited.value;
  return last && model.doc.objects[last]?.base.kind === "graph" ? last : null;
});
watch(editedObject, (id) => id && (lastEdited.value = id));

export function graphOf(object: Id | null): GraphRecord | null {
  const base = object ? model.doc.objects[object]?.base : undefined;
  return base?.kind === "graph" ? base.graph : null;
}

const graphPath = (object: Id) => `object:${object}/base/graph`;
/** Scene units in a metre: operator defaults are in metres. */
const unitsPerMetre = () => 1 / metresPerUnit(model.doc);

/** A node of an operator with every setting at its default (lengths in the scene's unit). */
export function graphNodeOf(op: GraphOperator, inputs: (Id | null)[] = []): GraphNode {
  return { op: `${op.type}@${op.version}`, params: graphDefaults(op, unitsPerMetre()), inputs: op.many ? inputs : op.inputs.map((_, k) => inputs[k] ?? null) };
}

/** Adds a node of an operator at a place in the editor, its first input wired from `after` (as Houdini appends a node to the one picked): its id. */
export function addGraphNode(object: Id, type: string, at: [number, number], after?: Id | null): Id | null {
  const op = graphOperators.find((o) => o.type === type);
  const graph = graphOf(object);
  if (!op || !graph) return null;
  const id = newId();
  const node = graphNodeOf(op, after && (op.inputs.length || op.many) ? [after] : []);
  model.transact(`Add ${op.label}`, () => {
    model.set(`${graphPath(object)}/nodes/${id}`, node as never);
    model.set(`${graphPath(object)}/ui/at/${id}`, at);
    // The first node, or one appended after the output, becomes the output.
    if (!graph.output || (after && graph.output === after)) model.set(`${graphPath(object)}/output`, id);
  });
  return id;
}

/** Whether wiring `from` into `to` would make a node take its own result. */
export const wouldLoop = (graph: GraphRecord, from: Id, to: Id) => graphUpstream(graph, from).has(to);

/** Wires a node's result into a socket (`input` its number; a Merge's sockets grow), or empties one with null. */
export function wireGraph(object: Id, to: Id, input: number, from: Id | null): boolean {
  const graph = graphOf(object);
  const node = graph?.nodes[to];
  if (!graph || !node) return false;
  if (from && wouldLoop(graph, from, to)) return false;
  const many = graphOperator(node.op)?.many;
  let inputs = [...node.inputs];
  if (many) {
    if (from === null) inputs.splice(input, 1);
    else if (input >= inputs.length) inputs.push(from);
    else inputs[input] = from;
    inputs = inputs.filter((i): i is Id => !!i);
  } else inputs[input] = from;
  model.set(`${graphPath(object)}/nodes/${to}/inputs`, inputs, { label: from ? "Wire" : "Unwire" });
  return true;
}

/** Deletes nodes, emptying the sockets they fed; the output moves to what fed a deleted output, as Houdini's does. */
export function deleteGraphNodes(object: Id, ids: Id[]) {
  const graph = graphOf(object);
  if (!graph || !ids.length) return;
  const doomed = new Set(ids.filter((id) => graph.nodes[id]));
  model.transact(doomed.size === 1 ? "Delete Node" : `Delete ${doomed.size} Nodes`, () => {
    for (const [id, n] of Object.entries(graph.nodes)) {
      if (doomed.has(id) || !n.inputs.some((i) => i && doomed.has(i))) continue;
      const many = graphOperator(n.op)?.many;
      model.set(`${graphPath(object)}/nodes/${id}/inputs`, many ? n.inputs.filter((i) => !i || !doomed.has(i)) : n.inputs.map((i) => (i && doomed.has(i) ? null : i)));
    }
    if (graph.output && doomed.has(graph.output)) {
      let next: Id | null = graph.output;
      while (next && doomed.has(next)) next = graph.nodes[next]?.inputs.find((i) => !!i) ?? null;
      model.set(`${graphPath(object)}/output`, next);
    }
    for (const id of doomed) {
      model.set(`${graphPath(object)}/nodes/${id}`, undefined);
      model.set(`${graphPath(object)}/ui/at/${id}`, undefined);
    }
  });
  if (graphDisplay.value?.object === object && doomed.has(graphDisplay.value.node)) graphDisplay.value = null;
}

/** A node's setting; a drag on one spinner merges into one undo step. */
export function setGraphParam(object: Id, node: Id, name: string, value: Value) {
  model.set(`${graphPath(object)}/nodes/${node}/params/${name}`, value, { label: "Set Node Setting", merge: `graph-param:${object}:${node}:${name}` });
}

/** One of the graph's own settings made, changed or (with undefined) removed. */
export function setGraphSetting(object: Id, name: string, setting: GraphSetting | undefined) {
  // A graph with none yet has no settings to write into (an empty graph's first Add a Setting threw).
  if (!graphOf(object)?.settings) {
    if (!setting) return;
    model.set(`${graphPath(object)}/settings`, { [name]: setting } as never, { label: "Set Graph Setting" });
    return;
  }
  model.set(`${graphPath(object)}/settings/${name}`, setting as never, { label: setting ? "Set Graph Setting" : "Remove Graph Setting", merge: `graph-setting:${object}:${name}` });
}

/** A setting renamed, and every node formula and Attribute Math expression that names it written to the new name. */
export function renameGraphSetting(object: Id, from: string, to: string) {
  const graph = graphOf(object);
  const setting = graph?.settings?.[from];
  if (!graph || !setting || !/^[A-Za-z_]\w{0,63}$/.test(to) || graph.settings?.[to]) return false;
  const word = new RegExp(`(?<![\\w.])${from}(?![\\w(])`, "g");
  // In an expression an attribute wins over a setting of the same name: there the name is the attribute's, and stays.
  const context = graphContextFor(object);
  // One that only a worker cooks says it as it was last drawn.
  const drawn = cooksElsewhere(object) ? drawnReports.get(object) : undefined;
  const attributeThere = (n: GraphNode) =>
    n.inputs.some((i) => {
      if (drawn) return !!i && !!drawn.stats[i]?.attributes.includes(from);
      const g = i ? evaluateGraph(graph, i, undefined, context).geometry : null;
      return !!(g?.get("point", from) ?? g?.get("detail", from));
    });
  const fromPath = graphSettingPath(object, from), toPath = graphSettingPath(object, to);
  const animation = model.doc.animation;
  model.transact("Rename Graph Setting", () => {
    model.set(`${graphPath(object)}/settings/${to}`, setting as never);
    model.set(`${graphPath(object)}/settings/${from}`, undefined);
    for (const [id, n] of Object.entries(graph.nodes))
      for (const [k, v] of Object.entries(n.params)) {
        if (typeof v !== "string" || !(v.startsWith("=") || (graphOperator(n.op)?.expressions?.includes(k) ?? false))) continue;
        word.lastIndex = 0;
        if (!word.test(v)) continue;
        word.lastIndex = 0;
        if (!v.startsWith("=") && attributeThere(n)) continue;
        model.set(`${graphPath(object)}/nodes/${id}/params/${k}`, v.replace(word, to));
      }
    // A colour named inside a setting that is a list or an object (a Color Ramp's stops: { color: "=tip" }).
    const renamed = (v: unknown): unknown => (v === `=${from}` ? `=${to}` : Array.isArray(v) ? v.map(renamed) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renamed(x)])) : v);
    for (const [id, n] of Object.entries(graph.nodes))
      for (const [k, v] of Object.entries(n.params))
        if (v && typeof v === "object" && JSON.stringify(v).includes(`"=${from}"`)) model.set(`${graphPath(object)}/nodes/${id}/params/${k}`, renamed(v) as never);
    // Its keys move with it, and so does its place among what the scene exposes.
    const track = animation?.tracks[trackId(fromPath)];
    if (track) {
      model.set(trackPath(trackId(toPath)), withKeys(track, track.keys, toPath) as never);
      model.set(trackPath(trackId(fromPath)), undefined);
    }
    const exposed = model.doc.asset?.exposed;
    if (exposed?.some((e) => e.path === fromPath)) model.set("scene/asset", { ...model.doc.asset!, exposed: exposed.map((e) => (e.path === fromPath ? { ...e, path: toPath } : e)) } as never);
  });
  return true;
}

/** The path a graph setting's value is written at: what a scene exposes to whoever places it. */
export const graphSettingPath = (object: Id, name: string) => `object:${object}/base/graph/settings/${name}/value`;

/** The key a graph setting is exposed under in this scene, or undefined. */
export function exposedKey(object: Id, name: string): string | undefined {
  return model.doc.asset?.exposed.find((e) => e.path === graphSettingPath(object, name))?.key;
}

/**
 * A graph setting offered to whoever places this scene, or no longer (Houdini's promoting a parameter to the asset, an
 * Unreal material parameter): an entry of the scene's `asset.exposed`, keyed by the setting's name (with the object's
 * when another setting already has that key), labelled as the setting is. A placement then sets it, or follows it.
 */
export function exposeGraphSetting(object: Id, name: string, on: boolean) {
  const path = graphSettingPath(object, name);
  const exposed = [...(model.doc.asset?.exposed ?? [])].filter((e) => e.path !== path);
  if (on) {
    const setting = graphOf(object)?.settings?.[name];
    const nodeName = Object.values(model.doc.nodes).find((n) => n.object === object)?.name ?? "graph";
    const key = exposed.some((e) => e.key === name) ? `${nodeName} ${name}` : name;
    exposed.push({ key, label: setting?.label ?? name, path });
  }
  model.set("scene/asset", assetWith({ ...model.doc.asset, exposed }) as never, { label: on ? "Expose Setting" : "Stop Exposing Setting" });
}

export function setGraphOutput(object: Id, node: Id) {
  model.set(`${graphPath(object)}/output`, node, { label: "Set Output" });
}

export function setGraphBypass(object: Id, node: Id, bypass: boolean) {
  model.set(`${graphPath(object)}/nodes/${node}/bypass`, bypass || undefined, { label: bypass ? "Bypass Node" : "Stop Bypassing Node" });
}

export function renameGraphNode(object: Id, node: Id, name: string) {
  model.set(`${graphPath(object)}/nodes/${node}/name`, name.trim() || undefined, { label: "Rename Node" });
}

export function moveGraphNodes(object: Id, moved: { id: Id; at: [number, number] }[]) {
  model.transact("Move Nodes", () => {
    for (const m of moved) model.set(`${graphPath(object)}/ui/at/${m.id}`, m.at);
  });
}

/** Shows a node's result in the views instead of the output (Houdini's display flag), or the output again. */
export function showGraphNode(object: Id, node: Id | null) {
  const was = graphDisplay.value;
  graphDisplay.value = node && graphOf(object)?.output !== node ? { object, node } : null;
  if (was && was.object !== object) sceneView.refresh(was.object);
  sceneView.refresh(object);
}

// --- Starting graphs ---------------------------------------------------------------------------------------------------

type Plan = { output: string; nodes: Record<string, { type: string; params?: Record<string, number | string | boolean>; inputs?: string[]; at: [number, number] }> };

/** Graphs to start from: each a small lesson in the operators (and what Houdini and Blender call them). */
export const GRAPH_STARTS: { key: string; label: string; summary: string; plan: Plan }[] = [
  { key: "empty", label: "Empty Graph", summary: "A sphere to begin from.", plan: { output: "a", nodes: { a: { type: "sphere", at: [0, 0] } } } },
  {
    key: "rock",
    label: "Rock",
    summary: "A sphere pushed out along its normals by ridged noise, then relaxed.",
    plan: {
      output: "smooth",
      nodes: {
        ball: { type: "sphere", params: { radius: 0.6, detail: 5 }, at: [0, 0] },
        noise: { type: "noise", params: { size: 0.45, octaves: 4, ridged: true, seed: 3 }, inputs: ["ball"], at: [0, 110] },
        push: { type: "displace", params: { scale: 0.22 }, inputs: ["noise"], at: [0, 220] },
        smooth: { type: "smooth", params: { iterations: 3, strength: 0.4 }, inputs: ["push"], at: [0, 330] },
      },
    },
  },
  {
    key: "pebbles",
    label: "Pebble Bed",
    summary: "Points scattered on a grid, each given a random size, melted into blobs where they touch, beside beads copied onto the same points.",
    plan: {
      output: "both",
      nodes: {
        floor: { type: "grid", params: { width: 3, length: 3, columns: 12, rows: 12 }, at: [0, 0] },
        points: { type: "scatter", params: { count: 90, spacing: 0.22, seed: 2 }, inputs: ["floor"], at: [0, 110] },
        sizes: { type: "randomize", params: { attribute: "scale", min: 0.4, max: 1.1, seed: 4 }, inputs: ["points"], at: [0, 220] },
        blobs: { type: "pointsToSurface", params: { radius: 0.14, melt: 0.05, voxel: 0.025 }, inputs: ["sizes"], at: [-150, 340] },
        bead: { type: "sphere", params: { radius: 0.05, detail: 2 }, at: [210, 220] },
        beads: { type: "copyToPoints", params: { scale: 0.8 }, inputs: ["bead", "sizes"], at: [150, 340] },
        both: { type: "merge", inputs: ["blobs", "beads", "floor"], at: [0, 460] },
      },
    },
  },
  {
    key: "moss",
    label: "Moss Patches",
    summary: "A grid cut where a noise attribute falls below zero, leaving soft-edged patches, then raised by the same noise.",
    plan: {
      output: "lift",
      nodes: {
        ground: { type: "grid", params: { width: 4, length: 4, columns: 60, rows: 60 }, at: [0, 0] },
        noise: { type: "noise", params: { attribute: "moss", size: 0.7, octaves: 3, seed: 9 }, inputs: ["ground"], at: [0, 110] },
        cut: { type: "clip", params: { attribute: "moss", threshold: 0.05 }, inputs: ["noise"], at: [0, 220] },
        tidy: { type: "dropSmall", params: { minPoints: 30 }, inputs: ["cut"], at: [0, 330] },
        lift: { type: "displace", params: { attribute: "moss", scale: 0.15 }, inputs: ["tidy"], at: [0, 440] },
      },
    },
  },
];

/** A graph from a plan: nodes at their defaults, then the plan's settings (lengths in metres, scaled to the scene's unit). */
export function graphFromPlan(plan: Plan): GraphRecord {
  const ids = Object.fromEntries(Object.keys(plan.nodes).map((k) => [k, newId()]));
  const graph: GraphRecord = { nodes: {}, output: ids[plan.output] ?? null, ui: { at: {} } };
  for (const [key, n] of Object.entries(plan.nodes)) {
    const op = graphOperators.find((o) => o.type === n.type)!;
    const node = graphNodeOf(op, (n.inputs ?? []).map((i) => ids[i]!));
    for (const [name, value] of Object.entries(n.params ?? {})) {
      const spec = op.params.find((s) => s.name === name);
      node.params[name] = spec?.length && typeof value === "number" ? value * unitsPerMetre() : value;
    }
    graph.nodes[ids[key]!] = node;
    graph.ui!.at![ids[key]!] = n.at;
  }
  return graph;
}

/** Makes a graph object from a starting graph at the origin, selected, as one undo step: its node's id. */
export function createGraphObject(start = "rock", options: { name?: string; at?: [number, number, number] } = {}): Id {
  const plan = (GRAPH_STARTS.find((s) => s.key === start) ?? GRAPH_STARTS[0]!).plan;
  const id = newId();
  const objectId = newId();
  const doc = model.doc;
  const layer = doc.layers[doc.currentLayer] ? doc.currentLayer : Object.keys(doc.layers)[0]!;
  const taken = new Set(Object.values(doc.nodes).map((n) => n.name));
  let name = options.name ?? "Graph001";
  for (let k = 2; !options.name && taken.has(name); k++) name = `Graph${String(k).padStart(3, "0")}`;
  model.transact(`Create ${name}`, () => {
    model.set(`object:${objectId}`, { id: objectId, base: { kind: "graph", graph: graphFromPlan(plan) }, modifiers: [] } as never);
    model.set(`node:${id}`, { id, name, parent: null, object: objectId, layer, wireColor: "#8fb8d6", transform: { position: options.at ?? [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } } as never);
  });
  selection.set([id]);
  return id;
}

graphHooks.create = createGraphObject;
/** How long the page's tools wait for a graph that takes seconds. */
const TOOLS_WAIT_MS = 30_000;
graphHooks.stats = async (object, node) => {
  const graph = graphOf(object);
  if (!graph) return null;
  const at = node ?? graph.output;
  let r = null;
  // The asked node's point attributes come with their ranges (a check reads values, not only names).
  if (!cooksElsewhere(object)) r = graphReport(evaluateGraph(graph, at, undefined, graphContextFor(object)), { ranges: !!node });
  else {
    if (!(await volumesDrawn(TOOLS_WAIT_MS))) return { cooking: "the graph is still being cooked, off the page: ask again in a moment" };
    if (at) r = await reportFromWorker(object, at);
    if (!r) return { problems: [...(drawnReports.get(object)?.problems ?? ["the graph's cook stopped"])], nodes: {} };
  }
  return { problems: r.problems, ...(r.empty ? { empty: r.empty.why } : {}), ...(node ? { ranges: r.ranges ?? {} } : {}), nodes: Object.fromEntries(Object.entries(r.stats).map(([id, s]) => [id, { op: graph.nodes[id]?.op, points: s.points, primitives: s.primitives, ms: Math.round(s.ms), attributes: s.attributes, ...(s.problem ? { problem: s.problem } : {}) }])) };
};
graphHooks.drawn = volumesDrawn;
graphHooks.show = (object, node, attribute) => {
  showGraphNode(object, node);
  colourGraphBy(object, attribute);
};

// A graph object keeps on what it draws the attributes its material reads (Attribute maps): when a material's wiring or
// a node's material changes what is read, the graph objects wearing it cook again.
const keptAttributes = new Map<Id, string>();
model.onChange((changes) => {
  if (!changes.some((c) => /^(material|map):|^node:[^/]+\/material$/.test(c.path))) return;
  for (const o of Object.values(model.doc.objects)) {
    if (o.base.kind !== "graph") continue;
    const reads = [...new Set(Object.values(model.doc.nodes).flatMap((n) => (n.object === o.id ? attributesRead(model.doc, n.material) : [])))].sort().join(",");
    if ((keptAttributes.get(o.id) ?? "") === reads) continue;
    keptAttributes.set(o.id, reads);
    sceneView.refresh(o.id);
  }
});
