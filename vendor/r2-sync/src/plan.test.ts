import { describe, expect, it } from "vite-plus/test";
import { computePlan } from "./plan.ts";
import { exitCode, nextState } from "./sync.ts";
import type { LocalFile, RemoteObject, SyncPlan } from "./types.ts";

/**
 * The classification matrix.
 *
 * This is the part of the sync that decides whether somebody's work gets overwritten, and every case
 * in here is one that produced a wrong answer at some point — either in the tool's own history (a
 * regenerated file of identical length reported as unchanged) or while this table was being written
 * (a bucket with no readable fingerprints classifying every file as somebody else's, so nothing
 * could ever be pushed).
 */

const H = {
  base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  mine: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  theirs: "cccccccccccccccccccccccccccccccc",
};

const L = (key: string, hash?: string, size = 100): [string, LocalFile] => [
  key,
  { key, path: `/x/${key}`, size, hash },
];
const R = (key: string, etag: string, size = 100): [string, RemoteObject] => [key, { key, size, etag }];

/** Which bucket of the plan a key landed in, and why — the whole assertion surface. */
const where = (plan: SyncPlan, key: string): string => {
  for (const name of ["create", "update", "remove", "behind", "diverged"] as const) {
    const hit = plan[name].find((e) => e.key === key);
    if (hit) return `${name}:${hit.reason ?? "-"}`;
  }
  return "skip";
};

const baseline = new Map([["k", H.base]]);

describe("with a baseline — three-way", () => {
  const run = (localHash: string, remoteEtag: string, direction: "push" | "pull" = "push") =>
    where(computePlan(direction, new Map([L("k", localHash)]), new Map([R("k", remoteEtag)]), { baseline }), "k");

  it("skips what nobody changed", () => {
    expect(run(H.base, H.base)).toBe("skip");
  });

  it("pushes what only I changed", () => {
    expect(run(H.mine, H.base)).toBe("update:mine");
  });

  it("holds back what only they changed", () => {
    expect(run(H.base, H.theirs)).toBe("behind:theirs");
  });

  it("refuses to choose when both changed it differently", () => {
    expect(run(H.mine, H.theirs)).toBe("diverged:diverged");
  });

  it("skips when both landed on the same bytes", () => {
    expect(run(H.mine, H.mine)).toBe("skip");
  });

  it("swaps the roles on a pull", () => {
    expect(run(H.base, H.theirs, "pull")).toBe("update:mine");
    expect(run(H.mine, H.base, "pull")).toBe("behind:theirs");
  });

  it("matches a truncated baseline — apps commit a short hash", () => {
    const short = new Map([["k", H.base.slice(0, 10)]]);
    const plan = computePlan("push", new Map([L("k", H.base)]), new Map([R("k", H.base)]), { baseline: short });
    expect(where(plan, "k")).toBe("skip");
  });

  it("will not guess at a multipart ETag", () => {
    // A second, readable object is required — otherwise "this object has no fingerprint" is
    // indistinguishable from "the bucket has none" and the wholesale fallback fires instead.
    const plan = computePlan(
      "push",
      new Map([L("k", H.base, 100), L("ok", H.base)]),
      new Map([R("k", `${H.theirs}-4`, 200), R("ok", H.base)]),
      { baseline: new Map([...baseline, ["ok", H.base]]) },
    );
    expect(where(plan, "k")).toBe("behind:theirs");
  });
});

describe("with a baseline — deletion", () => {
  it("does not treat a recorded key missing locally as an orphan", () => {
    const plan = computePlan("push", new Map(), new Map([R("k", H.base)]), { baseline });
    expect(where(plan, "k")).toBe("behind:theirs");
  });

  it("still prunes a remote key the record has never heard of", () => {
    const plan = computePlan("push", new Map(), new Map([R("zz", H.base)]), { baseline });
    expect(where(plan, "zz")).toBe("remove:-");
  });
});

