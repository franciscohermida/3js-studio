// What another Worker of the site's owner may ask of a shared scene: make one, keep it for good, let it go, delete it, say who may open
// it and let a person in, or say how it is. It is reached only through a service binding to this entrypoint, never from outside (docs/embedding.md, "A service
// that keeps shared scenes"). With no such Worker, every shared scene lives as long as it is used (SceneRoom.ts).
//
// A refusal is a value, with a sentence for a person; a throw means the room couldn't be asked, and asking again is safe:
// each call may be repeated.
import { getAgentByName } from "agents";
import { WorkerEntrypoint } from "cloudflare:workers";

import type { SceneAccess } from "../src/lib/sync/protocol.ts";
import { isAccess } from "./door.ts";
import { ROOM_ID, roomKey } from "./files.ts";
import { roomKnown } from "./uploadBudget.ts";

/** `kept-by-another`: also what only who keeps a room may ask, of one that nobody keeps. `bad-id`: also a `by` that is empty or too long. */
export type RefusalReason = "bad-id" | "no-scene" | "expired" | "deleted" | "wrong-secret" | "kept-by-another" | "bad-input";
export interface Refusal {
  ok: false;
  reason: RefusalReason;
  message: string;
}
/** How a scene is shared. `path` is its link's on this site. */
export interface Shared {
  ok: true;
  access: SceneAccess;
  copies: boolean;
  path: string;
}
export interface RoomInfo {
  ok: true;
  state: "open" | "expired" | "deleted" | "none";
  kept: boolean;
  /** What its link gives, and whether who only looks is offered a copy. */
  access: SceneAccess;
  copies: boolean;
  /** When it was last opened or edited, in ms since 1970, right to the hour; null when there is no scene. */
  usedAt: number | null;
  /** Who has it open now, agents left out. */
  people: number;
  /** What its files hold in the bucket; the scene itself isn't counted. */
  storedBytes: number;
}

const MAX_BY = 128;
/** How long a pass may be good for, in seconds, and how long one is when it isn't said. */
const PASS = { least: 30, most: 86_400, usual: 600 };
const badInput = (message: string): Refusal => ({ ok: false, reason: "bad-input", message });

/** What is wrong with the ids asked with; null when they can be used. */
function badId(room: unknown, by?: { by: unknown }): Refusal | null {
  if (typeof room !== "string" || !ROOM_ID.test(room)) return { ok: false, reason: "bad-id", message: "That isn't a shared scene's id." };
  if (by && (typeof by.by !== "string" || !by.by || by.by.length > MAX_BY)) return { ok: false, reason: "bad-id", message: `Who keeps the scene is named in 1 to ${MAX_BY} characters.` };
  return null;
}

const badWho = (who: unknown): Refusal | null => (typeof who === "string" && who && who.length <= MAX_BY ? null : badInput(`A person is named in 1 to ${MAX_BY} characters.`));

export class Rooms extends WorkerEntrypoint<Env> {
  /** Keeps a room for good, for `by`. `secret` is the one of the browser that shared it; again with the same `by`, none is needed. */
  async keep({ room, by, secret }: { room: string; by: string; secret?: string }): Promise<{ ok: true; already: boolean } | Refusal> {
    return badId(room, { by }) ?? (await (await getAgentByName(this.env.SceneRoom, room)).keepFor(by, secret));
  }

  /** A new scene, empty, kept for `by` and opened by nobody's link; again with the same `by`, the one it made. */
  async create({ room, by }: { room: string; by: string }): Promise<{ ok: true; already: boolean; path: string } | Refusal> {
    return badId(room, { by }) ?? (await (await getAgentByName(this.env.SceneRoom, room)).createFor(by));
  }

  /** Lets a room go: from now it lasts as long as any other. */
  async release({ room, by }: { room: string; by: string }): Promise<{ ok: true } | Refusal> {
    return badId(room, { by }) ?? (await (await getAgentByName(this.env.SceneRoom, room)).releaseFor(by));
  }

  /** Deletes the scene and its files for good. Only who keeps a room may. */
  async remove({ room, by }: { room: string; by: string }): Promise<{ ok: true } | Refusal> {
    return badId(room, { by }) ?? (await (await getAgentByName(this.env.SceneRoom, room)).removeFor(by));
  }

  /** Says what the link gives, and whether a copy is offered; what is left out stays, and with neither it only answers how things stand. */
  async share({ room, by, access, copies }: { room: string; by: string; access?: SceneAccess; copies?: boolean }): Promise<Shared | Refusal> {
    const bad = badId(room, { by });
    if (bad) return bad;
    if (access !== undefined && !isAccess(access)) return badInput("A scene's link lets people edit it, view it, or nothing.");
    if (copies !== undefined && typeof copies !== "boolean") return badInput("Copies are offered or not.");
    return (await getAgentByName(this.env.SceneRoom, room)).shareFor(by, { access, copies });
  }

  /** Another link in place of this one, which stops working now. */
  async newLink({ room, by }: { room: string; by: string }): Promise<Shared | Refusal> {
    return badId(room, { by }) ?? (await (await getAgentByName(this.env.SceneRoom, room)).shareFor(by, { newLink: true }));
  }

  /** Lets one person in for a while, whatever the link gives. */
  async pass({ room, by, who, access, seconds = PASS.usual }: { room: string; by: string; who: string; access: "view" | "edit"; seconds?: number }): Promise<{ ok: true; pass: string; until: number } | Refusal> {
    const bad = badId(room, { by }) ?? badWho(who);
    if (bad) return bad;
    if (access !== "view" && access !== "edit") return badInput("A pass is to view or to edit.");
    if (!Number.isInteger(seconds) || seconds < PASS.least || seconds > PASS.most) return badInput(`A pass is good for ${PASS.least} to ${PASS.most} seconds.`);
    return (await getAgentByName(this.env.SceneRoom, room)).passFor(by, who, access, seconds);
  }

  /** A person's passes, or everyone's, and what they opened with one end now. */
  async end({ room, by, who }: { room: string; by: string; who?: string }): Promise<{ ok: true } | Refusal> {
    const bad = badId(room, { by }) ?? (who === undefined ? null : badWho(who));
    return bad ?? (await (await getAgentByName(this.env.SceneRoom, room)).endFor(by, who));
  }

  async info({ room }: { room: string }): Promise<RoomInfo | Refusal> {
    const bad = badId(room);
    if (bad) return bad;
    const none: RoomInfo = { ok: true, state: "none", kept: false, access: "edit", copies: true, usedAt: null, people: 0, storedBytes: 0 };
    // A room asked anything is made, tables and all: only those that ever held a scene are.
    if (!(await roomKnown(this.env, room))) return none;
    const about = await (await getAgentByName(this.env.SceneRoom, room)).about();
    return about.state === "none" ? none : { ok: true, ...about, storedBytes: await this.#storedBytes(room) };
  }

  async #storedBytes(room: string): Promise<number> {
    let total = 0;
    let cursor: string | undefined;
    do {
      const page = await this.env.FILES.list({ prefix: roomKey(room, ""), cursor });
      total += page.objects.reduce((sum, o) => sum + o.size, 0);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return total;
  }
}
