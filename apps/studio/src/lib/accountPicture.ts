// The picture an account service shows for a scene (account.ts): the active view, sent by the tab of whoever keeps it some seconds
// after the edits rest, at most once a minute. It must not be felt, so it waits for a moment when nothing moves (a drag, playback, a
// view, a render), is copied on the GPU and encoded in the worker. One that fails is dropped without a word.
import { materialsReady } from "@3js-studio/materials";
import { watch } from "vue";

import { justKept, mineHere, sendPicture } from "./account.ts";
import { playing } from "./animation.ts";
import { handsBusy } from "./files.ts";
import { webpOffPage } from "./offPage.ts";
import { opening } from "./opening.ts";
import { sceneArriving } from "./settled.ts";
import { withoutPlay } from "./playControls.ts";
import { model, onViewsMoved, sceneView, viewports } from "./studio.ts";
import { status } from "./sync/client.ts";

const WIDTH = 640;
const MOST_BYTES = 100_000;
/** After the last edit. */
const REST_MS = 5000;
const EVERY_MS = 60_000;
/** After the views last moved: a turn of the wheel or a 3D mouse holds no button. */
const STILL_MS = 1000;
/** An image that never loads isn't waited for longer. */
const IMAGES_MS = 30_000;

/** When each scene's last went, for a reload and another tab of the browser to know: a minute's worth. */
const SENT = "3js-studio:pictures-sent";
/** This page's own, where the browser keeps nothing. */
let sentHere: Record<string, number> = {};
function sentAt(): Record<string, number> {
  const all = { ...sentHere };
  try {
    // Another tab's may be the later one.
    for (const [room, at] of Object.entries(JSON.parse(localStorage.getItem(SENT) ?? "{}") as Record<string, number>)) all[room] = Math.max(at, all[room] ?? 0);
  } catch {
    // Read as none.
  }
  return Object.fromEntries(Object.entries(all).filter(([, at]) => Math.abs(Date.now() - at) < EVERY_MS));
}

/** When the scene last changed since its picture; 0 when it hasn't. */
let changedAt = 0;
let movedAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
function soon(ms: number): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void attempt(), ms);
}
function changed(): void {
  if (!mineHere.value) return;
  changedAt = Date.now();
  soon(REST_MS);
}

async function attempt(): Promise<void> {
  timer = null;
  const room = mineHere.value;
  // Hidden, a tab draws nothing: it goes on once it is looked at.
  if (!room || !changedAt || document.hidden) return;
  const sent = sentAt();
  const last = sent[room] ?? 0;
  // Another tab of this browser has sent it as it is.
  if (last > changedAt) return void (changedAt = 0);
  if (last) return soon(last + EVERY_MS - Date.now());
  const { images, compiling } = await materialsReady(0);
  // An edit came meanwhile, and set its own time.
  if (timer) return;
  // The views first: a GPU can take ten seconds to come.
  const waits = !viewports.value || handsBusy() || playing.value || !!opening.value || status.value !== "connected" || performance.now() - movedAt < STILL_MS || sceneArriving().length > 0;
  if (waits || ((images || compiling) && Date.now() - changedAt < IMAGES_MS)) return soon(1000);
  changedAt = 0;
  sentHere = { ...sent, [room]: Date.now() };
  try {
    localStorage.setItem(SENT, JSON.stringify(sentHere));
  } catch {
    // No storage: this page's own minute still counts.
  }
  try {
    const bitmap = await sceneView.waiting.without(() => withoutPlay(() => viewports.value?.picture(2 * WIDTH, (canvas, at) => createImageBitmap(canvas, at.x, at.y, at.width, at.height))));
    const picture = bitmap && (await webpOffPage(bitmap, WIDTH, MOST_BYTES));
    if (picture && mineHere.value === room) await sendPicture(room, picture);
  } catch {
    // Dropped: the next edit brings another.
  }
}

model.onChange((_changes, cause) => {
  if (cause !== "load" && cause !== "animate") changed();
});
onViewsMoved(() => (movedAt = performance.now()));
document.addEventListener("visibilitychange", () => !document.hidden && changedAt && soon(STILL_MS));
watch(mineHere, () => (changedAt = 0));
watch(justKept, changed);
