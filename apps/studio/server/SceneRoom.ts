// A scene room: one shared scene, one Durable Object (an Agents SDK Agent, which brings PartyKit's
// rooms: connections, broadcast, hibernating WebSockets, SQLite). It keeps the scene document,
// applies each client's batch of writes in order with the same path code the studio uses, checks
// the document is still whole (documentProblem), stores the batch, and sends it to everyone,
// the sender included: every client applies the room's order, so all end up with the room's
// scene (last writer wins per path). A batch that fails or breaks the document is taken back, and
// its sender gets the whole document.
//
// Storage: the document as of `seq` in `snapshot` (in parts: SQLite holds at most 2 MB a value),
// the batches since in `writes` (in parts too); every so many batches the snapshot catches up and
// the log is emptied.
//
// Limits, so shared links never pile up cost unnoticed: a scene of at most MAX_DOCUMENT characters,
// at most MAX_PEOPLE connections, a rate per connection for writes and presence, and a room nobody
// has edited for EXPIRE_AFTER_DAYS deletes itself (checked daily). Joining is rate limited per
// address in the Worker (index.ts).
import { apply, type Change, documentProblem, migrateDocument, type Path, peek, type SceneDocument, write } from "@3js-studio/scene";
import { type Editable, runTool, toolByName, TOOLS } from "@3js-studio/script";

import { fetchImage, roomKey } from "./files.ts";
import { releaseStored, roomHolding } from "./uploadBudget.ts";
import { sameSite } from "./origin.ts";
import { Agent, type Connection, type ConnectionContext } from "agents";

import { type ClientMessage, isStudioMessage, LENT_TOOLS, type OfferedToolInfo, PEER_COLORS, type Peer, type PeerViewData, type ServerMessage, type ToolAnswer, type Write } from "../src/lib/sync/protocol.ts";

/** About 5 MB of JSON: plenty for scenes made here (a box is a few hundred characters). */
const MAX_DOCUMENT = 5_000_000;
const MAX_PEOPLE = 16;
const EXPIRE_AFTER_DAYS = 30;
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

/** Batches kept in the log before the snapshot catches up. */
const COMPACT_EVERY = 500;
const MAX_NAME = 40;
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

