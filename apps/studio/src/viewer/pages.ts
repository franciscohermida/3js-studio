// The pages a shared scene's link opens where there is nothing to show: a private one, and one whose scene has gone. Small, as they come
// before anything of a scene or of the editor is loaded.
import { withReturn } from "../lib/accountAnswers.ts";
import { whoIsHere } from "../lib/accountCall.ts";
import { unsentHere } from "../lib/sync/unsent.ts";
import "./style.css";

export function page(app: HTMLElement, kind: string, ...children: HTMLElement[]): void {
  const main = document.createElement("main");
  main.className = `shared ${kind}`;
  main.append(...children);
  app.replaceChildren(main);
}
function said(title: string, ...lines: (string | HTMLElement)[]): HTMLElement[] {
  const h = document.createElement("h1");
  h.textContent = title;
  document.title = `${title} · 3js Studio`;
  return [
    h,
    ...lines.map((line) => {
      if (typeof line !== "string") return line;
      const p = document.createElement("p");
      p.textContent = line;
      return p;
    }),
  ];
}
function link(text: string, href: string, main = false): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = text;
  if (main) a.className = "main";
  return a;
}
const row = (...links: HTMLElement[]) => {
  const div = document.createElement("div");
  div.className = "links";
  div.append(...links);
  return div;
};

/** A scene this link doesn't open, or no longer: that, and nothing of whose or what it is. Where there are accounts here, signing in may open it. */
export async function privatePage(app: HTMLElement, room: string): Promise<void> {
  const [who, unsent] = await Promise.all([whoIsHere(), unsentHere(room).catch(() => 0)]);
  const left = unsent ? [`${unsent === 1 ? "A change" : `${unsent} changes`} you made to it here never reached it. ${unsent === 1 ? "It is" : "They are"} kept in this browser, and ${unsent === 1 ? "goes" : "go"} there if you may edit it again.`] : [];
  const how = !who && __ACCOUNT_SERVICE__ ? "Whether you may open it couldn't be asked just now. Reload the page in a moment, or ask whoever sent it to you." : !who ? "Ask whoever sent it to you for a link that works." : who.signedIn ? `You are signed in as ${who.name}, who can't open it. Ask whoever sent it to you.` : "If it is yours, or was shared with you, sign in to open it.";
  page(app, "says-only", ...said("This scene is private, or its link has changed", how, ...left, row(...(who && !who.signedIn ? [link("Sign in", withReturn(who.signIn, location), true)] : []), link("Open 3js Studio", "/"))));
}
export function closed(app: HTMLElement, state: "expired" | "deleted" | "none"): void {
  const why = state === "deleted" ? "Its owner deleted it." : state === "expired" ? "Nobody had opened it for a long time, so it expired." : "The link may be cut short.";
  page(app, "says-only", ...said("There is no scene here any more", why, row(link("Open 3js Studio", "/"))));
}
/** Until the room has answered, when it takes a while. */
export function opening(app: HTMLElement): void {
  page(app, "says-only", ...said("Opening the scene…"));
}
/** The editor's own files weren't had: a new version of the studio went out since this page was opened, or the line is down. */
export function notLoaded(app: HTMLElement): void {
  page(app, "says-only", ...said("The studio didn't load", "Reload the page to try again.", row(link("Reload", location.href, true))));
}
