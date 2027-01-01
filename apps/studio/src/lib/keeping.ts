// What keeping a tab's scene comes down to, apart from the page (files.ts does the reading and writing): which edits its
// note holds, when the next autosave is due, which kept scenes are listed, offered and let go, and what is said when
// one can't be kept. No page and no Vue in it, so Node can run it by itself.
import type { Change, SceneDocument } from "@3js-studio/scene";

/** An edit since the last kept copy: the path it wrote, the value there after it, and the scene's version then. */
export interface Edit {
  path: string;
  value?: unknown;
  v: number;
}

/** Notes edits as they are made; one path written over and over (a drag) is noted once. */
export function noteChanges(edits: Edit[], changes: readonly Pick<Change, "path" | "before" | "after">[], undoing: boolean, v: number): void {
  for (const c of changes) {
    // An undo puts back what was before: noting `after` made a reload delete again what had been brought back.
    const value = undoing ? c.before : c.after;
    const last = edits.at(-1);
    if (last?.path === c.path) Object.assign(last, { value, v });
    else edits.push({ path: c.path, value, v });
  }
}

/**
 * What a scene's edits were made over: an empty scene or its kept copy, from which they make the scene again, or
 * something else (a file just opened, a shared scene just left), from which they don't until a copy is kept.
 */
export type Ground = "empty" | "copy" | "other";

/** How soon after an edit the scene is kept, and at the latest how long after the first edit not kept yet. */
export const KEEP_AFTER_MS = 3000;
export const KEEP_WITHIN_MS = 25_000;
/** How long an autosave stands aside for a drag or a render, whose frames packing the scene would stall. */
export const STAND_ASIDE_MS = 60_000;

/** Milliseconds until the scene should be kept: once the edits pause, or at the latest KEEP_WITHIN_MS after the first. */
export const keepIn = (now: number, first: number, last: number): number => Math.max(0, Math.min(last + KEEP_AFTER_MS, first + KEEP_WITHIN_MS) - now);

/** A kept scene's line, as it is written beside its copy, and with its note of edits. */
export interface SceneLine {
  name?: string;
  /** A host's asset it holds: "host: file". */
  asset?: string;
  savedAt?: number;
  objects?: number;
  /** Materials and maps. */
  materials?: number;
  notes?: number;
  sample?: string[];
  /** Changes no file holds. */
  unsaved?: boolean;
}
/** The line with a note of edits: also what the edits were made over. */
export interface NoteLine extends SceneLine {
  ground?: Ground;
}

const size = (table: object | undefined) => Object.keys(table ?? {}).length;
/** Whether a scene has anything someone made: objects, or materials, maps (and the images in them) and notes before there are any. */
export const holdsWork = (doc: SceneDocument): boolean => holds({ objects: size(doc.nodes), materials: size(doc.materials) + size(doc.maps), notes: size(doc.notes) });
/** The same of a kept one, by its line. */
export const holds = ({ objects = 0, materials = 0, notes = 0 }: SceneLine): boolean => objects + materials + notes > 0;
/** How much it holds, in words: its objects, or what there is before any. */
export function contents({ objects = 0, materials = 0, notes = 0 }: SceneLine): string {
  if (objects || !(materials || notes)) return `${objects} ${objects === 1 ? "object" : "objects"}`;
  if (materials) return `${materials} ${materials === 1 ? "material or map" : "materials and maps"}`;
  return `${notes} ${notes === 1 ? "note" : "notes"}`;
}

/** What is said of a scene in its line: how much it holds, and a few names to tell unsaved scenes apart. */
export function described(doc: SceneDocument, notesLayer: string): { objects: number; materials: number; notes: number; sample: string[] } {
  const nodes = Object.values(doc.nodes);
  const wires = [...Object.values(doc.materials ?? {}), ...Object.values(doc.maps ?? {})];
  const named = nodes.length ? nodes.filter((n) => !n.parent && !n.note && n.layer !== notesLayer) : wires;
  return { objects: nodes.length, materials: wires.length, notes: size(doc.notes), sample: named.slice(0, 4).map((n) => n.name) };
}

