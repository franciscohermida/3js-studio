// An agent driving this tab from the browser (Claude in Chrome and the like): what the page knows of it, so the person watching sees it work, sees when it is done, and can stop it.
// The agent says hello (`studio.hello()`); from then on every call it makes through `window.studio` marks it working,
// and a few seconds without one marks it done. Stop makes its calls fail until the person resumes.
import { ref } from "vue";

export interface AgentState {
  /** An agent said hello in this tab. */
  connected: boolean;
  /** It called something in the last few seconds. */
  busy: boolean;
  /** Between its calls: an agent thinks, reads its pictures and writes the next script for a minute or more. */
  thinking: boolean;
  /** What it called last, in words. */
  step: string;
  /** The person stopped it: its calls fail until they resume. */
  stopped: boolean;
}

export const agent = ref<AgentState>({ connected: false, busy: false, thinking: false, step: "", stopped: false });

/** How long after its last call an agent reads as between calls, and then as done (nobody can know it is; quiet this
 * long, it most likely is). Before, it read as done after 2.5 s, in every pause it took to think. */
const IDLE_MS = 2500;
const QUIET_MS = 180_000;
let idle: ReturnType<typeof setTimeout> | null = null;
let quiet: ReturnType<typeof setTimeout> | null = null;

/** Notes an agent's call (refused while stopped): working now, done a few seconds after its last call. */
export function agentCalled(step?: string): void {
  if (agent.value.stopped) throw new Error("The user pressed Stop in 3js Studio to take over: wait until they press Resume, then carry on.");
  agentSeen(step);
}

/**
 * An agent seen working without calling into this tab (one working through the shared scene's room, which this tab
 * shared): the chip shows it, and Stop here pauses the room (sync/client.ts).
 */
export function agentSeen(step?: string): void {
  if (agent.value.stopped) return;
  // A read (nodes, materials, get) keeps it working but leaves the chip on the last thing it did.
  agent.value = { ...agent.value, connected: true, busy: true, thinking: false, step: step ?? agent.value.step };
  if (idle) clearTimeout(idle);
  if (quiet) clearTimeout(quiet);
  idle = setTimeout(() => (agent.value = { ...agent.value, busy: false, thinking: true }), IDLE_MS);
  quiet = setTimeout(() => (agent.value = { ...agent.value, busy: false, thinking: false }), QUIET_MS);
}

export function stopAgent(): void {
  if (idle) clearTimeout(idle);
  if (quiet) clearTimeout(quiet);
  agent.value = { ...agent.value, stopped: true, busy: false, thinking: false };
}

export function resumeAgent(): void {
  agent.value = { ...agent.value, stopped: false };
}

/** How often agents were put out of this tab's scene (Take back): a script of theirs begun before that isn't put in when it ends. */
export let timesPutOut = 0;
export const agentsPutOut = (): void => void timesPutOut++;

/** Forgets the agent (the chip goes); a hello connects one again. A Stop stands until Resume: hiding the chip isn't one. */
export function forgetAgent(): void {
  if (idle) clearTimeout(idle);
  if (quiet) clearTimeout(quiet);
  agent.value = { connected: false, busy: false, thinking: false, step: "", stopped: agent.value.stopped };
}

/** Calls that only read: they keep an agent working without naming its step. */
export const READS = new Set(["nodes", "node", "need", "get", "materials", "materialOf", "maps", "doc", "selection", "time"]);

/** A call in words for the chip: the method and the object it names, "box Top", "addModifier chamfer". */
export function stepOf(name: string, args: unknown[]): string {
  const first = args[0];
  const named = typeof first === "string" ? first : first && typeof first === "object" && typeof (first as { name?: unknown }).name === "string" ? (first as { name: string }).name : "";
  return named ? `${name} ${named}` : name;
}
