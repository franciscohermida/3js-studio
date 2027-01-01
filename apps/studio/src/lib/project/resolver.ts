// One resolver for every file a scene uses: a reference in (references.ts), and out
// what the caller needs: a URL or the bytes for the views, a byte range for a reader that wants a part, a real path for
// an exported scene that a renderer outside the page reads, or a volume's header. Everything that reads a file goes
// through here, so a second backend (the browser's folder, for the published studio) slots in behind it.
//
// In the installed studio the scene open may be a file from anywhere on the disk: what it names is looked for from that file first
// (disk.ts), and in the project after.
//
// Each project has one backend, and nothing above here knows which:
// - the local server (projectsPlugin.ts: the dev server), which knows real paths, and reads and
//   writes only inside a project this machine has registered. A file linked outside the project is named by its full
//   path: an export names it as it is, and its volume header is read by that path; its bytes aren't served (the local
//   server reads under a project's root only);
// - the local program (program/program.ts), where the person uses it: the same routes and rules, for the folders they gave it;
// - the browser (browser.ts), in the published studio: a folder the person picked (Chrome, Edge) or a folder in the
//   browser's private storage (Firefox, Safari). It knows no real path, so an export names a project's file by its path
//   in the project, and a full path can't be read at all: a file from elsewhere is copied in (projectFiles.ts).
import type { VdbHeader } from "@open-formats/vdb";

import { assetOf } from "../materials/assets.ts";
import { askProgram } from "../program/program.ts";
import { browserBackend } from "./browser.ts";
import { type DiskFile, diskFile, diskFileNow, diskKey, diskScene, readDisk } from "./disk.ts";
import { framePath, insideProject, projectPathProblem, type Reference, referenceOf } from "./references.ts";
import { type Project, tabProject } from "./state.ts";

/** A file or folder in the project, as the local server lists it. */
export interface ProjectEntry {
  path: string;
  kind: "file" | "folder";
  size?: number;
  modified?: string;
}

/** What a project's files are read and written through: the local server, or the browser's own folder. */
export interface Backend {
  /** What a folder holds ("" for the root); `deep` everything under it. */
  list(dir: string, deep: boolean): Promise<ProjectEntry[]>;
  /** A file, whole or `range` [start, end) of it. */
  read(path: string, range?: [number, number]): Promise<Uint8Array>;
  /** A file as a Blob, for what reads it in parts or streams it on (a zip). */
  blob(path: string): Promise<Blob>;
  /** Writes a file, making its folders; answers where it is (a real path where the backend knows one, else its path). */
  write(path: string, data: Uint8Array | Blob | string): Promise<string>;
  /** Removes a folder or file. */
  remove(path: string): Promise<void>;
  /** An OpenVDB file's header. */
  header(path: string): Promise<VdbHeader>;
}

const local = import.meta.env.DEV;
const NO_SERVER = "the page reads a project's files through the studio's local server (pnpm dev), which this page wasn't served by";
/** A full path, in the published studio: the page reaches only the project's own folder. */
const NO_PATHS = "a page can't read a file by its full path: copy it into the project (File > Add Files, or Add Files in Browse's dialog) and name it by its path there";

const query = (project: Project, params: Record<string, string>) => new URLSearchParams({ root: project.root, ...params }).toString();

