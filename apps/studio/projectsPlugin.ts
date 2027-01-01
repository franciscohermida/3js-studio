// Projects on this computer, served to the page by the local server (the dev server today, a desktop build later): a
// project is a folder with a project.json at its root and set places in it (scenes/, assets/, renders/, exports/), and
// every file a scene links is named by its path relative to that root. The page names its project by the root's full
// path in each request, so two tabs each work in their own project with nothing shared here.
//
// Only inside a root this machine has registered: making or opening a project registers its root, kept in
// projects.local.json beside this file (git ignores it; each machine its own), and every other route refuses a root not
// listed there and a path that leaves it (`..`, a full path, or a link pointing out). From this machine's own pages only.
//
//   POST /@project/make   { root, name? }  makes the folder a project (its project.json, places and AGENTS.md), never
//                                          writing over a file there; answers the project
//   POST /@project/open   { root }         a folder holding a project.json; answers the project
//   GET  /@project/info?root=              the project, if its root is registered and it is still there
//   GET  /@project/roots                   the registered roots, newest first
//   GET  /@project/list?root=&dir=&deep=1  what a folder holds: files and folders, with sizes and times
//   GET  /@project/file?root=&path=        a file, whole or a byte range (Range: bytes=a-b)
//   PUT  /@project/file?root=&path=        writes a file, making its folders
//   DELETE /@project/file?root=&path=      removes a folder or file under exports/ (an export that has been used), one of
//                                          autosave's copies in autoback/, by its name, or a frame file a Mist Simulator
//                                          wrote, by its name; nothing else
//   GET  /@project/header?root=&path=      an OpenVDB file's header, as /@volumes/header reads one
//
// And, for a volume linked outside any project by its full path: GET /@volumes/header?path=<full path>[&frame=N].
//
// Choosing a project's folder (File > New Project and Open Project's Browse): GET /@folders?path=<full path> lists the
// folders in a folder anywhere on this computer, by name, each marked when it holds a project.json; with no path, where
// to start (home, and the drives on Windows or / elsewhere). Folder names only: no file is listed or read, and nothing is
// registered until a project is made or opened there. Only for this computer's own pages (isLocalRequest: a loopback
// connection, a localhost Host and Origin, no proxy's headers), never a tab reached through a tunnel or from another device.
//
// A local program, where there is one (src/lib/program/), answers the /@project routes too, by the same rules: the two change together.
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";

import { isLocalRequest } from "@boxofapps/page-mcp/vite";
// For a plugin's local-server side (plugins/<name>/server.ts), which has no packages of its own.
export { isLocalRequest };
import type { Plugin } from "vite-plus";

import { isBackPath } from "./src/lib/autobackFiles.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);
const openFormats = real(fileURLToPath(new URL("../../vendor/open-formats", import.meta.url)));
/** This machine's registered roots. */
const ROOTS_FILE = join(here, "projects.local.json");
/** The AGENTS.md a new project gets. */
const AGENTS_TEMPLATE = join(here, "src/lib/project/project-agents.md");

export const PROJECT_FORMAT = "3js-studio-project";
export const PROJECT_VERSION = 1;
const PLACES = { scenes: "scenes", assets: "assets", renders: "renders", exports: "exports" } as const;

interface ProjectFile {
  format: string;
  version: number;
  name: string;
  places: Record<string, string>;
}

/** A root as it is kept and compared: full, forward slashes, no slash at the end. */
const norm = (path: string) => resolve(path).replaceAll("\\", "/").replace(/\/+$/, "") || "/";
/** The same root, whatever its letter case where the file system ignores it. */
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

interface Registered {
  root: string;
  name: string;
  at: string;
}
function registered(): Registered[] {
  try {
    const list = (JSON.parse(readFileSync(ROOTS_FILE, "utf8")) as { roots?: Registered[] }).roots;
    return Array.isArray(list) ? list.filter((r) => typeof r?.root === "string") : [];
  } catch {
    return [];
  }
}
function register(root: string, name: string): void {
  const rest = registered().filter((r) => !same(r.root, root));
  writeFileSync(ROOTS_FILE, `${JSON.stringify({ note: "This machine's 3js Studio projects: the roots the local server reads and writes under (apps/studio/projectsPlugin.ts).", roots: [{ root, name, at: new Date().toISOString() }, ...rest] }, null, 2)}\n`);
}
/** The registered root a request names, by its kept spelling; null if it isn't one. (A plugin's local-server side uses it too.) */
export function rootOf(given: string | null): string | null {
  if (!given || !isAbsolute(given)) return null;
  const root = norm(given);
  return registered().find((r) => same(r.root, root))?.root ?? null;
}

