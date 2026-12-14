<script setup lang="ts">
// The Notes tab: notes drawn on the scene for an agent to read and act on (lib/notes.ts).
// A list of the scene's notes, the open note's name, description and marks, and the tools that draw marks into it.
// A mark is an object on the Notes layer: picked here or in the views (the Notes selection filter), moved and turned
// with the gizmo, its points edited with Edit Spline in Modify. One way: the person writes, the agent reads and marks a
// note done with what it did.
import { NOTE_COLOURS, type NoteMarkKind, noteColour } from "@3js-studio/scene";
import { ArrowUpRight, Box, BoxSelect, Check, ChevronDown, Crosshair, Eye, EyeOff, MapPin, MousePointer2, PenLine, Plus, RotateCcw, Ruler, Spline, Trash2 } from "@lucide/vue";
import { computed, onBeforeUnmount, ref } from "vue";

import {
  addNote,
  clearDoneNotes,
  deleteMarks,
  deleteNote,
  doneShown,
  finishLine,
  isShapeNode,
  lengthMm,
  lookAtNote,
  MARK_LABELS,
  markShape,
  marksOf,
  markToScene,
  notePlacement,
  notePlaneSource,
  notesList,
  pickNotes,
  placingPlane,
  notesShown,
  noteTool,
  selectedNote,
  selectMarks,
  setMarkText,
  setNoteState,
  shapesToNote,
  showNotePlane,
  updateNote,
} from "../lib/notes.ts";
import { actions, model, selected, selectedItems, selectionFilter } from "../lib/studio.ts";

const open = ref({ list: true, note: true, draw: true });
const notes = computed(() => notesList());
const note = computed(() => notes.value.find((n) => n.id === selectedNote.value));
const indexOf = (id: string) => notes.value.findIndex((n) => n.id === id);
const colourOf = (id: string) => {
  const n = notes.value.find((x) => x.id === id);
  return n ? noteColour(n, indexOf(id)) : NOTE_COLOURS[0];
};
const openCount = computed(() => notes.value.filter((n) => n.state === "open").length);
const doneCount = computed(() => notes.value.filter((n) => n.state === "done").length);

const TOOLS: { kind: NoteMarkKind; icon: unknown; hint: string }[] = [
  { kind: "pin", icon: MapPin, hint: "A point, on the surface clicked (it follows its object). Type where it lands: a new note's first pin names the note, a later pin gets a label of its own. Click again for the next pin" },
  { kind: "stroke", icon: PenLine, hint: "Draw freehand: a silhouette, an edge, \"round this\"" },
  { kind: "line", icon: Spline, hint: "A line through points you click: Enter, a double click or Finish ends it, a click on its first point closes it" },
  { kind: "arrow", icon: ArrowUpRight, hint: "Drag from a point to where it should go: \"move this here\", \"this way\"" },
  { kind: "measure", icon: Ruler, hint: "Drag between two points: their distance, kept with the note" },
  { kind: "region", icon: BoxSelect, hint: "Drag a rectangle on the plane: \"everything in here\"" },
];
const SOURCES = [
  { id: "auto", label: "AutoGrid", hint: "On the face you press, as Max's AutoGrid (the grid over empty space)" },
  { id: "grid", label: "Grid", hint: "On the active grid (Tools > Activate Grid), else the view's home grid" },
  { id: "view", label: "View", hint: "Facing the view, through the point you press" },
] as const;
const toolHint = computed(() => TOOLS.find((t) => t.kind === noteTool.value)?.hint ?? "");

