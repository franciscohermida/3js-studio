// What a shared scene hasn't taken yet, kept in this browser: a tab's steps the room hasn't answered for, and the files
// they name that aren't up there. A page that joins the room takes over what an earlier one left, so work done with the
// connection down outlives a reload and a closed tab, and goes up under its own numbers: the room knows a step it has.
//
// In the browser's Cache storage, an entry each: steps can hold whole meshes, more than localStorage takes. That is written
// behind, so what hasn't landed when the page goes is put in localStorage, at once.
import { EXPIRE_AFTER_DAYS } from "./protocol.ts";
import type { Waiting } from "./edits.ts";

const CACHE = "3js-studio:shared-scenes-unsent";
/** The same names in both: /unsent/<room>/steps/<writer>/<number>, /unsent/<room>/files/<hash>. */
const ROOT = "/unsent/";
const local = (name: string) => `3js-studio:${name}`;
const LOCK = "3js-studio:writer:";
/** As long as the room itself would wait. */
const KEEP_MS = EXPIRE_AFTER_DAYS * 86400_000;

const store = (): Promise<Cache> => (typeof caches === "undefined" ? Promise.reject(new Error("this browser gives the page no storage")) : caches.open(CACHE));
const nameOf = (room: string, s: { writer: string; n: number }) => `${ROOT}${room}/steps/${s.writer}/${s.n}`;
const textOf = ({ label, of, at, writes }: Waiting) => JSON.stringify({ label, of, at, writes });

/** The version (`at`) of a step that is kept, those being written, and those that needn't be any more. */
const kept = new WeakMap<Waiting, number>();
const going = new WeakMap<Waiting, Promise<void>>();
const over = new WeakSet<Waiting>();

/** Keeps a step as it is now; throws when it can't be. */
export function keepStep(room: string, step: Waiting): Promise<void> {
  const under = going.get(step);
  if (under) return under;
  if (kept.get(step) === step.at || over.has(step)) return Promise.resolve();
  const run = (async () => {
    // Changed while it was being written (a drag): written again.
    while (kept.get(step) !== step.at && !over.has(step)) {
      const { at } = step;
      try {
        await (await store()).put(nameOf(room, step), new Response(textOf(step), { headers: { "x-at": String(at) } }));
      } catch (error) {
        if (!keepAtOnce(room, [step])) throw error;
      }
      kept.set(step, at);
    }
    if (over.has(step)) forget(room, step);
  })().finally(() => going.delete(step));
  going.set(step, run);
  return run;
}

/** The page may be going: what hasn't landed is written before this returns. Answers whether all of it fits. */
export function keepAtOnce(room: string, steps: readonly Waiting[]): boolean {
  try {
    for (const s of steps) if (kept.get(s) !== s.at) localStorage.setItem(local(nameOf(room, s)), textOf(s));
    return true;
  } catch {
    // Full, or none.
    return false;
  }
}

/** The room has answered for a step. */
export function forgetStep(room: string, step: Waiting): void {
  over.add(step);
  // Never written (an edit answered for at once), or being written, which then takes it away itself.
  if (kept.has(step) && !going.has(step)) forget(room, step);
  else dropLocal(nameOf(room, step));
}
function forget(room: string, step: Waiting): void {
  dropLocal(nameOf(room, step));
  void store()
    .then((cache) => cache.delete(nameOf(room, step)))
    .catch(() => {});
}
function dropLocal(name: string): void {
  try {
    localStorage.removeItem(local(name));
  } catch {
    // No localStorage.
  }
}

/** The writers this page answers for: its own, and those it took over. No other page takes their steps meanwhile. */
let held: (() => void)[] = [];
function hold(writer: string): Promise<boolean> {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((taken) => {
    void navigator.locks.request(LOCK + writer, { ifAvailable: true }, (lock) => {
      if (!lock) return void taken(false);
      return new Promise<void>((release) => {
        held.push(release);
        taken(true);
      });
    });
  });
}
export const holdWriter = (writer: string): void => void hold(writer);
/** This page is out of the room: another, or this one coming back, may take over what is left. */
export function letGo(): void {
  for (const release of held) release();
  held = [];
}

