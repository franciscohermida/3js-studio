// 3js Studio's Worker: the scene rooms at /agents/scene-room/<id> (the Agents SDK routes them),
// a small API at /api, and the built app for everything else.
import { getAgentByName, routeAgentRequest } from "agents";
import { Hono } from "hono";

import { LINK_HEADER } from "../src/lib/sync/protocol.ts";
import { MAX_FILE, ROOM_ID, roomKey, SAFE_TYPE } from "./files.ts";
import { sameSite } from "./origin.ts";
import { publicFiles } from "./publicFiles.ts";
import type { Brought } from "./door.ts";
import { addressKey, NO_SCENE, roomKnown, settleUpload, spendUpload, UPLOADING } from "./uploadBudget.ts";

// Reached through a service binding only: no route below leads to it.
export { Rooms } from "./Rooms.ts";
export { SceneRoom } from "./SceneRoom.ts";
export { UploadBudget } from "./uploadBudget.ts";

const api = new Hono<{ Bindings: Env }>().basePath("/api");
api.get("/health", (c) => c.json({ ok: true }));

/**
 * A shared scene's files. A file's name in R2 is its SHA-256, which R2 checks as it stores: the first upload of a file
 * stands, and nobody overwrites anybody. Anyone with an address can upload (accounts come later), so what comes back can
 * never act as this site: only image and zip types are kept, always as a download, sandboxed and unsniffed. A room's
 * files are kept under its id (files.ts, roomKey), only once the room holds a scene, and deleted with it
 * (SceneRoom.expireIfIdle), not by age; every new file counts against the day's upload shares and the storage ceiling
 * (uploadBudget.ts). A file a room names that is gone shows as missing.
 */
const HASH = /^[0-9a-f]{64}$/;

/** What a request brings to be let in by: the word its link has, and a key as a bearer. Never read from an address, but for an agent's (SceneRoom.ts). */
const broughtBy = (request: Request): Brought => ({ link: request.headers.get(LINK_HEADER) ?? undefined, key: /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] });
const roomOf = (env: Env, room: string) => getAgentByName(env.SceneRoom, room);

/** Rooms this isolate knows hold a scene or once did: asking a room itself would make one of any address asked about. */
const known = new Set<string>();
async function isKnown(env: Env, room: string): Promise<boolean> {
  if (known.has(room)) return true;
  if (!(await roomKnown(env, room))) return false;
  if (known.size > 10_000) known.clear();
  known.add(room);
  return true;
}
const maySee = async (env: Env, room: string, brought: Brought): Promise<boolean> => (await roomOf(env, room)).maySee(brought);
/** What a room that lets nobody in says of a file: that there is none, as of one it never had. */
const NOT_HERE = 404;

/**
 * The files of rooms shared before files were kept per room (2026-12-14) are at the bucket's root under
 * their hash alone: still read, by any room that names them, until they are deleted by hand. Nothing new goes there. They belong
 * to no room, so a room's setting doesn't cover them. A file in a room's own place is read by who may look at the room.
 */
async function find<T>(from: (key: string) => Promise<T | null>, env: Env, room: string | undefined, hash: string, brought: Brought): Promise<T | null> {
  const own = room ? await from(roomKey(room, hash)) : null;
  // A room with a file is one that was made: it can be asked.
  if (own) return (await maySee(env, room!, brought)) ? own : null;
  return from(hash);
}
const has = async (env: Env, room: string | undefined, hash: string, brought: Brought) => !!(await find((key) => env.FILES.head(key), env, room, hash, brought));

