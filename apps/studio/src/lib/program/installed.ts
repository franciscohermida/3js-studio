// The studio installed on a person's own computer: this page then comes from the program itself, which
// opens the browser at an address with a ticket in it. The ticket is good once, for the key the page keeps (program.ts). Taken off
// the address before anything else reads it, so it stays in no history, link or bookmark; main.ts loads this first.

/** The version this page was built as, where the program carries it; "" at any other address. */
export const INSTALLED = __INSTALLED__;
/** Whether this page is in 3js Studio's own window (window.ts), and not in a tab of the person's browser. A worker has no window at all. */
export const inWindow = !!INSTALLED && typeof matchMedia !== "undefined" && matchMedia("(display-mode: standalone)").matches;
/** What a person calls the place this page is in. */
export const place = inWindow ? "window" : "tab";

function taken(): string {
  if (!INSTALLED) return "";
  // What stood after the address's own # comes after the ticket
  const [, found, more] = /^#ticket=([0-9a-f]{64})(?:&(.*))?$/.exec(location.hash) ?? [];
  if (found) history.replaceState(null, "", location.pathname + location.search + (more ? `#${more}` : ""));
  return found ?? "";
}
let ticket = taken();
/** The ticket, once. */
export function takeTicket(): string {
  const mine = ticket;
  ticket = "";
  return mine;
}

/**
 * A second window is called "3js Studio 2", the lowest number that is free, for as long as it is open: the person tells it apart in the
 * taskbar and Alt+Tab, and the program finds the one an agent works in by it. Settled once it is.
 */
export const numbered: Promise<void> = inWindow ? number() : Promise.resolve();
async function number(): Promise<void> {
  const KEPT = "3js-studio:window-number";
  /** Holds a number for the page's life, once it is free; false where it isn't within `ms`. */
  const hold = (n: number, ms: number) =>
    new Promise<boolean>((resolve) => {
      const name = `3js-studio:window ${n}`;
      const held = () => (resolve(true), new Promise<void>(() => {}));
      if (ms) navigator.locks.request(name, { signal: AbortSignal.timeout(ms) }, held).catch(() => resolve(false));
      else void navigator.locks.request(name, { ifAvailable: true }, (lock) => (lock ? held() : resolve(false)));
    });
  // Loaded again, it waits a moment for the number it had, which the page before it lets go of
  let n = Number(sessionStorage.getItem(KEPT)) || 0;
  if (!n || !(await hold(n, 1000))) for (n = 1; !(await hold(n, 0)); n++);
  sessionStorage.setItem(KEPT, String(n));
  if (n > 1) document.title = `3js Studio ${n}`;
}

/** What went wrong in this tab, for a report the person asks for (report.ts): the last few, from the first line on. */
export const troubles: string[] = [];
if (INSTALLED) {
  const note = (said: unknown) => {
    const text = said instanceof Error ? (said.stack ?? said.message) : String(said);
    if (troubles.length >= 50) troubles.shift();
    troubles.push(`${new Date().toISOString()} ${text.slice(0, 2000)}`);
  };
  addEventListener("error", (e) => note(e.error ?? e.message));
  addEventListener("unhandledrejection", (e) => note(e.reason));
  // What a component threw, and what the graphics card refused, end in the console alone
  const shown = console.error;
  console.error = (...said: unknown[]) => {
    note(said.map((s) => (s instanceof Error ? (s.stack ?? s.message) : String(s))).join(" "));
    shown.apply(console, said);
  };
}
