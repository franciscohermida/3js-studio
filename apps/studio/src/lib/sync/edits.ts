// A shared scene's edits, apart from the page and the server (Node can run this by itself).
//
// The room applies everyone's steps in one order. A tab holds two things: the scene as the room last said it is (`room`),
// and its own steps the room hasn't answered for (`waiting`). What it shows is always the first with the second applied
// over it, in order. So nobody's screen can drift from the room's: an answer, someone else's write or a refusal changes one
// of the two, and what differs on screen follows from them.
//
// A step is what one edit of a person writes: applied whole or refused whole, by itself.
import { peek, RECORD_TABLES, type SceneDocument, write } from "@3js-studio/scene";

import { MAX_DOCUMENT, type Step, type Write } from "./protocol.ts";

/** Lists of ids that people add to at once: an object's modifiers. Their writes carry what the list was (`was`), and are merged. */
const LIST = /^object:[^/]+\/modifiers$/;
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 1000 && v.every((id) => typeof id === "string") && new Set(v).size === v.length;

/** A change as it is sent: with what it was, where that is needed to merge it. */
export function writeOf(path: string, value: unknown, was: unknown): Write {
  return LIST.test(path) && isIds(value) && isIds(was) ? { path, value, was } : { path, value };
}

/**
 * A list of ids changed from `was` to `value` by one person, done to the list as it is `now`: what they took out goes, what they
 * put in joins below the same neighbour (at the end when it was at the end), an order they changed is theirs, and what others
 * did meanwhile stays.
 */
export function mergeIds(now: string[], was: string[], value: string[]): string[] {
  const before = new Set(was);
  const after = new Set(value);
  const left = now.filter((id) => after.has(id) || !before.has(id));
  // The ids both had, in the order the person left them, if they changed it.
  const ordered = value.filter((id) => before.has(id));
  const moved = was.filter((id) => after.has(id)).some((id, k) => id !== ordered[k]);
  const theirs = moved ? ordered.filter((id) => left.includes(id)) : [];
  const out = moved ? left.map((id) => (before.has(id) ? theirs.shift()! : id)) : left;
  value.forEach((id, k) => {
    if (before.has(id) || out.includes(id)) return;
    // The nearest below it that is still there.
    const below = value.slice(0, k).findLast((other) => out.includes(other));
    if (k === value.length - 1) out.push(id);
    else out.splice(below === undefined ? 0 : out.indexOf(below) + 1, 0, id);
  });
  return out;
}

/** What a write comes to in a document, the same in the room and in every tab: the packs named grow, and a list is merged. */
export function resolved(doc: SceneDocument, w: Write): Write {
  if (w.path === "scene/packs" && Array.isArray(w.value)) {
    const packs = [...new Set([...(doc.packs ?? []), ...(w.value as string[])])];
    return packs.length === w.value.length ? w : { path: w.path, value: packs };
  }
  if (w.was === undefined) return w;
  const plain = { path: w.path, value: w.value };
  if (!LIST.test(w.path) || !isIds(w.was) || !isIds(w.value)) return plain;
  const now = peek(doc, w.path);
  return !isIds(now) || same(now, w.was) ? plain : { path: w.path, value: mergeIds(now, w.was, w.value) };
}

/** Whether two values are the same as JSON has them: a key's order doesn't matter, and one left undefined isn't there. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, k) => same(v, (b as unknown[])[k]));
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  for (const k in x) if (!same(x[k], y[k])) return false;
  for (const k in y) if (y[k] !== undefined && x[k] === undefined) return false;
  return true;
}

/** Whether a value comes through JSON as it is. */
function plain(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  if (typeof v !== "object" || v === null) return true;
  return Array.isArray(v) ? v.every((x) => x !== undefined && plain(x)) : Object.values(v).every(plain);
}

/** The kind of record each of the document's tables holds. */
const KINDS = new Map<string, string>(Object.entries(RECORD_TABLES).map(([kind, table]) => [table, kind]));

