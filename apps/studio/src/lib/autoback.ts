// Autosave's second copy: with a project open in a real folder (the local server's, or one the person picked), each autosave is
// written to its autoback/ too, where neither the browser's limits nor clearing its data reach, as Max's Autoback does. The
// browser's own copy stays the net (files.ts): a folder that can't be written, or doesn't answer, changes nothing else, and nothing
// asks for its permission. The names, and what is let go, are autobackFiles.ts.
import { ABOUT, AUTOBACK, type Backed, backName, backOf, copiesOf, isNamed, isWhole, readAbout, type There, tidy, writeAbout } from "./autobackFiles.ts";
import type { SceneLine } from "./keeping.ts";
import { type Backend, backendOf } from "./project/resolver.ts";
import { type Project, projectReady, tabProject } from "./project/state.ts";

const at = (name: string) => `${AUTOBACK}/${name}`;
const aboutAt = (id: string) => at(`${ABOUT}/${id}.json`);
/** The tab's project when it is a real folder; one in the browser's private storage has nothing to add. */
export const folderProject = (): Project | null => (tabProject.value?.backend === "private" ? null : tabProject.value);

/** What `work` gives, or an error once it has taken so long: a folder on a drive asleep or gone may never answer. */
export function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("the project's folder doesn't answer")), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** What the folder holds; null when there is none yet. Any other failure throws: a folder that couldn't be read isn't an empty one. */
async function thereIn(backend: Backend): Promise<There[] | null> {
  try {
    return (await backend.list(`${AUTOBACK}/`, false)).map((e) => ({ name: e.path.slice(AUTOBACK.length + 1), size: e.size, modified: e.modified }));
  } catch (error) {
    if (/isn't a folder there/.test(String(error))) return null;
    throw error;
  }
}
/** What is said of a session's copies there; null when nothing is, or it can't be read. */
async function aboutOf(backend: Backend, id: string): Promise<Backed | null> {
  try {
    return readAbout(new TextDecoder().decode(await backend.read(aboutAt(id))));
  } catch {
    return null;
  }
}

// ── What this browser remembers of its own sessions there

/** Which folders a session of this browser has copies in, by their project's root. Said before the first is written. */
interface InFolders {
  roots: string[];
  /** The browser couldn't keep the scene's latest: that copy there, or a later one, is it. */
  only?: { root: string; n: number };
  /** The browser has let the session go: its copies go too, once each project is open. */
  gone?: true;
}
const MARK = "3js-studio:in-folder:";
function markOf(id: string): InFolders | null {
  try {
    return JSON.parse(localStorage.getItem(MARK + id) ?? "null") as InFolders | null;
  } catch {
    return null;
  }
}
/** Whether it was written. */
function mark(id: string, says: InFolders | null): boolean {
  try {
    if (says) localStorage.setItem(MARK + id, JSON.stringify(says));
    else localStorage.removeItem(MARK + id);
    return true;
  } catch {
    return false;
  }
}
/** Whether a session of this browser has copies in a folder. */
export const inFolder = (id: string): boolean => !!markOf(id);
/** Whether only a folder has the latest of a session: a reload waits for that one rather than bring back an older. */
export const onlyThere = (id: string): boolean => !!markOf(id)?.only;
/** The browser has the latest again. */
export function hereAgain(id: string): void {
  const { only, ...says } = markOf(id) ?? { roots: [] };
  if (only) mark(id, says);
}

// ── Writing. One at a time, in order. A folder slower than the edits gets a scene's latest copy, not each one, and only that is held.

/** One that takes this long is given up, so the next has its turn; should it end after all, it takes back what it wrote if a later one is there. */
const STUCK_MS = 5 * 60_000;
interface Turn {
  id: string;
  run: (turn: Turn) => Promise<unknown>;
  done: (value: never) => void;
  fail: (error: unknown) => void;
  late?: true;
}
let waiting: Turn[] = [];
let writing = false;
function queue<T>(id: string, run: (turn: Turn) => Promise<T>, whole = false): Promise<T> {
  // A copy says all there is to say of its scene: what waits for the same one is out of date.
  if (whole) {
    for (const w of waiting) if (w.id === id) w.fail(new Error("a later copy took its place"));
    waiting = waiting.filter((w) => w.id !== id);
  }
  return new Promise<T>((done, fail) => {
    waiting.push({ id, run, done, fail });
    void drain();
  });
}
async function drain(): Promise<void> {
  if (writing) return;
  writing = true;
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const turn = next;
    await within(STUCK_MS, turn.run(turn)).then(turn.done as (value: unknown) => void, (error: unknown) => ((turn.late = true), turn.fail(error)));
  }
  writing = false;
}

/** What this tab last said of a session in a folder, and the number it gave last. */
const known = new Map<string, { said: Backed | null; n: number }>();
const key = (project: Project, id: string) => `${project.root}\n${id}`;