async function errorOf(answer: Response): Promise<string> {
  const body = (await answer.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `the local server answered ${answer.status}`;
}

type Ask = (path: string, init?: RequestInit) => Promise<Response>;
/** The backend of a project whose files are behind the routes under /@project: the local server's, or the local program's (`ask`). */
function serverBackend(project: Project, ask: Ask = (path, init) => fetch(path, init)): Backend {
  const url = (params: Record<string, string>, route = "file") => `/@project/${route}?${query(project, params)}`;
  return {
    async list(dir, deep) {
      const answer = await ask(url({ dir, ...(deep && { deep: "1" }) }, "list"));
      if (!answer.ok) throw new Error(await errorOf(answer));
      return ((await answer.json()) as { entries: ProjectEntry[] }).entries;
    },
    async read(path, range) {
      const answer = await ask(url({ path }), range ? { headers: { range: `bytes=${range[0]}-${range[1] - 1}` } } : {});
      if (!answer.ok) throw new Error(`${path}: ${await errorOf(answer)}`);
      return new Uint8Array(await answer.arrayBuffer());
    },
    async blob(path) {
      const answer = await ask(url({ path }));
      if (!answer.ok) throw new Error(`${path}: ${await errorOf(answer)}`);
      return answer.blob();
    },
    async write(path, data) {
      const body = typeof data === "string" ? new TextEncoder().encode(data) : data;
      const answer = await ask(url({ path }), { method: "PUT", body: body instanceof Blob ? body : body.slice().buffer });
      if (!answer.ok) throw new Error(`${path} wasn't written: ${await errorOf(answer)}`);
      return ((await answer.json()) as { realPath: string }).realPath;
    },
    async remove(path) {
      const answer = await ask(url({ path }), { method: "DELETE" });
      if (!answer.ok) throw new Error(`${path} wasn't removed: ${await errorOf(answer)}`);
    },
    async header(path) {
      const answer = await ask(url({ path }, "header"));
      const body = (await answer.json().catch(() => null)) as (VdbHeader & { error?: string }) | null;
      if (!answer.ok || !body || body.error) throw new Error(body?.error ?? `the local server answered ${answer.status}`);
      return body;
    },
  };
}

/** The backend of the tab's project (or the one given). */
export function backendOf(project: Project | null = tabProject.value): Backend {
  if (!project) throw new Error("This tab has no project: make one (File > New Project) or open one.");
  if (project.backend === "program") return serverBackend(project, askProgram);
  if (project.backend) return browserBackend(project);
  if (!local) throw new Error(NO_SERVER);
  return serverBackend(project);
}

/** Whether the tab's project is held by the browser (the published studio), which knows no real path. */
export const inBrowser = (project: Project | null = tabProject.value) => project?.backend === "folder" || project?.backend === "private";

/** A reference with its frame filled in (a sequence's `####`), and why it can't be read in this tab, if it can't. */
export function resolve(text: string, frame?: number): { ref: Reference; problem?: string } | null {
  const ref = referenceOf(frame === undefined ? text : framePath(text.trim(), frame));
  if (!ref) return null;
  // The scene's own folders come first, and those above them: a path may climb there
  if (diskScene.value) return { ref };
  if (ref.kind === "project") {
    const climbs = projectPathProblem(ref.path);
    if (climbs) return { ref, problem: climbs };
    if (!tabProject.value) return { ref, problem: `${ref.path} is a path in a project, and this tab has none: File > Open Project (or New Project), or type the file's full path` };
  }
  return { ref };
}

/** Where a reference leads from the scene open from the disk; null with none open, for a file held in the scene, and where the tab's project is to be asked next. */
async function onDisk(ref: Reference): Promise<DiskFile | null> {
  const file = ref.kind === "embedded" ? null : await diskFile(ref.path);
  return file?.path || !tabProject.value ? file : null;
}

/** Where a reference's file is on this computer, for a renderer outside the page: null for an embedded one, or with no project. */
export function realPathOf(text: string, frame?: number): string | null {
  const at = resolve(text, frame);
  if (!at || at.problem) return null;
  const disk = at.ref.kind === "embedded" ? undefined : diskFileNow(at.ref.path)?.path;
  if (disk) return disk;
  if (at.ref.kind === "outside") return at.ref.path;
  // The browser knows no real path: a project's file by its path in the project, which a renderer run in its folder reads.
  if (at.ref.kind === "project") return inBrowser() ? at.ref.path : tabProject.value ? `${tabProject.value.root}/${at.ref.path}` : null;
  return null;
}

/** A URL the page can fetch the file from: the local server's for a project file, an object URL for an embedded one. */
const embeddedUrls = new Map<string, string>();
export function urlOf(text: string, frame?: number): string | null {
  const at = resolve(text, frame);
  if (!at || at.problem) return null;
  if (at.ref.kind === "project") return local && tabProject.value && !tabProject.value.backend ? `/@project/file?${query(tabProject.value!, { path: at.ref.path })}` : null;
  if (at.ref.kind === "embedded") {
    const asset = assetOf(at.ref.key);
    if (!asset) return null;
    let url = embeddedUrls.get(at.ref.key);
    if (!url) embeddedUrls.set(at.ref.key, (url = URL.createObjectURL(new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: asset.type }))));
    return url;
  }
  return null;
}