function useTool(kind: NoteMarkKind) {
  placingPlane.value = false;
  noteTool.value = noteTool.value === kind ? null : kind;
}
const marks = computed(() => (note.value ? marksOf(note.value.id) : []));
const shapeOf = (id: string) => {
  void model.doc;
  return markShape(id);
};
function markSummary(id: string): string {
  const m = shapeOf(id);
  if (!m) return "";
  switch (m.kind) {
    case "stroke":
    case "line":
      return `${m.points.length} points${m.closed ? ", closed" : ""}${m.on ? `, on ${model.doc.nodes[m.on]?.name}` : ""}`;
    case "measure": {
      const mm = lengthMm(m.points);
      return mm >= 1000 ? `${(mm / 1000).toFixed(3)} m` : `${mm.toFixed(1)} mm`;
    }
    case "pin":
      return m.on ? `on ${model.doc.nodes[m.on]?.name}` : "in space";
    default:
      return m.on ? `on ${model.doc.nodes[m.on]?.name}` : "";
  }
}
const picked = computed(() => new Set(selected.value));
const pickedMarks = computed(() => marks.value.filter((id) => picked.value.has(id)));
function pick(id: string, event: MouseEvent) {
  selectMarks([id], event.ctrlKey || event.metaKey || event.shiftKey);
}
const newNote = () => addNote();
const doneWhat = ref("");
const shapesSelected = computed(() => selectedItems.value.some((i) => isShapeNode(i.id)));
// Leaving the tab ends a mark tool and picking notes: a click in a view selects the model again.
onBeforeUnmount(() => {
  noteTool.value = null;
  pickNotes(false);
});
function toggleDone() {
  const n = note.value;
  if (!n) return;
  setNoteState(n.id, n.state === "done" ? "open" : "done", "user", doneWhat.value);
  doneWhat.value = "";
}
</script>

