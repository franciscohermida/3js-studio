import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { templateCompilerOptions } from "@tresjs/core";
import vue from "@vitejs/plugin-vue";
import { build as viteBuild, defineConfig, type Plugin } from "vite-plus";

// The page's tools for an agent at /__mcp, dev only: the page-tools bridge (@boxofapps/page-mcp; docs/scripting.md).
import { isLocalRequest, pageMcp } from "@boxofapps/page-mcp/vite";
import { LEAN_INSTRUCTIONS } from "@3js-studio/script/agent-text";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../..", import.meta.url));
/** Where a folder really is: a worktree's neighbours are links (scripts/worktree.ts), and modules are served from their real path. */
const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);
// The engine, open-formats (README, "Setup").
const openFormats = real(fileURLToPath(new URL("../../vendor/open-formats", import.meta.url)));
// Its generated .max fixtures, where the checkout has them (Samples lists none otherwise).
const samples = join(openFormats, "fixtures/max");
// boa-ray, the renderer (Render, ActiveShade): its @boxofapps/ray-wasm package.
const boaRay = real(fileURLToPath(new URL("../../vendor/boa-ray", import.meta.url)));
// The page tools' bridge (@boxofapps/page-mcp): its source is served from where its link points.
const pageMcpLib = realpathSync(fileURLToPath(new URL("./node_modules/@boxofapps/page-mcp", import.meta.url)));

// While developing, open-formats' generated .max fixtures can be opened from the Samples menu:
//   /@samples        the list of names;
//   /@samples/<name> one file.
// Only uncompressed copies are listed; each fixture also exists as a -zstd twin.
const samplesPlugin: Plugin = {
  name: "3js-studio:samples",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use("/@samples", (req, res) => {
      const list = existsSync(samples) ? readdirSync(samples).filter((f) => f.endsWith(".max") && !f.includes("-zstd")) : [];
      const name = decodeURIComponent((req.url ?? "/").slice(1));
      if (!name) {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(list.sort()));
      } else if (list.includes(name)) {
        res.setHeader("Content-Type", "application/octet-stream");
        res.end(readFileSync(join(samples, name)));
      } else {
        res.statusCode = 404;
        res.end("No such sample");
      }
    });
  },
};

