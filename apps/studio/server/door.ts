// Who may open a shared scene, kept in its room: what the link gives, the word in the link once it was replaced, the passes a service
// gave out (Rooms.ts), and who came in by something other than the link. The room asks this at every way in (its socket, the agents'
// address, the scene's file and its images) and of everyone in it whenever something here changes. Nothing here knows of connections.
//
// A person has the most that anything they hold gives: the link, a pass, or the secret of the browser that shared the scene, which counts
// while no service keeps it. Whoever is in by a pass or that secret can let an agent of theirs in as well, by a key of its own that is good at
// the agents' address alone and ends with their own access, when they take it back, or by itself. A room from before this, or one never told otherwise, has no row: its link lets anyone edit, as it always did.
import type { SceneAccess } from "../src/lib/sync/protocol.ts";

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: (string | number | boolean | null)[]) => T[];

/** What someone brings: a pass or the sharing browser's secret, and the word their link has. */
export interface Brought {
  key?: unknown;
  link?: unknown;
}
export interface Setting {
  access: SceneAccess;
  copies: boolean;
  /** The word after the room in the link; null while the scene has its first one. */
  link: string | null;
}

/** A room never told otherwise. */
const ANYONE: Readonly<Setting> = { access: "edit", copies: true, link: null };
const MORE: Record<SceneAccess, number> = { none: 0, view: 1, edit: 2 };
/** Who came in by the secret, among those who did by a pass: no service can name anyone so. */
export const BY_SECRET = "";
/** What an agent's key begins with: one that opens nothing any more is still known for one, and told so. */
const AGENT_KEY = "agent-";
/** A long working day, its breaks and all, and over by the next: a key left in yesterday's terminal opens nothing. */
const AGENT_SECONDS = 12 * 3600;

