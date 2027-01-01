// A scene room: one shared scene, one Durable Object (an Agents SDK Agent, which brings PartyKit's
// rooms: connections, broadcast, hibernating WebSockets, SQLite). It keeps the scene document,
// applies everyone's steps in one order with the same path code the studio uses, checks the
// document is still whole (documentProblem), stores them, and sends them on: every client applies
// the room's order, so all end up with the room's scene (last writer wins per path). A step that
// fails or breaks the document is taken back and refused by itself (src/lib/sync/edits.ts).
//
// Steps are numbered by the page that made them, and the room keeps the last number it has of each: a step
// sent again, as no answer came, is applied once, and one refused is said to be so again. The number is stored in
// the same write as the step.
//
// Storage: the document as of `seq` in `snapshot` (in parts: SQLite holds at most 2 MB a value),
// the batches since in `write_parts` (in parts too); every so many batches the snapshot catches up and
// the log is emptied.
//
// Limits, so shared links never pile up cost unnoticed: a scene of at most MAX_DOCUMENT characters,
// at most MAX_PEOPLE connections, a rate per connection for writes and presence, and a room nobody
// has opened or edited for EXPIRE_AFTER_DAYS lets its scene and files go (checked daily), keeping only
// when, to tell who opens the link after. Joining is rate limited per address in the Worker (index.ts).
// A service of the site's owner can keep a room past that, let it go or delete it (Rooms.ts).
//
// Who may do what is the room's to say (door.ts), at each way in: a connection is only for who may edit. Who may look asks for the
// scene as a file (`look`, `sceneShown`), however many they are, and reads it over MCP; neither is a person here, and neither is given what the
// scene's people wrote for each other (shownDocument).
import { apply, type Change, documentProblem, emptyDocument, migrateDocument, type Path, peek, type SceneDocument, shownDocument, write, writeHeld } from "@3js-studio/scene";
import { type Editable, runTool, toolByName, TOOLS } from "@3js-studio/script";
import { ROOM_INSTRUCTIONS } from "@3js-studio/script/agent-text";
import { GUIDE_TOOL, guideSkill, readGuide, type ServedSkill } from "@3js-studio/script/guide";
import { answerModern, clientName, type McpCall, type RpcAnswer, speaksModern, VERSION_HEADER } from "@3js-studio/script/mcp-modern";

import { GUIDE_FILES } from "../src/lib/guideFiles.ts";
import { fetchImage, roomKey } from "./files.ts";
import { addressKey, releaseStored, roomHolding } from "./uploadBudget.ts";
import { resolved, takeSteps, writeOf } from "../src/lib/sync/edits.ts";
import { sameSite } from "./origin.ts";
import { Agent, type Connection, type ConnectionContext } from "agents";

import { type Brought, BY_SECRET, Door, isAccess, word } from "./door.ts";
import type { Refusal, Shared } from "./Rooms.ts";
import { type ClientMessage, ENTERS, EXPIRE_AFTER_DAYS, isStudioMessage, LENT_TOOLS, LINK_HEADER, MAX_DOCUMENT, type OfferedToolInfo, PEER_COLORS, type Peer, type PeerViewData, PING, PONG, type RoomLook, type SceneAccess, type ServerMessage, type Sharing, type Step, type ToolAnswer, type Write } from "../src/lib/sync/protocol.ts";

const MAX_PEOPLE = 16;
const DAY = 86_400;
/** Batches a connection may send: a burst of 120, then 60 a second (a drag streams about 30). */
const WRITE_RATE = { burst: 120, perSecond: 60 };
const PRESENCE_RATE = { burst: 60, perSecond: 20 };

/** A token bucket per connection; true when the message may go through. */
function allowed(buckets: Map<string, { tokens: number; at: number }>, id: string, rate: { burst: number; perSecond: number }): boolean {
  const now = Date.now();
  const b = buckets.get(id) ?? { tokens: rate.burst, at: now };
  b.tokens = Math.min(rate.burst, b.tokens + ((now - b.at) / 1000) * rate.perSecond);
  b.at = now;
  buckets.set(id, b);
  if (b.tokens < 1) return false;
  b.tokens--;
  return true;
}

/** Steps a message may bring: a tab back online sends its own in several. */
const MAX_STEPS = 500;
/** What a page may call itself as a writer of steps. */
const WRITER = /^[\w-]{8,64}$/;
/** Pages whose last step the room remembers: one it has forgotten may have a step applied twice. */
const MAX_WRITERS = 1000;
/** Said to a tab of before steps were numbered. */
const UPDATED = "3js Studio has been updated: reload the page, and what you do while the connection is down will be kept.";
/** Refusals remembered, the latest: for a page whose answer was lost. */
const MAX_REFUSALS = 5000;
/** Batches kept in the log before the snapshot catches up. */
const COMPACT_EVERY = 500;
const MAX_NAME = 40;
/** The most of a scene's name kept, as its file was called when it was shared. */
const MAX_SCENE_NAME = 120;
/** Characters a stored part holds: under SQLite's 2 MB per value even at 3 bytes a character. */
const PART = 600_000;
/** A tab's offer: at most this many tools, in at most this many characters. */
const MAX_OFFERED = 150;
const MAX_OFFER_SIZE = 400_000;
/** How long the room waits for the offering tab to answer an agent's call (a script may run 30 s). */
const TAB_CALL_MS = 180_000;
/** The most of someone's selection shown to others: a connection's state is kept in its socket's attachment, at most 16 KiB. */
const MAX_SHOWN_SELECTION = 600;
/** Tools the room has too, answered by a lending tab when there is one: it knows more (the page's materials and maps). */
const TAB_PREFERRED = new Set(["script_reference"]);
/** Calls a lent tab runs at once. */
const MAX_TAB_CALLS = 4;
const VIEW_KINDS = new Set(["top", "bottom", "front", "back", "left", "right", "perspective", "orthographic"]);

/** A text in parts of at most PART characters, never splitting a surrogate pair (stored alone, half a pair turns into U+FFFD). */
function parts(text: string): string[] {
  const out: string[] = [];
  for (let at = 0; at < text.length || !out.length; ) {
    let end = Math.min(text.length, at + PART);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(text.slice(at, end));
    at = end;
  }
  return out;
}

/** A view as presence carries it: a known kind, a unit rotation, positive sizes, finite numbers. */
function validView(v: unknown): v is PeerViewData {
  if (typeof v !== "object" || v === null) return false;
  const w = v as PeerViewData;
  if (!VIEW_KINDS.has(w.kind) || w.target?.length !== 3 || w.orientation?.length !== 4) return false;
  const nums = [...w.target, ...w.orientation, w.distance, w.height, w.aspect];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return false;
  return Math.abs(Math.hypot(...w.orientation) - 1) < 1e-3 && w.distance > 0 && w.height > 0 && w.aspect > 0;
}

/** An agent in the room, over MCP: a peer with no connection, whose steps anyone here can take back. */
interface AgentPeer {
  peer: Peer;
  session: string;
  last: number;
  /** Calls in a lending tab still running (a render can take minutes): an agent waiting on one is never "quiet". */
  busy?: number;
  /** Its steps, newest last, each with its number in storage: a room sleeps between an agent's calls. */
  steps: { seq: number; label: string; changes: Change[] | null }[];
  /** The last number given, so one taken back isn't given again (a stale Undo would then take back the new step). */
  lastSeq?: number;
}
/** An agent gone quiet for this long leaves the room. */
const AGENT_IDLE = 600;
const MAX_AGENTS = 4;
const MAX_REQUEST = 1_000_000;
/** Connections that haven't said what they bring, at once, and how long each may take. */
const MAX_AT_THE_DOOR = 32;
const AT_THE_DOOR_MS = 15_000;
/** All a room says of itself to who may not open it. */
const PRIVATE = "This scene is private, or its link has changed.";
const VIEW_ONLY = "This shared scene can be viewed, not edited.";
/** To an agent whose own access is over. */
const ENDED = "The access you were given to this scene has ended: the person took it back, or its time is up. Nothing you made was lost. To go on, ask them for a new prompt (Agent > Copy prompt).";
/** Calls from agents that may only look, all of them together: they share the room with who is editing. */
const LOOK_RATE = { burst: 30, perSecond: 5 };
/** Who looks is shown the scene as it was at most this long ago: written out once in that time, however often it changes and is asked for. */
const SHOWN_MS = 5000;
/** Looks a second the room means to answer at most, and how far apart it may ask for them, in seconds. */
const LOOKS_A_SECOND = 50;
const AGAIN = { least: 5, most: 60 };
const NO_SCENE_HERE = "Nobody has shared a scene at this address (or it has expired).";

/** The modelling guide as a skill, its digests taken once. */
let guide: Promise<ServedSkill> | undefined;

/**
 * An agent's key when it speaks MCP's later revision, which has no sessions: its address and what it calls itself, hashed.
 * Two of the same client at one address are one agent here, so each edit's answer names its step, and an undo names it back.
 */
