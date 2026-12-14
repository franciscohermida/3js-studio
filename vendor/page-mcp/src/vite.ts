import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * A page's tools served to an agent as an MCP server, dev only, so an agent can see and drive the tab the user has open
 * instead of asking them to. The page registers its tools (`@boxofapps/page-mcp`, registerPageTool) and the agent calls
 * them through `/__mcp`, an MCP endpoint over plain HTTP (JSON-RPC, a JSON reply per request: the Streamable HTTP
 * transport without a stream). A call goes to the tab the user looked at last, over Vite's own websocket, and its answer
 * comes back the same way. One package since 2026-11-24, so the copies apps kept stop drifting. README.md.
 *
 * Connect Claude Code to an app's once, on this machine only:
 *
 *   claude mcp add --transport http --scope local <app>-page http://localhost:<port>/__mcp
 *
 * Who may do what:
 * - `/__mcp` answers only this machine's agents: a request must come from a loopback address, name a loopback host and
 *   carry no proxy header. A Cloudflare tunnel's requests come from 127.0.0.1 too (cloudflared runs here) but name the
 *   tunnel's hostname and carry its headers; a tunnel's address is easy to find (DNS, certificate transparency logs, a
 *   shared link). A page of another origin (DNS rebinding, another local dev server) is refused by its Origin.
 * - A tab announces its tools over Vite's websocket, which a phone reaches through a tunnel, and which a page on another
 *   local port can reach too. So a tab whose websocket didn't come straight from this machine, from one of this
 *   server's own pages, is *remote*: listed, marked, usable only when an agent picks it by number, never the default;
 *   its tool list and answers are the device's words, not this machine's. And a call's answer is taken only from the
 *   tab the call went to.
 */