/** Whether `full` is `root` or inside it, by path alone. */
function within(root: string, full: string): boolean {
  const rel = relative(root, full);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Where a folder of the project really is, as a path in the project's own real folder. The letter case a person made it in is the disk's, where it ignores it. */
const placeOf = (root: string, dir: string) => relative(real(resolve(root)), real(dir)).replaceAll("\\", "/").toLowerCase();

/**
 * Whether a full path is something in the project's exports/ (not the folder itself), and so may be removed. Asked of where the
 * path ends up, not of how it is written: "exports/../scenes" begins with exports too, and a link in there can lead out, or be
 * exports/ itself.
 */
export function isExported(root: string, full: string): boolean {
  const exports = resolve(root, PLACES.exports);
  if (existsSync(exports) && placeOf(root, exports) !== PLACES.exports) return false;
  return resolve(full) !== exports && within(exports, resolve(full)) && within(real(exports), real(dirname(resolve(full))));
}

/** Whether a full path is one of autosave's own files, by its name: in the project's autoback/ itself, no link on the way nor at the end. */
export function isBack(root: string, full: string): boolean {
  const path = relative(resolve(root), resolve(full)).replaceAll("\\", "/");
  if (!isBackPath(path) || placeOf(root, dirname(resolve(full))) !== dirname(path).toLowerCase()) return false;
  return !existsSync(full) || lstatSync(full).isFile();
}

/** A frame as a Mist Simulator names it (plugins/mist/studio/runs.ts; -5 is `00-5`), in its own folder: the only files of assets/ that may be removed. */
const MIST_FRAME = /^assets\/mist\/[\w .-]+\/steam\.(?=[^.]{4})0*-?\d+\.vdb$/;

/** Whether a full path is a Mist Simulator's frame file, by its name: in a simulator's own folder, no link on the way nor at the end. */
export function isMistFrame(root: string, full: string): boolean {
  const path = relative(resolve(root), resolve(full)).replaceAll("\\", "/");
  if (!MIST_FRAME.test(path) || placeOf(root, dirname(resolve(full))) !== dirname(path).toLowerCase()) return false;
  return !existsSync(full) || lstatSync(full).isFile();
}

/**
 * A path inside a root, as a full path; or why it isn't one. The nearest part of it that exists is followed through any
 * link, which must still land inside the root's own real folder.
 */
export function insideRoot(root: string, path: string): { full: string } | { error: string } {
  if (path.includes("\0")) return { error: "a path can't hold a NUL" };
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path)) return { error: `${path} is a full path: name a file by its path inside the project` };
  // On Windows a colon names a second stream of a file, which no listing shows.
  if (process.platform === "win32" && path.includes(":")) return { error: `${path} holds a colon, which a file's name can't` };
  const full = resolve(root, path);
  if (!within(resolve(root), full)) return { error: `${path} leaves the project` };
  let probe = full;
  while (!lstatSync(probe, { throwIfNoEntry: false }) && dirname(probe) !== probe) probe = dirname(probe);
  // A link to nowhere is there and can't be followed: it may lead anywhere once something is written through it.
  if (!existsSync(probe) || !within(real(resolve(root)), real(probe))) return { error: `${path} leads out of the project through a link` };
  return { full };
}

