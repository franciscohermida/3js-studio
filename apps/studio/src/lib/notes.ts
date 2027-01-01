// Notes: what a person draws on the scene for an agent to read and act on (the
// record is @3js-studio/scene's notes.ts). A note is a name, a description, a state and its marks; the marks are
// ordinary objects of the scene on the Notes layer: a stroke, line, arrow, measure or region is a Line, a pin a Point
// helper with optional text. So every tool works on them as on any object (select one or several, the gizmo, Edit
// Spline at Vertex, snaps, undo), while the Notes layer keeps them apart from the model: never rendered, exported or
// cooked, and picked only through the Notes selection filter.
//
// A mark's pivot is the plane it was drawn on (its local XY, Max's; the node's +Y in three's axes is the plane's
// normal), as a Line drawn on an active grid has in Max. A mark drawn on an object is linked to it, so it moves with it.
//
// This module holds the Notes tab's state, the note edits, the tools that draw marks, and what is drawn over the
// views: each mark again, thick in its note's colour and faint where something hides it, with its text, lengths and
// arrowheads, and the plane a drawing lands on.
import { MAX_TO_THREE, nodeWorld, objectSpace } from "@3js-studio/cook";
import { type Id, metresPerUnit, newId, NOTE_COLOURS, type NoteMarkKind, type NoteRecord, NOTES_LAYER, noteColour, type SceneNode, type SceneObject, type Vec3 } from "@3js-studio/scene";
import { LAYER, type PointerTool, type ToolHit } from "@3js-studio/viewport";
import { useLocalStorage } from "@vueuse/core";
import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/webgpu/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { Line2NodeMaterial, SpriteNodeMaterial } from "three/webgpu";
import { ref, shallowRef, watch } from "vue";

import { currentTime } from "./animation.ts";
import { keyTaken } from "./popups.ts";
import { snapPoint } from "./snaps.ts";
import { actions, docVersion, model, nodeIdOf, onToolChange, sceneView, selected, selection, selectionFilter, viewports, viewShows, world } from "./studio.ts";

// ─── State ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether the views draw notes at all: the layer as a whole, on or off (kept with the tab, not the scene). */
export const notesShown = useLocalStorage("3js-studio:notes-shown", true);
/** Whether done notes are drawn (faded) too, or only open ones. */
export const doneShown = useLocalStorage("3js-studio:notes-done-shown", true);
/** The note the Notes tab has open: its marks drawn brighter, new marks going to it. */
export const selectedNote = ref<Id | null>(null);
/** The mark tool in use, or none. */
export const noteTool = ref<NoteMarkKind | null>(null);
/** Where a drawing's points go: on its plane, or each onto the surface under the pointer. */
export const notePlacement = useLocalStorage<"plane" | "surface">("3js-studio:note-placement", "plane");
/**
 * The plane a drawing lies on: AutoGrid's (the surface pressed, as Max's AutoGrid; the grid over empty space), the
 * grid's (the active grid, or the view's home grid), or one facing the view through the point pressed.
 */
export const notePlaneSource = useLocalStorage<"auto" | "grid" | "view">("3js-studio:note-plane-source", "auto");
/** Whether the plane a drawing lands on is shown under the pointer, and a selected mark's plane. */
export const showNotePlane = useLocalStorage("3js-studio:note-plane-shown", true);
/** What a tool is drawing, before it is a mark: its points in the world, and the plane it lies on. */
const draft = shallowRef<{ kind: NoteMarkKind; points: THREE.Vector3[]; closed?: boolean } | null>(null);
/** The plane shown under the pointer or under the drawing. */
const previewPlane = shallowRef<{ origin: THREE.Vector3; normal: THREE.Vector3; size: number } | null>(null);

const nowIso = () => new Date().toISOString();

export const MARK_LABELS: Record<NoteMarkKind, string> = { pin: "Pin", stroke: "Draw", line: "Line", arrow: "Arrow", measure: "Measure", region: "Region" };
export const markLabel = (kind: NoteMarkKind) => MARK_LABELS[kind];

/** The scene's notes, oldest first. */
export function notesList(): NoteRecord[] {
  void docVersion.value;
  return Object.values(model.doc.notes ?? {}).sort((a, b) => String(a.created ?? "").localeCompare(String(b.created ?? "")));
}
export const noteOf = (id: Id | null | undefined): NoteRecord | undefined => (id ? model.doc.notes?.[id] : undefined);

/** Every note's marks, by note, in the order they were made: one pass over the nodes, kept until the document changes. */
let marksIndex: { version: number; doc: unknown; byNote: Map<Id, Id[]> } | null = null;
function marksByNote(): Map<Id, Id[]> {
  const version = docVersion.value;
  if (marksIndex && marksIndex.version === version && marksIndex.doc === model.doc) return marksIndex.byNote;
  const byNote = new Map<Id, Id[]>();
  for (const n of Object.values(model.doc.nodes)) if (n.note) (byNote.get(n.note.id) ?? byNote.set(n.note.id, []).get(n.note.id)!).push(n.id);
  marksIndex = { version, doc: model.doc, byNote };
  return byNote;
}
/** A note's marks: the nodes on the Notes layer that name it, in the order they were made. */
export function marksOf(id: Id): Id[] {
  return [...(marksByNote().get(id) ?? [])];
}

// ─── Marks as points in the world ────────────────────────────────────────────────────────────────────────────────

/** A mark as the overlay and the agents read it: its kind, its points in the world (three's axes), its text. */
export interface MarkShape {
  id: Id;
  note: Id;
  kind: NoteMarkKind;
  text?: string;
  points: THREE.Vector3[];
  closed: boolean;
  /** Every spline of a Line mark (one unless Attach added more), as its stack leaves it. */
  splines?: { closed: boolean; points: THREE.Vector3[] }[];
  /** The object it is linked to (drawn on), if any. */
  on?: Id;
}

/** The curve a Line mark draws in the views (its interpolated steps, in the world), as pairs; null when not drawn now. */
function drawnPairs(id: Id): THREE.Vector3[] | null {
  const out: THREE.Vector3[] = [];
  for (const part of sceneView.partsOf(id)) {
    const line = part as THREE.LineSegments;
    if (!(line as { isLineSegments?: boolean }).isLineSegments && !(line as { isLine?: boolean }).isLine) continue;
    const position = line.geometry?.getAttribute("position");
    if (!position?.count) continue;
    line.updateWorldMatrix(true, false);
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k < position.count; k++) pts.push(new THREE.Vector3().fromBufferAttribute(position, k).applyMatrix4(line.matrixWorld));
    if ((line as { isLineSegments?: boolean }).isLineSegments) out.push(...pts);
    else for (let k = 1; k < pts.length; k++) out.push(pts[k - 1]!, pts[k]!);
  }
  return out.length ? out : null;
}

/** A mark's points from the document, so a mark not drawn now (hidden) reads as well as one shown. */
export function markShape(id: Id): MarkShape | null {
  const doc = model.doc;
  const node = doc.nodes[id];
  if (!node?.note) return null;
  const object = node.object ? doc.objects[node.object] : undefined;
  const on = node.parent && !doc.nodes[node.parent]?.note ? node.parent : undefined;
  const base = { id, note: node.note.id, kind: node.note.kind, ...(node.note.text && { text: node.note.text }), ...(on && { on }) };
  if (object?.base.kind === "spline") {
    const space = objectSpace(doc, id);
    // As its stack leaves it (an Edit Spline moving its points, an Attach adding a spline), else its own knots.
    const evaluated = sceneView.stackOf(object.id)?.shape() ?? object.base.shape;
    const splines = evaluated.splines.map((sp) => ({ closed: sp.closed, points: sp.knots.map((k) => new THREE.Vector3(...k.point).applyMatrix4(space)) }));
    return { ...base, points: splines[0]?.points ?? [], closed: !!splines[0]?.closed, splines };
  }
  return { ...base, points: [new THREE.Vector3().setFromMatrixPosition(nodeWorld(doc, id))], closed: false };
}