/** A path by the one name it goes by here: a record can also be written through its table (`scene/layers/<id>`). */
function canonical(path: string): string {
  if (!path.startsWith("scene/")) return path;
  const [, table, id, ...rest] = path.split("/");
  const kind = KINDS.get(table!);
  return kind && id ? [`${kind}:${id}`, ...rest].join("/") : path;
}
/** The record a path is in, or the document's own field: writes to two of them never touch each other. */
function placeOf(path: string): string {
  const parts = canonical(path).split("/");
  return parts[0] === "scene" ? `scene/${parts[1]}` : parts[0]!;
}
const within = (path: string, of: string) => path === of || path.startsWith(`${of}/`);
const crosses = (a: string, b: string) => within(a, b) || within(b, a);

function put(doc: SceneDocument, writes: readonly Write[]): void {
  for (const w of writes)
    try {
      const r = resolved(doc, w);
      write(doc, r.path, r.value as never);
    } catch {
      // What it wrote into has gone.
    }
}

type Animation = SceneDocument["animation"];
const keyedPaths = (animation: Animation | undefined): string[] => Object.values(animation?.tracks ?? {}).map((t) => t.path);
/**
 * What a change to the animation leaves without keys: the paths whose value stays as it is on screen, at the time of who did it, and
 * is theirs to say, as everyone else has it at another.
 */
export function unkeyed(path: string, before: unknown, after: unknown): string[] {
  const at = path.split("/");
  if (at[0] !== "scene" || at[1] !== "animation") return [];
  const tracks = (v: unknown): string[] => {
    if (!v || typeof v !== "object") return [];
    if (at.length === 2) return keyedPaths(v as Animation);
    if (at[2] !== "tracks") return [];
    if (at.length === 3) return keyedPaths({ tracks: v } as Animation);
    return at.length === 4 ? [(v as { path: string }).path] : [];
  };
  const now = new Set(tracks(after));
  return tracks(before).filter((p) => !now.has(p));
}

/** A tab's own step, until the room answers for it. */
export interface Waiting extends Step {
  /** Who numbered it: this page, or one before it whose steps it took over. */
  writer: string;
  /** What Undo calls it ("Move"), for saying which was refused. */
  label: string;
  /** The person's step it is a piece of: a long drag goes up in several. */
  of: string;
  sent: boolean;
  /** It went once: the room may have it, so nothing joins it any more. */
  tried: boolean;
  /** When it was last changed. */
  at: number;
}

/** What the person is told of a step the room refused. */
export type Refused = Pick<Waiting, "label" | "of" | "writer" | "n"> & { reason: string };

export class RoomEdits {
  /** The room's scene as last heard, on its own. */
  room: SceneDocument | null = null;
  /** The number of the last batch in it; null when the room hasn't said. */
  seq: number | null = null;
  waiting: Waiting[] = [];
  /** The number of the last step made here. */
  last = 0;
  /** The step still taking writes, by place. */
  #joined: Joined | null = null;
  /** Steps bigger than any a room takes, found on their way (`take`): never sent. */
  tooBig: Waiting[] = [];
  /** Paths to look at once an edit is over: what they show may not be what the room makes of them. */
  #look: string[] = [];
  readonly writer: string;
  constructor(writer: string) {
    this.writer = writer;
  }

  /** The room's scene, whole: on joining it, or again after a break. */
  start(doc: SceneDocument, seq: number | null): void {
    this.room = structuredClone(doc);
    this.seq = seq;
  }

  /**
   * This tab's scene, given to a room that has none. The steps in it go on waiting: the room may have been given another scene just
   * before (by this page before it was loaded again), and then they are still to be done there. Answers whose they are, each writer's
   * up to which, for the room to know them if it takes this one.
   */
  give(doc: SceneDocument): { writer: string; n: number }[] {
    this.start(doc, null);
    const last = new Map<string, number>();
    for (const s of this.waiting) {
      s.sent = false;
      // Nothing joins it any more: the scene has it as it is now.
      s.tried = true;
      last.set(s.writer, s.n);
    }
    return [...last].map(([writer, n]) => ({ writer, n }));
  }

  /** Steps an earlier page of this browser left unanswered: they were made before any of this one's. */
  takeOver(steps: Waiting[]): void {
    this.waiting = [...steps, ...this.waiting];
  }

