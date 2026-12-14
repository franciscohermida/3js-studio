import { Hono } from "hono";
import type { Context } from "hono";

/**
 * Host app's env type. `R2_SYNC_BEARER_TOKENS` is optional:
 * - **Unset (typical dev):** the route is open to requests from
 *   `localhost` / `127.0.0.1` only, sent by the CLI or by the dev server's own
 *   pages (another site's Origin is refused). Other hosts get a 404 — invisible.
 * - **Set (typical prod):** route requires `Authorization: Bearer <token>`
 *   matching one of the configured tokens. Localhost requests still need
 *   the bearer if this var is set.
 *
 * Token format (comma-separated entries):
 *   `name:secret`         → unscoped (full bucket access)
 *   `name:prefix:secret`  → scoped to keys starting with `prefix`
 *
 * `name` ends up in `c.get("tokenName")` for log attribution.
 * `prefix` is enforced per-handler so a scoped token can't escape.
 */
export interface R2SyncRouteEnv {
  R2_SYNC_BEARER_TOKENS?: string;
}

/**
 * What `pickTarget` returns — either an R2 bucket directly (whole-bucket
 * sync) or a {bucket, prefix} pair (host-supplied prefix-scoped sync
 * into a folder of a shared/private bucket).
 *
 * The `prefix` here is the HOST APP's prefix (e.g. "customer-uploads/")
 * and is invisible to the client. Per-token prefixes (set via
 * R2_SYNC_BEARER_TOKENS) are LAYERED ON TOP of this and ARE visible to
 * the client — they apply within the host's prefix.
 */
export type R2SyncTarget =
  | R2Bucket
  | {
      bucket: R2Bucket;
      /** Trailing slash is added if missing. */
      prefix?: string;
    };

type ContextVarMap = {
  tokenName: string;
  /** Per-token allowed prefix (empty string = no restriction). */
  allowedPrefix: string;
};

type RouteContext<E extends R2SyncRouteEnv> = Context<{ Bindings: E; Variables: ContextVarMap }>;

interface TokenMatch {
  name: string;
  /** Empty string = no prefix restriction (root token). */
  prefix: string;
}

/**
 * Build a Hono sub-app exposing the endpoints the CLI talks to:
 *
 *   GET    /list?cursor=<c>&prefix=<p>  → { objects, cursor }
 *   GET    /object/<key>                → object body
 *   PUT    /object/<key>                → upload body (Content-Type honored)
 *   DELETE /object/<key>                → delete
 *   POST   /copy                        → JSON { from, to } → copy then return ok
 *
 * Auth (resolved by middleware before each request):
 *   - bearer present + valid → allow, attach tokenName + per-token prefix
 *   - bearer present + invalid → 401
 *   - no bearer + R2_SYNC_BEARER_TOKENS unset + host is localhost + no foreign Origin → allow (dev)
 *   - anything else → 404 (dark to drive-by scanners)
 *
 * `MODE` is intentionally NOT consulted — build flags are not security
 * boundaries. See this package's README.md for the threat model.
 */