/** A path's length, in millimetres. */
export function lengthMm(points: THREE.Vector3[]): number {
  let length = 0;
  for (let k = 1; k < points.length; k++) length += points[k]!.distanceTo(points[k - 1]!);
  return length * metresPerUnit(model.doc) * 1000;
}
const lengthText = (mm: number) => (mm >= 1000 ? `${(mm / 1000).toFixed(3)} m` : `${mm.toFixed(1)} mm`);

// ─── Edits ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where the active view looks from: kept on a note, to look at it again and for an agent to see it as drawn. */
function viewCamera(): NoteRecord["camera"] {
  const v = viewports.value;
  if (!v) return undefined;
  const view = v.activeView;
  const camera = view.camera;
  return {
    position: camera.position.toArray() as Vec3,
    target: view.target.toArray() as Vec3,
    fov: view.fov,
    ...(view.kind !== "perspective" && { ortho: true, height: view.height }),
    up: new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).toArray() as Vec3,
    view: view.snapshot() as unknown as Record<string, unknown>,
  };
}

/** A mark to make: its kind, its points in the world (three's axes), the plane it lies on, and what it is drawn on. */
export interface MarkInput {
  kind: NoteMarkKind;
  points: THREE.Vector3[];
  closed?: boolean;
  text?: string;
  /** The plane it was drawn on: its pivot. Left out: the plane its points lie on, else facing up. */
  normal?: THREE.Vector3;
  /** The object it was drawn on: linked to it, so it follows it. */
  on?: Id;
}

/**
 * A new note, open; returns its id. The person's is selected and keeps the view it was drawn from; an agent's
 * (`select: false, view: false`) leaves the person's note open. Its colour is fixed when it is made.
 */
export function addNote(fields: Partial<Pick<NoteRecord, "name" | "description" | "author" | "color">> & { marks?: MarkInput[] } = {}, { select = true, view = true, merge }: { select?: boolean; view?: boolean; merge?: string } = {}): Id {
  const id = newId();
  const all = Object.values(model.doc.notes ?? {});
  const used = new Set(all.map((n) => n.name));
  let n = all.length + 1;
  while (used.has(`Note ${n}`)) n++;
  const camera = view ? viewCamera() : undefined;
  const note: NoteRecord = {
    id,
    name: fields.name?.trim() || `Note ${n}`,
    ...(fields.description?.trim() && { description: fields.description.trim() }),
    state: "open",
    author: fields.author ?? "user",
    created: nowIso(),
    ...(camera && { camera }),
    color: fields.color ?? NOTE_COLOURS[all.length % NOTE_COLOURS.length]!,
  };
  model.transact(
    fields.marks?.length ? `Note ${markLabel(fields.marks[0]!.kind)}` : "New Note",
    () => {
      model.set(`note:${id}`, note as never);
      for (const m of fields.marks ?? []) makeMark(id, m);
    },
    merge ? { merge } : {},
  );
  if (select) selectedNote.value = id;
  return id;
}

/** Changes a note's name, description, colour or visibility. A colour change recolours its marks' wires too. */
export function updateNote(id: Id, patch: Partial<Pick<NoteRecord, "name" | "description" | "color" | "hidden">>, merge?: string): void {
  const before = noteOf(id);
  if (!before) return;
  const oldName = before.name;
  model.transact(
    "Edit Note",
    () => {
      for (const [key, value] of Object.entries(patch)) model.set(`note:${id}/${key}`, (value === "" && key === "description" ? undefined : value) as never);
      if (patch.color) for (const mark of marksOf(id)) model.set(`node:${mark}/wireColor`, patch.color);
      // Its marks named after it follow a new name ("Note 1 Pin 1" stayed so once the pin's text named the note, and the
      // Scene Explorer listed it under the old one, 2026-12-13). A mark renamed by hand keeps its name.
      const name = patch.name?.trim();
      if (name && name !== oldName)
        for (const node of Object.values(model.doc.nodes))
          if (node.note?.id === id && node.name.startsWith(`${oldName} `)) model.set(`node:${node.id}/name`, `${name}${node.name.slice(oldName.length)}`);
    },
    merge ? { merge } : {},
  );
}

/** Done (with what was done) or open again. */
export function setNoteState(id: Id, state: NoteRecord["state"], by: "user" | "agent" = "user", what?: string): void {
  if (!noteOf(id)) return;
  model.transact(state === "done" ? "Note Done" : "Note Reopened", () => {
    model.set(`note:${id}/state`, state);
    model.set(`note:${id}/done`, state === "done" ? ({ at: nowIso(), by, ...(what?.trim() && { what: what.trim() }) } as never) : undefined);
  });
}

/** Deletes a note and its marks, in one step. */
export function deleteNote(id: Id): void {
  if (!noteOf(id)) return;
  const marks = marksOf(id);
  model.transact("Delete Note", () => {
    for (const mark of marks) deleteNode(mark);
    model.set(`note:${id}`, undefined);
  });
  if (selectedNote.value === id) selectedNote.value = null;
}

/** Deletes every done note and its marks, in one step; how many went. */
export function clearDoneNotes(): number {
  const done = notesList().filter((n) => n.state === "done");
  if (!done.length) return 0;
  model.transact(done.length > 1 ? "Clear Done Notes" : "Delete Note", () => {
    for (const note of done) {
      for (const mark of marksOf(note.id)) deleteNode(mark);
      model.set(`note:${note.id}`, undefined);
    }
  });
  if (done.some((n) => n.id === selectedNote.value)) selectedNote.value = null;
  return done.length;
}

/** Deletes marks (nodes of notes), in one step. */
export function deleteMarks(ids: Id[]): void {
  const marks = ids.filter((id) => model.doc.nodes[id]?.note);
  if (!marks.length) return;
  model.transact(marks.length > 1 ? "Delete Note Marks" : "Delete Note Mark", () => {
    for (const id of marks) deleteNode(id);
  });
}

function deleteNode(id: Id): void {
  const node = model.doc.nodes[id];
  if (!node) return;
  // Marks linked under it go with it; its object goes when nothing else uses it.
  for (const child of Object.values(model.doc.nodes)) if (child.parent === id) deleteNode(child.id);
  model.set(`node:${id}`, undefined);
  if (node.object && !Object.values(model.doc.nodes).some((n) => n.object === node.object)) model.set(`object:${node.object}`, undefined);
}

/** A pin's text. */
export function setMarkText(id: Id, text: string): void {
  const node = model.doc.nodes[id];
  if (!node?.note) return;
  model.set(`node:${id}/note/text`, text.trim() || undefined, { label: "Note Text" });
}

/** The Notes layer: made when the first mark is, never rendered. */
function ensureNotesLayer(): void {
  if (model.doc.layers[NOTES_LAYER]) return;
  model.set(`layer:${NOTES_LAYER}`, { id: NOTES_LAYER, name: "Notes", parent: null, hidden: false, frozen: false, renderable: false } as never);
}

const UP = new THREE.Vector3(0, 1, 0);
/** A frame on a plane: its Y (three's; Max's Z) along the normal, its X as near the world's X as the plane allows (AutoGrid's tripod). */
function planeTurn(normal: THREE.Vector3): THREE.Quaternion {
  const n = normal.clone().normalize();
  const toNormal = new THREE.Quaternion().setFromUnitVectors(UP, n);
  const along = new THREE.Vector3(1, 0, 0).projectOnPlane(n);
  if (along.lengthSq() < 1e-6) along.set(0, 0, 1).projectOnPlane(n);
  along.normalize();
  const x = new THREE.Vector3(1, 0, 0).applyQuaternion(toNormal);
  const twist = new THREE.Quaternion().setFromUnitVectors(x, along);
  return twist.multiply(toNormal);
}

