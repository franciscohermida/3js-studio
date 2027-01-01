// The in-page sandbox for agents' scripts: a script an agent sends through a way
// in that isn't the person's own (WebMCP on the live site; later the share link and the relay) runs where it can reach
// nothing of the page. The sandbox is a hidden iframe with an opaque origin (`sandbox="allow-scripts"`, no
// allow-same-origin: no cookies, storage or page of this site) and a policy that allows no network, and inside it a
// Worker of its own for each script, so a script that never ends is stopped by the clock instead of freezing the tab,
// and nothing one script leaves behind reaches the next. The script gets the script API over a copy of the scene
// (sandbox/runtime.ts); its writes come back and are applied here as one undo step, then what only the page can do
// (select, time, Zoom Extents, unwrap, bakes, Create Shape), each checked here: the reply comes from beside the script. No menu actions.
import { type BakeRecipe, editProblem, limitProblems, MATERIAL_ELEMENTS, type MaterialElement, type Path, peek, recipeProblem, type SceneDocument } from "@3js-studio/scene";
import runtime from "virtual:script-sandbox";

import { agent, timesPutOut } from "./agentLink.ts";
import { currentTime } from "./animation.ts";
import { DEFAULT_MATERIAL } from "@3js-studio/materials";
import { model } from "./studio.ts";
import { pageStudio, typeSpecs } from "./script.ts";

/** How long a script may run before it is stopped. */
const LIMIT_MS = 30_000;
/** The most a script hands back: writes to apply, and steps after them. */
const MAX_WRITES = 50_000;
const MAX_AFTER = 200;

