// Projects in the published studio, which has no local server: the browser holds the project's folder itself.
// - Chrome and Edge: a real folder the person picks (File System Access). Its handle is kept in IndexedDB, the only place
//   a handle can be kept, so a reload or a new visit opens it again; the browser asks once for permission then, on a click.
// - Firefox and Safari, which have no folder access: a folder in the browser's private storage (the Origin Private File
//   System, `projects/<name>/`), persistent once the browser grants it, read and written as a folder is. Files come in
//   by the browser's file picker (projectFiles.ts) and the project goes out as a zip.
// Both are a FileSystemDirectoryHandle, so one backend serves them (browserBackend); the resolver (resolver.ts) hides
// which. A project made here is laid out as the local server lays one out (projectsPlugin.ts): project.json, the places,
// and an AGENTS.md, never written over a file already there.
//
// A browser project's root is not a path: `folder:<id>` for a picked folder (its id in IndexedDB), `private:<name>` for
// one in private storage. Its files are named by their path in it, as in any project.
import type { VdbHeader } from "@open-formats/vdb";

import agentsTemplate from "./project-agents-browser.md?raw";
import type { Backend, ProjectEntry } from "./resolver.ts";
import type { Project } from "./state.ts";

export const PROJECT_FORMAT = "3js-studio-project";
export const PROJECT_VERSION = 1;
const PLACES = { scenes: "scenes", assets: "assets", renders: "renders", exports: "exports" } as const;
/** Where private storage keeps its projects. */
const PRIVATE_FOLDER = "projects";

type Access = { mode: "readwrite" };
type Directory = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
  queryPermission?(options: Access): Promise<PermissionState>;
  requestPermission?(options: Access): Promise<PermissionState>;
};
const picker = (globalThis as { showDirectoryPicker?: (options: { id: string } & Access) => Promise<Directory> }).showDirectoryPicker;

/** Whether this browser lets the page work in a folder the person picks (Chrome, Edge); else private storage. */
export const canPickFolder = () => typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
export const isBrowserRoot = (root: string) => root.startsWith("folder:") || root.startsWith("private:");

/** The folders of the projects open in this page, by root. */
const open = new Map<string, Directory>();

interface ProjectFile {
  format: string;
  version: number;
  name: string;
  places: Record<string, string>;
}

/** Thrown when a picked folder's project needs the browser's permission again, which only a click can ask for. */
export class NeedsPermission extends Error {
  constructor(
    readonly root: string,
    readonly projectName: string,
  ) {
    super(`The browser needs your permission to open the folder ${projectName} again: click Reopen ${projectName} (top bar), or open it with File > Open Project.`);
  }
}

// ── Paths in a project.

/** A path's steps; never above the root. */
function steps(path: string): string[] {
  const parts = path.replaceAll("\\", "/").split("/").filter((s) => s && s !== ".");
  if (parts.includes("..")) throw new Error(`${path} climbs out of the project: a project path stays inside it`);
  return parts;
}

const named = (error: unknown) => (error instanceof DOMException ? error.name : "");

async function folderAt(root: Directory, parts: string[], create = false): Promise<Directory> {
  let at = root;
  for (const part of parts) at = (await at.getDirectoryHandle(part, { create })) as Directory;
  return at;
}

async function fileAt(root: Directory, path: string, create = false): Promise<FileSystemFileHandle> {
  const parts = steps(path);
  const name = parts.pop();
  if (!name) throw new Error("say which file: path");
  try {
    return await (await folderAt(root, parts, create)).getFileHandle(name, { create });
  } catch (error) {
    if (named(error) === "NotFoundError" || named(error) === "TypeMismatchError") throw new Error(`there is no such file: ${path} in the project`);
    throw error;
  }
}

async function has(dir: Directory, name: string): Promise<"file" | "directory" | null> {
  try {
    await dir.getFileHandle(name);
    return "file";
  } catch (error) {
    if (named(error) !== "TypeMismatchError") return null;
    return "directory";
  }
}

