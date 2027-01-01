// The scene open from the disk in the installed studio, and the files it names. The program opens it by the path
// the person or their agent gave, and looks for what it names; this is the page's side, which
// resolver.ts, the placed scenes (generators.ts) and the images (materials/build.ts, projectFolder.ts, cameraViews.ts) read through.
//
// The page names no file by a path of its own: it says a name the scene has, is told where that led with a number, and reads by the
// number. Which path a name leads to is asked once for the whole scene, and once more for all that each scene it places names, whose
// own files are looked for from that scene's folder first.
//
// In memory a placed scene's own names are written over with where they led, so what draws it needs to know nothing of whose name one
// was; the open scene keeps each name as it is written, and so does its file.
import type { SceneDocument } from "@3js-studio/scene";
import { ref, shallowRef, watch } from "vue";

import { INSTALLED } from "../program/installed.ts";
import { askProgram, programIn, saidBy } from "../program/program.ts";
import { Apart } from "./apart.ts";

export interface DiskScene {
  id: string;
  path: string;
  name: string;
  folder: string;
  /** Whether Save can write its kind of file (a `.max` it can't). */
  writable: boolean;
}

/** What a name in a scene led to on the disk: `path` where a file was found, else `missing`, why not. */
export interface DiskFile {
  name: string;
  /** The placed scene whose name it is; null for the open one's. */
  from: DiskFile | null;
  path?: string;
  how?: "written" | "scene" | "above" | "beside" | "located" | "folder" | "name";
  file?: number;
  frames?: { first: number; last: number; count: number };
  missing?: string;
  /** Files by that name where several are, or where one may not be the one. */
  choices?: string[];
  /** Where the search by name stopped before its end, if it did. */
  stopped?: string | null;
}

/** A place where a document names a file: what it is of, and the address it is written at. */
interface Named {
  name: string;
  kind: "scene" | "image" | "volume";
  by: string;
  at: string;
  write: (name: string) => void;
}

const isAddress = (name: string) => /^([0-9a-f]{64}$|https?:|data:|blob:|\/)/.test(name);
/** Every place a document names a file on the disk in. An image that is in the scene itself is none. */
export function namedIn(doc: SceneDocument): Named[] {
  const out: Named[] = [];
  const showing = new Map(Object.values(doc.nodes ?? {}).flatMap((n) => (n.object ? [[n.object, n.name] as const] : [])));
  for (const [id, o] of Object.entries(doc.objects ?? {})) {
    const { base } = o;
    const by = showing.get(id) ?? id;
    if (base.kind === "scene") out.push({ name: base.file, kind: "scene", by, at: `object:${id}/base/file`, write: (name) => (base.file = name) });
    const params = (base as { params?: Record<string, unknown> }).params ?? {};
    for (const [key, value] of Object.entries(params)) if (typeof value === "string" && /\.vdb$/i.test(value.trim())) out.push({ name: value, kind: "volume", by, at: `object:${id}/base/params/${key}`, write: (name) => (params[key] = name) });
  }
  for (const [id, m] of Object.entries(doc.maps ?? {})) {
    const { path, asset } = m.params;
    if (typeof path === "string" && path.trim() && !asset) out.push({ name: path, kind: "image", by: m.name, at: `map:${id}/params/path`, write: (name) => (m.params.path = name) });
  }
  for (const [id, n] of Object.entries(doc.nodes ?? {})) {
    const background = n.background;
    if (background?.image && !isAddress(background.image)) out.push({ name: background.image, kind: "image", by: n.name, at: `node:${id}/background/image`, write: (name) => (background.image = name) });
  }
  return out;
}

async function told<T>(route: string, body?: object): Promise<T> {
  const answer = await askProgram(`/@scene/${route}`, body && { method: "POST", body: JSON.stringify(body) });
  if (!answer.ok) throw Object.assign(new Error(await saidBy(answer)), { status: answer.status });
  return (await answer.json()) as T;
}
const gone = (error: unknown) => (error as { status?: number }).status === 410;

/** In a shared scene others write names too, and theirs must lead to nothing on this computer. */
const inRoom = () => /^\/s\//.test(location.pathname);
/** As the program reads a name, so two spellings of one are asked for once. */
const plain = (name: string) => name.trim().replaceAll("\\", "/").replace(/^(\.\/)+/, "");
const keyOf = (name: string, from: DiskFile | null) => `${from?.path ?? ""}\n${plain(name)}`;
/** What a placed scene's file may be called in a document (packages/scene, validate.ts). */
const PLACED = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.scene\.json$/;