/** The plane a set of points lies on (Newell's normal), or null for a line or a point. */
function planeNormal(points: THREE.Vector3[]): THREE.Vector3 | null {
  const n = new THREE.Vector3();
  for (let k = 0; k < points.length; k++) {
    const a = points[k]!, b = points[(k + 1) % points.length]!;
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n.lengthSq() > 1e-18 ? n.normalize() : null;
}

/** Makes one mark of a note (inside a step): a Line or a Point on the Notes layer, its pivot on its plane. */
function makeMark(noteId: Id, m: MarkInput): Id | null {
  const note = noteOf(noteId);
  if (!note || !m.points.length) return null;
  ensureNotesLayer();
  const index = notesList().findIndex((n) => n.id === noteId);
  const colour = noteColour(note, Math.max(0, index));
  const normal = (m.normal ?? planeNormal(m.points) ?? UP).clone().normalize();
  const origin = m.points[0]!.clone();
  const worldFrame = new THREE.Matrix4().compose(origin, planeTurn(normal), new THREE.Vector3(1, 1, 1));
  // Linked to what it was drawn on: its transform is then its place in that object's frame.
  const parent = m.on && model.doc.nodes[m.on] && !model.doc.nodes[m.on]!.note ? m.on : null;
  const local = parent ? nodeWorld(model.doc, parent).invert().multiply(worldFrame) : worldFrame;
  const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
  local.decompose(position, rotation, scale);
  // The knots in the mark's own object space (Max's, Z up): the frame's inverse, then three's axes to Max's.
  const toObject = worldFrame.clone().multiply(MAX_TO_THREE).invert();
  let base: SceneObject["base"];
  if (m.kind === "pin") {
    // About 28 pixels where the view sees it, at most half a grid square: sized by the grid alone, a pin on a 28 cm
    // radio under a 1 m grid drew a cross 50 cm across, its arms long lines through the whole shot
    // (2026-12-13).
    const v = viewports.value;
    const camera = v?.activeView.camera;
    const near = camera ? camera.getWorldPosition(new THREE.Vector3()).distanceTo(origin) * 0.025 : Infinity;
    const size = v ? Math.max(Math.min(v.gridSpacing * 0.5, near), 1e-4) : 0.01 / metresPerUnit(model.doc);
    base = { kind: "helper", type: "point", params: { size } };
  } else {
    const knots = m.points.map((p) => ({ kind: "corner" as const, point: p.clone().applyMatrix4(toObject).toArray() as [number, number, number] }));
    base = { kind: "spline", label: "Line", shape: { splines: [{ closed: !!m.closed, knots }], steps: 6, optimize: true } };
  }
  const object: SceneObject = { id: newId(), base, modifiers: [] };
  // Counted from the document, not marksOf's index: that is rebuilt after a step, so marks added in one step all
  // came out "Pin 1".
  const count = Object.values(model.doc.nodes).filter((n) => n.note?.id === noteId).length + 1;
  const node: SceneNode = {
    id: newId(),
    name: `${note.name} ${markLabel(m.kind)} ${count}`,
    parent,
    // Under a scaled object, the scale that cancels its scale (a sheared one isn't kept exactly).
    transform: { position: position.toArray() as Vec3, rotation: rotation.toArray() as [number, number, number, number], scale: scale.toArray() as Vec3 },
    object: object.id,
    layer: NOTES_LAYER,
    wireColor: colour,
    note: { id: noteId, kind: m.kind, ...(m.text?.trim() && { text: m.text.trim() }) },
  };
  model.set(`object:${object.id}`, object as never);
  model.set(`node:${node.id}`, node as never);
  return node.id;
}

/** Adds marks to a note, in one step. Returns their ids. */
export function addMarks(noteId: Id, marks: MarkInput[], merge?: string): Id[] {
  const out: Id[] = [];
  model.transact(
    marks.length === 1 ? `Note ${markLabel(marks[0]!.kind)}` : "Note Marks",
    () => {
      for (const m of marks) {
        const id = makeMark(noteId, m);
        if (id) out.push(id);
      }
    },
    merge ? { merge } : {},
  );
  return out;
}

/**
 * A drawn mark into the open note, or a new note made with it: one undo step either way (`merge` lets what follows, a
 * pin's text, join that step). Returns the mark's id and whether its note is new.
 */
function place(mark: MarkInput, merge?: string): { id: Id | null; newNote: boolean } {
  const note = noteOf(selectedNote.value);
  if (note) return { id: addMarks(note.id, [mark], merge)[0] ?? null, newNote: false };
  const id = addNote({ marks: [mark] }, { merge });
  return { id: marksOf(id)[0] ?? null, newNote: true };
}

/** The selection filter before Notes took it, given back when picking notes ends (leaving the tab, or the toggle). */
let filterBefore: typeof selectionFilter.value = "all";
/** Picks notes in the views (the Notes filter), or ends that and gives the filter back. */
export function pickNotes(on: boolean): void {
  if (on === (selectionFilter.value === "notes")) return;
  if (on) {
    filterBefore = selectionFilter.value;
    selectionFilter.value = "notes";
  } else {
    selectionFilter.value = filterBefore;
    // What it can't pick now isn't left selected.
    const marks = selected.value.filter((id) => model.doc.nodes[id]?.note);
    if (marks.length) selection.set(selected.value.filter((id) => !marks.includes(id)));
  }
}
/** Selects marks (switching the selection filter to Notes, so they can be picked and moved). */
export function selectMarks(ids: Id[], add = false): void {
  pickNotes(true);
  selection.set(add ? [...new Set([...selected.value, ...ids])] : ids);
}

/** Whether a node draws a shape (a spline object): what can go into a note. */
export function isShapeNode(id: Id): boolean {
  const node = model.doc.nodes[id];
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  return !node?.note && (object?.base.kind === "spline" || object?.base.kind === "shape");
}

/** Copies of these shapes' lines into the open note (or a new one), each a line mark where it stands. Returns how many. */
export function shapesToNote(ids: Id[]): number {
  const marks: MarkInput[] = [];
  for (const id of ids) {
    if (!isShapeNode(id)) continue;
    const object = model.doc.objects[model.doc.nodes[id]!.object!]!;
    if (object.base.kind !== "spline") continue;
    const space = objectSpace(model.doc, id);
    for (const spline of object.base.shape.splines) {
      const points = spline.knots.map((k) => new THREE.Vector3(...k.point).applyMatrix4(space));
      if (points.length >= 2) marks.push({ kind: "line", points, closed: spline.closed });
    }
  }
  if (!marks.length) return 0;
  const note = noteOf(selectedNote.value);
  if (note) addMarks(note.id, marks);
  else addNote({ marks });
  return marks.length;
}

/** A note's line as an ordinary Line of the scene, on the current layer, where it is. Returns its name. */
export function markToScene(id: Id): string | null {
  const node = model.doc.nodes[id];
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  if (!node?.note || object?.base.kind !== "spline") return null;
  const world = nodeWorld(model.doc, id);
  const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
  world.decompose(position, rotation, scale);
  // As its stack leaves it: what the note shows, its edits baked in.
  const evaluated = sceneView.stackOf(object.id)?.shape();
  const copy: SceneObject = { id: newId(), base: evaluated ? { kind: "spline", label: "Line", shape: structuredClone(evaluated) as never } : structuredClone(object.base), modifiers: [] };
  const name = `${node.name.replace(/\s+\d+$/, "")} Line`;
  model.transact("Note Line to Scene", () => {
    model.set(`object:${copy.id}`, copy as never);
    const nodeId = newId();
    model.set(`node:${nodeId}`, { id: nodeId, name, parent: null, transform: { position: position.toArray(), rotation: rotation.toArray(), scale: scale.toArray() }, object: copy.id, layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : "0", wireColor: "#e0e0e0" } as never);
  });
  return name;
}

/** Looks at a note again: the active view goes where it was drawn from, or frames its marks. */
export function lookAtNote(id: Id): void {
  const v = viewports.value;
  const note = noteOf(id);
  if (!v || !note) return;
  const snapshot = note.camera?.view as Parameters<typeof v.activeView.adopt>[0] | undefined;
  // A view looking through a camera lets go of it first: the note's view must not move the user's camera.
  if (v.activeView.cameraLabel) actions.run("viewport.view.perspective");
  if (snapshot) {
    v.activeView.adopt(snapshot);
    v.requestRender();
    return;
  }
  const points = marksOf(id).flatMap((m) => markShape(m)?.points ?? []);
  if (!points.length) return;
  const sphere = new THREE.Sphere().setFromPoints(points);
  sphere.radius = Math.max(sphere.radius, 0.05 / metresPerUnit(model.doc));
  v.activeView.frame(sphere);
  v.requestRender();
}

// ─── Drawing in the views ────────────────────────────────────────────────────────────────────────────────────────

const overlay = new THREE.Group();
overlay.name = "notes";
/** The notes there are, and apart from them what follows the pointer (the mark being drawn, the plane under it). */
const drawnNotes = new THREE.Group(), drawnDraft = new THREE.Group();
overlay.add(drawnNotes, drawnDraft);

/**
 * Materials kept, one for each look. Made anew with every redraw, each pointer move compiled its shaders again: the
 * picture fell behind the pointer, and points of a stroke were lost.
 */
const lineMaterials = new Map<string, Line2NodeMaterial>();
const spriteMaterials = new Map<THREE.Texture, SpriteNodeMaterial>();
function lineMaterial(colour: string, linewidth: number, opacity: number, depthTest: boolean): Line2NodeMaterial {
  const key = `${colour}|${linewidth}|${opacity}|${depthTest}`;
  let made = lineMaterials.get(key);
  // A colour being picked makes some for every shade it passes.
  if (!made && lineMaterials.size > 200) {
    for (const m of lineMaterials.values()) m.dispose();
    lineMaterials.clear();
  }
  if (!made) lineMaterials.set(key, (made = new Line2NodeMaterial({ color: new THREE.Color(colour), linewidth, worldUnits: false, transparent: true, opacity, depthTest, depthWrite: false })));
  return made;
}
function spriteMaterial(map: THREE.Texture): SpriteNodeMaterial {
  let made = spriteMaterials.get(map);
  if (!made) spriteMaterials.set(map, (made = new SpriteNodeMaterial({ map, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true })));
  return made;
}

const textures = new Map<string, { texture: THREE.CanvasTexture; aspect: number }>();
/** A label as a texture: text on a dark rounded box, edged in the note's colour. */
function textTexture(text: string, colour: string, strong: boolean): { texture: THREE.CanvasTexture; aspect: number } {
  const key = `${text}|${colour}|${strong}`;
  const kept = textures.get(key);
  if (kept) return kept;
  // Every length while a measure is dragged, every name as it is typed: the oldest go once there are many.
  if (textures.size > 160)
    for (const [k, t] of [...textures].slice(0, 80)) {
      if (k.startsWith("dot|")) continue;
      spriteMaterials.get(t.texture)?.dispose();
      spriteMaterials.delete(t.texture);
      t.texture.dispose();
      textures.delete(k);
    }
  const scale = 2;
  const font = `${strong ? 600 : 500} ${13 * scale}px Inter, system-ui, sans-serif`;
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = font;
  const width = Math.ceil(probe.measureText(text).width) + 14 * scale;
  const height = 22 * scale;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "rgba(14, 16, 20, 0.86)";
  ctx.beginPath();
  ctx.roundRect(1, 1, width - 2, height - 2, 5 * scale);
  ctx.fill();
  ctx.strokeStyle = colour;
  ctx.lineWidth = (strong ? 2 : 1.25) * scale;
  ctx.stroke();
  ctx.fillStyle = "#f2f2f2";
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 7 * scale, height / 2 + scale);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const made = { texture, aspect: width / height };
  textures.set(key, made);
  return made;
}

