# @boxofapps/r2-sync

Sync a local directory ↔ Cloudflare R2 bucket, AND manage individual
objects, via a Hono route mounted inside the host app's own worker. No
separate sync worker. No R2 S3 token on the operator's machine (when
running locally). No SigV4.

> **This is a general directory-sync tool and stays one.** It knows about keys, sizes and content
> fingerprints — never about apps, assets or art. Where those fingerprints come from is the host app's
> business.

## Two modes, one route

| Mode | When | Auth |
|---|---|---|
| **Dev** (localhost) | `wrangler dev` running, no `R2_SYNC_BEARER_TOKENS` set | Open to localhost requests from the CLI or the dev server's own pages (another site's Origin gets 404); non-localhost gets 404 |
| **Prod** (deployed worker) | `R2_SYNC_BEARER_TOKENS` Worker secret set | Bearer token required on every request |

`MODE` is **not** consulted — build flags are not security boundaries.

## How it works

1. The host app mounts `r2SyncRoute(...)` at a non-obvious path (e.g.
   `/api/__sync`). Same mount in dev and prod.
2. The CLI hits that route.
   - Locally: `boa-r2-sync --port=<dev-port>` → talks to `wrangler dev`'s
     loopback. R2 access goes through the host's binding with `remote:
     true`, so wrangler's CF login authorises it — no extra tokens.
   - Remotely: `boa-r2-sync --base-url=<prod-url> --bearer-token=<token>`
     → talks to the deployed worker over HTTPS. Bearer token gates access.
3. **Push** (default) makes R2 look like local. **Pull** makes local
   look like R2. Per-file ops (`list`, `upload`, `delete`, `copy`,
   `rename`) work independently of any directory.

## Quick start in a new app

### 1. Add the package

```bash
pnpm add -F <your-app> @boxofapps/r2-sync
```

`hono` is a peer dep — your app already has it.

### 2. Mount the route

```ts
// server/api/hono.ts
import { Hono } from "hono";
import { r2SyncRoute } from "@boxofapps/r2-sync/server";

