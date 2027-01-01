import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

/**
 * What the command refuses before it reaches anything. Each of these used to run as something else:
 * `pull --apply` pushed, `--concurrency=4x` transferred nothing and reported success, and a rename to
 * the same key deleted the object.
 *
 * It runs the real command, against a port nothing listens on: a case that got past its arguments
 * fails to connect and ends with 1, never with the code expected here.
 */
const cli = (...args: string[]) => {
  const env = { ...process.env };
  delete env.BOA_R2_SYNC_URL;
  delete env.BOA_R2_SYNC_BEARER_TOKEN;
  const done = spawnSync(process.execPath, [join(import.meta.dirname, "cli.ts"), "--port=1", ...args], {
    encoding: "utf8",
    env,
  });
  return { code: done.status, out: done.stdout, err: done.stderr };
};
const sync = (...args: string[]) => cli(`--local=${import.meta.dirname}`, ...args);

describe("arguments", () => {
  it("refuses a word it doesn't know, rather than pushing", () => {
    const pull = sync("pull", "--apply");
    expect(pull.code).toBe(2);
    expect(pull.err).toContain("--pull");
    expect(sync("uplaod", "a.png").code).toBe(2);
    expect(sync("", "--apply").code).toBe(2); // a script's unset variable
  });

  it.each(["4x", "0", "-1", "2.5", ""])("refuses --concurrency=%s", (n) => {
    const run = sync(`--concurrency=${n}`);
    expect(run.code).toBe(2);
    expect(run.err).toContain("--concurrency");
  });

  it("does nothing when a file is renamed to its own name", () => {
    const run = cli("rename", "a.png", "a.png");
    expect(run.code).toBe(0);
    expect(run.out).toContain("nothing to do");
  });
});
