<script setup lang="ts">
// Editable Poly's and Edit Poly's rollouts in the Modify panel, as Max lays them out: Selection (the five levels,
// By Vertex, Ignore Backfacing, Shrink, Grow, Ring, Loop and what is picked), Soft Selection (with
// its falloff curve), Edit Vertices, Edges, Borders, Polygons or Elements for the level in use, and
// Edit Geometry. A level's button enters it; Ctrl+click carries the selection over to it (with
// Shift, only what is wholly enclosed), as in Max. An Edit Poly also lists the steps it has recorded,
// which Max doesn't show, with Remove Last to take the newest back out.
import { chordFor } from "@3js-studio/behaviour";
import type { Id } from "@3js-studio/scene";
import { Settings2 } from "@lucide/vue";
import { computed, ref } from "vue";

import { copiedSet, copyNamedSet, namedSets, pasteNamedSet } from "../lib/namedSets.ts";
import { dragAmounts, opDrag } from "../lib/poly/drags.ts";
import { clickMode, placeSlicePlane, sliceNow } from "../lib/poly/modes.ts";
import { affectRegion } from "@3js-studio/poly";
import { paintMode, paintSettings, setSoftLocked, shadedFaces, softEditStage, softLocked } from "../lib/poly/softEdit.ts";
import { applyOp, available, canRun, lastNote, levelsOf, OBJECT_LEVEL_OPS, openCaddy, POLY_OPS, type PolyOp, runOperation } from "../lib/poly/ops.ts";
import { actions, docVersion, keymap, model, viewportVersion, viewports } from "../lib/studio.ts";
import { isPolyLevel, pickedPoints, pickedSummary, POLY_LEVEL_LIST, polyContext, polyOptions, polySelect, setSubObject, softSelection, subObject } from "../lib/subobjects.ts";
import { createShapeFromEdges } from "../lib/createShape.ts";
import LevelIcon from "./LevelIcon.vue";
import Rollout from "./Rollout.vue";
import LengthSpinner from "./LengthSpinner.vue";
import Spinner from "./Spinner.vue";

const props = defineProps<{ node: Id; modifier: Id | "base"; error?: string | null }>();

/** Create Shape From Selection: the picked edges as a spline object (createShape.ts). */
const shapeSmooth = ref(false);
const shapeNote = ref("");
function edgeShape() {
  const c = polyContext();
  if (!c || c.level !== "edge") return;
  const edges = [...pickedPoints.value].map((k) => c.t.edges[k]).filter((e): e is [number, number] => !!e).map(([a, b]) => [a, b] as [number, number]);
  const made = createShapeFromEdges(c.node, { modifier: c.modifier, edges, smooth: shapeSmooth.value });
  shapeNote.value = "problem" in made ? made.problem : "";
}
const level = computed(() => (subObject.value?.modifier === props.modifier && isPolyLevel(subObject.value.level) ? subObject.value.level : null));
/** A Poly Select only picks (Selection and Soft Selection): what it passes up is its whole job. */
const selectOnly = computed(() => props.modifier !== "base" && model.doc.modifiers[props.modifier]?.type === "polyselect");
/** An Edit Poly's recorded steps, by label. */
const steps = computed(() => {
  void docVersion.value;
  if (props.modifier === "base") return null;
  const ops = (model.doc.modifiers[props.modifier]?.params.ops as { op: string; level: string }[] | undefined) ?? [];
  return ops.map((s) => (s.op === "move" ? "Move" : (POLY_OPS.find((o) => o.op === s.op)?.label ?? s.op)));
});
function removeLast() {
  const ops = (model.doc.modifiers[props.modifier]?.params.ops as unknown[] | undefined) ?? [];
  if (ops.length) model.set(`modifier:${props.modifier}/params/ops`, ops.slice(0, -1), { label: "Remove Last Edit Poly Step" });
}
const summary = computed(() => {
  void pickedPoints.value;
  void docVersion.value;
  return level.value ? pickedSummary() : "Whole Object Selected";
});
const EDIT_TITLES = { vertex: "Edit Vertices", edge: "Edit Edges", border: "Edit Borders", polygon: "Edit Polygons", element: "Edit Elements" } as const;
const levelOps = computed(() => (level.value ? POLY_OPS.filter((o) => o.levels.includes(level.value!)) : []));
const geometryOps = POLY_OPS.filter((o) => o.levels.includes("geometry"));
const engineReady = computed(() => available.value.size > 0);
const scale = computed(() => (void viewportVersion.value, viewports.value?.gridSpacing ?? 1));