export function r2SyncRoute<E extends R2SyncRouteEnv>(
  pickTarget: (env: E) => R2SyncTarget,
): Hono<{ Bindings: E; Variables: ContextVarMap }> {
  const route = new Hono<{ Bindings: E; Variables: ContextVarMap }>();

  function resolveTarget(env: E): { bucket: R2Bucket; prefix: string } {
    const raw = pickTarget(env);
    if ("bucket" in raw) {
      const p = raw.prefix ?? "";
      return { bucket: raw.bucket, prefix: p && !p.endsWith("/") ? `${p}/` : p };
    }
    return { bucket: raw, prefix: "" };
  }

  route.use("*", async (c, next) => {
    const result = await checkAuth(c);
    if (!result.ok) {
      return result.status === 401 ? c.text("Unauthorized", 401) : c.notFound();
    }
    c.set("tokenName", result.tokenName);
    c.set("allowedPrefix", result.allowedPrefix);
    await next();
  });

  route.get("/list", async (c) => {
    const { bucket, prefix: hostPrefix } = resolveTarget(c.env);
    const cursor = c.req.query("cursor") || undefined;

    // Client-supplied prefix (relative to the host prefix). Must be within
    // the token's allowed prefix (if scoped).
    const requestedPrefix = c.req.query("prefix") || "";
    const allowedPrefix = c.get("allowedPrefix") || "";
    if (!prefixWithinScope(requestedPrefix, allowedPrefix)) {
      return c.text("Forbidden: prefix outside token scope", 403);
    }
    // What we actually scan: the most specific of (requested, scoped).
    const effectiveClientPrefix = requestedPrefix || allowedPrefix;
    const fullPrefix = hostPrefix + effectiveClientPrefix;

    const result = await bucket.list({
      cursor,
      prefix: fullPrefix || undefined,
      limit: 1000,
    });

    return c.json({
      objects: result.objects.map((o) => ({
        // Strip host prefix on the way out — client deals in relative keys.
        key: hostPrefix && o.key.startsWith(hostPrefix) ? o.key.slice(hostPrefix.length) : o.key,
        size: o.size,
        etag: o.etag,
        // WHEN the object was written. The three-way comparison deliberately reasons from content
        // alone, and it is right to: a timestamp cannot say whose bytes are correct. But when a
        // push has already gone wrong, "which side is newer" is the question you actually have, and
        // without this there is no way to ask it — R2 knows, and the listing was throwing it away.
        uploaded: o.uploaded.toISOString(),
      })),
      cursor: result.truncated ? result.cursor : null,
    });
  });

  // Hono's wildcard `*` captures the suffix. We extract it from `c.req.path`
  // and decode segment-by-segment so slashes inside the key stay intact while
  // %20 / %unicode in path segments get decoded properly.
  const keyFromPath = (path: string, basePathPrefix = "/object/"): string => {
    const idx = path.indexOf(basePathPrefix);
    const raw = idx >= 0 ? path.slice(idx + basePathPrefix.length) : path;
    return raw.split("/").map(decodeURIComponent).join("/");
  };

  route.get("/object/*", async (c) => {
    const { bucket, prefix } = resolveTarget(c.env);
    const key = keyFromPath(c.req.path);
    if (!keyWithinScope(key, c.get("allowedPrefix") || "")) {
      return c.text("Forbidden: key outside token scope", 403);
    }
    const obj = await bucket.get(prefix + key);
    if (!obj) return c.notFound();
    return new Response(obj.body, {
      headers: {
        "content-length": String(obj.size),
        "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
        etag: obj.httpEtag,
      },
    });
  });

  route.put("/object/*", async (c) => {
    const { bucket, prefix } = resolveTarget(c.env);
    const key = keyFromPath(c.req.path);
    if (!keyWithinScope(key, c.get("allowedPrefix") || "")) {
      return c.text("Forbidden: key outside token scope", 403);
    }
    if (!c.req.raw.body) return c.text("missing body", 400);

    // Pass through Content-Type if the client supplied one — lets R2's
    // GET /object response carry the right MIME without us guessing.
    const contentType = c.req.header("content-type");
    const httpMetadata = contentType ? { contentType } : undefined;

    await bucket.put(prefix + key, c.req.raw.body, httpMetadata ? { httpMetadata } : undefined);
    return c.text("ok");
  });

  route.delete("/object/*", async (c) => {
    const { bucket, prefix } = resolveTarget(c.env);
    const key = keyFromPath(c.req.path);
    if (!keyWithinScope(key, c.get("allowedPrefix") || "")) {
      return c.text("Forbidden: key outside token scope", 403);
    }
    await bucket.delete(prefix + key);
    return c.text("ok");
  });

  /** Copy one object to another key. Used to emulate "rename" via copy+delete. */
  route.post("/copy", async (c) => {
    const { bucket, prefix } = resolveTarget(c.env);
    let body: { from?: unknown; to?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.text("Invalid JSON body", 400);
    }
    const from = typeof body.from === "string" ? body.from : "";
    const to = typeof body.to === "string" ? body.to : "";
    if (!from || !to) return c.text("Missing 'from' or 'to' in body", 400);

    const allowedPrefix = c.get("allowedPrefix") || "";
    if (!keyWithinScope(from, allowedPrefix) || !keyWithinScope(to, allowedPrefix)) {
      return c.text("Forbidden: key outside token scope", 403);
    }

    const src = await bucket.get(prefix + from);
    if (!src) return c.text("source not found", 404);
    await bucket.put(prefix + to, src.body, {
      httpMetadata: src.httpMetadata,
    });
    return c.text("ok");
  });

  return route;
}

// ─────────────────────────────── Auth helpers ─────────────────────────

interface AuthOk {
  ok: true;
  tokenName: string;
  allowedPrefix: string;
}
interface AuthFail {
  ok: false;
  /** 404 = dark to scanners; 401 = explicit signal to token holders. */
  status: 404 | 401;
}
type AuthResult = AuthOk | AuthFail;