/** The steps earlier pages left for a room, in the order they were made. */
export async function takeLeft(room: string): Promise<Waiting[]> {
  const found = new Map<string, { n: number; read: () => Promise<string> }[]>();
  const add = (name: string, read: () => Promise<string>) => {
    const [of, what, writer, n] = name.slice(ROOT.length).split("/");
    if (of !== room || what !== "steps" || !writer) return;
    found.set(writer, [...(found.get(writer) ?? []), { n: Number(n), read }]);
  };
  try {
    const cache = await store();
    for (const request of await cache.keys()) {
      const at = Number((await cache.match(request))?.headers.get("x-at"));
      if (at < Date.now() - KEEP_MS) await cache.delete(request);
      else add(new URL(request.url).pathname, async () => (await cache.match(request))!.text());
    }
  } catch {
    // None there.
  }
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(local(ROOT))) continue;
      const text = localStorage.getItem(key)!;
      if ((JSON.parse(text) as Waiting).at < Date.now() - KEEP_MS) localStorage.removeItem(key);
      else add(key.slice(local("").length), () => Promise.resolve(text));
    }
  } catch {
    // None there.
  }
  const out: Waiting[][] = [];
  for (const [writer, entries] of found) {
    // The page before a reload may not have let go yet; a tab still open never does, and sends them itself.
    let mine = await hold(writer);
    for (let k = 0; !mine && k < 5; k++) {
      await new Promise((r) => setTimeout(r, 250));
      mine = await hold(writer);
    }
    if (!mine) continue;
    const steps = new Map<number, Waiting>();
    for (const { n, read } of entries)
      try {
        const step: Waiting = { ...(JSON.parse(await read()) as Waiting), writer, n, sent: false, tried: true };
        // Kept twice: the later of the two.
        if (step.at >= (steps.get(n)?.at ?? 0)) steps.set(n, step);
      } catch {
        // Answered for just now by the page that made it, or cut short.
      }
    const list = [...steps.values()].sort((a, b) => a.n - b.n);
    for (const s of list) kept.set(s, s.at);
    if (list.length) out.push(list);
  }
  return out.sort((a, b) => a[0]!.at - b[0]!.at).flat();
}

/** How many of a person's changes wait here for a room, taken over by nobody: pieces of one drag are one. */
export async function unsentHere(room: string): Promise<number> {
  const under = `${ROOT}${room}/steps/`;
  const steps = new Map<string, Waiting>();
  for (const key of Object.keys(localStorage)) if (key.startsWith(local(under))) steps.set(key.slice(local("").length), JSON.parse(localStorage.getItem(key)!) as Waiting);
  const cache = await store();
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(under) && !steps.has(pathname)) steps.set(pathname, (await (await cache.match(request))!.json()) as Waiting);
  }
  const live = [...steps].filter(([, s]) => s.at >= Date.now() - KEEP_MS);
  return new Set(live.map(([name, s]) => `${name.split("/")[4]} ${s.of}`)).size;
}

const fileName = (room: string, hash: string) => `${ROOT}${room}/files/${hash}`;
/** Keeps a file on its way up, until `forgetFile`. */
export async function keepFile(room: string, hash: string, name: string, type: string, bytes: Uint8Array): Promise<void> {
  await (await store()).put(fileName(room, hash), new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": type, "x-file-name": encodeURIComponent(name), "x-at": String(Date.now()) } }));
}
export async function forgetFile(room: string, hash: string): Promise<void> {
  await (await store()).delete(fileName(room, hash));
}
/** The files earlier pages were still sending to a room. */
export async function filesLeft(room: string): Promise<{ hash: string; name: string; type: string; bytes: Uint8Array }[]> {
  const cache = await store();
  const out = [];
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url);
    const kept = pathname.startsWith(fileName(room, "")) && (await cache.match(request));
    if (!kept) continue;
    if (Number(kept.headers.get("x-at")) < Date.now() - KEEP_MS) {
      await cache.delete(request);
      continue;
    }
    out.push({ hash: pathname.split("/").at(-1)!, name: decodeURIComponent(kept.headers.get("x-file-name") ?? ""), type: kept.headers.get("content-type") ?? "", bytes: new Uint8Array(await kept.arrayBuffer()) });
  }
  return out;
}

/** Everything kept for a room whose scene is no more: sent again, it could go nowhere. */
export async function forgetRoom(room: string): Promise<void> {
  const of = `${ROOT}${room}/`;
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(local(of))) localStorage.removeItem(key);
  } catch {
    // No localStorage.
  }
  try {
    const cache = await store();
    for (const request of await cache.keys()) if (new URL(request.url).pathname.startsWith(of)) await cache.delete(request);
  } catch {
    // None there.
  }
}