async function writeIn(root: Directory, path: string, data: Uint8Array | Blob | string): Promise<number> {
  const handle = await fileAt(root, path, true);
  const writable = await handle.createWritable();
  try {
    if (data instanceof Blob) {
      // Streamed from the file the person picked: a volume frame of 90 MB never sits whole in the page.
      await data.stream().pipeTo(writable);
      return data.size;
    }
    await writable.write(typeof data === "string" ? data : (data as Uint8Array<ArrayBuffer>));
    await writable.close();
    return typeof data === "string" ? new TextEncoder().encode(data).length : data.length;
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
}

/** What a folder holds, folders first; deep walks into each (not into a dot folder), at most 5,000 entries. */
async function listIn(dir: Directory, under: string, deep: boolean, out: ProjectEntry[] = []): Promise<ProjectEntry[]> {
  const entries: (FileSystemDirectoryHandle | FileSystemFileHandle)[] = [];
  for await (const entry of dir.values()) entries.push(entry);
  entries.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= 5000) break;
    const path = `${under}${entry.name}`;
    if (entry.kind === "directory") {
      out.push({ path: `${path}/`, kind: "folder" });
      if (deep && !entry.name.startsWith(".")) await listIn(entry as Directory, `${path}/`, deep, out);
    } else {
      const file = await (entry as FileSystemFileHandle).getFile();
      out.push({ path, kind: "file", size: file.size, modified: new Date(file.lastModified).toISOString() });
    }
  }
  return out;
}

// OpenVDB headers, read from parts of the file (@open-formats/vdb readVdbHeaderFrom): a grid's descriptor and transform,
// its tree skipped, so a 90 MB frame is read a few 64 KB slices at a time. Kept by root, path, size and time.
const headers = new Map<string, VdbHeader>();
let vdb: Promise<typeof import("@open-formats/vdb")> | null = null;
async function headerIn(root: string, dir: Directory, path: string): Promise<VdbHeader> {
  if (!/\.vdb$/i.test(path)) throw new Error(`${path || "no path"} isn't an OpenVDB file (.vdb)`);
  const file = await (await fileAt(dir, path)).getFile();
  const key = `${root}|${path}|${file.size}|${file.lastModified}`;
  const held = headers.get(key);
  if (held) return held;
  vdb ??= import("@open-formats/vdb").then(async (m) => (await m.loadVdb(), m));
  const { readVdbHeaderFrom } = await vdb;
  try {
    const header = await readVdbHeaderFrom(async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()), file.size);
    headers.set(key, header);
    return header;
  } catch (error) {
    throw new Error(`it couldn't be read as OpenVDB: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The backend for a project the browser holds: its folder, picked or in private storage. */
export function browserBackend(project: Project): Backend {
  const dir = () => {
    const at = open.get(project.root);
    if (!at) throw new Error(`The project ${project.name} isn't open in this page: open it again (File > Open Project).`);
    return at;
  };
  return {
    async list(path, deep) {
      const under = path && !path.endsWith("/") ? `${path}/` : path;
      let at: Directory;
      try {
        at = await folderAt(dir(), steps(under));
      } catch (error) {
        if (named(error) === "NotFoundError" || named(error) === "TypeMismatchError") throw new Error(`${under || "the project"} isn't a folder there`);
        throw error;
      }
      return listIn(at, under, deep);
    },
    async blob(path) {
      return (await fileAt(dir(), path)).getFile();
    },
    async read(path, range) {
      const file = await (await fileAt(dir(), path)).getFile();
      // A part is sliced from the file; the whole file is one copy, the renderer's.
      return new Uint8Array(await (range ? file.slice(range[0], range[1]) : file).arrayBuffer());
    },
    async write(path, data) {
      await writeIn(dir(), path, data);
      return path;
    },
    async remove(path) {
      const parts = steps(path);
      const name = parts.pop();
      if (!name) throw new Error("say what to remove");
      try {
        await (await folderAt(dir(), parts)).removeEntry(name, { recursive: true });
      } catch (error) {
        if (named(error) !== "NotFoundError") throw error;
      }
    },
    header: (path) => headerIn(project.root, dir(), path),
  };
}

// ── Making and opening.

