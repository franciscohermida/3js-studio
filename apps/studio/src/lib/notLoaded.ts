// Part of the studio that couldn't be loaded: what a tab loads on first use is a file of its own, named for its build, and a tab left open
// while the site is updated asks for one that is there no longer. Vite says so once for each (`vite:preloadError`); whoever asked for the
// file still gets the error. NotLoadedNotice.vue says it in one line, however many files it is, and never reloads by itself.
import { ref } from "vue";

/**
 * Why: "updated" when the site has another version by now, "away" while it can't be reached, "back" once it can again and "failed" when it could be
 * all along, where the browser won't ask again for what failed, "asking" until that is known.
 */
export const notLoaded = ref<"" | "asking" | "updated" | "away" | "back" | "failed">("");
/**
 * Goes up when a line that was hidden has something to say again: another part is missing, or someone pressed a button and it did nothing. Not for
 * one asked for again without that, as a traced view does its tracer at each edit, and autosave its worker.
 */
export const partsMissing = ref(0);
/** The missing ones: a file where the browser names it, else UNNAMED; and a worker's, which each job asks for again. */
const parts = new Set<string>();
const UNNAMED = "a part";
const WORKER = "a worker";
const PRESSED_MS = 2000;
let pressed = -Infinity;
addEventListener(
  "click",
  ({ target }) => {
    if (target instanceof Element && target.closest("button, a, [role=menuitem], [role=tab]") && !target.closest("[data-not-loaded]")) pressed = performance.now();
  },
  true,
);

/** A file that didn't come, in each browser's words (Safari's name no file), and not a module that came and threw (a script's own mistake). */
const DIDNT_COME = /dynamically imported module|importing a module script failed|not a valid javascript mime type|unable to preload css/i;
const ASK_MS = 8000;
const AGAIN_MS = 5000;

/** Whether the site still has a file: null when it can't say. A missing one is answered with the site's page. One refused isn't known to be gone. */
async function stillThere(url: string): Promise<boolean | null> {
  const answer = await fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(ASK_MS) }).catch(() => null);
  if (!answer || answer.status >= 500 || answer.status === 408 || answer.status === 429) return null;
  if (answer.status === 404 || answer.status === 410) return false;
  return !answer.ok || !/text\/html/i.test(answer.headers.get("content-type") ?? "");
}
/** The script this page began with. */
const first = () => document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;

/** What is asked for: that script, and the last file that failed, where the browser names it. */
let files: string[] = [];
let under = false;
async function ask(): Promise<void> {
  under = true;
  const there = await Promise.all(files.map(stillThere));
  if (there.includes(false)) notLoaded.value = "updated";
  else if (there.includes(null)) away();
  else if (await comeNow()) notLoaded.value = "";
  else notLoaded.value = notLoaded.value === "away" || notLoaded.value === "back" ? "back" : "failed";
  under = notLoaded.value === "away";
}
/** With the site there again, whether all that was missing can be had: a browser may ask again for a module that failed, or keep the failure until a reload. */
async function comeNow(): Promise<boolean> {
  for (const part of [...parts]) if (part.endsWith(".js")) await import(/* @vite-ignore */ part).then(() => parts.delete(part), () => {});
  // A worker is asked for again by its next job.
  if ([...parts].some((part) => part !== WORKER)) return false;
  parts.clear();
  return true;
}
function away(): void {
  notLoaded.value = "away";
  under = true;
  setTimeout(ask, AGAIN_MS);
}

function missing(part: string, named?: string): void {
  if (!parts.has(part) || performance.now() - pressed < PRESSED_MS) partsMissing.value++;
  parts.add(part);
  if (under || notLoaded.value === "updated") return;
  // What the line says stays until the answer is another.
  if (!notLoaded.value) notLoaded.value = "asking";
  files = [named, first()].filter((f) => f !== undefined);
  void ask();
}
addEventListener("vite:preloadError", (event) => {
  const said = String((event as Event & { payload?: Error }).payload?.message ?? "");
  if (!DIDNT_COME.test(said)) return;
  const file = /(?:https?:\/)?\/\S+\.(?:js|css)/.exec(said)?.[0];
  const named = file && new URL(file, location.href).href;
  missing(named ?? UNNAMED, named);
});
/** A worker whose file didn't come, which Vite doesn't tell of: its maker does (offPage.ts). */
export function workerMissing(): void {
  missing(WORKER);
}

/** Whether the site answers now, before a reload that would lose the page to the browser's own "no connection". */
export async function canReload(): Promise<boolean> {
  const url = first();
  if (!url || (await stillThere(url)) !== null) return true;
  if (!under) away();
  return false;
}