async function get(env: Env, room: string | undefined, hash: string, brought: Brought) {
  const file = await find((key) => env.FILES.get(key), env, room, hash, brought);
  if (!file) return new Response(null, { status: NOT_HERE });
  return new Response(file.body, {
    headers: {
      "content-type": file.httpMetadata?.contentType ?? "application/octet-stream",
      "x-file-name": file.customMetadata?.name ?? "",
      "x-content-type-options": "nosniff",
      "content-disposition": "attachment",
      "content-security-policy": "default-src 'none'; sandbox",
      // Its name is its content: it can't change. Kept by the browser that was let in to it, and by nothing in between.
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}

async function put(env: Env, request: Request, room: string, hash: string) {
  const text = (body: string, status: number) => new Response(body, { status });
  if (!sameSite(request.headers.get("origin"), request.url)) return text("Forbidden", 403);
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  const { success } = await env.FILE_UPLOADS.limit({ key: ip });
  if (!success) return text("Too many uploads from this address; try again in a minute.", 429);
  const length = Number(request.headers.get("content-length") ?? 0);
  if (!Number.isInteger(length) || length <= 0) return text("A file's length is needed.", 411);
  if (length > MAX_FILE) return text("Too big.", 413);
  const key = roomKey(room, hash);
  // Only who may edit the scene adds to it. Asked of its setting alone: a room whose scene is gone goes on to the budget's
  // "no scene" below, which a page sharing its scene there again takes as "not there yet" and asks once more.
  if (!(await isKnown(env, room))) return text(NO_SCENE, 404);
  if (!(await (await roomOf(env, room)).mayAdd(broughtBy(request)))) return text("Only who may edit this shared scene can add files to it.", 403);
  if (await env.FILES.head(key)) return new Response(null, { status: 200 });
  // Files go only into a room that holds a scene, and so will delete them when it expires (the budget knows which).
  const spent = await spendUpload(env, key, length, { address: addressKey(ip), room });
  if (spent === NO_SCENE) return text(spent, 404);
  if (spent === UPLOADING) return text(spent, 409);
  if (spent) return text(spent, 429);
  const type = request.headers.get("content-type") ?? "";
  try {
    await env.FILES.put(key, request.body, {
      sha256: hash,
      httpMetadata: { contentType: SAFE_TYPE.test(type) ? type : "application/octet-stream" },
      customMetadata: { name: (request.headers.get("x-file-name") ?? "").slice(0, 400) },
    });
  } catch {
    await settleUpload(env, key, false);
    return text("The bytes don't match the hash.", 400);
  }
  // `false` and nothing else: while a new build goes out, the budget may still run the one before, which answers nothing.
  if ((await settleUpload(env, key, true)) === false) {
    await env.FILES.delete(key);
    return text(NO_SCENE, 404);
  }
  return new Response(null, { status: 201 });
}

api.on("HEAD", "/rooms/:room/files/:hash", async (c) => {
  const { room, hash } = c.req.param();
  if (!ROOM_ID.test(room) || !HASH.test(hash)) return c.body(null, 400);
  return c.body(null, (await has(c.env, room, hash, broughtBy(c.req.raw))) ? 200 : NOT_HERE);
});
api.get("/rooms/:room/files/:hash", (c) => {
  const { room, hash } = c.req.param();
  return ROOM_ID.test(room) && HASH.test(hash) ? get(c.env, room, hash, broughtBy(c.req.raw)) : c.body(null, 400);
});
api.put("/rooms/:room/files/:hash", (c) => {
  const { room, hash } = c.req.param();
  if (!ROOM_ID.test(room)) return c.text("That isn't a room's id.", 400);
  if (!HASH.test(hash)) return c.text("That isn't a file's hash.", 400);
  return put(c.env, c.req.raw, room, hash);
});

/**
 * What a page asks before it opens a shared scene, and one that shows it while it does (RoomLook): what this person may do, and which version there
 * is to see. A few bytes from the room's memory, so any number of people looking leave it its time for who is editing.
 */
api.get("/rooms/:room", async (c) => {
  const { room } = c.req.param();
  if (!ROOM_ID.test(room)) return c.body(null, 400);
  const { success } = await c.env.ROOM_LOOKS.limit({ key: c.req.header("cf-connecting-ip") ?? "local" });
  if (!success) return c.body(null, 429);
  c.header("cache-control", "no-store");
  if (!(await isKnown(c.env, room))) return c.json({ state: "none", access: "edit" });
  return c.json(await (await roomOf(c.env, room)).look(broughtBy(c.req.raw)));
});

/**
 * The scene as a file, for who may look and no more. The room says each time whether they may, and which version they are
 * shown; the scene itself, which may be megabytes, comes from it once for each version and place in the world, and from the Worker's own cache for
 * everyone after. The version is never the asker's to name: one from before something was taken out of the scene would still be had.
 */
api.get("/rooms/:room/scene", async (c) => {
  const { room } = c.req.param();
  if (!ROOM_ID.test(room)) return c.body(null, 400);
  const { success } = await c.env.ROOM_LOOKS.limit({ key: c.req.header("cf-connecting-ip") ?? "local" });
  if (!success) return c.body(null, 429);
  if (!(await isKnown(c.env, room))) return c.body(null, NOT_HERE);
  const stub = await roomOf(c.env, room);
  const seq = await stub.shownTo(broughtBy(c.req.raw));
  if (seq === null) return c.body(null, NOT_HERE);
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  const cache = await caches.open("scenes-shown");
  // `v1` goes up when shownDocument leaves out more: what it made before would be served for an hour yet.
  const at = (n: number) => `https://scenes-shown/v1/${room}/${n}`;
  const kept = await cache.match(at(seq));
  if (kept) return new Response(kept.body, { headers: { ...headers, "x-scene-seq": String(seq) } });
  const shown = await stub.sceneShown();
  if (!shown) return c.body(null, NOT_HERE);
  c.executionCtx.waitUntil(cache.put(at(shown.seq), new Response(shown.text, { headers: { "cache-control": "max-age=3600" } })));
  return new Response(shown.text, { headers: { ...headers, "x-scene-seq": String(shown.seq) } });
});

/**
 * The route before files were kept per room, for a tab opened before that deploy and not reloaded since: it reads, from
 * the room of the page it was sent from (/s/<room>, the Referer a same-origin fetch carries) or the bucket's root, and
 * asks for a reload to upload. Remove after 2027-01-31.
 */
function roomOfPage(referer: string | undefined): string | undefined {
  try {
    const room = referer ? /^\/s\/([^/]+)/.exec(new URL(referer).pathname)?.[1] : undefined;
    return room && ROOM_ID.test(room) ? room : undefined;
  } catch {
    return undefined;
  }
}
api.on(["HEAD", "GET", "PUT"], "/files/:hash", async (c) => {
  const hash = c.req.param("hash");
  if (!HASH.test(hash)) return c.body(null, 400);
  if (c.req.method === "PUT") return c.text("3js Studio has been updated: reload the page to share files.", 410);
  const room = roomOfPage(c.req.header("referer"));
  // Such a tab brings nothing: of a room that isn't open to anyone it gets nothing.
  if (c.req.method === "HEAD") return c.body(null, (await has(c.env, room, hash, {})) ? 200 : NOT_HERE);
  return get(c.env, room, hash, {});
});

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname.startsWith("/agents/")) {
      const key = request.headers.get("cf-connecting-ip") ?? "local";
      // Joining is a WebSocket; anything else here is an agent's call, which comes far more often.
      const joining = request.headers.get("upgrade")?.toLowerCase() === "websocket";
      const { success } = await (joining ? env.ROOM_JOINS : env.AGENT_CALLS).limit({ key });
      if (!success && joining) return new Response("Too many rooms joined from this address; try again in a minute.", { status: 429 });
      if (!success) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Too many calls from this address; try again in a minute." } }, { status: 429 });
    }
    const room = await routeAgentRequest(request, env);
    if (room) return room;
    // /api/public/<key> and /api/__sync: the showcase's published pictures (server/publicFiles.ts).
    const published = await publicFiles(request, env, ctx);
    if (published) return published;
    if (new URL(request.url).pathname.startsWith("/api")) return api.fetch(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