function readProjectText(text: string, fallbackName: string): ProjectFile {
  let p: Partial<ProjectFile>;
  try {
    p = JSON.parse(text) as Partial<ProjectFile>;
  } catch (error) {
    throw new Error(`its project.json can't be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (p.format !== PROJECT_FORMAT) throw new Error(`its project.json isn't a 3js Studio project's (its format is ${JSON.stringify(p.format)})`);
  if (typeof p.version !== "number" || p.version > PROJECT_VERSION) throw new Error(`its project.json is version ${String(p.version)}; this studio reads up to ${PROJECT_VERSION}`);
  return { format: p.format, version: p.version, name: typeof p.name === "string" && p.name ? p.name : fallbackName, places: { ...PLACES, ...(p.places ?? {}) } };
}

async function readProject(dir: Directory, label: string): Promise<ProjectFile> {
  if ((await has(dir, "project.json")) !== "file") throw new Error(`${label} has no project.json: make a project there, or open the folder that holds one`);
  return readProjectText(await (await (await dir.getFileHandle("project.json")).getFile()).text(), dir.name);
}

const describe = (root: string, backend: "folder" | "private", p: ProjectFile): Project => ({
  root,
  name: p.name,
  format: p.format,
  version: p.version,
  places: p.places,
  folders: Object.fromEntries(Object.entries(p.places).map(([k, v]) => [k, `${root}/${v.replace(/\/+$/, "")}`])),
  backend,
});

/** Lays a project out in a folder: project.json, the places, AGENTS.md; nothing there written over. */
async function layOut(dir: Directory, name: string): Promise<{ file: ProjectFile; made: string[]; kept: string[] }> {
  if (await has(dir, "project.json")) throw new Error(`${dir.name} is a project already: open it`);
  const made: string[] = [];
  const kept: string[] = [];
  for (const place of Object.values(PLACES)) {
    if (await has(dir, place)) kept.push(`${place}/`);
    else {
      await dir.getDirectoryHandle(place, { create: true });
      made.push(`${place}/`);
    }
  }
  const file: ProjectFile = { format: PROJECT_FORMAT, version: PROJECT_VERSION, name, places: { ...PLACES } };
  await writeIn(dir, "project.json", `${JSON.stringify(file, null, 2)}\n`);
  made.unshift("project.json");
  if (await has(dir, "AGENTS.md")) kept.push("AGENTS.md");
  else {
    await writeIn(dir, "AGENTS.md", agentsTemplate.replaceAll("{{name}}", name));
    made.push("AGENTS.md");
  }
  return { file, made, kept };
}

// The folders picked, kept between visits: IndexedDB, by an id of their own.
const DB = "3js-studio-projects";
interface KeptFolder {
  id: string;
  name: string;
  handle: Directory;
  at: string;
}
function folderStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB, 1);
    } catch {
      return resolve(undefined);
    }
    request.onupgradeneeded = () => request.result.createObjectStore("folders", { keyPath: "id" });
    request.onerror = () => resolve(undefined);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const r = run(db.transaction("folders", mode).objectStore("folders"));
        r.onsuccess = () => (resolve(r.result), db.close());
        r.onerror = () => (resolve(undefined), db.close());
      } catch {
        resolve(undefined);
        db.close();
      }
    };
  });
}
const keptFolders = async () => ((await folderStore("readonly", (s) => s.getAll())) ?? []) as KeptFolder[];

/** Keeps a picked folder (once: the same folder picked again keeps its id) and answers its root. */
async function keepFolder(handle: Directory, name: string): Promise<string> {
  let id: string | null = null;
  for (const kept of await keptFolders()) if (await kept.handle.isSameEntry(handle).catch(() => false)) id = kept.id;
  id ??= crypto.randomUUID().slice(0, 12);
  await folderStore("readwrite", (s) => s.put({ id, name, handle, at: new Date().toISOString() } satisfies KeptFolder));
  return `folder:${id}`;
}

async function permitted(handle: Directory, ask: boolean): Promise<boolean> {
  const state = (await handle.queryPermission?.({ mode: "readwrite" })) ?? "granted";
  if (state === "granted") return true;
  if (!ask) return false;
  return (await handle.requestPermission?.({ mode: "readwrite" }).catch(() => "denied")) === "granted";
}

async function privateFolder(create: boolean): Promise<Directory | null> {
  try {
    return (await (await navigator.storage.getDirectory()).getDirectoryHandle(PRIVATE_FOLDER, { create })) as Directory;
  } catch {
    return null;
  }
}

/** A project's name as private storage's folder name: no slashes, not `.` or `..`. */
function privateName(name: string): string {
  const folder = name.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/^\.+$/, "");
  if (!folder) throw new Error("Give the project a name.");
  return folder;
}

/**
 * The person picks a folder (Chrome, Edge): `make` lays a project out in it (made with `name`, the folder's by default),
 * else it must hold one. Answers null when the picker is cancelled.
 */
export async function pickFolderProject(make: boolean, name?: string): Promise<{ project: Project; made: string[]; kept: string[] } | null> {
  if (!picker) throw new Error("This browser can't open a folder on this computer: the project lives in its private storage instead.");
  let handle: Directory;
  try {
    handle = await picker({ id: "3js-studio-project", mode: "readwrite" });
  } catch (error) {
    if (named(error) === "AbortError") return null;
    throw error;
  }
  if (!(await permitted(handle, true))) throw new Error(`The browser didn't allow writing to ${handle.name}.`);
  if (make) {
    const laid = await layOut(handle, name?.trim() || handle.name);
    const root = await keepFolder(handle, laid.file.name);
    open.set(root, handle);
    return { project: describe(root, "folder", laid.file), made: laid.made, kept: laid.kept };
  }
  const file = await readProject(handle, handle.name);
  const root = await keepFolder(handle, file.name);
  open.set(root, handle);
  return { project: describe(root, "folder", file), made: [], kept: [] };
}

/** Makes a project in the browser's private storage (Firefox, Safari; any browser, by an agent's project_new). */
export async function makePrivateProject(name: string): Promise<{ project: Project; made: string[]; kept: string[] }> {
  const folder = privateName(name);
  const projects = await privateFolder(true);
  if (!projects) throw new Error("This browser gives the page no private storage (a private window, or site data blocked): a project can't be kept here.");
  if (await has(projects, folder)) {
    const there = (await projects.getDirectoryHandle(folder)) as Directory;
    if (await has(there, "project.json")) throw new Error(`There is a project ${folder} in this browser already: open it`);
  }
  const dir = (await projects.getDirectoryHandle(folder, { create: true })) as Directory;
  // Kept until the person clears it, not dropped when the disk runs low. Firefox asks the person, and its answer can
  // come much later (or never): asked, not waited for.
  void navigator.storage.persist?.().catch(() => false);
  const laid = await layOut(dir, name.trim());
  const root = `private:${folder}`;
  open.set(root, dir);
  return { project: describe(root, "private", laid.file), made: laid.made, kept: laid.kept };
}

/**
 * Opens a browser project by its root (`folder:<id>`, `private:<name>`), a bare name for one in private storage, or a kept
 * folder's name. A picked folder whose permission has lapsed throws NeedsPermission unless `ask` (a click) may ask for it.
 */
export async function openBrowserProject(root: string, ask = false): Promise<Project> {
  if (root.startsWith("folder:")) {
    const kept = (await keptFolders()).find((k) => `folder:${k.id}` === root);
    if (!kept) throw new Error(`This browser keeps no project folder ${root.slice(7)}: choose it again with File > Open Project.`);
    if (!(await permitted(kept.handle, ask))) {
      if (ask) throw new Error(`The browser didn't allow opening ${kept.name}.`);
      throw new NeedsPermission(root, kept.name);
    }
    const file = await readProject(kept.handle, kept.handle.name);
    open.set(root, kept.handle);
    return describe(root, "folder", file);
  }
  const name = root.startsWith("private:") ? root.slice(8) : root;
  const projects = await privateFolder(false);
  const dir = projects && (await has(projects, name)) === "directory" ? ((await projects.getDirectoryHandle(name)) as Directory) : null;
  if (!dir) {
    const folder = (await keptFolders()).find((k) => k.name === root);
    if (folder) return openBrowserProject(`folder:${folder.id}`, ask);
    throw new Error(`This browser holds no project ${name}.`);
  }
  const file = await readProject(dir, name);
  open.set(`private:${name}`, dir);
  return describe(`private:${name}`, "private", file);
}

/** The projects this browser knows: the folders picked before, and those in its private storage. */
export async function browserProjects(): Promise<{ root: string; name: string; there: boolean; backend: "folder" | "private" }[]> {
  const out: { root: string; name: string; there: boolean; backend: "folder" | "private"; at: string }[] = [];
  for (const k of await keptFolders()) out.push({ root: `folder:${k.id}`, name: k.name, there: true, backend: "folder", at: k.at });
  const projects = await privateFolder(false);
  if (projects)
    for await (const entry of projects.values()) {
      if (entry.kind !== "directory") continue;
      const there = (await has(entry as Directory, "project.json")) === "file";
      const at = there ? new Date((await (await (entry as Directory).getFileHandle("project.json")).getFile()).lastModified).toISOString() : "";
      out.push({ root: `private:${entry.name}`, name: entry.name, there, backend: "private", at });
    }
  return out.sort((a, b) => b.at.localeCompare(a.at)).map(({ at: _at, ...p }) => p);
}

/** Removes a picked folder from those kept (the folder itself stays as it is). */
export async function forgetFolder(root: string): Promise<void> {
  if (root.startsWith("folder:")) await folderStore("readwrite", (s) => s.delete(root.slice(7)));
}

/** How much the browser lets the page keep, and how much it keeps now (bytes), with whether it is kept for good. */
export async function storageRoom(): Promise<{ usage: number; quota: number; persisted: boolean } | null> {
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usage, quota, persisted: (await navigator.storage.persisted?.()) ?? false };
  } catch {
    return null;
  }
}

/** Where a project is, said for the person. */
export function whereProjectIs(project: Project): string {
  if (project.backend === "folder") return "a folder on this computer";
  if (project.backend === "private") return "this browser's private storage";
  return project.root;
}
