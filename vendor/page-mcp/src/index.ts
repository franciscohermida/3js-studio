/**
 * A page's tools for an agent, dev only. A tool is a name, what it does, the JSON schema of its arguments and the
 * function that answers; what it returns goes back as JSON, or as MCP content when it returns `{ content: [...] }` (a
 * picture). Two ways reach them, and the page registers once for both:
 *
 * - the app's dev server (`@boxofapps/page-mcp/vite`) serves them as an MCP server at `/__mcp`, relaying each call to
 *   the tab the user looked at last over Vite's websocket;
 * - WebMCP (`document.modelContext`, a draft standard): an agent in the browser (browse's `webmcp` tool) calls them in
 *   the tab itself. Where the browser has no WebMCP yet (Chrome only behind a flag in 2026), a small stand-in is put
 *   on `document.modelContext` in dev, so those agents find the tools today, and the browser's own takes over once it
 *   ships.
 *
 * Nothing is registered, and no stand-in is made, in a build. README.md.
 */

export interface PageTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** MCP's tool hints, passed on to both ways in: `readOnlyHint: true` says the tool changes nothing. */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; title?: string };
  execute: (args: Record<string, unknown>) => unknown;
}

type WebMcpTool = {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations?: PageTool["annotations"];
  execute: (args: Record<string, unknown>) => unknown;
};
/**
 * WebMCP's draft (webmachinelearning/webmcp): `registerTool(tool, { signal })` returns a promise, refuses a name already
 * registered, and removes the tool when the signal aborts. An older shape returned `{ unregister }`; both are handled.
 */
type ModelContext = {
  registerTool?: (tool: WebMcpTool, options?: { signal?: AbortSignal }) => unknown;
};

const tools = new Map<string, PageTool>();
const own = new Map<string, () => void>();

/**
 * This tab's own id, for its whole life: kept in sessionStorage, which a reload and a dev server's restart keep and
 * another tab doesn't share. Numbered by the server as tabs announced themselves, a tab got a new number on each
 * reload and every tab a new one after a restart, so a number an agent held could come to name another tab (3js Studio,
 * 2026-12-08: a modeller's calls landed in a test's tab).
 */
function tabKey(): string {
  try {
    let key = sessionStorage.getItem("page-mcp:tab");
    if (!key) {
      key = Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem("page-mcp:tab", key);
    }
    return key;
  } catch {
    return "";
  }
}

function announce() {
  import.meta.hot?.send("page-mcp:tools", {
    key: tabKey(),
    page: location.pathname,
    title: document.title,
    tools: [...tools.values()].map(({ name, description, inputSchema, annotations }) => ({
      name,
      description,
      inputSchema,
      ...(annotations && { annotations }),
    })),
    automated: navigator.webdriver === true,
  });
}

/** What a tool returns, as WebMCP content. */
async function asContent(tool: PageTool, args: Record<string, unknown>) {
  const r = (await tool.execute(args ?? {})) as { content?: unknown };
  return r && Array.isArray(r.content) ? r : { content: [{ type: "text", text: JSON.stringify(r ?? null) }] };
}

/**
 * The browser's WebMCP (the getter moved from navigator to document in 2026), or, where it has none, a stand-in with
 * the draft's registerTool and the reading side agents use: getTools and executeTool (browse's webmcp tool calls those).
 */
