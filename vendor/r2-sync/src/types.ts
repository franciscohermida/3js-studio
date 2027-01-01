export type Direction = "push" | "pull";

export interface LocalFile {
  /** R2 key — path relative to localDir, normalized to forward slashes. */
  key: string;
  /** Absolute filesystem path. */
  path: string;
  /** Size in bytes. */
  size: number;
  /** Hex MD5 of the contents. Only computed when a baseline is supplied. */
  hash?: string;
}

export interface RemoteObject {
  key: string;
  size: number;
  etag: string;
  /**
   * When R2 last wrote this object, ISO-8601. Reported by the listing, never consulted by
   * `computePlan` — see the note there on why content, not clocks, decides a sync. It is here for
   * the forensic question that follows a bad push: *which side is newer?*
   */
  uploaded?: string;
}

/**
 * One entry in a sync plan. Represented uniformly across push/pull.
 *
 * - For `create`/`update`: `size` is the source side's size. `otherSize`
 *   (only on `update`) is the destination's current size.
 * - For `remove`: `size` is the destination's size (the thing being deleted).
 * - `localPath` is set whenever the entry references a local file
 *   (push create/update source, pull remove target) so the applier doesn't
 *   re-walk to find it.
 */
export interface PlanEntry {
  key: string;
  size: number;
  otherSize?: number;
  localPath?: string;
  /**
   * Why this entry landed where it did. `size` means the two sides were only compared by length —
   * the answer before content comparison existed, and still the answer when an ETag is unusable.
   * `deleted` means the bucket no longer has a file this machine synced and hasn't touched since.
   */
  reason?: "size" | "content" | "mine" | "theirs" | "deleted" | "diverged";
}

export interface SyncPlan {
  direction: Direction;
  create: PlanEntry[];
  update: PlanEntry[];
  /** Identical entries — the count is what gets rendered; a dump of 1000 no-ops helps nobody. */
  skipCount: number;
  /**
   * The same entries, by key. Not for display: these are the keys both sides already agree on, and
   * a run that finishes cleanly writes them into the sync state alongside what it transferred.
   * Without them a first run would remember only the handful of files it happened to move.
   */
  skippedKeys: string[];
  remove: PlanEntry[];
  /**
   * Destination changed since the baseline while the source did not — somebody else's work.
   * Never transferred: pushing these is exactly the silent overwrite the baseline exists to stop.
   * On a push, `localPath` is set when an old copy is here, and not when the file is only missing.
   * Always empty without a baseline.
   */
  behind: PlanEntry[];
  /**
   * Both sides moved away from the baseline, differently. A decision, not a transfer.
   * Always empty without a baseline.
   */
  diverged: PlanEntry[];
  /**
   * A baseline was supplied but the destination offered no usable fingerprint for any object, so
   * the three-way comparison was abandoned in favour of the plain two-way one. Set only in the
   * wholesale case — a handful of unreadable ETags is handled per key, conservatively.
   */
  degraded?: boolean;
}

export interface SyncOptions {
  /** Absolute path to the local directory to sync. */
  localDir: string;
  /** Base URL of the host app's mounted sync route. */
  baseUrl: string;
  /** Bearer token. Required when hitting a deployed (non-localhost) worker. */
  token?: string;
  /** Default: "push". */
  direction?: Direction;
  /** Default: false (dry-run). */
  apply?: boolean;
  /** Also delete destination-only entries. Requires apply. Default: false. */
  delete?: boolean;
  /** Default: 16. */
  concurrency?: number;
  /** Default: false. */
  verbose?: boolean;
  /**
   * Key → content fingerprint, as last agreed. In practice the app's committed asset list, which
   * makes git the arbiter of who changed what without git storing a single image.
   *
   * Supplying it turns the diff from a two-way size comparison into a three-way content comparison,
   * which is what separates "I changed this" from "somebody else did". It costs an MD5 pass over
   * the local tree, which is why it is opt-in.
   */
  baseline?: Map<string, string>;
  /**
   * Key → content fingerprint as THIS machine last exchanged it with the bucket. Per key it
   * replaces the baseline as the reference point, which is what separates "my mirror is old" from
   * "I did this work" — the one thing a shared record cannot tell you. See `state.ts`.
   */
  state?: Map<string, string>;
  /**
   * Where to write the updated state after a successful apply. Set by the CLI whenever `--state` is
   * given; a dry run never writes it.
   */
  statePath?: string;
}

export interface SyncResult {
  plan: SyncPlan;
  /** Successful create+update transfers. 0 in dry-run. */
  applied: number;
  /** Successful delete operations. 0 in dry-run or without --delete. */
  deleted: number;
  /** Failed transfers (logged to stderr). 0 in dry-run. */
  failed: number;
}