const PAGE = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:">
<script>
const url = URL.createObjectURL(new Blob([${JSON.stringify(runtime).replace(/</g, "\\u003c")}], { type: "text/javascript" }));
const workers = new Map();
let port = null;
const end = (id) => {
  const w = workers.get(id);
  if (w) w.terminate();
  workers.delete(id);
};
addEventListener("message", (e) => {
  if (port || !e.data || e.data.type !== "init" || !e.ports[0]) return;
  port = e.ports[0];
  port.onmessage = (m) => {
    const run = m.data;
    if (!run || typeof run.id !== "number") return;
    if (run.type === "kill") return end(run.id);
    // A Worker of its own for each script, ended with it: nothing one script leaves behind reaches the next.
    const w = new Worker(url);
    workers.set(run.id, w);
    w.onmessage = (r) => {
      end(run.id);
      port.postMessage({ ...r.data, id: run.id });
    };
    w.onerror = (r) => {
      end(run.id);
      port.postMessage({ id: run.id, ok: false, error: String(r.message || r) });
    };
    w.postMessage(run);
  };
  port.postMessage({ type: "ready" });
});
</script>`;

type Reply = { id: number; ok: true; value: unknown; writes: { path: Path; value: unknown }[]; after: { op: string; args: unknown[] }[] } | { id: number; ok: false; error: string };

let booted: Promise<MessagePort> | null = null;
let nextId = 1;
const waiting = new Map<number, (reply: Reply) => void>();

function boot(): Promise<MessagePort> {
  return (booted ??= new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.title = "Script sandbox";
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
    frame.srcdoc = PAGE;
    frame.onload = () => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<Reply | { type: "ready" }>) => {
        const data = event.data;
        if ("type" in data) return resolve(channel.port1);
        waiting.get(data.id)?.(data);
        waiting.delete(data.id);
      };
      frame.contentWindow?.postMessage({ type: "init" }, "*", [channel.port2]);
    };
    frame.onerror = () => {
      // Tried again on the next script, not refused for good.
      booted = null;
      frame.remove();
      reject(new Error("The script sandbox didn't start."));
    };
    document.body.appendChild(frame);
  }));
}

/** Runs a script in the sandbox against a copy of the scene; its writes and the page's after-steps come back. */
export async function runInSandbox(code: string): Promise<Extract<Reply, { ok: true }> & { started: SceneDocument }> {
  const port = await boot();
  const id = nextId++;
  // The scene as the script found it, kept here to see afterwards what changed while it ran.
  const started = JSON.parse(JSON.stringify(model.doc)) as SceneDocument;
  const reply = await new Promise<Reply>((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      port.postMessage({ type: "kill", id });
      resolve({ id, ok: false, error: `The script ran for over ${LIMIT_MS / 1000} s and was stopped.` });
    }, LIMIT_MS);
    waiting.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    port.postMessage({ id, code, doc: started, types: typeSpecs(), defaultMaterial: DEFAULT_MATERIAL, time: currentTime.value });
  });
  if (!reply.ok) throw new Error(reply.error);
  return { ...reply, started };
}

/**
 * A script run as `run_script` runs one, but sandboxed: its writes applied as one undo step (refused whole if they
 * would leave the scene broken), then its after-steps; its value returned.
 */
export async function runScriptSandboxed(code: string): Promise<unknown> {
  const out = timesPutOut;
  const { value, writes, after, started } = await runInSandbox(code);
  // The reply comes from beside the agent's script, so it is checked here as any input would be.
  if (!Array.isArray(writes) || !Array.isArray(after) || writes.some((w) => !w || typeof w.path !== "string")) throw new Error("The script's sandbox answered with something that isn't a script's result.");
  if (writes.length > MAX_WRITES || after.length > MAX_AFTER) throw new Error(`The script changed too much at once (${writes.length} writes, ${after.length} steps after; at most ${MAX_WRITES} and ${MAX_AFTER}): split it into several calls.`);
  const steps = after.map(checkedStep);
  // Stop pressed while it ran: what it made isn't put in.
  if (agent.value.stopped) throw new Error("The user pressed Stop in 3js Studio to take over: the script's changes weren't applied. Wait until they press Resume.");
  if (timesPutOut !== out) throw new Error("The person took back agents' access to this scene while the script ran: its changes weren't applied.");
  // Someone (a person, another agent) changed what the script wrote while it ran: its copy was stale there, and writing it
  // would undo their change. Refused whole, to be run again on the scene as it is now.
  const at = (doc: SceneDocument, path: string) => {
    try {
      return JSON.stringify(peek(doc, path as Path) ?? null);
    } catch {
      return "missing";
    }
  };
  const changed = [...new Set(writes.map((w) => w.path))].filter((path) => at(started, path) !== at(model.doc, path));
  if (changed.length) throw new Error(`While the script ran, someone changed what it writes (${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ` and ${changed.length - 3} more` : ""}): nothing was applied. Run it again: it will see the scene as it is now.`);
  const past = limitProblems(model.doc);
  if (writes.length)
    model.transact("Script", () => {
      for (const w of writes) model.set(w.path, w.value as never);
      const problem = editProblem(model.doc, past);
      if (problem) throw new Error(`That would break the scene: ${problem}.`);
    });
  const studio = pageStudio();
  for (const step of steps) {
    if (step.op === "select") studio.select(...step.names);
    else if (step.op === "time") studio.time = step.frame;
    else if (step.op === "zoomExtents") studio.zoomExtents(step.names);
    else {
      // The object is drawn a frame after its writes: unwrapped then (or soon, in a tab that draws no frames while hidden).
      await new Promise((r) => {
        const timer = setTimeout(r, 150);
        requestAnimationFrame(() => requestAnimationFrame(() => (clearTimeout(timer), r(null))));
      });
      if (agent.value.stopped || timesPutOut !== out) break;
      if (step.op === "bake") await studio.bake(step.ids, step.recipe, { here: true });
      else if (step.op === "bakeLight") await studio.bakeLight(step.ids, step.options);
      else if (step.op === "bakeMaterial") await studio.bakeMaterial(step.ids, step.options);
      else if (step.op === "createShape") studio.createShape(step.id, step.options);
      else if (step.op === "attach") studio.attach(step.id, ...step.others);
      else studio.unwrap(step.ids.length === 1 && !step.set ? step.ids[0]! : step.ids, step.options);
    }
  }
  return value;
}

type Step = { op: "attach"; id: string; others: string[] } | { op: "createShape"; id: string; options: { modifier?: string; edges?: [number, number][]; smooth?: boolean; name?: string } } | { op: "select"; names: string[] } | { op: "time"; frame: number } | { op: "zoomExtents"; names?: string[] } | { op: "unwrap"; ids: string[]; set: boolean; options: UnwrapOptions } | BakeStep;
type BakeStep =
  | { op: "bakeLight"; ids: string[]; options: { size?: number; samples?: number; light?: "bounce" | "all"; probesPerMetre?: number; bounces?: number } }
  | { op: "bakeMaterial"; ids: string[]; options: { size?: number; elements?: MaterialElement[]; channel?: number; bits?: 8 | 16; range?: [number, number]; name?: string } }
  | { op: "bake"; ids: string[]; recipe: string | BakeRecipe };
type UnwrapOptions = { mode?: "normal" | "lightmap"; channel?: number; resolution?: number; padding?: number; texelsPerUnit?: number };

/** An after-step as the page will run it, or refused: only these, with arguments of their kind. */
function checkedStep(step: { op?: unknown; args?: unknown }): Step {
  const args = Array.isArray(step?.args) ? step.args : [];
  const names = (v: unknown) => (Array.isArray(v) && v.length <= 10_000 && v.every((n) => typeof n === "string") ? (v as string[]) : null);
  if (step?.op === "select" && names(args)) return { op: "select", names: names(args)! };
  if (step?.op === "time" && typeof args[0] === "number" && Math.abs(args[0]) <= 1e7) return { op: "time", frame: args[0] };
  if (step?.op === "zoomExtents" && (args[0] === null || names(args[0]))) return { op: "zoomExtents", ...(args[0] !== null && { names: names(args[0])! }) };
  if (step?.op === "bakeMaterial") {
    const o = (args[1] ?? {}) as Record<string, unknown>;
    const ids = names(args[0]);
    const elements = o.elements === undefined ? undefined : Array.isArray(o.elements) && o.elements.length <= 100 && o.elements.every((e) => MATERIAL_ELEMENTS.includes(e as MaterialElement)) ? (o.elements as MaterialElement[]) : null;
    const { channel, bits, range } = o;
    const ranged = range === undefined || (Array.isArray(range) && range.length === 2 && range.every((v) => typeof v === "number" && Number.isFinite(v)));
    if (ids?.length && elements !== null && ranged && (channel === undefined || [1, 2, 3, 4].includes(channel as number)) && (bits === undefined || bits === 8 || bits === 16) && (o.size === undefined || (typeof o.size === "number" && o.size >= 16 && o.size <= 8192)) && (o.name === undefined || (typeof o.name === "string" && o.name.length <= 200)))
      return { op: "bakeMaterial", ids, options: { ...(o.size !== undefined && { size: o.size as number }), ...(elements && { elements }), ...(channel !== undefined && { channel: channel as number }), ...(bits !== undefined && { bits: bits as 8 | 16 }), ...(range !== undefined && { range: range as [number, number] }), ...(o.name !== undefined && { name: o.name as string }) } };
  }
  if (step?.op === "bake") {
    const ids = names(args[0]);
    // A recipe by id, or written out whole and checked as the scene's own are.
    const recipe = args[1] === undefined ? "lightmap" : args[1];
    if (ids?.length && ((typeof recipe === "string" && recipe.length <= 200) || !recipeProblem(recipe))) return { op: "bake", ids, recipe: recipe as string | BakeRecipe };
  }
  if (step?.op === "bakeLight") {
    const o = (args[1] ?? {}) as Record<string, unknown>;
    const ids = names(args[0]);
    const num = (v: unknown, min: number, max: number) => v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max);
    if (ids?.length && num(o.size, 16, 8192) && num(o.samples, 1, 1024) && num(o.probesPerMetre, 0.05, 64) && num(o.bounces, 0, 8) && (o.light === undefined || o.light === "bounce" || o.light === "all")) {
      const options: Extract<BakeStep, { op: "bakeLight" }>["options"] = {};
      for (const key of ["size", "samples", "light", "probesPerMetre", "bounces"] as const) if (o[key] !== undefined) (options as Record<string, unknown>)[key] = o[key];
      return { op: "bakeLight", ids, options };
    }
  }
  if (step?.op === "attach" && typeof args[0] === "string" && names(args[1])?.length) return { op: "attach", id: args[0], others: names(args[1])! };
  if (step?.op === "createShape" && typeof args[0] === "string") {
    const o = (args[1] ?? {}) as Record<string, unknown>;
    const edges = o.edges === undefined ? undefined : Array.isArray(o.edges) && o.edges.length <= 1_000_000 && o.edges.every((e) => Array.isArray(e) && e.length === 2 && e.every((v) => Number.isInteger(v) && v >= 0)) ? (o.edges as [number, number][]) : null;
    if (edges !== null && (o.modifier === undefined || (typeof o.modifier === "string" && o.modifier.length <= 200)) && (o.smooth === undefined || typeof o.smooth === "boolean") && (o.name === undefined || (typeof o.name === "string" && o.name.length <= 200)))
      return { op: "createShape", id: args[0], options: { ...(o.modifier !== undefined && { modifier: o.modifier as string }), ...(edges && { edges }), ...(o.smooth !== undefined && { smooth: o.smooth as boolean }), ...(o.name !== undefined && { name: o.name as string }) } };
  }
  if (step?.op === "unwrap") {
    const o = (args[1] ?? {}) as Record<string, unknown>;
    const ids = typeof args[0] === "string" ? [args[0]] : names(args[0]);
    const num = (v: unknown, min: number, max: number) => v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max);
    if (ids?.length && (o.mode === undefined || o.mode === "normal" || o.mode === "lightmap") && num(o.channel, 1, 99) && num(o.resolution, 4, 16384) && num(o.padding, 0, 256) && num(o.texelsPerUnit, 0, 1e7)) {
      const options: UnwrapOptions = {};
      for (const key of ["mode", "channel", "resolution", "padding", "texelsPerUnit"] as const) if (o[key] !== undefined) (options as Record<string, unknown>)[key] = o[key];
      return { op: "unwrap", ids, set: typeof args[0] !== "string", options };
    }
  }
  throw new Error(`The script's sandbox asked the page for something it doesn't do (${String(step?.op)}).`);
}
