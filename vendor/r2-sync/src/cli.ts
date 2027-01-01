#!/usr/bin/env node
import { basename, resolve } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { copyObject, deleteRemoteObject, listRemote, putObject } from "./client.ts";
import { etagMd5, sameHash } from "./hash.ts";
import { exitCode, runSync } from "./sync.ts";
import { loadState } from "./state.ts";
import type { SyncOptions } from "./types.ts";

// ─────────────────────────── Arg parsing ──────────────────────────────

const OPTIONS = {
  "base-url": { type: "string" },
  "bearer-token": { type: "string" },
  port: { type: "string" },
  "base-path": { type: "string" },
  "env-file": { type: "string" },
  local: { type: "string" },
  baseline: { type: "string", multiple: true },
  state: { type: "string" },
  pull: { type: "boolean" },
  apply: { type: "boolean" },
  delete: { type: "boolean" },
  verbose: { type: "boolean" },
  concurrency: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

type ParsedArgs = ReturnType<
  typeof parseArgs<{
    options: typeof OPTIONS;
    allowPositionals: true;
  }>
>;

function parseAll(): ParsedArgs {
  return parseArgs({
    args: process.argv.slice(2),
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
}

/**
 * Resolve baseUrl + token from flags + env vars. Either source works.
 *   --base-url > $BOA_R2_SYNC_URL > http://127.0.0.1:<--port><--base-path>
 *   --bearer-token > $BOA_R2_SYNC_BEARER_TOKEN > undefined
 */
function resolveEndpoint(values: ParsedArgs["values"]): {
  baseUrl: string;
  token?: string;
} {
  const explicitBase = values["base-url"] ?? process.env.BOA_R2_SYNC_URL;
  const token = values["bearer-token"] ?? process.env.BOA_R2_SYNC_BEARER_TOKEN;

  let baseUrl: string;
  if (explicitBase) {
    baseUrl = explicitBase.replace(/\/$/, "");
  } else {
    const port = Number(values.port);
    if (!Number.isFinite(port) || port <= 0) {
      console.error("No endpoint configured. Set --base-url=<url> (or $BOA_R2_SYNC_URL), or --port=<n> for localhost.");
      process.exit(2);
    }
    const basePath = values["base-path"] ?? "/api/__sync";
    baseUrl = `http://127.0.0.1:${port}${basePath}`;
  }

  // Guard rail: hitting a remote URL without a token is almost certainly a mistake.
  if (baseUrl.startsWith("https://") && !token) {
    console.error("Refusing to hit a remote https URL without --bearer-token (or $BOA_R2_SYNC_BEARER_TOKEN).");
    process.exit(2);
  }

  return { baseUrl, token };
}

// ─────────────────────────── Subcommand: sync (default) ───────────────────────────

/**
 * Read the committed fingerprint record: `{ "<key>": "<hex md5, possibly truncated>" }`.
 *
 * Deliberately strict. A baseline that silently fails to load would downgrade the sync to a plain
 * two-way diff — which is the exact behaviour it was added to prevent, arriving without a word.
 */
async function loadBaseline(paths: string[], opts: { allowEmpty?: boolean } = {}): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const path of paths) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(path, "utf8"));
    } catch (err) {
      console.error(`Could not read baseline ${path}: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error(`Baseline ${path} must be a JSON object of key → content hash.`);
      process.exit(2);
    }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) map.set(key, value);
    }
  }
  if (map.size === 0 && !opts.allowEmpty) {
    console.error(`Baseline has no entries — refusing to run as if there were no baseline.`);
    process.exit(2);
  }
  return map;
}

async function buildSyncOptions(values: ParsedArgs["values"]): Promise<SyncOptions> {
  const local = values.local;
  if (!local) {
    console.error("Missing required flag: --local=<path>");
    process.exit(2);
  }
  // A number that isn't one starts no workers: nothing transfers, and the run ends as a success.
  const concurrency = Number(values.concurrency ?? 16);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    console.error(`--concurrency must be a whole number from 1, not "${values.concurrency}".`);
    process.exit(2);
  }

  const { baseUrl, token } = resolveEndpoint(values);

  let baseline = values.baseline?.length
    ? await loadBaseline(
        values.baseline.map((p) => resolve(p)),
        { allowEmpty: true },
      )
    : undefined;
  // An empty record is refused, because a record that silently failed to load looks the same. The one
  // time it is honest is an app's very first push: nothing recorded because nothing was ever pushed.
  // The bucket says which: when it is empty too, there is nothing a baseline could protect.
  if (baseline && baseline.size === 0) {
    const remote = await listRemote(baseUrl, { token });
    if (remote.size > 0) {
      console.error(
        `Baseline has no entries but the bucket holds ${remote.size} objects — refusing to run as if there were no baseline.`,
      );
      process.exit(2);
    }
    console.log("First push: the record and the bucket are both empty, so there is no baseline to compare against.");
    baseline = undefined;
  }

  return {
    localDir: resolve(local),
    baseUrl,
    token,
    direction: values.pull ? "pull" : "push",
    apply: values.apply ?? false,
    delete: values.delete ?? false,
    verbose: values.verbose ?? false,
    concurrency,
    baseline,
    state: values.state ? await loadState(resolve(values.state)) : undefined,
    statePath: values.state ? resolve(values.state) : undefined,
  };
}

// ─────────────────────────── Subcommand: verify ───────────────────────

/**
 * Hold the committed record against the bucket and say where they disagree. No local walk, no
 * hashing — one listing and a map lookup — so it is cheap enough to run in CI and after every push.
 *
 * It exists because the two can drift apart in complete silence. A push that writes the record from
 * a partial or stale mirror, or an operator who stages only the hunk they meant and drops the rest
 * of a regenerated record, both leave git describing a bucket that does not exist. Nothing in the
 * app notices: the keys still resolve, the `?v=` still looks like a hash, and the bytes behind it
 * are somebody's old copy. The only previous way to find out was to read the `behind` list of a
 * dry-run push, which nobody runs when they have nothing to push.
 */
async function cmdVerify(values: ParsedArgs["values"]): Promise<void> {
  if (!values.baseline?.length) {
    console.error("Usage: boa-r2-sync verify --baseline=<path> [--baseline=<path>…]");
    process.exit(2);
  }
  const { baseUrl, token } = resolveEndpoint(values);
  const baseline = await loadBaseline(values.baseline.map((p) => resolve(p)));
  const remote = await listRemote(baseUrl, { token });

  const mismatched: Array<{ key: string; recorded: string; actual: string; uploaded?: string }> = [];
  const missing: string[] = [];
  for (const [key, recorded] of baseline) {
    const o = remote.get(key);
    if (!o) {
      missing.push(key);
      continue;
    }
    const actual = etagMd5(o.etag);
    // An unusable ETag (multipart) cannot be compared against an MD5 and is not evidence of
    // anything; saying otherwise would make every large master look broken forever.
    if (actual && !sameHash(recorded, actual)) {
      mismatched.push({ key, recorded, actual: actual.slice(0, recorded.length), uploaded: o.uploaded });
    }
  }
  const unrecorded = [...remote.keys()].filter((k) => !baseline.has(k));

  console.log(
    `${baseline.size} recorded · ${remote.size} in bucket · ` +
      `${mismatched.length} mismatched · ${missing.length} missing · ${unrecorded.length} unrecorded`,
  );
  if (mismatched.length) {
    console.log(`\nThe bucket holds different bytes than the record says — the app is serving these`);
    console.log(`under a ?v= that describes something else:`);
    for (const m of mismatched) {
      console.log(
        `  ! ${m.key}  (recorded ${m.recorded}, bucket ${m.actual}${m.uploaded ? `, written ${m.uploaded}` : ""})`,
      );
    }
  }
  if (missing.length) {
    console.log(`\nRecorded but NOT in the bucket — the app will request these and get a 404:`);
    for (const k of missing) console.log(`  - ${k}`);
  }
  if (unrecorded.length) {
    console.log(`\nIn the bucket but not in the record (harmless; nothing asks for them):`);
    for (const k of unrecorded) console.log(`  ? ${k}`);
  }
  // Unrecorded objects are not a failure: an orphan costs storage and nothing else. The other two
  // are, because each one is a lie the app is acting on.
  if (mismatched.length || missing.length) process.exit(4);
  console.log(`\nThe record and the bucket agree.`);
}

// ─────────────────────────── Subcommand handlers ──────────────────────

async function cmdList(values: ParsedArgs["values"], positionals: string[]): Promise<void> {
  const { baseUrl, token } = resolveEndpoint(values);
  const prefix = positionals[0];
  const remote = await listRemote(baseUrl, { token, prefix });

  if (remote.size === 0) {
    console.log(prefix ? `No objects with prefix "${prefix}".` : "Bucket is empty.");
    return;
  }
  console.log(`${remote.size} object(s)${prefix ? ` with prefix "${prefix}"` : ""}:`);
  for (const [, o] of remote) {
    console.log(`  ${o.key}  (${formatBytes(o.size)})`);
  }
}

async function cmdUpload(values: ParsedArgs["values"], positionals: string[]): Promise<void> {
  const localFile = positionals[0];
  if (!localFile) {
    console.error("Usage: boa-r2-sync upload <local-file> [r2-key]");
    process.exit(2);
  }
  const key = positionals[1] ?? `images/${basename(localFile)}`;

  const { baseUrl, token } = resolveEndpoint(values);
  const contentType = guessContentType(localFile);
  const fileStat = await stat(localFile);
  await putObject(baseUrl, key, localFile, { token, contentType });
  console.log(`Uploaded ${localFile} → ${key} (${formatBytes(fileStat.size)})`);
}

async function cmdDelete(values: ParsedArgs["values"], positionals: string[]): Promise<void> {
  const key = positionals[0];
  if (!key) {
    console.error("Usage: boa-r2-sync delete <r2-key>");
    process.exit(2);
  }
  const { baseUrl, token } = resolveEndpoint(values);
  await deleteRemoteObject(baseUrl, key, { token });
  console.log(`Deleted ${key}`);
}

async function cmdCopy(values: ParsedArgs["values"], positionals: string[]): Promise<void> {
  const from = positionals[0];
  const to = positionals[1];
  if (!from || !to) {
    console.error("Usage: boa-r2-sync copy <from-key> <to-key>");
    process.exit(2);
  }
  const { baseUrl, token } = resolveEndpoint(values);
  await copyObject(baseUrl, from, to, { token });
  console.log(`Copied ${from} → ${to}`);
}

async function cmdRename(values: ParsedArgs["values"], positionals: string[]): Promise<void> {
  const from = positionals[0];
  const to = positionals[1];
  if (!from || !to) {
    console.error("Usage: boa-r2-sync rename <old-key> <new-key>");
    process.exit(2);
  }
  // Copy then delete, on one key, would delete the object.
  if (from === to) {
    console.log(`${from} already has that name, nothing to do.`);
    return;
  }
  const { baseUrl, token } = resolveEndpoint(values);
  await copyObject(baseUrl, from, to, { token });
  await deleteRemoteObject(baseUrl, from, { token });
  console.log(`Renamed ${from} → ${to}`);
}

// ─────────────────────────── Helpers ──────────────────────────────────

function guessContentType(path: string): string | undefined {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    avif: "image/avif",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    m4a: "audio/mp4",
    mp4: "video/mp4",
    webm: "video/webm",
    m4v: "video/x-m4v",
    mov: "video/quicktime",
    pdf: "application/pdf",
    json: "application/json",
    html: "text/html",
    css: "text/css",
    js: "application/javascript",
  };
  return map[ext];
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

// ─────────────────────────── Help ─────────────────────────────────────

function printHelp(): void {
  console.log(`boa-r2-sync — R2 directory sync + per-file management

USAGE
  boa-r2-sync [<subcommand>] [args] [flags]

SUBCOMMANDS
  (default)               Bulk directory sync (requires --local)
  list [prefix]           List objects, optionally filtered by prefix
  upload <file> [key]     Upload one file. Default key: images/<basename>
  delete <key>            Delete one object
  copy <from> <to>        Server-side copy (object stays at both keys)
  rename <from> <to>      Copy + delete (R2 has no atomic rename)
  verify --baseline=<p>   Hold the committed record against the bucket and report every
                          disagreement. One listing, no local walk - cheap enough for CI.

ENDPOINT (any subcommand)
  --base-url=<url>        Full URL of the mounted sync route (e.g. https://app.com/api/__sync)
                          Or set $BOA_R2_SYNC_URL.
  --bearer-token=<tok>    Bearer token for remote URLs. Or set $BOA_R2_SYNC_BEARER_TOKEN.
  --port=<n>              Local wrangler dev port (used when --base-url is absent)
  --base-path=<p>         Route mount path with --port (default: /api/__sync)
  --env-file=<path>       Pre-load env vars from a dotenv-style file before reading config.

SYNC-ONLY (default subcommand)
  --local=<path>          Local directory root (required)
  --baseline=<path>       JSON of key → content hash, as last agreed (the app's committed asset
                          version list). Turns the two-way size diff into a three-way content
                          comparison, so a file somebody else changed is reported instead of
                          overwritten. Costs an MD5 pass over the local tree.
                          Repeatable — pass it once per file when an app splits its record
                          (e.g. shipped vs dev-only); later files win on duplicate keys.
  --state=<path>          This machine's own record of what it last exchanged with the bucket,
                          written after every successful --apply (and never committed). Per key it
                          replaces the baseline as the reference point, which is the only way to
                          tell "my mirror is old" from "I did this work" - held against a shared
                          record those two are the same signal, and a stale mirror pushes an old
                          copy of everything while the guard reports nothing. A key the file has
                          never seen falls back to the baseline, so a first run costs nothing and
                          bootstraps the rest. Safe to delete; you lose only the distinction.
                          A file it knows that was deleted from the bucket isn't sent again. To fill
                          an emptied bucket, delete the state file first.
  --pull                  Reverse direction (remote → local). Default: push.
  --apply                 Execute the plan. Default: dry-run.
  --delete                Also remove destination-only entries. Requires --apply.
                          Keys named in the baseline are never deleted — the record says they belong.
  --concurrency=<n>       Parallel transfer pool, a whole number from 1 (default: 16)
  --verbose               Per-file output instead of prefix-grouped summary.

EXIT CODES
  0  clean   1  a transfer failed   2  bad usage/config   3  changed on both sides, nothing chosen
  4  verify: the record and the bucket disagree
  5  a push held back a file you have an older copy of, or one deleted from the bucket since.
     Everything else was sent. Sort those out and push again before recording the bucket.
     Files only missing here don't count.

AUTH
  - Localhost dev: no token needed if R2_SYNC_BEARER_TOKENS is unset on the worker.
  - Remote / prod: token required. The CLI refuses https URLs without one.

See @boxofapps/r2-sync/server for the Hono factory the host app registers.`);
}

// ─────────────────────────── Entry ────────────────────────────────────

const SUBCOMMANDS = new Set(["list", "upload", "delete", "copy", "rename", "verify"]);

export async function run(): Promise<void> {
  const { values, positionals } = parseAll();

  if (values.help) {
    printHelp();
    return;
  }

  // Load env file before anything reads process.env (resolveEndpoint).
  if (values["env-file"]) process.loadEnvFile(values["env-file"]);

  const sub = positionals[0];
  if (sub && SUBCOMMANDS.has(sub)) {
    const rest = positionals.slice(1);
    switch (sub) {
      case "list":
        await cmdList(values, rest);
        return;
      case "upload":
        await cmdUpload(values, rest);
        return;
      case "delete":
        await cmdDelete(values, rest);
        return;
      case "copy":
        await cmdCopy(values, rest);
        return;
      case "rename":
        await cmdRename(values, rest);
        return;
      case "verify":
        await cmdVerify(values);
        return;
    }
  }
  // Without this, any other word fell through to the sync, whose default is a push: `pull --apply` pushed.
  if (sub !== undefined) {
    console.error(
      `Unknown subcommand "${sub}".` +
        (sub === "pull"
          ? " To pull, use the flag: --pull."
          : sub === "push"
            ? " A push is the default: leave it out."
            : "") +
        " See --help.",
    );
    process.exit(2);
  }

  // Default: directory sync (backwards-compatible with the original CLI).
  const code = exitCode(await runSync(await buildSyncOptions(values)));
  if (code === 5) {
    console.error(`\nFiles were held back (above): this folder is not what the bucket holds, so don't record it yet.`);
  }
  if (code) process.exit(code);
}

// This file is the bin entry — always run. The previous
// `process.argv[1] === fileURLToPath(import.meta.url)` guard breaks under
// pnpm on Windows: argv[1] is the symlinked node_modules path, while
// import.meta.url resolves to the realpath in libs/, so the strings
// never match and the CLI exits silently.
try {
  await run();
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