/** A tool's edits, tried on a copy; the room takes them all or none. */
class Draft implements Editable {
  doc: SceneDocument;
  writes: Write[] = [];
  constructor(doc: SceneDocument) {
    this.doc = structuredClone(doc);
  }
  set(path: Path, value: unknown) {
    write(this.doc, path, value as never);
    this.writes.push({ path, value });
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
  #lastEdit = 0;
  #writeBuckets = new Map<string, { tokens: number; at: number }>();
  #presenceBuckets = new Map<string, { tokens: number; at: number }>();
  /** Whether room_meta holds a row yet. */
  #stored = false;
  #agents = new Map<string, AgentPeer>();
  /** Agents' calls handed to the offering tab, waiting for its answer. */
  #tabCalls = new Map<number, { to: string; done: (answer: ToolAnswer) => void }>();
  #tabCallSeq = 0;

  override async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS snapshot_parts (part INTEGER PRIMARY KEY, data TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS snapshot_seq (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS write_parts (seq INTEGER NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (seq, part))`;
    this.sql`CREATE TABLE IF NOT EXISTS room_meta (id INTEGER PRIMARY KEY CHECK (id = 1), last_edit INTEGER NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS agents (session TEXT PRIMARY KEY, peer TEXT NOT NULL, last INTEGER NOT NULL)`;
    // A tab's offered tools, by its connection: kept in storage, as the room may sleep between an agent's calls.
    this.sql`CREATE TABLE IF NOT EXISTS offers (connection TEXT PRIMARY KEY, tools TEXT NOT NULL)`;
    // The secret the tab that shared the scene keeps: only it may lend a tab to the room's agents.
    this.sql`CREATE TABLE IF NOT EXISTS room_owner (id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS room_paused (id INTEGER PRIMARY KEY CHECK (id = 1))`;
    this.sql`CREATE TABLE IF NOT EXISTS agent_steps (session TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (session, seq))`;
    for (const r of this.sql<{ session: string; peer: string; last: number }>`SELECT session, peer, last FROM agents`) {
      const steps = this.sql<{ seq: number; data: string }>`SELECT seq, data FROM agent_steps WHERE session = ${r.session} ORDER BY seq`.map((s) => ({ seq: s.seq, ...(JSON.parse(s.data) as { label: string; changes: Change[] }) }));
      this.#agents.set(r.session, { session: r.session, peer: JSON.parse(r.peer) as Peer, last: r.last, steps });
    }
    const stored = this.sql<{ last_edit: number }>`SELECT last_edit FROM room_meta WHERE id = 1`[0]?.last_edit;
    this.#stored = stored !== undefined;
    this.#lastEdit = stored ?? Date.now();
    const [head] = this.sql<{ seq: number }>`SELECT seq FROM snapshot_seq WHERE id = 1`;
    if (!head) return;
    this.#doc = JSON.parse(this.sql<{ data: string }>`SELECT data FROM snapshot_parts ORDER BY part`.map((r) => r.data).join("")) as SceneDocument;
    this.#seq = head.seq;
    // A room that held its scene before the budget kept the list (2026-12-15) says so as it wakes; once, then a read.
    void roomHolding(this.env, this.name, true);
    const batches = new Map<number, string[]>();
    for (const r of this.sql<{ seq: number; part: number; data: string }>`SELECT seq, part, data FROM write_parts WHERE seq > ${head.seq} ORDER BY seq, part`) {
      const list = batches.get(r.seq) ?? [];
      list.push(r.data);
      batches.set(r.seq, list);
    }
    for (const [seq, list] of batches) {
      for (const w of JSON.parse(list.join("")) as Write[]) write(this.#doc, w.path, w.value as never);
      this.#seq = seq;
      this.#sinceSnapshot++;
    }
    // A scene stored before its Fog Volumes' Density From became a map slot and a Volume Grid is held as studios open it
    // (each brings an older document up to date the same way, in SceneModel.load).
    migrateDocument(this.#doc);
    this.#size = JSON.stringify(this.#doc).length;
    await this.#keepExpiring();
  }

  /** One daily check at a time (idempotent), from the moment the room holds a scene. */
  async #keepExpiring() {
    await this.schedule(DAY, "expireIfIdle", undefined, { idempotent: true });
  }

  /** Deletes the room once nobody has edited it for EXPIRE_AFTER_DAYS and nobody is in it. */
  async expireIfIdle() {
    const idle = Date.now() - this.#lastEdit > EXPIRE_AFTER_DAYS * DAY * 1000;
    if (idle && ![...this.getConnections()].length) {
      // No more files from here on: the budget refuses new ones, and holdsScene says no. Then the files, listed twice,
      // for one whose upload was already under way at the first listing.
      await roomHolding(this.env, this.name, false);
      this.#doc = null;
      await this.#deleteFiles();
      await this.#deleteFiles();
      return void (await this.destroy());
    }
    await this.#keepExpiring();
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

  #touched() {
    const now = Date.now();
    // Stored at most hourly (it only needs to be right to the day), and always the first time: a room
    // with no row would read as freshly edited every time it wakes, and never expire.
    if (now - this.#lastEdit < 3_600_000 && this.#stored) return;
    this.#stored = true;
    this.#lastEdit = now;
    this.sql`INSERT OR REPLACE INTO room_meta (id, last_edit) VALUES (1, ${now})`;
  }

  /** The SDK's own shared state isn't used here, and clients may not set it. */
  override validateStateChange(_next: unknown, source: Connection | "server") {
    if (source !== "server") throw new Error("This room's state is set by the room only");
  }

  override onConnect(connection: Connection<Peer>, _ctx: ConnectionContext) {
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
    connection.setState(you);
    this.#send(connection, { type: "studio:welcome", you, doc: this.#doc, seq: this.#seq, peers: this.#peers().filter((p) => p.id !== you.id) });
    this.broadcast(JSON.stringify({ type: "studio:peer", peer: you } satisfies ServerMessage), [connection.id]);
  }

  override onClose(connection: Connection<Peer>) {
    this.sql`DELETE FROM offers WHERE connection = ${connection.id}`;
    this.#failCalls(connection.id, "The tab offering itself closed before it answered.");
    this.#writeBuckets.delete(connection.id);
    this.#presenceBuckets.delete(connection.id);
    const id = connection.state?.id;
    if (id) this.broadcast(JSON.stringify({ type: "studio:left", id } satisfies ServerMessage), [connection.id]);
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
    const peer = connection.state;
    if (!peer) return;
    if (message.type === "studio:init") {
      // Only an empty room takes a document, and only a whole one of a size it keeps.
      if (this.#doc) return;
      migrateDocument(message.doc);
      const problem = documentProblem(message.doc);
      if (problem) {
        this.#send(connection, { type: "studio:refused", reason: `This scene can't be shared as it is: ${problem}.` });
        connection.close(4001, "malformed");
        return;
      }
      const size = JSON.stringify(message.doc).length;
      if (size > MAX_DOCUMENT) return this.#send(connection, { type: "studio:refused", reason: "This scene is too big to share yet." });
      this.#doc = message.doc;
      this.#size = size;
      // From now its files may come (server/index.ts asks the budget, which keeps the rooms that hold a scene).
      void roomHolding(this.env, this.name, true);
      if (typeof message.owner === "string" && message.owner.length >= 16 && message.owner.length <= 128) this.sql`INSERT OR REPLACE INTO room_owner (id, token) VALUES (1, ${message.owner})`;
      this.#snapshot();
      this.#touched();
      void this.#keepExpiring();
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
      this.broadcast(JSON.stringify({ type: "studio:peer", peer: next } satisfies ServerMessage), [connection.id]);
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
      if (!owner || message.owner !== owner) return;
      if (message.paused) this.sql`INSERT OR REPLACE INTO room_paused (id) VALUES (1)`;
      else this.sql`DELETE FROM room_paused`;
      return;
    }
    if (message.type === "studio:offer") {
      if (!allowed(this.#writeBuckets, connection.id, WRITE_RATE)) return;
      // Only the tab that shared the scene lends itself: a guest's offer would choose what every agent here is told.
      const owner = this.sql<{ token: string }>`SELECT token FROM room_owner WHERE id = 1`[0]?.token;
      if (message.tools !== null && (!owner || message.owner !== owner)) return this.#send(connection, { type: "studio:notice", text: "Only the tab that shared this scene can let agents use it." });
      return this.#offer(connection, structuredClone(peer) as Peer, message.tools);
    }
    if (message.type === "studio:agentResult" && typeof message.call === "number") {
      // Only the tab that offered itself answers the calls handed to it.
      const waiting = this.#tabCalls.get(message.call);
      if (waiting?.to !== connection.id) return;
      waiting.done(message.result && Array.isArray(message.result.content) ? message.result : { isError: true, content: [{ type: "text", text: "The tab answered with nothing." }] });
      this.#tabCalls.delete(message.call);
      return;
    }
    if (message.type === "studio:writes" && this.#doc && Array.isArray(message.writes) && message.writes.length) this.#writes(connection, peer, message.writes);
  }

  /**
   * A tab offers itself to the room's agents (Share: "Let agents use this tab"), or stops. One tab at a time: the newest
   * offer takes over. Its tools are listed to agents beside the room's own, and the calls the room can't run itself
   * (a script, a picture) go to it; its edits reach the room as its owner's do.
   */
  #offer(connection: Connection<Peer>, peer: Peer, tools: OfferedToolInfo[] | null) {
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
    for (const other of this.getConnections<Peer>()) if (other.id !== connection.id && other.state?.offering) {
      this.sql`DELETE FROM offers WHERE connection = ${other.id}`;
      this.#failCalls(other.id, "Another tab took over offering itself to agents before this one answered.");
      this.#setOffering(other, structuredClone(other.state) as Peer, false);
    }
    this.sql`INSERT OR REPLACE INTO offers (connection, tools) VALUES (${connection.id}, ${text})`;
    this.#setOffering(connection, peer, true);
  }

  #setOffering(connection: Connection<Peer>, peer: Peer, offering: boolean) {
    const next: Peer = { ...(structuredClone(peer) as Peer), offering };
    if (!offering) delete next.offering;
    connection.setState(next);
    this.broadcast(JSON.stringify({ type: "studio:peer", peer: next } satisfies ServerMessage));
  }

  /** Calls handed to a tab that will no longer answer them get their answer now, not at the timeout. */
  #failCalls(connectionId: string, text: string) {
    for (const [call, waiting] of this.#tabCalls)
      if (waiting.to === connectionId) {
        this.#tabCalls.delete(call);
        waiting.done({ isError: true, content: [{ type: "text", text }] });
      }
  }

  /** The tab offering itself, and its tools; none when no tab does. */
  #offeringTab(): { connection: Connection<Peer>; tools: OfferedToolInfo[] } | null {
    for (const c of this.getConnections<Peer>()) {
      if (!c.state?.offering) continue;
      const row = this.sql<{ tools: string }>`SELECT tools FROM offers WHERE connection = ${c.id}`[0];
      if (row) return { connection: c, tools: JSON.parse(row.tools) as OfferedToolInfo[] };
    }
    return null;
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

  /** MCP over HTTP, at /agents/scene-room/<id>/mcp: an agent's calls, a JSON answer each. The room's link is its key, as for people. */
  override async onRequest(request: Request): Promise<Response> {
    if (!new URL(request.url).pathname.endsWith("/mcp")) return new Response("Not found", { status: 404 });
    // A page elsewhere doesn't get to drive a room through a visitor's browser.
    if (!sameSite(request.headers.get("origin"), request.url)) return new Response("Forbidden", { status: 403 });
    if (request.method !== "POST") return new Response("POST JSON-RPC to this address.", { status: 405, headers: { allow: "POST" } });
    const text = await request.text();
    if (text.length > MAX_REQUEST) return new Response("Too large", { status: 413 });
    let call: { id?: string | number | null; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; clientInfo?: { name?: string } } };
    try {
      call = JSON.parse(text);
      if (typeof call !== "object" || call === null || Array.isArray(call)) throw new Error("not a call");
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not a JSON-RPC call" } }, { status: 400 });
    }
    const answer = (result: unknown, headers?: HeadersInit) => Response.json({ jsonrpc: "2.0", id: call.id ?? null, result }, { headers });
    // An unknown session answers 404, as MCP says, so a client starts a new one by itself.
    const refuse = (code: number, message: string) => Response.json({ jsonrpc: "2.0", id: call.id ?? null, error: { code, message } }, { status: code === -32001 ? 404 : 200 });
    const full = () => (this.#agents.size >= MAX_AGENTS ? `This shared scene already has its ${MAX_AGENTS} agents at work; try again when one has finished.` : `This shared scene is full (${MAX_PEOPLE} people).`);
    // A notification has no answer.
    if (call.id === undefined) return new Response(null, { status: 202 });
    if (call.method === "ping") return answer({});
    if (call.method === "initialize") {
      // A room nobody has shared a scene into has nothing to work on: no agent session is made for it.
      if (!this.#doc) return refuse(-32000, "Nobody has shared a scene at this address (or it has expired).");
      const session = crypto.randomUUID();
      if (!this.#joinAgent(session, call.params?.clientInfo?.name)) return refuse(-32000, full());
      return answer(
        {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "3js-studio-room", version: "1.0.0" },
          instructions: "A shared 3D scene that people may be editing with you: they see what you do, and can undo your steps. Sizes are in scene units, positions in 3ds Max's axes (Z up). list_scene shows what is there; list_object_types what you can make. When tools/list has run_script (a tab lends itself), build with whole scripts (script_reference first) and check with look and measure.",
        },
        { "mcp-session-id": session },
      );
    }
    if (call.method === "tools/list") {
      const own = new Set([...TOOLS.map((t) => t.name), "undo_my_last_step", "add_image"]);
      const tab = this.#offeringTab();
      const preferred = new Set((tab?.tools ?? []).filter((t) => TAB_PREFERRED.has(t.name)).map((t) => t.name));
      const inTab = (tab?.tools ?? []).filter((t) => !own.has(t.name) || preferred.has(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !!t.readOnly } }));
      return answer({
        tools: [
          ...inTab,
          ...TOOLS.filter((t) => !preferred.has(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !t.writes } })),
          { name: "undo_my_last_step", description: "Takes back your own last step made through the room's own tools, whatever anyone has done since. A run_script or another call a lending tab ran is taken back in that tab (its owner's Ctrl+Z): rebuild over it instead.", inputSchema: { type: "object", properties: {} } },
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
    if (!this.#doc) return fail("Nobody has shared a scene in this room yet.");
    // Stop pressed in the tab that shared the scene: every agent waits.
    if (this.sql`SELECT id FROM room_paused`.length) return fail("The person who shared this scene pressed Stop to take over: wait until they press Resume, then carry on.");
    // A session begins with initialize: one made up on the spot isn't a way to fill the room. Without one, an agent is the room's one anonymous agent.
    const session = request.headers.get("mcp-session-id") ?? "anonymous";
    if (session !== "anonymous" && !this.#agents.has(session)) return refuse(-32001, "Unknown session: start with initialize.");
    const agent = this.#joinAgent(session);
    if (!agent) return fail(full());
    agent.last = Date.now();
    this.sql`UPDATE agents SET last = ${agent.last} WHERE session = ${session}`;
    if (!allowed(this.#writeBuckets, session, WRITE_RATE)) return fail("Too many edits at once; wait a moment.");
    const name = call.params?.name ?? "";
    if (name === "undo_my_last_step") {
      const undone = this.#undoAgent(agent.peer.id);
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
      return "problem" in got ? fail(`The image wasn't added: ${got.problem}.`) : answer({ content: [{ type: "text", text: JSON.stringify(got) }] });
    }
    // A tool a lending tab answers better than the room (its script_reference knows the page's materials) goes to the tab.
    const tool = TAB_PREFERRED.has(name) && this.#offeringTab()?.tools.some((t) => t.name === name) ? undefined : toolByName(name);
    if (!tool) {
      // Not the room's: the tab offering itself runs it (a script in its sandbox, a picture of its views).
      const tab = this.#offeringTab();
      if (!tab?.tools.some((t) => t.name === name))
        return refuse(-32602, `There is no tool ${name}.${tab ? "" : " Scripts and pictures run in a tab that offers itself to agents (Share: Let agents use this tab); none does now."}`);
      // Its edits reach the room as the tab owner's: there is no room step to undo beside it.
      agent.peer = { ...agent.peer, step: { label: name.replaceAll("_", " "), inTab: true } };
      this.sql`UPDATE agents SET peer = ${JSON.stringify(agent.peer)} WHERE session = ${session}`;
      this.broadcast(JSON.stringify({ type: "studio:peer", peer: agent.peer } satisfies ServerMessage));
      agent.busy = (agent.busy ?? 0) + 1;
      try {
        return answer(await this.#callTab(tab.connection, name, call.params?.arguments ?? {}, agent.peer.name));
      } finally {
        agent.busy = (agent.busy ?? 1) - 1;
        agent.last = Date.now();
        this.sql`UPDATE agents SET last = ${agent.last} WHERE session = ${session}`;
      }
    }
    const draft = new Draft(this.#doc);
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
      this.sql`UPDATE agents SET peer = ${JSON.stringify(agent.peer)} WHERE session = ${session}`;
      this.broadcast(JSON.stringify({ type: "studio:peer", peer: agent.peer } satisfies ServerMessage));
    }
    return answer({ content: [{ type: "text", text: JSON.stringify(result) }] });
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

  /** The agent of a session, joining it if it is new; null when the room is full. */
  #joinAgent(session: string, name?: string): AgentPeer | null {
    const known = this.#agents.get(session);
    if (known) return known;
    // Each new session is one more person: the same limit as for connections, and at most a few agents. Full, the agent
    // quiet longest (two minutes or more) gives its seat: an agent's helpers often start a session each, and the room
    // filled with its own past sessions, refusing it as "This shared scene is full (16 people)".
    if (this.#peers().length >= MAX_PEOPLE || this.#agents.size >= MAX_AGENTS) {
      // Quiet since its last call ended, and not inside one (a review, 2026-12-09: a long render read as quiet).
      const quietest = [...this.#agents.values()].filter((a) => !a.busy).sort((a, b) => a.last - b.last)[0];
      if (!quietest || Date.now() - quietest.last < 120_000) return null;
      this.#dropAgent(quietest.session, quietest.peer.id);
    }
    const taken = new Set(this.#peers().map((p) => p.color));
    const color = PEER_COLORS.find((c) => !taken.has(c)) ?? PEER_COLORS[this.#peers().length % PEER_COLORS.length]!;
    const agent: AgentPeer = { session, last: Date.now(), steps: [], peer: { id: crypto.randomUUID(), name: (name || "Agent").slice(0, MAX_NAME), color, selection: [], agent: true } };
    this.#agents.set(session, agent);
    this.sql`INSERT OR REPLACE INTO agents (session, peer, last) VALUES (${session}, ${JSON.stringify(agent.peer)}, ${agent.last})`;
    this.broadcast(JSON.stringify({ type: "studio:peer", peer: agent.peer } satisfies ServerMessage));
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
    this.#writeBuckets.delete(session);
    this.sql`DELETE FROM agents WHERE session = ${session}`;
    this.sql`DELETE FROM agent_steps WHERE session = ${session}`;
    this.broadcast(JSON.stringify({ type: "studio:left", id } satisfies ServerMessage));
  }

  /**
   * Puts back what an agent's last step changed, whatever anyone has done since: what has gone since is passed over, as
   * `SceneModel`'s undo does. A step the room can't take back (it would break the document) stays the agent's last.
   */
  /** Whether an image is being fetched for an agent (`add_image`). */
  #fetching = false;

  #undoAgent(id: string, seq?: number): { label?: string; problem?: string } {
    const agent = [...this.#agents.values()].find((a) => a.peer.id === id);
    const step = agent?.steps.at(-1);
    if (!agent || !this.#doc) return {};
    // Its newest step ran in a lent tab: an Undo without the step it was shown beside would take back an older one.
    if (seq === undefined && agent.peer.step?.inTab) return { problem: "its last step ran in the tab that lends itself, whose owner can undo it there (Ctrl+Z)" };
    if (!step) return {};
    // The step someone saw and clicked Undo beside, not one that landed since.
    if (seq !== undefined && step.seq !== seq) return { problem: "it has taken another step since; its line shows the newest" };
    if (!step.changes) {
      // Let go, so the steps before it can still be taken back.
      agent.steps.pop();
      this.sql`DELETE FROM agent_steps WHERE session = ${agent.session} AND seq = ${step.seq}`;
      return { problem: "that step was too big to keep while the room slept, so it stays; the next undo takes back the one before it" };
    }
    const draft = new Draft(this.#doc);
    const writes: Write[] = [...step.changes].reverse().flatMap((c) => {
      try {
        draft.set(c.path, c.before);
        return [{ path: c.path, value: c.before }];
      } catch {
        return [];
      }
    });
    const problem = writes.length ? this.#commit(writes, id, JSON.stringify(writes).length) : null;
    if (problem) return { problem };
    agent.steps.pop();
    this.sql`DELETE FROM agent_steps WHERE session = ${agent.session} AND seq = ${step.seq}`;
    agent.peer = { ...agent.peer, step: { label: step.label, seq: step.seq, undone: true } };
    this.sql`UPDATE agents SET peer = ${JSON.stringify(agent.peer)} WHERE session = ${agent.session}`;
    this.broadcast(JSON.stringify({ type: "studio:peer", peer: agent.peer } satisfies ServerMessage));
    return { label: step.label };
  }

  /** Applies a batch for the room, whole or not at all, stores and sends it; what went wrong if it didn't. */
  #commit(writes: Write[], by: string, incoming: number): string | null {
    const doc = this.#doc!;
    const applied: Change[] = [];
    let problem: string | null = null;
    // The running size only grows between snapshots, so the real one decides, and is the one said (a review, 2026-12-09).
    const holds = this.#size + incoming > MAX_DOCUMENT ? JSON.stringify(doc).length : 0;
    if (holds && holds + incoming > MAX_DOCUMENT) return `the shared scene would be over its ${MAX_DOCUMENT / 1_000_000} MB (it holds ${(holds / 1_000_000).toFixed(1)} MB; this change adds about ${(incoming / 1_000_000).toFixed(1)} MB): make lighter meshes, or fewer`;
    // The packs a room names grow: two people merging at once each add theirs, neither replacing the other's.
    writes = writes.map((w) => (w?.path === "scene/packs" && Array.isArray(w.value) ? { path: w.path, value: [...new Set([...(doc.packs ?? []), ...(w.value as string[])])] } : w));
    for (const w of writes) {
      if (typeof w?.path !== "string") {
        problem = "a write without a path";
        break;
      }
      try {
        applied.push(write(doc, w.path, w.value as never));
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
    if (!problem) {
      try {
        const seq = this.#seq + 1;
        this.ctx.storage.transactionSync(() => parts(JSON.stringify(writes)).forEach((part, k) => this.sql`INSERT INTO write_parts (seq, part, data) VALUES (${seq}, ${k}, ${part})`));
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
    if (++this.#sinceSnapshot >= COMPACT_EVERY) {
      // The log still holds every batch: a snapshot that fails is tried again at the next batch.
      try {
        this.#snapshot();
      } catch (error) {
        console.error("SceneRoom: the snapshot failed, the log kept", error);
      }
    }
    // To everyone, the sender too: each client applies the room's order.
    this.broadcast(JSON.stringify({ type: "studio:writes", by, seq: this.#seq, writes } satisfies ServerMessage));
    return null;
  }

  #writes(connection: Connection, peer: { id: string }, writes: Write[]) {
    const doc = this.#doc!;
    // The bound is pessimistic (a write may replace more than it adds): measure before refusing.
    const problem = allowed(this.#writeBuckets, connection.id, WRITE_RATE) ? this.#commit(writes, peer.id, JSON.stringify(writes).length) : "too many edits at once";
    // The sender sees the room's scene again.
    if (problem) this.#send(connection, { type: "studio:resync", doc, seq: this.#seq, reason: problem });
  }

  #snapshot() {
    const text = JSON.stringify(this.#doc);
    this.#size = text.length;
    this.ctx.storage.transactionSync(() => {
      this.sql`DELETE FROM snapshot_parts`;
      parts(text).forEach((part, k) => this.sql`INSERT INTO snapshot_parts (part, data) VALUES (${k}, ${part})`);
      this.sql`INSERT OR REPLACE INTO snapshot_seq (id, seq) VALUES (1, ${this.#seq})`;
      this.sql`DELETE FROM write_parts WHERE seq <= ${this.#seq}`;
    });
    this.#sinceSnapshot = 0;
  }

  #peers(): Peer[] {
    return [...[...this.getConnections<Peer>()].map((c) => c.state).filter((p): p is Peer => !!p), ...[...this.#agents.values()].map((a) => a.peer)];
  }

  #send(connection: Connection, message: ServerMessage) {
    connection.send(JSON.stringify(message));
  }
}