/** A kept scene as Recover lists it. */
export interface SessionInfo {
  id: string;
  name: string;
  savedAt: number;
  objects: number;
  /** Materials and maps, and notes: what a scene with no objects yet is worth. */
  materials: number;
  notes: number;
  /** A few of its objects' names, to tell unsaved scenes apart. */
  sample: string[];
  /** A host's asset it holds: "host: file". */
  asset?: string;
  /** Changes no file holds: the only sessions Recover lists. */
  unsaved: boolean;
  /** Open in a tab now (this one or another). */
  live: boolean;
  /** This tab's own. */
  mine: boolean;
}

/** A session's id says when it began. */
export const newSessionId = (now = Date.now()): string => `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const beganAt = (id: string) => {
  const t = parseInt(id.split("-")[0]!, 36);
  return Number.isFinite(t) ? t : 0;
};

/**
 * Every kept scene, newest first, from the lines beside the copies and the notes of edits (a tab closed before its first
 * autosave has only its note). A note later than the copy says how the scene was left; one that can't make its scene
 * again without a copy isn't listed.
 */
export function listed(lines: ReadonlyMap<string, SceneLine>, notes: ReadonlyMap<string, NoteLine>, live: ReadonlySet<string>, mine: string): SessionInfo[] {
  const out: SessionInfo[] = [];
  for (const id of new Set([...lines.keys(), ...notes.keys()])) {
    const line = lines.get(id);
    let note = notes.get(id);
    if (!line && note?.ground && note.ground !== "empty") continue;
    // Made over a scene that was never kept: it says nothing of the copy there.
    if (line && note?.ground === "other") note = undefined;
    const said = note && (!line || (note.savedAt ?? 0) >= (line.savedAt ?? 0)) ? { ...line, ...note } : line!;
    out.push({
      id,
      name: said.name || "Untitled",
      ...(said.asset && { asset: said.asset }),
      savedAt: said.savedAt ?? beganAt(id),
      objects: said.objects ?? 0,
      materials: said.materials ?? 0,
      notes: said.notes ?? 0,
      sample: said.sample ?? [],
      unsaved: said.unsaved ?? true,
      live: live.has(id),
      mine: id === mine,
    });
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

/** What Recover offers: scenes with changes no file holds, in no open tab. */
export const offered = (sessions: readonly SessionInfo[]): SessionInfo[] => sessions.filter((s) => !s.live && !s.mine && s.unsaved && holds(s));

const KEEP_SESSIONS = 12;
/** How long a session no tab holds is kept, whatever it holds. */
export const KEEP_MS = 7 * 86400_000;
/**
 * The sessions to let go: held by no tab and over a week old, unless they are among the 12 most recent Recover offers. Not
 * sooner: a tab the browser put to sleep or hasn't loaded yet after a restore holds no lock and looks closed.
 */
export function letGo(sessions: readonly SessionInfo[], now: number): SessionInfo[] {
  const keep = new Set(offered(sessions).slice(0, KEEP_SESSIONS).map((s) => s.id));
  return sessions.filter((s) => !s.live && !s.mine && !keep.has(s.id) && s.savedAt < now - KEEP_MS);
}

/** What to do when a scene can't be kept. */
export const SAVE_IT = "Save to a file (Ctrl+S).";
/** The same for an agent, which has no save dialog (script.ts puts it in the place of the other in its tools' answers). */
export const AGENT_SAVES = "Take it as a file first (save_scene_file, and write its bytes to disk), then try again: it goes ahead while the scene is as you took it.";
/** A scene that couldn't be kept, for a reason of the studio's own, said as it is, with what to do. */
export class NotKept extends Error {
  readonly instead: string;
  constructor(why: string, instead = SAVE_IT) {
    super(why);
    this.instead = instead;
  }
}
export const NO_STORAGE = "this browser gives the page no storage, as in some private windows";

/** Why a scene couldn't be kept, as the end of a sentence. */
export function whyNotKept(error: unknown): string {
  if (error instanceof NotKept) return error.message;
  const { name, message } = (error ?? {}) as { name?: string; message?: string };
  return name === "QuotaExceededError" ? "the browser's storage is full" : `the browser's storage couldn't be written (${message || String(error)})`;
}
