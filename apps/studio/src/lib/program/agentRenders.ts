// The renders an agent asks for through its tab's `frame_window` (script.ts), said alike whichever makes them: the local program,
// where the person renders in it and the agent is the person's own on this computer, or this tab. In the program a render goes on by
// itself while the agent models on, in line behind the person's own; in the tab there is one at a time, in the
// Rendered Frame Window, as ever. An agent sees and stops only what was sent from its own tab, and has no Render Next.
import { shallowReactive } from "vue";

import { pause } from "../settled.ts";
import * as r from "../render/render.ts";
import { type ProgramJob, programIn, programOffered, programRenders, refreshJobs } from "./program.ts";
import { isOver, saving, stopRenderThere, underWay, waiting } from "./queue.ts";
import { handOver, nameTab, newId, programFrame, saveFrames } from "./renders.ts";

/** Writes a file of the render's folder, and answers where it is. */
type Writer = (name: string, bytes: Uint8Array) => Promise<string>;
export interface Ask {
  /** The frames of an animation; none for the one shown. */
  frames: number[];
  /** Where their files go. */
  write: Writer | null;
  /** In this tab, though the program is there. */
  here: boolean;
}
/** What is known here of one: `sending` until the program has it, `turn` for one this tab renders, which has the window until another takes it. */
interface Known {
  id: string;
  turn?: number;
  sending?: { text: string; stop: AbortController };
  problem: string;
  frames: number[];
  saved: number;
  /** The file written last, and whether they are all written. */
  file: string;
  saves: boolean;
}
const known = shallowReactive(new Map<string, Known>());
let last = "";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether an agent's render goes to the program now. */
export const agentsRenderThere = (): boolean => programRenders.value && r.productionRenderer.value === "boa-ray";

/** Renders the scene as it is now. Its name, at once. */
export function begin({ frames, write, here }: Ask): string {
  const id = newId();
  const at: Known = shallowReactive({ id, problem: "", frames, saved: 0, file: "", saves: !!write });
  known.set(id, at);
  last = id;
  const out: r.FramesOut | null = write && {
    async save(frame, png) {
      try {
        at.file = await write(r.frameName(frame, frames.at(-1) ?? frame), png);
      } catch (error) {
        // One the program has goes on there: saveFrames says why. Here there is no use in going on.
        if (at.turn === undefined) throw error;
        at.problem ||= `its file couldn't be written: ${message(error)}`;
        r.stopRender();
        return false;
      }
      at.saved++;
      return true;
    },
    note: () => "",
    end: () => void (at.saves = false),
  };
  if (!here && agentsRenderThere()) {
    const stop = new AbortController();
    at.sending = { text: "The scene is being written for the local program", stop };
    void handOver(id, "agent", frames, stop.signal, (done, total) => (at.sending = { text: `The scene is being written for the local program: ${done} of ${total} frames`, stop }))
      .then(() => out && void saveFrames(id, out))
      .catch((error: unknown) => (at.problem = stop.signal.aborted ? "stopped before the local program had it" : `the local program didn't take it: ${message(error)}`))
      .finally(() => (at.sending = undefined));
    return id;
  }
  const over = frames.length ? r.renderSequence(frames, out!) : r.startRender("production");
  at.turn = r.windowTurn();
  if (out && !frames.length)
    void over
      .then(async () => {
        while (under(at)) await pause(100);
        const png = r.windowTurn() === at.turn && r.status.value === "done" ? await r.frameToPng() : null;
        if (png) await out.save(r.grainFrame(), png);
      })
      .catch((error: unknown) => (at.problem ||= message(error)))
      .finally(out.end);
  return id;
}

/** Whether this tab is still at it: the window or, between two frames, the sequence. */
const under = (at: Known) => r.windowTurn() === at.turn && (r.status.value === "preparing" || r.status.value === "rendering" || !!r.sequence.value);

/** Those the program has from this tab's agent. */
async function theirs(watched = ""): Promise<ProgramJob[]> {
  if (!programIn.value) return [];
  const tab = await nameTab();
  return (await refreshJobs(watched)).filter((j) => j.by === "agent" && j.tab === tab);
}