  /** An edit made here, already on screen. Answers whether something is to be settled there once it is over (`settle`). */
  edit(writes: Write[], label: string, of: string, at = Date.now()): boolean {
    if (!writes.length) return false;
    const roots = this.#look;
    const clean = writes.map((w) => {
      // A list merged with what someone else did to it.
      if (w.was !== undefined || w.path === "scene/packs") roots.push(w.path);
      if (plain(w.value)) return w;
      // The room will have what JSON makes of it, and so does this tab.
      roots.push(w.path);
      return { ...w, value: JSON.parse(JSON.stringify(w.value)) as unknown };
    });
    const last = this.waiting.at(-1);
    if (last && !last.tried && last.writer === this.writer && last.of === of) {
      this.#joined ??= new Joined(last.writes);
      if (this.#joined.writes !== last.writes) this.#joined = new Joined(last.writes);
      for (const w of clean) this.#joined.add(w);
      // Later than it was, though the clock says the same: a copy kept of it before is out of date.
      last.at = Math.max(at, last.at + 1);
    } else this.waiting.push({ writer: this.writer, n: ++this.last, writes: clean.map((w) => ({ ...w })), label, of, sent: false, tried: false, at });
    return roots.length > 0;
  }
  settle(shown: SceneDocument): Write[] {
    return this.#differing(this.#look.splice(0), shown);
  }

  /** Someone else's batch, in the room's order; answers what of it shows here. */
  others(writes: readonly Write[], seq: number, shown: SceneDocument): Write[] {
    if (!this.room) return [];
    const keyed = writes.some((w) => w.path.startsWith("scene/animation")) ? keyedPaths(this.room.animation) : [];
    put(this.room, writes);
    this.seq = seq;
    // No longer keyed: it showed its value at this person's time, and shows the room's now.
    const still = keyed.length ? new Set(keyedPaths(this.room.animation)) : null;
    const crossed = keyed.filter((path) => !still!.has(path));
    if (!this.waiting.length && !crossed.length) return [...writes];
    const places = this.#places();
    const out: Write[] = [];
    for (const w of writes) {
      const path = canonical(w.path);
      if (places.get(placeOf(path))?.some((p) => crosses(p, path))) crossed.push(w.path);
      else out.push(w);
    }
    return [...out, ...this.#differing(crossed, shown)];
  }

  /**
   * The room has a writer's steps, from one up to another. `writes`, when what it stored differs from what was sent; `had`, when it had
   * them already, so they are in its scene as this tab has it. Answers those steps, and what changes on screen.
   *
   * Steps before `from` go on waiting: a room too busy for one message and no longer for the next answers for the next alone, and
   * what it refused of the first is said only when that comes again. Going by `sent` in place of `from` is wrong: steps the tab was
   * about to send again have their answer on its way, and passing over it leaves their writes out of `room` for good.
   */
  done(writer: string, from: number, upTo: number, answer: { seq: number; writes?: Write[]; had?: boolean }, shown: SceneDocument): { steps: Waiting[]; writes: Write[] } {
    const mine = this.waiting.filter((s) => s.writer === writer && s.n >= from && s.n <= upTo);
    // In the order they were made, nothing changes on screen: what was over the room's scene is now in it.
    const inOrder = mine.every((s, k) => this.waiting[k] === s);
    this.waiting = this.waiting.filter((s) => !mine.includes(s));
    const writes = answer.writes ?? mine.flatMap((s) => s.writes);
    if (!answer.had) {
      if (this.room) put(this.room, writes);
      this.seq = answer.seq;
    }
    return { steps: mine, writes: inOrder && !answer.had && !answer.writes ? [] : this.#differing([...writes, ...mine.flatMap((s) => s.writes)].map((w) => w.path), shown) };
  }

  /** The room refused a step: it goes, and only it. */
  refused(writer: string, n: number, shown: SceneDocument): { step: Waiting; writes: Write[] } | null {
    const step = this.waiting.find((s) => s.writer === writer && s.n === n);
    if (!step) return null;
    this.waiting = this.waiting.filter((s) => s !== step);
    return { step, writes: this.#differing(step.writes.map((w) => w.path), shown) };
  }

  /** The line went: what was sent and not answered for goes again. */
  unsend(writer?: string): void {
    for (const s of this.waiting) if (writer === undefined || s.writer === writer) s.sent = false;
  }

  /**
   * What is to be sent now, a message each: at most so many steps of at most so many characters (one bigger goes alone; one bigger
   * than a whole scene may be is put in `tooBig` instead, as it would only break the line, again and again).
   * `after` is the writer's last step sent before these and not answered for: the room, not having it, asks for all again.
   */
  take(most = 200, characters = 1_000_000): { writer: string; after: number; steps: Step[] }[] {
    const out: { writer: string; after: number; steps: Step[] }[] = [];
    const last = new Map<string, number>();
    let size = 0;
    for (const s of this.waiting) {
      if (!s.sent) {
        const length = JSON.stringify(s.writes).length;
        if (length > MAX_DOCUMENT) {
          if (!this.tooBig.includes(s)) this.tooBig.push(s);
          continue;
        }
        let message = out.at(-1);
        if (message?.writer !== s.writer || message.steps.length >= most || size + length > characters) {
          out.push((message = { writer: s.writer, after: last.get(s.writer) ?? 0, steps: [] }));
          size = 0;
        }
        message.steps.push({ n: s.n, writes: s.writes });
        size += length;
        s.sent = s.tried = true;
      }
      last.set(s.writer, s.n);
    }
    return out;
  }

  /** For a room from before steps were numbered, which answers for each in the order they went: the next few, and not merged there. */
  takeForOlder(most: number): Waiting[] {
    const out = this.waiting.filter((s) => !s.sent).slice(0, most);
    for (const s of out) {
      s.sent = s.tried = true;
      s.writes = s.writes.map(({ path, value }) => ({ path, value }));
    }
    return out;
  }

  /** How many edits of the person's are waiting. */
  get count(): number {
    return new Set(this.waiting.map((s) => `${s.writer} ${s.of}`)).size;
  }

  /** A room's scene with this tab's steps over it. */
  over(room: SceneDocument): SceneDocument {
    const out = structuredClone(room);
    for (const s of this.waiting) put(out, s.writes);
    return out;
  }

  /** What to change on screen for it to be the room's scene with this tab's steps over it, wherever it isn't. */
  differences(shown: SceneDocument): Write[] {
    if (!this.room) return [];
    const wanted = this.over(this.room);
    // What is keyed shows its value at each person's own time; what was keyed here and isn't any more shows the room's.
    for (const { path } of Object.values(wanted.animation?.tracks ?? {})) {
      const value = peek(shown, path);
      if (value !== undefined && peek(wanted, path) !== undefined) put(wanted, [{ path, value }]);
    }
    const out: Write[] = [];
    const compare = (path: string, a: unknown, b: unknown) => void (same(a, b) || out.push({ path, value: b }));
    for (const field of new Set([...Object.keys(wanted), ...Object.keys(shown)])) {
      const [now, then] = [(shown as unknown as Record<string, unknown>)[field], (wanted as unknown as Record<string, unknown>)[field]];
      const kind = KINDS.get(field);
      if (!kind) {
        compare(`scene/${field}`, now, then);
        continue;
      }
      const [a, b] = [(now ?? {}) as Record<string, unknown>, (then ?? {}) as Record<string, unknown>];
      for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) compare(`${kind}:${id}`, a[id], b[id]);
    }
    return out;
  }

  /** The paths this tab's steps write, by place. */
  #places(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const s of this.waiting)
      for (const w of s.writes) {
        const path = canonical(w.path);
        const place = placeOf(path);
        const list = out.get(place);
        if (list) list.push(path);
        else out.set(place, [path]);
      }
    return out;
  }

  /** Of these paths, those whose value on screen isn't what it should be, with that value. */
  #differing(paths: readonly string[], shown: SceneDocument): Write[] {
    if (!this.room || !paths.length) return [];
    const all = [...new Set(paths.map(canonical))];
    // One inside another comes with it.
    const roots = all.filter((p) => !all.some((q) => q !== p && within(p, q)));
    const wanted = this.#wanted(new Set(roots.map(placeOf)));
    return roots.flatMap((path) => {
      const value = peek(wanted, path);
      return same(value, peek(shown, path)) ? [] : [{ path, value }];
    });
  }

  /** Those places as they should be on screen, in a document of nothing else. */
  #wanted(places: ReadonlySet<string>): SceneDocument {
    const room = this.room as unknown as Record<string, unknown>;
    const out = { nodes: {}, objects: {}, modifiers: {}, layers: {} } as unknown as SceneDocument;
    for (const place of places) {
      const value = structuredClone(place.startsWith("scene/") ? room[place.slice(6)] : peek(this.room!, place));
      if (value !== undefined) write(out, place, value as never);
    }
    for (const s of this.waiting) put(out, s.writes.filter((w) => places.has(placeOf(w.path))));
    return out;
  }
}

