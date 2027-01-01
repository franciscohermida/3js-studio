<script setup lang="ts">
import { takeMaterialXFile } from "../lib/files.ts";
import { codeInputs, codeInputValue, wiredId, wiresProblem } from "@3js-studio/scene";
// The Slate Material Editor (M), as Max lays it out: the Material/Map Browser on the left (drag a
// kind into the view, or double-click it), the view in the middle with the scene's materials and
// maps as nodes, and the Parameter Editor on the right for the node picked. The view is Vue Flow:
// the wheel zooms, dragging the background pans (as Slate does), a node is moved by dragging it,
// wires run from a map's output into a setting's slot; drag a wire's end away to unwire it or onto
// another slot to move it; Delete takes out what is picked (a wire clicked first, else the node).
// The window is moved by its title and resized from its edges.
import type { Id, MapRecord, MaterialRecord } from "@3js-studio/scene";
import { Background } from "@vue-flow/background";
import { ControlButton, Controls } from "@vue-flow/controls";
import {
  type Connection,
  ConnectionMode,
  type OnConnectStartParams,
  type Edge,
  type EdgeUpdateEvent,
  type Node,
  type NodeDragEvent,
  type NodeMouseEvent,
  useVueFlow,
  VueFlow,
} from "@vue-flow/core";
import { MiniMap } from "@vue-flow/minimap";
import "@vue-flow/core/dist/style.css";
import "@vue-flow/controls/dist/style.css";
import "@vue-flow/minimap/dist/style.css";
import { Circle, Eraser, Map as MapIcon, Pipette, RotateCcw, Trash, Waypoints, X } from "@lucide/vue";
import { useEventListener, useLocalStorage } from "@vueuse/core";
import { computed, ref, useTemplateRef, watch } from "vue";

import { useFloatingWindow } from "../lib/floatingWindow.ts";
import { keyTaken } from "../lib/popups.ts";
import { assetOf } from "../lib/materials/assets.ts";
import {
  assignToSelection,
  bringIntoView,
  chooseImage,
  clearView,
  focusRequest,
  removeFromView,
  slateView,
  connect,
  create,
  editorOpen,
  picked,
  type Picked,
  pickFromSelection,
  positions,
  recordOf,
  remove,
  rename,
  setParam,
  wouldLoop,
} from "../lib/materials/editor.ts";
import { catalogTree, codeMapState, codeOf, defaultsOf, inUse, matchesSearch, materialSpecs, problemText, setting, type SettingSpec, settingsFor, keptSlots, slotsOf, specOf, outputsOf, inputsOf, materialXSettingsOf } from "@3js-studio/materials";
import { dropOnSlot, hoverSlot } from "../lib/materials/mapSlots.ts";
import { missingText, missingUnder } from "../lib/materials/missing.ts";
import { swatch } from "../lib/materials/swatch.ts";
import { rayProblem } from "../lib/render/codeMapsInRay.ts";
import { codeMapChecks, docVersion, model, selected } from "../lib/studio.ts";
import MaterialMapList from "./MaterialMapList.vue";
import CodeInputSetup from "./CodeInputSetup.vue";
import SlateNode from "./SlateNode.vue";
import Spinner from "./Spinner.vue";
import WindowResize from "./WindowResize.vue";

const header = useTemplateRef<HTMLElement>("header");
const { style, startResize, raise } = useFloatingWindow(
  "slate-window",
  header,
  { x: 120, y: 70, width: 1120, height: 680 },
  { width: 640, height: 360 },
  () => editorOpen.value,
);

/** The Material/Map Browser's tree, from the registry (catalog.ts). */
const browserTree = catalogTree();
const browserQuery = ref("");
const NODE_W = 184;
const vFocus = { mounted: (el: HTMLInputElement) => el.focus() };
type NodeData = {
  /** Picked for the Parameter Editor (from the view or the browser). */
  picked: boolean;
  kind: "material" | "map";
  record: MaterialRecord | MapRecord;
  slots: SettingSpec[];
  label: string;
  outputs: string[];
  problem?: string;
};