/** Whether the program renders it, or is being handed it, by what is known here: a name from before a reload is the program's too. */
export const isThere = (id: string): boolean => known.get(id)?.turn === undefined;
/** The one an agent means that names none, where the program has it: its last, after a reload the last this tab sent. */
export async function lastThere(): Promise<string | null> {
  if (known.has(last)) return isThere(last) ? last : null;
  return (await theirs().catch(() => [])).at(-1)?.id ?? null;
}
/** The one this tab rendered last, while the window is its own. */
export const lastHere = (): string | null => (known.get(last)?.turn === r.windowTurn() ? last : null);

const GONE = "This tab has no render of that name: jobs lists its renders. One made in the tab goes as another takes the frame window, or the tab reloads.";

/** Where no program is ever spoken of, a name that isn't this tab's is no render at all. */
const LOST = !programOffered ? GONE : "The local program isn't there: it was closed, or it stopped. What it had in line goes on once the person starts it again: ask then, or render anew, in this tab.";

/** How one is that this tab renders, beside what the frame window says. */
export function hereOf(id: string) {
  const at = known.get(id);
  if (!at || r.windowTurn() !== at.turn) throw new Error(GONE);
  const many = at.frames.length;
  return { under: under(at) || at.saves, problem: at.problem, says: { ...(many && { frames: many, done: r.sequence.value ? r.sequence.value.at - 1 : at.saved }), ...(at.saved && { saved: at.saved, file: at.file }) } };
}

/** How far one is that the program has or is being handed, in the terms of the frame window. */
export async function stateOf(id: string) {
  const at = known.get(id);
  const none = { job: id, in: "the local program", complete: false, handedOver: false, passes: 0, ofPasses: r.productionPasses.value, warnings: "" };
  if (at?.sending) return { ...none, status: "preparing", over: false, waitsFor: `${at.sending.text}. Leave the scene as it is until handedOver is true.`, problem: "" };
  if (at?.problem) return { ...none, status: "error", over: true, problem: at.problem };
  if (!programOffered) return { ...none, in: "this tab", status: "gone", over: true, problem: GONE };
  if (!programIn.value) return { ...none, status: "lost", over: false, handedOver: true, problem: LOST };
  const job = (await theirs()).find((j) => j.id === id);
  return job ? said(job) : { ...none, status: "gone", over: true, problem: GONE };
}
export type RenderState = Awaited<ReturnType<typeof stateOf>>;

function said(job: ProgramJob) {
  const at = known.get(job.id);
  const saves = saving.get(job.id);
  const writes = saves?.over === false;
  const many = job.frames.count > 1;
  const status = job.state === "failed" ? "error" : job.state === "done" && writes ? "rendering" : job.state;
  return {
    job: job.id,
    in: "the local program",
    status,
    complete: status === "done" && !saves?.trouble,
    over: isOver(job) && !writes,
    handedOver: true,
    ...(job.before !== undefined && { before: job.before }),
    ...(many && { frames: job.frames.count, done: job.done, from: job.frames.from, every: job.frames.every }),
    ...((saves?.saved || job.saved) && { saved: Math.max(saves?.saved ?? 0, job.saved), ...(at?.file && { file: at.file }) }),
    ...(job.left !== null && { secondsLeft: Math.round(job.left) }),
    passes: job.passes,
    ofPasses: job.of,
    size: [job.width, job.height],
    ...(job.bake && { bakes: { objects: job.bake.objects, endsAtNoise: job.bake.to, noise: job.bake.noise, ...(status === "rendering" && { stage: job.bake.stage }) } }),
    // Rendered beside another by the person, and back in line: it goes on by itself.
    ...(job.state === "waiting" && job.why && { waitsFor: job.why }),
    problem: [job.state === "waiting" ? "" : job.why && job.refused ? `${job.why}. The local program can't render this; this tab may: render again with here: true` : job.why, saves?.trouble].filter(Boolean).join(". "),
    warnings: job.notes.join("\n"),
  };
}

/** How the computer's line stands, whoever sent what is in it: before a render, what one more would wait for. None where this tab renders itself. */
export async function lineNow(): Promise<{ rendering: number; waiting: number; secondsLeft: number | null } | null> {
  if (!agentsRenderThere()) return null;
  await refreshJobs();
  const left = underWay.value.map((j) => j.left);
  const known = left.length ? left.every((s) => s !== null) : !waiting.value;
  return { rendering: left.length, waiting: waiting.value, secondsLeft: known ? Math.round(Math.max(0, ...left.map(Number))) : null };
}

