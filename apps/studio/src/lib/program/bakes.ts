// Light bakes in the local program (program.ts), in its one line with the renders: the scene is handed over as a tab's own bake would have
// it (bake/traced.ts), and the program bakes it whatever becomes of the tab. Its light goes on the objects by itself where the tab that
// sent it still has that scene, as it was; else it waits in the program, and whoever opens the scene is told, with what is otherwise since.
// Nothing is written into a scene's file by itself, and light never goes on a surface it wasn't baked for.
import { type BakeChanges, bakeChanges, changesText, isOfScene, isUnchanged } from "@3js-studio/scene";
import { computed, ref, shallowRef, watch } from "vue";

import { type LightAbout, putLight, type TracedInput } from "../bake/traced.ts";
import { sceneReady } from "../files.ts";
import { pause } from "../settled.ts";
import { docVersion, model } from "../studio.ts";
import { askProgram, type ProgramJob, programIn, programJobs, saidBy } from "./program.ts";
import { newId, nameTab, sendJob } from "./renders.ts";
import { thisTab } from "./queue.ts";
import { lightOf } from "./wire.ts";

/** Hands a bake over. Its name, once the program has it. */
export async function handBake(by: ProgramJob["by"], input: () => Promise<TracedInput>, signal: AbortSignal): Promise<string> {
  const id = newId();
  await sendJob(id, by, signal, async () => {
    const { text, files, bake, passes, about, notes } = await input();
    const [width, height] = bake.atlases[0]!;
    return { text, files, bake, passes, notes, width, height, depth: 64, guides: false, outright: false, finish: about };
  });
  return id;
}

/** Light that waits for the scene that is open. */
export interface WaitingLight {
  job: ProgramJob;
  about: LightAbout;
  changes: BakeChanges;
  /** What is otherwise in the scene since; "" where it is as it was. */
  since: string;
  /** Objects that are there and it can't go on any more, by name. */
  lost: string[];
}
export const waitingLight = shallowRef<WaitingLight[]>([]);
/** Those a person has seen and left for later, in this page. */
export const leftForLater = ref(new Set<string>());
/** The one whose light is being put on. */
export const puttingOn = ref("");
/** What came of putting light on by itself, and of the last a person put on: said where they look (the Bake window). */
export const lightSaid = ref("");

/** Light there is, on no object yet. */
const ready = computed(() => programJobs.value.filter((j) => j.bake && !j.bake.command && j.state === "done" && !j.saved));
/** The same as text: the list is made anew at each word of a render, several times a second. */
const readyIds = computed(() => ready.value.map((j) => j.id).join());
/** What kept light from its objects, by the bake: said beside it, and not tried again by itself. */
export const troubles = ref(new Map<string, string>());
const abouts = new Map<string, Promise<LightAbout | null>>();
const aboutOf = (id: string) => {
  let about = abouts.get(id);
  if (!about) {
    about = askProgram(`/jobs/${id}/about`)
      .then(async (answer) => (answer.ok ? (((await answer.json()) as { finish: LightAbout | null }).finish ?? null) : null))
      .catch(() => (abouts.delete(id), null));
    abouts.set(id, about);
  }
  return about;
};

/** Those of the baked that are still in the scene, with another surface. */
const stays = ({ lost, removed }: BakeChanges) => lost.filter((name) => !removed.includes(name));
let looking = 0;
/** Which of the program's light is this scene's, and whether it still fits. */
async function look(): Promise<void> {
  const mine = ++looking;
  await sceneReady;
  await nameTab();
  const found: WaitingLight[] = [];
  for (const job of ready.value) {
    const about = await aboutOf(job.id);
    if (mine !== looking) return;
    if (!about?.was || !isOfScene(about.was, model.doc)) continue;
    const changes = bakeChanges(about.was, model.doc);
    found.push({ job, about, changes, since: changesText(changes), lost: stays(changes) });
  }
  for (const id of abouts.keys()) if (!programJobs.value.some((j) => j.id === id)) abouts.delete(id);
  waitingLight.value = found;
  const own = found.find((w) => w.job.tab === thisTab.value && isUnchanged(w.changes));
  if (own && !puttingOn.value && !troubles.value.has(own.job.id)) await putOn(own.job.id, true).catch(() => undefined);
}
let soon: ReturnType<typeof setTimeout> | undefined;
watch([readyIds, docVersion, programIn], () => {
  if (!ready.value.length) {
    looking++;
    waitingLight.value = [];
    return;
  }
  if (!programIn.value) return;
  // A scene that is being edited or played is looked at once it rests.
  clearTimeout(soon);
  soon = setTimeout(() => void look(), 400);
});

/** Puts a bake's light on the objects it still fits, as one step to undo. `asItWas`: only while the scene is as it was handed over. */
export async function putOn(id: string, asItWas = false): Promise<void> {
  if (puttingOn.value) throw new Error("Other light is being put on: wait a moment.");
  puttingOn.value = id;
  troubles.value.delete(id);
  try {
    const about = await aboutOf(id);
    if (!about) throw new Error("the local program has no light of that bake any more");
    let [fits, lost]: string[][] = [];
    const fitting = () => {
      const changes = bakeChanges(about.was, model.doc);
      if (asItWas && !isUnchanged(changes)) throw new Changed("the scene was changed meanwhile");
      [fits, lost] = [changes.fits, stays(changes)];
      if (!fits.length) throw new Error("none of the objects it was baked for is as it was: bake again");
      return fits;
    };
    fitting();
    const answer = await askProgram(`/jobs/${id}/light`);
    if (!answer.ok) throw new Error(await saidBy(answer));
    const light = lightOf(await answer.arrayBuffer());
    await putLight(about, light, fitting);
    // Told after it is on: one that failed is offered again.
    await askProgram(`/jobs/${id}/saved`, { method: "POST", body: JSON.stringify({ frames: 1 }) });
    waitingLight.value = waitingLight.value.filter((w) => w.job.id !== id);
    lightSaid.value = `The light is on ${fits!.length === 1 ? model.doc.nodes[fits![0]!]?.name : `${fits!.length} objects`}${lost!.length ? `, and not on ${lost!.join(", ")}, changed since` : ""}.`;
  } catch (error) {
    // Changed as it was going on by itself, it is offered with what changed
    if (!(error instanceof Changed)) troubles.value = new Map(troubles.value).set(id, error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    puttingOn.value = "";
  }
}

class Changed extends Error {}

/** Where a finished bake's light is, for an agent: a moment is waited for it to go on by itself. */
export async function lightOfJob(id: string, until: number): Promise<string | { waits: string }> {
  for (;;) {
    const job = programJobs.value.find((j) => j.id === id);
    if (job?.saved) return "on the objects";
    const waits = waitingLight.value.find((w) => w.job.id === id);
    if (waits && waits.since) return { waits: `${waits.since}. ${waits.changes.fits.length ? "put: true puts it on those it still fits, or bake again" : "It fits none of them any more: bake again"}${waits.lost.length ? `. It can't go on ${waits.lost.join(", ")}: the surface changed` : ""}` };
    const trouble = troubles.value.get(id);
    if (trouble && !puttingOn.value) return { waits: `it couldn't be put on: ${trouble}. put: true tries again` };
    if (performance.now() > until) return { waits: job ? "it isn't of the scene that is open, or is still being put on: ask again in a moment" : "the local program no longer has it" };
    await pause(200);
  }
}
