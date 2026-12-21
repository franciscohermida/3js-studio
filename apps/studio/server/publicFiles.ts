// Published files: the pictures and data of the site's own pages (its showcase of models), staged into public-r2/ and mirrored into the
// site's public bucket, bound as R2_PUBLIC. The pages themselves ship with the build and name their files here, so the Worker's assets
// stay small.
//
//   GET /api/public/<key>   a published file, or the part of it a Range asks for; `?v=<hash>` (src/published.json), or a
//                           name with its hash in it, makes it immutable
//   /api/__sync/*           @boxofapps/r2-sync's route, which the site owner's upload goes through. It gates itself:
//                           open to localhost while R2_SYNC_BEARER_TOKENS is unset, dark (404) elsewhere.
//
// The bucket is 3js-studio-public, bound in wrangler.jsonc. Unbound, both routes answer 404 (503 with the reason on
// this machine), so a worker without it still runs.
import { r2SyncRoute } from "@boxofapps/r2-sync/server";

import { rangeOf, sayRange } from "./ranges.ts";

/** Typed here rather than in Env: the binding exists only once wrangler.jsonc names it. */
type PublicEnv = { R2_PUBLIC?: R2Bucket; R2_SYNC_BEARER_TOKENS?: string };

const PUBLIC = "/api/public/";
const SYNC = "/api/__sync";
/** A file named by its own bytes (`steam.0123456789.vsq`). */
const HASHED = /\.[0-9a-f]{10}\.[a-z0-9]+$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const sync = r2SyncRoute<PublicEnv>((env) => env.R2_PUBLIC!);

/** The answer for a published-file or sync request, or undefined when the request is neither. */
export async function publicFiles(request: Request, env: Env, ctx: ExecutionContext): Promise<Response | undefined> {
  const url = new URL(request.url);
  const isSync = url.pathname === SYNC || url.pathname.startsWith(`${SYNC}/`);
  if (!isSync && !url.pathname.startsWith(PUBLIC)) return undefined;

  const penv = env as Env & PublicEnv;
  const bucket = penv.R2_PUBLIC;
  if (!bucket) {
    return LOCAL_HOSTS.has(url.hostname)
      ? new Response("R2_PUBLIC is not bound: name the public bucket in wrangler.jsonc", { status: 503 })
      : new Response("Not found", { status: 404 });
  }

  if (isSync) {
    // The sync app routes from its own root (/list, /object/<key>), so it is handed the path below the mount, with the
    // host left alone for its localhost check.
    const inner = new URL(url);
    inner.pathname = url.pathname.slice(SYNC.length) || "/";
    return sync.fetch(new Request(inner, request), penv, ctx);
  }

  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  // A malformed escape (%E0%A4) is the caller's mistake: 400, not an uncaught 500 in the Worker's Issues.
  let key: string;
  try {
    key = decodeURIComponent(url.pathname.slice(PUBLIC.length));
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (!key) return new Response("Not found", { status: 404 });
  // A part of it (ranges.ts) needs its length first, which the bucket tells without the file.
  const asked = request.headers.get("range");
  const whole = request.method === "HEAD" || asked ? await bucket.head(key) : null;
  if ((request.method === "HEAD" || asked) && !whole) return new Response("Not found", { status: 404 });
  const range = asked && whole ? rangeOf(asked, whole.size) : undefined;
  const object = request.method === "HEAD" || range === null ? null : await bucket.get(key, range ? { range: { offset: range[0], length: range[1] - range[0] + 1 } } : undefined);
  const about = object ?? whole;
  if (!about) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  about.writeHttpMetadata(headers);
  headers.set("etag", about.httpEtag);
  // What is here is public: a page on another address may read it too.
  headers.set("access-control-allow-origin", "*");
  // A versioned URL, or a name with its bytes' hash in it, changes when its bytes do, so it can be kept for good; a bare one cannot.
  headers.set("cache-control", url.searchParams.has("v") || HASHED.test(key) ? "public, max-age=31536000, immutable" : "public, max-age=300");
  const status = sayRange(headers, range, about.size);
  return new Response(object?.body ?? null, { status, headers });
}
