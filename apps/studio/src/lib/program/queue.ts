// The renders waiting in the local program, for whoever shows or orders them: what each says of itself, and what a person may do to
// it. It knows nothing of the scene, the render or the views, so the list can stand in a window with no scene in it. What needs those
// is renders.ts': a picture shown in the Rendered Frame Window, frames finished and saved.
import { computed, reactive, ref, watch } from "vue";

import { askProgram, type ProgramJob, programIn, programJobs, saidBy } from "./program.ts";

/** Whether the Render Queue is open, and how often it was asked for: open already, it comes to the front. */
export const queueOpen = ref(false);
export const queueAsked = ref(0);
export function openQueue(): void {
  queueOpen.value = true;
  queueAsked.value++;
}
/** The name this tab has among the renders, once it has one (renders.ts). */
export const thisTab = ref("");
/** The render the Rendered Frame Window follows. */
export const followed = ref<string | null>(null);
/** The animations this page saves frames of, by id: how many it has, and what went wrong. */
export const saving = reactive(new Map<string, { saved: number; trouble: string; over: boolean }>());

export const isOver = (job: ProgramJob): boolean => job.state === "done" || job.state === "stopped" || job.state === "failed";
export const isUnderWay = (job: ProgramJob): boolean => job.state === "rendering" || job.state === "preparing";
export const hasFrames = (job: ProgramJob): boolean => job.frames.count > 1;
export const isUnsaved = (job: ProgramJob): boolean => (hasFrames(job) || (!!job.bake && !job.bake.command)) && job.saved < job.done;
const percent = (share: number) => `${+(share * 100).toFixed(1)}%`;
/** How far a bake is: it ends at a noise, mostly long before its last pass. */
const bakeText = ({ bake, passes }: ProgramJob) =>
  bake!.stage === "denoising" ? "removing the noise" : bake!.stage === "finishing" ? "matching the seams" : `${passes} passes${bake!.noise === null ? "" : `, ${percent(bake!.noise)} noise, to end at ${percent(bake!.to)}`}`;
export const farText = (job: ProgramJob): string => (job.bake ? bakeText(job) : hasFrames(job) ? `${job.done} of ${job.frames.count} frames` : `${job.passes} of ${job.of} passes`);

/** What is being rendered: one, and those a person started beside it. */
export const underWay = computed(() => programJobs.value.filter(isUnderWay));
/** How many wait. */
export const waiting = computed(() => programJobs.value.filter((j) => j.state === "waiting").length);
/** As it goes: under way, in line, then finished, the newest first. */
export const inOrder = computed(() => {
  const place = (job: ProgramJob) => (isOver(job) ? Infinity : (job.before ?? 0));
  return [...programJobs.value].sort((a, b) => (place(a) !== place(b) ? place(a) - place(b) : isOver(a) ? b.sent - a.sent : a.sent - b.sent));
});
/** The line in a few words. */
export const queueText = computed(() => {
  const many = (n: number, what: string) => `${n} ${n === 1 ? "render" : "renders"} ${what}`;
  return waiting.value ? many(waiting.value, "waiting") : underWay.value.length ? many(underWay.value.length, "under way") : "Render Queue";
});

/** How long is left, in words: "about 40 s left". Nothing until that is known. */
export function leftText({ state, left }: ProgramJob): string {
  if (state !== "rendering" || left === null) return "";
  const minutes = Math.round(left / 60);
  return `about ${left < 90 ? `${Math.max(1, Math.round(left))} s` : minutes < 90 ? `${minutes} minutes` : `${(minutes / 60).toFixed(1)} hours`} left`;
}

const act = async (id: string, method: string, end = "") => {
  const answer = await askProgram(`/jobs/${id}${end}`, { method });
  // One that is gone already is as asked.
  if (!answer.ok && answer.status !== 404) throw new Error(await saidBy(answer));
};
/** Render Next: before all others in line. */
export const renderNext = (id: string): Promise<void> => act(id, "POST", "/next").catch(() => undefined);
/** Render Now: beside what is being rendered. */
export const renderNow = (id: string): Promise<void> => act(id, "POST", "/now").catch(() => undefined);
/** Whether Render Next would change anything: not for the first in line, unless what it waits for is an animation or a bake, which it may cut into. */
export function canGoNext(job: ProgramJob): boolean {
  if (job.state !== "waiting") return false;
  if (job.before !== underWay.value.length) return true;
  const [only, ...more] = underWay.value;
  return !!only && !more.length && (hasFrames(only) || !!only.bake) && job.front <= only.front;
}
export const canGoNow = (job: ProgramJob): boolean => job.state === "waiting" && underWay.value.length > 0;

/** Stopped here while the program was gone: told once it is back. */
export const toStop = reactive(new Set<string>());
export async function stopRenderThere(id: string): Promise<void> {
  try {
    await act(id, "POST", "/stop");
  } catch {
    toStop.add(id);
  }
}
watch(programIn, (is) => {
  if (!is) return;
  for (const id of [...toStop]) {
    toStop.delete(id);
    void stopRenderThere(id);
  }
});
/** Stops it if it must, and lets go of its picture. One the Rendered Frame Window shows stays there. */
export async function removeRender(id: string): Promise<void> {
  if (followed.value === id) followed.value = null;
  await act(id, "DELETE").catch(() => undefined);
}