/** What is done with a copy's number the moment it is known to be there, however late. */
type Landed = (n: number) => Promise<void>;
/** A session's copy into its project's folder; its older ones beyond the newest few go. Answers its number. */
export function backUp(project: Project, id: string, bytes: Uint8Array, line: SceneLine, landed?: Landed): Promise<number> {
  const says = markOf(id) ?? { roots: [] };
  if (!says.roots.includes(project.root)) mark(id, { ...says, roots: [...says.roots, project.root] });
  return queue(id, (turn) => writeBack(project, id, bytes, line, turn, landed), true);
}
async function writeBack(project: Project, id: string, bytes: Uint8Array, line: SceneLine, turn: Turn, landed?: Landed): Promise<number> {
  const backend = backendOf(project);
  const there = await thereIn(backend);
  // No folder yet. But a project moved or unplugged since has none either, and isn't made again where it was.
  if (!there && !(await backend.list("", false)).some((e) => e.path === "project.json")) throw new Error("the project's folder has gone");
  // The folder is new to the studio: a repository leaves it out. One with a word of its own on that keeps it.
  if (!there?.some((f) => f.name === `${ABOUT}/` || f.name.toLowerCase() === ".gitignore")) await backend.write(at(".gitignore"), "*\n");
  const k = key(project, id);
  const before = known.get(k) ?? { said: await aboutOf(backend, id), n: 0 };
  // Given up while it looked: others have had their turn since, and its number would go over a later copy's.
  if (turn.late) throw new Error("given up");
  const files = before.said?.files ?? {};
  // Past every number this session has had there, whatever has gone since.
  const n = Math.max(before.n, ...copiesOf(id, there ?? []).map((f) => f.n), ...Object.keys(files).map(Number)) + 1;
  known.set(k, { ...before, n });
  const say = async (said: Backed) => {
    await backend.write(aboutAt(id), writeAbout(said));
    known.set(k, { said, n: Math.max(n, known.get(k)?.n ?? 0) });
  };
  // The clock on the wall, for the person: what orders them is the number.
  const name = backName(line.name ?? "", id, n);
  // Its number and name said before it is written: one left by a page that went in between is then known for ours. Its line only once
  // it is there: said now, the copy before would be taken for the latest, and the newest edits put over it. But that no file holds it.
  await say({ ...before.said, ...(line.unsaved && { unsaved: true }), files: { ...files, [n]: { name, size: bytes.length } } });
  let after: { said: Backed; now: There[] };
  try {
    await backend.write(at(name), new Blob([bytes as Uint8Array<ArrayBuffer>]));
    const now = (await thereIn(backend)) ?? [];
    const written = now.find((f) => isNamed(f, name));
    if (written?.size !== bytes.length) throw new Error("the project's folder didn't take all of it");
    // Given up, others have had their turn since: a later one may be there, or the session let go.
    const so = known.get(k)?.said?.files ?? {};
    const says = markOf(id);
    if (turn.late && (Object.entries(so).some(([m, f]) => Number(m) > n && f?.modified) || !says || says.gone)) throw new Error("given up");
    // From here it is kept, whatever becomes of the older ones.
    after = { said: { ...line, files: { ...so, [n]: { name, size: bytes.length, modified: written.modified } } }, now };
  } catch (error) {
    // Cut short, it isn't a copy.
    await backend.remove(at(name)).catch(() => {});
    throw error;
  }
  await landed?.(n);
  const { said, now } = after;
  const next = tidy(id, said, now);
  // One another program holds is still ours, for the next time.
  for (const old of next.remove) await backend.remove(at(old)).catch(() => said.files[backOf(old)!.n] && (next.files[backOf(old)!.n] = said.files[backOf(old)!.n]!));
  await say({ ...said, files: next.files }).catch(() => {});
  void letGoThere(project);
  return n;
}

/**
 * Keeps a session's copy in the folder alone, for a browser that couldn't; throws unless it is there in time and known to be. One that
 * lands after that is noted all the same, unless the browser has kept a later one meanwhile (`keptSince`).
 */
export async function backUpOnly(project: Project, id: string, bytes: Uint8Array, line: SceneLine, ms: number, keptSince: () => Promise<boolean>): Promise<void> {
  const landed = async (n: number) => {
    if (await keptSince()) return;
    if (!mark(id, { ...(markOf(id) ?? { roots: [project.root] }), only: { root: project.root, n } })) throw new Error("the browser can't note where the copy is");
  };
  await within(ms, backUp(project, id, bytes, line, landed));
}

/** What is said of a session the folder has a copy of, when that changed and the scene didn't (it was saved to a file). */
export const sayOfBack = (project: Project, id: string, line: SceneLine): Promise<void> =>
  queue(id, async () => {
    const k = key(project, id);
    const said = known.get(k)?.said;
    if (!said) return;
    const next = { ...line, files: said.files };
    await backendOf(project).write(aboutAt(id), writeAbout(next));
    known.set(k, { said: next, n: known.get(k)!.n });
  });