/** All of this tab's agent's, oldest first. */
export async function rendersOf(): Promise<object[]> {
  const there = await theirs();
  const sending = await Promise.all([...known.values()].filter((at) => at.turn === undefined && !there.some((j) => j.id === at.id) && (at.sending || at.problem)).map((at) => stateOf(at.id)));
  const id = lastHere();
  return [...there.map((job) => ({ name: job.name, ...said(job) })), ...sending, ...(id ? [{ job: id, in: "this tab", status: r.status.value, ...hereOf(id).says }] : [])];
}

/** The frames from one to another, every so many. */
export function framesOf(...of: unknown[]): number[] {
  const [from, to, every] = of.map(Number) as [number, number, number];
  if (![from, to, every].every(Number.isInteger) || to < from || every < 1 || to - from > 1e6) throw new Error("An animation goes from a whole frame to a later one, every so many: from, to, every.");
  return Array.from({ length: Math.floor((to - from) / every) + 1 }, (_, k) => from + k * every);
}

/** Waits until it is over, at most so long; at once then. */
export async function waited(id: string, seconds: number): Promise<RenderState> {
  const until = performance.now() + 1000 * seconds;
  for (;;) {
    const state = await stateOf(id);
    const left = until - performance.now();
    if (state.over || left <= 0) return state;
    await pause(Math.min(left, 500));
  }
}
/** Waits until the scene is out of the page's hands, at most so long: it may change then. */
export async function handedOver(id: string, seconds: number): Promise<void> {
  for (const until = performance.now() + 1000 * seconds; known.get(id)?.sending && performance.now() < until; ) await pause(50);
}

export async function stopOf(id: string): Promise<void> {
  const sending = known.get(id)?.sending;
  if (sending) return sending.stop.abort();
  if (!programIn.value) throw new Error(LOST);
  if (!(await theirs()).some((j) => j.id === id)) throw new Error(GONE);
  await stopRenderThere(id);
}

/** Saves the files of one the program has. */
export async function writeOf(id: string, write: Writer): Promise<void> {
  const at = known.get(id);
  if (at?.sending) throw new Error("Give the folder as the render begins, or once the local program has it.");
  if (!programIn.value) throw new Error(LOST);
  const job = (await theirs()).find((j) => j.id === id);
  if (!job) throw new Error(GONE);
  const { from, every, count } = job.frames;
  const kept: Known = at ?? shallowReactive({ id, problem: "", frames: [], saved: 0, file: "", saves: false });
  known.set(id, kept);
  void saveFrames(id, { save: async (frame, png) => ((kept.file = await write(r.frameName(frame, from + every * (count - 1)), png)), true), note: () => "", end: () => undefined });
}

/** The picture of one the program has, as the window would save it now, and the frame it is of; null where there is none yet. `frame`: which of an animation's. */
export async function pictureFor(id: string, frame?: unknown): Promise<{ png: Uint8Array; frame: number } | null> {
  let job = known.get(id)?.sending ? undefined : (await theirs(id)).find((j) => j.id === id);
  // Not there, or never was: its state says why.
  if (!job) return null;
  const k = frame === undefined ? undefined : (Number(frame) - job.frames.from) / job.frames.every;
  if (k !== undefined && !(Number.isInteger(k) && k >= 0 && k < job.frames.count)) throw new Error(`It has no frame ${frame}: it goes from ${job.frames.from} to ${job.frames.from + job.frames.every * (job.frames.count - 1)}, every ${job.frames.every}.`);
  if (k !== undefined && k >= job.done) return null;
  // One under way is drawn for whoever looks: a moment for a new one.
  const had = job.picture;
  for (let n = 0; n < 8 && job && k === undefined && job.state === "rendering" && job.picture === had; n++) {
    await pause(400);
    job = (await theirs(id)).find((j) => j.id === id);
  }
  const f = await programFrame(id, k);
  return f && { png: await r.finishedPng(f, r.finishNow(), f.frame), frame: f.frame };
}
