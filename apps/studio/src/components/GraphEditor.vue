<script setup lang="ts">
// The Geometry Graph Editor (Graph Editors menu): the selected graph object's operators as a network, laid out as
// Houdini's runs, top to bottom. On the left the operators by what they do, each named as Houdini and Blender name it
// too; in the middle the network (the wheel zooms, the middle button pans, Tab or a wire let go over nothing searches
// and adds at the pointer, a new node wired after the one picked); on the right the picked node's settings and what it
// made. Each node's flags: Bypass, Display (what the views show, yours alone) and Output (what the object is).
import {
  resolveParams,
  settingsOf,
  evaluateGraph,
  graphNodeLabel,
  graphOperator,
  graphOperators,
  type GraphNodeStats,
  type GraphOperator,
  type GraphParam,
} from "@3js-studio/cook";
import type { Id, Value } from "@3js-studio/scene";
import { Background } from "@vue-flow/background";
import { Controls } from "@vue-flow/controls";
import {
  type Connection,
  ConnectionMode,
  type Edge,
  type EdgeUpdateEvent,
  type Node,
  type NodeDragEvent,
  type NodeMouseEvent,
  type OnConnectStartParams,
  useVueFlow,
  VueFlow,
} from "@vue-flow/core";
import "@vue-flow/core/dist/style.css";
import "@vue-flow/controls/dist/style.css";
import { Waypoints, X } from "@lucide/vue";
import { useEventListener } from "@vueuse/core";
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from "vue";

import { useFloatingWindow } from "../lib/floatingWindow.ts";
import { cooksElsewhere, drawnReports, graphContextFor, reportFromWorker } from "../lib/graphContext.ts";
import { graphReport, type GraphReport } from "../lib/graphReport.ts";
import { keyTaken } from "../lib/popups.ts";
import {
  addGraphNode,
  colourGraphBy,
  graphColour,
  createGraphObject,
  deleteGraphNodes,
  editedObject,
  graphDisplay,
  graphEditorOpen,
  graphOf,
  GRAPH_STARTS,
  moveGraphNodes,
  renameGraphNode,
  renameGraphSetting,
  setGraphSetting,
  exposeGraphSetting,
  exposedKey,
  setGraphBypass,
  setGraphOutput,
  setGraphParam,
  showGraphNode,
  wireGraph,
  wouldLoop,
} from "../lib/graphs.ts";
import { docVersion, model } from "../lib/studio.ts";
import { generatorTypes } from "../lib/generatorTypes.ts";
import GraphNode from "./GraphNode.vue";
import GraphPieces from "./GraphPieces.vue";
import LengthSpinner from "./LengthSpinner.vue";
import Spinner from "./Spinner.vue";
import WindowResize from "./WindowResize.vue";

const header = useTemplateRef<HTMLElement>("header");
const { style, startResize, raise } = useFloatingWindow("geometry-graph-window", header, { x: 150, y: 80, width: 1100, height: 660 }, { width: 680, height: 380 }, () => graphEditorOpen.value);
const NODE_W = 208;
const vFocus = { mounted: (el: HTMLInputElement) => el.focus() };

const object = editedObject;
/** The graph and the document's version: the document is changed in place, so the graph alone would look unchanged after an edit or an undo. */
const current = computed(() => ({ graph: graphOf(object.value), version: docVersion.value }));
const graph = computed(() => current.value.graph);
const objectName = computed(() => {
  void docVersion.value;
  const id = object.value;
  return id ? (Object.values(model.doc.nodes).find((n) => n.object === id)?.name ?? "") : "";
});
const picked = ref<Id | null>(null);
watch(object, () => (picked.value = null));
const display = computed(() => (graphDisplay.value && graphDisplay.value.object === object.value ? graphDisplay.value.node : null));

/** A graph that can take seconds (a signed volume in it) cooks in a worker alone: shown here is what its last cook said. */
const elsewhere = computed(() => !!current.value.graph && !!object.value && cooksElsewhere(object.value));
/** What a node of such a graph that the views don't show said, asked of the worker. */
const askedOf = shallowRef<{ object: Id; at: Id; report: GraphReport } | null>(null);
watch(
  () => (elsewhere.value ? { object: object.value!, drawn: drawnReports.get(object.value!), wanted: [picked.value, current.value.graph!.output] } : null),
  async (now, _was, onCleanup) => {
    const at = now?.drawn && now.wanted.find((id) => id && current.value.graph?.nodes[id] && !now.drawn!.stats[id]);
    if (!now || !at) return;
    const late = new AbortController();
    onCleanup(() => late.abort());
    const report = await reportFromWorker(now.object, at, late.signal);
    if (!late.signal.aborted && report) askedOf.value = { object: now.object, at, report };
  },
);
/** What the graph said at a node, in place of evaluating it here when only a worker does; null while that isn't known. */
function reportAt(at: Id | null, colour?: string): GraphReport | null {
  const g = current.value.graph, id = object.value;
  if (!g || !id) return null;
  if (!elsewhere.value) return graphReport(evaluateGraph(g, at, undefined, graphContextFor(id)), { colour });
  if ((display.value ?? g.output) === at) return drawnReports.get(id) ?? null;
  return askedOf.value?.object === id && askedOf.value.at === at ? askedOf.value.report : null;
}