/**
 * A sprite a constant size on screen in every view. Unattenuated sprites keep their size under a perspective camera only
 * (three leaves an orthographic one to world units), so before each view draws it, an orthographic view gives it
 * the world size that matches: the same share of the view's height as a 45° perspective view would.
 */
function screenSized(sprite: THREE.Sprite, w: number, h: number): void {
  sprite.scale.set(w, h, 1);
  sprite.onBeforeRender = (_renderer, _scene, camera) => {
    const ortho = camera as THREE.OrthographicCamera;
    const k = ortho.isOrthographicCamera ? (1.207 * (ortho.top - ortho.bottom)) / ortho.zoom : 1;
    if (sprite.scale.y === h * k) return;
    sprite.scale.set(w * k, h * k, 1);
    sprite.updateMatrixWorld();
  };
}

/** Text at a point, a constant size on screen, over everything. */
function textSprite(text: string, at: THREE.Vector3, colour: string, strong: boolean, above = false): THREE.Sprite {
  const { texture, aspect } = textTexture(text, colour, strong);
  const sprite = new THREE.Sprite(spriteMaterial(texture));
  const h = 0.024;
  screenSized(sprite, h * aspect, h);
  // Its left edge a little right of the point, so the point stays visible.
  sprite.center.set(-0.08, above ? -0.45 : 0.5);
  sprite.position.copy(at);
  sprite.renderOrder = 20;
  return sprite;
}

/** A dot a constant size on screen. */
function dotSprite(at: THREE.Vector3, colour: string, size: number): THREE.Sprite {
  const key = `dot|${colour}`;
  let made = textures.get(key);
  if (!made) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgba(14, 16, 20, 0.9)";
    ctx.beginPath();
    ctx.arc(32, 32, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(32, 32, 21, 0, Math.PI * 2);
    ctx.fill();
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    made = { texture, aspect: 1 };
    textures.set(key, made);
  }
  const sprite = new THREE.Sprite(spriteMaterial(made.texture));
  screenSized(sprite, size, size);
  sprite.position.copy(at);
  sprite.renderOrder = 19;
  return sprite;
}

/** Line pieces (pairs of points), thick, in front; and faint where something hides them. */
function linePieces(points: THREE.Vector3[], colour: string, width: number, opacity = 1): THREE.Object3D[] {
  if (points.length < 2) return [];
  const flat: number[] = [];
  for (const p of points) flat.push(p.x, p.y, p.z);
  const make = (hidden: boolean) => {
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(flat);
    const line = new LineSegments2(geometry, lineMaterial(colour, hidden ? width * 0.7 : width, (hidden ? 0.28 : 1) * opacity, !hidden));
    line.renderOrder = hidden ? 17 : 18;
    return line;
  };
  return [make(false), make(true)];
}

/** A polyline as pairs. */
const chain = (pts: THREE.Vector3[], closed = false) => {
  const out: THREE.Vector3[] = [];
  for (let k = 1; k < pts.length; k++) out.push(pts[k - 1]!, pts[k]!);
  if (closed && pts.length > 2) out.push(pts.at(-1)!, pts[0]!);
  return out;
};

