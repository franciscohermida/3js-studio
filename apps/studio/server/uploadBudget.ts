// The site's limits on shared scenes' files. R2 has no quota per bucket, and anyone with an address can upload
// (sharing asks for no account), so every new file is counted twice:
// - against three shares of a UTC day: the whole site's (the ceiling), the uploading address's (an IPv6 address by its
//   /64, which one machine usually holds whole), and the room's, so one client can't spend the whole day for everyone;
// - against what the bucket may hold in all, the bytes stored by rooms, which a room's deletion gives back
//   (SceneRoom.expireIfIdle). Nothing expires by age; a room's files go with the room.
// Uploads (PUT /api/rooms/<room>/files) and the images rooms fetch for agents both count; a file already stored counts
// nothing, and a file two people upload at once is counted once (the second waits: `pending`). One Durable Object counts
// it all, so every upload in the world goes through one place: a few bytes of storage, one call per upload. Its calls run
// one at a time (input gates), so a check and its count can't interleave. Once a day it counts the bucket's rooms/
// afresh, which corrects whatever the running count missed (a Worker stopped between a put and its settle).
import { DurableObject } from "cloudflare:workers";

/** The defaults when wrangler.jsonc's vars don't say: a day's 5 GB for the site, 500 MB an address, 1 GB a room; 100 GB stored. */
const DEFAULTS = { site: 5_000_000_000, address: 500_000_000, room: 1_000_000_000, stored: 100_000_000_000 };

type Share = "site" | "address" | "room";
type Limits = typeof DEFAULTS;
type Count = { used: number; warned?: boolean };
type From = { address: string; room: string };

const DAY = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);
const SHARES: Share[] = ["site", "address", "room"];
/** A day's counts are kept under d:, so a new day drops them and nothing else. */
const dayKeys = (from: From): Record<Share, string> => ({ site: "d:site", address: `d:address:${from.address}`, room: `d:room:${from.room}` });

/** What a refused upload is told, by the limit that was reached. */
const SPENT: Record<Share | "stored", string> = {
  site: "Today's uploads for shared scenes are used up; try again tomorrow (UTC).",
  address: "Today's uploads from this address are used up; try again tomorrow (UTC).",
  room: "Today's uploads for this shared scene are used up; try again tomorrow (UTC).",
  stored: "Shared scenes' storage is full for now; files free up as unused shared scenes expire.",
};
/** What the second of two uploads of one file at once is told: the first is on its way. */
export const UPLOADING = "This file is being uploaded already.";
/** What an upload into a room that holds no scene is told. */
export const NO_SCENE = "No shared scene has that address.";