export interface PageMcpOptions {
  /** The MCP server's name, as an agent lists it: `<app>-page`. */
  name: string;
  /** What an agent should know before calling: what the app's pages are and what their tools change. */
  instructions?: string;
  /**
   * The largest request `/__mcp` takes, in bytes: 64 MB by default. A tool that takes a file as base64 (3js-studio opens
   * .max scenes of tens of MB through it) raises it.
   */
  maxBody?: number;
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

/** Vite's websocket client, as the plugin uses it: `socket` is the raw websocket the connection event saw. */
type Client = { send: (event: string | { type: "full-reload" }, data?: unknown) => void; socket?: object };

interface Tab {
  client: Client;
  page: string;
  title: string;
  tools: ToolDef[];
  seen: number;
  /**
   * The tab's own id (index.ts, tabKey): the same across its reloads and the dev server's restarts, never another tab's.
   * A duplicated tab, carrying the same id over, gets a suffix while the first is open.
   */
  id: string;
  /** When it first announced itself here: the newest automated tab is the one `automated` names. */
  born: number;
  /** Driven by a browser automation (navigator.webdriver): a test's page, never the user's. */
  automated: boolean;
  /** Its websocket came through a tunnel or proxy, or from another origin: a phone, or another site's page. */
  remote: boolean;
}

const LOCAL_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Headers a proxy or tunnel adds; a request straight from this machine has none of them. */
const PROXY_HEADERS = [
  "cf-connecting-ip",
  "cf-ray",
  "cdn-loop",
  "true-client-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "forwarded",
  "via",
];

const hostname = (host: string | undefined) => (host ?? "").replace(/:\d+$/, "").toLowerCase();

/**
 * Whether a request comes straight from this machine, to this server, from no page or one of this server's own: not
 * through a tunnel or proxy, not from another site or another local dev server. The port compared is the one the
 * request arrived on, so a dev server that fell back to another port still knows its own pages.
 */
export function isLocalRequest(req: IncomingMessage): boolean {
  if (!LOCAL_ADDRESSES.has(req.socket.remoteAddress ?? "")) return false;
  if (!LOCAL_HOSTS.has(hostname(req.headers.host))) return false;
  if (PROXY_HEADERS.some((h) => req.headers[h] !== undefined)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const at = new URL(origin);
    return LOCAL_HOSTS.has(at.hostname) && at.port === String(req.socket.localPort ?? "");
  } catch {
    return false;
  }
}

/**
 * The parts of Vite's dev server the plugin uses, written out rather than imported: the plugin then fits whichever Vite
 * an app runs (Vite's own, or vite-plus's, whose `Plugin` type differs and made TypeScript 6 crash on the mismatch
 * instead of reporting it).
 */
interface DevServer {
  ws: {
    // oxlint-disable-next-line typescript/no-explicit-any -- Vite types each event's listener its own way.
    on(event: string, listener: (...args: any[]) => void): void;
    send(payload: { type: "custom"; event: string }): void;
  };
  middlewares: { use(path: string, handler: (req: IncomingMessage, res: ServerResponse) => void): void };
}

export function pageMcp(options: PageMcpOptions): {
  name: string;
  apply: "serve";
  configureServer(server: DevServer): void;
} {
  return {
    name: "boa-page-mcp",
    apply: "serve",
    configureServer(server) {
      const maxBody = options.maxBody ?? 64_000_000;
      const tabs = new Map<Client, Tab>();
      const waiting = new Map<number, { client: Client; done: (r: { result?: unknown; error?: string }) => void }>();
      /** Raw websockets whose upgrade request didn't come straight from this machine's own pages. */
      const remoteSockets = new WeakSet<object>();
      /** The tab an agent picked with use_tab, for every call after (an MCP client can't set a header per call). */
      let picked: string | undefined;
      let nextId = 1;
      let nextTab = 1;

      server.ws.on("connection", (socket: object, req?: IncomingMessage) => {
        if (!req || !isLocalRequest(req)) remoteSockets.add(socket);
        // Tabs open before this server started announce themselves again.
        setTimeout(() => server.ws.send({ type: "custom", event: "page-mcp:hello" }), 300);
      });
      server.ws.on(
        "page-mcp:tools",
        (
          data: { key?: string; page: string; title: string; tools: ToolDef[]; automated?: boolean },
          client: Client,
        ) => {
          const tab = tabs.get(client);
          // A remote page (a tunnel, a phone, another origin) doesn't choose its id: it could take a local tab's between sockets.
          const isRemote = !client.socket || remoteSockets.has(client.socket);
          const key = !isRemote && typeof data.key === "string" && /^[a-z0-9]{4,12}$/.test(data.key) ? data.key : "";
          const taken = (id: string) => [...tabs.values()].some((t) => t.client !== client && t.id === id);
          let id = tab?.id;
          if (!id) {
            id = key && !taken(key) ? key : `${key || "t"}${nextTab++}`;
            while (taken(id)) id = `${key || "t"}${nextTab++}`;
          }
          // A tab closed or reloaded goes with its socket (pagehide says it too, when it can).
          if (!tab)
            (client.socket as { once?: (e: string, f: () => void) => void } | undefined)?.once?.("close", () =>
              tabs.delete(client),
            );
          tabs.set(client, {
            client,
            page: String(data.page),
            title: String(data.title),
            tools: Array.isArray(data.tools) ? data.tools : [],
            seen: tab?.seen ?? Date.now(),
            id,
            born: tab?.born ?? Date.now(),
            automated: !!data.automated,
            remote: !client.socket || remoteSockets.has(client.socket),
          });
        },
      );
      server.ws.on("page-mcp:seen", (_data: unknown, client: Client) => {
        const tab = tabs.get(client);
        if (tab) tab.seen = Date.now();
      });
      server.ws.on("page-mcp:gone", (_data: unknown, client: Client) => tabs.delete(client));
      server.ws.on("page-mcp:result", (data: { id: number; result?: unknown; error?: string }, client: Client) => {
        const w = waiting.get(data?.id);
        // Only the tab the call went to may answer it.
        if (!w || w.client !== client) return;
        waiting.delete(data.id);
        w.done(data);
      });

      /**
       * The tab a call goes to: the one it names (a tab's id, or `automated` for the newest a browser automation
       * drives, so a test never writes into the user's work), else the user's own tab looked at last. A remote tab (a
       * phone through a tunnel) is used only when named.
       */
      const current = (wanted = picked) => {
        const all = [...tabs.values()].sort((a, b) => b.seen - a.seen);
        if (wanted === "automated") return all.filter((t) => t.automated).sort((a, b) => b.born - a.born)[0];
        if (wanted) return all.find((t) => String(t.id) === wanted);
        return all.find((t) => !t.automated && !t.remote) ?? all.find((t) => !t.remote);
      };

      const PAGES: ToolDef = {
        name: "pages",
        description:
          "This app's tabs open with this dev server, newest look first: each tab's id (its own for its life: the same after a reload or a restart of the dev server, never another tab's), page path, title and tools. Calls go to the user's own tab looked at last; use_tab picks another. A tab marked remote reached the dev server through a tunnel or from another origin (a phone): its tools and answers come from that device.",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: true },
      };
      const USE_TAB: ToolDef = {
        name: "use_tab",
        description:
          'Send every following call to one tab: its id from pages, "automated" for the newest tab a browser automation drives, or "user" to go back to the user\'s tab looked at last.',
        inputSchema: {
          type: "object",
          properties: { tab: { type: ["number", "string"] } },
          required: ["tab"],
        },
      };
      const RELOAD: ToolDef = {
        name: "reload_page",
        description:
          "Reload the tab. Its own reload_page goes first where it has one (it may save first); the dev server reloads it if it doesn't answer, or is still there five seconds later.",
        inputSchema: { type: "object", properties: {} },
      };

      const call = (tab: Tab, name: string, args: unknown, wait = 20000) =>
        new Promise<{ result?: unknown; error?: string }>((done) => {
          const id = nextId++;
          const timer = setTimeout(() => {
            waiting.delete(id);
            // The page may still be at it: a call that timed out can land later, so a caller looks before sending it again.
            done({
              error: `The page did not answer ${name} within ${wait / 1000} s (is the tab in the background?). It may still finish: look before sending it again.`,
            });
          }, wait);
          waiting.set(id, {
            client: tab.client,
            done: (r) => {
              clearTimeout(timer);
              done(r);
            },
          });
          tab.client.send("page-mcp:call", { id, name, args });
        });

      const text = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });
      const fail = (message: string) => ({ isError: true, content: [{ type: "text", text: message }] });