// Every tab's autosave also on disk, while developing: scratch/sessions/<id>.3js and <id>.json at the repository's root
// (git ignores scratch/). The browser keeps its own copy (files.ts, the origin's private file system), which goes with
// the browser's profile: a browser the page tools started afresh after a broken load lost a tab's unsaved notes with
// it. Recover lists both.
//   GET /@sessions             every session's line, as [{ id, ...line }];
//   GET /@sessions/<id>.3js    its scene;
//   PUT /@sessions/<id>.3js | <id>.json   written by the page.
// From this machine's own pages only. The disk keeps 40 sessions, the newest.
const sessionsFolder = join(repo, "scratch/sessions");
const KEEP_ON_DISK = 40;
// A stack's mesh for open-formats, written by the page tool save_repro: PUT /@repros/<name>.bin | <name>.md into
// scratch/repros (git ignores scratch/), where its examples/repro_bin.rs reads them as they are.
const reprosFolder = join(repo, "scratch/repros");
/** Scenes exported for a renderer outside the page. */
const exportsFolder = join(repo, "scratch/exports");
const sessionsPlugin: Plugin = {
  name: "3js-studio:sessions",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use("/@repros", (req, res) => {
      const name = decodeURIComponent((req.url ?? "/").split("?")[0]!.slice(1));
      if (!isLocalRequest(req) || req.method !== "PUT" || !/^[a-z0-9][a-z0-9._-]{0,80}\.(bin|md)$/.test(name)) {
        res.statusCode = isLocalRequest(req) ? 400 : 403;
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        try {
          mkdirSync(reprosFolder, { recursive: true });
          writeFileSync(join(reprosFolder, name), Buffer.concat(chunks));
          res.setHeader("Content-Type", "text/plain");
          res.end(join(reprosFolder, name).replaceAll("\\", "/"));
        } catch (error) {
          res.statusCode = 500;
          res.end(String(error));
        }
      });
    });
    // A scene exported for a renderer outside the page (export_vrscene with a folder): its files written here, a range of
    // frames being too much to hand over as text.
    server.middlewares.use("/@exports", (req, res) => {
      const [folder = "", name = ""] = decodeURIComponent((req.url ?? "/").split("?")[0]!.slice(1)).split("/");
      const plain = /^[A-Za-z0-9_][\w.-]{0,120}$/;
      // DELETE /@exports/<folder>: the folder of an export that has been used.
      if (isLocalRequest(req) && req.method === "DELETE" && plain.test(folder) && !name) {
        rmSync(join(exportsFolder, folder), { recursive: true, force: true });
        res.setHeader("Content-Type", "text/plain");
        res.end("removed");
        return;
      }
      if (!isLocalRequest(req) || req.method !== "PUT" || !plain.test(folder) || !plain.test(name)) {
        res.statusCode = isLocalRequest(req) ? 400 : 403;
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        try {
          mkdirSync(join(exportsFolder, folder), { recursive: true });
          writeFileSync(join(exportsFolder, folder, name), Buffer.concat(chunks));
          res.setHeader("Content-Type", "text/plain");
          res.end(join(exportsFolder, folder).replaceAll("\\", "/"));
        } catch (error) {
          res.statusCode = 500;
          res.end(String(error));
        }
      });
    });
    server.middlewares.use("/@sessions", (req, res) => {
      if (!isLocalRequest(req)) {
        res.statusCode = 403;
        res.end();
        return;
      }
      const name = decodeURIComponent((req.url ?? "/").split("?")[0]!.slice(1));
      if (!name && req.method === "GET") {
        const lines = existsSync(sessionsFolder)
          ? readdirSync(sessionsFolder)
              .filter((f) => f.endsWith(".json"))
              .flatMap((f) => {
                try {
                  return [{ id: f.slice(0, -5), ...(JSON.parse(readFileSync(join(sessionsFolder, f), "utf8")) as object) }];
                } catch {
                  return [];
                }
              })
          : [];
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(lines));
        return;
      }
      if (!/^[a-z0-9-]{1,40}\.(3js|json)$/.test(name)) {
        res.statusCode = 404;
        res.end();
        return;
      }
      const file = join(sessionsFolder, name);
      if (req.method === "GET") {
        if (!existsSync(file)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "application/octet-stream");
        res.end(readFileSync(file));
        return;
      }
      if (req.method !== "PUT") {
        res.statusCode = 405;
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        try {
          mkdirSync(sessionsFolder, { recursive: true });
          writeFileSync(file, Buffer.concat(chunks));
          // The oldest let go past the newest 40, both of their files.
          if (name.endsWith(".json")) {
            const lines = readdirSync(sessionsFolder)
              .filter((f) => f.endsWith(".json"))
              .map((f) => ({ id: f.slice(0, -5), at: statSync(join(sessionsFolder, f)).mtimeMs }))
              .sort((a, b) => b.at - a.at);
            for (const old of lines.slice(KEEP_ON_DISK)) for (const ext of [".3js", ".json"]) rmSync(join(sessionsFolder, old.id + ext), { force: true });
          }
          res.statusCode = 204;
          res.end();
        } catch (error) {
          res.statusCode = 500;
          res.end(String(error));
        }
      });
    });
  },
};

// Host apps: another app's procedural generators hosted as parametric objects, at development time only
// (docs/hosts.md). hosts.local.json, beside this file and kept out of git, names each host: its plug-in module, its
// root, and the folders of its set pieces and assets under that root. The page imports them through
// virtual:studio-hosts, and reads and writes set pieces through /@hosts/<name>/setpieces/<file>.json and assets (scene
// documents, a folder each, a file per version) through /@hosts/<name>/assets/<path>.scene.json, only inside those folders.
interface HostConfig {
  name: string;
  /** The host's plug-in module; left out for a host with assets only and no generators (a game's places). */
  module?: string;
  root: string;
  setpieces?: string;
  assets?: string;
  /**
   * Folders under the root the dev server watches beyond the code it imports, so a change there reaches the page and
   * an open asset's reference is drawn again (a host's annotations, written by its own tool).
   */
  watch?: string[];
}
const hostsFile = join(here, "hosts.local.json");
const hosts: HostConfig[] = existsSync(hostsFile) ? ((JSON.parse(readFileSync(hostsFile, "utf8")) as { hosts?: HostConfig[] }).hosts ?? []) : [];
const SETPIECE = /^[\w.-]+\.json$/;
/** An asset's file: a scene document, in a folder of its own (`crate/v2.scene.json`); no step outside the folder. */
const ASSET = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.scene\.json$/;
/** A scripted asset: a module beside the versions that builds one when run (`crate/v5.script.ts`, docs/scripting.md). */
const SCRIPT = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.script\.ts$/;

