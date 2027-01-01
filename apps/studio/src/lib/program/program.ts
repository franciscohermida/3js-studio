// The local program: a small program on this computer that this page may talk to, for what a tab can't do. Two pages
// speak of it, and no other. The one the program itself carries and serves (installed.ts): the program is always meant
// there, and lets that page in by a ticket. And a development server's, where it is off until the person turns it on in Render Setup;
// while it is off nothing looks for it. While it isn't there nothing waits for it.
//
// A development server's page is let in by the person: the program shows a code in its own window, and the person types it here.
// Either way the page is given a key, sent in a header with each request. The key stays in this module and this browser's storage for the studio's own address: it
// is in no scene, link or address, and on no tool or script's API. The script of an agent in a shared scene (sandbox.ts) has another
// origin, so neither this storage nor the program answers it; the person's own agent runs its scripts in this page and is trusted as the person is.
import { useLocalStorage, useSessionStorage } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";

import { INSTALLED, takeTicket } from "./installed.ts";
import type { JobFrames } from "./wire.ts";

/** The version of what the page and the program say to each other: where the program has another, the tab goes on without it. */
const SPEAKS = 4;
const KEY = "3js-studio:program-key";
/** How soon it is looked for again, once it has stopped. */
const AGAIN_MS = 5000;
/** Until when it is about to be started, and looked for more often. */
let expected = 0;
const again = () => setTimeout(() => void look(), Date.now() < expected ? 500 : AGAIN_MS);
/** Something was done here that starts it soon: an agent was given the prompt. */
export function expectProgram() {
  expected = Date.now() + 180_000;
  if (now.value.at !== "lost") return;
  clearTimeout(timer);
  timer = again();
}

/** Whether this page may speak of the program at all: the one that carries it, or a development server's where the checkout has one, never the published one. */
export const programOffered = !!INSTALLED || (__LOCAL_PROGRAM__ && import.meta.env.DEV && typeof location !== "undefined" && location.hostname === "localhost");
/** The person's switch, on a development server's page. The program's own page is at the program's own port. */
export const programOn = INSTALLED ? ref(true) : useLocalStorage("3js-studio:program", false);
export const programPort = INSTALLED ? ref(Number(location.port)) : useLocalStorage("3js-studio:program-port", 8770);
/** Whether Render goes to it while it is there: this tab's own switch, for its person and its agents, so two tabs can render at once. */
export const programRenderOn = useSessionStorage("3js-studio:program-renders", true);
/** A newer version the program has, which takes over the next time it is started. */
export const programNext = ref("");

/** What there is to say of a light bake. */
export interface ProgramBake {
  objects: number;
  /** The noise it ends at and that it has, as shares of the light; null until it has been looked at. */
  to: number;
  noise: number | null;
  /** The passes kept on the disk, which it goes on from after making room or a quit. */
  kept: number;
  /** tracing, denoising or finishing. */
  stage: string;
  /** Asked for by a command (`3js-studio bake`), which takes its light. */
  command: boolean;
}

/** A render the program has, as it says. */
export interface ProgramJob {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Of one that bakes light: null for a picture. */
  bake: ProgramBake | null;
  /** Passes to render of each frame, and rendered of the one under way. */
  of: number;
  passes: number;
  /** One for a single picture; `done` of them are rendered, and `saved` of those are in a file of the person's, or a bake's light on its objects. */
  frames: JobFrames;
  done: number;
  saved: number;
  by: "person" | "agent";
  tab: string;
  /** When it was put before the others (Render Next); 0 where it wasn't. The highest goes first. */
  front: number;
  /** How many go before it, while it waits. */
  before?: number;
  /** The seconds it still takes, once that can be told. */
  left: number | null;
  state: "waiting" | "preparing" | "rendering" | "done" | "stopped" | "failed";
  sent: number;
  seconds: number;
  tries: number;
  why: string;
  refused: boolean;
  notes: string[];
  adapter: string;
  picture: number;
}

/**
 * Where the page stands with it, one at a time:
 * - `off`: the switch is off, or it isn't offered here;
 * - `looking`: asked whether it is there, for the first time since the switch, or a click;
 * - `absent`: nothing answered; it is looked for again at a click or the page's next load;
 * - `other`: it speaks another version;
 * - `outside`: it is there, and this page isn't let in;
 * - `asking`: it shows a code, until `until`;
 * - `in`: let in;
 * - `lost`: it was, and stopped answering; looked for every few seconds.
 */
export type ProgramState =
  | { at: "off" | "looking" | "absent" }
  | { at: "other"; version: string }
  | { at: "outside"; version: string; why?: string }
  | { at: "asking"; version: string; until: number; why?: string }
  | { at: "in"; version: string }
  | { at: "lost"; version: string };