/** Every material and map in the scene as a node (new ones in a column until moved). */
const nodes = computed<Node<NodeData>[]>(() => {
  void docVersion.value;
  const out: Node<NodeData>[] = [];
  const add = (kind: "material" | "map", list: (MaterialRecord | MapRecord)[], column: number) =>
    list.forEach((record, k) => {
      const spec = specOf(record.type);
      out.push({
        id: record.id,
        type: "slate",
        position: positions.value[record.id] ?? { x: column, y: 24 + k * 170 },
        data: {
          picked: picked.value?.id === record.id,
          kind,
          record,
          slots: [...slotsOf(record), ...keptSlots(record)],
          label: spec?.label ?? record.type,
          outputs: outputsOf(record),
          problem: codeProblemOf(record) || imageProblemOf(kind, record),
        },
      });
    });
  // What was brought into the view (bringIntoView), and what is wired below it, so a wire never ends nowhere: a map
  // wired in later, by a script, sits left of what it feeds until moved.
  const shown = new Set<string>(Object.keys(positions.value).filter((id) => model.doc.materials?.[id] || model.doc.maps?.[id]));
  const placed: Record<string, { x: number; y: number }> = {};
  const below = (id: string, depth: number) => {
    if (depth > 8) return;
    const record = model.doc.materials?.[id] ?? model.doc.maps?.[id];
    Object.values(record?.maps ?? {}).forEach((w, k) => {
      const child = wiredId(w).id;
      if (!model.doc.maps?.[child] && !model.doc.materials?.[child]) return;
      if (!shown.has(child)) {
        shown.add(child);
        const from = positions.value[id] ?? placed[id] ?? { x: 0, y: 0 };
        placed[child] = { x: from.x - 260, y: from.y + k * 150 };
      }
      below(child, depth + 1);
    });
  };
  for (const id of [...shown]) below(id, 0);
  const here = (r: MaterialRecord | MapRecord) => shown.has(r.id);
  add("map", Object.values(model.doc.maps ?? {}).filter(here), 40);
  add("material", Object.values(model.doc.materials ?? {}).filter(here), 320);
  for (const n of out) if (!positions.value[n.id] && placed[n.id]) n.position = placed[n.id]!;
  return out;
});
const kindOf = (id: string): Picked["kind"] | null =>
  model.doc.materials?.[id] ? "material" : model.doc.maps?.[id] ? "map" : null;

/** A wire per wired slot: from the map's output to the slot. */
const edges = computed<Edge[]>(() =>
  nodes.value.flatMap((n) =>
    Object.entries(n.data!.record.maps)
      .map(([slot, wire]) => [slot, wiredId(wire)] as const)
      // Only to a slot the node shows: a wire into an input its signature lacks stays in the record, unwritten and unseen.
      .filter(([slot, w]) => nodes.value.some((o) => o.id === w.id) && n.data!.slots.some((x) => x.name === slot))
      .map(([slot, w]) => ({
        id: `${n.id}/${slot}`,
        source: w.id,
        sourceHandle: w.output ?? "out",
        target: n.id,
        targetHandle: slot,
        updatable: "target" as const,
      })),
  ),
);

const { screenToFlowCoordinate, getSelectedEdges, getSelectedNodes, setCenter, getViewport, findNode, dimensions } = useVueFlow("slate");

/** Only a map's output into a slot, and never a map into itself. */
/** A map's output into a setting's slot, a material's into a Multi/Sub-Object's, and never a wire that would loop back. */
const isValidConnection = (c: Connection) => {
  if (!c.sourceHandle || !c.targetHandle || !kindOf(c.target) || wouldLoop(c.target, c.source)) return false;
  const multi = model.doc.materials?.[c.target]?.type === "multi";
  return kindOf(c.source) === (multi ? "material" : "map");
};

function onConnect(c: Connection) {
  connected = true;
  const kind = kindOf(c.target);
  // A named output (a MaterialX node's outx) rides on the wire: `<id>#<output>`.
  if (kind && c.targetHandle) connect({ kind, id: c.target }, c.targetHandle, c.sourceHandle && c.sourceHandle !== "out" ? `${c.source}#${c.sourceHandle}` : c.source);
}