/** A step's writes as more join it: a value written again (a drag, each frame) is sent once, with its latest. */
class Joined {
  /** Where the writes of a place are: only those can touch each other. */
  #at = new Map<string, number[]>();
  readonly writes: Write[];
  constructor(writes: Write[]) {
    this.writes = writes;
    writes.forEach((w, k) => this.#note(canonical(w.path), k));
  }
  #note(path: string, k: number) {
    const place = placeOf(path);
    const list = this.#at.get(place);
    if (list) list.push(k);
    else this.#at.set(place, [k]);
  }
  add(w: Write): void {
    const path = canonical(w.path);
    const list = this.#at.get(placeOf(path)) ?? [];
    // From the newest: past one that crosses it, the order they came in matters.
    for (let i = list.length - 1; i >= Math.max(0, list.length - 500); i--) {
      const k = list[i]!;
      const old = this.writes[k]!;
      const before = canonical(old.path);
      if (before === path) {
        // The list was what it was before the first of them.
        this.writes[k] = old.was !== undefined && w.was !== undefined ? { ...w, was: old.was } : { ...w };
        return;
      }
      if (crosses(before, path)) break;
    }
    this.writes.push({ ...w });
    this.#note(path, this.writes.length - 1);
  }
}

/**
 * Steps put to the room, in order: all at once, and where that is refused by halves, so a bad one is found and refused by itself
 * and the rest stand. `commit` takes the writes whole or not at all, and says why not.
 */