function readProject(root: string): ProjectFile | string {
  const file = join(root, "project.json");
  if (!existsSync(file)) return `${root} has no project.json: make a project there, or open the folder that holds one`;
  try {
    const p = JSON.parse(readFileSync(file, "utf8")) as Partial<ProjectFile>;
    if (p.format !== PROJECT_FORMAT) return `${file} isn't a 3js Studio project's (its format is ${JSON.stringify(p.format)})`;
    if (typeof p.version !== "number" || p.version > PROJECT_VERSION) return `${file} is version ${String(p.version)}; this studio reads up to ${PROJECT_VERSION}`;
    return { format: p.format, version: p.version, name: typeof p.name === "string" && p.name ? p.name : basename(root), places: { ...PLACES, ...(p.places ?? {}) } };
  } catch (error) {
    return `${file} can't be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** What the page is told of a project: its root, name and places, each place's full path too. */
const describe = (root: string, p: ProjectFile) => ({ root, name: p.name, format: p.format, version: p.version, places: p.places, folders: Object.fromEntries(Object.entries(p.places).map(([k, v]) => [k, norm(join(root, v))])) });

function makeProject(given: string, name?: string): { project: ReturnType<typeof describe>; made: string[]; kept: string[] } | { status: number; error: string } {
  if (!given || !isAbsolute(given)) return { status: 400, error: `${given || "no path"} isn't a full path: a project is made at a folder's full path` };
  const root = norm(given);
  if (dirname(root) === root || /^[A-Za-z]:\/?$/.test(root)) return { status: 400, error: `${root} is a drive's root: make the project in a folder of its own` };
  if (existsSync(root) && !statSync(root).isDirectory()) return { status: 400, error: `${root} is a file` };
  if (existsSync(join(root, "project.json"))) return { status: 409, error: `${root} is a project already: open it` };
  const title = (name ?? "").trim() || basename(root);
  const made: string[] = [];
  const kept: string[] = [];
  mkdirSync(root, { recursive: true });
  for (const place of Object.values(PLACES)) {
    const at = join(root, place);
    if (existsSync(at)) kept.push(`${place}/`);
    else {
      mkdirSync(at, { recursive: true });
      made.push(`${place}/`);
    }
  }
  const project: ProjectFile = { format: PROJECT_FORMAT, version: PROJECT_VERSION, name: title, places: { ...PLACES } };
  writeFileSync(join(root, "project.json"), `${JSON.stringify(project, null, 2)}\n`);
  made.unshift("project.json");
  // A folder that is something else already (a repository) keeps its own AGENTS.md.
  if (existsSync(join(root, "AGENTS.md"))) kept.push("AGENTS.md");
  else {
    writeFileSync(join(root, "AGENTS.md"), readFileSync(AGENTS_TEMPLATE, "utf8").replaceAll("{{name}}", title));
    made.push("AGENTS.md");
  }
  register(root, title);
  return { project: describe(root, project), made, kept };
}

/** What a folder holds, folders first; deep walks into each (not into a dot folder or node_modules), at most 5,000 entries. */
function listFolder(full: string, under: string, deep: boolean, out: object[] = []): object[] {
  const entries = readdirSync(full, { withFileTypes: true }).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= 5000) break;
    const path = `${under}${e.name}`;
    if (e.isDirectory()) {
      out.push({ path: `${path}/`, kind: "folder" });
      if (deep && !e.name.startsWith(".") && e.name !== "node_modules") listFolder(join(full, e.name), `${path}/`, deep, out);
    } else if (e.isFile()) {
      const s = statSync(join(full, e.name));
      out.push({ path, kind: "file", size: s.size, modified: new Date(s.mtimeMs).toISOString() });
    }
  }
  return out;
}

// OpenVDB headers: read here with @open-formats/vdb, whose reader takes the whole file (84 MB a frame for a steam), so the
// page is sent the header's JSON alone, never the file. Kept by path, size and modification time, so scrubbing a sequence
// reads each frame's file once.
const volumeHeaders = new Map<string, { size: number; mtime: number; json: string }>();
async function vdbHeader(path: string): Promise<{ status: number; body: object | string }> {
  if (!/\.vdb$/i.test(path)) return { status: 400, body: { error: `${path || "no path"} isn't an OpenVDB file (.vdb)` } };
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return { status: 404, body: { error: "there is no such file" } };
  }
  if (!stat.isFile()) return { status: 400, body: { error: "it isn't a file" } };
  const held = volumeHeaders.get(path);
  if (held && held.size === stat.size && held.mtime === stat.mtimeMs) return { status: 200, body: held.json };
  try {
    // Imported where it is, when first asked: Node runs its TypeScript, and it finds its WebAssembly beside itself.
    const vdb = (await import(pathToFileURL(join(openFormats, "vdb/src/index.ts")).href)) as typeof import("@open-formats/vdb");
    await vdb.loadVdb();
    const json = JSON.stringify(vdb.readVdbHeader(readFileSync(path)));
    volumeHeaders.set(path, { size: stat.size, mtime: stat.mtimeMs, json });
    return { status: 200, body: json };
  } catch (error) {
    return { status: 422, body: { error: `it couldn't be read as OpenVDB: ${error instanceof Error ? error.message : String(error)}` } };
  }
}