/** This browser has let a session go: its copies in folders go with it. */
export function letGoInFolders(id: string): void {
  const says = markOf(id);
  if (!says) return;
  mark(id, { roots: says.roots, gone: true });
  const project = folderProject();
  if (project) void letGoThere(project);
}
/** The copies in this folder of sessions this browser has let go. No other browser's are touched: whether they are still wanted can't be told from here. */
async function letGoThere(project: Project): Promise<void> {
  let ids: string[] = [];
  try {
    ids = Object.keys(localStorage).filter((k) => k.startsWith(MARK)).map((k) => k.slice(MARK.length));
  } catch {
    // No localStorage.
  }
  for (const id of ids) {
    const says = markOf(id);
    if (!says?.gone || !says.roots.includes(project.root)) continue;
    await queue(id, async () => {
      const backend = backendOf(project);
      const there = (await thereIn(backend)) ?? [];
      const said = await aboutOf(backend, id);
      if (said) {
        const { remove } = tidy(id, said, there, 0);
        for (const name of remove) await backend.remove(at(name));
        // One a person saved over stays, with a word that a file holds it: with none, it would be listed as a scene to recover.
        if (copiesOf(id, there).some((f) => !remove.includes(f.name))) await backend.write(aboutAt(id), writeAbout({ ...said, unsaved: false, files: {} }));
        else await backend.remove(aboutAt(id));
      }
      known.delete(key(project, id));
      const roots = says.roots.filter((r) => r !== project.root);
      mark(id, roots.length ? { ...says, roots } : null);
    }).catch(() => {});
  }
}

// ── Reading

type BackedLine = { id: string } & SceneLine;
/** The list being asked of each folder: one that doesn't answer isn't asked again for a while, as the browser holds only a few requests open to a server. */
const ASK_AGAIN_MS = 30_000;
const asking = new Map<string, Promise<BackedLine[]>>();
/** The sessions the project's folder has copies of, each with its line. */
export function backedScenes(): Promise<BackedLine[]> {
  const project = folderProject();
  if (!project) return Promise.resolve([]);
  let asked = asking.get(project.root);
  if (!asked) asking.set(project.root, (asked = within(ASK_AGAIN_MS, scenesIn(project)).finally(() => asking.delete(project.root))));
  return asked;
}
async function scenesIn(project: Project): Promise<BackedLine[]> {
  const backend = backendOf(project);
  const there = (await thereIn(backend)) ?? [];
  const ids = new Set(there.flatMap((f) => backOf(f.name)?.id ?? []));
  const lines = await Promise.all(
    [...ids].map(async (id) => {
      const said = await aboutOf(backend, id);
      const newest = copiesOf(id, there).find((f) => f.size);
      if (!newest) return [];
      const { files: _files, ...line } = said ?? { files: {} };
      // With no line of its own yet (its page went as the first copy landed), by the file.
      return [{ id, name: backOf(newest.name)!.scene, objects: 1, savedAt: Date.parse(newest.modified ?? "") || 0, ...line }];
    }),
  );
  return lines.flat();
}

/** How long the folder may take to answer, and then to give a copy: a heavy one from a slow drive takes its time, one that is asleep or gone is told soon. */
const ANSWER_MS = 10_000;
const READ_MS = 120_000;
/** A session's newest whole copy in the project's folder, and whether an even newer one was begun there; null when there is none. */
export async function readBack(id: string, from = 0): Promise<{ bytes: Uint8Array; earlier: boolean } | null> {
  const project = folderProject();
  if (!project) return null;
  const backend = backendOf(project);
  const there = (await within(ANSWER_MS, thereIn(backend))) ?? [];
  const copies = copiesOf(id, there);
  // One that landed and isn't there: a synced folder may not have it yet.
  const landed = Object.entries((await within(ANSWER_MS, aboutOf(backend, id)).catch(() => null))?.files ?? {}).flatMap(([n, f]) => (f?.modified ? Number(n) : []));
  const newest = Math.max(...copies.map((f) => f.n), ...landed);
  for (const f of copies) {
    if (f.n < from) break;
    if (!f.size) continue;
    const bytes = await within(READ_MS, backend.read(at(f.name)));
    if (isWhole(bytes)) return { bytes, earlier: f.n < newest };
  }
  return null;
}

/** The latest of a session only a folder has; throws when that can't be read here and now. */
export async function readOnlyThere(id: string): Promise<Uint8Array> {
  const { root, n } = markOf(id)!.only!;
  await within(ANSWER_MS, projectReady);
  const got = folderProject()?.root === root ? await readBack(id, n) : null;
  if (!got) throw new Error("its last copy is in its project's autoback folder, which isn't open here");
  return got.bytes;
}