/** How those begin that have a name in memory alone; `saidName` takes it off for a person. */
const INNER = "_found/";
export const saidName = (words: string): string => words.replaceAll(/_found\/(?:\d+\/)?/g, "");

class Files {
  constructor(readonly scene: DiskScene) {}
  private led = new Map<string, Promise<DiskFile>>();
  private known = new Map<string, DiskFile>();
  private waiting = new Map<DiskFile | null, Map<string, ((file: DiskFile) => void)[]>>();
  /** The placed scenes by what the document in memory calls them, and what each file is called by its path. */
  private placedAs = new Map<string, DiskFile>();
  private calledBy = new Map<string, string>();
  /** What the scenes placed so far name, for the list of what wasn't found. */
  private inner = new Map<string, { file: DiskFile; named: { name: string; by: string }[] }>();
  /** Names from outside the document: a `.max` file's maps. */
  readonly others = new Map<string, string>();
  /** The next search is made anew, not from what the last one saw. */
  private again = false;
  private failed = false;
  private doc: SceneDocument | null = null;
  private apart = new Apart(() => this.doc);

  /** Where a name leads, as it is known now; undefined while it hasn't been asked. */
  now = (name: string, from: DiskFile | null = null): DiskFile | undefined => this.known.get(keyOf(name, from));

  find(name: string, from: DiskFile | null = null): Promise<DiskFile> {
    const key = keyOf(name, from);
    let led = this.led.get(key);
    if (!led) {
      led = inRoom() ? Promise.resolve({ name, from, missing: "in a shared scene no file of this computer is looked for" }) : this.ask(name, from);
      this.led.set(key, led);
    }
    return led;
  }
  findAll = (names: Iterable<string>, from: DiskFile | null = null): Promise<DiskFile[]> => Promise.all([...new Set(names)].map((name) => this.find(name, from)));

  private ask(name: string, from: DiskFile | null): Promise<DiskFile> {
    if (!this.waiting.size) queueMicrotask(() => void this.send());
    let names = this.waiting.get(from);
    if (!names) this.waiting.set(from, (names = new Map()));
    return new Promise((give) => names.set(name, [...(names.get(name) ?? []), give]));
  }
  private async send() {
    const all = [...this.waiting];
    this.waiting = new Map();
    const again = this.again;
    this.again = false;
    await Promise.all(
      all.map(async ([from, names]) => {
        let files: DiskFile[];
        try {
          files = await this.search([...names.keys()], from, again);
        } catch (error) {
          this.failed = true;
          const missing = error instanceof Error ? error.message : String(error);
          files = [...names.keys()].map((name) => ({ name, from, missing }));
        }
        for (const file of files) {
          this.known.set(keyOf(file.name, from), file);
          for (const give of names.get(file.name) ?? []) give(file);
        }
        diskAnswers.value++;
      }),
    );
  }
  private async search(names: string[], from: DiskFile | null, again = false): Promise<DiskFile[]> {
    const ask = () => told<{ files: Omit<DiskFile, "from">[] }>("find", { scene: this.scene.id, from: from?.file ?? null, names, again });
    const { files } = await ask().catch(async (error: unknown) => {
      // The program was started again, and has no number for the placed scene
      if (!from || !gone(error)) throw error;
      await this.renew(from);
      return ask();
    });
    return files.map((file) => ({ ...file, from }));
  }
  private async renew(file: DiskFile): Promise<void> {
    const [found] = await this.search([file.name], file.from);
    if (found?.path !== file.path) throw new Error(`${file.path} isn't where it was: look for the scene's files again`);
    file.file = found!.file;
  }

  /** A found file, or a part of it. */
  async read(file: DiskFile, range?: [number, number], route = "file"): Promise<Response> {
    if (!file.path) throw new Error(file.missing ?? "it wasn't found");
    if (file.file === undefined) throw new Error("it is a sequence: one of its frames is read");
    const ask = () => askProgram(`/@scene/${route}?${new URLSearchParams({ scene: this.scene.id, file: String(file.file) })}`, range && { headers: { range: `bytes=${range[0]}-${range[1] - 1}` } });
    let answer = await ask();
    if (answer.status === 410) {
      await this.renew(file);
      answer = await ask();
    }
    if (!answer.ok) throw new Error(await saidBy(answer));
    return answer;
  }