/** What each node made: the output's chain, the shown node's and the picked one's (results are kept by content, so this costs nothing the views haven't paid). */
const stats = computed<Record<Id, GraphNodeStats>>(() => {
  const g = current.value.graph;
  const out: Record<Id, GraphNodeStats> = {};
  for (const at of new Set([picked.value, display.value, g?.output])) if (at && g?.nodes[at]) Object.assign(out, reportAt(at)?.stats);
  return out;
});
/** Why the graph draws nothing though none of its nodes failed; null while it draws something. */
const empty = computed(() => (graph.value ? reportAt(graph.value.output)?.empty : null) ?? null);
const problems = computed(() => Object.entries(stats.value).filter(([, s]) => s.problem).length);

type NodeData = InstanceType<typeof GraphNode>["$props"]["data"];
const nodes = computed<Node<NodeData>[]>(() => {
  const g = current.value.graph;
  if (!g) return [];
  return Object.entries(g.nodes).map(([id, n], k) => {
    const op = graphOperator(n.op);
    return {
      id,
      type: "op",
      position: { x: g.ui?.at?.[id]?.[0] ?? 40 + (k % 4) * 240, y: g.ui?.at?.[id]?.[1] ?? 40 + Math.floor(k / 4) * 110 },
      data: {
        label: graphNodeLabel(n),
        operator: op?.label ?? n.op,
        inputs: op?.inputs ?? [],
        many: !!op?.many,
        wired: op?.many ? n.inputs.map((i) => !!i) : (op?.inputs ?? []).map((_, j) => !!n.inputs[j]),
        bypass: !!n.bypass,
        output: g.output === id,
        display: display.value === id,
        picked: picked.value === id,
        stats: stats.value[id],
        unknown: !op,
      },
    };
  });
});
const edges = computed<Edge[]>(() => {
  const g = current.value.graph;
  if (!g) return [];
  return Object.entries(g.nodes).flatMap(([id, n]) =>
    n.inputs.flatMap((from, k) =>
      from && g.nodes[from] ? [{ id: `${from}>${id}:${k}`, source: from, sourceHandle: "out", target: id, targetHandle: `in-${k}`, updatable: "target" as const }] : [],
    ),
  );
});

const { screenToFlowCoordinate, getSelectedEdges, getSelectedNodes, fitView } = useVueFlow("geometry-graph");
/** Frames the network once a graph's nodes are drawn: on opening, and on moving to another graph object. */
let framedFor: Id | null = null;
function frame() {
  if (!object.value || framedFor === object.value) return;
  framedFor = object.value;
  void nextTick(() => fitView({ padding: 0.2, maxZoom: 1 }));
}
watch(object, () => nextTick(frame));
watch(graphEditorOpen, (open) => !open && (framedFor = null));

const socketOf = (handle: string | null | undefined) => (handle?.startsWith("in-") ? Number(handle.slice(3)) : -1);
const isValidConnection = (c: Connection) => {
  const g = graph.value;
  return !!g && c.sourceHandle === "out" && socketOf(c.targetHandle) >= 0 && c.source !== c.target && !wouldLoop(g, c.source, c.target);
};
let connected = false;
function onConnect(c: Connection) {
  connected = true;
  if (object.value) wireGraph(object.value, c.target, socketOf(c.targetHandle), c.source);
}
let rewired = false;
function onEdgeUpdate({ edge, connection }: EdgeUpdateEvent) {
  rewired = true;
  if (!object.value) return;
  model.transact("Rewire", () => {
    wireGraph(object.value!, edge.target, socketOf(edge.targetHandle), null);
    wireGraph(object.value!, connection.target, socketOf(connection.targetHandle), connection.source);
  });
}
function onEdgeUpdateEnd({ edge }: { edge: Edge }) {
  if (!rewired && object.value) wireGraph(object.value, edge.target, socketOf(edge.targetHandle), null);
  rewired = false;
}
function onNodeDragStop({ nodes: moved }: NodeDragEvent) {
  if (object.value) moveGraphNodes(object.value, moved.map((n) => ({ id: n.id, at: [Math.round(n.position.x), Math.round(n.position.y)] as [number, number] })));
}
function onNodeClick({ node }: NodeMouseEvent) {
  picked.value = node.id;
}
function onFlag(id: Id, which: "bypass" | "display" | "output") {
  const o = object.value;
  const g = graph.value;
  if (!o || !g?.nodes[id]) return;
  if (which === "bypass") setGraphBypass(o, id, !g.nodes[id]!.bypass);
  else if (which === "output") setGraphOutput(o, id);
  else showGraphNode(o, display.value === id ? null : id);
}