/** A file's bytes, whole or `range` [start, end) of them. */
export async function bytesOf(text: string, options: { frame?: number; range?: [number, number] } = {}): Promise<Uint8Array> {
  const at = resolve(text, options.frame);
  if (!at) throw new Error("No file is named.");
  if (at.problem) throw new Error(at.problem);
  const { range } = options;
  if (at.ref.kind === "embedded") {
    const asset = assetOf(at.ref.key);
    if (!asset) throw new Error(`The scene holds no file ${at.ref.key.slice(0, 12)}….`);
    return range ? asset.bytes.slice(range[0], range[1]) : asset.bytes;
  }
  const disk = await onDisk(at.ref);
  if (disk?.path) return new Uint8Array(await (await readDisk(disk, range)).arrayBuffer());
  if (disk) throw new Error(`${at.ref.path}: ${disk.missing}`);
  if (at.ref.kind === "outside") {
    const inProject = tabProject.value && !inBrowser() && insideProject(at.ref.path, tabProject.value.root);
    if (!inProject) throw new Error(local ? `${at.ref.path} is outside the project: the local server reads files inside a project only. Copy it into the project's assets/ and name it by its path there.` : `${at.ref.path}: ${NO_PATHS}.`);
    return bytesOf(inProject, { range: options.range });
  }
  try {
    return await backendOf().read(at.ref.path, range);
  } catch (error) {
    // The browser's own message names the path; the local server's says only what was wrong.
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.includes(at.ref.path) ? message : `${at.ref.path}: ${message}`);
  }
}

/**
 * An OpenVDB file's header (where its grids are; no values): read by the local server from the whole file, which stays out
 * of the page; in the browser, from parts of the file. A frame's path, # filled already.
 */
