// This tab's line to the program, in the installed studio: what the person's agents ask of the tab comes over it, and the answers go
// back. It stands where Vite's websocket stands on a development server: the installed page's build gives this to `@boxofapps/page-mcp`'s
// page side in place of `import.meta.hot`, so the tools are announced and called by the same code in both.
import { ref, watch } from "vue";

import { numbered } from "./installed.ts";
import { expectProgram, openLine, programIn } from "./program.ts";

type Listener = (data: never) => unknown;
const listeners = new Map<string, Set<Listener>>();
let line: WebSocket | null = null;
/** When the person was last at this tab, 0 for never: said as it comes back to a program started again, which every open tab does at once. */
let seen = document.visibilityState === "visible" ? Date.now() : 0;
const NEVER = 7 * 86_400_000;

/** When the prompt for an agent was copied here, 0 once an agent was led here for it: said again to a program that was closed meanwhile. */
let copied = 0;
export function promptCopied() {
  copied = Date.now();
  channel.send("prompt-copied");
  expectProgram();
}

/** What the program calls this tab, for an agent's address; "" while there is no line. */
export const tabName = ref("");
/** The same name kept through reloads and the program's restarts. A duplicated tab begins with a copy of the first one's: the program gives it another. */
const NAME = "3js-studio:tab";

/** Half an emoji (a text cut inside one) is written as an escape that the program's reader refuses: made whole first. */
const whole = (words: object): string => {
  const text = JSON.stringify(words);
  return /\\ud[89a-f]/i.test(text) ? JSON.stringify(words, (_, v: unknown) => (typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "\uFFFD") : v)) : text;
};

function connect() {
  const mine = (line = openLine());
  mine.onmessage = (e: MessageEvent<string>) => {
    const { event, data } = JSON.parse(e.data) as { event: string; data?: never };
    if (event === "tab") sessionStorage.setItem(NAME, (tabName.value = (data as unknown as { id: string }).id));
    if (event === "prompt-taken") copied = 0;
    for (const listener of listeners.get(event) ?? []) void listener(data as never);
  };
  mine.onclose = () => {
    if (line !== mine) return;
    line = null;
    tabName.value = "";
    if (programIn.value) setTimeout(() => programIn.value && !line && connect(), 1000);
  };
}
watch(
  programIn,
  async (there) => {
    // The program is told the title it bears
    if (there) await numbered;
    if (there && programIn.value && !line) connect();
    else if (!there) line?.close();
  },
  { immediate: true },
);

/** As much of Vite's `import.meta.hot` as the bridge uses. */
export const channel = {
  send(event: string, data?: object) {
    if (event === "page-mcp:seen") seen = Date.now();
    if (line?.readyState !== WebSocket.OPEN) return;
    const name = sessionStorage.getItem(NAME);
    line.send(whole({ event, data: event === "page-mcp:tools" ? { ...data, ...(name && { key: name }), ago: seen ? Date.now() - seen : NEVER, ...(copied && { copied: Date.now() - copied }) } : data }));
  },
  on(event: string, listener: Listener) {
    listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
  },
  off: (event: string, listener: Listener) => void listeners.get(event)?.delete(listener),
  dispose: (_: () => void) => undefined,
};