// ── Adding: Tab at the pointer, a wire let go over nothing, or a double-click in the list ──
const view = useTemplateRef<HTMLElement>("view");
const pointer = ref({ x: 0, y: 0 });
const search = ref<{ x: number; y: number; from?: Id; into?: { node: Id; socket: number } } | null>(null);
const query = ref("");
const hit = ref(0);
const matches = (o: GraphOperator, q: string) => !q || [o.label, o.type, o.houdini ?? "", o.blender ?? ""].some((t) => t.toLowerCase().includes(q));
const found = computed(() => {
  const q = query.value.trim().toLowerCase();
  return graphOperators.filter((o) => matches(o, q) && (!search.value?.from || o.inputs.length > 0) && (!search.value?.into || true));
});
watch(query, () => (hit.value = 0));
function openSearch(at: { x: number; y: number }, options: { from?: Id; into?: { node: Id; socket: number } } = {}) {
  const r = view.value?.getBoundingClientRect();
  if (!r || !object.value) return;
  if (at.x < r.left || at.x > r.right || at.y < r.top || at.y > r.bottom) at = { x: r.left + r.width / 2, y: r.top + 60 };
  search.value = { x: Math.min(at.x - r.left, r.width - 240), y: Math.min(at.y - r.top, r.height - 300), ...options };
  query.value = "";
}
function choose(type: string) {
  const at = search.value;
  search.value = null;
  const o = object.value;
  if (!at || !view.value || !o) return;
  const r = view.value.getBoundingClientRect();
  const flow = screenToFlowCoordinate({ x: r.left + at.x, y: r.top + at.y });
  const after = at.from ?? (at.into ? null : picked.value);
  model.transact(`Add ${graphOperators.find((x) => x.type === type)?.label ?? type}`, () => {
    const id = addGraphNode(o, type, [Math.round(flow.x - NODE_W / 2), Math.round(flow.y - 20)], after);
    if (id && at.into) wireGraph(o, at.into.node, at.into.socket, id);
    if (id) picked.value = id;
  });
}
function onSearchKey(e: KeyboardEvent) {
  if (e.key === "Escape") search.value = null;
  else if (e.key === "ArrowDown") hit.value = Math.min(found.value.length - 1, hit.value + 1);
  else if (e.key === "ArrowUp") hit.value = Math.max(0, hit.value - 1);
  else if (e.key === "Enter" && found.value[hit.value]) choose(found.value[hit.value]!.type);
  else return;
  e.preventDefault();
}
let wireFrom: OnConnectStartParams | null = null;
function onConnectStart(p: OnConnectStartParams) {
  connected = false;
  wireFrom = p;
}
function onConnectEnd(e?: MouseEvent | TouchEvent) {
  const from = wireFrom;
  wireFrom = null;
  if (connected || !from?.nodeId || !e || !("clientX" in e)) return;
  if ((e.target as HTMLElement | null)?.closest?.(".vue-flow__node")) return;
  if (from.handleType === "source") openSearch({ x: e.clientX, y: e.clientY }, { from: from.nodeId });
  else if (from.handleId) openSearch({ x: e.clientX, y: e.clientY }, { into: { node: from.nodeId, socket: socketOf(from.handleId) } });
}
/** A double-click in the list: below the picked node, wired after it, or under the lowest node. */
function addFromList(type: string) {
  const o = object.value;
  const g = graph.value;
  if (!o || !g) return;
  const at = picked.value ? g.ui?.at?.[picked.value] : undefined;
  const lowest = Math.max(0, ...Object.values(g.ui?.at ?? {}).map((p) => p[1]));
  const id = addGraphNode(o, type, at ? [at[0], at[1] + 110] : [0, lowest + 110], picked.value);
  if (id) picked.value = id;
}

function deleteSelected() {
  const o = object.value;
  if (!o) return;
  const wires = getSelectedEdges.value;
  const doomed = getSelectedNodes.value.map((n) => n.id);
  model.transact("Delete", () => {
    for (const w of wires) wireGraph(o, w.target, socketOf(w.targetHandle), null);
    if (doomed.length) deleteGraphNodes(o, doomed);
    else if (!wires.length && picked.value) deleteGraphNodes(o, [picked.value]);
  });
  picked.value = null;
}

// The keyboard is the editor's once it is clicked in, as the Slate editor's is: Tab adds, Delete deletes.
const root = useTemplateRef<HTMLElement>("root");
const active = ref(false);
useEventListener(window, "pointerdown", (e: PointerEvent) => (active.value = graphEditorOpen.value && !!root.value?.contains(e.target as globalThis.Node)), { capture: true });
const PASS = new Set(["z", "y", "s"]);
useEventListener(
  window,
  "keydown",
  (event: KeyboardEvent) => {
    if (!graphEditorOpen.value || !active.value || keyTaken(event, root.value)) return;
    if ((event.target as HTMLElement).closest?.("input, textarea, select")) return;
    const key = event.key.toLowerCase();
    if (key === "tab") {
      event.stopPropagation();
      event.preventDefault();
      openSearch(pointer.value);
    } else if (key === "delete" || key === "backspace") {
      event.stopPropagation();
      event.preventDefault();
      deleteSelected();
    } else if (!(PASS.has(key) && (event.ctrlKey || event.metaKey))) event.stopPropagation();
  },
  { capture: true },
);
watch(graphEditorOpen, (open) => (active.value = open));