/** The asset files under a folder, by path inside it: scene documents and scripts. */
function assetFiles(dir: string, under = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? assetFiles(join(dir, e.name), `${under}${e.name}/`) : ASSET.test(`${under}${e.name}`) || SCRIPT.test(`${under}${e.name}`) ? [`${under}${e.name}`] : []));
}

/**
 * JSON as a host's own tools write it, so a save changes only what changed: two-space indents, and an array or object
 * that fits on a line (a point, a params block) kept on one.
 */
function compactJson(value: unknown, indent = ""): string {
  const inline = oneLine(value);
  if (value === null || typeof value !== "object" || inline.length + indent.length <= 110) return inline;
  const next = `${indent}  `;
  if (Array.isArray(value)) return `[\n${value.map((v) => next + compactJson(v, next)).join(",\n")}\n${indent}]`;
  return `{\n${Object.entries(value).map(([k, v]) => `${next}${JSON.stringify(k)}: ${compactJson(v, next)}`).join(",\n")}\n${indent}}`;
}

/** Where each top-level key's value lies in a JSON object's text: [start, end) by key; null if it isn't one. */
function topLevelSpans(text: string): Map<string, [number, number]> | null {
  const spans = new Map<string, [number, number]>();
  let i = text.indexOf("{");
  if (i < 0) return null;
  let depth = 0;
  let key: string | null = null;
  let start = -1;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      // A string: skipped whole; at depth 1 before a colon, it is a key.
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      if (depth === 1 && key === null) key = JSON.parse(text.slice(i, j + 1)) as string;
      i = j;
    } else if (c === ":" && depth === 1 && key !== null && start < 0) {
      start = i + 1;
      while (/\s/.test(text[start]!)) start++;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      if (depth === 1 && key !== null && start >= 0) spans.set(key, [start, text.slice(0, i).trimEnd().length]);
      depth--;
    } else if (c === "," && depth === 1 && key !== null && start >= 0) {
      spans.set(key, [start, text.slice(0, i).trimEnd().length]);
      key = null;
      start = -1;
    }
  }
  return spans;
}

/**
 * The new JSON written into the old text: a top-level key whose value is unchanged keeps its text exactly as it was
 * (a host formats its files its own way), a changed one is written anew; anything else (a key added or gone, or no
 * old file) writes the whole anew.
 */
function rewrite(old: string | null, next: Record<string, unknown>): string {
  if (old === null) return `${compactJson(next)}\n`;
  let before: Record<string, unknown>;
  try {
    before = JSON.parse(old) as Record<string, unknown>;
  } catch {
    return `${compactJson(next)}\n`;
  }
  const spans = topLevelSpans(old);
  const keys = Object.keys(next);
  if (!spans || keys.length !== Object.keys(before).length || keys.some((k) => !spans.has(k))) return `${compactJson(next)}\n`;
  let text = old;
  // From the end, so earlier spans stay where they are.
  for (const k of keys.sort((a, b) => spans.get(b)![0] - spans.get(a)![0])) {
    if (JSON.stringify(before[k]) === JSON.stringify(next[k])) continue;
    const [start, end] = spans.get(k)!;
    text = text.slice(0, start) + compactJson(next[k], "  ") + text.slice(end);
  }
  return text;
}