<template>
  <div class="overflow-x-hidden overflow-y-auto">
    <section class="border-b border-rule">
      <div class="flex h-8 items-center gap-1.5 px-3">
        <button type="button" class="flex flex-1 items-center gap-1.5 text-left font-semibold" :aria-expanded="open.list" @click="open.list = !open.list">
          <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.list ? '' : '-rotate-90'" aria-hidden="true" />
          Notes
          <span v-if="notes.length" class="font-normal text-muted">{{ openCount }} open of {{ notes.length }}</span>
        </button>
        <button
          type="button"
          class="grid size-6 place-items-center rounded-[3px] hover:bg-hover"
          :class="notesShown ? 'text-sodium' : 'text-muted'"
          :aria-pressed="notesShown"
          :title="notesShown ? 'Hide notes in the views' : 'Show notes in the views'"
          @click="notesShown = !notesShown"
        >
          <component :is="notesShown ? Eye : EyeOff" class="size-4" aria-hidden="true" />
          <span class="sr-only">Show notes</span>
        </button>
        <button type="button" class="flex h-6 items-center gap-1 rounded-[3px] border border-rule bg-raised px-1.5 hover:bg-hover" title="A new note, from the view as it is" @click="newNote">
          <Plus class="size-3.5" aria-hidden="true" /> New
        </button>
      </div>
      <div v-if="open.list" class="pb-2">
        <p v-if="!notes.length" class="px-3 pb-1 text-muted">
          No notes yet. Pick a tool below and draw on the scene, or press New. An agent reads notes with its <code>notes</code> tool.
        </p>
        <div v-if="doneCount" class="flex items-center gap-1.5 px-3 pb-1 text-muted">
          <label class="flex min-w-0 flex-1 items-center gap-1.5">
            <input v-model="doneShown" type="checkbox" class="accent-sodium" />
            <span class="truncate">Show done in the views</span>
          </label>
          <button
            type="button"
            class="flex h-6 shrink-0 items-center gap-1 rounded-[3px] px-1.5 hover:bg-hover hover:text-danger"
            :title="`Delete the ${doneCount} done note${doneCount > 1 ? 's' : ''} and their marks (Undo brings them back)`"
            @click="clearDoneNotes()"
          >
            <Trash2 class="size-3.5" aria-hidden="true" /> Clear Done
          </button>
        </div>
        <ul v-if="notes.length" role="listbox" aria-label="Notes" class="grid grid-cols-[minmax(0,1fr)]">
          <li v-for="(n, i) in notes" :key="n.id" class="group relative">
            <button
              type="button"
              role="option"
              :aria-selected="n.id === selectedNote"
              class="flex h-7 w-full items-center gap-2 pr-8 pl-3 text-left hover:bg-hover"
              :class="[n.id === selectedNote ? 'bg-raised' : '', n.state === 'done' ? 'text-muted' : '']"
              @click="selectedNote = n.id"
              @dblclick="lookAtNote(n.id)"
            >
              <span class="size-2.5 shrink-0 rounded-full" :style="{ background: noteColour(n, i) }" aria-hidden="true" />
              <span class="w-4 shrink-0 text-faint tabular-nums">{{ i + 1 }}</span>
              <span class="min-w-0 flex-1 truncate" :class="n.state === 'done' ? 'line-through decoration-faint' : ''">{{ n.name }}</span>
              <span v-if="n.author === 'agent'" class="shrink-0 text-faint">agent</span>
              <Check v-if="n.state === 'done'" class="size-3.5 shrink-0 text-muted" aria-label="Done" />
            </button>
            <button
              type="button"
              class="absolute top-1 right-2 grid size-5 place-items-center rounded-[3px] hover:bg-hover"
              :class="n.hidden ? 'text-faint' : 'text-muted opacity-0 group-hover:opacity-100 focus:opacity-100'"
              :aria-pressed="!n.hidden"
              :title="n.hidden ? 'Show this note in the views' : 'Hide this note in the views (it is kept)'"
              @click.stop="updateNote(n.id, { hidden: !n.hidden })"
            >
              <component :is="n.hidden ? EyeOff : Eye" class="size-3.5" aria-hidden="true" />
              <span class="sr-only">{{ n.hidden ? "Show" : "Hide" }} {{ n.name }}</span>
            </button>
          </li>
        </ul>
      </div>
    </section>

    <section v-if="note" class="border-b border-rule">
      <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open.note" @click="open.note = !open.note">
        <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.note ? '' : '-rotate-90'" aria-hidden="true" />
        <span class="size-2.5 rounded-full" :style="{ background: colourOf(note.id) }" aria-hidden="true" />
        Note {{ indexOf(note.id) + 1 }}
      </button>
      <div v-if="open.note" class="grid grid-cols-[minmax(0,1fr)] gap-2 px-3 pb-3">
        <label class="grid gap-1">
          <span class="text-muted">Name</span>
          <input
            :value="note.name"
            class="h-7 rounded-[3px] border border-rule bg-sunken px-2 focus:border-sodium focus:outline-none"
            placeholder="What it is about, short"
            @input="updateNote(note.id, { name: ($event.target as HTMLInputElement).value }, `note-name-${note.id}`)"
          />
        </label>
        <label class="grid gap-1">
          <span class="text-muted">Description <span class="text-faint">(optional)</span></span>
          <textarea
            :value="note.description ?? ''"
            rows="3"
            class="resize-y rounded-[3px] border border-rule bg-sunken px-2 py-1 focus:border-sodium focus:outline-none"
            placeholder="What should change, when the name isn't enough"
            @input="updateNote(note.id, { description: ($event.target as HTMLTextAreaElement).value }, `note-description-${note.id}`)"
          />
        </label>
        <div class="flex flex-wrap gap-1">
          <button type="button" class="flex h-7 items-center gap-1 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" title="The active view where the note was drawn from (double-click a note does the same)" @click="lookAtNote(note.id)">
            <Crosshair class="size-3.5" aria-hidden="true" /> Look at
          </button>
          <button
            type="button"
            class="flex h-7 items-center gap-1 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover"
            :aria-pressed="!!note.hidden"
            :title="note.hidden ? 'Show this note in the views' : 'Hide this note in the views (it is kept)'"
            @click="updateNote(note.id, { hidden: !note.hidden })"
          >
            <component :is="note.hidden ? Eye : EyeOff" class="size-3.5" aria-hidden="true" /> {{ note.hidden ? "Show" : "Hide" }}
          </button>
          <button type="button" class="ml-auto grid size-7 place-items-center rounded-[3px] border border-rule bg-raised text-muted hover:bg-hover hover:text-danger" title="Delete this note" @click="deleteNote(note.id)">
            <Trash2 class="size-3.5" aria-hidden="true" />
            <span class="sr-only">Delete note</span>
          </button>
        </div>

        <div class="grid gap-1 rounded-[3px] border border-rule p-2">
          <template v-if="note.state === 'done'">
            <p class="flex items-center gap-1.5"><Check class="size-3.5 text-sodium" aria-hidden="true" /> Done{{ note.done?.by === "agent" ? " by the agent" : "" }}</p>
            <p v-if="note.done?.what" class="text-muted">{{ note.done.what }}</p>
            <button type="button" class="flex h-7 items-center justify-center gap-1 rounded-[3px] border border-rule bg-raised hover:bg-hover" @click="toggleDone">
              <RotateCcw class="size-3.5" aria-hidden="true" /> Reopen
            </button>
          </template>
          <template v-else>
            <input v-model="doneWhat" class="h-7 rounded-[3px] border border-rule bg-sunken px-2 focus:border-sodium focus:outline-none" placeholder="What was done (optional)" />
            <button type="button" class="flex h-7 items-center justify-center gap-1 rounded-[3px] border border-rule bg-raised hover:bg-hover" @click="toggleDone">
              <Check class="size-3.5" aria-hidden="true" /> Mark Done
            </button>
          </template>
        </div>

        <div class="mt-1 flex items-center gap-1">
          <h3 class="flex-1 text-faint">Marks</h3>
          <button v-if="marks.length" type="button" class="flex h-6 items-center gap-1 rounded-[3px] px-1.5 text-muted hover:bg-hover hover:text-ink" title="Select every mark of this note, to move or turn them together" @click="selectMarks(marks)">
            <MousePointer2 class="size-3.5" aria-hidden="true" /> Select All
          </button>
          <button v-if="pickedMarks.length" type="button" class="flex h-6 items-center gap-1 rounded-[3px] px-1.5 text-muted hover:bg-hover hover:text-danger" title="Delete the selected marks" @click="deleteMarks(pickedMarks)">
            <Trash2 class="size-3.5" aria-hidden="true" /> Delete
          </button>
        </div>
        <p v-if="!marks.length" class="text-muted">None yet: pick a tool below and draw.</p>
        <ul v-else class="grid grid-cols-[minmax(0,1fr)]" role="listbox" aria-multiselectable="true" aria-label="Marks">
          <li v-for="id in marks" :key="id" class="group">
            <div
              role="option"
              :aria-selected="picked.has(id)"
              class="flex h-6 cursor-default items-center gap-2 rounded-[3px] px-1"
              :class="picked.has(id) ? 'bg-raised text-sodium' : 'hover:bg-hover'"
              title="Click to select (Ctrl adds); move and turn it with the gizmo, its points with Edit Spline in Modify"
              @click="pick(id, $event)"
            >
              <span class="w-14 shrink-0">{{ shapeOf(id) ? MARK_LABELS[shapeOf(id)!.kind] : "" }}</span>
              <span class="min-w-0 flex-1 truncate text-muted">{{ markSummary(id) }}</span>
              <button
                v-if="shapeOf(id)?.kind !== 'pin'"
                type="button"
                class="grid size-5 place-items-center rounded-[3px] text-faint opacity-0 group-hover:opacity-100 hover:text-ink focus:opacity-100"
                title="A copy as a Line in the scene, on the current layer (the note keeps its own)"
                @click.stop="markToScene(id)"
              >
                <Box class="size-3.5" aria-hidden="true" />
                <span class="sr-only">To the scene</span>
              </button>
            </div>
            <input
              v-if="shapeOf(id)?.kind === 'pin'"
              :value="shapeOf(id)?.text ?? ''"
              class="mb-1 ml-16 h-6 w-[calc(100%-4rem)] rounded-[3px] border border-rule bg-sunken px-2 focus:border-sodium focus:outline-none"
              placeholder="Text (optional)"
              @change="setMarkText(id, ($event.target as HTMLInputElement).value)"
            />
          </li>
        </ul>
      </div>
    </section>

    <section>
      <button type="button" class="flex h-8 w-full items-center gap-1.5 px-3 font-semibold hover:bg-raised" :aria-expanded="open.draw" @click="open.draw = !open.draw">
        <ChevronDown class="size-3.5 text-muted transition-transform" :class="open.draw ? '' : '-rotate-90'" aria-hidden="true" />
        Draw
      </button>
      <div v-if="open.draw" class="grid grid-cols-[minmax(0,1fr)] gap-2 px-3 pb-4">
        <div class="grid grid-cols-3 gap-1">
          <button
            v-for="t in TOOLS"
            :key="t.kind"
            type="button"
            class="flex h-12 flex-col items-center justify-center gap-0.5 rounded-[3px] border"
            :class="noteTool === t.kind ? 'border-sodium bg-sodium/90 font-semibold text-sunken' : 'border-rule bg-raised hover:bg-hover'"
            :aria-pressed="noteTool === t.kind"
            :title="t.hint"
            @click="useTool(t.kind)"
          >
            <component :is="t.icon" class="size-4" aria-hidden="true" />
            {{ MARK_LABELS[t.kind] }}
          </button>
        </div>
        <p v-if="noteTool" class="text-muted">{{ toolHint }}. {{ note ? `Into ${note.name}.` : "A new note starts with it." }} Esc stops.</p>
        <button v-if="noteTool === 'line'" type="button" class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover" title="End the line (Enter)" @click="finishLine()">Finish Line</button>

        <div class="flex items-center gap-1">
          <h3 class="flex-1 text-faint">Plane</h3>
          <button
            type="button"
            class="h-6 rounded-[3px] border px-2"
            :class="placingPlane ? 'border-sodium bg-sodium/90 font-semibold text-sunken' : 'border-rule bg-raised hover:bg-hover'"
            :aria-pressed="placingPlane"
            title="Click a surface to put the note plane there, facing out of it (Max's Select and Place): it stays, selected, so the gizmo moves it (W) and turns it (E); marks are drawn on it with Plane: Grid. Esc cancels"
            @click="
              noteTool = null;
              placingPlane = !placingPlane;
            "
          >
            Place Plane
          </button>
        </div>
        <p v-if="placingPlane" class="text-muted">Click a surface for the note plane. Esc cancels.</p>
        <div class="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Plane">
          <button
            v-for="p in SOURCES"
            :key="p.id"
            type="button"
            role="radio"
            class="h-7 rounded-[3px] border"
            :class="notePlaneSource === p.id ? 'border-sodium text-sodium' : 'border-rule bg-raised hover:bg-hover'"
            :aria-checked="notePlaneSource === p.id"
            :title="p.hint"
            @click="notePlaneSource = p.id"
          >
            {{ p.label }}
          </button>
        </div>
        <div class="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Points">
          <button
            type="button"
            role="radio"
            class="h-7 rounded-[3px] border"
            :class="notePlacement === 'plane' ? 'border-sodium text-sodium' : 'border-rule bg-raised hover:bg-hover'"
            :aria-checked="notePlacement === 'plane'"
            title="Every point on the plane"
            @click="notePlacement = 'plane'"
          >
            On the plane
          </button>
          <button
            type="button"
            role="radio"
            class="h-7 rounded-[3px] border"
            :class="notePlacement === 'surface' ? 'border-sodium text-sodium' : 'border-rule bg-raised hover:bg-hover'"
            :aria-checked="notePlacement === 'surface'"
            title="Every point onto the surface under the pointer"
            @click="notePlacement = 'surface'"
          >
            On the surface
          </button>
        </div>
        <label class="flex items-center gap-1.5 text-muted">
          <input v-model="showNotePlane" type="checkbox" class="accent-sodium" />
          Show the plane (under the pointer, and a selected mark's)
        </label>
        <div class="flex flex-wrap gap-1">
          <button type="button" class="h-7 flex-1 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" title="The selected Grid helper becomes the plane every view builds on" @click="actions.run('grid.activate')">Activate Grid</button>
          <button type="button" class="h-7 flex-1 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" title="Back to the home grid" @click="actions.run('grid.home')">Home Grid</button>
        </div>
        <button
          type="button"
          class="h-7 rounded-[3px] border hover:bg-hover"
          :class="selectionFilter === 'notes' ? 'border-sodium text-sodium' : 'border-rule bg-raised'"
          :aria-pressed="selectionFilter === 'notes'"
          title="Clicks in the views pick note marks only (the toolbar's selection filter), or everything else again"
          @click="pickNotes(selectionFilter !== 'notes')"
        >
          {{ selectionFilter === "notes" ? "Picking Notes (back to All)" : "Pick Notes in the Views" }}
        </button>
        <button
          type="button"
          class="h-7 rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:text-faint disabled:hover:bg-raised"
          :disabled="!shapesSelected"
          title="Copies of the selected shapes' lines into the note (the shapes stay in the scene)"
          @click="shapesToNote(selectedItems.map((i) => i.id))"
        >
          Selected Shapes to Note
        </button>
      </div>
    </section>
  </div>
</template>