/** A word nobody can guess: a pass, or what a new link ends with. */
export function word(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const isAccess = (a: unknown): a is SceneAccess => a === "edit" || a === "view" || a === "none";

export class Door {
  #sql: Sql;
  #setting: Setting = { ...ANYONE };
  /** Whether a service keeps the scene: from then the secret opens nothing. */
  readonly #kept: () => boolean;

  constructor(sql: Sql, kept: () => boolean) {
    this.#sql = sql;
    this.#kept = kept;
    sql`CREATE TABLE IF NOT EXISTS room_access (id INTEGER PRIMARY KEY CHECK (id = 1), access TEXT NOT NULL, copies INTEGER NOT NULL, link TEXT)`;
    sql`CREATE TABLE IF NOT EXISTS passes (pass TEXT PRIMARY KEY, who TEXT NOT NULL, access TEXT NOT NULL, until INTEGER NOT NULL)`;
    // Who is in by a key, by the id the room gave them (Peer.id): in storage, as the room may sleep while they are.
    sql`CREATE TABLE IF NOT EXISTS entered (peer TEXT PRIMARY KEY, who TEXT NOT NULL)`;
    // An agent's key for each person who let theirs in, one for all of a person's agents; `held` while they have pressed Stop.
    sql`CREATE TABLE IF NOT EXISTS agent_keys (who TEXT PRIMARY KEY, key TEXT NOT NULL, until INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0)`;
    const row = sql<{ access: string; copies: number; link: string | null }>`SELECT access, copies, link FROM room_access WHERE id = 1`[0];
    // A word a later build wrote that this one doesn't know opens nothing.
    if (row) this.#setting = { access: isAccess(row.access) ? row.access : "none", copies: !!row.copies, link: row.link };
  }

  get setting(): Readonly<Setting> {
    return this.#setting;
  }
  /** Whether anyone with the room's address may edit, whatever they bring: every room until told otherwise. */
  get open(): boolean {
    return this.#setting.access === "edit" && this.#setting.link === null;
  }

  set(next: Partial<Setting>): void {
    this.#setting = { ...this.#setting, ...next };
    const { access, copies, link } = this.#setting;
    this.#sql`INSERT OR REPLACE INTO room_access (id, access, copies, link) VALUES (1, ${access}, ${copies ? 1 : 0}, ${link})`;
  }

  /** What somebody may do with what they bring; `by`, whose key let them edit, when it was one. An agent's key counts for nothing here. */
  right({ key, link }: Brought): { access: SceneAccess; by?: string } {
    const byLink: SceneAccess = this.#setting.link === null || link === this.#setting.link ? this.#setting.access : "none";
    const byKey = this.#ofKey(key);
    return byKey && MORE[byKey.access] >= MORE[byLink] ? byKey : { access: byLink };
  }
  /** The same for an agent, at its own address: `ended`, when the key it was given is good no longer, whatever the link gives. */
  agentRight(brought: Brought): { access: SceneAccess; by?: string; ended?: true } {
    const { key } = brought;
    if (typeof key !== "string" || !key.startsWith(AGENT_KEY)) return this.right(brought);
    const given = this.#sql<{ who: string; until: number }>`SELECT who, until FROM agent_keys WHERE key = ${key}`[0];
    return given && this.#lasts(given) ? { access: "edit", by: given.who } : { access: "none", ended: true };
  }
  #lasts({ who, until }: { who: string; until: number }): boolean {
    return until > Date.now() && (who !== BY_SECRET || !this.#kept());
  }
  #ofKey(key: unknown): { access: SceneAccess; by: string } | null {
    if (typeof key !== "string" || !key || key.length > 128) return null;
    if (this.isSecret(key)) return { access: "edit", by: BY_SECRET };
    const pass = this.#sql<{ who: string; access: string; until: number }>`SELECT who, access, until FROM passes WHERE pass = ${key}`[0];
    return pass && pass.until > Date.now() && isAccess(pass.access) ? { access: pass.access, by: pass.who } : null;
  }
  /** Whether this is the secret of the browser that shared the scene, while it still counts. */
  isSecret(key: unknown): boolean {
    const owner = this.#sql<{ token: string }>`SELECT token FROM room_owner WHERE id = 1`[0]?.token;
    return !this.#kept() && !!owner && key === owner;
  }

  /** A pass for a person, good until it says. Those that have run out go. */
  pass(who: string, access: SceneAccess, seconds: number): { pass: string; until: number } {
    const [pass, until] = [word(24), Date.now() + seconds * 1000];
    this.#sql`DELETE FROM passes WHERE until <= ${Date.now()}`;
    this.#sql`INSERT INTO passes (pass, who, access, until) VALUES (${pass}, ${who}, ${access}, ${until})`;
    return { pass, until };
  }

  /** The key a person's agents have: a new one, or the one they had, good again for the whole time, and no longer held: a tab still stopped says so again. */
  letAgents(who: string): { key: string; until: number } {
    const until = Date.now() + AGENT_SECONDS * 1000;
    if (this.agentsUntil(who) === null) this.#sql`INSERT OR REPLACE INTO agent_keys (who, key, until) VALUES (${who}, ${AGENT_KEY + word(24)}, ${until})`;
    else this.#sql`UPDATE agent_keys SET until = ${until}, held = 0 WHERE who = ${who}`;
    return { key: this.#sql<{ key: string }>`SELECT key FROM agent_keys WHERE who = ${who}`[0]!.key, until };
  }
  /** Until when a person's agents may edit; null when they have no key. */
  agentsUntil(who: string): number | null {
    const until = this.#sql<{ until: number }>`SELECT until FROM agent_keys WHERE who = ${who}`[0]?.until;
    return until !== undefined && this.#lasts({ who, until }) ? until : null;
  }
  endAgents(who: string): void {
    this.#sql`DELETE FROM agent_keys WHERE who = ${who}`;
  }
  holdAgents(who: string, held: boolean): void {
    this.#sql`UPDATE agent_keys SET held = ${held ? 1 : 0} WHERE who = ${who}`;
  }
  agentsHeld(who: string): boolean {
    return !!this.#sql<{ held: number }>`SELECT held FROM agent_keys WHERE who = ${who}`[0]?.held;
  }

  /** A person's passes end, or everyone's, and they are no longer in by one, nor their agents. */
  end(who?: string): void {
    if (who === undefined) {
      this.#sql`DELETE FROM agent_keys`;
      this.#sql`DELETE FROM passes`;
      this.#sql`DELETE FROM entered WHERE who <> ${BY_SECRET}`;
    } else {
      this.endAgents(who);
      this.#sql`DELETE FROM passes WHERE who = ${who}`;
      this.#sql`DELETE FROM entered WHERE who = ${who}`;
    }
  }

  /** Someone came in by a key, or left. */
  came(peer: string, by: string): void {
    this.#sql`INSERT OR REPLACE INTO entered (peer, who) VALUES (${peer}, ${by})`;
  }
  left(peer: string): void {
    this.#sql`DELETE FROM entered WHERE peer = ${peer}`;
  }
  /** Whose key someone who is in came by, while it still counts; undefined for who came by the link. */
  whose(peer: string): string | undefined {
    const by = this.#sql<{ who: string }>`SELECT who FROM entered WHERE peer = ${peer}`[0]?.who;
    return by === BY_SECRET && this.#kept() ? undefined : by;
  }
  /** Whether someone who is in may stay. `linkHolds`: the link they may have come by is still the scene's. */
  stays(peer: string, linkHolds = true): boolean {
    return (linkHolds && this.#setting.access === "edit") || this.whose(peer) !== undefined;
  }

  /** With its scene gone, nothing is left to open. */
  forget(): void {
    this.#sql`DELETE FROM room_access`;
    this.#sql`DELETE FROM passes`;
    this.#sql`DELETE FROM agent_keys`;
    this.#sql`DELETE FROM entered`;
    this.#setting = { ...ANYONE };
  }
}