export async function volumeHeaderOf(text: string): Promise<{ header: VdbHeader } | { error: string }> {
  const at = resolve(text);
  if (!at) return { error: "no file is named" };
  if (at.problem) return { error: at.problem };
  if (at.ref.kind === "embedded") return { error: "a volume is read from a file on this computer, not one held in the scene" };
  const disk = await onDisk(at.ref);
  if (disk && !disk.path) return { error: `no such file (${disk.missing})` };
  if (disk)
    try {
      return { header: (await (await readDisk(disk, undefined, "header")).json()) as VdbHeader };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  if (at.ref.kind === "project" && tabProject.value!.backend) {
    try {
      return { header: await backendOf().header(at.ref.path) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (!local) return { error: at.ref.kind === "outside" ? NO_PATHS : NO_SERVER };
  const url = at.ref.kind === "project" ? `/@project/header?${query(tabProject.value!, { path: at.ref.path })}` : `/@volumes/header?path=${encodeURIComponent(at.ref.path)}`;
  try {
    const answer = await fetch(url);
    const body = (await answer.json().catch(() => null)) as (VdbHeader & { error?: string }) | null;
    if (!answer.ok || !body || body.error) return { error: body?.error ?? `the local server answered ${answer.status}` };
    return { header: body };
  } catch (error) {
    return { error: `the local server couldn't be reached (${String(error)})` };
  }
}

/** A key for what a reference reads now: the same text in another project is another file. */
export const readKey = (text: string) => {
  const ref = referenceOf(text);
  if (diskScene.value) return `${diskKey()}|${tabProject.value?.root ?? ""}|${text.trim()}`;
  return ref?.kind === "project" ? `${tabProject.value?.root ?? ""}|${ref.path}` : text.trim();
};

/**
 * Writes a file at its path in the tab's project, making its folders; answers its real path (its path in the project
 * where the browser holds it). A Blob (a file the person picked) is streamed, never read whole into the page.
 */
export async function writeProjectFile(path: string, bytes: Uint8Array | Blob | string): Promise<string> {
  if (!tabProject.value) throw new Error("This tab has no project.");
  const climbs = projectPathProblem(path);
  if (climbs) throw new Error(climbs);
  return backendOf().write(path, bytes);
}

/** Removes a folder or file the project's exports/ holds (only there: a person's scenes and assets are never removed). */
export async function removeProjectExport(path: string): Promise<void> {
  if (!tabProject.value) throw new Error("This tab has no project.");
  const parts = path.split("/").filter(Boolean);
  if (parts[0] !== "exports" || parts.length < 2 || projectPathProblem(path)) throw new Error("only a folder or file under exports/ can be removed here");
  await backendOf().remove(path);
}

/** What a folder of the tab's project holds ("" for its root); `deep` lists everything under it. */
export async function listProject(dir = "", deep = false): Promise<ProjectEntry[]> {
  return backendOf().list(dir, deep);
}

/** How a reference reaches its file, said for the person: in the project, a full path outside it, or held in the scene. */
export function whereIs(text: string): string | null {
  const ref = referenceOf(text);
  if (!ref) return null;
  const project = tabProject.value;
  if (ref.kind === "embedded") return "Held in the scene.";
  const disk = diskFileNow(ref.path)?.path;
  if (disk) return `On this computer: ${disk}`;
  if (ref.kind === "project") return project ? `In the project: ${inBrowser() ? ref.path : `${project.root}/${ref.path}`}` : null;
  if (inBrowser()) return `Outside the project: ${NO_PATHS}.`;
  const inside = project && insideProject(ref.path, project.root);
  if (inside) return `A full path, inside this project: ${inside} would keep it with the project when it moves.`;
  return project ? "Outside the project: a full path, which doesn't move with the project." : "A full path on this computer.";
}

/** Where a file field's file is and whether it is there; a sequence's frames found. */
export interface FileStatus {
  where: "project" | "outside" | "embedded" | "disk";
  /** Where on this computer it was found, for a scene open from the disk. */
  path?: string;
  /** Whether it is there: null when it can't be told from here (a full path outside the project, not a volume). */
  found: boolean | null;
  /** A sequence's (a path with #) frames found in its folder. */
  frames?: { first: number; last: number; count: number; missing: number };
  /** Why it can't be read, if it can't (no project, a path climbing out). */
  problem?: string;
}

/** A name with a run of # as a pattern for its frames' names: `steam.####.vdb` matches steam.0224.vdb, frame 224. */
function framesPattern(name: string): RegExp | null {
  const end = name.lastIndexOf("#") + 1;
  if (!end) return null;
  let start = end;
  while (start > 0 && name[start - 1] === "#") start--;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${esc(name.slice(0, start))}(-?\\d{${end - start},})${esc(name.slice(end))}$`, "i");
}

/**
 * Where a reference's file is and whether it is there, for a file field: in the project (looked for in its folder, a
 * sequence's frames counted), outside it (a volume's header read at `frame` says whether it is there; any other file
 * can't be told from here), or held in the scene.
 */
export async function fileStatus(text: string, frame?: number): Promise<FileStatus | null> {
  const ref = referenceOf(text);
  if (!ref) return null;
  if (ref.kind === "embedded") return { where: "embedded", found: !!assetOf(ref.key) };
  const disk = await onDisk(ref);
  if (disk?.frames) return { where: "disk", found: true, path: disk.path, frames: { ...disk.frames, missing: disk.frames.last - disk.frames.first + 1 - disk.frames.count } };
  if (disk) return { where: "disk", found: !!disk.path, path: disk.path, ...(!disk.path && { problem: `it wasn't found (${disk.missing}): File > Locate Files finds it` }) };
  if (ref.kind === "outside") {
    const inside = tabProject.value && !inBrowser() && insideProject(ref.path, tabProject.value.root);
    if (inside) return fileStatus(inside, frame);
    if (!local) return { where: "outside", found: null, problem: NO_PATHS };
    if (!/\.vdb$/i.test(ref.path)) return { where: "outside", found: null };
    const read = await volumeHeaderOf(framePath(ref.path, frame ?? 0));
    return { where: "outside", found: "header" in read ? true : /no such file/.test(read.error) ? false : null, ...("error" in read && !/no such file/.test(read.error) && { problem: read.error }) };
  }
  const at = resolve(text);
  if (at?.problem) return { where: "project", found: null, problem: at.problem };
  const slash = ref.path.lastIndexOf("/");
  const dir = ref.path.slice(0, slash + 1);
  const name = ref.path.slice(slash + 1);
  let entries: ProjectEntry[];
  try {
    entries = await listProject(dir);
  } catch {
    return { where: "project", found: false };
  }
  const names = entries.filter((e) => e.kind === "file").map((e) => e.path.slice(dir.length));
  const pattern = framesPattern(name);
  if (!pattern) return { where: "project", found: names.some((n) => n.toLowerCase() === name.toLowerCase()) };
  const frames = names.flatMap((n) => {
    const m = pattern.exec(n);
    return m ? [Number(m[1])] : [];
  });
  if (!frames.length) return { where: "project", found: false };
  frames.sort((a, b) => a - b);
  const first = frames[0]!;
  const last = frames.at(-1)!;
  return { where: "project", found: true, frames: { first, last, count: frames.length, missing: last - first + 1 - new Set(frames).size } };
}

/** A folder on this computer, as the folder browser lists it: its name, full path, and whether it holds a project. */
export interface FolderEntry {
  name: string;
  path: string;
  project: boolean;
}

/**
 * The folders in a folder anywhere on this computer (names only), for choosing a project's folder; with no path, where to
 * start (home and the drives). The local server answers this computer's own pages only.
 */
export async function listFolders(path?: string): Promise<{ path: string | null; parent: string | null; project: boolean; folders: FolderEntry[] }> {
  if (!local) throw new Error(NO_SERVER);
  const answer = await fetch(`/@folders${path ? `?${new URLSearchParams({ path })}` : ""}`);
  if (!answer.ok) throw new Error(await errorOf(answer));
  return (await answer.json()) as { path: string | null; parent: string | null; project: boolean; folders: FolderEntry[] };
}
