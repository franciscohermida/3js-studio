// 3js Studio's Worker: the scene rooms at /agents/scene-room/<id> (the Agents SDK routes them),
// a small API at /api, and the built app for everything else.
import { routeAgentRequest } from "agents";
import { Hono } from "hono";

import { MAX_FILE, ROOM_ID, roomKey, SAFE_TYPE } from "./files.ts";
import { sameSite } from "./origin.ts";
import { publicFiles } from "./publicFiles.ts";
import { addressKey, NO_SCENE, settleUpload, spendUpload, UPLOADING } from "./uploadBudget.ts";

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

/**
 * The files of rooms shared before files were kept per room (2026-12-14), 26 of them, are at the bucket's root under
 * their hash alone: still read, by any room that names them, until they are deleted by hand. Nothing new goes there.
 */
const read = async (env: Env, room: string | undefined, hash: string) => (room ? await env.FILES.get(roomKey(room, hash)) : null) ?? (await env.FILES.get(hash));
const has = async (env: Env, room: string | undefined, hash: string) => !!((room ? await env.FILES.head(roomKey(room, hash)) : null) ?? (await env.FILES.head(hash)));

async function get(env: Env, room: string | undefined, hash: string) {
  const file = await read(env, room, hash);
  if (!file) return new Response(null, { status: 404 });
  return new Response(file.body, {
    headers: {
      "content-type": file.httpMetadata?.contentType ?? "application/octet-stream",
      "x-file-name": file.customMetadata?.name ?? "",
      "x-content-type-options": "nosniff",
      "content-disposition": "attachment",
      "content-security-policy": "default-src 'none'; sandbox",
      // Its name is its content: it can't change.
      "cache-control": "public, max-age=31536000, immutable",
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
  await settleUpload(env, key, true);
  return new Response(null, { status: 201 });
}

api.on("HEAD", "/rooms/:room/files/:hash", async (c) => {
  const { room, hash } = c.req.param();
  if (!ROOM_ID.test(room) || !HASH.test(hash)) return c.body(null, 400);
  return c.body(null, (await has(c.env, room, hash)) ? 200 : 404);
});
api.get("/rooms/:room/files/:hash", (c) => {
  const { room, hash } = c.req.param();
  return ROOM_ID.test(room) && HASH.test(hash) ? get(c.env, room, hash) : c.body(null, 400);
});
api.put("/rooms/:room/files/:hash", (c) => {
  const { room, hash } = c.req.param();
  if (!ROOM_ID.test(room)) return c.text("That isn't a room's id.", 400);
  if (!HASH.test(hash)) return c.text("That isn't a file's hash.", 400);
  return put(c.env, c.req.raw, room, hash);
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
  if (c.req.method === "HEAD") return c.body(null, (await has(c.env, room, hash)) ? 200 : 404);
  return get(c.env, room, hash);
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