async function modernSession(request: Request, call: McpCall): Promise<string> {
  const who = new TextEncoder().encode(`${addressKey(request.headers.get("cf-connecting-ip") ?? "local")} ${clientName(call) ?? ""}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", who));
  return `modern-${[...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A tool's edits, tried on a copy; the room takes them all or none. */
class Draft implements Editable {
  doc: SceneDocument;
  writes: Write[] = [];
  constructor(doc: SceneDocument) {
    this.doc = structuredClone(doc);
  }
  set(path: Path, value: unknown) {
    // With what a joint brings, as the studio's own edits.
    for (const c of writeHeld(this.doc, path, value)) this.writes.push({ path: c.path, value: c.after });
  }
  transact(_label: string, body: () => void) {
    body();
  }
}

export class SceneRoom extends Agent<Env> {
  #doc: SceneDocument | null = null;
  #seq = 0;
  #sinceSnapshot = 0;
  /** The document's size in characters, as of the last snapshot plus the batches since (an upper bound). */
  #size = 0;
  /** When the room was last opened or edited. */
  #lastUse = 0;
  /** When its scene was let go, unused for too long or deleted; 0 while it isn't. */
  #expired = 0;
  /** Who keeps it past the days without use, as the service names them (Rooms.ts); null when nobody does. */
  #keptBy: string | null = null;
  /** Who kept it when it was deleted; null when it wasn't. */
  #deletedBy: string | null = null;
  /** What the budget was last told of this room: one message after another, so an older one never lands last. */
  #told: Promise<void> = Promise.resolve();
  /** The letting go under way, shared by who asks for it meanwhile. */
  #lettingGo: Promise<void> | null = null;
  #writeBuckets = new Map<string, { tokens: number; at: number }>();
  #presenceBuckets = new Map<string, { tokens: number; at: number }>();
  /** Whether room_meta holds a row yet. */
  #stored = false;
  #agents = new Map<string, AgentPeer>();
  /** The last step the room has of each page that wrote, and when it came; `stored`, whether the table has it yet. */
  #writers = new Map<string, { last: number; at: number; stored: boolean }>();
  /** Connections of tabs from before steps were numbered, told once that there is a newer studio. */
  #askedToReload = new Set<string>();
  /** Agents' calls handed to the offering tab, waiting for its answer. */
  #tabCalls = new Map<number, { to: string; done: (answer: ToolAnswer) => void }>();
  #tabCallSeq = 0;
  #door!: Door;
  /** The scene as who looks is shown it, written out. */
  #shown: { seq: number; text: string; at: number } | null = null;
  /** How often it is looked at, and so when each may ask again. */
  #looks = { since: 0, count: 0, again: AGAIN.least };

  override async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS snapshot_parts (part INTEGER PRIMARY KEY, data TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS snapshot_seq (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS write_parts (seq INTEGER NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (seq, part))`;
    // Whose steps a batch holds, and up to which (2026-12-22). A build from before leaves them empty.
    if (!this.sql`SELECT name FROM pragma_table_info('write_parts') WHERE name = 'writer'`.length) {
      this.sql`ALTER TABLE write_parts ADD COLUMN writer TEXT`;
      this.sql`ALTER TABLE write_parts ADD COLUMN step INTEGER`;
    }
    this.sql`CREATE TABLE IF NOT EXISTS writers (writer TEXT PRIMARY KEY, last INTEGER NOT NULL, at INTEGER NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS refusals (writer TEXT NOT NULL, step INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (writer, step))`;
    // Asked whether the line is alive, the runtime answers without waking the room.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    this.sql`CREATE TABLE IF NOT EXISTS room_meta (id INTEGER PRIMARY KEY CHECK (id = 1), last_edit INTEGER NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS agents (session TEXT PRIMARY KEY, peer TEXT NOT NULL, last INTEGER NOT NULL)`;
    // A tab's offered tools, by its connection: kept in storage, as the room may sleep between an agent's calls.
    this.sql`CREATE TABLE IF NOT EXISTS offers (connection TEXT PRIMARY KEY, tools TEXT NOT NULL)`;
    // Whether it was offered by the secret below, and so to every agent here: all of them were, until who is in by a pass could offer theirs.
    if (!this.sql`SELECT name FROM pragma_table_info('offers') WHERE name = 'owned'`.length) this.sql`ALTER TABLE offers ADD COLUMN owned INTEGER NOT NULL DEFAULT 1`;
    // The secret the tab that shared the scene keeps: only it may lend a tab to all the room's agents, or have the room kept.
    this.sql`CREATE TABLE IF NOT EXISTS room_owner (id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS room_name (id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS room_paused (id INTEGER PRIMARY KEY CHECK (id = 1))`;
    this.sql`CREATE TABLE IF NOT EXISTS agent_steps (session TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (session, seq))`;
    for (const r of this.sql<{ session: string; peer: string; last: number }>`SELECT session, peer, last FROM agents`) {
      const steps = this.sql<{ seq: number; data: string }>`SELECT seq, data FROM agent_steps WHERE session = ${r.session} ORDER BY seq`.map((s) => ({ seq: s.seq, ...(JSON.parse(s.data) as { label: string; changes: Change[] }) }));
      this.#agents.set(r.session, { session: r.session, peer: JSON.parse(r.peer) as Peer, last: r.last, steps });
    }
    this.sql`CREATE TABLE IF NOT EXISTS room_expired (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS room_kept (id INTEGER PRIMARY KEY CHECK (id = 1), kept_by TEXT NOT NULL)`;
    // Beside room_expired, which a deleted room has too: a build that knows only that one still refuses who comes.
    this.sql`CREATE TABLE IF NOT EXISTS room_deleted (id INTEGER PRIMARY KEY CHECK (id = 1), kept_by TEXT NOT NULL)`;
    this.#door = new Door((strings, ...values) => this.sql(strings, ...values), () => this.#keptBy !== null);
    this.#keptBy = this.sql<{ kept_by: string }>`SELECT kept_by FROM room_kept WHERE id = 1`[0]?.kept_by ?? null;
    this.#deletedBy = this.sql<{ kept_by: string }>`SELECT kept_by FROM room_deleted WHERE id = 1`[0]?.kept_by ?? null;
    // Set once a room's visits are counted: its last use is what it says.
    this.sql`CREATE TABLE IF NOT EXISTS visits_counted (id INTEGER PRIMARY KEY CHECK (id = 1))`;
    this.#expired = this.sql<{ at: number }>`SELECT at FROM room_expired WHERE id = 1`[0]?.at ?? 0;
    const stored = this.sql<{ last_edit: number }>`SELECT last_edit FROM room_meta WHERE id = 1`[0]?.last_edit;
    this.#stored = stored !== undefined;
    this.#lastUse = stored ?? Date.now();
    const [head] = this.sql<{ seq: number }>`SELECT seq FROM snapshot_seq WHERE id = 1`;
    if (!head) {
      // One let go before the budget kept those says so as it wakes; once, then a read.
      if (this.#expired) void this.#tellBudget(false);
      return;
    }
    if (this.#expired) {
      // Its scene's record is still here: the letting go was cut short, and is finished now. But one used since took a new scene
      // while a build that doesn't know of expiry ran: it goes on with that. A deleted one never does.
      if (this.#deletedBy !== null || this.#lastUse <= this.#expired) return void (await this.schedule(1, "expireIfIdle"));
      this.sql`DELETE FROM room_expired`;
      this.#expired = 0;
    }
    this.#doc = JSON.parse(this.sql<{ data: string }>`SELECT data FROM snapshot_parts ORDER BY part`.map((r) => r.data).join("")) as SceneDocument;
    this.#seq = head.seq;
    // A room that held its scene before the budget kept the list (2026-12-15) says so as it wakes; once, then a read.
    void this.#tellBudget(true);
    const batches = new Map<number, string[]>();
    for (const r of this.sql<{ seq: number; part: number; data: string }>`SELECT seq, part, data FROM write_parts WHERE seq > ${head.seq} ORDER BY seq, part`) {
      const list = batches.get(r.seq) ?? [];
      list.push(r.data);
      batches.set(r.seq, list);
    }
    for (const r of this.sql<{ writer: string; last: number; at: number }>`SELECT writer, last, at FROM writers`) this.#writers.set(r.writer, { last: r.last, at: r.at, stored: true });
    for (const r of this.sql<{ writer: string; last: number }>`SELECT writer, max(step) AS last FROM write_parts WHERE part = 0 AND writer IS NOT NULL GROUP BY writer`)
      if (r.last > (this.#writers.get(r.writer)?.last ?? 0)) this.#writers.set(r.writer, { last: r.last, at: Date.now(), stored: false });
    for (const [seq, list] of batches) {
      for (const w of JSON.parse(list.join("")) as Write[]) write(this.#doc, w.path, w.value as never);
      this.#seq = seq;
      this.#sinceSnapshot++;
    }
    // A scene stored before its Fog Volumes' Density From became a map slot and a Volume Grid is held as studios open it
    // (each brings an older document up to date the same way, in SceneModel.load).
    migrateDocument(this.#doc);
    this.#size = JSON.stringify(this.#doc).length;
    // A room from before visits were counted kept only when it was last edited: opened yesterday, it could go today. Its days
    // count from now, whatever check is pending.
    if (!this.sql`SELECT id FROM visits_counted`.length) {
      this.#stored = false;
      this.#touched();
    }
    await this.#keepExpiring();
  }

  /** One daily check at a time (idempotent), from the moment the room holds a scene. */
  async #keepExpiring() {
    await this.schedule(DAY, "expireIfIdle", undefined, { idempotent: true });
  }

  /** The checks still to come. */
  async #checksToCome() {
    return (await this.listSchedules()).filter((s) => s.callback === "expireIfIdle" && s.time * 1000 > Date.now());
  }

  /** Lets the scene and its files go once nobody has opened or edited it for EXPIRE_AFTER_DAYS, nobody is in it and nobody keeps it. */
  async expireIfIdle() {
    // Cut short (its files not reached, say), this check's own entry goes all the same: another finishes it, a day on.
    // Not idempotent: this check's own entry is still there while it runs, would be taken for the next one, and goes as it ends.
    if (!(await this.#checksToCome()).length) await this.schedule(DAY, "expireIfIdle");
    if (!this.#expired) {
      // Asked with no wait from here to the mark: nobody can come in between.
      if (this.#people().length) this.#touched();
      if (this.#keptBy !== null) return;
      if (Date.now() - this.#lastUse <= EXPIRE_AFTER_DAYS * DAY * 1000) return;
      // Whoever comes from here on is told so, and it is written before anything goes: cut short, a room would open with its
      // files missing and say nothing. The scene's own record goes last, which is what says there is more to let go (onStart).
      const now = Date.now();
      this.sql`INSERT OR REPLACE INTO room_expired (id, at) VALUES (1, ${now})`;
      this.#expired = now;
    }
    await this.#letGo();
  }

  /** Deletes the scene and its files, once the room is marked as expired. */
  #letGo(): Promise<void> {
    return (this.#lettingGo ??= this.#deleteAll().finally(() => (this.#lettingGo = null)));
  }

  async #deleteAll() {
    this.#doc = null;
    this.#shown = null;
    // No more files either: the budget refuses new ones, and holdsScene says no. Then the files, listed twice, for one whose
    // upload was already under way at the first listing; one that lands later still is deleted as it settles (index.ts).
    await this.#tellBudget(false);
    await this.#deleteFiles();
    await this.#deleteFiles();
    this.sql`DELETE FROM snapshot_parts`;
    this.sql`DELETE FROM write_parts`;
    this.sql`DELETE FROM room_meta`;
    this.sql`DELETE FROM room_owner`;
    this.sql`DELETE FROM room_kept`;
    this.sql`DELETE FROM room_name`;
    this.sql`DELETE FROM room_paused`;
    this.#door.forget();
    this.sql`DELETE FROM offers`;
    this.sql`DELETE FROM agents`;
    this.sql`DELETE FROM agent_steps`;
    this.sql`DELETE FROM visits_counted`;
    this.sql`DELETE FROM writers`;
    this.sql`DELETE FROM refusals`;
    this.sql`DELETE FROM snapshot_seq`;
    this.#agents.clear();
    this.#writers.clear();
    for (const s of await this.#checksToCome()) await this.cancelSchedule(s.id);
  }

  #tellBudget(holds: boolean): Promise<void> {
    return (this.#told = this.#told.catch(() => {}).then(() => roomHolding(this.env, this.name, holds)));
  }

  // What a service of the site's owner asks (Rooms.ts), and nothing else: none of these is @callable, so no client's message reaches them.
  // Each waits for the room to have started: a call from a Worker doesn't by itself, and a room put in its place meanwhile would say it is empty.

  /** Why `by` can't act on this room; null when it can. */
  #refusal(by: string): Refusal | null {
    if (this.#expired) return { ok: false, reason: this.#deletedBy !== null ? "deleted" : "expired", message: `${this.#goneOn()}.` };
    if (!this.#doc) return { ok: false, reason: "no-scene", message: NO_SCENE_HERE };
    if (this.#keptBy !== null && this.#keptBy !== by) return { ok: false, reason: "kept-by-another", message: "Someone else keeps this shared scene." };
    return null;
  }

  async keepFor(by: string, secret: unknown): Promise<{ ok: true; already: boolean } | Refusal> {
    await this.__unsafe_ensureInitialized();
    const refusal = this.#refusal(by);
    if (refusal) return refusal;
    if (this.#keptBy === by) return { ok: true, already: true };
    const owner = this.sql<{ token: string }>`SELECT token FROM room_owner WHERE id = 1`[0]?.token;
    if (!owner || secret !== owner) return { ok: false, reason: "wrong-secret", message: "Only the browser that shared this scene can keep it." };
    // By the secret, which counts no more: the person lets them in again as who the service knows them for.
    this.#endAgents(BY_SECRET, () => this.#door.endAgents(BY_SECRET));
    this.sql`INSERT INTO room_kept (id, kept_by) VALUES (1, ${by})`;
    this.#keptBy = by;
    // The setting and the link stay, and so does who came in by the secret, until they next come in or something is changed: the service
    // hasn't written down yet whose scene this is, and could give their tab no pass.
    this.#tell({ type: "studio:kept", kept: true });
    return { ok: true, already: false };
  }

  /** An empty scene, kept from the start and opened by nobody's link: the room had none, and nobody was ever in it as anyone's. */
  async createFor(by: string): Promise<{ ok: true; already: boolean; path: string } | Refusal> {
    await this.__unsafe_ensureInitialized();
    const already = !!this.#doc;
    if (already || this.#expired) {
      const refusal = this.#keeperRefusal(by);
      if (refusal) return refusal;
    } else {
      this.sql`INSERT INTO room_kept (id, kept_by) VALUES (1, ${by})`;
      this.#keptBy = by;
      this.#door.set({ access: "none" });
      const doc = emptyDocument() as SceneDocument;
      this.#hold(doc, JSON.stringify(doc).length);
      // Whoever was waiting at the empty address.
      this.#putOut();
    }
    const { link } = this.#door.setting;
    return { ok: true, already, path: `/s/${this.name}${link ? `/${link}` : ""}` };
  }

  /** The room's first scene. */
  #hold(doc: SceneDocument, size: number): void {
    this.#doc = doc;
    this.#size = size;
    // From now its files may come (server/index.ts asks the budget, which keeps the rooms that hold a scene).
    void this.#tellBudget(true);
    this.#snapshot();
    this.#touched();
    void this.#keepExpiring();
  }

  async releaseFor(by: string): Promise<{ ok: true } | Refusal> {
    await this.__unsafe_ensureInitialized();
    const refusal = this.#refusal(by);
    if (refusal) return refusal;
    // Nobody keeps it: released before, its days counting since then.
    if (this.#keptBy === null) return { ok: true };
    // One the service made has no browser's secret either.
    if (this.#door.setting.access === "none" && !this.sql`SELECT id FROM room_owner`.length) return { ok: false, reason: "bad-input", message: "Nobody could open this private scene any more. Let its link view or edit it first, or delete it." };
    this.sql`DELETE FROM room_kept`;
    this.#keptBy = null;
    // Its passes were for the service's people. The setting stays: nothing opens by being let go.
    this.#endAgents(undefined, () => this.#door.end());
    this.#putOut();
    // Written now, however lately it was used.
    this.#stored = false;
    this.#touched();
    this.#tell({ type: "studio:kept", kept: false });
    await this.#keepExpiring();
    return { ok: true };
  }

  /** What `by`, who has to be the one that keeps it, may not ask; null when they may. */
  #keeperRefusal(by: string): Refusal | null {
    return this.#refusal(by) ?? (this.#keptBy === by ? null : { ok: false, reason: "kept-by-another", message: "This shared scene isn't kept by who asks." });
  }

  async shareFor(by: string, next: { access?: SceneAccess; copies?: boolean; newLink?: boolean }): Promise<Shared | Refusal> {
    await this.__unsafe_ensureInitialized();
    const refusal = this.#keeperRefusal(by);
    if (refusal) return refusal;
    this.#share(next);
    const { access, copies, link } = this.#door.setting;
    return { ok: true, access, copies, path: `/s/${this.name}${link ? `/${link}` : ""}` };
  }

  async passFor(by: string, who: string, access: "view" | "edit", seconds: number): Promise<{ ok: true; pass: string; until: number } | Refusal> {
    await this.__unsafe_ensureInitialized();
    return this.#keeperRefusal(by) ?? { ok: true, ...this.#door.pass(who, access, seconds) };
  }

  async endFor(by: string, who?: string): Promise<{ ok: true } | Refusal> {
    await this.__unsafe_ensureInitialized();
    const refusal = this.#keeperRefusal(by);
    if (refusal) return refusal;
    this.#endAgents(who, () => this.#door.end(who));
    this.#putOut();
    return { ok: true };
  }

  async removeFor(by: string): Promise<{ ok: true } | Refusal> {
    await this.__unsafe_ensureInitialized();
    // Asked again by who deleted it: whatever is left goes now.
    if (this.#deletedBy !== by) {
      const refusal = this.#refusal(by);
      if (refusal) return refusal;
      if (this.#keptBy !== by) return { ok: false, reason: "kept-by-another", message: "This shared scene isn't kept by who asks, so it wasn't deleted." };
      // The mark first, as expiry does: from here nobody comes in, and what is cut short is finished by a later check.
      const now = Date.now();
      this.ctx.storage.transactionSync(() => {
        this.sql`INSERT OR REPLACE INTO room_expired (id, at) VALUES (1, ${now})`;
        this.sql`INSERT OR REPLACE INTO room_deleted (id, kept_by) VALUES (1, ${by})`;
      });
      this.#expired = now;
      this.#deletedBy = by;
      this.#keptBy = null;
      for (const c of this.getConnections()) {
        this.#send(c, { type: "studio:refused", gone: "deleted", reason: "This shared scene was deleted by its owner. What you have open is now a scene of your own." });
        c.close(4004, "deleted");
      }
    }
    // Asked for before anything goes: stopped midway (the room moved, a file not reached), a check in a minute finishes it.
    await this.schedule(60, "expireIfIdle");
    try {
      await this.#letGo();
    } catch (error) {
      console.error("SceneRoom: a deleted scene didn't go whole, tried again in a minute", error);
    }
    return { ok: true };
  }

  /** What `Rooms.info` says of the room itself. */
  async about(): Promise<{ state: RoomLook["state"]; kept: boolean; access: SceneAccess; copies: boolean; usedAt: number | null; people: number }> {
    await this.__unsafe_ensureInitialized();
    const state = this.#state();
    const { access, copies } = this.#door.setting;
    if (state !== "open") return { state, kept: false, access, copies, usedAt: null, people: 0 };
    return { state, kept: this.#keptBy !== null, access, copies, usedAt: this.#lastUse, people: this.#people().length };
  }

  #state(): RoomLook["state"] {
    return this.#deletedBy !== null ? "deleted" : this.#expired ? "expired" : this.#doc ? "open" : "none";
  }

  // What the Worker's own routes ask for a page (index.ts), with what the page brought.

  /** Whether somebody may see what is here. */
  async maySee(brought: Brought): Promise<boolean> {
    await this.__unsafe_ensureInitialized();
    return !this.#expired && this.#door.right(brought).access !== "none";
  }
  /** Whether somebody may add a file, by how the scene is shared alone: whether there is a scene is the budget's to say (server/index.ts). */
  async mayAdd(brought: Brought): Promise<boolean> {
    await this.__unsafe_ensureInitialized();
    return this.#door.right(brought).access === "edit";
  }

  /** What a page that has just opened the link is told, and one that shows the scene each time it asks for news. */
  async look(brought: Brought): Promise<RoomLook> {
    await this.__unsafe_ensureInitialized();
    const state = this.#state();
    const { access } = this.#door.right(brought);
    // Before anything of the scene's: who may not open it learns that and no more.
    if (state !== "open" || access === "none") return { state, access };
    const name = this.#name();
    this.#touched();
    return { state, access, ...(name && { name }), copies: this.#door.setting.copies, seq: this.#showing().seq, again: this.#askAgain() };
  }

  /** Which scene somebody is shown now; null when they may see none. */
  async shownTo(brought: Brought): Promise<number | null> {
    return (await this.maySee(brought)) && this.#doc ? this.#showing().seq : null;
  }
  /** The scene as who looks is shown it, and which it is. Only once `shownTo` let them. */
  async sceneShown(): Promise<{ seq: number; text: string } | null> {
    await this.__unsafe_ensureInitialized();
    if (!this.#doc) return null;
    const { seq, text } = this.#showing();
    return { seq, text };
  }
  #showing() {
    const now = Date.now();
    if (!this.#shown || (this.#shown.seq !== this.#seq && now - this.#shown.at >= SHOWN_MS)) this.#shown = { seq: this.#seq, text: JSON.stringify(shownDocument(this.#doc!)), at: now };
    return this.#shown;
  }
  /** So many looks a second from tabs that wait so long between two means so many tabs: each waits as long as leaves the room its time. */
  #askAgain(): number {
    const now = Date.now();
    const looks = this.#looks;
    looks.count++;
    const seconds = (now - looks.since) / 1000;
    if (seconds >= 10) {
      const tabs = (looks.count / Math.min(seconds, AGAIN.most)) * looks.again;
      this.#looks = { since: now, count: 0, again: Math.min(AGAIN.most, Math.max(AGAIN.least, Math.ceil(tabs / LOOKS_A_SECOND))) };
    }
    return this.#looks.again;
  }

  #name(): string | undefined {
    return this.sql<{ name: string }>`SELECT name FROM room_name WHERE id = 1`[0]?.name;
  }
  #sharing(): Sharing {
    const { access, copies, link } = this.#door.setting;
    return { access, copies, ...(link && { link }) };
  }

  /** Changes how the scene is shared, puts out who may no longer edit, and tells the rest. */
  #share({ access, copies, newLink }: { access?: SceneAccess; copies?: boolean; newLink?: boolean }) {
    if (access === undefined && copies === undefined && !newLink) return;
    this.#door.set({ ...(access !== undefined && { access }), ...(copies !== undefined && { copies }), ...(newLink && { link: word(10) }) });
    this.#putOut(!newLink);
    this.#tell({ type: "studio:share", share: this.#sharing() });
  }

  /**
   * Everyone in the scene who may no longer be, told why and let out: tabs, and agents, whose next call is as anyone's. What was theirs and
   * on its way is on their screen, which is a scene of their own from here. `linkHolds`: the link they came by is still the scene's.
   */
  #putOut(linkHolds = true) {
    for (const c of this.#people()) if (!this.#door.stays(c.state!.id, linkHolds)) {
      const access = this.#leftWith(linkHolds);
      this.#gone(c);
      this.#refuse(c, access, `${access === "view" ? "This shared scene can now be viewed, not edited" : "This shared scene is private now, or its link has changed"}. What you have open is now a scene of your own.`);
    }
    for (const a of [...this.#agents.values()]) if (!this.#door.stays(a.peer.id, linkHolds)) this.#dropAgent(a.session, a.peer.id);
  }
  /**
   * The agents of one person, or of everyone who is in by a key of their own, lose what they had by it: `end` ends that. They leave at once, their
   * next call is told why, and that person's tabs hear how things stand.
   */
  #endAgents(who: string | undefined, end: () => void) {
    const theirs = (id: string) => {
      const whose = this.#door.whose(id);
      return whose !== undefined && (who === undefined || whose === who);
    };
    const tabs = this.#people().filter((c) => theirs(c.state!.id));
    for (const a of [...this.#agents.values()]) if (theirs(a.peer.id)) this.#dropAgent(a.session, a.peer.id);
    end();
    for (const c of tabs) this.#sayAgents(c);
  }
  /** Says to who is in what their agents may do here; the key itself only to who asked for it. */
  #sayAgents(connection: Connection<Peer>, key?: string) {
    const who = this.#door.whose(connection.state!.id);
    const until = who === undefined ? null : this.#door.agentsUntil(who);
    this.#send(connection, { type: "studio:agents", may: who !== undefined, ...(until !== null && { until }), ...(key && { key }) });
  }

  /** What the link still gives to who had it. */
  #leftWith(linkHolds: boolean): "view" | "none" {
    return linkHolds && this.#door.setting.access === "view" ? "view" : "none";
  }

  /** Turns a connection away, told what it still may do. */
  #refuse(connection: Connection, access: "view" | "none", reason: string) {
    this.#send(connection, { type: "studio:refused", access, reason });
    connection.close(4003, access);
  }

  /** What is said to who opens a room whose scene has gone. */
  #goneOn(): string {
    const date = new Date(this.#expired).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    if (this.#deletedBy !== null) return `This shared scene was deleted by its owner on ${date}, for good`;
    return `This shared scene expired on ${date}: nobody had opened or changed it for ${EXPIRE_AFTER_DAYS} days`;
  }

  /** What is said to an agent where there is no scene. */
  #noScene(): string {
    return this.#expired ? `${this.#goneOn()}.` : NO_SCENE_HERE;
  }

  /** Whether the room holds a scene: the file routes take uploads only into one that does (server/index.ts). */
  holdsScene(): boolean {
    return !!this.#doc;
  }

  /** The room's files on R2 (rooms/<id>/), gone with it, and their bytes given back to the site's storage count. */
  async #deleteFiles() {
    const prefix = roomKey(this.name, "");
    let cursor: string | undefined;
    let freed = 0;
    do {
      const page = await this.env.FILES.list({ prefix, cursor });
      if (page.objects.length) await this.env.FILES.delete(page.objects.map((o) => o.key));
      freed += page.objects.reduce((sum, o) => sum + o.size, 0);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    if (freed) await releaseStored(this.env, freed);
  }

  /** The room was opened or edited: it is kept EXPIRE_AFTER_DAYS from now. */
  #touched() {
    const now = Date.now();
    // Stored at most hourly (it only needs to be right to the day), and always the first time: a room
    // with no row would read as freshly used every time it wakes, and never expire.
    if (now - this.#lastUse < 3_600_000 && this.#stored) return;
    this.#stored = true;
    this.#lastUse = now;
    this.sql`INSERT OR REPLACE INTO room_meta (id, last_edit) VALUES (1, ${now})`;
    this.sql`INSERT OR IGNORE INTO visits_counted (id) VALUES (1)`;
  }

  /** The SDK's own shared state isn't used here, and clients may not set it. */
  override validateStateChange(_next: unknown, source: Connection | "server") {
    if (source !== "server") throw new Error("This room's state is set by the room only");
  }

  /** The connections let in: one still at the door, or turned away and closing, hears nothing of the scene. */
  #people(): Connection<Peer>[] {
    return [...this.getConnections<Peer>()].filter((c) => c.state?.id);
  }

  /** Says something to everyone let in, but one. Never `broadcast`, which reaches those at the door too. */
  #tell(message: ServerMessage, but?: Connection) {
    const text = JSON.stringify(message);
    for (const c of this.#people()) if (c !== but)
      try {
        c.send(text);
      } catch {
        // Closing.
      }
  }

  override onConnect(connection: Connection<Peer>, ctx: ConnectionContext) {
    if (this.#expired) {
      const gone = this.#deletedBy !== null ? "deleted" : "expired";
      this.#send(connection, { type: "studio:refused", gone, reason: `${this.#goneOn()}.` });
      connection.close(4004, gone);
      return;
    }
    // Its link lets anyone edit: in at once, as tabs from before there was a setting expect.
    if (this.#door.open) return this.#admit(connection);
    if (!new URL(ctx.request.url).searchParams.has(ENTERS)) {
      const { access } = this.#door.right({});
      return this.#refuse(connection, access === "none" ? "none" : "view", access === "none" ? PRIVATE : `${VIEW_ONLY} Open its link again to see it.`);
    }
    if ([...this.getConnections<Peer>()].filter((c) => !c.state?.id).length > MAX_AT_THE_DOOR) {
      this.#send(connection, { type: "studio:refused", reason: "Too many people are opening this shared scene at once; try again in a moment." });
      connection.close(4000, "busy");
      return;
    }
    // Not one of the codes from 4000, which tell a tab to stay away: one that was slow to say comes again.
    setTimeout(() => !connection.state?.id && connection.close(3000, "it said nothing"), AT_THE_DOOR_MS);
  }

  /** What a tab brings, its first message: it comes in by that, or is told what it may do instead. */
  #enter(connection: Connection<Peer>, brought: Brought) {
    const { access, by } = this.#door.right(brought);
    const here = connection.state?.id;
    if (here) {
      // In already, as anyone is: from now by its key too, so a change to what the link gives leaves it in.
      if (by !== undefined && access === "edit") {
        this.#cameBy(here, by);
        this.#sayAgents(connection);
      }
      return;
    }
    if (access !== "edit") return this.#refuse(connection, access, access === "view" ? VIEW_ONLY : PRIVATE);
    this.#admit(connection, by);
  }

  /**
   * A person came in by a key. A Stop is the tab's that pressed it: with no tab of theirs in, whoever comes back finds their agents free to go on, as
   * there would be nothing on their screen to press Resume on.
   */
  #cameBy(peer: string, by: string) {
    if (!this.#people().some((c) => this.#door.whose(c.state!.id) === by)) this.#door.holdAgents(by, false);
    this.#door.came(peer, by);
  }

  /** Lets a connection in; `by`, whose key it came by. */
  #admit(connection: Connection<Peer>, by?: string) {
    // A tab back after a break has the id of its old line, which can stay open here long after it died: that one goes.
    for (const old of this.#people()) {
      if (old.id !== connection.id) continue;
      const was = old.state!.id;
      old.setState(null);
      this.#door.left(was);
      this.#tell({ type: "studio:left", id: was });
      old.close(1000, "replaced");
    }
    // Agents count among the people: the new connection isn't yet.
    if (this.#peers().length >= MAX_PEOPLE) {
      this.#send(connection, { type: "studio:refused", reason: `This shared scene is full (${MAX_PEOPLE} people).` });
      connection.close(4000, "full");
      return;
    }
    // Identity is the room's to give: a client chooses conn.id, so it isn't trusted.
    const taken = new Set(this.#peers().map((p) => p.color));
    const color = PEER_COLORS.find((c) => !taken.has(c)) ?? PEER_COLORS[this.#peers().length % PEER_COLORS.length]!;
    const you: Peer = { id: crypto.randomUUID(), name: "Guest", color, selection: [] };
    if (by !== undefined) this.#cameBy(you.id, by);
    connection.setState(you);
    if (this.#doc) this.#touched();
    const name = this.#name();
    this.#send(connection, { type: "studio:welcome", you, doc: this.#doc, ...(name && { name }), seq: this.#seq, peers: this.#peers().filter((p) => p.id !== you.id), kept: this.#keptBy !== null, steps: true, share: this.#sharing() });
    this.#sayAgents(connection);
    this.#tell({ type: "studio:peer", peer: you }, connection);
  }

  /** Someone let in is gone: closed, or put out. */
  #gone(connection: Connection<Peer>) {
    this.sql`DELETE FROM offers WHERE connection = ${connection.id}`;
    this.#failCalls(connection.id, "The tab offering itself closed before it answered.");
    this.#writeBuckets.delete(connection.id);
    this.#presenceBuckets.delete(connection.id);
    this.#askedToReload.delete(connection.id);
    const id = connection.state?.id;
    if (!id) return;
    connection.setState(null);
    this.#door.left(id);
    this.#tell({ type: "studio:left", id });
  }

  override onClose(connection: Connection<Peer>) {
    // An old line of a tab that is back on another: what goes by its id is the new one's.
    if (this.#people().some((c) => c.id === connection.id && c.state!.id !== connection.state?.id)) return;
    this.#gone(connection);
  }

  override onMessage(connection: Connection<Peer>, raw: string | ArrayBuffer) {
    if (typeof raw !== "string") return;
    let message: ClientMessage;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isStudioMessage(parsed)) return;
      message = parsed as ClientMessage;
    } catch {
      return;
    }
    // Let go, the room takes nothing more from who was in it: a scene least of all.
    if (this.#expired) return;
    if (message.type === "studio:enter") return allowed(this.#presenceBuckets, connection.id, PRESENCE_RATE) ? this.#enter(connection, message) : undefined;
    // Nothing from one at the door, nor from one put out whose messages were on their way.
    const peer = connection.state;
    if (!peer?.id) return;
    if (message.type === "studio:init") {
      // Only an empty room takes a document, and only a whole one of a size it keeps.
      if (this.#doc) return this.#send(connection, { type: "studio:resync", doc: this.#doc, seq: this.#seq, reason: "this shared scene already had a scene" });
      migrateDocument(message.doc);
      const problem = documentProblem(message.doc);
      if (problem) {
        this.#send(connection, { type: "studio:refused", reason: `This scene can't be shared as it is: ${problem}.` });
        connection.close(4001, "malformed");
        return;
      }
      const size = JSON.stringify(message.doc).length;
      if (size > MAX_DOCUMENT) return this.#send(connection, { type: "studio:refused", reason: "This scene is too big to share yet." });
      if (Array.isArray(message.steps)) for (const s of message.steps.slice(0, MAX_STEPS)) if (typeof s?.writer === "string" && WRITER.test(s.writer) && Number.isInteger(s.n) && s.n > 0) this.#writers.set(s.writer, { last: s.n, at: Date.now(), stored: false });
      if (typeof message.owner === "string" && message.owner.length >= 16 && message.owner.length <= 128) this.sql`INSERT OR REPLACE INTO room_owner (id, token) VALUES (1, ${message.owner})`;
      const name = typeof message.name === "string" && message.name.trim().slice(0, MAX_SCENE_NAME);
      if (name) this.sql`INSERT OR REPLACE INTO room_name (id, name) VALUES (1, ${name})`;
      this.#hold(message.doc, size);
      // By its secret from here, so what it chooses for others in another tab doesn't put this one out.
      this.#enter(connection, { key: message.owner });
      this.#send(connection, { type: "studio:holding", seq: this.#seq });
      return;
    }
    if (message.type === "studio:presence") {
      // Over the rate, a presence update is simply dropped: the next one carries the same.
      if (!allowed(this.#presenceBuckets, connection.id, PRESENCE_RATE)) return;
      const next: Peer = {
        ...(structuredClone(peer) as Peer),
        ...(typeof message.name === "string" && { name: message.name.slice(0, MAX_NAME) || "Guest" }),
        ...(Array.isArray(message.selection) && { selection: message.selection.filter((s) => typeof s === "string" && s.length <= 64).slice(0, MAX_SHOWN_SELECTION) }),
        ...(validView(message.view) && { view: message.view }),
      };
      connection.setState(next);
      this.#tell({ type: "studio:peer", peer: next }, connection);
      return;
    }
    if (message.type === "studio:share") {
      if (!allowed(this.#writeBuckets, connection.id, WRITE_RATE)) return;
      if (!this.#door.isSecret(message.owner)) return this.#send(connection, { type: "studio:notice", text: this.#keptBy !== null ? "This scene is kept in someone's scenes: who may open it is changed there." : "Only the browser that shared this scene can change who may open it." });
      if ((message.access !== undefined && message.access !== "edit" && message.access !== "view") || (message.copies !== undefined && typeof message.copies !== "boolean")) return;
      // By its secret, so it stays in whatever it chooses.
      this.#enter(connection, { key: message.owner });
      this.#share({ access: message.access, copies: message.copies, newLink: message.newLink === true });
      return;
    }
    if (message.type === "studio:undoAgent" && typeof message.id === "string") {
      if (allowed(this.#writeBuckets, connection.id, WRITE_RATE)) {
        const undone = this.#undoAgent(message.id, typeof message.seq === "number" ? message.seq : undefined);
        if (!undone.label) this.#send(connection, { type: "studio:notice", text: undone.problem ? `That agent's step wasn't taken back: ${undone.problem}.` : "That agent has no step to take back." });
      }
      return;
    }
    if (message.type === "studio:pauseAgents") {
      if (!allowed(this.#writeBuckets, connection.id, WRITE_RATE)) return;
      const owner = this.sql<{ token: string }>`SELECT token FROM room_owner WHERE id = 1`[0]?.token;
      if (!owner || message.owner !== owner) {
        // Not everyone's agents, but one's own.
        const who = this.#door.whose(peer.id);
        if (who !== undefined) this.#door.holdAgents(who, message.paused === true);
        return;
      }
      if (message.paused) this.sql`INSERT OR REPLACE INTO room_paused (id) VALUES (1)`;
      else this.sql`DELETE FROM room_paused`;
      return;
    }
    if (message.type === "studio:offer") {
      if (!allowed(this.#writeBuckets, connection.id, WRITE_RATE)) return;
      // Only the tab that shared the scene lends itself to all: a guest's offer would choose what every agent here is told. Who is in by a pass
      // lends theirs to their own agents.
      const owner = this.sql<{ token: string }>`SELECT token FROM room_owner WHERE id = 1`[0]?.token;
      const owned = !!owner && message.owner === owner;
      if (message.tools !== null && !owned && this.#door.whose(peer.id) === undefined) return this.#send(connection, { type: "studio:notice", text: "Only the tab that shared this scene can let agents use it." });
      return this.#offer(connection, structuredClone(peer) as Peer, message.tools, owned);
    }
    if (message.type === "studio:agents") {
      if (!allowed(this.#writeBuckets, connection.id, WRITE_RATE)) return;
      const who = this.#door.whose(peer.id);
      if (who === undefined || !this.#doc) return this.#sayAgents(connection);
      if (message.give !== true) return this.#endAgents(who, () => this.#door.endAgents(who));
      const { key } = this.#door.letAgents(who);
      for (const c of this.#people()) if (this.#door.whose(c.state!.id) === who) this.#sayAgents(c, c === connection ? key : undefined);
      return;
    }
    if (message.type === "studio:agentResult" && typeof message.call === "number") {
      // Only the tab that offered itself answers the calls handed to it.
      const waiting = this.#tabCalls.get(message.call);
      if (waiting?.to !== connection.id) return;
      waiting.done(message.result && Array.isArray(message.result.content) ? message.result : { isError: true, content: [{ type: "text", text: "The tab answered with nothing." }] });
      this.#tabCalls.delete(message.call);
      return;
    }
    if (message.type === "studio:steps") return this.#steps(connection, peer, message);
    if (message.type === "studio:writes" && this.#doc && Array.isArray(message.writes) && message.writes.length) this.#writes(connection, peer, message.writes);
  }

  /**
   * A tab offers itself to the room's agents (Share: "Let agents use this tab"), or stops: to all of them by the secret of the browser that shared the
   * scene (`owned`), else to its person's own. One tab at a time for each: the newest offer takes over. Its tools are listed to agents beside the room's own, and the calls the room can't run itself
   * (a script, a picture) go to it; its edits reach the room as its owner's do.
   */
  #offer(connection: Connection<Peer>, peer: Peer, tools: OfferedToolInfo[] | null, owned: boolean) {
    if (tools === null) {
      this.sql`DELETE FROM offers WHERE connection = ${connection.id}`;
      this.#failCalls(connection.id, "The tab stopped offering itself to agents before it answered.");
      if (peer.offering) this.#setOffering(connection, peer, false);
      return;
    }
    if (!Array.isArray(tools) || tools.length > MAX_OFFERED) return;
    const kept = tools.filter((t) => t && typeof t.name === "string" && LENT_TOOLS.has(t.name) && typeof t.description === "string").map((t) => ({ name: t.name, description: t.description.slice(0, 4000), inputSchema: t.inputSchema ?? { type: "object" }, ...(t.readOnly && { readOnly: true }) }));
    const text = JSON.stringify(kept);
    if (text.length > MAX_OFFER_SIZE) return;
    const who = this.#door.whose(peer.id);
    const sameAgents = (c: Connection<Peer>) => (who !== undefined && this.#door.whose(c.state!.id) === who) || (owned && !!this.#offerOf(c)?.owned);
    for (const other of this.getConnections<Peer>()) if (other.id !== connection.id && other.state?.offering && sameAgents(other)) {
      this.sql`DELETE FROM offers WHERE connection = ${other.id}`;
      this.#failCalls(other.id, "Another tab took over offering itself to agents before this one answered.");
      this.#setOffering(other, structuredClone(other.state) as Peer, false);
    }
    this.sql`INSERT OR REPLACE INTO offers (connection, tools, owned) VALUES (${connection.id}, ${text}, ${owned ? 1 : 0})`;
    this.#setOffering(connection, peer, true);
  }

  #setOffering(connection: Connection<Peer>, peer: Peer, offering: boolean) {
    const next: Peer = { ...(structuredClone(peer) as Peer), offering };
    if (!offering) delete next.offering;
    connection.setState(next);
    this.#tell({ type: "studio:peer", peer: next });
  }

  /** Calls handed to a tab that will no longer answer them get their answer now, not at the timeout. */
  #failCalls(connectionId: string, text: string) {
    for (const [call, waiting] of this.#tabCalls)
      if (waiting.to === connectionId) {
        this.#tabCalls.delete(call);
        waiting.done({ isError: true, content: [{ type: "text", text }] });
      }
  }

  #offerOf(c: Connection<Peer>): { tools: string; owned: number } | undefined {
    return c.state?.offering ? this.sql<{ tools: string; owned: number }>`SELECT tools, owned FROM offers WHERE connection = ${c.id}`[0] : undefined;
  }
  /** The tab offering itself to an agent, and its tools: that of the person whose agent it is (`by`), else the one offered to all; none when no tab does. */
  #offeringTab(by?: string): { connection: Connection<Peer>; tools: OfferedToolInfo[] } | null {
    let toAll: { connection: Connection<Peer>; tools: string } | undefined;
    for (const c of this.getConnections<Peer>()) {
      const offer = this.#offerOf(c);
      if (!offer) continue;
      if (by !== undefined && this.#door.whose(c.state!.id) === by) return { connection: c, tools: JSON.parse(offer.tools) as OfferedToolInfo[] };
      if (offer.owned) toAll = { connection: c, tools: offer.tools };
    }
    return toAll ? { ...toAll, tools: JSON.parse(toAll.tools) as OfferedToolInfo[] } : null;
  }

  /** An agent's call run in the offering tab: handed down its connection, its answer awaited. */
  #callTab(connection: Connection<Peer>, name: string, args: Record<string, unknown>, agent: string): Promise<ToolAnswer> {
    // A few at a time: each is a script or a picture in someone's tab.
    if ([...this.#tabCalls.values()].filter((w) => w.to === connection.id).length >= MAX_TAB_CALLS) return Promise.resolve({ isError: true, content: [{ type: "text", text: `The tab lending itself is busy with ${MAX_TAB_CALLS} calls already; wait for one to finish.` }] });
    const call = ++this.#tabCallSeq;
    // A call that says how long it waits (frame_window's `waitSeconds`, a render) is given that, and a little more.
    const ms = typeof args.waitSeconds === "number" && args.waitSeconds > 0 ? Math.max(TAB_CALL_MS, Math.min(args.waitSeconds, 1800) * 1000 + 10_000) : TAB_CALL_MS;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#tabCalls.delete(call);
        resolve({ isError: true, content: [{ type: "text", text: `The tab offering itself didn't answer within ${ms / 1000} s.` }] });
      }, ms);
      this.#tabCalls.set(call, {
        to: connection.id,
        done: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
      });
      this.#send(connection, { type: "studio:agentCall", call, name, args, agent });
    });
  }

  /** MCP over HTTP, at /agents/scene-room/<id>/mcp: an agent's calls, a JSON answer each. The room's link is its key, as for people, or a key of its own (door.ts). */
  override async onRequest(request: Request): Promise<Response> {
    if (!new URL(request.url).pathname.endsWith("/mcp")) return new Response("Not found", { status: 404 });
    // A page elsewhere doesn't get to drive a room through a visitor's browser.
    if (!sameSite(request.headers.get("origin"), request.url)) return new Response("Forbidden", { status: 403 });
    if (request.method !== "POST") return new Response("POST JSON-RPC to this address.", { status: 405, headers: { allow: "POST" } });
    const text = await request.text();
    if (text.length > MAX_REQUEST) return new Response("Too large", { status: 413 });
    let call: McpCall;
    try {
      call = JSON.parse(text);
      if (typeof call !== "object" || call === null || Array.isArray(call)) throw new Error("not a call");
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not a JSON-RPC call" } }, { status: 400 });
    }
    // A notification has no answer.
    if (call.id === undefined) return new Response(null, { status: 202 });
    const { access, ended } = this.#agentRight(request);
    if (this.#doc && access === "none") return Response.json({ jsonrpc: "2.0", id: call.id, error: { code: -32000, message: ended ? ENDED : PRIVATE } });
    if (!speaksModern(request.headers.get(VERSION_HEADER), call)) return this.#answerCall(request, call);
    if (!this.#doc) return Response.json({ jsonrpc: "2.0", id: call.id, error: { code: -32000, message: this.#noScene() } });
    // Asking what is here is how it arrives, as initialize is: people see it. A full room refuses it at its first call.
    if (call.method === "server/discover") {
      const session = await modernSession(request, call);
      // Asked again: what it may do can have ended meanwhile.
      const now = this.#agentRight(request);
      if (now.access === "edit") this.#joinAgent(session, clientName(call), now.by);
    }
    const { status, body } = await answerModern(call, (name) => request.headers.get(name), {
      name: "3js-studio-room",
      instructions: ROOM_INSTRUCTIONS,
      skill: () => (guide ??= guideSkill(GUIDE_FILES)),
      tools: async (c) => (await this.#answerCall(request, c, await modernSession(request, c))).json<RpcAnswer>(),
    });
    return Response.json(body, { status });
  }

  /** What an agent may do, by what its request brings: the word its address has after `link=`, as the link does, and a key as a bearer. */
  #agentRight(request: Request) {
    const key = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    return this.#door.agentRight({ key, link: request.headers.get(LINK_HEADER) ?? new URL(request.url).searchParams.get("link") });
  }
  /** Why an agent whose call took a while may not have its answer any more; null while it may. */
  #shutSince(request: Request): string | null {
    const { access, ended } = this.#agentRight(request);
    return access === "edit" ? null : access === "view" ? VIEW_ONLY : ended ? ENDED : PRIVATE;
  }

  /** An agent's call where it may only look: the tools that read, on the scene alone. It is nobody in the room, and no tab is lent to it. */
  #answerLooking(call: McpCall): Response {
    const answer = (body: object) => Response.json({ jsonrpc: "2.0", id: call.id ?? null, ...body });
    const said = (text: string, isError = false) => answer({ result: { ...(isError && { isError }), content: [{ type: "text", text }] } });
    if (call.method === "ping") return answer({ result: {} });
    if (call.method === "initialize") return answer({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "3js-studio-room", version: "1.0.0" }, instructions: `${VIEW_ONLY} Its tools here only read.` } });
    if (call.method === "tools/list") return answer({ result: { tools: [GUIDE_TOOL, ...TOOLS.filter((t) => !t.writes)].map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true } })) } });
    if (call.method !== "tools/call") return answer({ error: { code: -32601, message: `There is no method ${call.method}.` } });
    if (call.params?.name === GUIDE_TOOL.name) return answer({ result: readGuide(GUIDE_FILES, call.params.arguments?.note) });
    const tool = toolByName(call.params?.name ?? "");
    if (!tool || tool.writes) return said(`${VIEW_ONLY} ${call.params?.name} isn't among what you can do here.`, true);
    if (!allowed(this.#writeBuckets, "looking", LOOK_RATE)) return said("Too many calls from who is looking at this scene; wait a moment.", true);
    try {
      const draft = new Draft(shownDocument(this.#doc!));
      const result = runTool(tool, draft, call.params?.arguments ?? {});
      return draft.writes.length ? said(VIEW_ONLY, true) : said(JSON.stringify(result));
    } catch (error) {
      return said(error instanceof Error ? error.message : String(error), true);
    }
  }

  /** One call of the revision with `initialize`; `modern` is the agent's key when the later one's request brought it. */
  async #answerCall(request: Request, call: McpCall, modern?: string): Promise<Response> {
    const answer = (result: unknown, headers?: HeadersInit) => Response.json({ jsonrpc: "2.0", id: call.id ?? null, result }, { headers });
    // An unknown session answers 404, as MCP says, so a client starts a new one by itself.
    const refuse = (code: number, message: string) => Response.json({ jsonrpc: "2.0", id: call.id ?? null, error: { code, message } }, { status: code === -32001 ? 404 : 200 });
    const full = () => (this.#agents.size >= MAX_AGENTS ? `This shared scene already has its ${MAX_AGENTS} agents at work; try again when one has finished.` : `This shared scene is full (${MAX_PEOPLE} people).`);
    const { access, by, ended } = this.#agentRight(request);
    if (this.#doc && access !== "edit") return access === "view" ? this.#answerLooking(call) : refuse(-32000, ended ? ENDED : PRIVATE);
    if (call.method === "ping") return answer({});
    if (call.method === "initialize") {
      // A room nobody has shared a scene into has nothing to work on: no agent session is made for it.
      if (!this.#doc) return refuse(-32000, this.#noScene());
      const session = crypto.randomUUID();
      if (!this.#joinAgent(session, call.params?.clientInfo?.name, by)) return refuse(-32000, full());
      return answer(
        {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "3js-studio-room", version: "1.0.0" },
          instructions: ROOM_INSTRUCTIONS,
        },
        { "mcp-session-id": session },
      );
    }
    if (call.method === "tools/list") {
      const own = new Set([...TOOLS.map((t) => t.name), "undo_my_last_step", "add_image", GUIDE_TOOL.name]);
      const tab = this.#offeringTab(by);
      const preferred = new Set((tab?.tools ?? []).filter((t) => TAB_PREFERRED.has(t.name)).map((t) => t.name));
      const inTab = (tab?.tools ?? []).filter((t) => !own.has(t.name) || preferred.has(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !!t.readOnly } }));
      return answer({
        tools: [
          { ...GUIDE_TOOL, annotations: { readOnlyHint: true } },
          ...inTab,
          ...TOOLS.filter((t) => !preferred.has(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !t.writes } })),
          { name: "undo_my_last_step", description: "Takes back your own last step made through the room's own tools, whatever anyone has done since. A run_script or another call a lending tab ran is taken back in that tab (its owner's Ctrl+Z): rebuild over it instead. `step`: the one your edit's answer named, where it named one.", inputSchema: { type: "object", properties: { step: { type: "string" } } } },
          {
            name: "add_image",
            description: "Fetches an image by its https address (an HDR or EXR sky, a PNG or JPEG texture; at most 48 MB) and keeps it with the shared scene. Returns its key: give it to a Dome light's `image`, or to a bitmap map's `asset` in create_material's maps.",
            inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
            // It changes nothing in the scene, but keeps a file for good: a client asks before running it.
            annotations: { readOnlyHint: false },
          },
        ],
      });
    }
    if (call.method !== "tools/call") return refuse(-32601, `There is no method ${call.method}.`);
    const fail = (message: string) => answer({ isError: true, content: [{ type: "text", text: message }] });
    if (call.params?.name === GUIDE_TOOL.name) return answer(readGuide(GUIDE_FILES, call.params.arguments?.note));
    if (!this.#doc) return fail(this.#noScene());
    // Stop pressed in the tab that shared the scene: every agent waits.
    if (this.sql`SELECT id FROM room_paused`.length || (by !== undefined && this.#door.agentsHeld(by))) return fail("The person watching pressed Stop to take over: wait until they press Resume, then carry on.");
    // A session begins with initialize: one made up on the spot isn't a way to fill the room. Without one, an agent is the room's one anonymous agent.
    const session = modern ?? request.headers.get("mcp-session-id") ?? "anonymous";
    if (!modern && session !== "anonymous" && !this.#agents.has(session)) return refuse(-32001, "Unknown session: start with initialize.");
    const agent = this.#joinAgent(session, modern && clientName(call), by);
    if (!agent) return fail(full());
    agent.last = Date.now();
    this.#touched();
    this.sql`UPDATE agents SET last = ${agent.last} WHERE session = ${session}`;
    if (!allowed(this.#writeBuckets, session, WRITE_RATE)) return fail("Too many edits at once; wait a moment.");
    const name = call.params?.name ?? "";
    if (name === "undo_my_last_step") {
      const named = /^([\w-]+):(\d+)$/.exec(String(call.params?.arguments?.step ?? ""));
      // Without a session, "your last step" could be another agent's of the same client.
      if (modern && !named) return fail("Name the step to take back: `step`, as your edit's answer gave it.");
      const undone = named ? this.#undoAgent(named[1]!, Number(named[2]), true) : this.#undoAgent(agent.peer.id);
      return answer({ content: [{ type: "text", text: undone.label ? `Took back ${undone.label}.` : undone.problem ? `It couldn't be taken back: ${undone.problem}.` : "Nothing to take back." }] });
    }
    if (name === "add_image") {
      // As many as uploads from one address, counted by the agent.
      const { success } = await this.env.FILE_UPLOADS.limit({ key: `agent:${session}` });
      if (!success) return fail("Too many images at once; try again in a minute.");
      // One at a time in a room: an image is held in the room's memory while it is hashed.
      if (this.#fetching) return fail("The room is fetching another image; try again in a moment.");
      this.#fetching = true;
      let got: Awaited<ReturnType<typeof fetchImage>>;
      try {
        got = await fetchImage(this.env, this.name, request.headers.get("cf-connecting-ip") ?? "local", String(call.params?.arguments?.url ?? ""), request.url);
      } finally {
        this.#fetching = false;
      }
      // It took a while: what it brought may let it do less by now.
      const shut = this.#shutSince(request);
      if (shut) return fail(shut);
      return "problem" in got ? fail(`The image wasn't added: ${got.problem}.`) : answer({ content: [{ type: "text", text: JSON.stringify(got) }] });
    }
    // A tool a lending tab answers better than the room (its script_reference knows the page's materials) goes to the tab.
    const tool = TAB_PREFERRED.has(name) && this.#offeringTab(by)?.tools.some((t) => t.name === name) ? undefined : toolByName(name);
    if (!tool) {
      // Not the room's: the tab offering itself runs it (a script in its sandbox, a picture of its views).
      const tab = this.#offeringTab(by);
      if (!tab?.tools.some((t) => t.name === name))
        return refuse(-32602, `There is no tool ${name}.${tab ? "" : " Scripts and pictures run in a tab that offers itself to agents (Share: Let agents use this tab); none does now."}`);
      // Its edits reach the room as the tab owner's: there is no room step to undo beside it.
      agent.peer = { ...agent.peer, step: { label: name.replaceAll("_", " "), inTab: true } };
      this.sql`UPDATE agents SET peer = ${JSON.stringify(agent.peer)} WHERE session = ${session}`;
      this.#tell({ type: "studio:peer", peer: agent.peer });
      agent.busy = (agent.busy ?? 0) + 1;
      try {
        const got = await this.#callTab(tab.connection, name, call.params?.arguments ?? {}, agent.peer.name);
        const shut = this.#shutSince(request);
        return shut ? fail(shut) : answer(got);
      } finally {
        agent.busy = (agent.busy ?? 1) - 1;
        agent.last = Date.now();
        this.sql`UPDATE agents SET last = ${agent.last} WHERE session = ${session}`;
      }
    }
    const draft = new Draft(this.#doc);
    let step: string | undefined;
    let result: unknown;
    try {
      result = runTool(tool, draft, call.params?.arguments ?? {});
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    if (draft.writes.length) {
      const before = draft.writes.map((w) => ({ path: w.path, before: structuredClone(peek(this.#doc!, w.path)) }));
      const problem = this.#commit(draft.writes, agent.peer.id, JSON.stringify(draft.writes).length);
      if (problem) return fail(`The room refused it: ${problem}`);
      // Named for what it acted on too, where the call says: "create material Blue Glass".
      const args = call.params?.arguments ?? {};
      const what = [args.name, args.node, args.type].find((v) => typeof v === "string" && v);
      const label = `${name.replaceAll("_", " ")}${what ? ` ${String(what).slice(0, MAX_NAME)}` : ""}`;
      const seq = this.#keepStep(agent, label, before.map((b, k) => ({ path: b.path, before: b.before, after: draft.writes[k]!.value }) as Change));
      // What it just touched shows as its selection, in its colour, and the step by its name.
      const touched = [...new Set(draft.writes.map((w) => /^node:([^/]+)/.exec(w.path)?.[1]).filter((id): id is string => !!id && !!this.#doc!.nodes[id]))];
      agent.peer = { ...agent.peer, ...(touched.length ? { selection: touched } : {}), step: { label, seq } };
      step = `${agent.peer.id}:${seq}`;
      this.sql`UPDATE agents SET peer = ${JSON.stringify(agent.peer)} WHERE session = ${session}`;
      this.#tell({ type: "studio:peer", peer: agent.peer });
    }
    return answer({ content: [{ type: "text", text: JSON.stringify(result) }, ...(modern && step ? [{ type: "text", text: `step: ${step}` }] : [])] });
  }

  /** Keeps a step, in storage too unless it is too big to hold, in which case it lasts while the room is awake. */
  #keepStep(agent: AgentPeer, label: string, changes: Change[]): number {
    const seq = Math.max(agent.steps.at(-1)?.seq ?? 0, agent.lastSeq ?? 0) + 1;
    agent.lastSeq = seq;
    agent.steps.push({ seq, label, changes });
    // Too big to hold, it is held as a mark: after a sleep its undo is refused, rather than an older step taken back for it.
    const data = JSON.stringify({ label, changes });
    this.sql`INSERT INTO agent_steps (session, seq, data) VALUES (${agent.session}, ${seq}, ${data.length < PART ? data : JSON.stringify({ label, changes: null })})`;
    if (agent.steps.length > 100) {
      const gone = agent.steps.shift()!;
      this.sql`DELETE FROM agent_steps WHERE session = ${agent.session} AND seq = ${gone.seq}`;
    }
    return seq;
  }

  /** The agent of a session, joining it if it is new; null when the room is full. `by`: whose key it came by, if it was one. */
  #joinAgent(session: string, name?: string, by?: string): AgentPeer | null {
    const agent = this.#agents.get(session) ?? this.#newAgent(session, name);
    if (agent && by !== undefined) this.#door.came(agent.peer.id, by);
    return agent;
  }
  #newAgent(session: string, name?: string): AgentPeer | null {
    // Each new session is one more person: the same limit as for connections, and at most a few agents. Full, the agent
    // quiet longest (two minutes or more) gives its seat: an agent's helpers often start a session each, and the room
    // filled with its own past sessions, refusing it as "This shared scene is full (16 people)".
    if (this.#peers().length >= MAX_PEOPLE || this.#agents.size >= MAX_AGENTS) {
      // Quiet since its last call ended, and not inside one (a long render read as quiet).
      const quietest = [...this.#agents.values()].filter((a) => !a.busy).sort((a, b) => a.last - b.last)[0];
      if (!quietest || Date.now() - quietest.last < 120_000) return null;
      this.#dropAgent(quietest.session, quietest.peer.id);
    }
    const taken = new Set(this.#peers().map((p) => p.color));
    const color = PEER_COLORS.find((c) => !taken.has(c)) ?? PEER_COLORS[this.#peers().length % PEER_COLORS.length]!;
    const agent: AgentPeer = { session, last: Date.now(), steps: [], peer: { id: crypto.randomUUID(), name: (name || "Agent").slice(0, MAX_NAME), color, selection: [], agent: true } };
    this.#agents.set(session, agent);
    this.sql`INSERT OR REPLACE INTO agents (session, peer, last) VALUES (${session}, ${JSON.stringify(agent.peer)}, ${agent.last})`;
    this.#tell({ type: "studio:peer", peer: agent.peer });
    void this.schedule(AGENT_IDLE, "dropAgentIfIdle", { session, id: agent.peer.id });
    return agent;
  }

  /** Scheduled: an agent quiet for a while leaves the people's list, and its steps with it. */
  async dropAgentIfIdle({ session, id }: { session: string; id: string }) {
    const agent = this.#agents.get(session);
    if (agent && Date.now() - agent.last < AGENT_IDLE * 1000) return void (await this.schedule(AGENT_IDLE, "dropAgentIfIdle", { session, id }));
    this.#dropAgent(session, id);
  }

  #dropAgent(session: string, id: string) {
    this.#agents.delete(session);
    this.#door.left(id);
    this.#writeBuckets.delete(session);
    this.sql`DELETE FROM agents WHERE session = ${session}`;
    this.sql`DELETE FROM agent_steps WHERE session = ${session}`;
    this.#tell({ type: "studio:left", id });
  }

  /**
   * Puts back what an agent's last step changed, whatever anyone has done since: what has gone since is passed over, as
   * `SceneModel`'s undo does. A step the room can't take back (it would break the document) stays the agent's last.
   */
  /** Whether an image is being fetched for an agent (`add_image`). */
  #fetching = false;

  #undoAgent(id: string, seq?: number, older = false): { label?: string; problem?: string } {
    const agent = [...this.#agents.values()].find((a) => a.peer.id === id);
    // `older`: the step named, whichever came after it, for agents that share this place in the room.
    const step = older ? agent?.steps.find((s) => s.seq === seq) : agent?.steps.at(-1);
    if (!agent || !this.#doc) return {};
    // Its newest step ran in a lent tab: an Undo without the step it was shown beside would take back an older one.
    if (seq === undefined && agent.peer.step?.inTab) return { problem: "its last step ran in the tab that lends itself, whose owner can undo it there (Ctrl+Z)" };
    if (!step) return {};
    // The step someone saw and clicked Undo beside, not one that landed since.
    if (seq !== undefined && step.seq !== seq) return { problem: "it has taken another step since; its line shows the newest" };
    if (!step.changes) {
      // Let go, so the steps before it can still be taken back.
      agent.steps.splice(agent.steps.indexOf(step), 1);
      this.sql`DELETE FROM agent_steps WHERE session = ${agent.session} AND seq = ${step.seq}`;
      return { problem: "that step was too big to keep while the room slept, so it stays; the next undo takes back the one before it" };
    }
    const draft = new Draft(this.#doc);
    const writes: Write[] = [...step.changes].reverse().flatMap((c) => {
      try {
        draft.set(c.path, c.before);
        // A list others have added to since keeps what they added.
        return [writeOf(c.path, c.before, c.after)];
      } catch {
        return [];
      }
    });
    const problem = writes.length ? this.#commit(writes, id, JSON.stringify(writes).length) : null;
    if (problem) return { problem };
    agent.steps.splice(agent.steps.indexOf(step), 1);
    this.sql`DELETE FROM agent_steps WHERE session = ${agent.session} AND seq = ${step.seq}`;
    agent.peer = { ...agent.peer, step: { label: step.label, seq: step.seq, undone: true } };
    this.sql`UPDATE agents SET peer = ${JSON.stringify(agent.peer)} WHERE session = ${agent.session}`;
    this.#tell({ type: "studio:peer", peer: agent.peer });
    return { label: step.label };
  }

  /**
   * Applies a batch for the room, whole or not at all, stores and sends it; what went wrong if it didn't. `from`, whose steps it
   * holds, from which up to which, and where they came from: that one is told so, not sent its own writes back.
   */
  #commit(writes: Write[], by: string, incoming: number, from?: { writer: string; first: number; upTo: number; connection: Connection }): string | null {
    const doc = this.#doc!;
    const applied: Change[] = [];
    let problem: string | null = null;
    // The running size only grows between snapshots, so the real one decides, and is the one said.
    const holds = this.#size + incoming > MAX_DOCUMENT ? JSON.stringify(doc).length : 0;
    if (holds && holds + incoming > MAX_DOCUMENT) return `the shared scene would be over its ${MAX_DOCUMENT / 1_000_000} MB (it holds ${(holds / 1_000_000).toFixed(1)} MB; this change adds about ${(incoming / 1_000_000).toFixed(1)} MB): make lighter meshes, or fewer`;
    // As they come to in the room's scene: the packs it names grow, and a list two people changed at once has both changes.
    const written: Write[] = [];
    for (const w of writes) {
      if (typeof w?.path !== "string") {
        problem = "a write without a path";
        break;
      }
      try {
        const r = resolved(doc, w);
        applied.push(write(doc, r.path, r.value as never));
        written.push(r);
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
        break;
      }
    }
    // A check that throws (a malformed write it didn't foresee) refuses the batch like a problem it found.
    try {
      problem ??= documentProblem(doc);
    } catch (error) {
      problem = `the scene would be malformed: ${error instanceof Error ? error.message : String(error)}`;
    }
    const text = problem ? "" : JSON.stringify(written);
    if (!problem) {
      try {
        const seq = this.#seq + 1;
        this.ctx.storage.transactionSync(() => parts(text).forEach((part, k) => this.sql`INSERT INTO write_parts (seq, part, data, writer, step) VALUES (${seq}, ${k}, ${part}, ${from?.writer ?? null}, ${from?.upTo ?? null})`));
        this.#seq = seq;
      } catch (error) {
        problem = `the room couldn't store it: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    if (problem) {
      // The whole batch is taken back.
      for (const change of applied.reverse()) apply(doc, change, "back");
      return problem;
    }
    this.#size += incoming;
    this.#touched();
    if (from) this.#writers.set(from.writer, { last: from.upTo, at: Date.now(), stored: false });
    if (++this.#sinceSnapshot >= COMPACT_EVERY) {
      // The log still holds every batch: a snapshot that fails is tried again at the next batch.
      try {
        this.#snapshot();
      } catch (error) {
        console.error("SceneRoom: the snapshot failed, the log kept", error);
      }
    }
    // To everyone: each client applies the room's order. (`text` is the writes, put into the message as they are.)
    // The one they came from is left out by itself, not by its id: a tab back after a break has the id of its old line, still open here.
    const said = `${JSON.stringify({ type: "studio:writes", by, seq: this.#seq }).slice(0, -1)},"writes":${text}}`;
    for (const c of this.#people())
      if (!from || c.state!.id !== by) {
        try {
          c.send(said);
        } catch {
          // Closing.
        }
      }
    if (from) this.#send(from.connection, { type: "studio:done", writer: from.writer, from: from.first, upTo: from.upTo, seq: this.#seq, ...(written.some((w, k) => w !== writes[k]) && { writes: written }) });
    return null;
  }

  /** Numbered steps: those the room hasn't had yet, each applied whole or refused by itself, and their writer told. */
  #steps(connection: Connection, peer: { id: string }, { writer, after, steps }: Extract<ClientMessage, { type: "studio:steps" }>) {
    if (!this.#doc || typeof writer !== "string" || !WRITER.test(writer) || !Number.isInteger(after)) return;
    if (!Array.isArray(steps) || !steps.length || steps.length > MAX_STEPS || !steps.every((s, k) => Number.isInteger(s?.n) && s.n > (steps[k - 1]?.n ?? 0) && Array.isArray(s.writes))) return;
    const last = this.#writers.get(writer)?.last ?? 0;
    // Too many at once, or after some the room didn't take: none of them, and all come again.
    if (after > last || !allowed(this.#writeBuckets, connection.id, WRITE_RATE)) return this.#send(connection, { type: "studio:again", writer });
    const had = steps.findLast((s) => s.n <= last);
    if (had) {
      for (const r of this.sql<{ step: number; reason: string }>`SELECT step, reason FROM refusals WHERE writer = ${writer} AND step >= ${steps[0]!.n} AND step <= ${had.n} ORDER BY step`) this.#send(connection, { type: "studio:dropped", writer, n: r.step, reason: r.reason });
      this.#send(connection, { type: "studio:done", writer, from: steps[0]!.n, upTo: had.n, seq: this.#seq, had: true });
    }
    let tries = 0;
    const commit = (some: readonly Step[]) => {
      tries++;
      const writes = some.flatMap((s) => s.writes);
      return this.#commit(writes, peer.id, JSON.stringify(writes).length, { writer, first: some[0]!.n, upTo: some.at(-1)!.n, connection });
    };
    takeSteps(steps.filter((s) => s.n > last), commit, ({ n }, problem) => {
      const reason = problem.slice(0, 500);
      // Kept, as the answer can be lost on its way like any other.
      this.sql`INSERT OR REPLACE INTO refusals (writer, step, reason) VALUES (${writer}, ${n}, ${reason})`;
      this.sql`DELETE FROM refusals WHERE rowid <= last_insert_rowid() - ${MAX_REFUSALS}`;
      this.sql`INSERT OR REPLACE INTO writers (writer, last, at) VALUES (${writer}, ${n}, ${Date.now()})`;
      this.#writers.set(writer, { last: n, at: Date.now(), stored: true });
      this.#send(connection, { type: "studio:dropped", writer, n, reason });
    });
    // Finding a refused one checks the scene several times: each counts.
    const bucket = this.#writeBuckets.get(connection.id);
    if (bucket) bucket.tokens -= Math.max(0, tries - 1);
  }

  /** A batch from a tab of before steps were numbered. */
  #writes(connection: Connection, peer: { id: string }, writes: Write[]) {
    const doc = this.#doc!;
    if (!this.#askedToReload.has(connection.id)) {
      this.#askedToReload.add(connection.id);
      this.#send(connection, { type: "studio:notice", text: UPDATED });
    }
    // The bound is pessimistic (a write may replace more than it adds): measure before refusing.
    const problem = allowed(this.#writeBuckets, connection.id, WRITE_RATE) ? this.#commit(writes, peer.id, JSON.stringify(writes).length) : "too many edits at once";
    // The sender sees the room's scene again. The reason takes the place of what it was told above, so it says that too.
    if (problem) this.#send(connection, { type: "studio:resync", doc, seq: this.#seq, reason: `${problem}. ${UPDATED}` });
  }

  #snapshot() {
    const text = JSON.stringify(this.#doc);
    this.#size = text.length;
    this.ctx.storage.transactionSync(() => {
      this.sql`DELETE FROM snapshot_parts`;
      parts(text).forEach((part, k) => this.sql`INSERT INTO snapshot_parts (part, data) VALUES (${k}, ${part})`);
      this.sql`INSERT OR REPLACE INTO snapshot_seq (id, seq) VALUES (1, ${this.#seq})`;
      this.sql`DELETE FROM write_parts WHERE seq <= ${this.#seq}`;
      // Whose steps the log held goes on in a table of its own, the latest of them.
      for (const [writer, w] of this.#writers) if (!w.stored) this.sql`INSERT OR REPLACE INTO writers (writer, last, at) VALUES (${writer}, ${w.last}, ${w.at})`;
      if (this.#writers.size > MAX_WRITERS) {
        this.sql`DELETE FROM writers WHERE writer NOT IN (SELECT writer FROM writers ORDER BY at DESC LIMIT ${MAX_WRITERS / 2})`;
        this.sql`DELETE FROM refusals WHERE writer NOT IN (SELECT writer FROM writers)`;
      }
    });
    const keep = [...this.#writers].sort((a, b) => b[1].at - a[1].at).slice(0, this.#writers.size > MAX_WRITERS ? MAX_WRITERS / 2 : undefined);
    this.#writers = new Map(keep.map(([writer, w]) => [writer, { ...w, stored: true }]));
    this.#sinceSnapshot = 0;
  }

  #peers(): Peer[] {
    return [...this.#people().map((c) => c.state as Peer), ...[...this.#agents.values()].map((a) => a.peer)];
  }

  #send(connection: Connection, message: ServerMessage) {
    connection.send(JSON.stringify(message));
  }
}