/** An address as the daily share counts it: an IPv6 address by its /64 (its first four groups), IPv4 whole. */
export function addressKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back] : front;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export class UploadBudget extends DurableObject<Env> {
  /** Uploads counted and not yet stored, by R2 key, with when each started (forgotten after ten minutes). */
  #pending = new Map<string, { bytes: number; from: From; at: number }>();

  /** Today's counts: a new day starts them again. */
  async #day(): Promise<void> {
    const day = today();
    if ((await this.ctx.storage.get<string>("day")) === day) return;
    const old = await this.ctx.storage.list({ prefix: "d:" });
    for (let i = 0; i < old.size; i += 128) await this.ctx.storage.delete([...old.keys()].slice(i, i + 128));
    await this.ctx.storage.put("day", day);
    // The daily recount, set going by the first upload.
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + DAY);
  }

  /** Logs a limit reached, once a day each, as an error, so Workers' Issues shows it. */
  async #warn(key: string, count: Count, text: string): Promise<void> {
    if (count.warned) return;
    console.error(text);
    await this.ctx.storage.put(key, { ...count, warned: true });
  }

  /**
   * Counts `bytes` for a file about to be stored under `key`: null when it fits, else what was reached, or UPLOADING
   * when the same file is on its way already (nothing is counted then). The caller settles it once the put is done.
   */
  async spend(key: string, bytes: number, from: From, limits: Limits): Promise<string | null> {
    await this.#day();
    const now = Date.now();
    for (const [k, p] of this.#pending) if (now - p.at > 600_000) this.#pending.delete(k);
    if (!(await this.ctx.storage.get<boolean>(`r:${from.room}`))) return NO_SCENE;
    if (this.#pending.has(key)) return UPLOADING;
    const keys = dayKeys(from);
    const counts = (await this.ctx.storage.get<Count>([...Object.values(keys), "d:stored-warned"])) as Map<string, Count>;
    const stored = (await this.ctx.storage.get<number>("stored")) ?? 0;
    if (stored + bytes > limits.stored) {
      await this.#warn("d:stored-warned", counts.get("d:stored-warned") ?? { used: 0 }, `Upload budget: storage is full: ${stored} of ${limits.stored} bytes held by rooms; new files refused.`);
      return SPENT.stored;
    }
    for (const share of SHARES) {
      const count = counts.get(keys[share]) ?? { used: 0 };
      if (count.used + bytes <= limits[share]) continue;
      await this.#warn(keys[share], count, `Upload budget: the ${share} share (${keys[share]}) is spent for ${today()}: ${count.used} of ${limits[share]} bytes; refused until tomorrow (UTC).`);
      return SPENT[share];
    }
    const next: Record<string, Count | number> = { stored: stored + bytes };
    for (const share of SHARES) {
      const count = counts.get(keys[share]) ?? { used: 0 };
      next[keys[share]] = { ...count, used: count.used + bytes };
    }
    await this.ctx.storage.put(next);
    this.#pending.set(key, { bytes, from, at: now });
    return null;
  }

  /**
   * The put under `key` is done: kept, or not (its bytes didn't match its hash), when what it counted is given back.
   * False when the file isn't to stay: not kept, or its room's scene was deleted while it was on its way.
   */
  async settle(key: string, kept: boolean): Promise<boolean> {
    const p = this.#pending.get(key);
    this.#pending.delete(key);
    const stays = kept && !!(await this.ctx.storage.get<boolean>(`r:${key.split("/")[1]}`));
    if (stays || !p) return stays;
    await this.#day();
    const keys = Object.values(dayKeys(p.from));
    const counts = (await this.ctx.storage.get<Count>(keys)) as Map<string, Count>;
    const next: Record<string, Count | number> = { stored: Math.max(0, ((await this.ctx.storage.get<number>("stored")) ?? 0) - p.bytes) };
    for (const k of keys) {
      const count = counts.get(k);
      if (count) next[k] = { ...count, used: Math.max(0, count.used - p.bytes) };
    }
    await this.ctx.storage.put(next);
    return false;
  }

  /**
   * The rooms that hold a scene, kept here (r:<id>, untouched by a new day) so an upload is checked without waking a
   * room, or making one for a made-up id: a room says so when it takes its scene or wakes holding one, and takes it
   * back before it deletes its files. Those that held one are kept too (g:<id>), for `known`.
   */
  async holding(room: string, holds: boolean): Promise<void> {
    const [now, before] = holds ? [`r:${room}`, `g:${room}`] : [`g:${room}`, `r:${room}`];
    if (!(await this.ctx.storage.get<boolean>(now))) await this.ctx.storage.put(now, true);
    await this.ctx.storage.delete(before);
  }

  /** Whether `room` holds a scene or once did: asking the room itself would make one of any address asked about. */
  async known(room: string): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>([`r:${room}`, `g:${room}`])).size > 0;
  }

  /** What a room's deletion freed. */
  async release(bytes: number): Promise<void> {
    await this.ctx.storage.put("stored", Math.max(0, ((await this.ctx.storage.get<number>("stored")) ?? 0) - bytes));
  }

  /** Counts what rooms hold from the bucket itself (rooms/), and puts it in place of the running count. Returns it. */
  async recount(): Promise<number> {
    let total = 0;
    let cursor: string | undefined;
    do {
      const page = await this.env.FILES.list({ prefix: "rooms/", cursor });
      total += page.objects.reduce((sum, o) => sum + o.size, 0);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    // Uploads still on their way were counted and aren't listed yet.
    total += [...this.#pending.values()].reduce((sum, p) => sum + p.bytes, 0);
    await this.ctx.storage.put("stored", total);
    return total;
  }

  override async alarm(): Promise<void> {
    try {
      await this.recount();
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + DAY);
    }
  }
}

/** The limits: wrangler.jsonc's vars, or the defaults. */
const limitsOf = (env: Env): Limits => ({
  site: Number(env.DAILY_UPLOAD_BYTES) || DEFAULTS.site,
  address: Number(env.DAILY_UPLOAD_BYTES_PER_ADDRESS) || DEFAULTS.address,
  room: Number(env.DAILY_UPLOAD_BYTES_PER_ROOM) || DEFAULTS.room,
  stored: Number(env.STORED_BYTES_LIMIT) || DEFAULTS.stored,
});

const budget = (env: Env) => env.UPLOAD_BUDGET.get(env.UPLOAD_BUDGET.idFromName("site"));

/**
 * Counts `bytes` for `key`, a file from `address` into `room`: null when it fits, else why not. Settle it once the put is
 * done (settleUpload), kept or not.
 */
export const spendUpload = (env: Env, key: string, bytes: number, from: From) => budget(env).spend(key, bytes, from, limitsOf(env));
/** False when the file isn't to stay: whoever put it deletes it. */
export const settleUpload = (env: Env, key: string, kept: boolean) => budget(env).settle(key, kept);
/** Whether `room` holds a scene, as the upload check knows it. */
export const roomHolding = (env: Env, room: string, holds: boolean) => budget(env).holding(room, holds);
/** Whether `room` holds a scene or once did. */
export const roomKnown = (env: Env, room: string) => budget(env).known(room);
/** Gives back the bytes of files a room deleted. */
export const releaseStored = (env: Env, bytes: number) => budget(env).release(bytes);
