// 3js Studio's Worker: the scene rooms at /agents/scene-room/<id> (the Agents SDK routes them),
// a small API at /api, and the built app for everything else.
import { routeAgentRequest } from "agents";
import { Hono } from "hono";

import { MAX_FILE, ROOM_ID, roomKey, SAFE_TYPE } from "./files.ts";
import { sameSite } from "./origin.ts";
import { publicFiles } from "./publicFiles.ts";
import { BUDGET_SPENT, refundUpload, spendUpload } from "./uploadBudget.ts";

export { SceneRoom } from "./SceneRoom.ts";
export { UploadBudget } from "./uploadBudget.ts";

const api = new Hono<{ Bindings: Env }>().basePath("/api");
api.get("/health", (c) => c.json({ ok: true }));

/**
 * A shared scene's files. A file's name in R2 is its SHA-256, which R2 checks as it stores: the first upload of a file
 * stands, and nobody overwrites anybody. Anyone with an address can upload (accounts come later), so what comes back can
 * never act as this site: only image and zip types are kept, always as a download, sandboxed and unsniffed. The bucket
 * expires a room's file 30 days after it was stored (a lifecycle rule on 3js-studio-files, scoped to rooms/), and the site's uploads have a daily
 * budget (uploadBudget.ts): a room asks its people to send again what has expired (src/lib/sync/roomFiles.ts).
 */
const HASH = /^[0-9a-f]{64}$/;

/** A file of a room shared before files were kept per room (2026-12-14) is at the bucket's root, under its hash alone. */
const read = async (env: Env, room: string, hash: string) => (await env.FILES.get(roomKey(room, hash))) ?? (await env.FILES.get(hash));

api.on("HEAD", "/rooms/:room/files/:hash", async (c) => {
  const { room, hash } = c.req.param();
  if (!ROOM_ID.test(room) || !HASH.test(hash)) return c.body(null, 400);
  return c.body(null, (await c.env.FILES.head(roomKey(room, hash))) ? 200 : 404);
});

api.get("/rooms/:room/files/:hash", async (c) => {
  const { room, hash } = c.req.param();
  if (!ROOM_ID.test(room) || !HASH.test(hash)) return c.body(null, 400);
  const file = await read(c.env, room, hash);
  if (!file) return c.body(null, 404);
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
});

api.put("/rooms/:room/files/:hash", async (c) => {
  const { room, hash } = c.req.param();
  if (!ROOM_ID.test(room)) return c.text("That isn't a room's id.", 400);
  if (!HASH.test(hash)) return c.text("That isn't a file's hash.", 400);
  if (!sameSite(c.req.header("origin"), c.req.url)) return c.text("Forbidden", 403);
  const { success } = await c.env.FILE_UPLOADS.limit({ key: c.req.header("cf-connecting-ip") ?? "local" });
  if (!success) return c.text("Too many uploads from this address; try again in a minute.", 429);
  const length = Number(c.req.header("content-length") ?? 0);
  if (!length) return c.text("A file's length is needed.", 411);
  if (length > MAX_FILE) return c.text("Too big.", 413);
  if (await c.env.FILES.head(roomKey(room, hash))) return c.body(null, 200);
  if (!(await spendUpload(c.env, length))) return c.text(BUDGET_SPENT, 429);
  const type = c.req.header("content-type") ?? "";
  try {
    await c.env.FILES.put(roomKey(room, hash), c.req.raw.body, {
      sha256: hash,
      httpMetadata: { contentType: SAFE_TYPE.test(type) ? type : "application/octet-stream" },
      customMetadata: { name: (c.req.header("x-file-name") ?? "").slice(0, 400) },
    });
  } catch {
    await refundUpload(c.env, length);
    return c.text("The bytes don't match the hash.", 400);
  }
  return c.body(null, 201);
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