  /** What the document in memory calls a file that a placed scene places: the open scene's own name for it, or one no scene could have written. */
  private called(file: DiskFile): string {
    const path = file.path!.toLowerCase();
    if (path === this.scene.path.toLowerCase()) return this.self;
    let name = this.calledBy.get(path);
    if (!name) {
      const its = plain(file.name);
      name = `${INNER}${this.calledBy.size}/${PLACED.test(its) ? its : its.split("/").at(-1)}`;
      this.calledBy.set(path, name);
      this.placedAs.set(name, file);
    }
    return name;
  }
  /** The open scene itself, where something places it: a scene can't be in itself, by whatever name. */
  self = `${INNER}self.scene.json`;
  /** What the open scene names is looked for before it is drawn, all of it at once. */
  async open(doc: SceneDocument, again = false): Promise<void> {
    this.again = again;
    this.doc = doc;
    const named = namedIn(doc);
    const files = await this.findAll([...named.map((n) => n.name), ...this.others.keys()]);
    const scenes = new Set(named.flatMap((n) => (n.kind === "scene" ? [plain(n.name)] : [])));
    for (const file of files) if (scenes.has(plain(file.name)) && file.path) this.own(file);
  }
  /** A scene the open one places, by its own name for it. */
  private own(file: DiskFile): void {
    const name = plain(file.name);
    const path = file.path!.toLowerCase();
    if (path === this.scene.path.toLowerCase()) this.self = name;
    this.placedAs.set(name, file);
    if (!this.calledBy.has(path)) this.calledBy.set(path, name);
  }

  pathOf = (name: string) => this.placedAs.get(name)?.path;

  /** A placed scene, by what the document in memory calls it, with its own names written over by where they led. */
  async placed(name: string): Promise<SceneDocument> {
    let file = this.placedAs.get(name);
    if (!file) {
      file = await this.find(name);
      if (!file.path) throw new Error(file.missing);
      this.own(file);
    }
    const doc = (await (await this.read(file)).json()) as SceneDocument;
    const named = namedIn(doc);
    const found = new Map((await this.findAll(named.map((n) => n.name), file)).map((f) => [plain(f.name), f]));
    this.inner.set(file.path!.toLowerCase(), { file, named: named.map(({ name, by }) => ({ name, by })) });
    for (const n of named) {
      const to = found.get(plain(n.name));
      if (!to?.path) continue;
      if (n.kind === "scene") n.write(this.called(to));
      else {
        n.write(to.path);
        // Asked for by that path from now on, as if the open scene named it
        const key = keyOf(to.path, null);
        this.led.set(key, Promise.resolve(to));
        this.known.set(key, to);
      }
    }
    return this.apart.keep(doc);
  }

  /** The files that weren't found, with what names each. */
  missing(doc: SceneDocument): Missing[] {
    const out = new Map<string, Missing>();
    const add = (name: string, from: DiskFile | null, by: string) => {
      const file = this.now(name, from);
      if (!file || file.path) return;
      const key = keyOf(name, from);
      const had = out.get(key);
      if (had) had.by.add(by);
      else out.set(key, { file, by: new Set([by]) });
    };
    for (const { name, by } of namedIn(doc)) add(name, null, by);
    for (const [name, by] of this.others) add(name, null, by);
    for (const { file, named } of this.inner.values()) for (const { name, by } of named) add(name, file, by);
    return [...out.values()];
  }

  forget() {
    this.led.clear();
    this.known.clear();
    this.placedAs.clear();
    this.calledBy.clear();
    this.inner.clear();
    this.apart = new Apart(() => this.doc);
    this.failed = false;
  }
  get isBroken() {
    return this.failed;
  }
}

export interface Missing {
  file: DiskFile;
  /** The objects, maps and cameras that name it. */
  by: Set<string>;
}

let files: Files | null = null;
/** The scene open from the disk; null in any other page, and with any other scene. */
export const diskScene = shallowRef<DiskScene | null>(null);
/** Grows when files are looked for anew: what was read of them is read again. */
export const diskLooked = ref(0);
/** Grows with each answer of where names led, for what lists them. */
export const diskAnswers = ref(0);
/** What a file read for the scene now is known by: the same name in another scene, or after another search, is another file. */
export const diskKey = () => (diskScene.value ? `${diskScene.value.id}|${diskLooked.value}` : "");