// ── Adding nodes as Houdini and Blender do: Tab searches at the pointer; a wire dragged from a slot into empty space
// searches for what can feed it and wires it; a map dropped on a wire goes into it. ──
const pointer = ref({ x: 0, y: 0 });
function onViewMove(e: PointerEvent) {
  pointer.value = { x: e.clientX, y: e.clientY };
}
/** The search open: where it adds, what it may offer, and the slot or output it wires the new node to. */
const search = ref<{ x: number; y: number; into?: { target: Picked; slot: string }; from?: Id } | null>(null);
const query = ref("");
const hit = ref(0);
const found = computed(() => {
  const q = query.value.trim().toLowerCase();
  const into = search.value?.into;
  const multi = into && model.doc.materials?.[into.target.id]?.type === "multi";
  return materialSpecs.filter(
    (m) =>
      (!into || m.category === (multi ? "material" : "map")) &&
      // From a map's output: only what has a slot to take it.
      (!search.value?.from || slotsOf({ type: m.type, params: {} }).length > 0) &&
      matchesSearch(m, q),
  );
});
watch(query, () => (hit.value = 0));
function openSearch(at: { x: number; y: number }, options: { into?: { target: Picked; slot: string }; from?: Id } = {}) {
  const r = view.value?.getBoundingClientRect();
  if (!r) return;
  if (at.x < r.left || at.x > r.right || at.y < r.top || at.y > r.bottom) at = { x: r.left + r.width / 2, y: r.top + 60 };
  search.value = { x: at.x - r.left, y: at.y - r.top, into: options.into, from: options.from };
  query.value = "";
  hit.value = 0;
}
/** Adds the kind picked where the search opened, wired as the search was asked for: one undo step. */
function choose(type: string) {
  const at = search.value;
  search.value = null;
  if (!at || !view.value) return;
  const r = view.value.getBoundingClientRect();
  const flow = screenToFlowCoordinate({ x: r.left + at.x, y: r.top + at.y });
  model.transact(`Add ${specOf(type)?.label ?? type}`, () => {
    const id = create(type, { x: Math.round(flow.x - NODE_W / 2), y: Math.round(flow.y - 15) });
    if (!id) return;
    if (at.into) connect(at.into.target, at.into.slot, id);
    if (at.from) {
      const slot = slotsOf({ type, params: defaultsOf(type) })[0];
      const kind = kindOf(id);
      if (slot && kind) connect({ kind, id }, slot.name, at.from);
    }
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
/** A wire dragged from a slot, or from a map's output, and let go over nothing: the search, for what can join it. */
let connected = false;
let wireFrom: OnConnectStartParams | null = null;
function onConnectStart(p: OnConnectStartParams) {
  connected = false;
  wireFrom = p;
}
// A wire out of a map, or a map node, dragged over a map slot outside Slate: the slot shows it would take the map.
useEventListener(
  window,
  "pointermove",
  (e: PointerEvent) => {
    if (wireFrom?.handleType === "source" && wireFrom.nodeId && kindOf(wireFrom.nodeId) === "map") hoverSlot({ x: e.clientX, y: e.clientY });
  },
  { capture: true },
);
function onNodeDrag({ nodes: moved, event }: NodeDragEvent) {
  if (moved.length === 1 && kindOf(moved[0]!.id) === "map" && event && "clientX" in event) hoverSlot({ x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY });
}
function onConnectEnd(e?: MouseEvent | TouchEvent) {
  hoverSlot(null);
  const from = wireFrom;
  wireFrom = null;
  if (connected || !from || !from.nodeId || !e || !("clientX" in e)) return;
  // A map's output let go on a map slot outside Slate (a Fog Volume's Density Map): the slot takes the map, as Max's
  // map buttons take a node's output dragged onto them.
  if (from.handleType === "source" && kindOf(from.nodeId) === "map" && dropOnSlot({ x: e.clientX, y: e.clientY }, from.nodeId)) return;
  if ((e.target as HTMLElement | null)?.closest?.(".vue-flow__node")) return;
  const kind = kindOf(from.nodeId);
  if (!kind) return;
  if (from.handleType === "target" && from.handleId) openSearch({ x: e.clientX, y: e.clientY }, { into: { target: { kind, id: from.nodeId }, slot: from.handleId } });
  else if (from.handleType === "source") openSearch({ x: e.clientX, y: e.clientY }, { from: from.nodeId });
}
/** A map let go over a wire: it goes into the wire (the wire's map into its first slot, it into the wire's slot). */
function insertOnWire(moved: Node, at: { x: number; y: number }) {
  if (kindOf(moved.id) !== "map") return;
  const wire = document
    .elementsFromPoint(at.x, at.y)
    .map((el) => (el as HTMLElement).closest?.(".vue-flow__edge")?.getAttribute("data-id"))
    .find((id) => id && edges.value.some((e) => e.id === id && e.source !== moved.id && e.target !== moved.id));
  const edge = wire ? edges.value.find((e) => e.id === wire) : undefined;
  const target = edge && kindOf(edge.target);
  const record = model.doc.maps?.[moved.id];
  const slot = record ? slotsOf(record)[0] : undefined;
  if (!edge || !target || !edge.targetHandle || !slot || wouldLoop(moved.id, edge.source)) return;
  model.transact("Insert Map", () => {
    connect({ kind: "map", id: moved.id }, slot.name, edge.source);
    connect({ kind: target, id: edge.target }, edge.targetHandle!, moved.id);
  });
}

// Dragging a wire's end: onto another slot moves it, anywhere else takes it out.
let rewired = false;
function onEdgeUpdate({ edge, connection }: EdgeUpdateEvent) {
  rewired = true;
  const from = kindOf(edge.target);
  if (from && edge.targetHandle) connect({ kind: from, id: edge.target }, edge.targetHandle, null);
  onConnect(connection);
}
function onEdgeUpdateEnd({ edge }: { edge: Edge }) {
  const kind = kindOf(edge.target);
  if (!rewired && kind && edge.targetHandle)
    connect({ kind, id: edge.target }, edge.targetHandle, null);
  rewired = false;
}

function onNodeDragStop({ nodes: moved, event }: NodeDragEvent) {
  hoverSlot(null);
  // A map node dragged out of the view and let go on a map slot (a Fog Volume's Density Map): the slot takes the map, and
  // the node goes back where it was.
  if (moved.length === 1 && event && "clientX" in event && kindOf(moved[0]!.id) === "map") {
    const at = { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY };
    const r = view.value?.getBoundingClientRect();
    const outside = r && (at.x < r.left || at.x > r.right || at.y < r.top || at.y > r.bottom);
    if (outside && dropOnSlot(at, moved[0]!.id)) {
      const was = nodes.value.find((n) => n.id === moved[0]!.id)?.position;
      const node = findNode(moved[0]!.id);
      if (was && node) node.position = { ...was };
      return;
    }
  }
  const next = { ...positions.value };
  for (const n of moved) next[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
  positions.value = next;
  if (moved.length === 1 && event && "clientX" in event) insertOnWire(moved[0]!, { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY });
}
function onNodeClick({ node }: NodeMouseEvent) {
  const kind = kindOf(node.id);
  if (kind) picked.value = { kind, id: node.id };
}

// The keyboard: once you click in the editor it is Slate's until you click elsewhere, as a Max
// dialog holds focus. Delete removes the selected wires and nodes (never objects in the scene); the
// scene's other shortcuts are held back, except closing the editor, undo, redo and save.
const editor = useTemplateRef<HTMLElement>("editor");
const active = ref(false);
useEventListener(
  window,
  "pointerdown",
  (e: PointerEvent) =>
    (active.value = editorOpen.value && !!editor.value?.contains(e.target as globalThis.Node)),
  { capture: true },
);
const PASS = new Set(["m", "z", "y", "s"]);
useEventListener(
  window,
  "keydown",
  (event: KeyboardEvent) => {
    if (!editorOpen.value || !active.value || keyTaken(event, editor.value)) return;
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
    } else if (!(PASS.has(key) && (key === "m" ? !event.ctrlKey : event.ctrlKey || event.metaKey)))
      event.stopPropagation();
  },
  { capture: true },
);
watch(editorOpen, (open) => (active.value = open));

/**
 * Delete: the selected wires come out (a material changes), and the selected nodes, else the picked one, leave the view,
 * as Max's Delete in a View does: never the scene's materials (they were deleted, and the objects wearing them lost them).
 */
function deleteSelected() {
  for (const w of getSelectedEdges.value) {
    const kind = kindOf(w.target);
    if (kind && w.targetHandle) connect({ kind, id: w.target }, w.targetHandle, null);
  }
  const nodes = getSelectedNodes.value.map((n) => n.id).filter((id) => kindOf(id));
  if (nodes.length) removeFromView(nodes);
  else if (!getSelectedEdges.value.length && picked.value) removeFromView([picked.value.id]);
}

/** Deletes a material from the scene, from the Scene Materials list: the objects wearing it lose it. */
function deleteFromScene(id: string) {
  const users = Object.values(model.doc.nodes).filter((n) => n.material === id).length;
  if (users && !confirm(`${users} ${users === 1 ? "object wears" : "objects wear"} this material. Delete it from the scene?`)) return;
  removeFromView([id]);
  remove({ kind: "material", id });
}

// The browser: drag a kind into the view, or double-click it to place it in view.
const view = useTemplateRef<HTMLElement>("view");
// Where something brought into the view lands: the middle of what the view shows.
slateView.centre = () => {
  const r = view.value?.getBoundingClientRect();
  if (!r) return { x: 420, y: 40 };
  const p = screenToFlowCoordinate({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  return { x: p.x - NODE_W / 2, y: p.y - 60 };
};
// What was brought in is put in sight: centred on where it was placed (known here, so nothing waits for the view to
// draw and measure it), at the zoom the view has unless that is too far out to read it.
// Asked as the editor opens (a map slot's click), the view isn't there yet: it waits for the view to have a size, a few
// frames at most, or the centring was lost and the node sat at the view's edge.
watch(focusRequest, async (request) => {
  const at = request && positions.value[request.id];
  if (!at) return;
  for (let k = 0; k < 30 && !(dimensions.value.width > 0); k++) await new Promise(requestAnimationFrame);
  void setCenter(at.x + NODE_W / 2, at.y + 80, { zoom: Math.max(getViewport().zoom, 0.8), duration: 250 });
});
function onDragStart(e: DragEvent, type: string) {
  e.dataTransfer?.setData("application/x-3js-material", type);
}
async function onDrop(e: DragEvent) {
  const at = screenToFlowCoordinate({ x: e.clientX, y: e.clientY });
  // A .mtlx file: its material where it lands, its nodes to the left.
  const file = [...(e.dataTransfer?.files ?? [])].find((f) => /\.mtlx$/i.test(f.name));
  if (file) {
    e.stopPropagation();
    takeMaterialXFile(file.name, new Uint8Array(await file.arrayBuffer()), { x: Math.round(at.x), y: Math.round(at.y) });
    return;
  }
  const type = e.dataTransfer?.getData("application/x-3js-material");
  if (!type) return;
  create(type, { x: Math.round(at.x - NODE_W / 2), y: Math.round(at.y - 15) });
}
/** Double-click: a map left of the view's middle, a material right of it (they wire left to right), below the nodes already there. */
function addInView(type: string) {
  const r = view.value?.getBoundingClientRect();
  const middle = screenToFlowCoordinate({
    x: r ? r.left + r.width / 2 : 400,
    y: r ? r.top + 40 : 100,
  });
  const x = middle.x + (specOf(type)?.category === "map" ? -NODE_W - 60 : 30);
  let y = middle.y;
  for (const n of [...nodes.value].sort((p, q) => p.position.y - q.position.y)) {
    const height = 30 + 22 * Math.max(1, n.data!.slots.length) + 8;
    if (Math.abs(n.position.x - x) < NODE_W && n.position.y < y + 120 && n.position.y + height > y)
      y = n.position.y + height + 24;
  }
  create(type, { x: Math.round(x), y: Math.round(y) });
}

// The Parameter Editor.
const record = computed(() => {
  void docVersion.value;
  return picked.value ? recordOf(picked.value) : undefined;
});
const spec = computed(() => (record.value ? specOf(record.value.type) : undefined));
const groups = computed(() => {
  // The record is the same object after an edit, and a Code Map's rows are what its text says now.
  void docVersion.value;
  const out = new Map<string, SettingSpec[]>();
  // A MaterialX node shows the inputs its signature has (its type's settings are every signature's).
  const own = record.value ? inputsOf(record.value) : null;
  // Each with its own signature's kind: `add` switched to float offers numbers, not colours.
  const settings = record.value ? [...materialXSettingsOf(record.value, settingsFor(record.value)), ...keptSlots(record.value)] : [];
  for (const s of settings) if ((!own || s.name === "signature" || own.has(s.name)) && (!record.value || inUse(record.value, s.name))) out.set(s.group, [...(out.get(s.group) ?? []), s]);
  return [...out];
});
/** A Code Map's own input a setting of its is, or nothing. */
const inputOf = (s: SettingSpec) => (record.value?.type === "code" ? codeInputs(record.value.params).find((i) => i.name === s.name) : undefined);
const value = (s: SettingSpec) =>
  inputOf(s) ? codeInputValue(record.value!.params, inputOf(s)!) : record.value ? (record.value.params[s.name] ?? s.default ?? setting(record.value.params, spec.value, s.name)) : s.default;
/** Why a Code Map's function can't be drawn, by the views or by boa-ray, with its line; empty while the compiler reads it and when it works. */
function codeProblemOf(of: MapRecord | MaterialRecord | undefined): string {
  void codeMapChecks.value;
  if (of?.type !== "code") return "";
  const code = codeOf(of as MapRecord);
  const state = codeMapState(code);
  const wrong = typeof state === "object" ? state : rayProblem(of as MapRecord);
  return [wrong && problemText(code, wrong), wiresProblem(of)].filter(Boolean).join("\n");
}
/** The images not found: a Bitmap's own, or those of the maps wired below a material or a map. */
const imageProblemOf = (kind: "material" | "map", of: MapRecord | MaterialRecord): string => [kind === "map" ? missingText(of.id) : "", missingUnder(model.doc, of.maps)].filter(Boolean).join("\n");
const imageProblem = computed(() => {
  void docVersion.value;
  return record.value && picked.value ? imageProblemOf(picked.value.kind, record.value) : "";
});
const slotProblem = (slot: string) => (record.value?.maps[slot] ? missingUnder(model.doc, { [slot]: record.value.maps[slot] }) : "");
/** A function being written, kept until it is done: another person's edit draws the panel again, and took the text back to what was last kept. */
const typing = ref<{ id: string; text: string } | null>(null);
const codeProblem = computed(() => (void docVersion.value, codeProblemOf(record.value)));
/** A colour Slate's picker can show: an imported one past what `#rrggbb` holds (above 1) is edited as its numbers. */
const isHex = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
// In the settings loop, so Vue gives an array (a map has one image setting).
const fileInputs = useTemplateRef<HTMLInputElement[]>("file");
function onFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f && picked.value) void chooseImage(picked.value, f);
  (e.target as HTMLInputElement).value = "";
}
const assigned = computed(() => {
  void docVersion.value;
  const p = picked.value;
  return p?.kind === "material"
    ? Object.values(model.doc.nodes).filter((n) => n.material === p.id).length
    : 0;
});
const mapName = (id: Id | undefined) => (id ? (model.doc.maps?.[id]?.name ?? "") : "");
const canAssign = computed(() => picked.value?.kind === "material" && selected.value.length > 0);
/** Slate's Navigator, the minimap: the whole view in small; drag or wheel in it to move around. */
const showNavigator = useLocalStorage("3js-studio:slate-minimap", true);
const minimapColor = (n: Node) =>
  (n.data as NodeData).kind === "material" ? "#8a6a32" : "#3d6b4c";

const tool =
  "grid size-7 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";
</script>

<template>
  <section
    v-if="editorOpen"
    @pointerdown.capture="raise"
    @focusin="raise"
    class="fixed flex flex-col overflow-hidden rounded-[4px] border bg-panel shadow-[0_12px_32px_rgb(0_0_0/0.5)]"
    :class="active ? 'border-sodium/60' : 'border-rule'"
    :style="style"
    aria-label="Slate Material Editor"
    ref="editor"
  >
    <header
      ref="header"
      class="flex h-8 shrink-0 cursor-move items-center gap-2 border-b border-rule bg-raised px-3 select-none"
    >
      <h2 class="text-[12px] font-semibold">Slate Material Editor</h2>
      <button
        type="button"
        class="ml-auto grid size-6 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink"
        title="Close (M)"
        @click="editorOpen = false"
      >
        <X class="size-3.5" aria-hidden="true" /><span class="sr-only">Close</span>
      </button>
    </header>

    <div class="flex shrink-0 items-center gap-1 border-b border-rule px-2 py-1">
      <button
        type="button"
        :class="tool"
        :disabled="!canAssign"
        title="Assign Material to Selection"
        @click="picked && assignToSelection(picked.id)"
      >
        <Circle class="size-4" aria-hidden="true" /><span class="sr-only"
          >Assign Material to Selection</span
        >
      </button>
      <button
        type="button"
        :class="tool"
        :disabled="!selected.length"
        title="Pick Material from Object (the selection's)"
        @click="pickFromSelection"
      >
        <Pipette class="size-4" aria-hidden="true" /><span class="sr-only"
          >Pick Material from Object</span
        >
      </button>
      <button
        type="button"
        :class="tool"
        :disabled="!picked"
        title="Remove from View (Delete): the material stays in the scene"
        @click="picked && removeFromView([picked.id])"
      >
        <Trash class="size-4" aria-hidden="true" /><span class="sr-only">Remove from View</span>
      </button>
      <button type="button" :class="tool" title="Clear View: every node out of the view, nothing deleted" @click="clearView">
        <Eraser class="size-4" aria-hidden="true" /><span class="sr-only">Clear View</span>
      </button>
    </div>

    <div class="grid min-h-0 flex-1 grid-cols-[176px_1fr_276px]">
      <!-- Material/Map Browser -->
      <nav
        class="overflow-y-auto border-r border-rule py-2 text-[12px]"
        aria-label="Material/Map Browser"
      >
        <!-- The registry's tree (catalog.ts), as Max's browser groups it, under Max's Search by Name; the modal browser a map
             slot opens shows the same list (MaterialMapList.vue). -->
        <input
          v-model="browserQuery"
          class="mx-2 mb-1 h-6 w-[calc(100%-1rem)] rounded-[3px] border border-rule bg-sunken px-1.5 text-[12px] outline-none focus:border-sodium/70"
          placeholder="Search by Name…"
          aria-label="Search by Name"
        />
        <MaterialMapList :tree="browserTree" :query="browserQuery" mode="slate" @drag="onDragStart" @add="addInView" />
        <h3 class="px-3 pt-4 pb-1 text-[11px] font-semibold text-muted">Scene Materials</h3>
        <p
          v-if="!Object.keys(model.doc.materials ?? {}).length"
          class="px-3 text-[11px] text-faint"
        >
          None yet.
        </p>
        <div
          v-for="m in Object.values(model.doc.materials ?? {})"
          :key="m.id"
          class="group flex w-full items-center gap-2 px-3 py-1 hover:bg-hover"
          :class="picked?.id === m.id ? 'bg-hover' : ''"
        >
          <button type="button" class="flex min-w-0 flex-1 items-center gap-2 text-left" title="Bring into the view" @click="bringIntoView(m.id)">
            <span class="size-3 shrink-0 rounded-full" :style="swatch(m)" aria-hidden="true" />
            <span class="truncate">{{ m.name }}</span>
          </button>
          <button type="button" class="hidden text-faint group-hover:block hover:text-ink" title="Delete from the scene (the objects wearing it lose it)" @click="deleteFromScene(m.id)">
            <Trash class="size-3.5" aria-hidden="true" /><span class="sr-only">Delete {{ m.name }} from the scene</span>
          </button>
        </div>
      </nav>

      <!-- The view -->
      <div ref="view" class="slate-view relative min-h-0" @dragover.prevent @drop.prevent="onDrop" @pointermove="onViewMove">
        <VueFlow
          id="slate"
          :nodes="nodes"
          :edges="edges"
          :min-zoom="0.05"
          :max-zoom="2.5"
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
          :default-viewport="{ x: 24, y: 24, zoom: 1 }"
          @connect="onConnect"
          @connect-start="onConnectStart"
          @connect-end="onConnectEnd"
          @edge-update="onEdgeUpdate"
          @edge-update-end="onEdgeUpdateEnd"
          @node-drag="onNodeDrag"
          @node-drag-stop="onNodeDragStop"
          @node-click="onNodeClick"
          @pane-click="picked = null"
          @edge-click="picked = null"
        >
          <template #node-slate="props">
            <SlateNode :id="props.id" :data="props.data" :selected="props.selected" />
          </template>
          <Background :gap="16" :size="1" pattern-color="#2e3237" />
          <Controls :show-interactive="false" position="bottom-left">
            <ControlButton
              :class="showNavigator ? 'slate-on' : ''"
              :title="showNavigator ? 'Hide the minimap' : 'Show the minimap'"
              :aria-pressed="showNavigator"
              @click="showNavigator = !showNavigator"
            >
              <MapIcon class="size-3" aria-hidden="true" />
            </ControlButton>
          </Controls>
          <MiniMap
            v-if="showNavigator"
            pannable
            zoomable
            position="bottom-right"
            :node-color="minimapColor"
            mask-color="rgb(16 18 21 / 0.6)"
          />
        </VueFlow>
        <!-- The search Tab opens (or a wire let go over nothing): type to filter, Enter or click to add. -->
        <div
          v-if="search"
          class="absolute z-10 w-56 overflow-hidden rounded-[4px] border border-rule bg-raised shadow-[0_8px_24px_rgb(0_0_0/0.5)]"
          :style="{ left: `${search.x}px`, top: `${search.y}px` }"
          role="dialog"
          aria-label="Add a node"
        >
          <input
            v-model="query"
            v-focus
            class="h-7 w-full border-b border-rule bg-sunken px-2 text-[12px] outline-none"
            :placeholder="search.into ? 'A map for this slot' : search.from ? 'What takes this map' : 'Add a material or map'"
            aria-label="Search"
            @keydown="onSearchKey"
            @blur="search = null"
          />
          <ul class="max-h-64 overflow-y-auto py-1 text-[12px]" role="listbox">
            <li
              v-for="(m, k) in found"
              :key="m.type"
              role="option"
              :aria-selected="k === hit"
              class="flex cursor-default items-center gap-2 px-2 py-1"
              :class="k === hit ? 'bg-hover' : ''"
              @pointerenter="hit = k"
              @pointerdown.prevent="choose(m.type)"
            >
              <span class="size-2 shrink-0 rounded-full" :class="m.category === 'material' ? 'bg-sodium' : 'bg-[#6fbf8a]'" aria-hidden="true" />
              {{ m.label }}
            </li>
            <li v-if="!found.length" class="px-2 py-1 text-muted">Nothing matches.</li>
          </ul>
        </div>
        <p
          v-if="!nodes.length"
          class="pointer-events-none absolute inset-0 grid place-items-center px-10 text-center text-[12px] text-muted"
        >
          Drag a Physical Material from the browser into the view to begin.
        </p>
      </div>

      <!-- Parameter Editor -->
      <aside class="overflow-y-auto border-l border-rule text-[12px]" aria-label="Parameter Editor">
        <p v-if="!record" class="px-4 py-6 text-muted">Pick a node in the view to edit it here.</p>
        <template v-else>
          <div class="flex items-center gap-2 border-b border-rule px-3 py-2.5">
            <span
              class="size-7 shrink-0 rounded-[3px] border border-black/30"
              :style="swatch(record)"
              aria-hidden="true"
            />
            <input
              class="h-7 min-w-0 flex-1 rounded-[3px] border border-rule bg-sunken px-2"
              :value="record.name"
              aria-label="Name"
              @change="picked && rename(picked, ($event.target as HTMLInputElement).value)"
            />
          </div>
          <p class="px-3 pt-2 text-[11px] text-faint">
            {{ spec?.label
            }}<template v-if="picked?.kind === 'material'">
              · on {{ assigned }} {{ assigned === 1 ? "object" : "objects" }}</template
            >
          </p>
          <p v-if="imageProblem" class="mx-3 mt-2 text-[11px] break-words whitespace-pre-wrap text-[#e08a78]" role="alert">{{ imageProblem }}</p>
          <section
            v-for="[group, settings] in groups"
            :key="group"
            class="mt-2 border-t border-rule px-3 pt-2 pb-1"
          >
            <h4 class="mb-1.5 text-[11px] font-semibold text-muted">{{ group }}</h4>
            <div
              v-for="s in settings"
              :key="s.name"
              class="mb-1.5 grid items-center gap-2"
              :class="s.multiline ? 'grid-cols-1' : 'grid-cols-[92px_1fr]'"
            >
              <label :for="`slate-${s.name}`" class="truncate text-muted" :title="s.kept ? 'The function doesn’t take this now: its wire is kept, unread, until it does or is taken out' : s.label">{{ s.label }}</label>
              <div class="flex min-w-0 items-center gap-1.5">
                <input
                  v-if="s.kind === 'color' && isHex(value(s))"
                  :id="`slate-${s.name}`"
                  type="color"
                  class="h-6 w-10 cursor-pointer rounded-[3px] border border-rule bg-sunken"
                  :value="value(s)"
                  @input="
                    picked && setParam(picked, s.name, ($event.target as HTMLInputElement).value)
                  "
                />
                <Spinner
                  v-else-if="s.kind === 'number'"
                  class="w-24"
                  :model-value="Number(value(s))"
                  :label="s.label"
                  :step="(s.step ?? 0.1) / 5"
                  :min="s.min"
                  :max="s.max"
                  :loose="s.loose"
                  :reset="inputOf(s) ? Number(s.default) : 0"
                  @update:model-value="picked && setParam(picked, s.name, $event)"
                />
                <div v-else-if="s.multiline" class="min-w-0 flex-1">
                  <textarea
                    :id="`slate-${s.name}`"
                    class="block h-56 w-full resize-y overflow-auto rounded-[3px] border bg-sunken px-1.5 py-1 font-mono text-[11px] leading-[1.45] whitespace-pre outline-none focus:border-sodium"
                    :class="codeProblem ? 'border-[#c05746]' : 'border-rule'"
                    spellcheck="false"
                    :value="typing && typing.id === picked?.id ? typing.text : String(value(s))"
                    @input="picked && (typing = { id: picked.id, text: ($event.target as HTMLTextAreaElement).value })"
                    @change="picked && setParam(picked, s.name, ($event.target as HTMLTextAreaElement).value)"
                    @blur="typing = null"
                    @keydown.ctrl.enter.prevent="($event.target as HTMLTextAreaElement).blur()"
                  />
                  <p v-if="codeProblem" class="mt-1 text-[11px] whitespace-pre-wrap text-[#e08a78]" role="alert">{{ codeProblem }}</p>
                </div>
                <input
                  v-else-if="s.kind === 'text' || s.kind === 'color'"
                  :id="`slate-${s.name}`"
                  class="h-6 w-28 rounded-[3px] border border-rule bg-sunken px-1.5 text-[12px] outline-none focus:border-sodium"
                  :value="String(value(s))"
                  @change="picked && setParam(picked, s.name, ($event.target as HTMLInputElement).value)"
                />
                <select
                  v-else-if="s.kind === 'choice'"
                  :id="`slate-${s.name}`"
                  class="h-6 w-24 rounded-[3px] border border-rule bg-sunken px-1"
                  :value="value(s)"
                  @change="picked && setParam(picked, s.name, ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="c in s.choices" :key="c" :value="c">{{ c }}</option>
                </select>
                <input
                  v-else-if="s.kind === 'boolean'"
                  :id="`slate-${s.name}`"
                  type="checkbox"
                  class="accent-sodium"
                  :checked="value(s) === 1 || (value(s) as unknown) === true"
                  @change="picked && setParam(picked, s.name, ($event.target as HTMLInputElement).checked ? 1 : 0)"
                />
                <span v-else-if="s.kind === 'slot'" class="text-[11px] text-faint">{{ record.maps[s.name] ? "" : "No map" }}</span>
                <template v-else>
                  <button
                    :id="`slate-${s.name}`"
                    type="button"
                    class="h-6 min-w-0 flex-1 truncate rounded-[3px] border border-rule bg-sunken px-2 text-left hover:bg-hover"
                    @click="fileInputs?.[0]?.click()"
                  >
                    {{ assetOf(String(value(s)))?.name ?? "Choose an image…" }}
                  </button>
                  <input ref="file" type="file" accept="image/*,.tga,.tif,.tiff,.exr,.hdr" class="hidden" @change="onFile" />
                </template>
                <button
                  v-if="inputOf(s) && value(s) !== s.default"
                  type="button"
                  class="grid size-5 shrink-0 place-items-center rounded-[3px] text-faint hover:bg-hover hover:text-ink"
                  :title="`Reset ${s.label} to ${s.default}`"
                  @click="picked && setParam(picked, s.name, s.default)"
                >
                  <RotateCcw class="size-3" aria-hidden="true" /><span class="sr-only">Reset {{ s.label }}</span>
                </button>
                <span
                  v-if="s.map && record.maps[s.name]"
                  class="flex min-w-0 items-center gap-1 rounded-[3px] px-1.5 py-0.5 text-[11px]"
                  :class="slotProblem(s.name) ? 'bg-[#4a2a24] text-[#e08a78]' : 'bg-[#26402f]'"
                  :title="`Wired: ${mapName(record.maps[s.name])}${slotProblem(s.name) && `\n${slotProblem(s.name)}`}`"
                >
                  <Waypoints class="size-3 shrink-0" aria-hidden="true" />
                  <span class="truncate">{{ mapName(record.maps[s.name]) }}</span>
                  <button
                    type="button"
                    class="text-muted hover:text-ink"
                    title="Remove wire"
                    @click="picked && connect(picked, s.name, null)"
                  >
                    ×
                  </button>
                </span>
              </div>
            </div>
            <CodeInputSetup v-if="group === 'Inputs' && record.type === 'code'" :map="record as MapRecord" :inputs="codeInputs(record.params)" @change="(path, value) => picked && setParam(picked, path, value)" />
          </section>
        </template>
      </aside>
    </div>
    <WindowResize :start="startResize" />
  </section>
</template>