/** An arrow's head: four short barbs back from the tip, two across each other, so it reads from every view. */
function arrowHead(from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3[] {
  const dir = to.clone().sub(from);
  const len = dir.length();
  if (len < 1e-9) return [];
  dir.normalize();
  const helper = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const a = new THREE.Vector3().crossVectors(dir, helper).normalize();
  const b = new THREE.Vector3().crossVectors(dir, a).normalize();
  const h = Math.min(len * 0.22, len);
  const back = to.clone().addScaledVector(dir, -h);
  const out: THREE.Vector3[] = [];
  for (const side of [a, b]) for (const s of [1, -1]) out.push(to, back.clone().addScaledVector(side, s * h * 0.4));
  return out;
}

/** One mark over the views. */
function drawMark(m: { kind: NoteMarkKind; points: THREE.Vector3[]; closed?: boolean; text?: string; pairs?: THREE.Vector3[] | null }, colour: string, strong: boolean, into: THREE.Object3D[]): void {
  const w = strong ? 3.4 : 2.2;
  const pts = m.points;
  // A Line mark as the views draw it (its curve, every spline), with its arrowhead, length or points over it.
  if (m.pairs && m.kind !== "pin") {
    into.push(...linePieces(m.pairs, colour, m.kind === "region" ? w * 0.85 : w));
    if (m.kind === "arrow" && pts.length >= 2) into.push(...linePieces(arrowHead(pts.at(-2)!, pts.at(-1)!), colour, w));
    if (m.kind === "line") for (const p of pts) into.push(dotSprite(p, colour, 0.005));
    if (m.kind === "measure" && pts.length >= 2) into.push(dotSprite(pts[0]!, colour, 0.006), dotSprite(pts.at(-1)!, colour, 0.006), textSprite(lengthText(lengthMm(pts)), pts[0]!.clone().lerp(pts.at(-1)!, 0.5), colour, strong));
    return;
  }
  switch (m.kind) {
    case "pin":
      if (pts[0]) {
        into.push(dotSprite(pts[0], colour, strong ? 0.014 : 0.011));
        if (m.text) into.push(textSprite(m.text, pts[0], colour, strong));
      }
      break;
    case "stroke":
    case "line":
    case "region":
      into.push(...linePieces(chain(pts, m.closed || m.kind === "region"), colour, m.kind === "region" ? w * 0.85 : w));
      if (m.kind === "line") for (const p of pts) into.push(dotSprite(p, colour, 0.005));
      break;
    case "arrow": {
      if (pts.length < 2) break;
      into.push(...linePieces([...chain(pts), ...arrowHead(pts.at(-2)!, pts.at(-1)!)], colour, w));
      break;
    }
    case "measure": {
      if (pts.length < 2) break;
      into.push(...linePieces(chain(pts), colour, w), dotSprite(pts[0]!, colour, 0.006), dotSprite(pts.at(-1)!, colour, 0.006));
      into.push(textSprite(lengthText(lengthMm(pts)), pts[0]!.clone().lerp(pts.at(-1)!, 0.5), colour, strong));
      break;
    }
  }
}

/** The plane a drawing lands on, as a small square of grid lines facing its normal. */
function drawPlane(p: { origin: THREE.Vector3; normal: THREE.Vector3; size: number }, into: THREE.Object3D[]): void {
  const turn = planeTurn(p.normal);
  const x = new THREE.Vector3(1, 0, 0).applyQuaternion(turn);
  const z = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
  const h = p.size / 2;
  const lines: THREE.Vector3[] = [];
  for (let k = -2; k <= 2; k++) {
    const t = (k / 2) * h;
    lines.push(p.origin.clone().addScaledVector(x, t).addScaledVector(z, -h), p.origin.clone().addScaledVector(x, t).addScaledVector(z, h));
    lines.push(p.origin.clone().addScaledVector(z, t).addScaledVector(x, -h), p.origin.clone().addScaledVector(z, t).addScaledVector(x, h));
  }
  into.push(...linePieces(lines, "#9aa3ad", 1.2, 0.55));
  into.push(...linePieces([p.origin, p.origin.clone().addScaledVector(p.normal.clone().normalize(), h * 0.6)], "#5ec8f0", 1.6, 0.8));
}

/** What each group showed before what it shows now: let go one redraw later, as three drops a shader with its last user. */
const replaced = new Map<THREE.Group, THREE.Object3D[]>();
/** Puts parts in a group in place of what it holds. */
function show(group: THREE.Group, parts: THREE.Object3D[]): void {
  // Sprites share one geometry of three's own; lines have each their own.
  for (const old of replaced.get(group) ?? []) if (!(old as THREE.Sprite).isSprite) (old as THREE.Mesh).geometry?.dispose();
  replaced.set(group, [...group.children]);
  group.clear();
  for (const p of parts) {
    p.traverse((o) => o.layers.set(LAYER.overlay));
    group.add(p);
  }
  viewports.value?.requestRender();
}

/** Runs `draw` at the next frame, once however often it is asked. */
const oncePerFrame = (draw: () => void) => {
  let frame = 0;
  return () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };
};
const scheduleNotes = oncePerFrame(() => redrawNotes());
const scheduleDraft = oncePerFrame(() => redrawDraft());

/** Whether a note's marks are drawn now. */
const noteShown = (note: NoteRecord) => notesShown.value && !note.hidden && (note.state !== "done" || doneShown.value || note.id === selectedNote.value);
const fade = (hex: string) => `#${new THREE.Color(hex).lerp(new THREE.Color("#6b7078"), 0.55).getHexString()}`;

/** Draws the notes again (on a change of the notes, the selection, the switches, or the time). */
function redrawNotes(): void {
  const anyMarks = Object.values(model.doc.nodes).some((n) => n.note);
  if (!drawnNotes.children.length && !anyMarks && !Object.keys(model.doc.notes ?? {}).length) return;
  const parts: THREE.Object3D[] = [];
  const picked = new Set(selected.value);
  notesList().forEach((note, index) => {
    if (!noteShown(note)) return;
    const open = note.id === selectedNote.value;
    const colour = noteColour(note, index);
    const done = note.state === "done";
    const shown = done ? fade(colour) : colour;
    // Only marks the views draw now: Hide Selection, Isolate, a hidden or frozen Notes layer hide the overlay too.
    const shapes = marksOf(note.id).filter((id) => sceneView.groupOf(id)?.visible).map(markShape).filter((s): s is MarkShape => !!s);
    for (const s of shapes) drawMark({ ...s, pairs: s.kind === "pin" ? null : drawnPairs(s.id) }, shown, open || picked.has(s.id), parts);
    // The note's name beside its first mark: what the list and an agent call it.
    const first = shapes.find((s) => s.points.length)?.points[0];
    if (first) parts.push(textSprite(`${index + 1}  ${note.name}${done ? "  ✓" : ""}`, first, shown, open, true));
    // A selected mark's plane: its pivot, which the gizmo moves and turns.
    if (showNotePlane.value)
      for (const s of shapes)
        if (picked.has(s.id) && s.kind !== "pin") {
          const world = nodeWorld(model.doc, s.id);
          const normal = new THREE.Vector3(0, 1, 0).transformDirection(world);
          parts.push(...planeParts({ origin: new THREE.Vector3().setFromMatrixPosition(world), normal, size: markSize(s.points) }));
        }
  });
  show(drawnNotes, parts);
}
/** Draws what follows the pointer again: the mark being drawn and the plane it goes on. */
function redrawDraft(): void {
  if (!drawnDraft.children.length && !draft.value && !previewPlane.value) return;
  const parts: THREE.Object3D[] = [];
  const d = draft.value;
  if (d) {
    const note = noteOf(selectedNote.value);
    const index = note ? notesList().findIndex((n) => n.id === note.id) : notesList().length;
    drawMark(d, note ? noteColour(note, index) : NOTE_COLOURS[index % NOTE_COLOURS.length]!, true, parts);
  }
  if (previewPlane.value && showNotePlane.value) drawPlane(previewPlane.value, parts);
  show(drawnDraft, parts);
}
const planeParts = (p: { origin: THREE.Vector3; normal: THREE.Vector3; size: number }) => {
  const out: THREE.Object3D[] = [];
  drawPlane(p, out);
  return out;
};
const markSize = (pts: THREE.Vector3[]) => Math.max(new THREE.Box3().setFromPoints(pts).getSize(new THREE.Vector3()).length(), viewports.value?.gridSpacing ?? 1);