/** A scene from the disk is about to be loaded: what it names is looked for first, and the answer is called as it takes its place. */
export async function arriving(scene: DiskScene, doc: SceneDocument | null): Promise<() => void> {
  const next = new Files(scene);
  if (doc) await next.open(doc);
  return () => {
    landing = true;
    set(next);
  };
}
/** The document that comes next is the open file's. */
let landing = false;
function set(next: Files | null) {
  files = next;
  diskScene.value = next?.scene ?? null;
}
/** Another document took the place of the open one (studio.ts says so): the file's own, or one that is of no file. */
export function documentLoaded(): void {
  if (landing) landing = false;
  else if (files) set(null);
}
/** Whatever was opened has come or failed. One that failed between taking the scene's place and its document leaves an empty scene, which is of no file. */
export function neverCame(): void {
  if (landing) set(null);
  landing = false;
}
/** The scene open now was read from this file, or was saved to it: from here on it is that file's. False where another was opened meanwhile. */
export async function belongsTo(scene: DiskScene, doc: SceneDocument, still: () => boolean): Promise<boolean> {
  const before = files;
  const next = new Files(scene);
  for (const [name, by] of before?.others ?? []) next.others.set(name, by);
  await next.open(doc);
  if (files !== before || !still()) return false;
  set(next);
  diskLooked.value++;
  return true;
}
/** Where a name in the open scene leads; null with no scene open from the disk. */
export const diskFile = (name: string): Promise<DiskFile> | null => files?.find(name) ?? null;
/** The same as far as it is known now. */
export const diskFileNow = (name: string): DiskFile | undefined => files?.now(name);
/** The bytes a name leads to: null where no file was found for it. */
export async function diskBlob(name: string): Promise<File | null> {
  const mine = files;
  const file = await mine?.find(name);
  if (!mine || !file?.path) return null;
  return new File([await (await mine.read(file)).blob()], file.path.split("/").at(-1)!);
}
export async function readDisk(file: DiskFile, range?: [number, number], route?: "file" | "header"): Promise<Response> {
  if (!files) throw new Error("the scene was closed");
  return files.read(file, range, route);
}
export async function placedFromDisk(name: string): Promise<SceneDocument> {
  if (!files) throw new Error("the scene was closed");
  return files.placed(name);
}
/** Where a placed scene's file is, by what the document in memory calls it. */
export const placedPath = (name: string): string | undefined => files?.pathOf(name);
/** What the open scene is called by the scenes in it that place it. */
export const diskSelf = (): string | null => files?.self ?? null;
/** A name that isn't in the document, and who has it (a `.max` file's material). */
export const alsoNamed = (name: string, by: string): void => void files?.others.set(name, by);
export function missingOnDisk(doc: SceneDocument): Missing[] {
  void diskAnswers.value;
  void diskScene.value;
  return files?.missing(doc) ?? [];
}

/** Looks for every file again: one was located, a folder to search was added, or something was put where it is looked for. */
export async function lookAgain(doc: SceneDocument): Promise<void> {
  const mine = files;
  if (!mine) return;
  mine.forget();
  await mine.open(doc, true);
  if (files === mine) diskLooked.value++;
}
if (INSTALLED)
  // The program was away while names were asked for
  watch(programIn, (there) => there && files?.isBroken && again());
/** Set by whoever has the document (notFound.ts). */
let again = () => {};
export const onProgramBack = (run: () => void) => (again = run);

// ---- What the person does ----

type Chosen<T> = { chosen: false } | { chosen: true; scene: T };
async function choose<T>(what: "open" | "save" | "locate" | "folder", more: object = {}): Promise<T | null> {
  const answer = await told<Chosen<T>>("choose", { what, scene: diskScene.value?.id, ...more });
  return answer.chosen ? answer.scene : null;
}
/** Windows' own dialogs, which the program shows: null where the person closed it. */
export const chooseScene = () => choose<DiskScene>("open");
/** A place to save a scene in: whether a file is there, and which. `asked`: false where the dialog had another name, and so didn't ask about that file. */
export type DiskPlace = DiskScene & { exists?: boolean; mark?: string | null; asked?: boolean };
export const choosePlace = (name: string) => choose<DiskPlace>("save", { name });
export const locateFile = (file: DiskFile) => choose<{ path: string }>("locate", { name: file.name, from: file.from?.file ?? null });
export const takeChoice = (file: DiskFile, choice: number) => told<{ path: string }>("locate", { scene: diskScene.value?.id, name: file.name, from: file.from?.file ?? null, choice });

