// Programmatic entry point. The CLI (src/cli.ts) wraps these.
// The server-side Hono route is exported separately from "@boxofapps/r2-sync/server"
// so non-Worker consumers don't pull in @cloudflare/workers-types transitively.

export { runSync } from "./sync.ts";
export { etagMd5, md5File, sameHash } from "./hash.ts";
export type { Direction, LocalFile, PlanEntry, RemoteObject, SyncOptions, SyncPlan, SyncResult } from "./types.ts";