function enter(id: (typeof POLY_LEVEL_LIST)[number]["id"], event: MouseEvent) {
  const convert = event.ctrlKey || event.metaKey ? (event.shiftKey ? "enclosed" : "touching") : null;
  setSubObject(props.node, props.modifier, id, convert);
}

/** Edit Geometry: at a level when the engine runs it there; with no level, only what Max runs on the whole object. */
const geometryReady = (op: string) => (level.value ? canRun(op, level.value) : OBJECT_LEVEL_OPS.has(op) && canRun(op, "polygon"));
/** A mode's button stays pressed while its mode is on. */
const modeOn = (op: PolyOp) => (op.drag ? opDrag.value?.op.op === op.op : !!op.mode && op.mode !== "attach" && clickMode.value?.kind === op.mode);
const key = (op: PolyOp) => chordFor(keymap, `poly.${op.op}`);
const opTitle = (op: PolyOp) => {
  const k = key(op);
  if (!available.value.has(op.op)) return `${op.label}: comes with open-formats' Editable Poly operations`;
  if (!canRun(op.op, level.value)) return `${op.label}: at ${levelsOf(op.op).join(", ")} so far`;
  return `${op.label}${k ? ` (${k})` : ""}${op.hint ? `: ${op.hint}` : ""}`;
};

/** Max's soft-selection curve, drawn across the falloff and back. */
const curve = computed(() => {
  const n = 48;
  const points: string[] = [];
  for (let k = 0; k <= n; k++) {
    const x = (k / n) * 2 - 1;
    const y = affectRegion(Math.abs(x) * softSelection.falloff, softSelection.falloff, softSelection.pinch, softSelection.bubble);
    points.push(`${(x + 1) * 50},${38 - Math.max(-0.4, Math.min(1.4, y)) * 30}`);
  }
  return points.join(" ");
});
const SELECT_TOOLS = [
  { kind: "shrink", label: "Shrink", action: "poly.shrink" },
  { kind: "grow", label: "Grow", action: "poly.grow" },
  { kind: "ring", label: "Ring", action: "poly.ring" },
  { kind: "loop", label: "Loop", action: "poly.loop" },
] as const;
const edgeOnly = (kind: string) => (kind === "ring" || kind === "loop") && level.value !== "edge" && level.value !== "border";
const chord = (action: string) => chordFor(keymap, action);
/** Max shows material IDs from 1; the engine counts from 0. */
const materialId = ref(1);
const PAINT_MODES = [
  { id: "paint", label: "Paint", title: "Paint the soft selection: drag over the object" },
  { id: "blur", label: "Blur", title: "Soften the painted selection's outline" },
  { id: "revert", label: "Revert", title: "Paint the soft selection back towards none" },
] as const;
function togglePaint(mode: (typeof PAINT_MODES)[number]["id"]) {
  softEditStage.value = null;
  paintMode.value = paintMode.value === mode ? null : mode;
}
/** The set Named Selections' Copy takes. */
const setToCopy = ref("");
</script>

