// The page of a shared scene its link lets people look at (/s/<room> where the room answers `view`): the scene, its name, its cameras and controls,
// and Make a Copy. It asks its room now and then whether the scene changed (server/index.ts) rather than holding a line open to it, so those who
// look, however many, take nobody's place among those who edit.
import { withReturn } from "../lib/accountAnswers.ts";
import { whoIsHere } from "../lib/accountCall.ts";
import { askPass, headersFor, lookAt, mostAt } from "../lib/sync/link.ts";
import type { RoomLook } from "../lib/sync/protocol.ts";
import { unsentHere } from "../lib/sync/unsent.ts";
import type { SceneDocument } from "@3js-studio/scene";
import { el } from "./controls.ts";
import { RoomFiles } from "./files.ts";
import { closed, page, privatePage } from "./pages.ts";
import { type Shown, showIn } from "./show.ts";

/** Between two looks at a scene nobody is changing, at most. */
const RESTING_S = 60;
/** How many looks go on asking for files that aren't there: a quarter of an hour. */
const MOST_ASKS = 20;

export async function openViewer(app: HTMLElement, room: string, first: RoomLook, editor: (copy?: { room: string; name: string; doc: SceneDocument }) => Promise<void>): Promise<void> {
  const name = el("h1", { textContent: first.name || "Untitled" });
  const copy = el("button", { type: "button", className: "main", textContent: "Make a Copy", hidden: true });
  const edit = el("button", { type: "button", className: "main", textContent: "Edit", hidden: true });
  const only = el("span", { className: "faint", textContent: "View only" });
  const cameras = el("select", { title: "Look through one of the scene's cameras" });
  cameras.setAttribute("aria-label", "Camera");
  const picker = el("div", { className: "panel cameras", hidden: true }, cameras);
  const says = el("p", { className: "says", role: "status" });
  const side = el("div", { className: "side" });
  const stage = el("div", { className: "stage" });
  page(app, "viewer", stage, el("header", {}, name, only, el("span", { className: "gap" }), edit, copy), el("div", { className: "foot" }, picker, side), says);

  let look = first;
  let shownSeq = -1;
  let doc: SceneDocument | null = null;
  let shown: Shown | null = null;
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What the person is told until there is something else to say. */
  let standing = "";
  const say = (text: string) => void ((says.textContent = text), (says.hidden = !text));
  say("Opening the scene…");

  const files = new RoomFiles(room);
  let waiting = 0;
  void unsentHere(room).then((n) => ((waiting = n), doc && (told(), standing && say(standing))), () => {});
  // The place to draw is made ready while the scene is on its way.
  const showing = showIn(stage, side, files);
  showing.catch(() => {});
  function told(): void {
    name.textContent = look.name || "Untitled";
    document.title = `${name.textContent} · 3js Studio`;
    copy.hidden = !look.copies || !doc;
    standing = waiting ? `${waiting === 1 ? "A change" : `${waiting} changes`} you made here before never reached this scene. ${look.copies ? `Make a Copy has ${waiting === 1 ? "it" : "them"}.` : `${waiting === 1 ? "It is" : "They are"} kept in this browser.`}` : "";
  }
  function end(): void {
    over = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", seen);
    shown?.dispose();
  }

  function choices(): void {
    if (!shown) return;
    picker.hidden = !shown.cameras.length;
    cameras.replaceChildren(el("option", { value: "", textContent: "Your own view" }), ...shown.cameras.map((c) => el("option", { value: c.id, textContent: c.name })));
    cameras.value = shown.through ?? "";
  }
  cameras.onchange = () => shown?.look(cameras.value || null);

  /** The scene as the room has it now, and which version that is. */
  async function fetched(): Promise<{ seq: number; next: SceneDocument }> {
    const got = await fetch(`/api/rooms/${room}/scene`, { headers: await headersFor(room), cache: "no-store" }).catch(() => null);
    if (!got?.ok) throw new Error("it couldn't be reached");
    return { seq: Number(got.headers.get("x-scene-seq")), next: (await got.json()) as SceneDocument };
  }
  let lacks: string[] = [];
  async function draw(next: SceneDocument): Promise<void> {
    shown ??= await showing;
    if (over) return;
    shown.onChange = choices;
    lacks = await shown.show(next);
  }
  async function bring(): Promise<void> {
    const { seq, next } = await fetched();
    if (over) return;
    await draw(next);
    if (over) return;
    doc = next;
    shownSeq = seq;
    told();
    sayLacks(true);
  }
  let saidLacks = "";
  /** Said again only when it is news: something else may have been said since. */
  function sayLacks(anew = false): void {
    const all = [...lacks, ...(files.imagesLacking ? ["some of its images aren't there yet"] : [])];
    const text = all.length ? `Not all of it can be shown here: ${all.join("; ")}.` : standing;
    if (copy.disabled || (!anew && text === saidLacks)) return;
    say((saidLacks = text));
  }

  let rest = 0;
  let following: Promise<void> | null = null;
  /** One at a time: a heavy scene can take longer than the person is away in another tab. */
  const follow = (): Promise<void> => (following ??= once().finally(() => (following = null)));
  /** Looks since the scene last changed: what it lacks isn't asked for for ever. */
  let asks = 0;
  /** Asks the room how things are, and again later: sooner while the scene changes, longer apart while nothing does, never while nobody looks. */
  async function once(): Promise<void> {
    clearTimeout(timer);
    if (over || document.visibilityState === "hidden") return;
    const now = await lookAt(room);
    if (over) return;
    if (now?.state && now.state !== "open") return (end(), closed(app, now.state));
    if (now?.access === "none") {
      // What let this page in may have ended, and be there to be had again.
      const again = (await askPass(room)) ? await lookAt(room) : now;
      if (!again || again.access === "none") return (end(), void privatePage(app, room));
      look = again;
    } else if (now) look = now;
    if (now) {
      edit.hidden = look.access !== "edit";
      only.hidden = look.access === "edit";
      told();
    }
    const changed = look.seq !== undefined && look.seq !== shownSeq;
    let took = 0;
    const from = performance.now();
    if (changed) await bring().catch(() => {});
    else if (doc && asks < MOST_ASKS && (await files.again().catch(() => false)) && !over) await draw(doc).catch(() => {});
    if (over) return;
    if (changed) asks = 0;
    else asks++;
    if (doc) sayLacks();
    if (changed) took = (performance.now() - from) / 1000;
    const least = look.again ?? 5;
    // One that couldn't be asked is left alone longer each time too: it may be that too many ask.
    rest = changed ? least : Math.min(rest * 1.5, Math.max(least, RESTING_S));
    // A heavy scene takes its time to be made again: most of it stays the person's.
    if (!over) timer = setTimeout(() => void follow(), Math.max(rest, least, took * 10) * 1000);
  }
  const seen = () => void (document.visibilityState === "visible" && follow());

  edit.onclick = async () => {
    end();
    await editor();
  };
  copy.onclick = async () => {
    copy.disabled = true;
    say("Making your copy…");
    // As it is now: the last look may be a minute old. Copies may have been turned off since, too.
    const now = await mostAt(room);
    if (now?.state === "open" && now.access !== "none" && !now.copies) {
      look = now;
      copy.disabled = false;
      told();
      return say("Whoever shared this scene has turned copies off.");
    }
    if (now) look = now;
    // Not drawn here first: the studio draws it.
    const newest = look.seq === shownSeq ? null : await fetched().catch(() => null);
    const of = newest?.next ?? doc;
    if (!of) return;
    end();
    await editor({ room, name: look.name ?? "", doc: of });
  };

  try {
    await bring();
  } catch (error) {
    if (over) return;
    console.error("3js Studio: a shared scene didn't open:", error);
    say(`This scene didn't open: ${error instanceof Error ? error.message : String(error)}. Reload the page to try again.`);
    if (shown) return;
  }
  document.addEventListener("visibilitychange", seen);
  rest = look.again ?? 5;
  timer = setTimeout(() => void follow(), rest * 1000);
  // Someone the scene's owner lets edit sees it as anyone does until they sign in.
  const who = await whoIsHere();
  if (over || !who || who.signedIn) return;
  copy.before(el("a", { href: withReturn(who.signIn, location), textContent: "Sign in", className: "quiet" }));
}