describe("without a baseline — two-way", () => {
  const run = (l: LocalFile, r: RemoteObject) =>
    where(computePlan("push", new Map([[l.key, l]]), new Map([[r.key, r]])), l.key);

  it("catches same-size different-bytes, which used to be skipped silently", () => {
    expect(run({ key: "k", path: "/x", size: 100, hash: H.mine }, { key: "k", size: 100, etag: H.theirs })).toBe(
      "update:content",
    );
  });

  it("skips identical bytes", () => {
    expect(run({ key: "k", path: "/x", size: 100, hash: H.mine }, { key: "k", size: 100, etag: H.mine })).toBe("skip");
  });

  it("falls back to size when no local hash was computed", () => {
    expect(run({ key: "k", path: "/x", size: 100 }, { key: "k", size: 200, etag: H.theirs })).toBe("update:size");
    expect(run({ key: "k", path: "/x", size: 100 }, { key: "k", size: 100, etag: H.theirs })).toBe("skip");
  });
});

describe("when the bucket reports no usable fingerprints at all", () => {
  // Sizes must differ: with no fingerprint anywhere, size is the only signal left, so equal sizes
  // correctly mean "skip" and would prove nothing about the fallback.
  const plan = computePlan("push", new Map([L("k", H.mine, 100)]), new Map([R("k", "not-a-hash", 200)]), { baseline });

  it("says so", () => {
    expect(plan.degraded).toBe(true);
  });

  it("falls back to a plain diff rather than freezing every transfer", () => {
    expect(where(plan, "k")).toBe("update:size");
    expect(plan.behind).toHaveLength(0);
    expect(plan.diverged).toHaveLength(0);
  });
});

/**
 * The incident this file was extended for.
 *
 * A mirror filled weeks ago; the committed record moved on since; the bucket holds what the record
 * says. Held against the shared record alone, every file that machine owns reads as `mine` — because
 * "differs from the record" is all a baseline can see, and being stale differs from the record in
 * exactly the way that authoring does. A routine push then rolls the bucket back, file by file,
 * reporting nothing out of the ordinary. That is what happened to ~180 objects in one app's public bucket
 * over three pushes in September 2026.
 *
 * The state is this machine's own memory, so the two stop looking alike.
 */
describe("with a per-machine sync state", () => {
  const stale = new Map([["k", H.base]]); // what this machine last exchanged: the OLD bytes
  const record = new Map([["k", H.theirs]]); // what the team has since agreed on

  const run = (
    localHash: string,
    remoteEtag: string,
    opts: { baseline?: Map<string, string>; state?: Map<string, string> },
    direction: "push" | "pull" = "push",
  ) => where(computePlan(direction, new Map([L("k", localHash)]), new Map([R("k", remoteEtag)]), opts), "k");

  it("without it, a stale mirror looks exactly like authored work", () => {
    expect(run(H.base, H.theirs, { baseline: record })).toBe("update:mine");
  });

  it("with it, the same stale mirror pushes nothing", () => {
    expect(run(H.base, H.theirs, { baseline: record, state: stale })).toBe("behind:theirs");
  });

  it("and the pull that repairs it is no longer mistaken for discarding my work", () => {
    // The half that makes the fix reachable: without a state, pulling those files back down reads
    // as the remote overwriting local changes, so both directions refuse and the machine is stuck.
    expect(run(H.base, H.theirs, { baseline: record }, "pull")).toBe("behind:theirs");
    expect(run(H.base, H.theirs, { baseline: record, state: stale }, "pull")).toBe("update:mine");
  });

  it("still pushes work this machine actually did", () => {
    expect(run(H.mine, H.base, { baseline: record, state: stale })).toBe("update:mine");
  });

  it("still refuses to choose when both moved since this machine last looked", () => {
    expect(run(H.mine, H.theirs, { baseline: record, state: stale })).toBe("diverged:diverged");
  });

  it("falls back to the baseline for a key it has never seen", () => {
    // A fresh clone has no state at all, and must behave exactly as it did before the flag existed.
    expect(run(H.mine, H.base, { baseline, state: new Map() })).toBe("update:mine");
    expect(run(H.base, H.theirs, { baseline, state: new Map() })).toBe("behind:theirs");
  });

  it("works on its own, with no committed record at all", () => {
    expect(run(H.base, H.theirs, { state: stale })).toBe("behind:theirs");
    expect(run(H.mine, H.base, { state: stale })).toBe("update:mine");
  });

  it("protects a key it remembers from --delete, as the baseline does", () => {
    const plan = computePlan("push", new Map(), new Map([R("k", H.base)]), { state: stale });
    expect(where(plan, "k")).toBe("behind:theirs");
  });

  it("enumerates what both sides already agree on, so a first run can remember it", () => {
    const plan = computePlan("push", new Map([L("k", H.base)]), new Map([R("k", H.base)]), { state: stale });
    expect(plan.skipCount).toBe(1);
    expect(plan.skippedKeys).toEqual(["k"]);
  });
});