/** A value on one line, spaced as people write it: `[1, 2]`, `{ "a": 1 }`. */
function oneLine(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(oneLine).join(", ")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return entries.length ? `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${oneLine(v)}`).join(", ")} }` : "{}";
  }
  return JSON.stringify(value) ?? "null";
}

const hostsPlugin: Plugin = {
  name: "3js-studio:hosts",
  resolveId: (id) => (id === "virtual:studio-hosts" ? "\0virtual:studio-hosts" : undefined),
  load(id) {
    if (id !== "\0virtual:studio-hosts") return;
    // A build carries no host: they are for development.
    const list = this.environment?.mode === "build" ? [] : hosts;
    // A scripted asset (`crate/v5.script.ts`) is imported from the host's assets folder, once per version of it (the
    // query: the page counts the file's saves and imports it again after one); only a file the folder's pattern allows.
    const scriptRoot = (h: HostConfig) => (h.assets ? `/@fs/${resolve(h.root, h.assets).replaceAll("\\", "/")}/` : null);
    const entries = list.map((h) => `{ name: ${JSON.stringify(h.name)}, root: ${JSON.stringify(h.root.replaceAll("\\", "/"))}, setpieces: ${!!h.setpieces}, assets: ${!!h.assets}, load: () => ${h.module ? `import(/* @vite-ignore */ ${JSON.stringify(`/@fs/${h.module.replaceAll("\\", "/")}`)})` : "Promise.resolve(null)"}, script: (file, version) => ${scriptRoot(h) ? `new RegExp(${JSON.stringify(SCRIPT.source)}).test(file) ? import(/* @vite-ignore */ ${JSON.stringify(scriptRoot(h))} + file + "?v=" + (version ?? 0)) : Promise.reject(new Error("A script is a .script.ts file inside the assets folder"))` : `Promise.reject(new Error("No assets folder"))`} }`);
    return `export const hosts = [${entries.join(", ")}];`;
  },
  // A change to a host's own files (its code, or a set piece its code imports, as a save writes one) is not a hot update
  // of the studio: through the host module, Vite would re-run studio.ts under Vue's components, which its circular
  // imports can't take (a half-loaded page). The page is told instead, and offers a reload (generators.ts).
  hotUpdate({ file }) {
    if (this.environment.name !== "client") return;
    const host = hosts.find((h) => {
      const inside = relative(h.root, file);
      return !!inside && !inside.startsWith("..") && !isAbsolute(inside);
    });
    if (!host) return;
    this.environment.hot.send({ type: "custom", event: "3js-studio:host-changed", data: { host: host.name, file: relative(host.root, file).replaceAll("\\", "/") } });
    return [];
  },
  configureServer(server) {
    for (const h of hosts) for (const folder of h.watch ?? []) server.watcher.add(join(h.root, folder));
    // Its asset scenes too: a scene saved in another tab (or by the app) is read again where it is placed (generators.ts).
    for (const h of hosts) if (h.assets) server.watcher.add(join(h.root, h.assets));
    server.middlewares.use("/@hosts", (req, res) => {
      const [name, what, ...rest] = decodeURIComponent((req.url ?? "/").split("?")[0]!.slice(1)).split("/");
      const file = rest.join("/");
      const host = hosts.find((h) => h.name === name);
      const folder = what === "setpieces" ? host?.setpieces : what === "assets" ? host?.assets : undefined;
      const dir = host && folder ? resolve(host.root, folder) : null;
      const pattern = what === "assets" ? ASSET : SETPIECE;
      const send = (code: number, body: string, type = "text/plain") => {
        res.statusCode = code;
        res.setHeader("Content-Type", type);
        res.end(body);
      };
      if (!host || !dir) return send(404, "No such host or folder");
      if (!file) return send(200, JSON.stringify(what === "assets" ? assetFiles(dir).sort() : existsSync(dir) ? readdirSync(dir).filter((f) => SETPIECE.test(f)).sort() : []), "application/json");
      if (!pattern.test(file)) return send(400, what === "assets" ? "An asset is a .scene.json file inside its folder" : "A set piece is a .json file in its folder");
      const path = join(dir, file);
      // When it was last written, for Recover to tell an autosave older than its asset's file (recovering one such
      // autosave once put back a model older than the saved file, 2026-12-12).
      if ((req.method === "GET" || req.method === "HEAD") && existsSync(path)) res.setHeader("Last-Modified", statSync(path).mtime.toUTCString());
      if (req.method === "GET" || req.method === "HEAD") return existsSync(path) ? send(200, readFileSync(path, "utf8"), "application/json") : send(404, "No such file");
      if (req.method !== "PUT") return send(405, "GET or PUT");
      // A new version never overwrites one that is there.
      if (req.headers["if-none-match"] === "*" && existsSync(path)) return send(409, `${file} is there already`);
      // Whole before decoding: a character split across two chunks would otherwise be broken.
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        try {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, rewrite(existsSync(path) ? readFileSync(path, "utf8") : null, JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>));
          // Said in the dev server's terminal too, where a save is easy to check.
          const at = new Date().toLocaleTimeString();
          console.log(`[3js-studio] saved ${path} at ${at}`);
          send(200, JSON.stringify({ path: relative(host!.root, path).replaceAll("\\", "/"), at }), "application/json");
        } catch (error) {
          console.error(`[3js-studio] ${path} not saved`, error);
          send(400, `Not saved: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    });
  },
};