      const handle = async (
        msg: { id?: number | string; method: string; params?: Record<string, unknown> },
        header?: string,
      ) => {
        const wanted = header ?? picked;
        switch (msg.method) {
          case "initialize":
            return {
              protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-06-18",
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: options.name, version: "1.0.0" },
              instructions:
                options.instructions ??
                "The user's own browser tab on this dev server: call pages to see which page it is and its tools.",
            };
          case "ping":
            return {};
          case "tools/list": {
            const own = (current(wanted)?.tools ?? []).filter((t) => t.name !== "reload_page");
            return { tools: [PAGES, USE_TAB, RELOAD, ...own] };
          }
          case "tools/call": {
            const name = String(msg.params?.name ?? "");
            const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
            if (name === "pages")
              return text(
                [...tabs.values()]
                  .sort((a, b) => b.seen - a.seen)
                  .map((t) => ({
                    tab: t.id,
                    ...(t.automated && { automated: true }),
                    ...(t.remote && { remote: true }),
                    page: t.page,
                    title: t.title,
                    tools: t.tools.map((x) => x.name),
                  })),
              );
            if (name === "use_tab") {
              const value = String(args.tab ?? "");
              picked = value === "user" || value === "" ? undefined : value;
              const tab = current();
              return picked && !tab
                ? fail(`No tab ${picked} is open on this dev server.`)
                : text({ using: tab ? tab.id : null, page: tab?.page });
            }
            const tab = current(wanted);
            if (!tab)
              return fail(
                wanted
                  ? `No tab ${wanted} with tools is open on this dev server.`
                  : "No tab with tools is open on this dev server.",
              );
            // Reloading is the server's to do, over Vite's own socket: a page a hot update left half-loaded can't run
            // its own tools any more, reload_page among them ("Cannot access 'model' before initialization", 2026-11-19).
            if (name === "reload_page") {
              // The page's own goes first where it can still answer: it may save before it reloads, which can take a
              // while on a large scene.
              const own = tab.tools.some((t) => t.name === name)
                ? await call(tab, name, {}, 30000)
                : { error: "no tool" };
              const reload = () => tab.client.send({ type: "full-reload" });
              if (own.error) reload();
              // A page a hot update left half-loaded can still answer, say it reloads, and not (3js-studio, 2026-11-22:
              // "Cannot access 'timeRange' before initialization"). A tab that reloads drops its socket; one still here
              // five seconds after answering is reloaded by the server.
              else setTimeout(() => tabs.has(tab.client) && reload(), 5000);
              return text({
                reloading: true,
                ...(own.error && { by: "the dev server: the page didn't answer, so anything it hadn't saved is lost" }),
              });
            }
            if (!tab.tools.some((t) => t.name === name)) return fail(`${tab.page} has no tool ${name}.`);
            // A tool that says how long it waits (`waitSeconds`, a render) is given that, and a little more.
            const seconds = (args as { waitSeconds?: unknown } | undefined)?.waitSeconds;
            const r = await call(
              tab,
              name,
              args,
              typeof seconds === "number" && seconds > 0
                ? Math.max(20000, Math.min(seconds, 1800) * 1000 + 10000)
                : 20000,
            );
            if (r.error) return fail(r.error);
            const out = r.result as { content?: unknown } | undefined;
            return out && Array.isArray(out.content) ? out : text(r.result ?? null);
          }
        }
        throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
      };

      server.middlewares.use("/__mcp", (req: IncomingMessage, res: ServerResponse) => {
        if (!isLocalRequest(req)) {
          res.statusCode = 403;
          res.end();
          return;
        }
        if (req.method !== "POST") {
          // No stream to open: every answer comes back with its request.
          res.statusCode = 405;
          res.setHeader("allow", "POST");
          res.end();
          return;
        }
        // A page's request comes as JSON.
        if (req.headers.origin && !String(req.headers["content-type"] ?? "").startsWith("application/json")) {
          res.statusCode = 415;
          res.end();
          return;
        }
        // Kept as bytes and decoded once: a character split between two chunks would otherwise come out garbled.
        const chunks: Buffer[] = [];
        let size = 0;
        let tooBig = false;
        req.on("data", (c: Buffer) => {
          if (tooBig) return;
          chunks.push(c);
          size += c.length;
          // A mask or a picture may come as base64 in a call. Said in JSON, so a caller reads why.
          if (size > maxBody) {
            tooBig = true;
            res.statusCode = 413;
            res.setHeader("content-type", "application/json");
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: {
                  code: -32600,
                  message: `The request is over ${Math.round(maxBody / 1e6)} MB: too large a file to send through the bridge (pageMcp's maxBody).`,
                },
              }),
            );
            req.destroy();
          }
        });
        req.on("end", async () => {
          if (tooBig) return;
          let msgs: { jsonrpc: string; id?: number | string; method: string; params?: Record<string, unknown> }[];
          let batch = false;
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            batch = Array.isArray(parsed);
            msgs = batch ? parsed : [parsed];
          } catch {
            res.statusCode = 400;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
            return;
          }
          // `x-page-tab` picks a tab for this request (`x-studio-tab`, 3js-studio's name for it, still works).
          const header = req.headers["x-page-tab"] ?? req.headers["x-studio-tab"];
          const replies = [];
          for (const m of msgs) {
            if (m.id === undefined) continue; // A notification: nothing to say back.
            try {
              replies.push({
                jsonrpc: "2.0",
                id: m.id,
                result: await handle(m, typeof header === "string" ? header : undefined),
              });
            } catch (e) {
              const err = e as { code?: number; message?: string };
              replies.push({
                jsonrpc: "2.0",
                id: m.id,
                error: { code: err.code ?? -32603, message: err.message ?? "Error" },
              });
            }
          }
          if (!replies.length) {
            res.statusCode = 202;
            res.end();
            return;
          }
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(batch ? replies : replies[0]));
        });
      });
    },
  };
}
