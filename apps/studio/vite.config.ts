import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { templateCompilerOptions } from "@tresjs/core";
import vue from "@vitejs/plugin-vue";
import { build as viteBuild, defineConfig, type Plugin } from "vite-plus";

// The page's tools for an agent at /__mcp, dev only: the page-tools bridge (@boxofapps/page-mcp; docs/scripting.md).
import { isLocalRequest, pageMcp } from "@boxofapps/page-mcp/vite";
import { LEAN_INSTRUCTIONS, PAGE_INSTRUCTIONS } from "@3js-studio/script/agent-text";
import { GUIDE_TOOL, type GuideFiles, guideSkill, isGuideFile, readGuide } from "@3js-studio/script/guide";
import { answerModern, type McpCall, type RpcAnswer, speaksModern, VERSION_HEADER } from "@3js-studio/script/mcp-modern";
import { rewriteJson } from "./src/lib/jsonText.ts";

/**
 * Where a folder really is, in the letter case it has on the disk: a worktree's neighbours may be links, Windows takes
 * a folder typed in any case, and modules are known by their real path. A module imported by another spelling is a second module.
 */
const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);
const here = real(fileURLToPath(new URL(".", import.meta.url)));
const repo = real(fileURLToPath(new URL("../..", import.meta.url)));
// The engine, open-formats (README, "Setup").
const openFormats = real(fileURLToPath(new URL("../../vendor/open-formats", import.meta.url)));
// Its generated .max fixtures, where the checkout has them (Samples lists none otherwise).
const samples = join(openFormats, "fixtures/max");
// boa-ray, the renderer (Render, ActiveShade): its @boxofapps/ray-wasm package.
const boaRay = real(fileURLToPath(new URL("../../vendor/boa-ray", import.meta.url)));
// The page tools' bridge (@boxofapps/page-mcp): its source is served from where its link points.
const pageMcpLib = real(fileURLToPath(new URL("./node_modules/@boxofapps/page-mcp", import.meta.url)));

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
/**
 * Plugins kept in other repos (plugins/README.md): each a folder with its plugin.json and studio/index.ts. For development, as
 * the hosts are: a build carries none. The page may read under the package each is in, whose code and files it imports.
 */
const outsidePlugins = (existsSync(hostsFile) ? ((JSON.parse(readFileSync(hostsFile, "utf8")) as { plugins?: string[] }).plugins ?? []) : []).map(real).flatMap((folder) => {
  const files = [join(folder, "plugin.json"), join(folder, "studio/index.ts")] as const;
  if (!files.every((f) => existsSync(f))) return console.warn(`hosts.local.json: no plugin in ${folder} (plugin.json and studio/index.ts).`), [];
  const { name } = JSON.parse(readFileSync(files[0], "utf8")) as { name: string };
  if (existsSync(join(repo, "plugins", name))) return console.warn(`hosts.local.json: the studio has a plugin ${name} of its own, so ${folder} is left out.`), [];
  let root = resolve(folder);
  while (!existsSync(join(root, "package.json")) && dirname(root) !== root) root = dirname(root);
  return [{ name, manifest: files[0], code: files[1], root: dirname(root) === root ? resolve(folder) : root }];
});
const outsidePlugin: Plugin = {
  name: "3js-studio:outside-plugins",
  resolveId: (id) => (id === "virtual:studio-plugins" ? "\0virtual:studio-plugins" : undefined),
  load(id) {
    if (id !== "\0virtual:studio-plugins") return;
    const list = this.environment?.mode === "build" ? [] : outsidePlugins;
    return `export const outside = [${list.map((p) => `{ manifest: ${readFileSync(p.manifest, "utf8")}, load: () => import(/* @vite-ignore */ ${JSON.stringify(`/@fs/${p.code.replaceAll("\\", "/")}`)}) }`).join(", ")}];`;
  },
  // Not a hot update of the studio, as with a host's files: the page is told, and the next load has it.
  hotUpdate({ file, modules }) {
    if (this.environment.name !== "client" || !modules.length) return;
    const inside = (root: string) => !relative(root, file).startsWith("..") && !isAbsolute(relative(root, file));
    const plugin = outsidePlugins.find((p) => inside(p.root));
    if (!plugin) return;
    this.environment.hot.send({ type: "custom", event: "3js-studio:plugin-changed", data: { plugin: plugin.name, file: relative(plugin.root, file).replaceAll("\\", "/") } });
    return [];
  },
};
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

