// Notes: what a person draws on a scene for an agent to read and act on. A note is the unit
// both talk about: a name, an optional description, a state, and its marks, which are objects of the scene on the
// Notes layer (below). Saved in the document, so in the file, the autosave and through a reload; never rendered,
// exported or cooked. One way: a person writes a note, an agent reads it and does the work, and marks it done.
//
// A note's camera is in the document's axes (three.js: y up) and the scene's units, as transforms are; the agent tools
// and the script API give points in Max's axes, as everything else they give.
import type { Id, SceneDocument, Vec3 } from "./document.ts";
import type { Change } from "./paths.ts";

/**
 * A note's marks are ordinary objects of the scene: a stroke, line, arrow, measure or
 * region is a Line; a pin a Point helper, with text when it says something. Each such node carries `note` (`NodeNote`):
 * which note it belongs to, what kind of mark it is, its text. They sit on the Notes layer (`NOTES_LAYER`), which never
 * renders, and are picked only through the Notes selection filter, so they stay apart from the model while every tool
 * (the gizmo, Edit Spline, snaps, undo) works on them as on any object. A mark's pivot is the plane it was drawn on:
 * its local XY, as a Line drawn on an active grid has in Max.
 */
export type NoteMarkKind = "stroke" | "line" | "arrow" | "measure" | "region" | "pin";
export const NOTE_MARK_KINDS: readonly NoteMarkKind[] = ["pin", "stroke", "line", "arrow", "measure", "region"];

/** On a node: the note it is a mark of, the kind of mark, and what a pin says. */
export interface NodeNote {
  id: Id;
  kind: NoteMarkKind;
  text?: string;
}

/** The layer a note's marks live on: never rendered, exported or cooked. */
export const NOTES_LAYER = "notes";

/**
 * Whether a step changed notes and their marks alone (drawn, moved, deleted): nothing the model, a generator, a graph or
 * a renderer reads.
 */
export function changesOnlyNotes(doc: SceneDocument, changes: readonly Change[]): boolean {
  if (!changes.length) return false;
  const marks = new Set<Id>();
  const add = (n: { id?: Id; object?: Id | null; note?: unknown } | null | undefined) => {
    if (!n?.note) return;
    if (n.id) marks.add(n.id);
    if (n.object) marks.add(n.object);
  };
  for (const n of Object.values(doc.nodes)) add(n);
  // A mark just deleted is only in what the change replaced.
  for (const c of changes) if (/^node:[^/]+$/.test(c.path)) add(c.before as never);
  const own = (path: string) => path.startsWith("note:") || path === `layer:${NOTES_LAYER}` || marks.has(/^(?:node|object):([^/]+)/.exec(path)?.[1] ?? "");
  // Something real linked under a mark moves with it.
  return changes.every((c) => own(c.path)) && !Object.values(doc.nodes).some((n) => !n.note && n.parent && marks.has(n.parent));
}

/** What is wrong with a node's `note`, or null. */
export function nodeNoteProblem(n: unknown): string | null {
  if (!n || typeof n !== "object") return "its note is malformed";
  const k = n as Record<string, unknown>;
  if (typeof k.id !== "string" || !k.id) return "its note names no note";
  if (!NOTE_MARK_KINDS.includes(k.kind as NoteMarkKind)) return `its note mark is no kind (${String(k.kind)})`;
  if (k.text !== undefined && typeof k.text !== "string") return "its note text is malformed";
  return null;
}

export interface NoteRecord {
  id: Id;
  /** What it is about, short: the list and agents go by it ("lid gap"). */
  name: string;
  /** The rest, when the name isn't enough. */
  description?: string;
  /** Done once the agent (or the person) has addressed it; kept, not deleted: a scene's notes are its review history. */
  state: "open" | "done";
  author: "user" | "agent";
  /** ISO time it was made. */
  created: string;
  /** When it was marked done, by whom, and what was done (an agent says what it changed). */
  done?: { at: string; by: "user" | "agent"; what?: string };
  /** The view it was drawn from: where to look at it again, and what an agent sees it from. */
  camera?: {
    position: Vec3;
    target: Vec3;
    /** Its horizontal field of view in degrees (a perspective view's). */
    fov: number;
    /** Its up, so a view from straight above keeps its turn. */
    up?: Vec3;
    /** An orthographic view: `height` is how much of the scene it showed, top to bottom; `position` is only its direction. */
    ortho?: boolean;
    height?: number;
    /** The view as the views keep it, to look again exactly. */
    view?: Record<string, unknown>;
  };
  /** Its colour in the views; one of the note palette's when left out. */
  color?: string;
  /** Hidden in the views (the note is kept). */
  hidden?: boolean;
}

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));

/** What is wrong with a note, or null. */
export function noteProblem(n: unknown): string | null {
  if (!n || typeof n !== "object") return "not a note";
  const r = n as Partial<NoteRecord>;
  if (typeof r.id !== "string" || typeof r.name !== "string") return "a note's id or name is missing";
  if (r.state !== "open" && r.state !== "done") return `note ${r.name}'s state is malformed`;
  if (typeof r.created !== "string") return `note ${r.name}'s date is missing`;
  if (r.author !== "user" && r.author !== "agent") return `note ${r.name}'s author is malformed`;
  if (r.color !== undefined && typeof r.color !== "string") return `note ${r.name}'s colour is malformed`;
  if (r.description !== undefined && typeof r.description !== "string") return `note ${r.name}'s description is malformed`;
  const c = r.camera;
  if (c !== undefined && !(c && typeof c === "object" && isVec3(c.position) && isVec3(c.target) && typeof c.fov === "number")) return `note ${r.name}'s view is malformed`;
  return null;
}

/** The colours notes take in turn: bright on the views' dark ground, apart from the selection's and the gizmo's. */
export const NOTE_COLOURS = ["#ff4fa3", "#4fd8ff", "#ffb02e", "#8cff5a", "#b98cff", "#ff6b4f"] as const;

/** A note's colour: its own, else one of the palette's by its place among the notes. */
export function noteColour(note: NoteRecord, index: number): string {
  return note.color ?? NOTE_COLOURS[index % NOTE_COLOURS.length]!;
}