// ── The picked node's settings ──
const node = computed(() => {
  const n = picked.value ? current.value.graph?.nodes[picked.value] : undefined;
  return n ? { ...n, params: { ...n.params } } : undefined;
});
const op = computed(() => (node.value ? graphOperator(node.value.op) : undefined));
const pickedStats = computed(() => (picked.value ? stats.value[picked.value] : undefined));
const valueOf = (s: GraphParam) => node.value?.params[s.name] ?? s.default;
function set(s: GraphParam, v: Value) {
  if (object.value && picked.value) setGraphParam(object.value, picked.value, s.name, v);
}
function rename(e: Event) {
  if (object.value && picked.value) renameGraphNode(object.value, picked.value, (e.target as HTMLInputElement).value);
}
const categories = computed(() => {
  const out = new Map<string, GraphOperator[]>();
  for (const o of graphOperators) out.set(o.category, [...(out.get(o.category) ?? []), o]);
  return [...out];
});
const tool = "rounded-[3px] px-2 py-1 text-[11px] text-muted hover:bg-hover hover:text-ink";

// ── The graph's settings, and numbers written over them ──
const graphSettings = computed(() => Object.entries(current.value.graph?.settings ?? {}).sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0) || a[0].localeCompare(b[0])));
/** A number setting, or a colour one (a palette entry a Color Ramp's stop names as "=name"). */
function addSetting(colour = false) {
  if (!object.value) return;
  const taken = new Set(Object.keys(current.value.graph?.settings ?? {}));
  const base = colour ? "colour" : "setting";
  let k = 1;
  while (taken.has(`${base}${k}`)) k++;
  setGraphSetting(object.value, `${base}${k}`, colour ? { value: 0, color: "#c8a86a", order: taken.size } : { value: 1, order: taken.size });
}
function renameSetting(from: string, input: HTMLInputElement) {
  if (!object.value || input.value === from) return;
  if (!renameGraphSetting(object.value, from, input.value.trim())) input.value = from;
}
const isFormula = (s: GraphParam) => typeof valueOf(s) === "string" && String(valueOf(s)).startsWith("=");
function resolved(s: GraphParam): string {
  const g = current.value.graph;
  if (!g || !node.value || !op.value) return "";
  try {
    const v = resolveParams(op.value, node.value.params, settingsOf(g))[s.name];
    return typeof v === "number" ? `= ${Math.round(v * 1000) / 1000}` : String(v);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
function setFormula(s: GraphParam, text: string) {
  const t = text.trim();
  set(s, t.startsWith("=") ? t : `=${t}`);
}
function toFormula(s: GraphParam) {
  set(s, `=${Number(valueOf(s))}`);
}
function toNumber(s: GraphParam) {
  const g = current.value.graph;
  let v = 0;
  try {
    v = Number(g && node.value && op.value ? resolveParams(op.value, node.value.params, settingsOf(g))[s.name] : 0) || 0;
  } catch {
    v = typeof s.default === "number" ? s.default : 0;
  }
  set(s, v);
}
/** The attribute this graph's views show as colour, and its range at what they show (the display node, else the output). */
const colouring = computed(() => (graphColour.value && graphColour.value.object === object.value ? graphColour.value.attribute : null));
const colourRange = computed(() => {
  const g = current.value.graph;
  if (!g || !colouring.value) return null;
  const at = display.value ?? g.output;
  return at ? (reportAt(at, colouring.value)?.colour ?? null) : null;
});

// ── A Host Generator's own settings and guides, from its package (as the Modify panel shows a generator's) ──
const packages = computed(() => [...generatorTypes.value].map(([key, t]) => ({ key, id: t.pkg.id, name: t.pkg.name })));
const hostType = computed(() => {
  if (op.value?.type !== "hostGenerator" || !node.value) return undefined;
  const pkg = node.value.params.package;
  return [...generatorTypes.value].find(([key, t]) => key === pkg || t.pkg.id === pkg)?.[1];
});
const objectOf = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const hostSetting = (key: string, fallback: unknown) => objectOf(node.value?.params.settings)[key] ?? fallback;
function setHostSetting(key: string, value: unknown) {
  if (!object.value || !picked.value) return;
  setGraphParam(object.value, picked.value, "settings", { ...objectOf(node.value?.params.settings), [key]: value } as never);
}
const hostGuide = (key: string) => String(objectOf(node.value?.params.guides)[key] ?? "");
function setHostGuide(key: string, name: string) {
  if (!object.value || !picked.value) return;
  const next = { ...objectOf(node.value?.params.guides) };
  if (name.trim()) next[key] = name.trim();
  else delete next[key];
  setGraphParam(object.value, picked.value, "guides", next as never);
}
/** The Points and Lines in the scene, for a guide's list. */
const guideNames = computed(() => {
  void docVersion.value;
  return Object.values(model.doc.nodes)
    .filter((n) => {
      const b = n.object ? model.doc.objects[n.object]?.base : undefined;
      return b?.kind === "helper" || b?.kind === "spline" || b?.kind === "shape";
    })
    .map((n) => n.name);
});
</script>

<template>
  <section
    v-if="graphEditorOpen"
    @pointerdown.capture="raise"
    @focusin="raise"
    ref="root"
    class="fixed flex flex-col overflow-hidden rounded-[4px] border bg-panel shadow-[0_12px_32px_rgb(0_0_0/0.5)]"
    :class="active ? 'border-sodium/60' : 'border-rule'"
    :style="style"
    aria-label="Geometry Graph Editor"
  >
    <header ref="header" class="flex h-8 shrink-0 cursor-move items-center gap-2 border-b border-rule bg-raised px-3 select-none">
      <Waypoints class="size-3.5 text-muted" aria-hidden="true" />
      <h2 class="text-[12px] font-semibold">Geometry Graph Editor</h2>
      <span v-if="objectName" class="truncate text-[12px] text-muted">{{ objectName }}</span>
      <span v-if="problems" class="text-[11px] text-danger">{{ problems }} {{ problems === 1 ? "node" : "nodes" }} failed</span>
      <span v-else-if="empty" class="truncate text-[11px]" :class="empty.meant ? 'text-muted' : 'text-danger'" :title="empty.why">Comes out empty. {{ empty.why }}</span>
      <button type="button" class="ml-auto grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink" title="Close" @click="graphEditorOpen = false">
        <X class="size-3.5" aria-hidden="true" /><span class="sr-only">Close</span>
      </button>
    </header>

    <div class="grid min-h-0 flex-1 grid-cols-[188px_1fr_288px]">
      <nav class="overflow-y-auto border-r border-rule py-2 text-[12px]" aria-label="Operators">
        <template v-for="[category, ops] in categories" :key="category">
          <h3 class="px-3 pt-2 pb-1 text-[11px] font-semibold text-muted">{{ category }}</h3>
          <button
            v-for="o in ops"
            :key="o.type"
            type="button"
            class="block w-full px-3 py-1 text-left hover:bg-hover disabled:opacity-40"
            :disabled="!graph"
            :title="`${o.summary}\nHoudini: ${o.houdini ?? '—'}\nBlender: ${o.blender ?? '—'}\nDouble-click to add it after the picked node.`"
            @dblclick="addFromList(o.type)"
          >
            {{ o.label }}
          </button>
        </template>
        <h3 class="px-3 pt-4 pb-1 text-[11px] font-semibold text-muted">New Graph Object</h3>
        <button v-for="s in GRAPH_STARTS" :key="s.key" type="button" class="block w-full px-3 py-1 text-left hover:bg-hover" :title="s.summary" @click="createGraphObject(s.key)">
          {{ s.label }}
        </button>
      </nav>

      <div ref="view" class="slate-view relative min-h-0" @pointermove="pointer = { x: $event.clientX, y: $event.clientY }">
        <VueFlow
          v-if="graph"
          id="geometry-graph"
          :nodes="nodes"
          :edges="edges"
          :min-zoom="0.2"
          :max-zoom="2"
          :delete-key-code="null"
          :edges-updatable="true"
          :is-valid-connection="isValidConnection"
          :zoom-on-double-click="false"
          :snap-to-grid="true"
          :snap-grid="[8, 8]"
          :connection-radius="24"
          :connection-mode="ConnectionMode.Strict"
          :selection-key-code="true"
          :multi-selection-key-code="'Control'"
          :pan-on-drag="[1]"
          :pan-activation-key-code="null"
          @connect="onConnect"
          @connect-start="onConnectStart"
          @connect-end="onConnectEnd"
          @edge-update="onEdgeUpdate"
          @edge-update-end="onEdgeUpdateEnd"
          @node-drag-stop="onNodeDragStop"
          @node-click="onNodeClick"
          @nodes-initialized="frame"
          @pane-click="picked = null"
        >
          <template #node-op="props">
            <GraphNode :id="props.id" :data="props.data" :selected="props.selected" @flag="onFlag(props.id, $event)" />
          </template>
          <Background :gap="16" :size="1" pattern-color="#2e3237" />
          <Controls :show-interactive="false" position="bottom-left" />
        </VueFlow>
        <div v-else class="grid h-full place-items-center p-8 text-center">
          <div class="max-w-sm">
            <p class="text-[13px]">Select a graph object, or start one.</p>
            <p class="mt-1 text-[12px] text-muted">
              A graph object is made by operators wired together, as in Houdini or Blender's geometry nodes. Its modifiers
              then work on what the graph makes, as on any object.
            </p>
            <div class="mt-4 flex flex-wrap justify-center gap-2">
              <button v-for="s in GRAPH_STARTS" :key="s.key" type="button" class="rounded-[3px] border border-rule px-3 py-1.5 text-[12px] hover:bg-hover" :title="s.summary" @click="createGraphObject(s.key)">
                {{ s.label }}
              </button>
            </div>
          </div>
        </div>
        <div
          v-if="search"
          class="absolute z-10 w-60 overflow-hidden rounded-[4px] border border-rule bg-raised shadow-[0_8px_24px_rgb(0_0_0/0.5)]"
          :style="{ left: `${search.x}px`, top: `${search.y}px` }"
          role="dialog"
          aria-label="Add a node"
        >
          <input
            v-model="query"
            v-focus
            class="h-7 w-full border-b border-rule bg-sunken px-2 text-[12px] outline-none"
            placeholder="Add an operator (its Houdini or Blender name works too)"
            aria-label="Search"
            @keydown="onSearchKey"
            @blur="search = null"
          />
          <ul class="max-h-72 overflow-y-auto py-1 text-[12px]" role="listbox">
            <li
              v-for="(o, k) in found"
              :key="o.type"
              role="option"
              :aria-selected="k === hit"
              class="cursor-default px-2 py-1"
              :class="k === hit ? 'bg-hover' : ''"
              @pointerenter="hit = k"
              @pointerdown.prevent="choose(o.type)"
            >
              <div>{{ o.label }}</div>
              <div class="truncate text-[10px] text-muted">{{ o.houdini }} · {{ o.blender }}</div>
            </li>
            <li v-if="!found.length" class="px-2 py-1 text-muted">Nothing matches.</li>
          </ul>
        </div>
      </div>

      <aside class="overflow-y-auto border-l border-rule p-3 text-[12px]" aria-label="Node settings">
        <template v-if="node && picked">
          <input
            :value="node.name ?? ''"
            :placeholder="op?.label ?? node.op"
            class="h-7 w-full rounded-[3px] border border-rule bg-sunken px-2 text-[12px] font-semibold outline-none focus:border-sodium"
            aria-label="Node name"
            @change="rename"
          />
          <p v-if="op" class="mt-2 text-[11px] leading-snug text-muted">{{ op.summary }}</p>
          <dl v-if="op" class="mt-2 grid grid-cols-[64px_1fr] gap-x-2 gap-y-0.5 text-[11px]">
            <dt class="text-faint">Houdini</dt>
            <dd>{{ op.houdini ?? "—" }}</dd>
            <dt class="text-faint">Blender</dt>
            <dd>{{ op.blender ?? "—" }}</dd>
            <dt class="text-faint">Operator</dt>
            <dd class="text-muted">{{ node.op }}</dd>
          </dl>
          <p v-else class="mt-2 text-[11px] text-danger">{{ node.op }} isn't an operator this studio knows; its settings are kept as they were.</p>

          <div v-if="op?.params.length" class="mt-3 flex flex-col gap-1.5 border-t border-rule pt-3">
            <template v-for="s in op.params" :key="s.name">
              <!-- A number written over the graph's settings: its formula, and what it comes to. -->
              <div v-if="(s.kind === 'number' || s.kind === 'integer') && isFormula(s)" class="grid grid-cols-[1fr_120px_20px] items-center gap-1">
                <span class="truncate" :title="`${s.label}: ${resolved(s)}`">{{ s.label }} <span class="text-faint">{{ resolved(s) }}</span></span>
                <input :value="String(valueOf(s))" class="h-6 rounded-[3px] border border-sodium/50 bg-sunken px-1.5 font-mono text-[11px] outline-none focus:border-sodium" :aria-label="`${s.label} formula`" @change="setFormula(s, ($event.target as HTMLInputElement).value)" />
                <button type="button" class="text-[11px] text-sodium hover:text-ink" title="Back to a number" @click="toNumber(s)">ƒ</button>
              </div>
              <div v-else-if="s.kind === 'number' || s.kind === 'integer'" class="grid grid-cols-[1fr_120px_20px] items-center gap-1">
                <span class="truncate">{{ s.label }}</span>
              <LengthSpinner v-if="s.kind === 'number' && s.length" :label="s.label" :model-value="Number(valueOf(s))" :min="s.min" :max="s.max" :step="(s.step ?? 0.1) / 10" @update:model-value="set(s, $event)" />
              <Spinner v-else-if="s.kind === 'number' || s.kind === 'integer'" :label="s.label" :model-value="Number(valueOf(s))" :min="s.min" :max="s.max" :step="s.kind === 'integer' ? 0.2 : (s.step ?? 0.1) / 10" :integer="s.kind === 'integer'" @update:model-value="set(s, $event)" />
                <button type="button" class="text-[11px] text-faint hover:text-ink" title="Write it over the graph's settings (=reach * 1.25)" @click="toFormula(s)">ƒ</button>
              </div>
              <label v-else-if="s.kind === 'choice'" class="grid grid-cols-[1fr_120px] items-center gap-2">
                <span class="truncate">{{ s.label }}</span>
                <select :value="String(valueOf(s))" class="h-6 rounded-[3px] border border-rule bg-sunken px-1 text-[12px] outline-none focus:border-sodium" @change="set(s, ($event.target as HTMLSelectElement).value)">
                  <option v-for="c in s.choices ?? []" :key="c" :value="c">{{ c }}</option>
                </select>
              </label>
              <label v-else-if="s.kind === 'boolean'" class="flex items-center gap-2 py-0.5">
                <input type="checkbox" :checked="valueOf(s) === true" class="accent-sodium" @change="set(s, ($event.target as HTMLInputElement).checked)" />
                {{ s.label }}
              </label>
              <!-- A Host Generator's package: the hosts' packages; its settings and guides follow below. -->
              <label v-else-if="op.type === 'hostGenerator' && s.name === 'package'" class="grid grid-cols-[1fr_120px] items-center gap-2">
                <span>{{ s.label }}</span>
                <select :value="String(valueOf(s))" class="h-6 rounded-[3px] border border-rule bg-sunken px-1 text-[12px] outline-none focus:border-sodium" @change="set(s, ($event.target as HTMLSelectElement).value)">
                  <option value="">None</option>
                  <option v-for="p in packages" :key="p.key" :value="p.id">{{ p.name }}</option>
                </select>
              </label>
              <GraphPieces v-else-if="op.type === 'volumeFromObjects' && s.name === 'objects'" :model-value="valueOf(s)" :started="!!node.inputs[0]" @update:model-value="set(s, $event)" />
              <template v-else-if="s.kind === 'json'" />
              <label v-else class="grid grid-cols-[1fr_120px] items-center gap-2">
                <span>{{ s.label }}</span>
                <input :value="String(valueOf(s))" :list="op.type === 'guide' || op.type === 'objectMerge' ? 'graph-object-names' : undefined" class="h-6 rounded-[3px] border border-rule bg-sunken px-1.5 text-[12px] outline-none focus:border-sodium" @change="set(s, ($event.target as HTMLInputElement).value)" />
              </label>
            </template>
            <datalist id="graph-object-names">
              <option v-for="n in op.type === 'guide' ? guideNames : Object.values(model.doc.nodes).map((x) => x.name)" :key="n" :value="n" />
            </datalist>
            <template v-if="hostType">
              <h4 class="mt-2 text-[11px] font-semibold text-muted">{{ hostType.pkg.name }}</h4>
              <template v-for="hp in hostType.pkg.params" :key="hp.key">
                <label v-if="hp.kind === 'number'" class="grid grid-cols-[1fr_120px] items-center gap-2">
                  <span class="truncate" :title="hp.label">{{ hp.label }}</span>
                  <Spinner :label="hp.label" :model-value="Number(hostSetting(hp.key, hp.value))" :min="hp.min" :max="hp.max" :step="hp.step / 4" @update:model-value="setHostSetting(hp.key, $event)" />
                </label>
                <label v-else-if="hp.kind === 'bool'" class="flex items-center gap-2 py-0.5">
                  <input type="checkbox" :checked="hostSetting(hp.key, hp.value) === true" class="accent-sodium" @change="setHostSetting(hp.key, ($event.target as HTMLInputElement).checked)" />
                  {{ hp.label }}
                </label>
                <label v-else class="grid grid-cols-[1fr_120px] items-center gap-2">
                  <span class="truncate">{{ hp.label }}</span>
                  <select :value="String(hostSetting(hp.key, hp.value))" class="h-6 rounded-[3px] border border-rule bg-sunken px-1 text-[12px] outline-none focus:border-sodium" @change="setHostSetting(hp.key, ($event.target as HTMLSelectElement).value)">
                    <option v-for="o in hp.options" :key="o" :value="o">{{ o }}</option>
                  </select>
                </label>
              </template>
              <h4 v-if="hostType.pkg.guides.length" class="mt-2 text-[11px] font-semibold text-muted">Guides</h4>
              <label v-for="g in hostType.pkg.guides" :key="g.key" class="grid grid-cols-[1fr_120px] items-center gap-2" :title="`A ${g.kind} in the scene, by its name; the package's own start when left empty`">
                <span class="truncate">{{ g.label }}</span>
                <input :value="hostGuide(g.key)" list="graph-guide-names" placeholder="its start" class="h-6 rounded-[3px] border border-rule bg-sunken px-1.5 text-[12px] outline-none focus:border-sodium" @change="setHostGuide(g.key, ($event.target as HTMLInputElement).value)" />
              </label>
              <datalist id="graph-guide-names">
                <option v-for="n in guideNames" :key="n" :value="n" />
              </datalist>
            </template>
          </div>

          <div class="mt-3 flex flex-col gap-1 border-t border-rule pt-3 text-[11px]">
            <div class="flex gap-1">
              <button type="button" :class="tool" @click="onFlag(picked, 'display')">{{ display === picked ? "Show the Output" : "Display This" }}</button>
              <button type="button" :class="tool" :disabled="graph?.output === picked" @click="onFlag(picked, 'output')">Make It the Output</button>
            </div>
            <template v-if="pickedStats">
              <p v-if="pickedStats.problem" class="text-danger">{{ pickedStats.problem }}</p>
              <p v-else class="text-muted">
                {{ pickedStats.points.toLocaleString("en") }} points, {{ pickedStats.primitives.toLocaleString("en") }} primitives,
                {{ pickedStats.ms < 10 ? pickedStats.ms.toFixed(1) : Math.round(pickedStats.ms) }} ms
              </p>
              <template v-if="pickedStats.attributes.length">
                <p class="text-muted">Point attributes (click one to see it as colour in the views):</p>
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="a in pickedStats.attributes"
                    :key="a"
                    type="button"
                    class="rounded-[3px] border px-1.5 py-0.5 text-[11px] hover:bg-hover"
                    :class="colouring === a ? 'border-sodium text-ink' : 'border-rule text-muted'"
                    :aria-pressed="colouring === a"
                    @click="object && colourGraphBy(object, colouring === a ? null : a)"
                  >
                    {{ a }}
                  </button>
                </div>
                <p v-if="colourRange" class="flex items-center gap-2 text-faint">
                  <span>{{ colourRange.min.toFixed(3) }}</span>
                  <span class="h-2 flex-1 rounded-full" style="background: linear-gradient(90deg, #211b6b, #216b8f, #26a37a, #8ccc40, #fce626)" aria-hidden="true" />
                  <span>{{ colourRange.max.toFixed(3) }}</span>
                </p>
              </template>
            </template>
          </div>
        </template>
        <div v-else-if="graph" class="grid gap-2">
          <h3 class="text-[11px] font-semibold text-muted">Graph Settings</h3>
          <p class="text-[11px] leading-snug text-faint">
            The graph's own numbers and colours. Any node's number can be written over them with ƒ (=reach * 1.25), and
            Attribute Math reads them by name; a colour is named as "=name" where a node takes one (a Color Ramp's stops):
            one setting steers every node that uses it, and they are what a packaged graph shows.
          </p>
          <div v-for="[name, st] in graphSettings" :key="name" class="grid grid-cols-[1fr_96px_20px_20px] items-center gap-1">
            <input :value="name" class="h-6 min-w-0 rounded-[3px] border border-rule bg-sunken px-1.5 font-mono text-[11px] outline-none focus:border-sodium" aria-label="Setting name" @change="renameSetting(name, ($event.target as HTMLInputElement))" />
            <input
              v-if="st.color !== undefined"
              type="color"
              class="h-6 w-full cursor-pointer rounded-[3px] border border-rule bg-sunken"
              :value="st.color"
              :aria-label="name"
              @change="object && setGraphSetting(object, name, { ...st, color: ($event.target as HTMLInputElement).value })"
            />
            <Spinner v-else :label="name" :model-value="st.value" :min="st.min" :max="st.max" :step="(st.step ?? 0.1) / 10" @update:model-value="object && setGraphSetting(object, name, { ...st, value: $event })" />
            <span v-if="st.color !== undefined" />
            <button
              v-else
              type="button"
              class="text-[11px] hover:text-ink"
              :class="object && exposedKey(object, name) ? 'text-sodium' : 'text-faint'"
              :title="object && exposedKey(object, name) ? `Exposed as ${exposedKey(object, name)}: each placement of this scene sets it, or follows it. Click to stop.` : 'Expose to whoever places this scene (as a digital asset\'s parameter)'"
              :aria-pressed="!!(object && exposedKey(object, name))"
              @click="object && exposeGraphSetting(object, name, !exposedKey(object, name))"
            >⇱</button>
            <button type="button" class="text-[11px] text-faint hover:text-danger" :title="`Remove ${name}`" @click="object && setGraphSetting(object, name, undefined)">×</button>
          </div>
          <div class="flex gap-1">
            <button type="button" :class="tool" @click="addSetting()">Add a Setting</button>
            <button type="button" :class="tool" @click="addSetting(true)">Add a Colour</button>
          </div>
        </div>
        <p v-if="graph && !node" class="text-[11px] leading-snug text-muted">
          Click a node for its settings. Tab adds an operator at the pointer, after the picked node; drag from a node's
          bottom edge into an input on another's top. The blue flag shows a node in the views (for you only), the purple
          one makes it the object's output, the yellow one bypasses it.
        </p>
      </aside>
    </div>
    <WindowResize :start="startResize" />
  </section>
</template>