/** What tells one state of a file from another. */
const markOf = (bytes: Buffer): string => `"${createHash("sha1").update(bytes).digest("base64url")}"`;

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
      const markNow = () => {
        res.setHeader("Last-Modified", statSync(path).mtime.toUTCString());
        res.setHeader("ETag", markOf(readFileSync(path)));
      };
      if ((req.method === "GET" || req.method === "HEAD") && existsSync(path)) markNow();
      // Asked for each time: with that date alone, a browser answers from its cache for a tenth of the file's age.
      res.setHeader("Cache-Control", "no-cache");
      if (req.method === "GET" || req.method === "HEAD") return existsSync(path) ? send(200, readFileSync(path, "utf8"), "application/json") : send(404, "No such file");
      if (req.method !== "PUT") return send(405, "GET or PUT");
      // A new version never overwrites one that is there.
      if (req.headers["if-none-match"] === "*" && existsSync(path)) return send(409, `${file} is there already`);
      // Whole before decoding: a character split across two chunks would otherwise be broken.
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        try {
          // Saved over only as the page knows it: written again since by another tab or a program, it is refused (newerFile.ts).
          const known = req.headers["if-match"];
          if (known && existsSync(path) && markOf(readFileSync(path)) !== known) {
            markNow();
            return send(412, `${file} was written again since`);
          }
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, rewriteJson(existsSync(path) ? readFileSync(path, "utf8") : null, JSON.parse(Buffer.concat(chunks).toString("utf8"))));
          markNow();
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

/** Scene files come through as base64 (open_scene_file, merge_scene_file): a .max scene's meshes or a sky's HDR make one tens of MB. */
const MAX_MCP_BODY = 256_000_000;

// The lean set of the page's tools at /__mcp-lean (dev only), for an agent that models in a few tools and one language:
// build with run_script, read the API with script_reference, check with measure, mesh_check and
// look, step back with undo; modelling_guide for how to model well. About 3,600 tokens of schemas against about 31,000
// for /__mcp's whole set; in testing (2026-12-07) agents passed as many tasks the lean way in a median of 1 call against
// 4. The same tab and tools as /__mcp, which this passes each request to (x-page-tab included); only what is listed changes.
const LEAN = new Set(["pages", "use_tab", "modelling_guide", "run_script", "script_reference", "measure", "mesh_check", "look"]);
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

/** The modelling guide's files as they are on disk now, so an edit is served at once, and with no tab open. */
function guideFiles(): GuideFiles {
  const folder = join(repo, "docs/modelling");
  const paths = readdirSync(folder, { recursive: true, encoding: "utf8" }).map((path) => path.replaceAll("\\", "/"));
  return Object.fromEntries(paths.filter(isGuideFile).map((path) => [path, readFileSync(join(folder, path), "utf8")]));
}

/**
 * A call passed to this server's own /__mcp; null where that has no body to give (a notification). Not fetch: a render
 * may take half an hour to answer (`waitSeconds`), and fetch gives up on an answer's headers after five minutes. The
 * caller has checked the request it came from (isLocalRequest): this one carries none of the headers that test reads.
 */
function throughBridge(req: IncomingMessage, call: McpCall): Promise<RpcAnswer | null> {
  const tab = req.headers["x-page-tab"] ?? req.headers["x-studio-tab"];
  return new Promise((done, failed) => {
    // The port this request came in on: the server's own, also when it fell back from 8440.
    const passed = request({ host: "localhost", port: req.socket.localPort, path: "/__mcp", method: "POST", headers: { "content-type": "application/json", ...(typeof tab === "string" && { "x-page-tab": tab }) } }, (answer) => {
      const chunks: Buffer[] = [];
      answer.on("data", (c: Buffer) => chunks.push(c));
      answer.on("error", failed);
      answer.on("end", () => {
        try {
          done(chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as RpcAnswer) : null);
        } catch (error) {
          failed(error as Error);
        }
      });
    });
    passed.on("error", failed);
    passed.end(JSON.stringify(call));
  });
}