async function checkAuth<E extends R2SyncRouteEnv>(c: RouteContext<E>): Promise<AuthResult> {
  const authHeader = c.req.header("authorization");
  const tokensRaw = c.env.R2_SYNC_BEARER_TOKENS;

  // Path 1: bearer auth (explicit)
  if (authHeader?.startsWith("Bearer ")) {
    const provided = authHeader.slice(7).trim();
    const match = await findToken(provided, tokensRaw);
    if (match) return { ok: true, tokenName: match.name, allowedPrefix: match.prefix };
    // Holder of a (perhaps stale) token gets 401 — actionable.
    return { ok: false, status: 401 };
  }

  // Path 2: no bearer header. Two sub-cases:
  //   (a) bearer is REQUIRED (tokens configured) → drive-by, return 404
  //   (b) bearer is OPTIONAL (no tokens configured) → dev mode, only if from localhost
  if (tokensRaw) return { ok: false, status: 404 };

  if (isLocalhostRequest(c) && fromOwnPage(c)) {
    return { ok: true, tokenName: "_dev_", allowedPrefix: "" };
  }
  return { ok: false, status: 404 };
}

/**
 * Whether a dev request comes from the dev server's own pages, or from no page at all. Any web page
 * open in the browser can send to localhost, and `POST /copy` with a text/plain body needs no CORS
 * preflight, so a localhost host alone let any site overwrite objects in the bound bucket. A browser
 * always names the page (Origin); the CLI (Node's fetch) sends none.
 */
function fromOwnPage<E extends R2SyncRouteEnv>(c: RouteContext<E>): boolean {
  const origin = c.req.header("origin");
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === new URL(c.req.url).host;
  } catch {
    return false;
  }
}

/**
 * Best-effort localhost check. Inspects the URL's hostname (constructed by
 * the runtime from the request line) and the Host header. In a deployed
 * Worker neither will be localhost; in `wrangler dev` both are.
 *
 * An attacker on the public Internet could spoof `Host: localhost` to a
 * deployed Worker. To eliminate that residual risk: SET
 * R2_SYNC_BEARER_TOKENS in production. With a token configured we never
 * reach this check — bearer is mandatory.
 */
function isLocalhostRequest<E extends R2SyncRouteEnv>(c: RouteContext<E>): boolean {
  try {
    const url = new URL(c.req.url);
    if (isLocalhostName(url.hostname)) return true;
  } catch {
    // fall through
  }
  const host = (c.req.header("host") ?? "").split(":")[0]?.toLowerCase() ?? "";
  return isLocalhostName(host);
}

function isLocalhostName(name: string): boolean {
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]" || name === "::1";
}

// Workers' SubtleCrypto adds timingSafeEqual. Spelled out because this file compiles inside apps whose
// type-check also loads the DOM lib, whose SubtleCrypto has no such method.
const workersSubtle = crypto.subtle as SubtleCrypto & {
  timingSafeEqual(a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView): boolean;
};

async function findToken(provided: string, raw: string | undefined): Promise<TokenMatch | null> {
  if (!raw) return null;
  const candidates = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const enc = new TextEncoder();
  const providedBytes = enc.encode(provided);

  let matched: TokenMatch | null = null;
  for (const candidate of candidates) {
    const parts = candidate.split(":");
    // Accept name:secret (2 parts, root) or name:prefix:secret (3 parts, scoped).
    if (parts.length !== 2 && parts.length !== 3) continue;

    const name = parts[0]!;
    const secret = parts[parts.length - 1]!;
    const prefix = parts.length === 3 ? parts[1]! : "";

    const secretBytes = enc.encode(secret);
    // Length mismatch can't match — skip without timingSafeEqual (which throws).
    // Tokens should be uniformly fixed-length (e.g. 64 hex chars from
    // openssl rand -hex 32) so length-bucketing leaks nothing usable.
    if (secretBytes.byteLength !== providedBytes.byteLength) continue;

    if (workersSubtle.timingSafeEqual(providedBytes, secretBytes)) {
      // Don't early-return — finishing the loop hides which entry matched
      // from a wall-clock observer. (Cheap given typical N=1–10.)
      matched = { name, prefix };
    }
  }
  return matched;
}

// ──────────────────────────── Scope enforcement ───────────────────────

/**
 * Object-key scope check. Empty allowedPrefix = root token (no restriction).
 * Non-empty = key must start with the prefix exactly. Trailing slash on the
 * prefix is preserved as-is — callers should configure with explicit
 * trailing `/` if they mean "directory".
 */
function keyWithinScope(key: string, allowedPrefix: string): boolean {
  if (!allowedPrefix) return true;
  return key.startsWith(allowedPrefix);
}

/**
 * Prefix scope check for the `?prefix=` query on /list. The requested
 * prefix must be at-or-deeper than the token's allowed prefix.
 *   - allowed="images/", requested=""           → narrows to allowed (caller picks up)
 *   - allowed="images/", requested="images/h"   → OK (deeper)
 *   - allowed="images/", requested="logs/"      → REJECT (sibling)
 *   - allowed="",        requested="anything"   → OK (no restriction)
 */
function prefixWithinScope(requested: string, allowedPrefix: string): boolean {
  if (!allowedPrefix) return true;
  if (!requested) return true;
  return requested.startsWith(allowedPrefix);
}
