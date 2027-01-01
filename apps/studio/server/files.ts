// What a shared scene's files may be, and an image fetched for an agent, which has no way to upload one itself.
import { addressKey, NO_SCENE, settleUpload, spendUpload } from "./uploadBudget.ts";

/**
 * A room's files are kept under its id, `rooms/<room>/<hash>`: deleted with the room (nothing expires by age), counted per
 * room, and apart from the rest of the bucket, which stays for what should last. A texture shared in two rooms is two
 * copies; a room is one scene, so that is rare.
 */
/** A room's id as its address takes it (/s/<id>, src/lib/sync/client.ts): no character that could leave its prefix. */
export const ROOM_ID = /^[A-Za-z0-9_-]{6,64}$/;
export const roomKey = (room: string, hash: string) => `rooms/${room}/${hash}`;

/** A Worker's request body on most plans. An upload streams into R2, so its memory isn't what limits this. */
export const MAX_FILE = 100 * 1024 * 1024;
/** An image a room fetches is held in memory to hash it: a 4K HDR is about 25 MB. */
const MAX_FETCHED = 48 * 1024 * 1024;
/** The types kept as they came; anything else is kept as bytes with no type. */
export const SAFE_TYPE = /^(image\/(png|jpeg|webp|gif|avif|bmp|tiff|x-tga|vnd\.radiance|x-exr)|application\/zip)$/;
const BY_EXTENSION: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", tga: "image/x-tga", hdr: "image/vnd.radiance", exr: "image/x-exr" };

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** An image whose server doesn't say its length is gathered in parts, then joined: two copies for a moment, so less of it. */
const MAX_UNSIZED = 24 * 1024 * 1024;
/** Redirects followed, each to https again. */
const MAX_REDIRECTS = 5;

/**
 * Fetches an image for a room and keeps it on R2 under its SHA-256, the key a Dome light's image or a bitmap's asset
 * takes; the room's people fetch it from there as they do any of its files. Only https (or this site's own address),
 * redirects too, only image types, at most 48 MB (24 MB when the server doesn't say how big). It runs in the room's
 * Durable Object, whose memory every room's work shares: the room fetches one at a time (SceneRoom), and an image the
 * server sizes is read straight into one buffer. Returns the key, or what stopped it.
 */
export async function fetchImage(env: Env, room: string, caller: string, address: string, site: string): Promise<{ key: string; name: string } | { problem: string }> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { problem: `${address} isn't an address` };
  }
  const allowed = (u: URL) => u.protocol === "https:" || u.host === new URL(site).host;
  if (!allowed(url)) return { problem: "only https addresses can be fetched" };
  // A server that stalls doesn't hold the room awake: the whole fetch, redirects and body, has a minute.
  const signal = AbortSignal.timeout(60_000);
  let got: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    try {
      got = await fetch(url, { redirect: "manual", signal });
    } catch (error) {
      return { problem: `it couldn't be fetched (${error instanceof Error ? error.message : String(error)})` };
    }
    const to = got.status >= 300 && got.status < 400 ? got.headers.get("location") : null;
    if (!to) break;
    url = new URL(to, url);
    if (!allowed(url)) return { problem: "it redirects away from https" };
    got = null;
  }
  if (!got) return { problem: "it redirects too many times" };
  const name = decodeURIComponent(url.pathname.split("/").pop() || "image").slice(0, 400);
  const extension = /.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (!got.ok || !got.body) return { problem: `it answered ${got.status}` };
  const said = (got.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  // Servers often say octet-stream for an HDR or EXR: the name decides then.
  const type = SAFE_TYPE.test(said) && said !== "application/zip" ? said : BY_EXTENSION[extension];
  if (!type) return { problem: `that isn't an image (${said || "no type"}, .${extension || "no extension"})` };
  const length = Number(got.headers.get("content-length") ?? 0);
  if (length > MAX_FETCHED) return { problem: "it is over 48 MB" };
  const limit = length > 0 ? length : MAX_UNSIZED;
  // Sized: one buffer, filled as it comes. Unsized: parts, joined once.
  const sized = length > 0 ? new Uint8Array(length) : null;
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = got.body.getReader();
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      return { problem: "it took over a minute to arrive" };
    }
    const { done, value } = chunk;
    if (done) break;
    if (size + value.byteLength > limit) {
      await reader.cancel();
      return { problem: sized ? "it sent more than it said" : "it is over 24 MB, and its server doesn't say its size" };
    }
    if (sized) sized.set(value, size);
    else parts.push(value);
    size += value.byteLength;
  }
  let bytes: Uint8Array;
  if (sized) bytes = size === length ? sized : sized.subarray(0, size);
  else {
    bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts.splice(0)) {
      bytes.set(p, at);
      at += p.byteLength;
    }
  }
  const key = hex(await crypto.subtle.digest("SHA-256", bytes));
  const stored = roomKey(room, key);
  if (await env.FILES.head(stored)) return { key, name };
  // A new file counts as an upload does: the agent's address (its caller's, by /64 for IPv6) and the room.
  const spent = await spendUpload(env, stored, bytes.byteLength, { address: addressKey(caller), room });
  if (spent) return { problem: spent };
  try {
    await env.FILES.put(stored, bytes, { sha256: key, httpMetadata: { contentType: type }, customMetadata: { name } });
  } catch (error) {
    await settleUpload(env, stored, false);
    return { problem: `it couldn't be stored (${error instanceof Error ? error.message : String(error)})` };
  }
  if ((await settleUpload(env, stored, true)) === false) {
    await env.FILES.delete(stored);
    return { problem: NO_SCENE };
  }
  return { key, name };
}