// The lean set of the page's tools at /__mcp-lean (dev only), for an agent that models in a few tools and one language:
// build with run_script, read the API with script_reference, check with measure, mesh_check and
// look, step back with undo. About 1,500 tokens of schemas against about 9,000 for /__mcp's whole set; in
// testing (2026-12-07) agents passed as many tasks the lean way in a median of 1 call against 4. The
// same tab and tools as /__mcp, which this passes each request to (x-page-tab included); only what is listed changes.
const LEAN = new Set(["pages", "use_tab", "run_script", "script_reference", "measure", "mesh_check", "look"]);
const NEW_SCENE = {
  name: "new_scene",
  description: "Starts a new, empty scene (File > New), replacing the one open: call it before a building script, not inside one.",
  inputSchema: { type: "object", properties: {} },
};
const UNDO = {
  name: "undo",
  description: "Takes back the last step (Edit > Undo): a run_script without await is one step.",
  inputSchema: { type: "object", properties: {} },
};
const leanMcpPlugin: Plugin = {
  name: "3js-studio:lean-mcp",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use("/__mcp-lean", (req, res) => {
      // The bridge's own test (this machine, this server's host, no tunnel or proxy, no other site's page) and its
      // content type: this passes calls on to /__mcp without the headers that test reads, so it is made here first (a
      // review, 2026-12-07: another site's page could reach run_script through here).
      if (!isLocalRequest(req)) {
        res.statusCode = 403;
        res.end();
        return;
      }
      if (req.method !== "POST" || !String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        res.statusCode = req.method !== "POST" ? 405 : 415;
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", async () => {
        const reply = (body: unknown) => {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(body));
        };
        let msg: { id?: unknown; method?: string; params?: { name?: string; arguments?: unknown } };
        try {
          msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON." } });
        }
        // One call a request: a batch would pass the set's filter by.
        if (!msg || typeof msg !== "object" || Array.isArray(msg)) return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "One request at a time here." } });
        try {
          // Undo is run_action's edit.undo; a tool outside the set is refused, as if it weren't there.
          if (msg.method === "tools/call" && msg.params?.name === "undo") msg = { ...msg, params: { name: "run_action", arguments: { action: "edit.undo" } } };
          else if (msg.method === "tools/call" && msg.params?.name === "new_scene") msg = { ...msg, params: { name: "run_action", arguments: { action: "file.new" } } };
          else if (msg.method === "tools/call" && !LEAN.has(String(msg.params?.name)))
            return reply({ jsonrpc: "2.0", id: msg.id ?? null, result: { isError: true, content: [{ type: "text", text: `${msg.params?.name} isn't in the lean set (${[...LEAN, "new_scene", "undo"].join(", ")}); the whole set is at /__mcp.` }] } });
          const tab = req.headers["x-page-tab"];
          // The port this request came in on: the server's own, also when it fell back from 8440.
          const answer = await fetch(`http://localhost:${req.socket.localPort}/__mcp`, {
            method: "POST",
            headers: { "content-type": "application/json", ...(typeof tab === "string" ? { "x-page-tab": tab } : {}) },
            body: JSON.stringify(msg),
          });
          if (msg.id === undefined || answer.status === 202) {
            res.statusCode = answer.status;
            return res.end();
          }
          const body = (await answer.json()) as { result?: { tools?: { name: string }[]; instructions?: string } };
          if (msg.method === "tools/list" && body.result?.tools) body.result.tools = [...body.result.tools.filter((t) => LEAN.has(t.name)), NEW_SCENE, UNDO];
          if (msg.method === "initialize" && body.result)
            body.result.instructions = LEAN_INSTRUCTIONS;
          reply(body);
        } catch (error) {
          if (!res.headersSent) reply({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32603, message: `The lean set couldn't reach /__mcp: ${error instanceof Error ? error.message : String(error)}` } });
        }
      });
    });
  },
};

