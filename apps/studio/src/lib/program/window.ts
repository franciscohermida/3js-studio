// The installed studio in a window of its own: a browser's, with no tabs and no address, and a folder of
// its own for what it keeps. What a browser does for a page in a tab it does wrongly here: a link to another site would open in that
// folder's browser, where the person is signed in nowhere, and Ctrl+W or Ctrl+T, which the hand does by habit, would close the scene or
// open an empty browser. Both are seen to here; the program opens what is to open.
import { inWindow } from "./installed.ts";
import { askProgram, saidBy } from "./program.ts";

async function program(path: "/window" | "/browse", at: string): Promise<void> {
  const answer = await askProgram(path, { method: "POST", body: JSON.stringify({ at }) });
  if (!answer.ok) throw new Error(await saidBy(answer));
}

/** Opens an address beside this page: a place of the studio's own in another window, anything else in the person's browser. */
export async function openBeside(address: string): Promise<void> {
  const url = new URL(address, location.href);
  if (inWindow) {
    try {
      return await (url.origin === location.origin ? program("/window", url.pathname + url.search + url.hash) : program("/browse", url.href.replace(/[{}|^`]/g, encodeURIComponent)));
    } catch {
      // The program is gone: the browser does what it can
    }
  }
  window.open(url, "_blank", "noopener");
}

/** The browser's own shortcuts that a window with no tabs has no use for, or that would close it. Those that edit text, zoom and reload stay. */
const BY_CTRL = new Set([..."wtnpsofghjdeku", "Tab"]);
const BY_CTRL_SHIFT = new Set([..."wtnobag", "Delete"]);
const ALONE = new Set(["F1", "F3", "F6", "F7"]);
const isBrowsers = (e: KeyboardEvent) => {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.altKey && !e.ctrlKey) return key === "ArrowLeft" || key === "ArrowRight" || key === "Home";
  if (e.ctrlKey || e.metaKey) return !e.altKey && (e.shiftKey ? BY_CTRL_SHIFT : BY_CTRL).has(key);
  return ALONE.has(key);
};

if (inWindow) {
  // The studio's own keys go on after this: only what the browser would do is taken from it
  addEventListener("keydown", (e) => isBrowsers(e) && e.preventDefault(), true);
  const follow = (e: MouseEvent) => {
    const link = e.button <= 1 && !e.defaultPrevented && e.target instanceof Element && e.target.closest<HTMLAnchorElement>("a[href]");
    if (!link || link.hasAttribute("download") || !/^https?:$/.test(link.protocol)) return;
    if (e.button === 0 && link.target !== "_blank" && link.origin === location.origin && !e.ctrlKey && !e.shiftKey) return;
    e.preventDefault();
    void openBeside(link.href);
  };
  addEventListener("click", follow);
  addEventListener("auxclick", follow);
}