const now = shallowRef<ProgramState>({ at: "off" });
export const programState = computed(() => now.value);
const jobs = shallowRef<ProgramJob[]>([]);
/** A renderer's words with the scene's objects by the names their person gave them: from whoever holds the scene (renders.ts). */
export const inObjects = { say: (words: string): string => words };
const heard = (list: ProgramJob[]) => (jobs.value = list.map((j) => ({ ...j, why: inObjects.say(j.why), notes: j.notes.map(inObjects.say) })));
/** The renders it has, oldest first. Kept as last heard while it is lost. */
export const programJobs = computed(() => jobs.value);
export const programIn = computed(() => now.value.at === "in");
/** Whether Render goes to the program now. */
export const programRenders = computed(() => programIn.value && programRenderOn.value);
/** The render whose pictures the page wants as they come. */
export const programWatched = ref<string | null>(null);

/** Each time the page starts over with the program it counts one up, and what an earlier time still answers is dropped. */
let attempt = 0;
let key = "";
try {
  key = localStorage.getItem(KEY) ?? "";
} catch {
  // No storage: let in for this visit.
}
function keepKey(next: string) {
  key = next;
  try {
    if (next) localStorage.setItem(KEY, next);
    else localStorage.removeItem(KEY);
  } catch {
    // As above.
  }
}

const NOT_THERE = INSTALLED ? "3js Studio's program isn't running: start 3js Studio again" : "the local program isn't there: start it, and turn it on in Render Setup > Renderer";
const reach = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${programPort.value}${path}`, { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", ...init });
/** Why it said no, for a person. */
export async function saidBy(answer: Response): Promise<string> {
  const why = ((await answer.json().catch(() => null)) as { error?: string } | null)?.error ?? `the local program answered ${answer.status}`;
  return why[0]!.toUpperCase() + why.slice(1);
}

/** Asks the program for something, as the page that was let in. */
export async function askProgram(path: string, init: RequestInit = {}): Promise<Response> {
  if (now.value.at !== "in") throw new Error(NOT_THERE);
  const mine = attempt;
  let answer: Response;
  try {
    answer = await reach(path, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${key}` } });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    // Turned down before all of it was sent, which a page sees as a connection cut: the program is still there.
    const there = init.body && (await reach("/hello", { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false));
    if (there) throw new Error("the local program didn't take it whole: it is too large for it, or the disk is full");
    lost(mine);
    throw new Error("the local program doesn't answer: it was closed, or it stopped");
  }
  if (answer.status === 401) {
    shutOut(mine);
    throw new Error(await saidBy(answer));
  }
  return answer;
}

/** A page that was let in no longer is: its key was taken back in the program. */
function shutOut(mine: number) {
  if (mine !== attempt || now.value.at !== "in") return;
  attempt++;
  keepKey("");
  out({ at: "outside", version: now.value.version });
}

let timer: ReturnType<typeof setTimeout> | undefined;
function lost(mine: number) {
  if (mine !== attempt || now.value.at !== "in") return;
  attempt++;
  now.value = { at: "lost", version: now.value.version };
  timer = again();
}

/** Opens this tab's line to the program (channel.ts): a page can set no header there, and the key goes among the protocols. */
export const openLine = (): WebSocket => new WebSocket(`ws://127.0.0.1:${programPort.value}/tab`, ["3js-studio", key]);

/** Not in, or no longer: what it had isn't this page's to show. */
function out(at: ProgramState) {
  jobs.value = [];
  now.value = at;
}

/** Looks whether the program is there, and goes in where the page has a key for it. */
async function look(): Promise<void> {
  clearTimeout(timer);
  const mine = ++attempt;
  const was = now.value;
  if (!programOffered || !programOn.value) {
    return out({ at: "off" });
  }
  // Looking again for one that stopped isn't said each time.
  if (was.at !== "lost") now.value = { at: "looking" };
  const missed = () => {
    // The page came from it, so it was there: it is waited for from the first.
    if (was.at !== "lost" && INSTALLED) out({ at: "lost", version: INSTALLED });
    if (now.value.at === "lost") timer = again();
    else out({ at: "absent" });
  };
  // Null: not there, or something else is.
  const hello = await reach("/hello", { signal: AbortSignal.timeout(5000) })
    .then(async (answer) => (answer.ok ? ((await answer.json()) as { program?: string; speaks?: number; version?: string } | null) : null))
    .catch(() => null);
  if (mine !== attempt) return;
  if (hello?.program !== "3js-studio") return missed();
  const version = String(hello.version);
  if (hello.speaks !== SPEAKS) return out({ at: "other", version });
  const ticket = takeTicket();
  if (ticket) {
    const answer = await reach("/pair", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ ticket }) }).catch(() => null);
    if (answer?.ok) keepKey(((await answer.json()) as { key: string }).key);
    if (mine !== attempt) return;
  }
  if (!key) return out({ at: "outside", version });
  // The key is tried before the page counts on it.
  const answer = await reach("/jobs", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (mine !== attempt) return;
  if (!answer) return missed();
  if (!answer.ok) {
    if (answer.status === 401) keepKey("");
    return out({ at: "outside", version });
  }
  enter(version);
}

