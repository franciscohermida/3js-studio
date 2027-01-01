// Renders in the local program (program.ts): Render hands the scene over, one frame or an animation's, and the program renders it,
// whatever becomes of the tab. The Rendered Frame Window follows one of the program's renders at a time, in any tab: how far it is,
// its picture as it refines, Stop. What comes back is boa-ray's numbers: a page finishes and saves them as it does its own
// (render.ts), an animation's frames as they come while the tab that sent it is open, or later, from any tab, by Save Frames.
// A scene the graphics card doesn't take is rendered in the tab after all, as without the program, while it is still the scene
// that was sent.
import { computed, watch } from "vue";

import { takeLock } from "../files.ts";
import { pause } from "../settled.ts";
import { fileName, model } from "../studio.ts";
import { type Finish, finishedPng, type FramesOut, framesOut, framesToRender, finishNow, outputSize, productionJob, productionRange, productionRenderer, renderInWindow, renderSequence, sceneNow, startRender, windowFree, type WindowRender, windowOpen } from "../render/render.ts";
import { askProgram, inObjects, type ProgramJob, programJobs, programRenders, programState, programWatched, saidBy } from "./program.ts";
import { farText, followed, isOver, leftText, removeRender, saving, stopRenderThere, thisTab, toStop } from "./queue.ts";
import { place } from "./installed.ts";
import { jobBody, type JobInput, pictureOf, type ProgramFrame } from "./wire.ts";

// A mesh's node is named after the object's id in what the renderer reads (render/vrscene.ts). Another scene's isn't known here.
inObjects.say = (words) => words.replace(/\bmesh_(\w+?)(?:_\d+)?_node\b/g, (whole, id: string) => model.doc.nodes[id]?.name || whole);

/**
 * The name this tab has among the program's renders: kept through a reload, so an agent finds what it sent, and another's in a
 * duplicated tab, which has the first one's storage but not the lock it holds.
 */
let named: Promise<string> | null = null;
export const nameTab = (): Promise<string> =>
  (named ??= (async () => {
    const KEY = "3js-studio:program-tab";
    let name = "";
    try {
      name = sessionStorage.getItem(KEY) ?? "";
      // The page before a reload may not have let go of it yet.
      for (let k = 0; name && !(await takeLock(`tab-${name}`)); k++) {
        if (k === 4) name = "";
        else await pause(250);
      }
      if (!name) {
        name = newId();
        await takeLock(`tab-${name}`);
        sessionStorage.setItem(KEY, name);
      }
    } catch {
      // No storage: a name for this load.
      name ||= newId();
    }
    return (thisTab.value = name);
  })());
/** A render's name, which the page gives so that it knows it before the program has it. */
export const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The one this tab handed over last, and the scene's state then: the tab renders it itself if the program can't. */
let own: { id: string; scene: string; frames: number[] } | null = null;
/** `seen`: it has been in the program's list. `over`: it was finished when last heard of. `picture`: the one it shows, by the try it is of, as those are counted anew. */
let shown: { id: string; window: WindowRender; seen: boolean; over: boolean; picture: string } | null = null;
/** The window has been used in this tab: it no longer takes up what the program is at by itself. */
let used = false;

export const programJob = computed(() => programJobs.value.find((j) => j.id === followed.value) ?? null);

let handing: Promise<unknown> = Promise.resolve();
/**
 * Hands the scene over as it is, with these frames of it (none: the one shown); answered once the program has it. One at a time: a
 * range moves the time slider while its scene is written.
 */
export function handOver(id: string, by: ProgramJob["by"], frames: number[], signal: AbortSignal, progress?: (done: number, total: number) => void): Promise<void> {
  return sendJob(id, by, signal, async () => {
    const finish = finishNow();
    return { ...(frames.length ? await productionRange(frames, { signal, progress }) : await productionJob()), finish };
  });
}
/** Hands over what `make` writes of the scene, after what is being written now. */
export function sendJob(id: string, by: ProgramJob["by"], signal: AbortSignal, make: () => Promise<Omit<JobInput, "name" | "by" | "tab">>): Promise<void> {
  const given = handing.then(async () => {
    signal.throwIfAborted();
    const [name, tab] = [fileName.value.replace(/(\.scene)?\.\w+$/i, "") || "Untitled", await nameTab()];
    const job = await make();
    signal.throwIfAborted();
    const answer = await askProgram(`/jobs?id=${id}`, { method: "POST", body: jobBody({ ...job, name, by, tab }), signal });
    if (!answer.ok) throw new Error(await saidBy(answer));
  });
  handing = given.catch(() => undefined);
  return given;
}

/** Render, by the person: in the local program where it is there and boa-ray is the renderer, else in the tab. */
export const renderProduction = (): Promise<void> => render([]);
/** The same of Time Output's frames. */
export const renderAnimation = (): Promise<void> => render(framesToRender());

