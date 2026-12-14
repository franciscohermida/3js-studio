// The page reloads itself when the studio's code changes (vite.config.ts sends `3js-studio:reload`). This module imports
// nothing and index.html loads it as a script of its own, before main.ts (which imports it too: the same module), so the
// listener is in place even when the app's modules don't parse or throw as they load (a half-saved edit, 2026-12-13): in
// files.ts it was registered only after the line that threw, so a load cycle (`onViewsMoved` before initialization)
// left every broken tab broken after the fix, a film render and unsaved notes with them.
//
// A tab busy with a script or a render waits for it before reloading, up to half an hour: an edit to the studio's code
// cut agents' builds and a film's frames off mid-way.

/** What runs before the reload: files.ts writes the autosave, when it loaded; and what holds the reload back. */
export const beforeReload: {
  flush: (() => Promise<void>) | null;
  /** Each says what the tab is busy with ("a script", "the render"), or null when it isn't. */
  busy: (() => string | null)[];
} = { flush: null, busy: [] };

/** The longest a reload waits for the tab's work. */
const MAX_WAIT_MS = 30 * 60_000;

let waiting = false;

import.meta.hot?.on("3js-studio:reload", async () => {
  if (waiting) return;
  waiting = true;
  const started = Date.now();
  let said = false;
  for (;;) {
    const busy = beforeReload.busy.map((b) => b()).find((b) => b);
    if (!busy || Date.now() - started > MAX_WAIT_MS) break;
    if (!said) console.info(`3js Studio: the code changed; reloading once ${busy} has finished.`);
    said = true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  try {
    if (beforeReload.flush) await Promise.race([beforeReload.flush(), new Promise((r) => setTimeout(r, 3000))]);
  } finally {
    location.reload();
  }
});
