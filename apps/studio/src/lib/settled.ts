// When the views show the document as it is: after an edit they redraw on the next frame, a material's images load and its
// graph compiles after that, and then they redraw again. What takes a picture or starts a render waits here first.
import { materialsReady } from "@3js-studio/materials";
import type * as THREE from "three";

/**
 * The views redraw what changed on the next frame: after it, or after 150 ms if none comes. A hidden tab draws none and slows
 * timers to one a second, which every frame of a range export waited several times over: there it waits for nothing.
 */
export function redrawn(): Promise<void> {
  if (globalThis.document?.visibilityState === "hidden") return yieldToPage();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 150);
    requestAnimationFrame(() => requestAnimationFrame(() => (clearTimeout(timer), resolve())));
  });
}

/** What else the views wait for before a picture or a render: a plugin's work for the frame shown (a water cooked for it). */
const pending = new Set<() => Promise<unknown>>();
/** Adds work the views wait for (`wait` answers when it is done for what is shown now); answers how to take it away. */
export function waitBeforeDrawing(wait: () => Promise<unknown>): () => void {
  pending.add(wait);
  return () => pending.delete(wait);
}
/** Plugins' work for the frame shown, done (a failure counts as done: it says so itself). */
export async function pluginWorkDone(): Promise<void> {
  await redrawn();
  await Promise.all([...pending].map((wait) => wait().catch(() => undefined)));
}

/** What follows a plugin's drawing: a render kept up to date, which an edit reaches before the plugin has made what it asks for. */
const following = new Set<() => void>();
/** Calls `drew` whenever a plugin has drawn something anew; answers how to stop. */
export function onPluginDrew(drew: () => void): () => void {
  following.add(drew);
  return () => following.delete(drew);
}
export const pluginDrew = (): void => following.forEach((drew) => drew());

/** A render about to read the scene: the camera it renders through (null for one from no camera in particular, a bake) and its size. */
export interface RenderView {
  camera: THREE.PerspectiveCamera | null;
  width: number;
  height: number;
}
/** What plugins make for a render rather than for the views (a water's mesh made for the render's camera, at the film's density). */
const preparing = new Set<(view: RenderView) => Promise<unknown>>();
/** Adds work done before every render reads the scene (`prepare` answers when the scene holds what it made); answers how to take it away. */
export function beforeRender(prepare: (view: RenderView) => Promise<unknown>): () => void {
  preparing.add(prepare);
  return () => preparing.delete(prepare);
}
/** Plugins' work for a render, done before it reads the scene (a failure counts as done: it says so itself). */
export async function preparedForRender(view: RenderView): Promise<void> {
  await Promise.all([...preparing].map((prepare) => prepare(view).catch(() => undefined)));
}

/**
 * What says part of the scene hasn't reached the views yet (objects from the open's cook in a worker, a file still being read):
 * each answers what it waits for, in words, or "" when it waits for nothing.
 */
const arrivals = new Set<() => string>();
/** Adds a part of the scene that may still be on its way; answers how to take it away. */
export function stillArriving(report: () => string): () => void {
  arrivals.add(report);
  return () => arrivals.delete(report);
}
/** What of the scene is still on its way to the views, in words: empty once it has all arrived. */
export function sceneArriving(): string[] {
  return [...arrivals].map((report) => report()).filter(Boolean);
}
/**
 * Waits, at most about `limit` milliseconds, for the whole scene to be in the views: what is still on its way then (empty when
 * it has all arrived). Anything that reads the whole scene (an export, a render, a picture) waits here first: an export from
 * a tab that had just opened a scene left out what hadn't landed, and keyed it hidden for those frames.
 */
export async function sceneArrived(limit: number): Promise<string[]> {
  const until = performance.now() + limit;
  let left = sceneArriving();
  while (left.length && performance.now() < until) {
    await pause(50);
    left = sceneArriving();
  }
  return left;
}
/** The whole scene in the views within `limit` milliseconds, or an error saying what it waited for and that `what` was not done. */
export async function wholeScene(limit: number, what: string): Promise<void> {
  const left = await sceneArrived(limit);
  if (left.length) throw new Error(`The scene hasn't finished arriving in this tab (${left.join("; ")}), so ${what}. Ask again in a moment.`);
}

/**
 * Lets the page take what came meanwhile (a tool call, a click, a frame) before going on: a task of its own, through a message
 * channel, which a hidden tab doesn't slow as it does timers (at most one a second there).
 */
export function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/**
 * Waits about `ms` milliseconds. The timer is set from a task of its own (`yieldToPage`), never from the last one's callback:
 * Chrome slows timers set from timers in a tab hidden for five minutes to once a minute, and a wait that polls is such a chain.
 */
export async function pause(ms: number): Promise<void> {
  await yieldToPage();
  await new Promise((r) => setTimeout(r, ms));
}

/** The views redrawn with their materials whole, waiting at most about `limit` milliseconds: what is still missing then. */
export async function materialsSettled(limit: number): Promise<{ images: number; compiling: number; arriving: string[] }> {
  const until = performance.now() + limit;
  const arriving = await sceneArrived(limit);
  await pluginWorkDone();
  // Drawn, the materials ask for their images; whole, they are drawn again, which may start another round (a graph that
  // went without its image is made again with it).
  await redrawn();
  let left = await materialsReady(Math.max(100, until - performance.now()));
  await redrawn();
  left = await materialsReady(Math.max(100, until - performance.now()));
  await redrawn();
  return { ...left, arriving };
}