async function render(frames: number[]): Promise<void> {
  if (!programRenders.value || productionRenderer.value !== "boa-ray") return frames.length ? renderSequence(frames) : startRender("production");
  // The window is the one being sent's from now on, before the program has it.
  used = true;
  followed.value = null;
  shown = null;
  windowOpen.value = true;
  // Stopped before it is there, it isn't sent. Another Render pressed meanwhile doesn't stop it: both go in line.
  const stopped = new AbortController();
  const window = renderInWindow(() => stopped.abort(), false);
  const id = newId();
  // Said at once: until the program has it the window is the person's too, for an agent that would stop what it finds there.
  window.say({ size: outputSize.value, state: "preparing", text: "Writes the scene for the local program", more: `Leave this ${place} open until then.`, seconds: 0, notes: [], adapter: "" });
  try {
    // Asked now, while the browser still counts the click.
    const out = frames.length ? await framesOut(frames.at(-1)!) : null;
    const scene = sceneNow();
    await handOver(id, "person", frames, stopped.signal, (done, total) => window.say({ size: outputSize.value, state: "preparing", text: `Writes the animation for the local program: ${done} of ${total} frames`, more: `Leave this ${place} open until then.`, seconds: 0, notes: [], adapter: "" }));
    own = { id, scene, frames };
    if (window.current()) showProgramRender(id);
    if (out) void saveFrames(id, out);
  } catch (error) {
    if (!stopped.signal.aborted) window.fail(`The local program didn't take the render: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A frame's finish as the page that sent it said, or this one's. */
const finishOf = (f: ProgramFrame): Finish => ({ ...finishNow(), ...(f.finish as Partial<Finish> | null) });

/** Finishes and saves a render's frames as they come, from its first to its last; the program is told how many are saved. */
export async function saveFrames(id: string, out: FramesOut): Promise<void> {
  if (saving.get(id)?.over === false) return;
  saving.set(id, { saved: 0, trouble: "", over: false });
  const at = saving.get(id)!;
  const tell = () => askProgram(`/jobs/${id}/saved`, { method: "POST", body: JSON.stringify({ frames: at.saved }) }).catch(() => undefined);
  try {
    for (let missed = 0, late = 0; ; ) {
      const job = programJobs.value.find((j) => j.id === id);
      const { at: state } = programState.value;
      if (state !== "in" && state !== "lost" && state !== "looking") throw new Error("this page is no longer connected to the local program");
      // One just sent isn't in the list yet; one that was and no longer is has been removed.
      if (!job && state === "in" && (at.saved || ++missed > 40)) break;
      // Stopped, it may still keep the frame whose last pass was under way.
      if (job && at.saved >= job.done && isOver(job) && (job.state !== "stopped" || ++late > 10)) break;
      if (!job || state !== "in" || at.saved >= job.done) {
        await pause(300);
        continue;
      }
      // The program gone meanwhile: the same one again, once it is back.
      const answer = await askProgram(`/jobs/${id}/picture?frame=${at.saved}`).catch(() => null);
      if (!answer) continue;
      if (!answer.ok) throw new Error(await saidBy(answer));
      const f = pictureOf(await answer.arrayBuffer());
      const there = await out.save(f.frame, await finishedPng(f, finishOf(f), f.frame));
      at.saved++;
      at.trouble = out.note();
      if (there) void tell();
    }
  } catch (error) {
    at.trouble = `Frame ${at.saved + 1} couldn't be saved: ${error instanceof Error ? error.message : String(error)}`;
  }
  out.end();
  at.over = true;
  if (at.saved) await tell();
}
/** Save Frames, by the person, from any tab: those that are done, and those still to come. */
export async function saveProgramFrames(job: ProgramJob): Promise<void> {
  await saveFrames(job.id, await framesOut(job.frames.from + job.frames.every * (job.frames.count - 1)));
}

/** One frame of a render, the newest unless said (counted from 0), as the program has it; null where there is none yet. */
export async function programFrame(id: string, frame?: number): Promise<ProgramFrame | null> {
  const answer = await askProgram(`/jobs/${id}/picture${frame === undefined ? "" : `?frame=${frame}`}`);
  return answer.ok ? pictureOf(await answer.arrayBuffer()) : null;
}

/** Shows one of the program's renders in the window, and follows it from now on. */
export function showProgramRender(id: string): void {
  used = true;
  followed.value = id;
  shown = { id, seen: false, over: false, picture: "", window: renderInWindow(() => void stopRenderThere(id), true) };
  tell();
}

let fetching = false;
/** The newest picture of the one shown, one at a time. */
async function fetchPicture() {
  const at = shown;
  const job = programJob.value;
  if (fetching || !at || !job || job.id !== at.id || !windowOpen.value || !at.window.current()) return;
  const picture = `${job.tries}.${job.picture}`;
  if (!job.picture || picture === at.picture) return;
  fetching = true;
  at.picture = picture;
  try {
    const f = await programFrame(at.id);
    if (f && shown === at && at.window.current()) at.window.show(f, f.frame);
  } catch (error) {
    // The program went: asked for again once it is back. Otherwise it is the picture, which another try wouldn't change.
    if (programState.value.at !== "in") at.picture = "";
    else if (shown === at && isOver(job)) at.window.fail(`The local program has the picture, and this page couldn't read it: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    fetching = false;
  }
  tell();
}

/** The window is let go of, saying why; one finished keeps its picture. */
function leave(why: string) {
  if (!shown?.over) shown?.window.fail(why);
  shown = null;
  followed.value = null;
}

/** Says in the window what is known of the render it follows. */
function tell() {
  const at = shown;
  if (!at) return;
  // Removed from the list: its picture stays.
  if (followed.value !== at.id) return void (shown = null);
  // Something else renders in the window now: what the program does goes on without it.
  if (!at.window.current()) {
    shown = null;
    followed.value = null;
    return;
  }
  const { at: state } = programState.value;
  if (state === "looking") return;
  if (state !== "in" && state !== "lost") return leave("This page is no longer connected to the local program (Render Setup > Renderer). The render goes on there.");
  const job = programJob.value;
  if (!job) {
    // One just sent isn't in the list yet.
    if (at.seen) leave(`The local program no longer has this render: it was removed there, or in another ${place}.`);
    return;
  }
  at.seen = true;
  at.over = isOver(job);
  const say = (state: "preparing" | "rendering" | "done" | "error", text: string, more = "", stopped = false) => at.window.say({ size: job, state, text, more, stopped, seconds: job.seconds, notes: job.notes, adapter: job.adapter });
  if (state === "lost" && !isOver(job)) {
    const at = farText(job);
    if (toStop.has(job.id)) return say("done", `Stopped, at ${at}`, `The local program isn't there: it is told once it is back, while this ${place} is open.`, true);
    return say("preparing", `The local program has stopped, at ${at}`, job.bake?.kept ? `Start it again, and the bake goes on at pass ${job.bake.kept}.` : job.done ? "Start it again, and the animation goes on from there." : `Start it again, and this ${job.bake ? "bake" : "render"} begins anew there.`);
  }
  if (job.state === "failed" && job.refused && !job.done && own?.id === job.id && own.scene === sceneNow()) {
    const { frames } = own;
    own = null;
    shown = null;
    followed.value = null;
    void removeRender(job.id);
    const because = `The local program can't render this, so the ${place} does: ${job.why}`;
    return void (frames.length ? renderSequence(frames, undefined, because) : startRender("production", because));
  }
  const many = job.frames.count > 1;
  const far = farText(job);
  const saves = saving.get(job.id);
  const kept = !many ? "" : saves?.trouble ? `${saves.trouble}. ` : saves && !saves.over && saves.saved ? `${saves.saved} saved. ` : "";
  const unsaved = isOver(job) && many && job.saved < job.done && saves?.over !== false ? ", not saved" : "";
  const left = leftText(job).replace(/^about (.*)$/, "About $1. ");
  const more = `${job.tries > 1 ? (many || job.bake?.kept ? "It went on after it had been cut off. " : "It began anew: the program had stopped. ") : ""}${kept}${isOver(job) ? "" : `${left}${job.state === "waiting" && job.why ? `${job.why[0]!.toUpperCase()}${job.why.slice(1)}. ` : ""}You can close this ${place}.`}`;
  if (job.state === "waiting") say("preparing", `Waits in the local program, ${job.done ? `${far}, ` : ""}behind ${job.before === 1 ? "one other" : `${job.before ?? 0} others`}`, more);
  else if (job.state === "preparing") say("preparing", `The local program prepares the scene${job.done ? `, ${far}` : ""}`, more);
  else if (job.bake && job.state === "rendering") say("rendering", `Bakes light in the local program: ${far}`, more);
  else if (job.bake && job.state === "done") say("done", `Light baked in the local program: ${job.passes} passes${job.saved ? "" : ", on no object yet"}`, more);
  else if (job.bake && job.state === "stopped") say("done", "The bake was stopped", more, true);
  else if (job.state === "rendering") say("rendering", `In the local program: ${many ? `frame ${job.frames.from + job.frames.every * job.done} (${job.done + 1} of ${job.frames.count}), ` : ""}${job.passes} of ${job.of} passes`, more);
  else if (job.state === "done") say("done", `Done in the local program: ${many ? `${job.frames.count} frames${unsaved}` : `${job.of} passes`}`, more);
  else if (job.state === "stopped" && many) say("done", `Stopped in the local program, at ${far}${unsaved}`, more, true);
  else if (job.state === "stopped") say("done", job.passes ? `Stopped in the local program, at ${job.passes} of ${job.of} passes` : "Stopped in the local program, before its first pass", more, true);
  else say("error", `The local program couldn't render it: ${job.why}${job.refused ? `. The ${place} may: say in Render Setup > Renderer that this ${place} renders, and press Render.` : ""}`);
  void fetchPicture();
}

watch([programJobs, programState, windowOpen, saving, toStop], () => {
  if (programState.value.at === "in") {
    void nameTab();
    // A tab opened later finds what the program is at for the person, or did last: an empty window has it.
    const theirs = programJobs.value.filter((j) => j.by === "person" && !j.bake);
    const last = theirs.find((j) => j.state === "rendering" || j.state === "preparing") ?? theirs.findLast((j) => j.state === "done");
    if (!used && last && windowFree()) return showProgramRender(last.id);
  }
  tell();
});
watch([followed, windowOpen], () => (programWatched.value = windowOpen.value ? followed.value : null));