function enter(version: string) {
  now.value = { at: "in", version };
  void follow(++attempt);
}

/** Looks for it again, at a click. */
export const lookForProgram = (): Promise<void> => look();

/** Asks to be let in: the program shows its code. */
export async function askForCode(): Promise<void> {
  const at = now.value;
  if (at.at !== "outside" && at.at !== "asking") return;
  const mine = ++attempt;
  const answer = await reach("/pair/ask", { method: "POST" }).catch(() => null);
  if (mine !== attempt) return;
  if (!answer) return void (now.value = { at: "absent" });
  if (!answer.ok) return void (now.value = { ...at, why: await saidBy(answer) });
  const { seconds } = (await answer.json()) as { seconds: number };
  if (mine === attempt) now.value = { at: "asking", version: at.version, until: Date.now() + seconds * 1000 };
}

/** The code the person typed. */
export async function enterCode(code: string): Promise<void> {
  const at = now.value;
  if (at.at !== "asking") return;
  const mine = ++attempt;
  const answer = await reach("/pair", { method: "POST", body: JSON.stringify({ code }) }).catch(() => null);
  if (mine !== attempt) return;
  if (!answer) return void (now.value = { at: "absent" });
  if (!answer.ok) return void (now.value = { ...at, why: await saidBy(answer) });
  const given = (await answer.json()) as { key: string };
  if (mine !== attempt) return;
  keepKey(given.key);
  enter(at.version);
}

/** The page gives its key back: it is let in again only by another code. */
export async function leaveProgram(): Promise<void> {
  await askProgram("/pair", { method: "DELETE" }).catch(() => undefined);
  attempt++;
  keepKey("");
  jobs.value = [];
  await look();
}

/** The request for news that waits at the program, to be asked anew when what the page watches changes. */
let waiting: AbortController | null = null;
/**
 * Hears of the renders for as long as the page is in: each answer comes when something has changed. A browser has six connections
 * to one address for all its tabs, so a hidden tab holds none open and asks now and then.
 */
async function follow(mine: number) {
  let since = "";
  while (mine === attempt) {
    waiting = new AbortController();
    const { signal } = waiting;
    const hidden = document.hidden;
    const query = new URLSearchParams({ ...(since && !hidden && { since }), ...(programWatched.value && !hidden && { watch: programWatched.value }) });
    try {
      const answer = await askProgram(`/jobs?${query}`, { signal });
      if (!answer.ok) throw new Error(await saidBy(answer));
      const said = (await answer.json()) as { changed: number; jobs: ProgramJob[]; next?: string | null };
      if (mine !== attempt) return;
      since = String(said.changed);
      programNext.value = said.next ?? "";
      heard(said.jobs);
      // News comes several times a second while it renders: enough for a person at that.
      await new Promise((r) => setTimeout(r, hidden ? 5000 : 150));
    } catch {
      if (mine !== attempt) return;
      if (!signal.aborted) await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
/** Asks for the renders as they are now: for an agent, whose tab is mostly hidden. `watched`: one whose newest picture is wanted. */
export async function refreshJobs(watched = ""): Promise<ProgramJob[]> {
  const mine = attempt;
  const answer = await askProgram(`/jobs${watched && `?watch=${watched}`}`);
  if (!answer.ok) throw new Error(await saidBy(answer));
  const said = (await answer.json()) as { jobs: ProgramJob[] };
  return mine === attempt ? heard(said.jobs) : said.jobs;
}
watch(programWatched, () => waiting?.abort());
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => waiting?.abort());

/** Settled once it is known whether the program is there, for a tab whose project it holds: at once where it is off. */
export const programSettled = (): Promise<void> => first;
const first = look();
watch([programOn, programPort], () => void look());
// Let in, or out, in another tab: this one with it.
if (typeof window !== "undefined")
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY || (e.newValue ?? "") === key) return;
    key = e.newValue ?? "";
    void look();
  });
