import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { RemoteObject } from "./types.ts";

// Slash-preserving encoder: each path segment is URL-encoded individually,
// segments rejoined with raw `/`. Means the server can pattern-match the
// wildcard route without %2F fights.
function encodeKey(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

/** Auth headers — `Authorization: Bearer <token>` if token present, else nothing. */
function authHeaders(token: string | undefined): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

interface ListResponse {
  objects: Array<{ key: string; size: number; etag: string; uploaded?: string }>;
  cursor: string | null;
}

/**
 * Page through `/list` until the cursor exhausts. `onPage` fires once per
 * page with the running total so callers can render an in-place line.
 *
 * Optional `prefix` filters the listing server-side (in addition to any
 * host-app prefix and any per-token allowed prefix).
 */
export async function listRemote(
  baseUrl: string,
  options: {
    token?: string;
    prefix?: string;
    onPage?: (totalSoFar: number, page: number) => void;
  } = {},
): Promise<Map<string, RemoteObject>> {
  const { token, prefix, onPage } = options;
  const remote = new Map<string, RemoteObject>();
  let cursor: string | null = null;
  let page = 0;
  do {
    const url = new URL(`${baseUrl}/list`);
    if (cursor) url.searchParams.set("cursor", cursor);
    if (prefix) url.searchParams.set("prefix", prefix);
    const r = await fetch(url, { headers: authHeaders(token) });
    if (!r.ok) throw new Error(`list failed: ${r.status} ${await r.text()}`);
    const json = (await r.json()) as ListResponse;
    for (const o of json.objects) remote.set(o.key, o);
    cursor = json.cursor;
    page++;
    onPage?.(remote.size, page);
  } while (cursor);
  return remote;
}

/** Stream a local file up to the host's PUT endpoint. Push --apply.
 *  `contentType` is optional; the server passes it through to R2's
 *  httpMetadata so GETs serve the right MIME. */
export async function putObject(
  baseUrl: string,
  key: string,
  localPath: string,
  options: { token?: string; contentType?: string } = {},
): Promise<void> {
  const body = await readFile(localPath);
  const headers: Record<string, string> = { ...authHeaders(options.token) };
  if (options.contentType) headers["content-type"] = options.contentType;
  const r = await fetch(`${baseUrl}/object/${encodeKey(key)}`, {
    method: "PUT",
    body,
    headers,
  });
  if (!r.ok) throw new Error(`put ${key} failed: ${r.status} ${await r.text()}`);
}

/** GET an object from the host and write it to disk. Pull --apply. */
export async function getObject(
  baseUrl: string,
  key: string,
  localPath: string,
  options: { token?: string } = {},
): Promise<void> {
  const r = await fetch(`${baseUrl}/object/${encodeKey(key)}`, {
    headers: authHeaders(options.token),
  });
  if (!r.ok) throw new Error(`get ${key} failed: ${r.status} ${await r.text()}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await mkdir(dirname(localPath), { recursive: true });
  await writeFile(localPath, buf);
}

export async function deleteRemoteObject(
  baseUrl: string,
  key: string,
  options: { token?: string } = {},
): Promise<void> {
  const r = await fetch(`${baseUrl}/object/${encodeKey(key)}`, {
    method: "DELETE",
    headers: authHeaders(options.token),
  });
  if (!r.ok) throw new Error(`delete ${key} failed: ${r.status} ${await r.text()}`);
}

/** Copy `from` → `to` server-side via POST /copy. Used to emulate rename
 *  (the caller does the subsequent delete). */
export async function copyObject(
  baseUrl: string,
  from: string,
  to: string,
  options: { token?: string } = {},
): Promise<void> {
  const r = await fetch(`${baseUrl}/copy`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeaders(options.token),
    },
    body: JSON.stringify({ from, to }),
  });
  if (!r.ok) throw new Error(`copy ${from} → ${to} failed: ${r.status} ${await r.text()}`);
}

/** Used by pull --apply --delete. Best-effort: missing file is not an error. */
export async function deleteLocalFile(localPath: string): Promise<void> {
  await rm(localPath, { force: true });
}