export const app = new Hono<{ Bindings: Env }>();
app.route("/api/__sync", r2SyncRoute((env) => env.R2_PUBLIC));
```

Make sure your worker dispatches `/api/__sync/*` to the Hono app. The
factory's middleware decides which mode is active on each request — no
host-app gating needed.

#### Host-app prefix (private/shared bucket case)

When the bucket is shared and you only want to expose one folder:

```ts
app.route(
  "/api/__sync",
  r2SyncRoute((env) => ({ bucket: env.R2_PRIVATE, prefix: "customer-uploads/" })),
);
```

The CLI deals in keys relative to that prefix.

### 3. Add the script

A single dispatcher entry covers every operation. Subcommands route to
per-object ops; with no subcommand (just flags), it's a bulk directory
sync.

```jsonc
// package.json
"scripts": {
  "r2": "boa-r2-sync --env-file=.dev.vars --port=9000 --state=./.r2-sync-state.json"
}
```

Add `.r2-sync-state.json` to the app's `.gitignore`: it is this machine's memory, and without it an old folder
overwrites newer files ([`--state`](#--state-the-half-a-shared-record-cannot-supply)). An app that commits a record
passes it as `--baseline` too ([The record](#the-record-writerecord)).

Then:

```bash
pnpm r2 --help                                # subcommands + flags
pnpm r2 list                                  # list objects
pnpm r2 upload ./file.jpg                     # → images/file.jpg
pnpm r2 delete images/old.jpg                 # delete one key
pnpm r2 rename images/old.jpg images/new.jpg  # copy + delete
pnpm r2 --local=./public-r2                   # bulk dry-run
pnpm r2 --local=./public-r2 --apply           # bulk apply
```

The `--env-file=.dev.vars` flag preloads `BOA_R2_SYNC_URL` +
`BOA_R2_SYNC_BEARER_TOKEN` so the same command works against either a
local dev worker (when those vars are empty and `--port` falls through)
or a deployed worker (when they're set).

### 4. Enable prod use (optional)

For external clients to use the same CLI against your deployed worker:

```bash
# generate per-client token (one per partner)
openssl rand -hex 32

# format: name:secret (root access) OR name:prefix:secret (scoped)
wrangler secret put R2_SYNC_BEARER_TOKENS
# enter: alice:abc123...,bob:images/:def456...
```

Then the external CLI runs:

```bash
boa-r2-sync list --base-url=https://yourapp.com/api/__sync \
                 --bearer-token=$BOA_R2_SYNC_BEARER_TOKEN
```

### 5. Preview without publishing (dev)

A public bucket bound `remote: true` makes the dev server read the live bucket, so seeing new art
would mean pushing it. `localPublicAssets` answers the app's public route from `public-r2/` instead,
and falls through to the bucket for anything not on disk:

```ts
// vite.config.ts, before cloudflare()
import { localPublicAssets } from "@boxofapps/r2-sync/vite";

localPublicAssets({ route: "/public-assets/" }), // the prefix your worker serves public keys under
```

`BOA_LOCAL_ASSETS=off` turns it off, to check what visitors are really served. An app that needs to
know which keys exist locally can import `virtual:local-public-assets` (a `string[]`, empty in a
build); see `src/vite.ts`.

## Subcommands

| Command | What |
|---|---|
| `boa-r2-sync [flags]` | Bulk directory sync (the original — requires `--local`) |
| `boa-r2-sync list [prefix]` | List objects |
| `boa-r2-sync upload <file> [key]` | Upload one file. Default key: `images/<basename>` |
| `boa-r2-sync delete <key>` | Delete one object |
| `boa-r2-sync copy <from> <to>` | Server-side copy (object kept at both keys) |
| `boa-r2-sync rename <from> <to>` | Copy + delete (R2 has no atomic rename). Does nothing when both names are the same |
| `boa-r2-sync verify --baseline=<p>` | Hold the committed record against the bucket and report every disagreement |

Any other word is refused (exit code 2). There is no `pull` or `push` subcommand: a push is the default, a pull is the
`--pull` flag.

## Endpoint flags (any subcommand)

| Flag / env | Default | What |
|---|---|---|
| `--base-url=<url>` / `$BOA_R2_SYNC_URL` | derived from `--port` | Full URL of the mounted sync route |
| `--bearer-token=<t>` / `$BOA_R2_SYNC_BEARER_TOKEN` | none | Required for remote (https) URLs |
| `--port=<n>` | none | Used to derive a localhost URL when `--base-url` is absent |
| `--base-path=<p>` | `/api/__sync` | Mount path with `--port` |
| `--env-file=<path>` | none | Pre-load env vars from a dotenv-style file |

The CLI refuses to hit an https URL without a token (typo guard).

## Sync-only flags (default subcommand)

| Flag | Default | What |
|---|---|---|
| `--local=<path>` | required | Local directory root |
| `--baseline=<path>` | off | JSON of key → content hash, as last agreed. Turns the size diff into a three-way content comparison (see [Diff signal](#diff-signal)). Repeatable. An empty record is refused unless the bucket is empty too: that is a new app's first push, and it runs without a baseline |
| `--state=<path>` | off | **This machine's** record of what it last exchanged with the bucket, rewritten after every successful `--apply` and never committed. Per key it replaces the baseline as the reference point — the only thing that tells a stale mirror from authored work. See [`--state`](#--state-the-half-a-shared-record-cannot-supply) |
| `--pull` | off | Reverse direction (remote → local) |
| `--apply` | off | Execute the plan (default is dry-run) |
| `--delete` | off | Also remove destination-only. Requires `--apply` |
| `--concurrency=<n>` | `16` | Parallel transfer pool size, a whole number from 1 |
| `--verbose` | off | Per-file output instead of prefix-grouped summary |

## Security model

- **Localhost dev:** when `R2_SYNC_BEARER_TOKENS` is unset on the worker,
  requests from `localhost` / `127.0.0.1` are allowed. Non-localhost
  requests get a 404 (route looks invisible). A browser request must also
  come from the dev server's own page (its Origin's host equals the
  request's): any site open in the browser can send to localhost, and
  `POST /copy` with a text/plain body needs no CORS preflight. The CLI
  sends no Origin and is unaffected.
- **Production:** when `R2_SYNC_BEARER_TOKENS` is set, every request
  needs a valid `Authorization: Bearer <token>` — no exceptions, even
  from localhost-spoofed hosts. Invalid token → 401; absent token → 404.
- **Token format:** comma-separated entries. Each entry is `name:secret`
  (root access) or `name:prefix:secret` (scoped to keys starting with
  `prefix`). The `name` ends up in `c.get("tokenName")` for log
  attribution. Tokens should be uniformly fixed-length (e.g.
  `openssl rand -hex 32` → 64 hex chars).
- **Validation** uses `crypto.subtle.timingSafeEqual` and does not
  early-return on first match, so wall-clock observers can't tell
  which token matched.
- **Scope enforcement:** every handler asserts `key.startsWith(prefix)`
  for scoped tokens. The `/copy` endpoint enforces this on both `from`
  and `to`, so a scoped token can't shuffle objects across scopes.

## Safety

- **Default is dry-run** for directory sync. No mutation without `--apply`.
- **`--delete` is opt-in** in both directions. Without it,
  destination-only entries are listed but kept.
- **Production stays dark by default.** Without `R2_SYNC_BEARER_TOKENS`
  set, the deployed worker treats every non-localhost request as a 404.
- **A missing `--local` dir means different things per direction.** `--pull`
  creates it: the mirror is gitignored, so a fresh clone has none, and an empty
  local side is just "download everything". `--push` still fails loudly, because
  there an absent mirror plus `--delete` means "remove every remote object".

### `--delete` answers to your local folder, so make the folder true first

`--delete` removes whatever is in the destination and not in the source. On a
push that means *your local mirror decides what lives*. Mirrors are typically
gitignored working copies — on a fresh clone, or on a machine that never
generated some experience's assets, the mirror is a small subset of the bucket
and `--delete` would take the difference. The failure is silent and total.

Do not reach for a smarter flag. Make the mirror complete first, then delete
what you actually mean to delete, in the open:

```bash
pnpm r2:pull                       # remote → local. Now local ⊇ remote.
rm -rf public-r2/experiences/old-thing/     # prune locally, where you can see it
pnpm exec boa-r2-sync --port=<p> --local=./public-r2 --apply --delete
node scripts/scan-public-r2.ts --prune   # the host's record script: drop their lines too
```

**Order matters, and it is easy to get wrong.** The record script writes down what is
in the mirror. So if you pull first and run it (or `r2:push`, which ends with it)
before pruning, the stale keys you just downloaded get written into the record as
though the app referenced them. Prune locally **before** anything writes the record.

`--prune` makes the record the mirror and nothing else, so it needs the complete mirror
of the first step. Without it, a recorded file missing here keeps its line
([The record](#the-record-writerecord)).

The same asymmetry is why a dry run is worth reading rather than skipping: the
"remote-only (kept)" list is exactly what `--delete` would destroy.

## Diff signal

**Without `--baseline`: size only** — the original behaviour, unchanged. Two
files of equal length are treated as identical, which is wrong for a
regenerated asset that happens to land on the same byte count. Force one
through with `boa-r2-sync upload <file> <key>`.

**With `--baseline`: content, three ways.** Comparing two sides can only say
*that* they differ, never which is newer — storage keeps no record of who wrote
an object or what it replaced. So a plain diff will overwrite a colleague's newer
file with your older one and call it an ordinary update.

A baseline is the fingerprints as last agreed — in practice the app's committed
asset version list, which makes git the arbiter of bytes git never stores. With a
third point of reference, every difference resolves:

| source | destination | verdict | what happens |
|---|---|---|---|
| moved | unchanged | yours | transferred |
| unchanged | moved | theirs | **`behind`** — held back; run the opposite direction first. On a push, exit code 5 when an old copy is here |
| moved | moved, differently | a decision | **`diverged`** — held back; exit code 3 |
| unchanged | unchanged | nothing to do | skipped |

`--baseline` is repeatable, for apps that split their record across several files
(e.g. shipped vs dev-only). Keys named in a baseline are also **protected from
`--delete`**: the record says they belong, so one missing locally means you are
behind, not holding an orphan.

Fingerprints are MD5. R2's ETag *is* the MD5 for an object written in a single
request, so the remote side is free; the local side costs one pass over the tree,
which is why the baseline is opt-in. An object uploaded in parts gets a hash of
its parts' hashes with a `-<n>` suffix — never equal to the file's MD5, so it is
detected and excluded rather than compared. Large video masters will hit this.

If the bucket reports **no** usable fingerprint for anything, the three-way
comparison is abandoned with a warning rather than classifying every file as
somebody else's work — which would hold back every transfer and look like a bug.

Exit codes: `0` clean · `1` a transfer failed · `2` bad usage · `3` diverged · `4` `verify` found a disagreement ·
`5` a push held back a file that is here in an old version, or that was deleted from the bucket since.

`3` and `5` come after everything else was sent. They exist for what is chained behind the push: a host's `r2:push`
usually ends with `&& <write the record from the local folder>`, and with an old copy in that folder the record would
get the old fingerprint while the bucket keeps the new file. So the push stops there, and the record is written by the
next push that holds nothing back. For `5`, the plan lists the files in two groups:

- **Changed by somebody else:** pull (`--pull --apply`), then push again. A pull also downloads everything missing here;
  in an app that keeps part of its folder on purpose, delete the old copies instead: the record keeps their lines.
- **Deleted from the bucket:** a pull doesn't settle these. Delete your copies too, and their lines in the committed
  record if it still names them, or publish one again with `upload`.

A file that is only *missing* here doesn't count, and neither does anything a pull holds back. A dry run ends with the
same code.

### `--state`: the half a shared record cannot supply

Read the table above again for the source column. It says **moved**, and the plan
reads that as *you changed it* — but what it measured was only *your copy differs
from the record*. Those are the same sentence for a file you just authored and for
a file your mirror has simply never caught up on. A baseline is shared; it cannot
distinguish them, because it does not know what your machine has actually seen.

A mirror is gitignored, so nothing guarantees it was derived from the record it is
being held against. Fill one, leave it a few weeks, `git pull` a newer record, and
now **every file you hold** differs from the record. Every one reads as `mine`. A
routine push then rolls the bucket back, file by file, with the guard reporting
nothing out of the ordinary — because from the plan's point of view you authored
several hundred files in an evening.

That is not hypothetical. It is how ~180 objects in one app's public bucket were
reverted across three pushes in September 2026: art, episode audio and voice takes
replaced by copies from weeks earlier, found four days later.

The same ambiguity blocks the repair. Ask that machine to `--pull` and its local
side is now the one that "moved", so the good remote files come back as `behind` —
*yours, don't touch*. Neither direction can move. The missing fact is not on either
side of the comparison: **nobody wrote down which bytes this machine last saw.**

`--state=<path>` is that record — key → MD5, written after every successful
`--apply`, never committed, one file per machine. Per key it takes the baseline's
place as the reference point:

- local matches the state → this machine did not touch it → **never pushed**,
  whatever the shared record says. That includes a file deleted from the bucket
  since: it is held back (exit code 5) until you delete your copy too, or publish
  it again with `upload`
- local differs from the state → authored here → pushed, exactly as before
- remote differs from the state → changed elsewhere → held back, as before

A key the state has never seen falls through to the baseline, so a fresh clone
behaves precisely as it did before the flag existed and one clean run bootstraps
the rest. Deleting the file is safe and costs only the distinction.

**To fill an emptied or new bucket again, delete the state file first.** With it,
every file here reads as deleted from the bucket and nothing is sent; without it,
the next push uploads the whole folder.

**The first push on a machine with no state file has only the baseline to go by**, or nothing at all in
an app without one, so an old copy here can still replace a newer file in the bucket. Before it, read what
the dry run would replace.

What it is not: a lock, a lease, or a clock. It says nothing about anyone else's
machine and it cannot settle a real divergence — two people editing one asset
still have to decide. It removes exactly one failure, and it is the one that
actually happened: **being stale stops being indistinguishable from having done
the work.**

## The record: `writeRecord`

The baseline is a file the host app commits, and the app's own script writes it behind the push, with
`writeRecord` from `@boxofapps/r2-sync/record`:

```ts
await writeRecord({
  folder: join(root, "public-r2"),
  record: join(root, "src", "content", "r2-versions.json"), // or several files, each with the keys it holds
  prune: process.argv.includes("--prune"),
});
```

A recorded file that isn't in the folder **keeps its line**, and the script names it. The mirror is only as complete
as this machine, and a push never deletes, so the file is still in the bucket. (Refusing to write instead would leave
the files just pushed out of the record.) Once a file has left the bucket, its line goes by hand, or with `--prune` on
a machine whose folder is complete.

## `verify` — is the record still true?

The committed record and the bucket can drift apart in complete silence, and
nothing in a running app notices. The keys still resolve, the `?v=` still looks
like a hash, and the bytes behind it are somebody's old copy. Two ways in:

- a push writes the record from a partial or stale mirror
- an operator stages only the hunk they meant, dropping the rest of a regenerated
  record — so git keeps the *correct* record while the bucket holds the wrong bytes

```bash
boa-r2-sync verify --port=<p> --baseline=./path/to/record.json
```

One listing, no local walk, no hashing — cheap enough for CI and after every push.
It reports keys whose bucket bytes disagree with the record (with the time R2 wrote
them, which is usually enough to name the push), keys the record claims that the
bucket does not have, and objects in the bucket that no record mentions. The first
two exit `4`; an unreferenced orphan costs storage and nothing else, so it does not.

Before this existed the only way to find out was to read the `behind` list of a
dry-run push — which nobody runs when they have nothing to push.
