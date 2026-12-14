# @boxofapps/page-mcp — a page's own tools, for agents

In development, a page can offer an agent tools only it can answer: what the user is looking at, what they pointed
at, a picture of the view, a camera move to show them something. A backend MCP can't see any of that. This package
gives a page one way to register such tools, and two ways for an agent to reach them. Dev only: nothing registers in a
build.

```ts
// the page
import { registerPageTool } from "@boxofapps/page-mcp";
const off = registerPageTool({
  name: "view",
  description: "What the user is looking at",
  inputSchema: { type: "object", properties: {} },
  execute: () => ({ page: location.pathname /* … */ }),
});

// vite.config.ts
import { pageMcp } from "@boxofapps/page-mcp/vite";
plugins: [pageMcp({ name: "my-app-page", instructions: "What the app's pages are and what their tools change." })];
```

Adding it to an app: the dev dependency, an install, then a restart of the app's dev server: one started before the
package was linked can't resolve it, and its pages fail to load.

A project that links the package from outside its own folder also adds the package's real folder to its Vite
`server.fs.allow`, or Vite refuses the package's source with 403 and the page loads with no tools:
`realpathSync(fileURLToPath(new URL("./node_modules/@boxofapps/page-mcp", import.meta.url)))`. The plugin's type is
written out rather than taken from Vite, so it fits any Vite's `plugins` without a cast.

`registerPageTools(list)` registers several at once. A tool returns JSON, or MCP content (`{ content: [...] }`, for a
picture), and may carry MCP's `annotations` (`readOnlyHint: true` for one that changes nothing), passed on both ways. Each app keeps its own tools, beside the code they describe.

## Two ways in

- **The dev server's MCP endpoint, `/__mcp`** (the Vite plugin). Connect Claude Code once, on this machine:
  `claude mcp add --transport http --scope local <app>-page http://localhost:<port>/__mcp`. A call goes to the tab the
  user looked at last, over Vite's websocket. `pages` lists the open tabs; `use_tab` sends every following call to one
  (its id, which is the tab's own for its life, the same after a reload or a restart of the dev server and never
  another tab's; `automated` for the newest tab a browser automation drives, so a test never acts on the user's work, or
  `user` to go back); a script can send the `x-page-tab` header per request instead. `reload_page`, listed for every
  tab, asks the page first (it may save), and the server reloads the tab itself when the page doesn't answer,
  or answers but is still there five seconds later (a hot update can leave a page half-loaded, able to reply but not
  to reload). A request is capped at 64 MB; `pageMcp({ maxBody })` raises it for tools that take files as base64.
  Works with any agent, and with a phone's tab.
- **WebMCP in the tab** (`document.modelContext`). An agent in the browser, such as browse's `webmcp` tool, calls the
  tools in a tab it has. Chrome doesn't ship WebMCP by default yet (late 2026), so in dev the package puts a small
  stand-in on `document.modelContext` where the browser has none, registering the way the draft does (a promise, removed
  through an `AbortSignal`) and offering what agents read (`getTools`, `executeTool`); the browser's own takes over
  once it ships.

## Safety

**`/__mcp` answers only this machine's agents.** A request is refused unless it comes from a loopback address, names a
loopback host (`localhost`, `127.0.0.1`, `[::1]`) and carries no proxy header (Cloudflare's `cf-connecting-ip` and
`cf-ray`, `x-forwarded-*`, `x-real-ip`, `true-client-ip`, `forwarded`, `via`). That matters behind a tunnel:
`cloudflared` runs on this machine, so the internet's requests arrive from 127.0.0.1, and a tunnel's hostname is easy
to find (DNS, certificate transparency logs, a shared link). A page's request must come from one of this server's own
pages (its `Origin` on this port: not DNS rebinding, not another local dev server, whose pages Vite's CORS would
otherwise let through) and be JSON.

**A tab's tools are only as trusted as the tab.** Tabs announce their tools over Vite's websocket, which a phone reaches
through a tunnel, and which a page on another local port or a `*.localhost` name can reach too (Vite's CORS hands it
the socket's token). So a tab whose socket didn't come straight from one of this server's own pages is **remote**:
listed with `remote: true`, never the tab calls go to by default, used only when an agent picks it with `use_tab`, and
its tool list and answers are that device's words, not this machine's. A call's answer is taken only from the tab the
call went to. A tunnel that rewrites `Host` to localhost and adds no header (`ssh -R`, a raw TCP tunnel) can't be told
apart from this machine: don't point one at a dev server running this plugin.

**Never forward a request to `/__mcp` from inside the dev server.** A `fetch` made by a middleware carries none of the
original request's `Origin`, `Host` or proxy headers, so it looks like this machine's own agent: another site's page,
or anyone reaching the dev server through a tunnel, would reach the tab's tools (`run_script` among them). An app that
serves a second address over the same tools (3js-studio's `/__mcp-lean`, a smaller tool set, 2026-12-07) checks the
original request with the exported `isLocalRequest(req)` first, takes only `application/json`, and refuses batches;
3js-studio's `apps/studio/vite.config.ts` does it. A smaller tool set offered by this plugin itself, so no app proxies,
is on the upgrade pass's list.