/**
 * The in-page sandbox's runtime (src/sandbox/runtime.ts, lib/sandbox.ts) bundled into one script, as the module
 * `virtual:script-sandbox` whose default export is its code: the sandbox loads it as a Worker from a blob inside an
 * opaque-origin iframe, which can't import modules from this origin. Bundled on first use in development (again when the
 * runtime or the script package changes) and once in a build.
 */
const SANDBOX_ID = "virtual:script-sandbox";
const sandboxPlugin: Plugin = {
  name: "3js-studio:script-sandbox",
  resolveId(id) {
    return id === SANDBOX_ID ? "\0" + SANDBOX_ID : undefined;
  },
  async load(id) {
    if (id !== "\0" + SANDBOX_ID) return undefined;
    const entry = join(here, "src/sandbox/runtime.ts");
    for (const dir of [join(here, "src/sandbox"), join(repo, "packages/script/src"), join(repo, "packages/scene/src")])
      for (const name of readdirSync(dir)) if (name.endsWith(".ts")) this.addWatchFile(join(dir, name));
    const out = (await viteBuild({
      configFile: false,
      logLevel: "warn",
      root: here,
      build: { write: false, minify: true, emptyOutDir: false, lib: { entry, formats: ["iife"], name: "StudioSandbox", fileName: () => "runtime.js" } },
    })) as { output: { type: string; code?: string }[] } | { output: { type: string; code?: string }[] }[];
    const chunk = (Array.isArray(out) ? out[0]! : out).output.find((o) => o.type === "chunk");
    if (!chunk?.code) throw new Error("The script sandbox's runtime didn't bundle.");
    return `export default ${JSON.stringify(chunk.code)};`;
  },
};

/**
 * The studio's code reloads the page whole when it changes, rather than hot-updating in place. Its modules import one
 * another in cycles (studio.ts with the timeline, the bakes, the panels' stores), and a hot update re-ran them in an
 * order a fresh load never does: a tab came back half-loaded ("Cannot access 'timeRange' before initialization") with an
 * empty scene, or its page tools served a copy of the studio no view showed (agents' tabs, 2026-11-22 to 2026-12-11).
 * A reload brings the scene back from the tab's autosave and the tools with it. Components (.vue) and styles still
 * update in place; a host's files have their own notice (hostsPlugin).
 */
const fullReloadPlugin: Plugin = {
  name: "3js-studio:full-reload",
  apply: "serve",
  handleHotUpdate({ file, server }) {
    const path = file.replaceAll("\\", "/");
    if (!/\.(ts|js|mjs|json)$/.test(path)) return;
    const ours = path.startsWith(repo.replaceAll("\\", "/")) || path.startsWith(openFormats.replaceAll("\\", "/"));
    if (!ours || path.includes("/node_modules/")) return;
    // Only a file a page has loaded: a new module nothing imports yet, a script or a bench's result reloaded every tab,
    // and cut off a 45-minute render in one (2026-12-12).
    if (!server.moduleGraph.getModulesByFile(file)?.size) return [];
    // Each tab writes its autosave, then reloads itself (files.ts): a plain full reload lost the last three seconds.
    server.ws.send({ type: "custom", event: "3js-studio:reload" });
    return [];
  },
};

// Plugins' local-server sides (plugins/README.md): each plugins/<name>/server.ts that is there exports `server`, a plugin of
// this server (a simulator runs its native programs through one). A checkout without the folder has none.
const pluginsDir = join(repo, "plugins");
const pluginServers: Plugin[] = [];
for (const name of existsSync(pluginsDir) ? readdirSync(pluginsDir) : []) {
  const at = join(pluginsDir, name, "server.ts");
  if (existsSync(at)) pluginServers.push(((await import(pathToFileURL(at).href)) as { server: Plugin }).server);
}

// What only one site has, pages and routes of its own: site.ts beside this file exports `plugins`, and `pages`, the build's entries
// beyond the studio's by name. A checkout without the file has none; a fork can write one.
const siteFile = join(here, "site.ts");
const site: { plugins: Plugin[]; pages: Record<string, string> } = existsSync(siteFile) ? await import(pathToFileURL(siteFile).href) : { plugins: [], pages: {} };

// Port 8440.
// The folder by its real name. Started from a path in another case (a terminal opened in a folder spelt in other letter case than its real name), the
// server watched files under that spelling while the linked packages were served under the real one, so an edit to
// packages/ invalidated a copy no tab loads, and the tabs kept a half-made version through every reload (2026-12-08).
try {
  process.chdir(realpathSync.native(process.cwd()));
} catch {
  // A path that can't be resolved stays as given.
}

