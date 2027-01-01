// MCP's revision 2026-07-28 in front of a server that speaks the earlier, `initialize` one, with its Skills extension
// (https://modelcontextprotocol.io/extensions/skills/overview). A client that loads skills from a server asks for that
// revision first and lists none on an older one; it has no session and no handshake, each request saying its version in
// a header and in `_meta`. A request without that header is the earlier revision's and never comes here. The room and
// the dev server's two addresses answer through this, each running its own tools.
import type { ServedSkill } from "./guide.ts";

export const MODERN_VERSION = "2026-07-28";
/** The last revision with `initialize`; what the servers behind this answer it with. */
const LAST_LEGACY = "2025-11-25";
const LEGACY_VERSION = "2025-06-18";

export const VERSION_HEADER = "mcp-protocol-version";
const META = "io.modelcontextprotocol/";
/** How long a client may keep the guide and the instructions. What it holds past a change fails its digest, and it asks again. */
const GUIDE_TTL_MS = 300_000;

export interface McpCall {
  id?: string | number | null;
  method?: string;
  params?: { name?: string; uri?: string; arguments?: Record<string, unknown>; clientInfo?: { name?: string }; _meta?: Record<string, unknown> };
}
type RpcError = { code: number; message: string; data?: unknown };
export type RpcAnswer = { result?: unknown; error?: RpcError };

export interface ModernServer {
  name: string;
  instructions: string;
  skill: () => Promise<ServedSkill>;
  /** Runs `tools/list` or `tools/call` as the server's earlier revision does. */
  tools: (call: McpCall) => Promise<RpcAnswer>;
}

/**
 * Whether a request is in the revision without `initialize`: its header names a version after the last that had it, or its
 * `_meta` names one at all, which only that revision has (answerModern then refuses it for the header it lacks).
 */
export const speaksModern = (version: string | null | undefined, call?: McpCall): boolean =>
  (/^\d{4}-\d\d-\d\d$/.test(version ?? "") && version! > LAST_LEGACY) || typeof call?.params?._meta?.[`${META}protocolVersion`] === "string";

/** What the client calls itself, in a modern request. */
export const clientName = (call: McpCall): string | undefined => {
  const name = (call.params?._meta?.[`${META}clientInfo`] as { name?: unknown } | undefined)?.name;
  return typeof name === "string" ? name : undefined;
};

/** A header's value, decoded where it came as `=?base64?…?=` (a name a header can't carry plainly). */
function plain(value: string | null | undefined): string | undefined {
  const coded = /^=\?base64\?(.*)\?=$/.exec(value ?? "");
  if (!coded) return value ?? undefined;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(coded[1]!), (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

/** Answers one modern request: its HTTP status and its JSON-RPC body. */
export async function answerModern(call: McpCall, header: (name: string) => string | null | undefined, server: ModernServer): Promise<{ status: number; body: unknown }> {
  const id = call.id ?? null;
  const refuse = (status: number, code: number, message: string, data?: unknown) => ({ status, body: { jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined && { data }) } } });
  const complete = (result: object, cache?: { ttlMs: number; cacheScope: "public" | "private" }) => {
    const meta = (result as { _meta?: object })._meta;
    return { status: 200, body: { jsonrpc: "2.0", id, result: { ...result, ...cache, resultType: "complete", _meta: { ...meta, [`${META}serverInfo`]: { name: server.name, version: "1.0.0" } } } } };
  };
  const guide = { ttlMs: GUIDE_TTL_MS, cacheScope: "public" } as const;

  // The headers say what the body says, or the request is refused: what routes on the one can't be told another thing by the other.
  const version = call.params?._meta?.[`${META}protocolVersion`];
  if (typeof version !== "string" || typeof call.params?._meta?.[`${META}clientCapabilities`] !== "object") return refuse(400, -32602, `Each request needs ${META}protocolVersion and ${META}clientCapabilities in params._meta.`);
  if (header(VERSION_HEADER) !== version) return refuse(400, -32020, `The MCP-Protocol-Version header and ${META}protocolVersion differ.`);
  if (version !== MODERN_VERSION) return refuse(400, -32022, "Unsupported protocol version", { supported: [MODERN_VERSION, LEGACY_VERSION], requested: version });
  if (header("mcp-method") !== call.method) return refuse(400, -32020, "The Mcp-Method header and the method differ.");
  const named = call.method === "tools/call" ? call.params.name : call.method === "resources/read" ? call.params.uri : undefined;
  if ((call.method === "tools/call" || call.method === "resources/read") && (named === undefined || plain(header("mcp-name")) !== named)) return refuse(400, -32020, "The Mcp-Name header and the name differ.");

  switch (call.method) {
    case "server/discover":
      return complete({ supportedVersions: [MODERN_VERSION, LEGACY_VERSION], capabilities: { tools: {}, resources: {}, extensions: { [`${META}skills`]: {} } }, instructions: server.instructions }, guide);
    case "skills/list":
      return complete({ skills: [(await server.skill()).entry] }, guide);
    case "skills/get": {
      const { entry } = await server.skill();
      return call.params.uri === entry.uri ? complete({ skill: entry }, guide) : refuse(200, -32602, `There is no skill ${call.params.uri}.`);
    }
    case "resources/list": {
      const { entry } = await server.skill();
      return complete({ resources: [{ uri: entry.uri, name: entry.frontmatter.name, description: entry.frontmatter.description, mimeType: "text/markdown" }] }, guide);
    }
    case "resources/templates/list":
      return complete({ resourceTemplates: [] }, guide);
    case "resources/read": {
      const content = (await server.skill()).files.get(call.params.uri ?? "");
      return content === undefined ? refuse(200, -32602, `There is no resource ${call.params.uri}.`) : complete({ contents: [{ uri: call.params.uri, mimeType: "text/markdown", text: content }] }, guide);
    }
    case "tools/list":
    case "tools/call": {
      const answer = await server.tools(call);
      if (answer.error) return refuse(200, answer.error.code, answer.error.message, answer.error.data);
      // The tools change as tabs come and go: asked for again each time.
      return complete((answer.result ?? {}) as object, call.method === "tools/list" ? { ttlMs: 0, cacheScope: "private" } : undefined);
    }
    default:
      return refuse(404, -32601, `There is no method ${call.method}.`);
  }
}