export interface SearchFolder {
  path: string;
  /** The folders in it too. */
  deep: boolean;
}
export const searchFolders = async () => (await told<{ folders: SearchFolder[] }>("folders")).folders;
export const setSearchFolders = async (folders: SearchFolder[]) => (await told<{ folders: SearchFolder[] }>("folders", { folders })).folders;
export const addSearchFolder = async () => (await choose<{ folders: SearchFolder[] }>("folder"))?.folders ?? null;

/** A scene by the program's name for it; it fails where the program has none by it: one kept with a scene from another computer, or long ago. */
export const sceneNamed = (id: string) => told<DiskScene>(`about?${new URLSearchParams({ scene: id })}`);

export type RecentScene = DiskScene & { at: string; gone?: boolean };
export const recentScenes = async () => (await told<{ scenes: RecentScene[] }>("recent")).scenes;

// ---- The scene's own file ----

/** The address newerFile.ts keeps what the file was under. */
export const markOf = (scene: DiskScene) => `disk/${scene.id}`;
const at = (scene: DiskScene) => `/@scene/file?${new URLSearchParams({ scene: scene.id })}`;
export async function readScene(scene: DiskScene): Promise<{ bytes: Uint8Array; mark: string | null; at: Date }> {
  const answer = await askProgram(at(scene));
  if (!answer.ok) throw new Error(await saidBy(answer));
  return { bytes: new Uint8Array(await answer.arrayBuffer()), mark: answer.headers.get("etag"), at: new Date(answer.headers.get("last-modified") ?? "") };
}
/** What the file is now: null where there is none. */
export async function sceneMark(scene: DiskScene): Promise<{ mark: string | null; at: Date } | null> {
  const answer = await askProgram(at(scene), { method: "HEAD" });
  return answer.ok ? { mark: answer.headers.get("etag"), at: new Date(answer.headers.get("last-modified") ?? "") } : null;
}
/** Writes the scene whole over the file that is `mark` (null: where no file is). False where another is there. */
export async function writeScene(scene: DiskScene, data: Uint8Array | string, mark: string | null): Promise<string | false> {
  const answer = await askProgram(at(scene), { method: "PUT", body: new Blob([data as Uint8Array<ArrayBuffer>]), headers: mark ? { "if-match": mark } : { "if-none-match": "*" } });
  if (answer.status === 412) return false;
  if (!answer.ok) throw new Error(await saidBy(answer));
  return answer.headers.get("etag") ?? "";
}
/** Saved in another file, the scene goes on finding there what it found here; those it would find elsewhere are told. */
export const carryFiles = (scene: DiskScene, was: DiskScene, doc: SceneDocument) => told<{ carried: number; other: string[] }>("carry", { scene: scene.id, was: was.id, names: [...new Set([...namedIn(doc).map((n) => n.name), ...(files?.others.keys() ?? [])])] });

/** How a scene names a file near it: from its own folder, or from one of the three above it, by which it is found as well. */
function nameFrom(folder: string, path: string): string {
  const up = folder.split("/");
  // Not from a drive's root or a share's: that says no more than the full path, and misleads on another computer
  const least = folder.startsWith("//") ? 5 : 2;
  for (let k = up.length; k >= Math.max(least, up.length - 3); k--) {
    const base = `${up.slice(0, k).join("/")}/`;
    if (path.toLowerCase().startsWith(base.toLowerCase())) return path.slice(base.length);
  }
  return path;
}
/** The open scene's name for a file: from its folder where that leads there, as another of that name may be nearer; else its full path. */
export async function nameHere(path: string): Promise<string> {
  const mine = files;
  const near = mine ? nameFrom(mine.scene.folder, path) : path;
  return near !== path && (await mine!.find(near)).path?.toLowerCase() === path.toLowerCase() ? near : path;
}
/** A placed scene's document with the names it has in memory alone as the open scene would write them, before its records become this one's. */
export async function namedFromHere(doc: SceneDocument): Promise<SceneDocument> {
  const mine = files;
  if (!mine) return doc;
  const out = structuredClone(doc);
  for (const n of namedIn(out)) {
    const path = n.kind === "scene" ? (n.name.startsWith(INNER) ? mine.pathOf(n.name) : undefined) : mine.now(n.name)?.path;
    if (!path) continue;
    const name = await nameHere(path);
    if (n.kind === "scene" && !PLACED.test(name)) throw new Error(`It places ${path}, which this scene can't: it is too far from this scene's folder, or a folder on the way has a name a placed scene's can't have. Save this scene nearer to it first.`);
    n.write(name);
  }
  return out;
}