<template>
  <div>
    <Rollout title="Selection">
      <div class="grid grid-cols-5 gap-1" role="radiogroup" aria-label="Sub-object level">
        <button
          v-for="(l, k) in POLY_LEVEL_LIST"
          :key="l.id"
          type="button"
          role="radio"
          :aria-checked="level === l.id"
          class="grid h-8 place-items-center rounded-[3px] border"
          :class="level === l.id ? 'border-sodium bg-sodium/90 text-sunken' : 'border-rule bg-sunken text-muted hover:bg-hover hover:text-ink'"
          :title="`${l.label} (${k + 1}); Ctrl+click carries the selection over, Ctrl+Shift+click only what it encloses`"
          @click="enter(l.id, $event)"
        >
          <LevelIcon :level="l.id" class="size-5" />
          <span class="sr-only">{{ l.label }}</span>
        </button>
      </div>
      <div class="mt-2 grid grid-cols-2 gap-x-2">
        <label class="flex h-6 items-center gap-2" :class="level === 'vertex' ? 'text-faint' : ''" title="At Edge and Polygon, a click on a vertex takes everything using it">
          <input v-model="polyOptions.byVertex" type="checkbox" class="size-3.5 accent-sodium" :disabled="level === 'vertex'" />By Vertex
        </label>
        <label class="flex h-6 items-center gap-2" :title="`Take only parts on surfaces facing the view (${chord('poly.ignoreBackfacing')})`">
          <input v-model="polyOptions.ignoreBackfacing" type="checkbox" class="size-3.5 accent-sodium" />Ignore Backfacing
        </label>
      </div>
      <div class="mt-2 grid grid-cols-4 gap-1">
        <button
          v-for="t in SELECT_TOOLS"
          :key="t.kind"
          type="button"
          class="h-6 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised"
          :disabled="!level || edgeOnly(t.kind)"
          :title="`${t.label} (${chord(t.action)})`"
          @click="polySelect(t.kind)"
        >
          {{ t.label }}
        </button>
      </div>
      <p class="mt-2 text-center text-muted">{{ summary }}</p>
    </Rollout>

    <Rollout v-if="steps && !selectOnly" title="Edit Poly Steps">
      <p v-if="error" class="mb-2 text-danger">{{ error }}</p>
      <ol v-if="steps.length" class="max-h-28 list-inside list-decimal overflow-y-auto text-muted">
        <li v-for="(s, k) in steps" :key="k">{{ s }}</li>
      </ol>
      <p v-else class="text-faint">Each operation and move made at a level is recorded here and replayed over the stack below.</p>
      <button type="button" class="mt-2 h-6 w-full rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:text-faint" :disabled="!steps.length" title="Take the newest step out of the modifier" @click="removeLast">Remove Last</button>
    </Rollout>

    <Rollout title="Soft Selection" closed>
      <label class="flex h-6 items-center gap-2" :title="`Use Soft Selection (${chord('poly.softSelection')})`">
        <input v-model="softSelection.on" type="checkbox" class="size-3.5 accent-sodium" />Use Soft Selection
      </label>
      <div class="mt-1 grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-2 gap-y-1.5" :class="softSelection.on ? '' : 'pointer-events-none opacity-45'">
        <label class="flex items-center gap-2 text-muted"><input v-model="softSelection.edgeDistance" type="checkbox" class="size-3.5 accent-sodium" />Edge Distance</label>
        <Spinner v-model="softSelection.edges" label="Edge Distance" :min="1" :max="999" integer :step="0.1" />
        <span class="text-muted">Falloff</span>
        <LengthSpinner v-model="softSelection.falloff" label="Falloff" :min="0" :step="scale / 20" />
        <span class="text-muted">Pinch</span>
        <Spinner v-model="softSelection.pinch" label="Pinch" :step="0.01" />
        <span class="text-muted">Bubble</span>
        <Spinner v-model="softSelection.bubble" label="Bubble" :step="0.01" />
      </div>
      <label class="mt-1 flex h-6 items-center gap-2" :class="softSelection.on ? '' : 'pointer-events-none opacity-45'" title="Shaded Face Toggle: show the weights on the faces too">
        <input v-model="shadedFaces" type="checkbox" class="size-3.5 accent-sodium" />Shaded Face Toggle
      </label>
      <div class="mt-2 grid grid-cols-2 gap-1" :class="level ? '' : 'pointer-events-none opacity-45'">
        <button
          type="button"
          class="h-6 rounded-[3px] border"
          :class="softEditStage ? 'border-sodium bg-sodium/90 text-sunken' : 'border-rule bg-raised hover:bg-hover'"
          :aria-pressed="!!softEditStage"
          title="Edit Soft Selection Mode: drag up and down in a view for Falloff; click for Pinch, then Bubble; right-click ends it"
          @click="actions.run('poly.editSoftSelection')"
        >
          Edit Soft Sel.
        </button>
        <label class="flex h-6 items-center gap-2" title="Lock Soft Selection: painted weights stand; turning it off drops them">
          <input type="checkbox" class="size-3.5 accent-sodium" :checked="softLocked" @change="setSoftLocked(($event.target as HTMLInputElement).checked)" />Lock Soft Sel.
        </label>
      </div>
      <svg viewBox="0 0 100 44" class="mt-2 h-14 w-full rounded-[3px] border border-rule bg-sunken" :class="softSelection.on ? '' : 'opacity-45'" aria-label="Soft selection falloff curve">
        <line x1="0" y1="38" x2="100" y2="38" class="stroke-rule" stroke-width="0.6" />
        <line x1="50" y1="4" x2="50" y2="40" class="stroke-rule" stroke-width="0.6" stroke-dasharray="2 2" />
        <polyline :points="curve" fill="none" class="stroke-sodium" stroke-width="1.4" />
      </svg>
      <h3 class="mt-3 mb-1 text-muted">Paint Soft Selection</h3>
      <div class="grid grid-cols-3 gap-1" :class="level ? '' : 'pointer-events-none opacity-45'">
        <button
          v-for="m in PAINT_MODES"
          :key="m.id"
          type="button"
          class="h-6 rounded-[3px] border"
          :class="paintMode === m.id ? 'border-sodium bg-sodium/90 text-sunken' : 'border-rule bg-raised hover:bg-hover'"
          :aria-pressed="paintMode === m.id"
          :title="m.title"
          @click="togglePaint(m.id)"
        >
          {{ m.label }}
        </button>
      </div>
      <div class="mt-1.5 grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-2 gap-y-1.5">
        <span class="text-muted">Selection Value</span>
        <Spinner v-model="paintSettings.value" label="Selection Value" :min="0" :max="1" :step="0.01" />
        <span class="text-muted">Brush Size</span>
        <LengthSpinner v-model="paintSettings.size" label="Brush Size" :min="0" :step="scale / 20" />
        <span class="text-muted">Brush Strength</span>
        <Spinner v-model="paintSettings.strength" label="Brush Strength" :min="0" :max="1" :step="0.01" />
      </div>
    </Rollout>

    <Rollout v-if="level && !selectOnly" :title="EDIT_TITLES[level]">
      <div class="grid grid-cols-2 gap-1">
        <div v-for="op in levelOps" :key="op.op" class="flex h-6 min-w-0">
          <button
            type="button"
            class="min-w-0 flex-1 truncate border border-rule bg-raised px-1.5 hover:bg-hover disabled:text-faint disabled:hover:bg-raised"
            :class="[op.settings ? 'rounded-l-[3px]' : 'rounded-[3px]', modeOn(op) ? 'border-sodium bg-sodium/90 text-sunken hover:bg-sodium' : '']" :aria-pressed="op.mode || op.drag ? modeOn(op) : undefined"
            :disabled="!canRun(op.op, level)"
            :title="opTitle(op)"
            @click="applyOp(op, $event)"
          >
            {{ op.label }}
          </button>
          <button
            v-if="op.settings"
            type="button"
            class="grid w-6 shrink-0 place-items-center rounded-r-[3px] border border-l-0 border-rule bg-raised text-muted hover:bg-hover hover:text-ink disabled:text-faint disabled:hover:bg-raised"
            :disabled="!canRun(op.op, level)"
            :title="`${op.label} Settings`"
            @click="openCaddy(op)"
          >
            <Settings2 class="size-3" aria-hidden="true" /><span class="sr-only">{{ op.label }} Settings</span>
          </button>
        </div>
      </div>
      <dl v-if="dragAmounts.length" class="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-muted" title="The drag's amounts; the settings button opens on them">
        <template v-for="a in dragAmounts" :key="a.name"><dt class="truncate">{{ a.label }}</dt><dd class="text-ink tabular-nums">{{ a.value }}</dd></template>
      </dl>
      <div v-if="level === 'edge'" class="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
        <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover disabled:text-faint disabled:hover:bg-raised" :disabled="!pickedPoints.size" title="A spline object along the picked edges (Max's Create Shape From Selection): one spline per chain, loops closed" @click="edgeShape">Create Shape</button>
        <label class="flex items-center gap-1 text-muted" title="Max's Smooth knots; off, Linear. On uneven edges (a Boolean's seam) Smooth overshoots into small loops: keep it Linear and add Normalize Spline before a Sweep"><input v-model="shapeSmooth" type="checkbox" class="size-3 accent-sodium" />Smooth</label>
        <p v-if="shapeNote" class="col-span-2 text-danger">{{ shapeNote }}</p>
      </div>
    </Rollout>

    <Rollout v-if="!selectOnly && (level === 'polygon' || level === 'element')" title="Polygon: Material IDs">
      <div class="grid grid-cols-[minmax(0,1fr)_5rem_auto] items-center gap-2">
        <span class="text-muted">Set ID</span>
        <Spinner v-model="materialId" label="Set ID" :min="1" :max="65535" integer :step="0.1" />
        <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:text-faint" :disabled="!canRun('setMaterial', level)" title="Give the picked polygons this material ID (a Multi/Sub-Object material's slot)" @click="runOperation('setMaterial', 'Set Material ID', { id: materialId - 1 })">Set</button>
      </div>
    </Rollout>

    <Rollout v-if="!selectOnly" title="Edit Geometry">
      <div class="grid grid-cols-2 gap-1">
        <template v-if="clickMode?.kind === 'slicePlane'">
          <button type="button" class="h-6 rounded-[3px] border border-sodium bg-sodium/90 font-semibold text-sunken hover:bg-sodium" title="Cut along the plane where it stands" @click="sliceNow">Slice</button>
          <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised hover:bg-hover" title="Put the plane back through the mesh's middle" @click="placeSlicePlane">Reset Plane</button>
        </template>
        <div v-for="op in geometryOps" :key="op.op" class="flex h-6 min-w-0">
          <button
            type="button"
            class="min-w-0 flex-1 truncate border border-rule bg-raised px-1.5 hover:bg-hover disabled:text-faint disabled:hover:bg-raised"
            :class="[op.settings ? 'rounded-l-[3px]' : 'rounded-[3px]', modeOn(op) ? 'border-sodium bg-sodium/90 text-sunken hover:bg-sodium' : '']" :aria-pressed="op.mode || op.drag ? modeOn(op) : undefined"
            :disabled="!geometryReady(op.op)"
            :title="opTitle(op)"
            @click="applyOp(op, $event)"
          >
            {{ op.label }}
          </button>
          <button
            v-if="op.settings"
            type="button"
            class="grid w-6 shrink-0 place-items-center rounded-r-[3px] border border-l-0 border-rule bg-raised text-muted hover:bg-hover hover:text-ink disabled:text-faint disabled:hover:bg-raised"
            :disabled="!geometryReady(op.op)"
            :title="`${op.label} Settings`"
            @click="openCaddy(op)"
          >
            <Settings2 class="size-3" aria-hidden="true" /><span class="sr-only">{{ op.label }} Settings</span>
          </button>
        </div>
      </div>
      <div class="mt-1 grid grid-cols-[minmax(0,1fr)_repeat(3,1.75rem)] items-center gap-1">
        <span class="text-muted">Make Planar to</span>
        <button v-for="a in ['x', 'y', 'z'] as const" :key="a" type="button" class="h-6 rounded-[3px] border border-rule bg-raised uppercase hover:bg-hover disabled:text-faint" :disabled="!geometryReady('makePlanar')" :title="`Flatten what is picked square to the object's ${a.toUpperCase()} axis`" @click="runOperation('makePlanar', `Make Planar ${a.toUpperCase()}`, { axis: a })">{{ a }}</button>
      </div>
      <div class="mt-3 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1" :class="level ? '' : 'pointer-events-none opacity-45'">
        <select v-model="setToCopy" class="h-6 min-w-0 rounded-[3px] border border-rule bg-sunken px-1 text-ink" aria-label="Named selection set to copy" title="Named Selections: the set Copy takes (make sets in the toolbar's Create Selection Set field)">
          <option value="" disabled>Named Selections</option>
          <option v-for="n in namedSets" :key="n" :value="n">{{ n }}</option>
        </select>
        <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:text-faint" :disabled="!setToCopy" title="Copy the set, to paste at the same level of another object" @click="copyNamedSet(setToCopy)">Copy</button>
        <button type="button" class="h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:text-faint" :disabled="!copiedSet || copiedSet.level !== level" :title="copiedSet ? `Paste ${copiedSet.name} (${copiedSet.level}) by index` : 'Copy a set first'" @click="pasteNamedSet()">Paste</button>
      </div>
      <p v-if="!engineReady" class="mt-2 text-faint">The operations run in open-formats' geometry engine, where they are being built against Max's own results; each lights up as it lands.</p>
      <p v-else-if="lastNote" class="mt-2 text-faint">{{ lastNote }}</p>
    </Rollout>
  </div>
</template>