function modelContext(): ModelContext | undefined {
  const doc = document as unknown as { modelContext?: ModelContext };
  const nav = navigator as unknown as { modelContext?: ModelContext };
  const found = doc.modelContext ?? nav.modelContext;
  if (found) return found;
  const registered = new Map<string, WebMcpTool>();
  const standIn: ModelContext & {
    getTools(): unknown[];
    executeTool(tool: { name: string } | string, input: unknown): Promise<unknown>;
  } = {
    registerTool(tool: WebMcpTool, options?: { signal?: AbortSignal }) {
      if (registered.has(tool.name))
        return Promise.reject(new DOMException(`A tool named ${tool.name} is already registered`, "InvalidStateError"));
      registered.set(tool.name, tool);
      options?.signal?.addEventListener(
        "abort",
        () => registered.get(tool.name) === tool && registered.delete(tool.name),
        {
          once: true,
        },
      );
      return Promise.resolve();
    },
    getTools: () =>
      [...registered.values()].map(({ name, description, inputSchema, annotations }) => ({
        name,
        description,
        inputSchema,
        ...(annotations && { annotations }),
      })),
    executeTool: async (tool: { name: string } | string, input: unknown) => {
      const name = typeof tool === "string" ? tool : tool.name;
      const found = registered.get(name);
      if (!found) throw new Error(`No WebMCP tool named ${name}`);
      return found.execute(typeof input === "string" ? JSON.parse(input) : input);
    },
  };
  Object.defineProperty(document, "modelContext", { value: standIn, configurable: true });
  return standIn;
}

/** Registers one tool with WebMCP; returns its removal. */
function registerWithWebMcp(mc: ModelContext | undefined, tool: PageTool): () => void {
  if (!mc?.registerTool) return () => {};
  const controller = new AbortController();
  let legacy: { unregister?: () => void } | undefined;
  try {
    const r = mc.registerTool(
      {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations && { annotations: tool.annotations }),
        execute: (args: Record<string, unknown>) => asContent(tool, args),
      },
      { signal: controller.signal },
    );
    // The draft's promise rejects a refused registration; caught, so it never reaches the console as unhandled.
    if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).catch(() => {});
    else legacy = r as { unregister?: () => void } | undefined;
  } catch {
    // A draft API: its shape may not be this one.
  }
  return () => {
    controller.abort();
    legacy?.unregister?.();
  };
}

/** Registers tools (one under a name already taken replaces it) and announces them once; returns their removal. */
export function registerPageTools(list: PageTool[]): () => void {
  if (!import.meta.env.DEV) return () => {};
  const mc = modelContext();
  for (const tool of list) {
    // The old registration goes first, so WebMCP doesn't refuse the name or keep the old tool's stale state.
    own.get(tool.name)?.();
    tools.set(tool.name, tool);
    own.set(tool.name, registerWithWebMcp(mc, tool));
  }
  announce();
  return () => {
    for (const tool of list) {
      if (tools.get(tool.name) !== tool) continue;
      tools.delete(tool.name);
      own.get(tool.name)?.();
      own.delete(tool.name);
    }
    announce();
  };
}

/** Registers one tool; returns its removal. */
export const registerPageTool = (tool: PageTool): (() => void) => registerPageTools([tool]);

if (import.meta.hot) {
  const hot = import.meta.hot;
  const call = async (msg: { id: number; name: string; args: Record<string, unknown> }) => {
    const tool = tools.get(msg.name);
    if (!tool) return;
    try {
      hot.send("page-mcp:result", { id: msg.id, result: await tool.execute(msg.args ?? {}) });
    } catch (e) {
      hot.send("page-mcp:result", { id: msg.id, error: e instanceof Error ? e.message : String(e) });
    }
  };
  // Which tab the user is at: calls go to the one looked at last.
  const seen = () => {
    if (document.visibilityState === "visible") hot.send("page-mcp:seen");
  };
  const gone = () => hot.send("page-mcp:gone");
  hot.on("page-mcp:hello", announce);
  hot.on("page-mcp:call", call);
  addEventListener("focus", seen);
  addEventListener("pointerdown", seen);
  document.addEventListener("visibilitychange", seen);
  addEventListener("pagehide", gone);
  seen();
  // A hot update of this module would otherwise answer every call twice.
  hot.dispose(() => {
    hot.off("page-mcp:hello", announce);
    hot.off("page-mcp:call", call);
    removeEventListener("focus", seen);
    removeEventListener("pointerdown", seen);
    document.removeEventListener("visibilitychange", seen);
    removeEventListener("pagehide", gone);
  });
}