export function takeSteps(steps: readonly Step[], commit: (steps: readonly Step[]) => string | null, refuse: (step: Step, reason: string) => void): void {
  if (!steps.length) return;
  const problem = commit(steps);
  if (!problem) return;
  if (steps.length === 1) return refuse(steps[0]!, problem);
  const half = steps.length >> 1;
  takeSteps(steps.slice(0, half), commit, refuse);
  takeSteps(steps.slice(half), commit, refuse);
}

/** A refusal in a person's words. */
export function whyRefused(reason: string): string {
  if (/^Nothing at "/.test(reason)) return "what it changed had been deleted";
  if (/names a missing|doesn't exist|references a missing/.test(reason)) return "something it needs had been deleted";
  return reason;
}

/** What is said of steps the room refused: how many, which, and why. */
export function refusedText(refused: readonly Refused[]): string {
  const steps = [...new Map(refused.map((r) => [`${r.writer} ${r.of}`, r])).values()];
  const labels = [...new Set(steps.map((s) => s.label))];
  const which = labels.slice(0, 3).join(", ") + (labels.length > 3 ? ` and ${labels.length - 3} more` : "");
  const why = [...new Set(steps.map((s) => whyRefused(s.reason)))].slice(0, 2).join("; ");
  return `${steps.length === 1 ? "1 of your changes wasn't" : `${steps.length} of your changes weren't`} kept in the shared scene (${which}): ${why}.`;
}

/** Whether a write there can name an image, which the others then fetch: every place `assetsInUse` (files.ts) reads one from. */
export const namesImage = (path: string): boolean => /^map:[^/]+$|^object:[^/]+(\/base)?$|\/params(\/(asset|image|ies))?$|^node:[^/]+(\/(bake|background)(\/.+)?)?$/.test(canonical(path));