/** A call answered here where it is the guide's, and passed on where it isn't: an agent learns to model before a tab is open. */
async function withGuide(call: McpCall, pass: (call: McpCall) => Promise<RpcAnswer | null>): Promise<RpcAnswer> {
  if (call.method === "tools/call" && call.params?.name === GUIDE_TOOL.name) return { result: readGuide(guideFiles(), call.params.arguments?.note) };
  const answer = (await pass(call)) ?? {};
  const result = answer.result as { tools?: { name: string }[] } | undefined;
  if (call.method === "tools/list" && result?.tools) result.tools = [{ ...GUIDE_TOOL, annotations: { readOnlyHint: true } } as { name: string }, ...result.tools.filter((t) => t.name !== GUIDE_TOOL.name)];
  return answer;
}

/** A call as the lean set answers it, in MCP's revision with `initialize`. */
async function leanAnswer(req: IncomingMessage, call: McpCall): Promise<RpcAnswer | null> {
  // Undo is run_action's edit.undo; a tool outside the set is refused, as if it weren't there.
  if (call.method === "tools/call" && call.params?.name === "undo") call = { ...call, params: { name: "run_action", arguments: { action: "edit.undo" } } };
  else if (call.method === "tools/call" && call.params?.name === "new_scene") call = { ...call, params: { name: "run_action", arguments: { action: "file.new" } } };
  else if (call.method === "tools/call" && !LEAN.has(String(call.params?.name)))
    return { result: { isError: true, content: [{ type: "text", text: `${call.params?.name} isn't in the lean set (${[...LEAN, "new_scene", "undo"].join(", ")}); the whole set is at /__mcp.` }] } };
  const body = await throughBridge(req, call);
  const result = body?.result as { tools?: { name: string }[]; instructions?: string } | undefined;
  if (call.method === "tools/list" && result?.tools) result.tools = [...result.tools.filter((t) => LEAN.has(t.name)), NEW_SCENE, UNDO];
  if (call.method === "initialize" && result) result.instructions = LEAN_INSTRUCTIONS;
  return body;
}

/**
 * The page's MCP addresses as this server answers them itself: all of /__mcp-lean, and at /__mcp the requests in MCP's
 * later revision, whose clients can load the modelling guide as a skill (packages/script/src/mcpModern.ts). Every other
 * request to /__mcp goes on to the bridge, its body unread.
 */
const mcpPlugin: Plugin = {
  name: "3js-studio:mcp",
  apply: "serve",
  configureServer(server) {
    for (const lean of [true, false])
      server.middlewares.use(lean ? "/__mcp-lean" : "/__mcp", (req, res, next) => {
        const version = req.headers[VERSION_HEADER];
        const modern = typeof version === "string" && speaksModern(version);
        if (!lean && !modern) return next();
        // The bridge's own test (this machine, this server's host, no tunnel or proxy, no other site's page) and its
        // content type: this passes calls on to /__mcp without the headers that test reads, so it is made here first,
        // or another site's page could reach run_script through here.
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
        let size = 0;
        req.on("data", (c: Buffer) => {
          size += c.length;
          if (size <= MAX_MCP_BODY) chunks.push(c);
        });
        req.on("end", async () => {
          const reply = (body: unknown, status = 200) => {
            res.statusCode = status;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(body));
          };
          if (size > MAX_MCP_BODY) return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `The request is over ${MAX_MCP_BODY / 1e6} MB.` } }, 413);
          let call: McpCall;
          try {
            call = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            return reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON." } });
          }
          // One call a request: a batch would pass the set's filter by.
          if (!call || typeof call !== "object" || Array.isArray(call)) return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "One request at a time here." } });
          // A notification has no answer.
          if (call.id === undefined) {
            res.statusCode = 202;
            return res.end();
          }
          const tools = (c: McpCall) => withGuide(c, (passed) => (lean ? leanAnswer(req, passed) : throughBridge(req, passed)));
          try {
            if (!modern && !speaksModern(null, call)) return reply({ jsonrpc: "2.0", id: call.id, ...(await tools(call)) });
            const { status, body } = await answerModern(
              call,
              (name) => {
                const value = req.headers[name];
                return Array.isArray(value) ? value[0] : value;
              },
              { name: "studio-page", instructions: lean ? LEAN_INSTRUCTIONS : PAGE_INSTRUCTIONS, skill: () => guideSkill(guideFiles()), tools },
            );
            reply(body, status);
          } catch (error) {
            if (!res.headersSent) reply({ jsonrpc: "2.0", id: call.id ?? null, error: { code: -32603, message: `The page's tools couldn't be reached at /__mcp: ${error instanceof Error ? error.message : String(error)}` } });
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
    const ours = [repo, openFormats].some((folder) => path.startsWith(`${folder.replaceAll("\\", "/")}/`));
    if (!ours || path.includes("/node_modules/")) return;
    // Only a file a page has loaded: a new module nothing imports yet, a script or a bench's result reloaded every tab,
    // and cut off a 45-minute render in one (2026-12-12).
    if (!server.moduleGraph.getModulesByFile(file)?.size) return [];
    // Each tab writes its autosave, then reloads itself (files.ts): a plain full reload lost the last three seconds.
    server.ws.send({ type: "custom", event: "3js-studio:reload" });
    return [];
  },
};