/**
 * `r2:push` is `boa-r2-sync … --apply && <write the record from the local folder>`, so the exit code is
 * what keeps a stale copy's fingerprint out of the committed record.
 */
describe("the exit code of a run that held something back", () => {
  const code = (
    local: Map<string, LocalFile>,
    remote: Map<string, RemoteObject>,
    direction: "push" | "pull" = "push",
    failed = 0,
  ) => exitCode({ plan: computePlan(direction, local, remote, { baseline }), applied: 0, deleted: 0, failed });

  it("stops a push when the file held back is here, in its old version", () => {
    expect(code(new Map([L("k", H.base)]), new Map([R("k", H.theirs)]))).toBe(5);
  });

  it("lets a push through when the file is only missing here", () => {
    // Some apps keep only part of the folder on a machine, on purpose, and their record keeps the rest.
    expect(code(new Map([L("mine", H.mine)]), new Map([R("k", H.base)]))).toBe(0);
  });

  it("lets a pull through: the file held back is this machine's own unpublished work", () => {
    expect(code(new Map([L("k", H.mine)]), new Map([R("k", H.base)]), "pull")).toBe(0);
  });

  it("still says a failed transfer and a divergence first", () => {
    const local = new Map([L("k", H.base), L("both", H.mine)]);
    const remote = new Map([R("k", H.theirs), R("both", H.theirs)]);
    const plan = computePlan("push", local, remote, { baseline: new Map([...baseline, ["both", H.base]]) });
    expect(plan.behind).toHaveLength(1);
    expect(exitCode({ plan, applied: 0, deleted: 0, failed: 0 })).toBe(3);
    expect(exitCode({ plan, applied: 0, deleted: 0, failed: 1 })).toBe(1);
  });
});

describe("a file deleted from the bucket and still here", () => {
  const other = R("other", H.base); // the bucket isn't empty: only this one file went
  const run = (localHash: string, opts: { baseline?: Map<string, string>; state?: Map<string, string> }) =>
    computePlan("push", new Map([L("k", localHash)]), new Map([other]), opts);

  it("is not uploaded again when this machine hasn't touched it since", () => {
    const plan = run(H.base, { baseline, state: new Map([["k", H.base]]) });
    expect(where(plan, "k")).toBe("behind:deleted");
    expect(exitCode({ plan, applied: 0, deleted: 0, failed: 0 })).toBe(5);
  });

  it("is uploaded when this machine changed it since", () => {
    expect(where(run(H.mine, { baseline, state: new Map([["k", H.base]]) }), "k")).toBe("create:-");
  });

  it("is uploaded when only the shared record knows it, which is how an emptied bucket is filled again", () => {
    expect(where(run(H.base, { baseline, state: new Map() }), "k")).toBe("create:-");
  });

  it("is forgotten once it is gone here too, so that bringing it back uploads it", () => {
    const before = new Map([
      ["k", H.base],
      ["other", H.base],
    ]);
    const state = nextState(before, [], [], [], new Map(), new Map([other]), "push");
    expect([...state.keys()]).toEqual(["other"]); // only missing here: still remembered
    expect(where(run(H.base, { state }), "k")).toBe("create:-");
  });

  it("is kept by a pull", () => {
    const plan = computePlan("pull", new Map([L("k", H.base)]), new Map([other]), { state: new Map([["k", H.base]]) });
    expect(where(plan, "k")).toBe("behind:deleted");
  });
});