/** A path with its last run of # filled by the frame, at least as many digits (`smoke.####.vdb` at 7 is `smoke.0007.vdb`). */
function withFrame(path: string, frame: number | null): string {
  const end = path.lastIndexOf("#") + 1;
  if (frame === null || !end) return path;
  let start = end;
  while (start > 0 && path[start - 1] === "#") start--;
  return path.slice(0, start) + (frame < 0 ? "-" : "") + String(Math.abs(frame)).padStart(end - start - (frame < 0 ? 1 : 0), "0") + path.slice(end);
}

const TYPES: Record<string, string> = { json: "application/json", md: "text/markdown; charset=utf-8", txt: "text/plain; charset=utf-8", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", exr: "image/x-exr", hdr: "image/vnd.radiance", vrscene: "text/plain; charset=utf-8" };
const typeOf = (path: string) => TYPES[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

function bodyOf(req: IncomingMessage): Promise<Buffer> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => done(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

function answer(res: ServerResponse, status: number, body: object | string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

/** A file, whole or the one byte range asked for. */
function sendFile(req: IncomingMessage, res: ServerResponse, full: string): void {
  const size = statSync(full).size;
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", typeOf(full));
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (range && (range[1] || range[2])) {
    // bytes=a-b, bytes=a- (to the end), bytes=-n (the last n).
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.statusCode = 416;
      res.setHeader("Content-Range", `bytes */${size}`);
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    res.setHeader("Content-Length", String(end - start + 1));
    if (req.method === "HEAD") return void res.end();
    createReadStream(full, { start, end }).pipe(res);
    return;
  }
  res.setHeader("Content-Length", String(size));
  if (req.method === "HEAD") return void res.end();
  createReadStream(full).pipe(res);
}

/** A folder's own folders by name (no files), each marked when it holds a project.json; hidden and system ones left out. */
function foldersIn(full: string): { name: string; path: string; project: boolean }[] {
  const out: { name: string; path: string; project: boolean }[] = [];
  for (const e of readdirSync(full, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name.startsWith("$") || e.name === "System Volume Information" || e.name === "node_modules") continue;
    const at = join(full, e.name);
    try {
      if (!(e.isDirectory() || (e.isSymbolicLink() && statSync(at).isDirectory()))) continue;
    } catch {
      continue;
    }
    out.push({ name: e.name, path: norm(at), project: existsSync(join(at, "project.json")) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
}

/** Where a folder browser starts: home, then the drives (Windows) or the root. */
function folderPlaces(): { name: string; path: string; project: boolean }[] {
  const home = norm(homedir());
  const roots =
    process.platform === "win32"
      ? [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].filter((d) => existsSync(`${d}:/`)).map((d) => ({ name: `${d}:`, path: `${d}:/`, project: false }))
      : [{ name: "/", path: "/", project: false }];
  return [{ name: "Home", path: home, project: existsSync(join(home, "project.json")) }, ...roots];
}

export const projectsPlugin: Plugin = {
  name: "3js-studio:projects",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use("/@volumes/header", async (req, res) => {
      if (!isLocalRequest(req)) return answer(res, 403, { error: "only this machine's pages may read its files" });
      if (req.method !== "GET") return answer(res, 405, { error: "GET only" });
      const query = new URL(req.url ?? "/", "http://local").searchParams;
      const frame = query.get("frame");
      const path = withFrame(query.get("path") ?? "", frame !== null && /^-?\d+$/.test(frame) ? Number(frame) : null);
      if (!isAbsolute(path)) return answer(res, 400, { error: `${path} isn't a full path` });
      const read = await vdbHeader(path);
      answer(res, read.status, read.body);
    });

    server.middlewares.use("/@folders", (req, res) => {
      if (!isLocalRequest(req)) return answer(res, 403, { error: "only this computer's own pages may list its folders" });
      if (req.method !== "GET") return answer(res, 405, { error: "GET only" });
      const given = new URL(req.url ?? "/", "http://local").searchParams.get("path")?.trim() ?? "";
      if (!given) return answer(res, 200, { path: null, parent: null, project: false, folders: folderPlaces() });
      if (!isAbsolute(given) && !/^[A-Za-z]:[\\/]?$/.test(given)) return answer(res, 400, { error: `${given} isn't a full path` });
      // A drive alone ("D:") is its root.
      const full = /^[A-Za-z]:$/.test(given) ? `${given}/` : given;
      try {
        if (!statSync(full).isDirectory()) return answer(res, 400, { error: `${given} isn't a folder` });
        const path = /^[A-Za-z]:[\\/]?$/.test(full) ? `${full[0]!.toUpperCase()}:/` : norm(full);
        const up = dirname(path);
        return answer(res, 200, { path, parent: up === path || path.endsWith(":/") ? null : norm(up), project: existsSync(join(path, "project.json")), folders: foldersIn(path) });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return answer(res, code === "ENOENT" ? 404 : code === "EPERM" || code === "EACCES" ? 403 : 500, { error: code === "ENOENT" ? `there is no folder ${given}` : code === "EPERM" || code === "EACCES" ? `${given} can't be opened (no permission)` : String(error) });
      }
    });

    server.middlewares.use("/@project", async (req, res) => {
      if (!isLocalRequest(req)) return answer(res, 403, { error: "only this machine's pages may reach its projects" });
      const url = new URL(req.url ?? "/", "http://local");
      const route = url.pathname.replace(/^\/+|\/+$/g, "");
      const query = url.searchParams;
      try {
        if (route === "make" || route === "open") {
          if (req.method !== "POST") return answer(res, 405, { error: "POST only" });
          let args: { root?: unknown; name?: unknown };
          try {
            args = JSON.parse((await bodyOf(req)).toString("utf8")) as typeof args;
          } catch {
            return answer(res, 400, { error: "the body isn't JSON" });
          }
          const given = typeof args.root === "string" ? args.root.trim() : "";
          if (route === "make") {
            const made = makeProject(given, typeof args.name === "string" ? args.name : undefined);
            if ("error" in made) return answer(res, made.status, { error: made.error });
            console.log(`[3js-studio] project made at ${made.project.root}`);
            return answer(res, 200, made);
          }
          if (!given || !isAbsolute(given)) return answer(res, 400, { error: `${given || "no path"} isn't a full path: a project is opened by its folder's full path` });
          const root = norm(given);
          if (!existsSync(root)) return answer(res, 404, { error: `there is no folder ${root}` });
          const p = readProject(root);
          if (typeof p === "string") return answer(res, 404, { error: p });
          register(root, p.name);
          return answer(res, 200, { project: describe(root, p) });
        }
        if (route === "roots") return answer(res, 200, { roots: registered().map((r) => ({ ...r, there: existsSync(join(r.root, "project.json")) })) });

        const root = rootOf(query.get("root"));
        if (!root) return answer(res, 403, { error: `${query.get("root") || "no root"} isn't a project this machine has registered: make or open it first` });
        if (route === "info") {
          const p = readProject(root);
          return typeof p === "string" ? answer(res, 404, { error: p }) : answer(res, 200, { project: describe(root, p) });
        }
        const path = (query.get("path") ?? query.get("dir") ?? "").replaceAll("\\", "/");
        const at = insideRoot(root, path);
        if ("error" in at) return answer(res, 400, { error: at.error });
        const { full } = at;

        if (route === "list") {
          if (!existsSync(full) || !statSync(full).isDirectory()) return answer(res, 404, { error: `${path || "the project"} isn't a folder there` });
          const under = path && !path.endsWith("/") ? `${path}/` : path;
          return answer(res, 200, { root, dir: under, entries: listFolder(full, under, query.get("deep") === "1") });
        }
        if (route === "header") {
          const read = await vdbHeader(full);
          return answer(res, read.status, read.body);
        }
        if (route !== "file") return answer(res, 404, { error: `no route /@project/${route}` });
        if (!path) return answer(res, 400, { error: "say which file: path" });
        if (req.method === "GET" || req.method === "HEAD") {
          if (!existsSync(full) || !statSync(full).isFile()) return answer(res, 404, { error: `there is no file ${path} in the project` });
          return sendFile(req, res, full);
        }
        if (req.method === "PUT") {
          const bytes = await bodyOf(req);
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, bytes);
          return answer(res, 200, { path, realPath: norm(full), bytes: bytes.length });
        }
        if (req.method === "DELETE") {
          // Only what an export, autosave or a simulation wrote: a person's scenes and assets are never deleted from here.
          if (!isExported(root, full) && !isBack(root, full) && !isMistFrame(root, full)) return answer(res, 403, { error: "only a folder or file under exports/, an automatic copy in autoback/, or a Mist Simulator's frame can be removed here" });
          rmSync(full, { recursive: true, force: true });
          return answer(res, 200, { removed: path });
        }
        return answer(res, 405, { error: "GET, HEAD, PUT or DELETE" });
      } catch (error) {
        if (!res.headersSent) answer(res, 500, { error: error instanceof Error ? error.message : String(error) });
      }
    });
  },
};