/**
 * An edit to the modelling guide changes no tab: its notes are in the page's modules and the Worker's, and Vite would
 * update the app in place around them (what fullReloadPlugin prevents) in every tab that has read them. The next load has
 * the new words, and this server's own addresses read them from disk.
 */
const guidePlugin: Plugin = {
  name: "3js-studio:guide",
  apply: "serve",
  hotUpdate({ file }) {
    const path = relative(join(repo, "docs/modelling"), file).replaceAll("\\", "/");
    if (isGuideFile(path)) return [];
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

// A service of accounts beside the studio, on the same site (docs/embedding.md): the path the page asks it under. Checked, as a wrong one
// would only show as nobody ever being signed in (Git Bash on Windows turns a leading / into a folder of its own).
const accountService = process.env.STUDIO_ACCOUNT_SERVICE ?? "";
if (accountService && !/^(\/[\w-]+)+$/.test(accountService)) throw new Error(`STUDIO_ACCOUNT_SERVICE is a path of the site, such as /account, not "${accountService}".`);

// The studio can also be built into a program that a person installs, which serves the page itself and does on their computer what a tab can't.
// installed.ts beside this file builds that page. A checkout without the file has no such program, and the page speaks of none.
const installedFile = join(here, "installed.ts");
const hasProgram = existsSync(installedFile);
const installed: { version: string; news: string; plugins: Plugin[] } = hasProgram ? (await import(pathToFileURL(installedFile).href)).installedStudio({ here, repo, pageMcpLib }) : { version: "", news: "", plugins: [] };
/** `virtual:program-news`: what is new in the installed studio alone. */
const programNewsPlugin: Plugin = {
  name: "3js-studio:program-news",
  resolveId: (id) => (id === "virtual:program-news" ? "\0virtual:program-news" : undefined),
  load(id) {
    if (id !== "\0virtual:program-news") return;
    return `export default ${JSON.stringify(installed.news)};`;
  },
};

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
  root: here,
  define: { __ACCOUNT_SERVICE__: JSON.stringify(installed.version ? "" : accountService), __INSTALLED__: JSON.stringify(installed.version), __LOCAL_PROGRAM__: JSON.stringify(hasProgram) },
  // samplesPlugin before cloudflare(), so /@samples is served before requests reach the Worker.
  plugins: [vue({ ...templateCompilerOptions }), tailwindcss(), samplesPlugin, sessionsPlugin, hostsPlugin, outsidePlugin, mcpPlugin, sandboxPlugin, fullReloadPlugin, guidePlugin, programNewsPlugin, ...installed.plugins,
    (await import("./projectsPlugin.ts")).projectsPlugin, // Projects on this computer, and volumes' headers (projectsPlugin.ts).
    ...pluginServers,
    ...(installed.version ? [] : site.plugins),
    pageMcp({
      name: "studio-page",
      instructions: PAGE_INSTRUCTIONS,
      maxBody: MAX_MCP_BODY,
    }), ...(installed.version ? [] : [cloudflare()])],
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
  environments: { client: { build: { rollupOptions: { input: { main: join(here, "index.html"), ...(!installed.version && { compare: join(here, "compare.html"), ...site.pages }) } } } } },
  // STUDIO_FROZEN=1 serves the code as it stood when each module was first asked for, and watches nothing: for a long job in
  // a tab, which an edit here, in open-formats or in boa-ray would otherwise reload.
  server: { port: 8440, ...(process.env.STUDIO_FROZEN && { watch: null }), fs: { allow: [repo, openFormats, boaRay, pageMcpLib, ...hosts.map((h) => h.root), ...outsidePlugins.map((p) => p.root)] } },
  // boa-ray renders in module workers that import its WebAssembly.
  worker: { format: "es" },
});