export default defineConfig({
  root: realpathSync.native(here),
  // samplesPlugin before cloudflare(), so /@samples is served before requests reach the Worker.
  plugins: [vue({ ...templateCompilerOptions }), tailwindcss(), samplesPlugin, sessionsPlugin, hostsPlugin, leanMcpPlugin, sandboxPlugin, fullReloadPlugin,
    (await import("./projectsPlugin.ts")).projectsPlugin, // Projects on this computer, and volumes' headers (projectsPlugin.ts).
    ...pluginServers,
    ...site.plugins,
    pageMcp({
      name: "studio-page",
      instructions:
        "3js Studio as the user has it open in their own browser tab: the scene they are working on, its objects, stacks, materials, keys and render settings, the selection and the time, any menu action, and pictures of the views (look, capture_views). Each change is one undo step in their tab, which they can take back. What it can build: list_object_types (primitives, shapes, lights, cameras), list_modifier_types (every modifier by what it is for, and how a 3ds Max modeller chooses: parametric objects and modifiers first, a Boolean for holes and cuts, Editable Poly when the topology itself is the design), graph_operators (procedural graphs) and list_actions (the menus and keys). Read list_modifier_types before modelling anything.",
      // Scene files come through as base64 (open_scene_file, merge_scene_file): a .max scene's meshes or a sky's HDR make one tens of MB.
      maxBody: 256_000_000,
    }), cloudflare()],
  // The linked engine packages carry their own copy of three in their node_modules; one copy for
  // the whole app, or instanceof checks and shared state break between the two.
  // One copy of each across the studio and a host's module, which imports its own (a host's vendored engine and cooker):
  // a second engine would load its WebAssembly from the host's node_modules and keep a state of its own.
  // three-mesh-bvh once too: a host's generators (on a vendored 0.10.0 branch, whose changes are all in src/webgpu)
  // brought a second copy beside the studio's, "Multiple instances of three-mesh-bvh being imported", each with its own
  // BVH class for a mesh's boundsTree.
  // Plugins (plugins/, beside apps/) have no packages of their own: what they import is the studio's, resolved from here.
  resolve: { dedupe: ["three", "three-mesh-bvh", "@open-formats/three-modifiers", "@3js-studio/cook", "vue", "@vueuse/core", "@lucide/vue", "@3js-studio/scene", "@3js-studio/script", "@3js-studio/viewport", "@3js-studio/realtime", "@open-formats/vdb", "@3js-studio/materials"] },
  // three itself is bundled in one go: found piecemeal (three, then three/webgpu), the pre-bundler
  // leaves two copies of its core, and WebGPU can't then recognise a light made from the other.
  // MuTracer and three-gpu-pathtracer stay out too: they find their workers and WebAssembly next to
  // their own modules.
  // three-mesh-bvh stays out as well: the pre-bundler keeps one copy a name, and a host's module may bring its own build
  // (a 0.10 branch, where intersectsTriangle is renamed). Whichever loaded first was served to everyone, and
  // three-gpu-pathtracer failed to load ("does not provide an export named 'intersectsTriangle'").
  optimizeDeps: { exclude: ["@open-formats/geo", "@meimu/mutracer", "three-gpu-pathtracer", "three-mesh-bvh", "three-mesh-bvh/webgpu", "three-mesh-bvh/worker"], include: ["three", "three/webgpu", "three/tsl", "oidn-webgpu"] },
  // The compare page (src/compare) is a page of its own, loading none of the editor. Client only: at the
  // top level this would also be the Worker's entry.
  environments: { client: { build: { rollupOptions: { input: { main: join(here, "index.html"), compare: join(here, "compare.html"), ...site.pages } } } } },
  // STUDIO_FROZEN=1 serves the code as it stood when each module was first asked for, and watches nothing: for a long job in
  // a tab, which an edit here, in open-formats or in boa-ray would otherwise reload.
  server: { port: 8440, ...(process.env.STUDIO_FROZEN && { watch: null }), fs: { allow: [repo, openFormats, boaRay, pageMcpLib, ...hosts.map((h) => h.root)] } },
  // boa-ray renders in module workers that import its WebAssembly.
  worker: { format: "es" },
});