// ─── Tools ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A pixel's size in the world at a point, in the view the pointer is in. `hit.worldPerPixel` is measured where the ray
 * meets the ground grid, which at a grazing angle is far off: the plane's preview grew and shrank with the angle.
 */
function pixelAt(hit: ToolHit, p: THREE.Vector3 | null | undefined): number {
  const at = viewports.value?.layout().find((l) => l.index === hit.view);
  if (!at || !p) return hit.worldPerPixel;
  const camera = at.view.camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
  if (camera.isOrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / Math.max(at.rect.height, 1);
  return (2 * p.distanceTo(camera.position) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / Math.max(at.rect.height, 1);
}
/** A small step off a surface, so a line drawn on it isn't half hidden in it: about a pixel and a half there. */
const lift = (hit: ToolHit, p?: THREE.Vector3 | null) => Math.max(pixelAt(hit, p) * 1.5, 1e-7);
/** The plane's preview: about 70 pixels across, wherever it is. */
const previewSize = (hit: ToolHit, p: THREE.Vector3) => pixelAt(hit, p) * 70;

/** What is under the pointer: a surface's point, normal and node (not a note's own mark), or null. */
function surfaceAt(hit: ToolHit): { point: THREE.Vector3; normal: THREE.Vector3; node?: Id } | null {
  const s = viewports.value?.surfaceAt(hit.event, hit.view);
  if (!s) return null;
  const id = nodeIdOf(s.object);
  const node = id ? model.doc.nodes[id] : undefined;
  return { point: s.point.clone(), normal: s.normal.clone(), ...(node && !node.note && { node: node.id }) };
}

/** The plane a drawing starting at this press lies on, by the plane source, and the object it is on, if any. */
function planeAt(hit: ToolHit): { plane: THREE.Plane; origin: THREE.Vector3; on?: Id } | null {
  const s = surfaceAt(hit);
  const camera = viewports.value?.layout().find((l) => l.index === hit.view)?.view.camera;
  const source = notePlaneSource.value;
  // On the surface, a mark begun on the model lies on the face there, whatever the plane source: a region drawn on a
  // radio's front with Grid chosen came out flat at the height of its first corner, inside the body, and the agent had to
  // guess (2026-12-13).
  if ((source === "auto" || notePlacement.value === "surface") && s) {
    const origin = s.point.clone().addScaledVector(s.normal, lift(hit, s.point));
    return { plane: new THREE.Plane().setFromNormalAndCoplanarPoint(s.normal, origin), origin, on: s.node };
  }
  if (source === "view" && camera) {
    const at = s?.point ?? hit.point;
    if (!at) return null;
    const facing = camera.getWorldDirection(new THREE.Vector3()).negate();
    return { plane: new THREE.Plane().setFromNormalAndCoplanarPoint(facing, at), origin: at.clone(), ...(s?.node && { on: s.node }) };
  }
  // The grid's: the active grid, or the view's home grid (AutoGrid over empty space falls back to it, as Max's does).
  if (!hit.point) return null;
  return { plane: hit.plane.clone(), origin: hit.point.clone() };
}

/** Where the pointer lands for a drawing on `plane`: on the surface under it (Surface placement), else on the plane. */
function pointFor(hit: ToolHit, plane: THREE.Plane, from?: THREE.Vector3): THREE.Vector3 | null {
  if (notePlacement.value === "surface") {
    const s = surfaceAt(hit);
    if (s) return s.point.clone().addScaledVector(s.normal, lift(hit, s.point));
    // Off the model, a mark under way goes on, on a plane through where it began facing the view: an arrow from the
    // handle to the empty space above it ("move it here") drew nothing, its end never found (2026-12-13).
    return from ? hit.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(hit.ray.direction.clone().negate(), from), new THREE.Vector3()) : null;
  }
  const at = hit.ray.intersectPlane(plane, new THREE.Vector3());
  // With snaps on, a point goes to the grid, a vertex or a pivot, kept on the plane (as Create's points do).
  const snapped = at && snapPoint(at);
  return snapped ? plane.projectPoint(snapped, new THREE.Vector3()) : at;
}

/** Fewer points along a freehand stroke, within `tolerance` of it (Ramer–Douglas–Peucker). */
function simplify(points: THREE.Vector3[], tolerance: number): THREE.Vector3[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  const line = new THREE.Line3();
  const closest = new THREE.Vector3();
  while (stack.length) {
    const [a, b] = stack.pop()!;
    line.set(points[a]!, points[b]!);
    let worst = -1, far = tolerance;
    for (let k = a + 1; k < b; k++) {
      const d = line.closestPointToPoint(points[k]!, true, closest).distanceTo(points[k]!);
      if (d > far) [far, worst] = [d, k];
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return points.filter((_, k) => keep[k]);
}

let drawing: { plane: THREE.Plane; origin: THREE.Vector3; on?: Id; points: THREE.Vector3[]; last: { x: number; y: number }; tolerance: number } | null = null;

function screenDistance(hit: ToolHit, p: THREE.Vector3): number {
  const at = viewports.value?.layout().find((l) => l.index === hit.view);
  if (!at) return Infinity;
  const n = p.clone().project(at.view.camera);
  return Math.hypot(((n.x + 1) / 2) * at.rect.width - hit.x, ((1 - n.y) / 2) * at.rect.height - hit.y);
}

/** A region's corners: the rectangle on its plane from one corner to the other, in the plane's own axes. */
function regionCorners(plane: THREE.Plane, a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3[] {
  const turn = planeTurn(plane.normal);
  const x = new THREE.Vector3(1, 0, 0).applyQuaternion(turn);
  const z = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
  const d = b.clone().sub(a);
  const [u, v] = [d.dot(x), d.dot(z)];
  return [a.clone(), a.clone().addScaledVector(x, u), a.clone().addScaledVector(x, u).addScaledVector(z, v), a.clone().addScaledVector(z, v)];
}

/** The plane shown under the pointer before a drawing starts. */
function showPreview(hit: ToolHit | null): void {
  if (!hit || !noteTool.value || drawing) return;
  const p = noteTool.value === "pin" ? null : planeAt(hit);
  previewPlane.value = p ? { origin: p.origin, normal: p.plane.normal.clone(), size: previewSize(hit, p.origin) } : null;
}

const tool: PointerTool = {
  cursor: "crosshair",
  down(hit) {
    if (placingPlane.value) return placePlaneAt(hit);
    const kind = noteTool.value;
    if (!kind) return;
    if (kind === "pin") {
      // On the surface (linked to it) when the points go on the surface or AutoGrid finds one; else on the plane. Made
      // with its text when the text is given (or left blank): one step to undo.
      const s = notePlacement.value === "surface" || notePlaneSource.value === "auto" ? surfaceAt(hit) : null;
      const p = s ? null : planeAt(hit);
      const at = s ? s.point : p ? pointFor(hit, p.plane) : null;
      if (!at) return;
      // Placed now, so it shows while its text is typed and the next click places the next one; the text joins its step.
      const merge = `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const made = place({ kind: "pin", points: [at], normal: s?.normal ?? p?.plane.normal, on: s?.node ?? p?.on }, merge);
      if (!made.id) return;
      const id = made.id;
      const noteId = model.doc.nodes[id]?.note?.id;
      // The first pin of a new note names the note (its name shows beside it); a later pin's text is its own label.
      askText(hit.event, made.newNote ? "What is this note about?" : "Label (optional)", (text) => {
        if (!text) return;
        if (made.newNote && noteId) updateNote(noteId, { name: text }, merge);
        else model.set(`node:${id}/note/text`, text, { label: "Note Text", merge });
      });
      return;
    }
    if (kind === "line") {
      // Each press a point on the plane the first one set; Enter, a double press, a press on the first point or Finish ends it.
      if (!drawing) {
        const p = planeAt(hit);
        if (!p) return;
        drawing = { plane: p.plane, origin: p.origin, on: p.on, points: [], last: { x: hit.x, y: hit.y }, tolerance: pixelAt(hit, p.origin) };
      }
      const at = pointFor(hit, drawing.plane, drawing.points.at(-1));
      if (!at) return;
      const first = drawing.points[0];
      if (first && drawing.points.length > 2 && screenDistance(hit, first) < 8) return finishLine(true);
      const last = drawing.points.at(-1);
      if (last && screenDistance(hit, last) < 4 && drawing.points.length >= 2) return finishLine();
      drawing.points.push(at);
      draft.value = { kind: "line", points: [...drawing.points] };
      return;
    }
    const p = planeAt(hit);
    if (!p) return;
    const start = pointFor(hit, p.plane);
    if (!start) return;
    drawing = { plane: p.plane, origin: start, on: p.on, points: [start], last: { x: hit.x, y: hit.y }, tolerance: pixelAt(hit, start) };
    previewPlane.value = { origin: start, normal: p.plane.normal.clone(), size: previewSize(hit, start) };
    draft.value = { kind, points: [start, start.clone()] };
  },
  move(hit, pressed) {
    if (placingPlane.value) {
      // Where the plane will go, under the pointer.
      const s = surfaceAt(hit);
      const origin = s?.point ?? hit.point;
      previewPlane.value = origin ? { origin, normal: (s?.normal ?? hit.plane.normal).clone(), size: pixelAt(hit, origin) * 200 } : null;
      return;
    }
    const kind = noteTool.value;
    if (!kind) return;
    if (!drawing) return showPreview(hit);
    if (kind === "line") {
      const at = pointFor(hit, drawing.plane, drawing.points.at(-1) ?? drawing.origin);
      if (at) draft.value = { kind: "line", points: [...drawing.points, at] };
      return;
    }
    if (!pressed) return;
    const at = kind === "region" ? hit.ray.intersectPlane(drawing.plane, new THREE.Vector3()) : pointFor(hit, drawing.plane, drawing.origin);
    if (!at) return;
    if (kind === "stroke") {
      // A point every few pixels: smooth enough to read, simplified on release. A quick stroke crosses many of them
      // between two frames; the browser hands those over with the event.
      const between = (hit.event.getCoalescedEvents?.() ?? []).slice(0, -1);
      const before = drawing.points.length;
      for (const e of [...between, null]) {
        const h = e ? viewports.value?.hitAt(e, hit.view) : hit;
        if (!h || Math.hypot(h.x - drawing.last.x, h.y - drawing.last.y) < 3) continue;
        const p = e ? pointFor(h, drawing.plane, drawing.origin) : at;
        if (!p) continue;
        drawing.points.push(p);
        drawing.last = { x: h.x, y: h.y };
      }
      if (drawing.points.length > before) draft.value = { kind, points: [...drawing.points] };
      return;
    }
    draft.value = kind === "region" ? { kind, points: regionCorners(drawing.plane, drawing.points[0]!, at), closed: true } : { kind, points: [drawing.points[0]!, at] };
  },
  up() {
    const kind = noteTool.value;
    if (!kind || !drawing || kind === "line" || kind === "pin") return;
    const d = draft.value;
    const was = drawing;
    drawing = null;
    draft.value = null;
    previewPlane.value = null;
    // Too small to mean anything: a click, not a drag. By the point farthest from the first, as a loop ends where it began.
    if (!d || d.points.length < 2) return;
    if (d.points.every((p) => p.distanceTo(d.points[0]!) < was.tolerance * 3)) return;
    const points = kind === "stroke" ? simplify(d.points, was.tolerance) : d.points;
    place({ kind, points, closed: d.closed, normal: was.plane.normal, on: was.on });
  },
  // A right click or Esc: a Line in progress is kept, as Max ends one (two points or more); otherwise the tool stops.
  cancel() {
    if (placingPlane.value) {
      placingPlane.value = false;
      previewPlane.value = null;
      return;
    }
    if (noteTool.value === "line" && drawing && drawing.points.length >= 2) return finishLine();
    const busy = !!drawing;
    drawing = null;
    draft.value = null;
    previewPlane.value = null;
    if (!busy) noteTool.value = null;
  },
};

/** Place Plane is armed: the next click puts the note plane on the surface there. */
export const placingPlane = ref(false);
const NOTE_PLANE = "Note Plane";

/**
 * Max's Select and Place for the plane notes are drawn on: a Grid helper ("Note Plane", on the Notes layer) put on the
 * surface clicked (else where the pointer meets the grid), facing out of it, about 200 pixels across, made the active
 * grid, the Plane set to Grid, and selected with Move, so the gizmo moves it and E turns it. One step to undo.
 */
function placePlaneAt(hit: ToolHit): void {
  const s = surfaceAt(hit);
  const origin = s?.point ?? hit.point;
  if (!origin) return;
  const normal = s?.normal ?? hit.plane.normal;
  const size = pixelAt(hit, origin) * 200;
  const turn = planeTurn(normal);
  const existing = Object.values(model.doc.nodes).find((n) => n.name === NOTE_PLANE && !n.note && n.object && model.doc.objects[n.object]?.base.kind === "helper");
  let id = existing?.id;
  model.transact("Place Note Plane", () => {
    ensureNotesLayer();
    const params = { length: size, width: size, spacing: size / 10 };
    if (existing) {
      model.set(`node:${existing.id}/parent`, null);
      model.set(`node:${existing.id}/transform`, { position: origin.toArray(), rotation: turn.toArray(), scale: [1, 1, 1] } as never);
      model.set(`object:${existing.object}/base/params`, params as never);
    } else {
      const object: SceneObject = { id: newId(), base: { kind: "helper", type: "grid", params }, modifiers: [] };
      id = newId();
      model.set(`object:${object.id}`, object as never);
      model.set(`node:${id}`, { id, name: NOTE_PLANE, parent: null, transform: { position: origin.toArray(), rotation: turn.toArray(), scale: [1, 1, 1] }, object: object.id, layer: NOTES_LAYER, wireColor: "#9aa3ad" } as never);
    }
    model.set("scene/activeGrid", id);
  });
  notePlaneSource.value = "grid";
  placingPlane.value = false;
  noteTool.value = null;
  pickNotes(false);
  if (id) selection.set([id]);
  actions.run("tool.move");
}

/** Ends a line being drawn, keeping it when it has two points or more. */
export function finishLine(closed = false): void {
  const d = drawing;
  drawing = null;
  draft.value = null;
  previewPlane.value = null;
  if (!d || d.points.length < 2) return;
  place({ kind: "line", points: d.points, closed, normal: d.plane.normal, on: d.on });
}

/** The text field open now, if any: a new pin's commits it first, so one click keeps the text and places the next pin. */
let asking: { finish: (keep: boolean) => void } | null = null;
/** A text field beside a pin just placed: Enter or a click elsewhere keeps what was typed, Esc leaves it blank. */
function askText(event: PointerEvent, placeholder: string, then: (text: string) => void): void {
  asking?.finish(true);
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  input.className = "fixed z-50 h-7 w-56 rounded-[3px] border border-rule bg-panel px-2 text-ink shadow-lg outline-none";
  input.style.left = `${event.clientX + 12}px`;
  input.style.top = `${event.clientY - 14}px`;
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return;
    done = true;
    if (asking?.finish === finish) asking = null;
    const text = keep ? input.value.trim() : "";
    input.remove();
    then(text);
  };
  asking = { finish };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  document.body.append(input);
  requestAnimationFrame(() => input.focus());
}

function onKey(event: KeyboardEvent) {
  if (!noteTool.value && !placingPlane.value) return;
  const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName));
  // An open menu's or dialog's keys are its own, and a floating window's Escape closes it: the tool stays.
  if (typing || keyTaken(event)) return;
  if (event.key === "Enter" && noteTool.value === "line") {
    event.preventDefault();
    finishLine();
  } else if (event.key === "Escape") {
    event.preventDefault();
    tool.cancel?.();
  }
}

let started = false;
/**
 * Starts drawing notes in the views and following the tools (from the views' component, once the studio has loaded:
 * this module and studio.ts import each other through the agent tools).
 */
export function initNotes(): void {
  if (started) return;
  started = true;
  world.add(overlay);
  // A note's marks drawn by the views only while its note shows (the layer's switch, Hide, done ones off).
  viewShows.node = (node) => {
    if (!node.note) return true;
    const note = noteOf(node.note.id);
    return !!note && noteShown(note);
  };
  // Once a frame at most: a gizmo drag or a stroke changes the document or the draft on every pointer move.
  watch([docVersion, selectedNote, notesShown, doneShown, showNotePlane, selected, viewports, currentTime], scheduleNotes, { immediate: true });
  watch([draft, previewPlane, showNotePlane, viewports], scheduleDraft, { immediate: true });
  // The views draw the marks again when what shows them changes: the layer's switches, a note hidden or done.
  const showing = () => `${notesShown.value}|${doneShown.value}|${selectedNote.value}|${Object.values(model.doc.notes ?? {}).map((n) => `${n.id}:${n.hidden ? 1 : 0}${n.state}`).join(",")}`;
  watch(showing, () => sceneView.redraw(Object.values(model.doc.nodes).filter((n) => n.note).map((n) => n.id)));
  // A mark picked in the views opens its note, so the tab shows it and new marks go to it.
  watch(selected, (ids) => {
    const notes = new Set(ids.map((id) => model.doc.nodes[id]?.note?.id).filter((n): n is Id => !!n));
    if (notes.size === 1) selectedNote.value = [...notes][0]!;
  });
  watchTool();
  // Select, Move, Rotate or Scale (Q, W, E, R) takes the pointer back.
  onToolChange(() => (noteTool.value = null));
  actions.register("notes.toggle", () => (notesShown.value = !notesShown.value));
}

/** The mark tool on or off: it takes the pointer over everything else while on. */
const watchTool = () =>
  watch([() => noteTool.value ?? (placingPlane.value ? "plane" : null), viewports], ([kind, v], [, before]) => {
    before?.removeTool(tool);
    v?.removeTool(tool);
    if (drawing && noteTool.value !== "line") finishLine();
    previewPlane.value = null;
    if (kind && v) {
      v.pushTool(tool);
      notesShown.value = true;
      window.addEventListener("keydown", onKey, true);
    } else window.removeEventListener("keydown", onKey, true);
  });

// ─── Drawn into an agent's image ─────────────────────────────────────────────────────────────────────────────────

/**
 * Notes drawn over an image an agent asked for (`look`'s `notes`, the `note` tool's picture), in the image's own
 * camera: each mark in its note's colour, its name at its first mark. `ids` the notes to draw; all shown when left out.
 */
export function drawNotesOnCanvas(ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, camera: THREE.Camera, width: number, height: number, ids?: Id[], asked = false): number {
  camera.updateMatrixWorld(true);
  const inverse = camera.matrixWorldInverse;
  const px = (p: THREE.Vector3): [number, number] | null => {
    if (p.clone().applyMatrix4(inverse).z >= 0) return null;
    const n = p.clone().project(camera);
    return [((n.x + 1) / 2) * width, ((1 - n.y) / 2) * height];
  };
  const line = (pts: THREE.Vector3[], closed = false) => {
    const xy = pts.map(px);
    ctx.beginPath();
    let pen = false;
    for (const q of xy) {
      if (!q) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(q[0], q[1]);
      else ctx.moveTo(q[0], q[1]);
      pen = true;
    }
    if (closed && xy[0] && xy.at(-1)) ctx.lineTo(xy[0][0], xy[0][1]);
    ctx.stroke();
  };
  const tag = (text: string, at: THREE.Vector3, colour: string, dy = 0) => {
    const p = px(at);
    if (!p) return;
    const q: [number, number] = [p[0], p[1] + dy];
    ctx.font = "600 13px sans-serif";
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = "rgba(14,16,20,0.86)";
    ctx.fillRect(q[0] + 6, q[1] - 10, w, 20);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(q[0] + 6, q[1] - 10, w, 20);
    ctx.fillStyle = "#f2f2f2";
    ctx.fillText(text, q[0] + 11, q[1] + 4);
  };
  const dot = (at: THREE.Vector3, colour: string, r: number) => {
    const q = px(at);
    if (!q) return;
    ctx.fillStyle = "rgba(14,16,20,0.9)";
    ctx.beginPath();
    ctx.arc(q[0], q[1], r + 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(q[0], q[1], r, 0, Math.PI * 2);
    ctx.fill();
  };
  let drawn = 0;
  notesList().forEach((note, index) => {
    // Asked for by an agent, drawn whether or not the views show notes now; hidden ones stay hidden unless named.
    if (ids ? !ids.includes(note.id) : note.hidden || (!asked && !notesShown.value)) return;
    const colour = noteColour(note, index);
    ctx.lineCap = ctx.lineJoin = "round";
    const shapes = marksOf(note.id).map(markShape).filter((s): s is MarkShape => !!s);
    for (const m of shapes) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = 3;
      const pts = m.points;
      switch (m.kind) {
        case "pin":
          if (pts[0]) {
            dot(pts[0], colour, 6);
            if (m.text) tag(m.text, pts[0], colour);
          }
          break;
        case "stroke":
        case "line":
        case "region":
          line(pts, m.closed || m.kind === "region");
          if (m.kind === "line") for (const p of pts) dot(p, colour, 2.5);
          break;
        case "arrow": {
          line(pts);
          const a = pts.length >= 2 ? px(pts.at(-2)!) : null, b = pts.length >= 2 ? px(pts.at(-1)!) : null;
          if (a && b) {
            const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
            ctx.beginPath();
            for (const s of [-1, 1]) {
              ctx.moveTo(b[0], b[1]);
              ctx.lineTo(b[0] - 14 * Math.cos(ang + s * 0.45), b[1] - 14 * Math.sin(ang + s * 0.45));
            }
            ctx.stroke();
          }
          break;
        }
        case "measure":
          if (pts.length < 2) break;
          line(pts);
          dot(pts[0]!, colour, 3);
          dot(pts.at(-1)!, colour, 3);
          tag(lengthText(lengthMm(pts)), pts[0]!.clone().lerp(pts.at(-1)!, 0.5), colour);
          break;
      }
    }
    const first = shapes.find((s) => s.points.length)?.points[0];
    if (first) tag(`${index + 1}  ${note.name}`, first, colour, -24);
    drawn++;
  });
  return drawn;
}
